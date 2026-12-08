import { createSignal } from "solid-js";
import type { CommentAnchor, DocComment } from "@solidus-cad/sdk";
import type { Viewer } from "@solidus-cad/viewer";
import { activeKind, leafMatrix, locateComponent } from "./workspace.ts";
import { getViewer } from "./store.ts";
import { invRigid } from "./assembly/flex.ts";

/**
 * Comments pinned in the 3D view: picking of the place, position of the pins after a recompute or a move of the
 * occurrence, links between the pins and the Comments tab.
 */

type Vec3 = [number, number, number];

/** Picking of a place in progress: for the comment being written ("new") or for an existing comment (its id). */
export const [pinning, setPinning] = createSignal<string | null>(null);
/** Place picked for the comment being written. */
export const [pendingAnchor, setPendingAnchor] = createSignal<CommentAnchor | null>(null);
/** Pins shown in the view. */
export const [pinsShown, setPinsShown] = createSignal(localStorage.getItem("solidus.commentPins") !== "0");
/** Comment to bring into view in the Comments tab (click on its pin). */
export const [focusedComment, setFocusedComment] = createSignal<string | null>(null);
/** Request to open the Comments tab (and focus the new comment field when `compose`). */
export const [commentsRequest, setCommentsRequest] = createSignal<{ compose: boolean; n: number } | null>(null);

export function togglePins(): void {
  const on = !pinsShown();
  setPinsShown(on);
  localStorage.setItem("solidus.commentPins", on ? "1" : "0");
}

/** Opens the Comments tab; `compose`: focus on the new comment field. */
export function openComments(compose = false): void {
  setCommentsRequest({ compose, n: (commentsRequest()?.n ?? 0) + 1 });
}

/** Point × 4×4 matrix (three.js convention, column-major). */
function apply(m: readonly number[], p: Vec3): Vec3 {
  return [0, 1, 2].map((i) => m[i]! * p[0] + m[4 + i]! * p[1] + m[8 + i]! * p[2] + m[12 + i]!) as Vec3;
}

/** Place of the model under a screen point (client coordinates), null: empty space. */
export function anchorAt(viewer: Viewer, clientX: number, clientY: number): CommentAnchor | null {
  if (activeKind() === "assembly") {
    const rect = viewer.element.getBoundingClientRect();
    const hit = viewer.pickAssemblyAt(clientX - rect.left, clientY - rect.top);
    const m = hit && leafMatrix(hit.key);
    return hit && m ? { occ: hit.key, p: apply(invRigid(m), hit.point) } : null;
  }
  if (activeKind() !== "part") return null;
  const hit = viewer.faceAt(clientX, clientY);
  if (!hit) return null;
  const ref = viewer.faceRefOf(hit.index);
  return { p: hit.point, ...(ref ? { ref: JSON.parse(JSON.stringify(ref)) } : {}) };
}

export interface PinPlace {
  /** Current position in the view (world coordinates). */
  p: Vec3;
  /** Face of the part no longer found: the pin stays at its last known place. */
  lost: boolean;
  /** Face of the current mesh (part). */
  face?: number;
}

/** Current place of a pin; null: not shown in this document (occurrence removed, assembly pin in a part…). */
export function pinPlace(viewer: Viewer, a: CommentAnchor): PinPlace | null {
  if (a.occ !== undefined) {
    if (activeKind() !== "assembly") return null;
    const m = leafMatrix(a.occ);
    return m ? { p: apply(m, a.p), lost: false } : null;
  }
  if (activeKind() !== "part") return null;
  if (!a.ref) return { p: a.p, lost: false };
  const hit = viewer.matchFace(a.ref);
  if (!hit) return { p: a.p, lost: true };
  // The face moved (dimension changed upstream): the pin moves with its representative point.
  return { p: [0, 1, 2].map((i) => a.p[i]! + hit.p[i]! - a.ref!.p[i]!) as Vec3, lost: false, face: hit.index };
}

/** True when the anchor no longer designates anything in the model. */
export function anchorLost(viewer: Viewer | null, c: DocComment): boolean {
  if (!c.anchor || !viewer) return false;
  const place = pinPlace(viewer, c.anchor);
  return !place || place.lost;
}

let flashTimer: ReturnType<typeof setTimeout> | undefined;

/** Shows the place of a pinned comment: face or occurrence highlighted, view centered on it if it is out of sight. */
export function showComment(c: DocComment, { highlight = true }: { highlight?: boolean } = {}): void {
  const v = getViewer();
  const place = v && c.anchor ? pinPlace(v, c.anchor) : null;
  if (!v || !c.anchor || !place) return;
  if (!highlight) {
    // See-through view only: a highlighted face (earlier click on the pin) would hide what lies behind.
    clearTimeout(flashTimer);
    v.highlightFaces([]);
  } else if (c.anchor.occ !== undefined) locateComponent(c.anchor.occ, { camera: false });
  else if (place.face !== undefined) {
    v.highlightFaces([place.face]);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => v.highlightFaces([]), 1500);
  }
  const s = v.worldToScreen({ x: place.p[0], y: place.p[1], z: place.p[2] });
  const { width, height } = v.element.getBoundingClientRect();
  const inside = s.x > 0.1 * width && s.x < 0.9 * width && s.y > 0.1 * height && s.y < 0.9 * height;
  if (!inside || v.isHidden(place.p)) v.centerOn(place.p);
}

/** Comment being located: its pin blinks gently while the model is see-through. */
export const [locatingPin, setLocatingPin] = createSignal<string | null>(null);
let locateTimer: ReturnType<typeof setTimeout> | undefined;

/** Locates a pinned comment: model see-through for a moment, its pin blinking gently, view centered if needed. */
export function locateComment(c: DocComment): void {
  const v = getViewer();
  if (!v || !c.anchor || !pinPlace(v, c.anchor)) return;
  clearTimeout(locateTimer);
  setLocatingPin(c.id);
  v.setSeeThrough(true);
  showComment(c, { highlight: false });
  locateTimer = setTimeout(() => {
    setLocatingPin(null);
    getViewer()?.setSeeThrough(false);
  }, 3000);
}

/** True when the pin of the comment can be shown in the active document. */
export function pinReachable(c: DocComment): boolean {
  const v = getViewer();
  return !!v && !!c.anchor && !!pinPlace(v, c.anchor);
}
