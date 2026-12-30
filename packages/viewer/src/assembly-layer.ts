import * as THREE from "three";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Finish, MeshPayload } from "@solidus-cad/sdk";
import { disposePaint, paintMesh } from "./paint.ts";
import type { RenderSource } from "./render-snapshot.ts";
import { LOD_CELLS, lodLevel, simplifyMesh } from "./lod.ts";

/** Occurrence of a part in an assembly. */
export interface AsmItem {
  key: string;
  /** Mesh of the part (absent for a skeleton part without volume). */
  mesh: MeshPayload | null;
  /** 3D segments in the coordinate system of the part (sketches of a skeleton, toolpaths). */
  lines?: Float32Array;
  /** Color of the segments (purple for sketches by default). */
  lineColor?: string;
  /** 4×4 column-major matrix (three.js convention). */
  matrix: number[];
  color: string;
  /** Finish of the part (surface appearance), absent: color only. */
  finish?: Finish;
  /** Own color of each mesh face (see `faceColorsOf`), null: `color`. */
  faceColors?: (string | null)[];
  selected?: boolean;
  hidden?: boolean;
  fixed?: boolean;
  /** Opacity (< 1: transparent occurrence, drawn alone, outside the batch; stock of the CAM workbench). */
  opacity?: number;
  /**
   * Transparent occurrence still picked and hovered in the view (opacity chosen by the user); by default a transparent
   * one lets the clicks through to what it contains (stock of the CAM workbench).
   */
  pickable?: boolean;
  /**
   * Reference body (skeleton of the assembly): "ghost" translucent, "wire" edges only. Never picked as an occurrence
   * (clicks go through to the parts), not capped by a section nor rendered offline; still a target of the constraint
   * picking, after the ordinary parts.
   */
  reference?: "ghost" | "wire";
  /**
   * Edges drawn as a wire reference (segments in the part frame), not picked: bodies of a skeleton shown as wire while
   * the others stay translucent (reserved envelopes already detailed).
   */
  wire?: Float32Array;
}

interface Built {
  group: THREE.Group;
  material: THREE.MeshStandardMaterial;
  finish: Finish | null;
  mesh: THREE.Mesh | null;
  /** Edges of the occurrence itself (shown only when it is drawn alone). */
  edges: THREE.LineSegments | null;
  source: MeshPayload | null;
  lines?: Float32Array;
  wire?: Float32Array;
  selected: boolean;
  /** Drawn alone (selection, hover, gizmo, excluded from the section) rather than in the batch of its part. */
  alone: boolean;
  /** Faces with their own color, drawn over the occurrence (alone or in its batch), and their signature. */
  paint: THREE.Mesh | null;
  paintKey: string;
  /** Own color of each face (index k into `faceGroups`), as last painted. */
  faceColors?: readonly (string | null)[];
  opacity: number;
  /** Picked even though transparent (see `AsmItem.pickable`). */
  pickable: boolean;
  /** Reference body (see `AsmItem.reference`), null: ordinary occurrence. */
  reference: "ghost" | "wire" | null;
  /** Visibility asked by the document (the occurrence may be shown anyway while it is located). */
  wantVisible: boolean;
  /** Instance in the batch of its finish (pooled rendering). */
  inst: { pool: Pool; id: number; src: MeshPayload; geo: THREE.BufferGeometry } | null;
}

/**
 * Regular occurrences of the same part: instanced edges, and instanced faces unless the faces are pooled (then they are
 * drawn by the batch of their finish).
 */
interface Batch {
  mesh: THREE.InstancedMesh | null;
  /** Instance matrices (those of `mesh` when there is one). */
  matrices: THREE.InstancedBufferAttribute;
  finish: Finish | null;
  lines: THREE.LineSegments;
  capacity: number;
}

/**
 * Faces of all the parts sharing a finish, in one BatchedMesh (one draw call with WEBGL_multi_draw): every occurrence
 * with a mesh has an instance there, hidden while it is drawn alone.
 */
interface Pool {
  mesh: THREE.BatchedMesh;
  /** Geometries in the pool (a part may have several: its levels of detail). */
  geos: Map<THREE.BufferGeometry, { id: number; users: number }>;
  boundsDirty: boolean;
}

interface Shared {
  geo: THREE.BufferGeometry;
  edges: THREE.BufferGeometry;
  users: number;
  batch: Batch | null;
  /** Level of detail drawn by the batch and the pool (0 fine, 1 medium, 2 coarse), see lod.ts. */
  level: number;
  /** Simplified geometries per level (undefined: not made yet, null: no gain, the finer level is drawn). */
  lods: (THREE.BufferGeometry | null | undefined)[];
  source: MeshPayload;
}

const EDGE = 0x1d2430;
const SELECT = 0x2f80ed;
const HOVER = 0xf2a33a;
/** Opacity of the other occurrences while a part is being located. */
const GHOST = 0.15;
/** Opacity of a translucent reference body (skeleton), and color of the edges of the reference bodies. */
export const REFERENCE_OPACITY = 0.22;

/**
 * First hit of a ray (hits sorted by distance) to pick a constraint element: the parts before the reference bodies
 * (skeleton) seen through, or the reverse with `referenceFirst` (Alt held); the nearest one if only one kind is hit.
 */
export function preferredHit<T>(hits: readonly T[], isReference: (h: T) => boolean, referenceFirst = false): T | undefined {
  return hits.find((h) => isReference(h) === referenceFirst) ?? hits[0];
}
const REFERENCE_EDGE = 0x5f6b7a;

/** Sets a material back to opaque (`base` < 1: transparent occurrence) or fades it to `ghost`. */
function fade(m: THREE.Material, ghost: boolean, base = 1): void {
  const o = ghost ? Math.min(base, GHOST) : base;
  if (m.opacity === o && m.transparent === o < 1) return;
  m.opacity = o;
  m.transparent = o < 1;
  m.depthWrite = o >= 1;
  m.needsUpdate = true;
}

const faceMaterial = (color: THREE.ColorRepresentation) =>
  new THREE.MeshStandardMaterial({
    color,
    metalness: 0.15,
    roughness: 0.55,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    side: THREE.DoubleSide,
  });

/**
 * Assembly layer of the view: one geometry per part, shared by all its occurrences,
 * occurrence selection and translate / rotate gizmo.
 *
 * Instanced rendering: the regular occurrences of a part are drawn by a batch (InstancedMesh for the
 * faces, instanced edges), i.e. two calls per part rather than per occurrence. Each occurrence keeps its
 * own mesh (material invisible outside the batch) for picking, snapping, sectioning and framing.
 */
export class AssemblyLayer {
  readonly root = new THREE.Group();
  /** Geometries shared by the occurrences of a same part, released (GPU) when no occurrence uses them any more. */
  private readonly geometries = new Map<MeshPayload, Shared>();
  private readonly items = new Map<string, Built>();
  /** Parts whose batch must be rebuilt. */
  private readonly dirty = new Set<MeshPayload>();
  private readonly gizmo: TransformControls;
  private gizmoTarget: string | null = null;
  private hovered: string | null = null;
  /** Occurrences highlighted from outside the view (pointer over their node in the tree). */
  private marked = new Set<string>();
  /** Occurrences to draw alone (excluded from the section: their section planes differ from those of the batch). */
  private solo: ((key: string) => boolean) | null = null;
  /** Part being located: shown (even if hidden), blinking, the other occurrences faded. */
  private locating: { keys: Set<string>; blink: boolean; ghost: boolean; timers: ReturnType<typeof setTimeout>[] } | null = null;
  /** All occurrences faded (comment being located): what lies behind shows through. */
  private seeThrough = false;
  private readonly raycaster = new THREE.Raycaster();
  /** Hit filter (section: removed material cannot be picked). */
  hitFilter: ((key: string, point: THREE.Vector3) => boolean) | null = null;
  /** Occurrence under the pointer changed (null: none). */
  onHover: ((key: string | null) => void) | null = null;
  /** Material of a finish (provided by the view: shared reflections and patterns); absent: color only. */
  finishMaterial: ((finish: Finish, color: THREE.ColorRepresentation) => THREE.MeshStandardMaterial) | null = null;
  /**
   * Faces of the regular occurrences pooled by finish (BatchedMesh): a few draw calls whatever the number of distinct
   * parts. Only worth it with WEBGL_multi_draw (otherwise one call per instance): set by the view before the first items.
   */
  pooled = false;
  private readonly pools = new Map<string, Pool>();
  /** Camera moving: batch edges hidden. */
  private moving = false;
  /** Parts whose diameter is below (world units) are hidden while the camera moves (0: none). */
  private smallBelow = 0;
  /** Triangles of the full-resolution meshes of the occurrences (heavy assembly: levels of detail). */
  private fineTriangles = 0;

  constructor(
    scene: THREE.Scene,
    private readonly camera: THREE.Camera,
    dom: HTMLElement,
    orbit: OrbitControls,
    private readonly requestRender: () => void,
    private readonly onMoved: (key: string, matrix: number[], final: boolean) => void,
  ) {
    scene.add(this.root);
    this.gizmo = new TransformControls(camera, dom);
    this.gizmo.setSize(0.8);
    this.gizmo.addEventListener("dragging-changed", (e) => {
      orbit.enabled = !(e as unknown as { value: boolean }).value;
      if (!(e as unknown as { value: boolean }).value && this.gizmoTarget) this.emit(true);
    });
    this.gizmo.addEventListener("objectChange", () => this.emit(false));
    this.gizmo.addEventListener("change", () => requestRender());
    scene.add(this.gizmo.getHelper());
  }

  get active(): boolean {
    return this.items.size > 0;
  }

  /**
   * Display mode of the view applied to the occurrences for one render (2026-12-22: the assembly ignored it, the
   * wireframe showed the shaded parts): wireframe = edges only, seen through the parts, the selected occurrences in
   * the selection color; shaded = faces without edges; shaded with edges and hidden lines: unchanged. Returns what puts
   * the objects back right after the render (picking, sections and the next frames work on the unchanged objects).
   */
  displayPass(mode: "shaded" | "shadedEdges" | "wireframe" | "hiddenLines"): () => void {
    if (!this.items.size || (mode !== "wireframe" && mode !== "shaded")) return () => {};
    const wire = mode === "wireframe";
    // Wireframe: the edges of the batches are all that is drawn of their parts. They are hidden while the camera moves
    // (heavy assembly, setMotion) and at the coarse level of detail: without them the whole assembly vanished from the
    // view during each camera move (bug 24). Shown for this render, except those of the small parts hidden while moving.
    const shown: THREE.LineSegments[] = [];
    if (wire)
      for (const g of this.geometries.values()) {
        const lines = g.batch?.lines;
        if (!lines || lines.visible || (lines.geometry as THREE.InstancedBufferGeometry).instanceCount === 0 || this.isSmallAt(g, this.smallBelow)) continue;
        lines.visible = true;
        shown.push(lines);
      }
    const hide: THREE.Object3D[] = [];
    const lines: THREE.LineBasicMaterial[] = [];
    this.root.traverseVisible((o) => {
      if (o.userData.edges) {
        // Wire reference body (skeleton): its edges are all there is to see.
        if (!wire && o.parent?.userData.reference !== "wire") hide.push(o);
        else lines.push((o as THREE.LineSegments).material as THREE.LineBasicMaterial);
      } else if (wire && (o as THREE.Mesh).isMesh) hide.push(o);
    });
    for (const o of hide) o.visible = false;
    const saved = lines.map((m) => [m, m.depthTest, m.color.getHex()] as const);
    for (const m of lines) m.depthTest = false;
    if (wire)
      for (const [key, b] of this.items) {
        const sel = b.selected || this.marked.has(key) || key === this.hovered;
        const m = b.edges?.material as THREE.LineBasicMaterial | undefined;
        // Only edges drawn in this frame (their color is put back below).
        if (sel && m && lines.includes(m)) m.color.setHex(b.selected ? SELECT : HOVER);
      }
    return () => {
      for (const o of hide) o.visible = true;
      for (const l of shown) l.visible = false;
      for (const [m, depth, color] of saved) {
        m.depthTest = depth;
        m.color.setHex(color);
      }
    };
  }

  /** True during a manipulation (the click that ends it must not change the selection). */
  get dragging(): boolean {
    return this.gizmo.dragging;
  }

  /** Pointer over a handle of the manipulator (a click there is not a click in empty space). */
  get overGizmo(): boolean {
    return !!this.gizmoTarget && this.gizmo.axis !== null;
  }

  /** Visible occurrences, for an offline rendering (path tracing): world matrix, material and face colors. */
  renderSources(): RenderSource[] {
    this.root.updateMatrixWorld(true);
    const out: RenderSource[] = [];
    for (const b of this.items.values()) {
      if (!b.group.visible || !b.mesh || b.reference) continue;
      out.push({ geometry: b.mesh.geometry, payload: b.source, matrixWorld: b.mesh.matrixWorld.clone(), material: b.material, finish: b.finish, colors: b.paintKey ? b.faceColors : undefined, opacity: b.opacity });
    }
    return out;
  }

  /** Occurrences, distinct parts and occurrences drawn alone (status bar). */
  stats(): { occurrences: number; parts: number; alone: number; pools: number; lod: [number, number, number] } {
    let alone = 0;
    for (const b of this.items.values()) if (b.alone && b.mesh && b.group.visible) alone++;
    const lod: [number, number, number] = [0, 0, 0];
    for (const g of this.geometries.values()) lod[g.level]!++;
    return { occurrences: this.items.size, parts: this.geometries.size, alone, pools: this.pools.size, lod };
  }

  /** Triangles of the occurrences at full resolution (whatever the levels of detail drawn). */
  get fullTriangles(): number {
    return this.fineTriangles;
  }

  /**
   * Levels of detail of the batches and pools (lod.ts), from the zoom of the orthographic camera (pixels per world
   * unit): each part takes the level of its projected diameter, with hysteresis. `zoom` 0: every part at full
   * resolution. The occurrences drawn alone (selection, hover, gizmo, section) always keep their fine mesh.
   */
  updateLod(zoom: number): void {
    for (const [src, g] of this.geometries) {
      const px = 2 * (g.geo.boundingSphere?.radius ?? 0) * zoom;
      const level = zoom > 0 ? lodLevel(px, g.level) : 0;
      if (level === g.level) continue;
      g.level = level;
      this.dirty.add(src);
    }
    this.flush();
  }

  /** Geometry drawn for level `level` of a part: the simplified one, or the next finer one when it saves nothing. */
  private geoAt(g: Shared, level: number): THREE.BufferGeometry {
    for (let l = level; l > 0; l--) {
      if (g.lods[l] === undefined) {
        const s = simplifyMesh(g.source, LOD_CELLS[l]!);
        let geo: THREE.BufferGeometry | null = null;
        if (s) {
          geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.BufferAttribute(s.positions, 3));
          geo.setAttribute("normal", new THREE.BufferAttribute(s.normals, 3));
          geo.setIndex(new THREE.BufferAttribute(s.indices, 1));
          geo.boundingBox = g.geo.boundingBox!.clone();
          geo.boundingSphere = g.geo.boundingSphere!.clone();
        }
        g.lods[l] = geo;
      }
      const geo = g.lods[l];
      if (geo) return geo;
    }
    return g.geo;
  }

  /**
   * Camera moving (rotation, pan, zoom): the edges of the batches are hidden, and so are the parts smaller than
   * `minDiameter` (world units, 0: none) outside the occurrences drawn alone. Back to normal with `false`.
   */
  setMotion(on: boolean, minDiameter = 0): void {
    const below = on ? minDiameter : 0;
    if (on !== this.moving) {
      this.moving = on;
      for (const g of this.geometries.values()) if (g.batch) g.batch.lines.visible = !on && g.level < 2;
    }
    if (below === this.smallBelow) return;
    const before = this.smallBelow;
    this.smallBelow = below;
    // Parts whose state changes (shown / hidden) only.
    for (const [src, g] of this.geometries) if (this.isSmallAt(g, before) !== this.isSmallAt(g, below)) this.dirty.add(src);
    this.flush();
  }

  private isSmallAt(g: Shared, below: number): boolean {
    return below > 0 && 2 * (g.geo.boundingSphere?.radius ?? Infinity) < below;
  }

  setItems(items: AsmItem[] | null): void {
    const keep = new Set((items ?? []).map((i) => i.key));
    for (const [k, b] of this.items) {
      if (keep.has(k)) continue;
      this.release(b);
      this.items.delete(k);
    }
    for (const it of items ?? []) {
      let b = this.items.get(it.key);
      if (b && (b.source !== it.mesh || b.lines !== it.lines || b.wire !== it.wire)) {
        // Part recomputed: the occurrence is rebuilt with the new geometry.
        this.release(b);
        b = undefined;
      }
      if (!b) {
        b = this.build(it);
        this.items.set(it.key, b);
        this.root.add(b.group);
      }
      // During a manipulation, the occurrence takes the pose allowed by its constraints (the manipulator recomputes
      // its own from the start of the drag at each movement).
      const m = new THREE.Matrix4().fromArray(it.matrix);
      // An occurrence moved with the gizmo is driven by position/rotation; its matrix is kept in step (attach()
      // decomposes it again).
      if (b.group.matrixAutoUpdate) {
        m.decompose(b.group.position, b.group.quaternion, b.group.scale);
        b.group.updateMatrix();
      } else b.group.matrix.copy(m);
      b.wantVisible = !it.hidden;
      b.group.visible = b.wantVisible || !!this.locating?.keys.has(it.key);
      b.selected = !!it.selected;
      if (b.finish !== (it.finish ?? null)) this.refinish(b, it.finish ?? null);
      b.material.color.set(it.color);
      b.reference = it.mesh ? (it.reference ?? null) : null;
      b.group.userData.reference = b.reference;
      b.opacity = b.reference === "wire" ? 0 : b.reference === "ghost" ? Math.min(it.opacity ?? REFERENCE_OPACITY, REFERENCE_OPACITY) : (it.opacity ?? 1);
      b.pickable = !!it.pickable;
      if (b.edges) (b.edges.material as THREE.LineBasicMaterial).color.setHex(b.reference ? REFERENCE_EDGE : EDGE);
      const ghost = this.seeThrough || (!!this.locating?.ghost && !this.locating.keys.has(it.key));
      fade(b.material, ghost, b.opacity);
      this.repaint(b, it.faceColors);
      // Painted faces take the opacity of their occurrence (they would stay opaque over a transparent body).
      if (b.paint) fade(b.paint.material as THREE.Material, ghost, b.opacity);
      this.applyEmissive(it.key, b);
      this.updateAlone(it.key, b);
      // Position, color or visibility may have changed: the batch is copied.
      if (b.source) this.dirty.add(b.source);
    }
    if (this.gizmoTarget && !keep.has(this.gizmoTarget)) this.attach(null);
    this.fineTriangles = 0;
    for (const b of this.items.values()) if (b.source) this.fineTriangles += b.source.indices.length / 3;
    this.flush();
    if (this.locating) this.applyGhost();
    this.requestRender();
  }

  /** World bounds of occurrences (hidden ones included), null: none or empty. */
  boxOf(keys: readonly string[]): THREE.Box3 | null {
    const box = new THREE.Box3();
    for (const k of keys) {
      const b = this.items.get(k);
      if (!b) continue;
      b.group.updateWorldMatrix(true, true);
      const v = b.group.visible;
      b.group.visible = true;
      box.expandByObject(b.group);
      b.group.visible = v;
    }
    return box.isEmpty() ? null : box;
  }

  /**
   * Locates occurrences: shown even if hidden, blinking in orange (about 1.5 s), the other occurrences faded
   * (about 2.5 s); then everything returns to normal. A new call replaces the one in progress.
   */
  locate(keys: readonly string[]): void {
    this.endLocate();
    const set = new Set(keys.filter((k) => this.items.has(k)));
    if (set.size === 0) return;
    const loc = { keys: set, blink: true, ghost: true, timers: [] as ReturnType<typeof setTimeout>[] };
    this.locating = loc;
    for (const k of set) this.items.get(k)!.group.visible = true;
    const relight = () => {
      for (const k of set) {
        const b = this.items.get(k);
        if (b) this.applyEmissive(k, b);
      }
      this.requestRender();
    };
    // Three blinks: on / off every 250 ms.
    for (let i = 1; i <= 6; i++) {
      loc.timers.push(
        setTimeout(() => {
          loc.blink = i % 2 === 0 && i < 6;
          relight();
        }, i * 250),
      );
    }
    loc.timers.push(setTimeout(() => this.endLocate(), 2500));
    for (const [k, b] of this.items) this.updateAlone(k, b);
    this.flush();
    this.applyGhost();
    relight();
  }

  /** Ends the location in progress (visibility, glow and opacity back to normal). */
  endLocate(): void {
    const loc = this.locating;
    if (!loc) return;
    for (const t of loc.timers) clearTimeout(t);
    loc.ghost = false;
    this.applyGhost();
    this.locating = null;
    for (const k of loc.keys) {
      const b = this.items.get(k);
      if (!b) continue;
      b.group.visible = b.wantVisible;
      this.applyEmissive(k, b);
    }
    for (const [k, b] of this.items) this.updateAlone(k, b);
    this.flush();
    this.requestRender();
  }

  /** Fades all the occurrences (true) or gives them back their opacity (false). */
  setSeeThrough(on: boolean): void {
    if (on === this.seeThrough) return;
    this.seeThrough = on;
    this.applyGhost();
    this.requestRender();
  }

  /** Fades (or restores) every occurrence other than the located ones, batches included. */
  private applyGhost(): void {
    const loc = this.locating;
    const on = !!loc?.ghost || this.seeThrough;
    for (const [k, b] of this.items) {
      const ghost = this.seeThrough || (on && !loc!.keys.has(k));
      fade(b.material, ghost, b.opacity);
      if (b.edges) fade(b.edges.material as THREE.Material, ghost);
      if (b.paint) fade(b.paint.material as THREE.Material, ghost, b.opacity);
      b.group.traverse((o) => {
        if (o !== b.edges && (o as THREE.LineSegments).isLineSegments) fade((o as THREE.LineSegments).material as THREE.Material, ghost);
      });
    }
    for (const g of this.geometries.values()) {
      if (!g.batch) continue;
      if (g.batch.mesh) fade(g.batch.mesh.material as THREE.Material, on);
      fade(g.batch.lines.material as THREE.Material, on);
    }
    for (const p of this.pools.values()) fade(p.mesh.material as THREE.Material, on);
  }

  /** Moves occurrences already displayed (animation): matrices only, without rebuilding or repainting. */
  setMatrices(matrices: Record<string, number[]>): void {
    const m = new THREE.Matrix4();
    for (const [key, matrix] of Object.entries(matrices)) {
      const b = this.items.get(key);
      if (!b) continue;
      m.fromArray(matrix);
      if (b.group.matrixAutoUpdate) m.decompose(b.group.position, b.group.quaternion, b.group.scale);
      else b.group.matrix.copy(m);
      if (b.source) this.dirty.add(b.source);
    }
    this.flush();
    this.requestRender();
  }

  /** Attaches the gizmo to an occurrence (or detaches it). */
  attach(key: string | null, mode: "translate" | "rotate" = "translate"): void {
    const prev = this.gizmoTarget ? this.items.get(this.gizmoTarget) : undefined;
    this.gizmoTarget = key;
    if (prev) this.updateAlone(prev.group.userData.asmKey as string, prev);
    const b = key ? this.items.get(key) : undefined;
    if (b) {
      // TransformControls acts on position/quaternion: the occurrence matrix is decomposed.
      b.group.matrixAutoUpdate = true;
      b.group.matrix.decompose(b.group.position, b.group.quaternion, b.group.scale);
      this.updateAlone(key!, b);
      this.gizmo.attach(b.group);
      this.gizmo.setMode(mode);
    } else {
      this.gizmo.detach();
    }
    this.flush();
    this.requestRender();
  }

  setGizmoMode(mode: "translate" | "rotate"): void {
    this.gizmo.setMode(mode);
  }

  /** Occurrence under the pointer (normalized coordinates), with the hit point and the face hit. */
  pick(ndc: THREE.Vector2): { key: string; point: THREE.Vector3; faceIndex: number } | null {
    this.raycaster.setFromCamera(ndc, this.camera);
    // A transparent occurrence (stock of the CAM workbench) or a reference body (skeleton) lets clicks through to what it
    // contains; one made transparent by the user (pickable) is picked like an opaque one.
    const meshes = [...this.items.values()].filter((b) => b.group.visible && b.mesh && (b.opacity >= 1 || b.pickable) && !b.reference).map((b) => b.mesh!);
    for (const hit of this.raycaster.intersectObjects(meshes, false)) {
      const key = hit.object.parent?.userData.asmKey as string | undefined;
      if (!key || hit.faceIndex == null) continue;
      if (this.hitFilter && !this.hitFilter(key, hit.point)) continue;
      return { key, point: hit.point, faceIndex: hit.faceIndex };
    }
    return null;
  }

  setHover(key: string | null): void {
    if (key === this.hovered) return;
    const prevKey = this.hovered;
    this.hovered = key;
    this.onHover?.(key);
    for (const k of [prevKey, key]) {
      const b = k ? this.items.get(k) : undefined;
      if (!b) continue;
      this.applyEmissive(k!, b);
      this.updateAlone(k!, b);
    }
    this.flush();
    this.requestRender();
  }

  /** Occurrences highlighted like the hovered one, without the pointer being over them (tree node hovered). */
  setMarked(keys: readonly string[]): void {
    const next = new Set(keys);
    if (next.size === this.marked.size && [...next].every((k) => this.marked.has(k))) return;
    const touched = new Set([...this.marked, ...next]);
    this.marked = next;
    for (const k of touched) {
      const b = this.items.get(k);
      if (!b) continue;
      this.applyEmissive(k, b);
      this.updateAlone(k, b);
    }
    this.flush();
    this.requestRender();
  }

  /**
   * Glow of an occurrence: selection first (stronger), then hover (pointer or tree). Applied to the body and to its
   * painted faces, which have their own material and would otherwise keep their color.
   */
  private applyEmissive(key: string, b: Built): void {
    const blink = !!this.locating?.blink && this.locating.keys.has(key);
    const lit = blink || this.hovered === key || this.marked.has(key);
    const hex = blink ? HOVER : b.selected ? SELECT : lit ? HOVER : 0x000000;
    const intensity = blink ? 0.9 : b.selected ? 0.6 : 0.35;
    const paint = b.paint?.material as THREE.MeshStandardMaterial | undefined;
    for (const m of paint ? [b.material, paint] : [b.material]) {
      m.emissive.setHex(hex);
      m.emissiveIntensity = intensity;
    }
  }

  /** Occurrences to draw outside the batch (excluded from the section); called before each render. */
  setSolo(fn: ((key: string) => boolean) | null): void {
    this.solo = fn;
    for (const [key, b] of this.items) this.updateAlone(key, b);
    this.flush();
  }

  /** Visible bodies, with their color (section fill); reference bodies (skeleton) are not capped. */
  solids(): { key: string; mesh: THREE.Mesh; color: THREE.Color }[] {
    return [...this.items].filter(([, b]) => b.group.visible && b.mesh && !b.reference).map(([key, b]) => ({ key, mesh: b.mesh!, color: b.material.color }));
  }

  /**
   * Visible parts with their source mesh and world matrix (snapping of measurement points, constraint picking).
   * `reference`: body of a skeleton, picked after the parts.
   */
  snapTargets(): { key: string; mesh: THREE.Mesh; payload: MeshPayload; matrix: THREE.Matrix4; reference: boolean }[] {
    const out: { key: string; mesh: THREE.Mesh; payload: MeshPayload; matrix: THREE.Matrix4; reference: boolean }[] = [];
    for (const [key, b] of this.items) {
      if (!b.group.visible || !b.mesh || !b.source) continue;
      b.mesh.updateWorldMatrix(true, false);
      out.push({ key, mesh: b.mesh, payload: b.source, matrix: b.mesh.matrixWorld.clone(), reference: !!b.reference });
    }
    return out;
  }

  /** Bounding sphere of the whole assembly (for zoom to fit). */
  boundingSphere(): THREE.Sphere | null {
    if (this.items.size === 0) return null;
    const box = new THREE.Box3().setFromObject(this.root);
    return box.isEmpty() ? null : box.getBoundingSphere(new THREE.Sphere());
  }

  dispose(): void {
    this.endLocate();
    this.setItems(null);
    this.gizmo.dispose();
  }

  private emit(final: boolean): void {
    const b = this.gizmoTarget ? this.items.get(this.gizmoTarget) : undefined;
    if (!b || !this.gizmoTarget) return;
    b.group.updateMatrix();
    this.onMoved(this.gizmoTarget, b.group.matrix.toArray(), final);
  }

  /** Switches the occurrence between its batch and its own drawing; the affected batch is marked for rebuild. */
  private updateAlone(key: string, b: Built): void {
    const alone = !!b.mesh && (b.selected || b.opacity < 1 || this.hovered === key || this.marked.has(key) || this.gizmoTarget === key || !!this.locating?.keys.has(key) || !!this.solo?.(key));
    if (alone === b.alone) return;
    b.alone = alone;
    b.material.visible = alone;
    if (b.edges) b.edges.visible = alone;
    if (b.source) this.dirty.add(b.source);
  }

  /** Copies matrices and colors of the regular occurrences into the batch of each marked part. */
  private flush(): void {
    if (this.dirty.size === 0) return;
    const members = new Map<MeshPayload, Built[]>();
    for (const src of this.dirty) members.set(src, []);
    for (const b of this.items.values()) {
      if (!b.source || !members.has(b.source)) continue;
      if (this.pooled && b.mesh) this.syncInstance(b);
      if (b.alone || !b.group.visible) continue;
      members.get(b.source)!.push(b);
    }
    this.dirty.clear();
    for (const [src, list] of members) {
      const g = this.geometries.get(src);
      if (g) this.fillBatch(g, list);
    }
    for (const p of this.pools.values()) {
      if (!p.boundsDirty) continue;
      p.boundsDirty = false;
      p.mesh.computeBoundingBox();
      p.mesh.computeBoundingSphere();
    }
    // Batches created during a location are faded like the rest.
    if (this.locating?.ghost || this.seeThrough) this.applyGhost();
  }

  private fillBatch(g: Shared, list: Built[]): void {
    if (list.length === 0) {
      this.dropBatch(g);
      return;
    }
    // All occurrences of a part share its finish: the batch follows the first one.
    const finish = list[0]!.finish;
    if (!g.batch || g.batch.capacity < list.length || g.batch.finish !== finish) {
      const capacity = Math.max(list.length, g.batch && g.batch.finish === finish ? g.batch.capacity * 2 : 0);
      this.dropBatch(g);
      g.batch = this.makeBatch(g, capacity, finish);
    }
    const { mesh, lines, matrices } = g.batch;
    if (mesh) mesh.geometry = this.geoAt(g, g.level);
    const box = new THREE.Box3();
    const part = new THREE.Box3();
    list.forEach((b, i) => {
      if (b.group.matrixAutoUpdate) b.group.updateMatrix();
      b.group.matrix.toArray(matrices.array, i * 16);
      mesh?.setColorAt(i, b.material.color);
      box.union(part.copy(g.geo.boundingBox!).applyMatrix4(b.group.matrix));
    });
    (lines.geometry as THREE.InstancedBufferGeometry).instanceCount = list.length;
    matrices.needsUpdate = true;
    // Coarse level: the part is a few dozen pixels across, its edges would only blur it.
    lines.visible = !this.moving && g.level < 2;
    // Bounds of the instances: framing (Box3.setFromObject) and off-screen culling.
    lines.geometry.boundingBox = box;
    lines.geometry.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    if (!mesh) return;
    mesh.count = list.length;
    mesh.instanceColor!.needsUpdate = true;
    mesh.boundingBox = box.clone();
    mesh.boundingSphere = lines.geometry.boundingSphere.clone();
    // Small part hidden while the camera moves.
    mesh.visible = !this.isSmallAt(g, this.smallBelow);
  }

  private makeBatch(g: Shared, capacity: number, finish: Finish | null): Batch {
    let mesh: THREE.InstancedMesh | null = null;
    let matrices: THREE.InstancedBufferAttribute;
    if (this.pooled) {
      // Faces drawn by the pool of their finish: matrices of the edges only.
      matrices = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 16), 16);
      matrices.setUsage(THREE.DynamicDrawUsage);
    } else {
      // White: the color of each occurrence comes from its instance.
      mesh = new THREE.InstancedMesh(g.geo, this.materialOf(finish, 0xffffff), capacity);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.setColorAt(0, new THREE.Color(0xffffff));
      matrices = mesh.instanceMatrix;
    }
    // Edges: instanced geometry that reads the matrices of the face batch (same attribute, uploaded once).
    // Position attribute distinct from that of the lone occurrences, so that the batch can be released without touching them.
    const lg = new THREE.InstancedBufferGeometry();
    lg.setAttribute("position", new THREE.BufferAttribute(g.edges.getAttribute("position").array, 3));
    lg.setAttribute("instanceMatrix", matrices);
    const lm = new THREE.LineBasicMaterial({ color: EDGE });
    // Enables the shader instancing block (normally reserved for InstancedMesh).
    lm.defines = { USE_INSTANCING: "" };
    const lines = new THREE.LineSegments(lg, lm);
    lines.userData.edges = true;
    this.root.add(lines);
    if (mesh) this.root.add(mesh);
    return { mesh, matrices, lines, capacity, finish };
  }

  /** Pool of a finish, created on demand (small, it grows as parts come in). */
  private pool(finish: Finish | null): Pool {
    const key = finish ?? "";
    let p = this.pools.get(key);
    if (!p) {
      const mesh = new THREE.BatchedMesh(64, 1 << 16, 3 << 16, this.materialOf(finish, 0xffffff));
      mesh.userData.finish = key;
      p = { mesh, geos: new Map(), boundsDirty: true };
      this.pools.set(key, p);
      this.root.add(mesh);
      if (this.locating?.ghost || this.seeThrough) this.applyGhost();
    }
    return p;
  }

  /** Geometry of a part in a pool (added on first use, the pool grows if needed). */
  private poolGeometry(p: Pool, geo: THREE.BufferGeometry): number {
    const e = p.geos.get(geo);
    if (e) {
      e.users++;
      return e.id;
    }
    const nv = geo.getAttribute("position").count;
    const ni = geo.getIndex()!.count;
    const m = p.mesh;
    if (m.unusedVertexCount < nv || m.unusedIndexCount < ni) {
      // Space of deleted parts first, then a larger buffer.
      m.optimize();
      if (m.unusedVertexCount < nv || m.unusedIndexCount < ni) {
        const inner = m as unknown as { _maxVertexCount: number; _maxIndexCount: number };
        m.setGeometrySize(Math.max(inner._maxVertexCount * 2, inner._maxVertexCount + nv), Math.max(inner._maxIndexCount * 2, inner._maxIndexCount + ni));
      }
    }
    const id = m.addGeometry(geo);
    p.geos.set(geo, { id, users: 1 });
    return id;
  }

  /** Instance of an occurrence in the pool of its finish: created or moved, then matrix, color and visibility copied. */
  private syncInstance(b: Built): void {
    const src = b.source!;
    const g = this.geometries.get(src);
    // Level of detail of the part: another geometry of the pool.
    const geo = g ? this.geoAt(g, g.level) : b.mesh!.geometry;
    if (b.inst && (b.inst.src !== src || b.inst.geo !== geo || b.inst.pool !== this.pools.get(b.finish ?? ""))) this.dropInstance(b);
    if (!b.inst) {
      const pool = this.pool(b.finish);
      const gid = this.poolGeometry(pool, geo);
      const m = pool.mesh;
      const inner = m as unknown as { _instanceInfo: unknown[]; _availableInstanceIds: unknown[] };
      if (inner._instanceInfo.length >= m.maxInstanceCount && inner._availableInstanceIds.length === 0) m.setInstanceCount(m.maxInstanceCount * 2);
      b.inst = { pool, id: m.addInstance(gid), src, geo };
    }
    const { pool, id } = b.inst;
    if (b.group.matrixAutoUpdate) b.group.updateMatrix();
    pool.mesh.setMatrixAt(id, b.group.matrix);
    pool.mesh.setColorAt(id, b.material.color);
    pool.mesh.setVisibleAt(id, !b.alone && b.group.visible && !(g && this.isSmallAt(g, this.smallBelow)));
    pool.boundsDirty = true;
  }

  /** Removes the instance of an occurrence (and its geometry, then the pool, when nothing uses them any more). */
  private dropInstance(b: Built): void {
    const inst = b.inst;
    if (!inst) return;
    b.inst = null;
    const { pool, id, geo } = inst;
    pool.mesh.deleteInstance(id);
    pool.boundsDirty = true;
    const e = pool.geos.get(geo);
    if (e && --e.users === 0) {
      pool.mesh.deleteGeometry(e.id);
      pool.geos.delete(geo);
    }
    if (pool.geos.size === 0) {
      this.root.remove(pool.mesh);
      pool.mesh.dispose();
      (pool.mesh.material as THREE.Material).dispose();
      this.pools.delete(pool.mesh.userData.finish as string);
    }
  }

  private dropBatch(g: Shared): void {
    const bt = g.batch;
    if (!bt) return;
    this.root.remove(bt.lines);
    if (bt.mesh) {
      this.root.remove(bt.mesh);
      bt.mesh.dispose();
      (bt.mesh.material as THREE.Material).dispose();
    }
    bt.lines.geometry.dispose();
    (bt.lines.material as THREE.Material).dispose();
    g.batch = null;
  }

  /** Removes an occurrence from the scene and releases what belongs to it (and the shared geometry, if it was the last user). */
  private release(b: Built): void {
    this.dropInstance(b);
    disposePaint(b.paint);
    this.root.remove(b.group);
    b.group.traverse((o) => {
      const line = o as THREE.LineSegments;
      if (!line.isLineSegments) return;
      (line.material as THREE.Material).dispose();
      const array = line.geometry.getAttribute("position")?.array;
      if ((b.lines && array === b.lines) || (b.wire && array === b.wire)) line.geometry.dispose();
    });
    b.material.dispose();
    const g = b.source ? this.geometries.get(b.source) : undefined;
    if (!g) return;
    if (--g.users === 0) {
      this.dropBatch(g);
      g.geo.disposeBoundsTree?.();
      g.geo.dispose();
      for (const l of g.lods) l?.dispose();
      g.edges.dispose();
      this.geometries.delete(b.source!);
      this.dirty.delete(b.source!);
    } else {
      this.dirty.add(b.source!);
    }
  }

  private shared(m: MeshPayload): Shared {
    let g = this.geometries.get(m);
    if (!g) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(m.positions, 3));
      geo.setAttribute("normal", new THREE.BufferAttribute(m.normals, 3));
      geo.setIndex(new THREE.BufferAttribute(m.indices, 1));
      geo.computeBoundsTree({ indirect: true });
      geo.computeBoundingSphere();
      geo.computeBoundingBox();
      const edges = new THREE.BufferGeometry();
      edges.setAttribute("position", new THREE.BufferAttribute(m.edges, 3));
      g = { geo, edges, users: 0, batch: null, level: 0, lods: [], source: m };
      this.geometries.set(m, g);
    }
    g.users++;
    return g;
  }

  private build(it: AsmItem): Built {
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;
    group.userData.asmKey = it.key;
    if (it.lines?.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(it.lines, 3));
      const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: it.lineColor ?? 0x8a4fc7 }));
      l.renderOrder = 2;
      group.add(l);
    }
    if (it.wire?.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(it.wire, 3));
      const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: REFERENCE_EDGE }));
      l.raycast = () => {};
      group.add(l);
    }
    const finish = it.finish ?? null;
    const material = this.materialOf(finish, it.color);
    const base = { group, material, finish, source: it.mesh, lines: it.lines, wire: it.wire, selected: !!it.selected, alone: true, paint: null, paintKey: "", opacity: 1, pickable: false, reference: null, wantVisible: !it.hidden, inst: null };
    if (!it.mesh) return { ...base, mesh: null, edges: null };
    const { geo, edges } = this.shared(it.mesh);
    const mesh = new THREE.Mesh(geo, material);
    const edgeLines = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: EDGE }));
    edgeLines.userData.edges = true;
    group.add(mesh, edgeLines);
    return { ...base, mesh, edges: edgeLines };
  }

  private materialOf(finish: Finish | null, color: THREE.ColorRepresentation): THREE.MeshStandardMaterial {
    return (finish && this.finishMaterial?.(finish, color)) || faceMaterial(color);
  }

  /** Changes the finish of an occurrence: new material (same visibility), batch of its part to rebuild. */
  private refinish(b: Built, finish: Finish | null): void {
    const material = this.materialOf(finish, b.material.color);
    material.visible = b.material.visible;
    b.material.dispose();
    b.material = material;
    b.finish = finish;
    if (b.mesh) b.mesh.material = material;
    if (b.source) this.dirty.add(b.source);
  }

  /** Recreates the paint layer of an occurrence if its face colors have changed. */
  private repaint(b: Built, colors: (string | null)[] | undefined): void {
    const key = colors?.some((c) => c) ? colors.join(",") : "";
    if (key === b.paintKey) return;
    b.faceColors = colors;
    disposePaint(b.paint);
    b.paint = b.mesh && b.source && key ? paintMesh(b.mesh.geometry, b.source, colors!) : null;
    if (b.paint) b.group.add(b.paint);
    b.paintKey = key;
    if (b.paint) this.applyEmissive(b.group.userData.asmKey as string, b);
  }
}
