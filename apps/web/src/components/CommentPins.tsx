import { createEffect, createSignal, Index, on, onCleanup, Show } from "solid-js";
import type { CommentAnchor, DocComment } from "@solidus-cad/sdk";
import type { Viewer } from "@solidus-cad/viewer";
import { t } from "../i18n.ts";
import { activeKind } from "../workspace.ts";
import { state } from "../store.ts";
import { anchorAt, locatingPin, openComments, pendingAnchor, pinning, pinPlace, pinsShown, setFocusedComment, setPendingAnchor, setPinning, showComment, togglePins } from "../comments3d.ts";
import { comments, editComments, pinNumbers } from "./CommentsPanel.tsx";

interface PinView {
  id: string;
  label: string;
  x: number;
  y: number;
  hidden: boolean;
  lost: boolean;
  kind: "message" | "task" | "done" | "pending";
  text: string;
  comment?: DocComment;
}

/** Pins of the comments pinned in the 3D view, and picking of a place for a comment. */
export function CommentPins(props: { viewer: Viewer }) {
  const [tick, setTick] = createSignal(0);
  onCleanup(props.viewer.onViewChange(() => setTick((x) => x + 1)));

  // Picking cancelled when the document changes or on Escape.
  createEffect(on([activeKind, () => state.doc.id], () => setPinning(null), { defer: true }));
  createEffect(on(activeKind, () => setPendingAnchor(null), { defer: true }));
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && pinning()) {
      e.stopPropagation();
      setPinning(null);
    }
  };
  window.addEventListener("keydown", onKey, true);
  onCleanup(() => window.removeEventListener("keydown", onKey, true));

  const view = (id: string, a: CommentAnchor, rest: Omit<PinView, "id" | "x" | "y" | "hidden" | "lost">): PinView | null => {
    const place = pinPlace(props.viewer, a);
    if (!place) return null;
    const s = props.viewer.worldToScreen({ x: place.p[0], y: place.p[1], z: place.p[2] });
    return { id, ...s, hidden: props.viewer.isHidden(place.p), lost: place.lost, ...rest };
  };

  const pins = (): PinView[] => {
    void tick();
    const located = locatingPin();
    if (!pinsShown() && !pinning() && !located) return [];
    const numbers = pinNumbers();
    const out: PinView[] = [];
    for (const c of comments()) {
      // Pins hidden: only the one being located is shown.
      if (!c.anchor || (!pinsShown() && !pinning() && c.id !== located)) continue;
      const kind = c.task ? (c.done ? "done" : "task") : "message";
      const p = view(c.id, c.anchor, { label: String(numbers.get(c.id)), kind, text: c.text, comment: c });
      if (p) out.push(p);
    }
    const pending = pendingAnchor();
    const p = pending && view("pending", pending, { label: "+", kind: "pending", text: t("cmt.pinned") });
    if (p) out.push(p);
    return out;
  };

  const place = (e: MouseEvent) => {
    const a = anchorAt(props.viewer, e.clientX, e.clientY);
    const target = pinning();
    if (!a || !target) return;
    if (target === "new") setPendingAnchor(a);
    else
      editComments((l) => {
        const c = l.find((x) => x.id === target);
        if (c) c.anchor = a;
      });
    setPinning(null);
    openComments(target === "new");
  };

  // The wheel still zooms during the picking.
  const forwardWheel = (e: WheelEvent) => props.viewer.element.querySelector("canvas")?.dispatchEvent(new WheelEvent("wheel", e));

  return (
    <>
      <Index each={pins()}>
        {(p) => (
          <button
            class={`comment-pin3d ${p().kind}`}
            classList={{ hidden: p().hidden, lost: p().lost, locating: p().id === locatingPin() }}
            style={{ left: `${p().x}px`, top: `${p().y}px` }}
            title={p().lost ? `${t("cmt.pinLost")}\n${p().text}` : p().text}
            onClick={() => {
              const c = p().comment;
              if (!c) return openComments(true);
              setFocusedComment(c.id);
              openComments();
              showComment(c);
            }}
          >
            {p().label}
          </button>
        )}
      </Index>
      <Show when={pinning()}>
        <div class="pin-catcher" onClick={place} onWheel={forwardWheel} onContextMenu={(e) => (e.preventDefault(), setPinning(null))} />
        <div class="pin-hint">{t("cmt.pinHint")}</div>
      </Show>
    </>
  );
}

/** Button of the view tools: shows or hides the pins (only when the document has some). */
export function CommentPinsToggle() {
  const count = () => comments().filter((c) => c.anchor).length;
  return (
    <Show when={count() > 0}>
      <button classList={{ pressed: pinsShown() }} aria-pressed={pinsShown()} title={t("cmt.pinsToggle")} onClick={togglePins}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
          <path d="M12 21s-6-5.7-6-11a6 6 0 0 1 12 0c0 5.3-6 11-6 11z" />
          <circle cx="12" cy="10" r="2.2" />
        </svg>
        {count()}
      </button>
    </Show>
  );
}
