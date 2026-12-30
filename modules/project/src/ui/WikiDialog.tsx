import { createResource, createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { documentOf, pageNode, PROJECT_FORMAT, wikiPageId, type Page, type PageRevision } from "../engine/index.ts";
import { Editor, openDoc, Preview } from "./DiscussionView.tsx";
import { busy, currentUser, nowIso, project } from "./store.ts";
import { Thread } from "./TasksView.tsx";
import { BadgeBar } from "./DocBadges.tsx";
import { tt } from "./texts.ts";
import { closeWiki, docProps, saveWiki, textOfRevision, wikiDocId, wikiPage, wikiTemplate } from "./wiki.ts";

/**
 * Wiki of a document (dialog): properties read-only at the top (number, material, mass, author, last version), the page
 * (preview, editor of the discussion pages with pictures, mentions and [[part]] links), an empty page offers a
 * template in one click, the history of the page (who, when) with « See » and « Bring back this version », comments.
 */

const KIND: Record<string, string> = { part: "◧", assembly: "⧉", drawing: "▤" };

const date = (iso: string) => iso.slice(0, 16).replace("T", " ");

/** Page shown before the first save (nothing written yet). */
const blank = (docId: string, name: string): Page => {
  const now = nowIso();
  const me = currentUser();
  return { format: PROJECT_FORMAT, id: wikiPageId(docId), title: name, path: "", author: me, created: now, updatedBy: me, updated: now, text: "", doc: docId, history: [] };
};

function Props(p: { docId: string }) {
  const doc = () => documentOf(project()!, p.docId);
  const [props] = createResource(
    () => (doc() ? { d: doc()!, page: wikiPage(p.docId)?.updated } : null),
    ({ d }) => docProps(d),
  );
  const row = (label: string, value: string | undefined, id: string) => (
    <>
      <dt>{label}</dt>
      <dd data-testid={id}>{value || "—"}</dd>
    </>
  );
  return (
    <dl class="prj-wiki-props" data-testid="prj-wiki-props" aria-label={tt("wiki.props")}>
      {row(tt("wiki.p.number"), props()?.number, "prj-wiki-number")}
      {row(tt("wiki.p.material"), props()?.material, "prj-wiki-material")}
      {row(tt("wiki.p.mass"), props()?.mass != null ? `${props()!.mass!.toLocaleString(undefined, { maximumFractionDigits: 3 })} kg` : "", "prj-wiki-mass")}
      {row(tt("wiki.p.author"), props() ? `${props()!.author} · ${props()!.added.slice(0, 10)}` : "", "prj-wiki-author")}
      {row(tt("wiki.p.version"), props()?.version || tt("pane.noVersion"), "prj-wiki-version")}
    </dl>
  );
}

function History(p: { page: Page }) {
  const list = () => [...(p.page.history ?? [])].reverse();
  const [seen, setSeen] = createSignal<{ at: string; text: string | null } | null>(null);
  const see = async (r: PageRevision) => {
    if (seen()?.at === r.at) return setSeen(null);
    setSeen({ at: r.at, text: r.rev ? await textOfRevision(r.rev) : null });
  };
  const restore = async (r: PageRevision) => {
    const text = r.rev ? await textOfRevision(r.rev) : null;
    if (text === null) return;
    if (!window.confirm(tt("wiki.restoreAsk").replace("{date}", date(r.at)).replace("{user}", r.by))) return;
    if (await saveWiki(p.page.doc!, text, r.at)) setSeen(null);
  };
  return (
    <details class="prj-wiki-history" data-testid="prj-wiki-history">
      <summary>
        {tt("wiki.history")} ({list().length})
      </summary>
      <ul>
        <For each={list()}>
          {(r, i) => (
            <li data-testid="prj-wiki-rev">
              <span>
                <strong>{r.by}</strong> · {date(r.at)} · {tt("wiki.chars").replace("{n}", String(r.size))}
                <Show when={r.restored}> · {tt("wiki.restored").replace("{date}", date(r.restored!))}</Show>
                <Show when={i() === 0}> · {tt("wiki.current")}</Show>
              </span>
              <Show when={r.rev}>
                <button class="link-btn" data-testid="prj-wiki-see" onClick={() => void see(r)}>
                  {seen()?.at === r.at ? tt("wiki.hide") : tt("wiki.see")}
                </button>
                <Show when={i() > 0}>
                  <button class="link-btn" data-testid="prj-wiki-restore" disabled={busy()} onClick={() => void restore(r)}>
                    ↶ {tt("wiki.restore")}
                  </button>
                </Show>
              </Show>
              <Show when={seen()?.at === r.at}>
                <Show when={seen()!.text !== null} fallback={<p class="prj-hint">{tt("wiki.lost")}</p>}>
                  <div class="prj-wiki-old" data-testid="prj-wiki-old">
                    <Preview page={p.page} text={seen()!.text!} />
                  </div>
                </Show>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </details>
  );
}

export function WikiDialog() {
  const doc = () => {
    const id = wikiDocId();
    const p = project();
    return id && p ? (documentOf(p, id) ?? null) : null;
  };
  const [edit, setEdit] = createSignal<{ docId: string; template: boolean } | null>(null);
  const close = () => {
    setEdit(null);
    closeWiki();
  };
  return (
    <Show when={doc()} keyed>
      {(d) => {
        const page = () => wikiPage(d.id);
        const shown = () => page() ?? blank(d.id, d.name);
        const editing = () => edit()?.docId === d.id;
        const editorPage = (): Page => (edit()?.template && !shown().text.trim() ? { ...shown(), text: wikiTemplate() } : shown());
        return (
          <Portal>
            <div class="dialog-backdrop" onClick={() => !editing() && close()}>
              <div
                class="dialog prj-wiki-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={tt("wiki.title").replace("{name}", d.name)}
                data-testid="prj-wiki"
                data-doc={d.id}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape" && !editing()) close();
                }}
              >
                <h2>
                  📖 {tt("wiki.button")} —
                  <button class="link-btn prj-wiki-docname" title={tt("wiki.openDoc")} onClick={() => openDoc(d.id)}>
                    {KIND[d.kind] ?? "◇"} {d.name}
                  </button>
                </h2>
                <div class="prj-wiki-badges" data-testid="prj-wiki-badges">
                  <BadgeBar docId={d.id} />
                </div>
                <Props docId={d.id} />
                <Show when={page()}>
                  <p class="prj-hint">{tt("page.meta").replace("{author}", page()!.author).replace("{user}", page()!.updatedBy).replace("{date}", date(page()!.updated))}</p>
                </Show>
                <Show
                  when={editing()}
                  fallback={
                    <>
                      <Show
                        when={shown().text.trim()}
                        fallback={
                          <div class="prj-wiki-empty" data-testid="prj-wiki-empty">
                            <p class="prj-hint">{tt("wiki.empty")}</p>
                            <div class="prj-row">
                              <button class="btn primary" data-testid="prj-wiki-template" onClick={() => setEdit({ docId: d.id, template: true })}>
                                {tt("wiki.useTemplate")}
                              </button>
                              <button class="btn" data-testid="prj-wiki-write" onClick={() => setEdit({ docId: d.id, template: false })}>
                                {tt("wiki.write")}
                              </button>
                            </div>
                          </div>
                        }
                      >
                        <div class="prj-row">
                          <button class="btn" data-testid="prj-wiki-edit" onClick={() => setEdit({ docId: d.id, template: false })}>
                            {tt("page.edit")}
                          </button>
                        </div>
                        <div class="prj-wiki-body" data-testid="prj-wiki-body">
                          <Preview page={shown()} />
                        </div>
                      </Show>
                    </>
                  }
                >
                  <Editor page={editorPage()} onClose={() => setEdit(null)} onSave={(text) => saveWiki(d.id, text)} />
                </Show>
                <Show when={page()}>
                  {(pg) => (
                    <>
                      <History page={pg()} />
                      <details class="prj-wiki-comments">
                        <summary>{tt("page.comments")}</summary>
                        <Thread node={pageNode(pg().id)} />
                      </details>
                    </>
                  )}
                </Show>
                <div class="dialog-actions">
                  <button class="btn" data-testid="prj-wiki-close" disabled={editing()} onClick={close}>
                    {tt("tour.close")}
                  </button>
                </div>
              </div>
            </div>
          </Portal>
        );
      }}
    </Show>
  );
}
