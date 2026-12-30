import { createResource, createSignal, For, Show } from "solid-js";
import { canSignIn, requestSignIn } from "@app/host.ts";
import { setMessage } from "@app/store.ts";
import { openViewerTab } from "@app/viewer/tabs.ts";
import { tt } from "./texts.ts";
import { listMine, listPublic, loadViewerProject, openViewerDoc, viewable, viewerSignedIn, type ViewerProject } from "./viewer.ts";

/**
 * Projects tab of the viewer mode (phone): sign-in, the account's online projects and the public ones; a project shows
 * its published documents, a tap opens one read-only (viewer.ts).
 */

const KIND_ICON: Record<string, string> = { part: "◇", assembly: "⧉", drawing: "▤" };

export function ViewerProjects() {
  // Follows the sign-in (dialog of the account module): read again when the account signs in.
  const [mine] = createResource(viewerSignedIn, () => listMine().catch(() => null));
  const [pub] = createResource(() => listPublic().catch(() => null));
  const [project, setProject] = createSignal<ViewerProject | null>(null);
  const [busy, setBusy] = createSignal(false);

  const openProject = async (id: string) => {
    setBusy(true);
    try {
      setProject(await loadViewerProject(id));
    } catch (e) {
      console.warn("[viewer] project:", e);
      setMessage(tt("viewer.error"));
    } finally {
      setBusy(false);
    }
  };
  const openDoc = async (p: ViewerProject, docId: string) => {
    setBusy(true);
    setMessage(tt("viewer.opening"));
    try {
      if (await openViewerDoc(p, docId)) openViewerTab(null);
    } catch (e) {
      console.warn("[viewer] document:", e);
      setMessage(tt("viewer.error"));
    } finally {
      setBusy(false);
    }
  };

  const Row = (p: { name: string; sub?: string; icon: string; onOpen: () => void }) => (
    <li class="vw-row">
      <button class="vw-row-name" disabled={busy()} onClick={p.onOpen}>
        <span class="vw-row-icon">{p.icon}</span>
        {p.name}
        <Show when={p.sub}>
          <span class="vw-row-sub"> · {p.sub}</span>
        </Show>
      </button>
    </li>
  );

  return (
    <div class="vw-projects">
      <Show
        when={project()}
        fallback={
          <>
            <Show when={!viewerSignedIn()}>
              <div class="vw-signin">
                <p class="vw-hint">{tt("viewer.signInHint")}</p>
                <Show when={canSignIn()}>
                  <button class="btn primary vw-big" onClick={() => requestSignIn()}>
                    {tt("viewer.signIn")}
                  </button>
                </Show>
              </div>
            </Show>
            <Show when={viewerSignedIn()}>
              <div class="vw-section-title">{tt("viewer.mine")}</div>
              <Show when={!mine.loading} fallback={<p class="vw-hint">{tt("viewer.loading")}</p>}>
                <Show when={mine() !== null} fallback={<p class="vw-hint">{tt("viewer.error")}</p>}>
                  <Show when={mine()?.length} fallback={<p class="vw-hint">{tt("viewer.none")}</p>}>
                    <ul class="vw-list">
                      <For each={mine()!}>{(p) => <Row name={p.name} sub={String(p.documents)} icon="▣" onOpen={() => void openProject(p.id)} />}</For>
                    </ul>
                  </Show>
                </Show>
              </Show>
            </Show>
            <div class="vw-section-title">{tt("viewer.public")}</div>
            <Show when={!pub.loading} fallback={<p class="vw-hint">{tt("viewer.loading")}</p>}>
              <Show when={pub() !== null} fallback={<p class="vw-hint">{tt("viewer.error")}</p>}>
                <Show when={pub()?.length} fallback={<p class="vw-hint">{tt("viewer.none")}</p>}>
                  <ul class="vw-list">
                    <For each={pub()!}>{(p) => <Row name={p.name} sub={p.owner} icon={p.official ? "★" : "▣"} onOpen={() => void openProject(p.id)} />}</For>
                  </ul>
                </Show>
              </Show>
            </Show>
          </>
        }
      >
        {(p) => (
          <>
            <div class="vw-actions">
              <button class="btn" onClick={() => setProject(null)}>
                ‹ {tt("viewer.back")}
              </button>
            </div>
            <div class="vw-section-title">{p().name}</div>
            <Show when={p().docs.some(viewable)} fallback={<p class="vw-hint">{tt("viewer.noDocs")}</p>}>
              <ul class="vw-list">
                <For each={p().docs.filter(viewable)}>{(d) => <Row name={d.name} icon={KIND_ICON[d.kind] ?? "▫"} onOpen={() => void openDoc(p(), d.id)} />}</For>
              </ul>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
