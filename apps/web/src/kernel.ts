import type {
  ContinuitySample,
  KernelQuery,
  CurvatureKind,
  ExportFormat,
  FlatPattern,
  Interference,
  KernelClient,
  MeshPayload,
  PartDocument,
  PlacedPart,
  ProjectedView,
  RecomputeOptions,
  RecomputeResult,
  SceneItem,
  SceneView,
  ViewKind,
} from "@solidus-cad/sdk";
import { NativeKernelClient, NativeKernelEngine, tauriExchange, WasmKernelClient } from "@solidus-cad/kernel-wasm";
import { SketchSolver } from "@solidus-cad/sketch";
import gcsWasmUrl from "@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url";
import { invokeDesktop, isDesktop } from "./desktop.ts";

/**
 * Computation kernel of the application:
 *  - desktop: native cad-core (`cad-kernel` process, apps/desktop/src-tauri/src/kernel.rs), 2 to 3 times faster;
 *    falls back to the WASM cad-core if it is absent (development machine without a native build);
 *  - browser: WASM cad-core (packages/kernel-wasm).
 * The WASM cad-core requires packages/kernel-wasm/dist/kernel.wasm (`pnpm --filter @solidus-cad/kernel-wasm build:kernel`);
 * the native one, apps/desktop/src-tauri/binaries/ (`tools/build-kernel.sh native`).
 */
export function createKernel(): KernelClient {
  if (isDesktop) return new FallbackKernelClient(() => createNativeKernel(0), () => new WasmKernelClient());
  return new WasmKernelClient();
}

/** PlaneGCS of the window, shared by the native lanes (sketch preparation is synchronous, one at a time). */
let gcs: Promise<SketchSolver> | null = null;

async function createNativeKernel(lane: number): Promise<KernelClient> {
  // PlaneGCS in the window: sketch preparation stays in TypeScript; the heavy computation is in the kernel.
  const solver = await (gcs ??= SketchSolver.create(gcsWasmUrl));
  const stop = lane > 0 ? () => void invokeDesktop("kernel_stop", { lane }).catch(() => undefined) : undefined;
  return new NativeKernelClient(new NativeKernelEngine(tauriExchange(invokeDesktop, lane), solver), stop);
}

/**
 * Kernels that compute the display meshes of the parts of an assembly, several at a time: the main kernel (lane 0)
 * plus extra lanes started when parts are waiting (a `cad-kernel` process each on the desktop, a Worker each in the
 * browser), stopped after a while without work. Each lane has its own documents: only display meshes are computed
 * there; everything that reads a part's shape afterwards (export, drawing, interferences) recomputes it in the main
 * kernel, as before. Jobs run by priority (lowest first), then in order of arrival; a job still waiting for a
 * document that is requested again takes the new content.
 */
export interface MeshKernels {
  recompute(doc: PartDocument, opts: RecomputeOptions | undefined, priority: number): Promise<RecomputeResult>;
  /** Lanes that can run at the same time. */
  readonly size: number;
}

/** Extra lane idle for this long: stopped (memory of a kernel). */
const LANE_IDLE_MS = 20_000;

/**
 * Lanes: about half the cores (the interface and the browser need the others), at most 4 (memory). `cad.meshLanes`
 * in localStorage forces the number (1: the main kernel alone, as before; machine short of memory, measurements).
 */
export function laneCount(cores = globalThis.navigator?.hardwareConcurrency ?? 2): number {
  const forced = Math.floor(Number(globalThis.localStorage?.getItem("cad.meshLanes")));
  if (forced >= 1) return Math.min(8, forced);
  return Math.max(1, Math.min(4, Math.floor(cores / 2)));
}

type Waiter = { resolve: (r: RecomputeResult) => void; reject: (e: Error) => void };
interface Job {
  key: string;
  doc: PartDocument;
  opts?: RecomputeOptions;
  priority: number;
  seq: number;
  waiters: Waiter[];
}
interface Lane {
  client: KernelClient;
  busy: boolean;
  idle?: ReturnType<typeof setTimeout>;
}

export function createMeshKernels(main: KernelClient, size = laneCount(), extra: (lane: number) => KernelClient = createLaneKernel): MeshKernels {
  const lanes: Lane[] = [{ client: main, busy: false }];
  const waiting: Job[] = [];
  let seq = 0;
  /** Lanes that may be started; lowered when an extra lane cannot start. */
  let limit = size;

  function next(): Job | undefined {
    let best = -1;
    for (let i = 0; i < waiting.length; i++) {
      const j = waiting[i]!;
      if (best < 0 || j.priority < waiting[best]!.priority || (j.priority === waiting[best]!.priority && j.seq < waiting[best]!.seq)) best = i;
    }
    return best < 0 ? undefined : waiting.splice(best, 1)[0];
  }

  function freeLane(): number {
    const free = lanes.findIndex((l) => !l.busy);
    if (free >= 0) return free;
    // Every lane busy: one more is started if allowed.
    if (lanes.length >= limit) return -1;
    try {
      lanes.push({ client: extra(lanes.length), busy: false });
    } catch (e) {
      console.warn("Noyau de maillage supplémentaire indisponible :", e);
      limit = lanes.length;
      return -1;
    }
    return lanes.length - 1;
  }

  function pump(): void {
    while (waiting.length) {
      const i = freeLane();
      if (i < 0) return;
      const lane = lanes[i]!;
      const job = next()!;
      lane.busy = true;
      if (lane.idle) clearTimeout(lane.idle);
      lane.client
        .recompute(job.doc, job.opts)
        .then(
          (r) => job.waiters.forEach((w) => w.resolve(r)),
          (e: Error) => job.waiters.forEach((w) => w.reject(e)),
        )
        .finally(() => {
          lane.busy = false;
          if (i > 0) lane.idle = setTimeout(() => stopLane(i), LANE_IDLE_MS);
          pump();
        });
    }
  }

  /** Stops an idle extra lane; the last ones first, so that the lanes kept stay numbered from 0. */
  function stopLane(i: number): void {
    const lane = lanes[i];
    if (!lane || lane.busy || i !== lanes.length - 1) {
      if (lane && !lane.busy) lane.idle = setTimeout(() => stopLane(i), LANE_IDLE_MS);
      return;
    }
    lanes.pop();
    lane.client.dispose();
  }

  return {
    size,
    recompute(doc, opts, priority) {
      return new Promise((resolve, reject) => {
        const key = doc.id ?? "";
        const queued = key ? waiting.find((j) => j.key === key) : undefined;
        if (queued) {
          queued.doc = doc;
          queued.opts = opts;
          queued.priority = Math.min(queued.priority, priority);
          queued.waiters.push({ resolve, reject });
        } else waiting.push({ key, doc, opts, priority, seq: seq++, waiters: [{ resolve, reject }] });
        pump();
      });
    },
  };
}

/** Extra lane: native kernel process (WASM if it cannot start), or a WASM Worker in the browser. */
function createLaneKernel(lane: number): KernelClient {
  if (isDesktop) return new FallbackKernelClient(() => createNativeKernel(lane), () => new WasmKernelClient());
  return new WasmKernelClient();
}

/** Main kernel, or the fallback kernel if it fails to start. Requests wait until the choice is made. */
class FallbackKernelClient implements KernelClient {
  readonly ready: Promise<void>;
  private readonly target: Promise<KernelClient>;

  constructor(primary: () => Promise<KernelClient>, fallback: () => KernelClient) {
    this.target = primary()
      .then(async (k) => {
        await k.ready;
        return k;
      })
      .catch(async (e) => {
        console.warn("Noyau natif indisponible, repli sur cad-core WASM :", e);
        const k = fallback();
        await k.ready;
        return k;
      });
    this.ready = this.target.then(() => undefined);
  }

  recompute(doc: PartDocument, opts?: RecomputeOptions): Promise<RecomputeResult> {
    return this.target.then((k) => k.recompute(doc, opts));
  }

  exportShape(format: ExportFormat, docId?: string): Promise<Uint8Array> {
    return this.target.then((k) => k.exportShape(format, docId));
  }

  exportPlaced(format: ExportFormat, parts: PlacedPart[]): Promise<Uint8Array> {
    return this.target.then((k) => (k.exportPlaced ? k.exportPlaced(format, parts) : Promise.reject(new Error("Export d'assemblage non disponible avec ce noyau"))));
  }

  camMesh(doc: PartDocument, deflection: number): Promise<MeshPayload | null> {
    return this.target.then((k) => (k.camMesh ? k.camMesh(doc, deflection) : Promise.resolve(null)));
  }

  interferences(parts: PlacedPart[]): Promise<Interference[]> {
    return this.target.then((k) => (k.interferences ? k.interferences(parts) : Promise.reject(new Error("Interférences non disponibles avec ce noyau"))));
  }

  project(doc: PartDocument, views: ViewKind[]): Promise<ProjectedView[]> {
    return this.target.then((k) => (k.project ? k.project(doc, views) : Promise.reject(new Error("Mise en plan non disponible avec ce noyau"))));
  }

  projectScene(items: SceneItem[], views: SceneView[]): Promise<ProjectedView[]> {
    return this.target.then((k) => (k.projectScene ? k.projectScene(items, views) : Promise.reject(new Error("Mise en plan non disponible avec ce noyau"))));
  }

  flatPattern(doc: PartDocument): Promise<FlatPattern> {
    return this.target.then((k) => (k.flatPattern ? k.flatPattern(doc) : Promise.reject(new Error("Développé non disponible avec ce noyau"))));
  }

  surfaceAnalysis(doc: PartDocument, kind: CurvatureKind): Promise<Float32Array> {
    return this.target.then((k) => (k.surfaceAnalysis ? k.surfaceAnalysis(doc, kind) : Promise.reject(new Error("Analyse de surface non disponible avec ce noyau"))));
  }

  continuity(doc: PartDocument, edge: string): Promise<ContinuitySample[]> {
    return this.target.then((k) => (k.continuity ? k.continuity(doc, edge) : Promise.reject(new Error("Analyse de continuité non disponible avec ce noyau"))));
  }

  query(doc: PartDocument, request: KernelQuery): Promise<unknown> {
    return this.target.then((k) => (k.query ? k.query(doc, request) : Promise.reject(new Error("Analyse non disponible avec ce noyau"))));
  }

  forget(docId: string): void {
    void this.target.then((k) => k.forget?.(docId));
  }

  featureAt(docId: string, faceId: number, point: [number, number, number]): Promise<string | null> {
    return this.target.then((k) => k.featureAt?.(docId, faceId, point) ?? null);
  }

  dispose(): void {
    void this.target.then((k) => k.dispose());
  }
}
