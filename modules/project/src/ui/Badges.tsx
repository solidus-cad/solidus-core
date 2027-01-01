import { Show } from "solid-js";
import { activeGrant } from "@app/license.ts";
import { MAIN, shortId } from "../engine/index.ts";
import { bannerFor, branchLabel, dismissBanner, docStatus, editedDoc, linkOf, occurrenceOf, proposeEdit, updateOccurrence } from "./store.ts";
import { tt } from "./texts.ts";
import { BadgePills } from "./DocBadges.tsx";
import { personColor } from "./who-store.ts";

/** Initials of a name ("Marie Curie" → "MC"). */
export const initials = (name: string): string =>
  name
    .split(/[\s._@-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

/** Avatar of the person taking care of a document, in their color of the project (« who works on what »; asleep: grey). */
export function Avatar(p: { name: string; dormant?: boolean; title: string }) {
  return (
    <span class="prj-avatar" classList={{ dormant: !!p.dormant }} style={{ background: personColor(p.name, !!p.dormant) }} title={p.title} data-testid="prj-avatar">
      {initials(p.name)}
    </span>
  );
}

/** Reservation avatar of a project document, if any. */
function ReservationMark(p: { docId: string }) {
  const st = () => docStatus(p.docId);
  return (
    <Show when={st().info}>
      {(i) => (
        <Avatar
          name={i().reservation.by}
          dormant={st().state === "dormant"}
          title={[
            tt(st().state === "dormant" ? "occ.dormant" : "occ.reserved").replace("{user}", i().reservation.by),
            i().reservation.message,
          ]
            .filter(Boolean)
            .join(" — ")}
        />
      )}
    </Show>
  );
}

/** Assembly tree: who takes care of the occurrence's document, frozen version and "new version available". */
export function OccurrenceBadge(p: { componentId: string }) {
  const o = () => occurrenceOf(p.componentId);
  return (
    <Show when={o()}>
      {(x) => (
        <span class="prj-occ" data-testid="prj-occ" data-mode={x().status.mode}>
          <BadgePills docId={x().link.doc.id} dots />
          <ReservationMark docId={x().link.doc.id} />
          <Show when={x().link.branch && x().link.branch !== MAIN}>
            <span class="prj-chip fork" title={tt("occ.branch").replace("{branch}", x().link.branch!)}>
              ⎇
            </span>
          </Show>
          <Show when={x().status.mode === "frozen"}>
            <span class="prj-frozen" data-testid="prj-frozen" title={tt("occ.frozen").replace("{v}", shortId(x().status.version!))}>
              📌{shortId(x().status.version!)}
            </span>
            <Show when={x().status.updateAvailable}>
              <button
                class="link-btn derive-badge prj-update"
                data-testid="prj-update"
                title={tt("occ.update").replace("{n}", String(x().status.behind))}
                onClick={(e) => {
                  e.stopPropagation();
                  void updateOccurrence(p.componentId);
                }}
                onDblClick={(e) => e.stopPropagation()}
              >
                ⟳
              </button>
            </Show>
          </Show>
        </span>
      )}
    </Show>
  );
}

/** Document tab: branch or read-only version, and who takes care of it. */
export function TabBadge(p: { docId: string }) {
  const l = () => linkOf(p.docId);
  return (
    <Show when={l()}>
      {(x) => (
        <>
          <Show when={x().snapshot}>
            <span class="prj-chip" data-testid="prj-tab-snapshot" title={tt("tab.snapshot").replace("{v}", shortId(x().snapshot!))}>
              🔒{shortId(x().snapshot!)}
            </span>
          </Show>
          <Show when={x().branch && x().branch !== MAIN}>
            <span class="prj-chip fork" data-testid="prj-tab-branch" title={tt("occ.branch").replace("{branch}", x().branch!)}>
              ✎ {branchLabel(x().branch, x().doc.id)}
            </span>
          </Show>
          <Show when={x().branch === MAIN}>
            <ReservationMark docId={x().doc.id} />
          </Show>
        </>
      )}
    </Show>
  );
}

/** Banner when opening a document someone else is taking care of: continue anyway, or fork. */
export function ReservationBanner() {
  const info = () => bannerFor(editedDoc());
  return (
    <Show when={info()}>
      {(i) => (
        <div class="prj-banner" role="status" data-testid="prj-banner">
          <Avatar name={i().reservation.by} title={i().reservation.by} />
          <span>
            {tt(i().sinceDays < 1 ? "banner.textToday" : "banner.text").replace("{user}", i().reservation.by).replace("{days}", String(i().sinceDays))}
            <Show when={i().reservation.message}> — « {i().reservation.message} »</Show>
          </span>
          <button class="btn" onClick={() => dismissBanner(i().reservation.docId)}>
            {tt("banner.continue")}
          </button>
          <button class="btn primary" onClick={() => void proposeEdit(editedDoc())}>
            {tt("banner.fork")}
          </button>
        </div>
      )}
    </Show>
  );
}

/**
 * Status bar: the Premium tools are offered here (active document of an official project of the team, official-grant.ts).
 * Discreet, gone as soon as the document is no longer one of the project.
 */
export function OfficialGrantBadge() {
  return (
    <Show when={activeGrant()?.id === "project.official"}>
      <span class="status-flag prj-official-grant" data-testid="prj-official-grant" title={tt("grant.badgeTitle")}>
        ★ {tt("grant.badge")}
      </span>
    </Show>
  );
}
