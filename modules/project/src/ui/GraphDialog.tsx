import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import {
  buildProjectGraph,
  docNodeId,
  findCycles,
  mixedVersions,
  impactOf,
  layoutGraph,
  shortId,
  teamNode,
  withFollowUp,
  type GraphDocNode,
  type GraphEdge,
  type GraphLayout,
  type GraphLayoutMode,
  type GraphNode,
} from "../engine/index.ts";
import { busy, forkDocument, nowIso, openProjectDoc, project, readGraphFiles, state, versions } from "./store.ts";
import { focusNode } from "./team-store.ts";
import { personColor } from "./who-store.ts";
import { openWiki } from "./wiki.ts";
import { badgeLabel, badgeLook, badgesOf, badgeTitle } from "./badges-store.ts";
import { tt, type ProjectKey } from "./texts.ts";

/**
 * Project graph (dialog opened from the Project panel): documents and published interfaces, typed dependencies, in a
 * product tree or by dependencies. Colour = state (to do, in progress, to review, published), initials = who takes
 * care of it, badge = frozen occurrences with a newer version. A click shows what depends on the node (impact), a
 * double click opens the document, a right click (or a selected document) offers to fork it in one click. Computed from the files of the documents each time it opens (or is reloaded).
 */

const [open, setOpen] = createSignal(false);
const [mode, setMode] = createSignal<GraphLayoutMode>("tree");
const [selected, setSelected] = createSignal<string | null>(null);
const [files, setFiles] = createSignal<Record<string, Record<string, unknown> | undefined>>({});
const [loading, setLoading] = createSignal(false);
const [forkMessage, setForkMessage] = createSignal("");

async function reload(): Promise<void> {
  setLoading(true);
  try {
    setFiles(await readGraphFiles());
  } finally {
    setLoading(false);
  }
}

export function openGraph(): void {
  setSelected(null);
  setOpen(true);
  void reload();
}

const close = () => setOpen(false);

export const KIND_ICON: Record<string, string> = { part: "◧", assembly: "⧉", drawing: "▤", cam: "⚙" };
export const initials = (name: string) =>
  name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

export const DOC = { w: 150, h: 46 };
export const IFACE = { w: 128, h: 26 };
export const GAP = { tree: { x: 172, y: 92 }, deps: { x: 200, y: 62 } };
export const PAD = 24;

export const sizeOf = (n: GraphNode) => (n.type === "document" ? DOC : IFACE);

/** The tasks and comments of a node, in the Project panel (the graph closes). */
function showTasks(ev: MouseEvent, n: GraphNode): void {
  ev.stopPropagation();
  close();
  focusNode(teamNode(n));
}

/** Progress ring and task / comment badges of a node; a click on them opens the node's tasks and comments. */
export function FollowUp(p: { n: GraphNode; w: number; h: number; onShow?: (ev: MouseEvent, n: GraphNode) => void }) {
  const show = (e: MouseEvent) => (p.onShow ?? showTasks)(e, p.n);
  const pct = () => Math.max(0, Math.min(100, p.n.progress ?? 0));
  const R = 6;
  const C = 2 * Math.PI * R;
  return (
    <>
      <Show when={p.n.progress !== undefined}>
        <g class="prj-node-progress" data-testid="prj-graph-progress" data-value={Math.round(pct())} transform={`translate(${-R - 3},${p.h / 2})`} onClick={show}>
          <title>{tt("graph.progress").replace("{n}", String(Math.round(pct())))}</title>
          <circle class="track" r={R} />
          <circle class="bar" r={R} stroke-dasharray={`${(pct() / 100) * C} ${C}`} transform="rotate(-90)" />
        </g>
      </Show>
      <Show when={(p.n.openTasks ?? 0) > 0 || (p.n.comments ?? 0) > 0}>
        <g class="prj-node-follow" transform={`translate(4,${p.h + 3})`}>
          <Show when={(p.n.openTasks ?? 0) > 0}>
            <g data-testid="prj-graph-tasks" class="prj-badge" onClick={show}>
              <title>{tt("graph.tasks").replace("{n}", String(p.n.openTasks))}</title>
              <rect width="28" height="13" rx="6.5" />
              <text x="14" y="10" text-anchor="middle">
                ☐{p.n.openTasks}
              </text>
            </g>
          </Show>
          <Show when={(p.n.comments ?? 0) > 0}>
            <g data-testid="prj-graph-comments" class="prj-badge" onClick={show} transform={`translate(${(p.n.openTasks ?? 0) > 0 ? 32 : 0},0)`}>
              <title>{tt("graph.comments").replace("{n}", String(p.n.comments))}</title>
              <rect width="28" height="13" rx="6.5" />
              <text x="14" y="10" text-anchor="middle">
                💬{p.n.comments}
              </text>
            </g>
          </Show>
        </g>
      </Show>
    </>
  );
}

/** Badges of a document node: a colored dot each, on the top edge of the box (who set it: in the tooltip). */
export function GraphBadges(p: { docId: string }) {
  const list = () => {
    const v = badgesOf(p.docId);
    return [...(v.state ? [v.state] : []), ...v.marks].slice(0, 8);
  };
  return (
    <Show when={list().length}>
      <g class="prj-node-badges" data-testid="prj-graph-badges" transform="translate(10,0)">
        <For each={list()}>
          {(b, i) => (
            <g transform={`translate(${i() * 12},0)`} data-badge={b.id}>
              <title>{badgeTitle(b.id, b.by, b.at)}</title>
              <circle r="5" fill={badgeLook(b.id).color} aria-label={badgeLabel(b.id)} />
            </g>
          )}
        </For>
      </g>
    </Show>
  );
}

/** Box, follow-up, name, version, badges, holder and update badge of a node (dialog and Architecture view). */
export function NodeBody(p: { n: GraphNode; onShowTasks?: (ev: MouseEvent, n: GraphNode) => void }) {
  const s = sizeOf(p.n);
  const doc = p.n.type === "document" ? (p.n as GraphDocNode) : null;
  return (
    <>
      <rect class="prj-node-box" width={s.w} height={s.h} rx={doc ? 6 : s.h / 2} />
      <FollowUp n={p.n} w={s.w} h={s.h} onShow={p.onShowTasks} />
      <Show
        when={doc}
        fallback={
          <text x={s.w / 2} y={s.h / 2 + 4} text-anchor="middle">
            ◇ {p.n.name.length > 18 ? `${p.n.name.slice(0, 17)}…` : p.n.name}
          </text>
        }
      >
        {(d) => (
          <>
            <text x={8} y={18} class="prj-node-name">
              {KIND_ICON[d().kind] ?? "◇"} {d().name.length > 15 ? `${d().name.slice(0, 14)}…` : d().name}
            </text>
            <text x={8} y={36} class="prj-node-sub">
              {d().head ? `v${d().versions} · ${shortId(d().head!)}` : tt("graph.state.todo")}
              {d().branches.length ? ` · ⑂${d().branches.length}` : ""}
            </text>
            <GraphBadges docId={d().docId} />
            <Show when={d().holder}>
              <g class="prj-node-holder" data-testid="prj-graph-holder" transform={`translate(${s.w - 4},4)`}>
                <circle r="11" cx="-8" cy="8" style={{ fill: personColor(d().holder!) }} />
                <text x="-8" y="12" text-anchor="middle">
                  {initials(d().holder!)}
                </text>
              </g>
            </Show>
            <Show when={d().updates > 0}>
              <g class="prj-node-update" data-testid="prj-graph-update" transform={`translate(${s.w - 4},${s.h - 4})`}>
                <rect x="-26" y="-14" width="26" height="14" rx="7" />
                <text x="-13" y="-3" text-anchor="middle">
                  ↻{d().updates}
                </text>
              </g>
            </Show>
          </>
        )}
      </Show>
    </>
  );
}

/** Centre of each node and size of the drawing, in SVG units. */
export function placeNodes(l: GraphLayout, mode: GraphLayoutMode): { centre: Record<string, { x: number; y: number }>; size: { w: number; h: number } } {
  const gap = GAP[mode];
  const centre: Record<string, { x: number; y: number }> = {};
  for (const [id, p] of Object.entries(l.pos)) {
    centre[id] = mode === "tree" ? { x: PAD + DOC.w / 2 + p.row * gap.x, y: PAD + DOC.h / 2 + p.layer * gap.y } : { x: PAD + DOC.w / 2 + p.layer * gap.x, y: PAD + DOC.h / 2 + p.row * gap.y };
  }
  const [cols, rows] = mode === "tree" ? [l.rows, l.layers] : [l.layers, l.rows];
  return { centre, size: { w: PAD * 2 + DOC.w + Math.max(0, cols - 1) * gap.x, h: PAD * 2 + DOC.h + Math.max(0, rows - 1) * gap.y } };
}

/** Path from the dependent to its dependency, side to side. */
export function edgePathOf(e: GraphEdge, centre: Record<string, { x: number; y: number }>, byId: Map<string, GraphNode>, mode: GraphLayoutMode): string {
  const a = centre[e.from];
  const b = centre[e.to];
  const na = byId.get(e.from);
  const nb = byId.get(e.to);
  if (!a || !b || !na || !nb) return "";
  const sa = sizeOf(na);
  const sb = sizeOf(nb);
  if (mode === "tree") {
    const down = b.y >= a.y;
    const y1 = a.y + (down ? sa.h / 2 : -sa.h / 2);
    const y2 = b.y + (down ? -sb.h / 2 : sb.h / 2);
    const k = (y2 - y1) / 2;
    return `M${a.x},${y1} C${a.x},${y1 + k} ${b.x},${y2 - k} ${b.x},${y2}`;
  }
  const left = b.x <= a.x;
  const x1 = a.x + (left ? -sa.w / 2 : sa.w / 2);
  const x2 = b.x + (left ? sb.w / 2 : -sb.w / 2);
  const k = (x2 - x1) / 2;
  return `M${x1},${a.y} C${x1 + k},${a.y} ${x2 - k},${b.y} ${x2},${b.y}`;
}

/** Tooltip of a node: name, path, state, holder, versions, branches, updates. */
export function nodeTitle(n: GraphNode, byId: Map<string, GraphNode>): string {
  if (n.type === "interface") {
    const owner = byId.get(docNodeId(n.docId));
    return `${n.name} (${n.kind || "?"}) — ${owner?.type === "document" ? owner.name : ""}${n.missing ? `\n${tt("graph.missing")}` : ""}`;
  }
  const lines = [`${n.name} — ${n.path}`, tt(`graph.state.${n.state}` as ProjectKey)];
  if (n.holder) lines.push(tt("occ.reserved").replace("{user}", n.holder));
  lines.push(tt("graph.versions").replace("{n}", String(n.versions)) + (n.head ? ` · ${shortId(n.head)}` : ""));
  if (n.branches.length) lines.push(`${tt("pane.branches")} : ${n.branches.join(", ")}`);
  if (n.updates) lines.push(tt("graph.updates").replace("{n}", String(n.updates)));
  if (n.unreadable) lines.push(tt("graph.unreadable"));
  return lines.join("\n");
}

export function GraphDialog() {
  const graph = createMemo(() => {
    const s = state();
    if (!open() || !s) return { nodes: [], edges: [] };
    return withFollowUp(buildProjectGraph({ project: s.project, files: files(), refs: s.refs, reservations: s.reservations, versions: versions(), now: nowIso() }), s.team);
  });
  const layout = createMemo(() => layoutGraph(graph(), mode()));
  const placed = createMemo(() => placeNodes(layout(), mode()));
  const centre = () => placed().centre;
  const size = () => placed().size;
  const byId = createMemo(() => new Map(graph().nodes.map((n) => [n.id, n])));
  const impact = createMemo(() => new Set(selected() ? impactOf(graph(), selected()!) : []));
  const cycles = createMemo(() => findCycles(graph()));
  const mixed = createMemo(() => mixedVersions(graph()));
  const nodeClass = (id: string) => (!selected() ? "" : id === selected() ? "sel" : impact().has(id) ? "hit" : "dim");
  const edgeLit = (e: GraphEdge) => !!selected() && (e.to === selected() || impact().has(e.to)) && impact().has(e.from);

  const edgePath = (e: GraphEdge) => edgePathOf(e, centre(), byId(), mode());
  const title = (n: GraphNode) => nodeTitle(n, byId());

  const activateNode = (n: GraphNode) => {
    close();
    void openProjectDoc(n.docId);
  };

  /** Selected document with a published version: it can be forked from here. */
  const selectedDoc = () => {
    const n = selected() ? byId().get(selected()!) : undefined;
    return n?.type === "document" && (n as GraphDocNode).head ? (n as GraphDocNode) : null;
  };
  const forkSelected = (docId: string) => {
    const message = forkMessage();
    close();
    setForkMessage("");
    void forkDocument(docId, message);
  };

  const selectedName = () => {
    const n = selected() ? byId().get(selected()!) : undefined;
    return n?.name ?? "";
  };

  // Escape closes the dialog wherever the focus is (not only inside it).
  createEffect(() => {
    if (!open()) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    onCleanup(() => window.removeEventListener("keydown", onKey, true));
  });

  return (
    <Show when={open() && project()}>
      <Portal>
        <div class="dialog-backdrop" onClick={close}>
          <div
            class="dialog prj-graph-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={tt("graph.open")}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") close();
            }}
          >
            <h2>
              {tt("graph.open")} — {project()!.name}
            </h2>
            <div class="prj-graph-bar">
              <div class="prj-graph-modes" role="radiogroup">
                <label class="check">
                  <input type="radio" name="prj-graph-mode" checked={mode() === "tree"} onChange={() => setMode("tree")} />
                  {tt("graph.tree")}
                </label>
                <label class="check">
                  <input type="radio" name="prj-graph-mode" checked={mode() === "deps"} onChange={() => setMode("deps")} />
                  {tt("graph.deps")}
                </label>
              </div>
              <span class="prj-graph-legend">
                <For each={["todo", "progress", "review", "done"] as const}>
                  {(s) => (
                    <span class="prj-graph-key" data-state={s}>
                      {tt(`graph.state.${s}` as ProjectKey)}
                    </span>
                  )}
                </For>
              </span>
              <button class="btn" disabled={loading() || busy()} onClick={() => void reload()}>
                {tt("cmd.refresh")}
              </button>
            </div>
            <p class="prj-hint" data-testid="prj-graph-info">
              <Show when={selected()} fallback={tt("graph.hint")}>
                {tt("graph.impact").replace("{n}", String(impact().size)).replace("{name}", selectedName())}
              </Show>
            </p>
            <Show when={selectedDoc()}>
              {(d) => (
                <div class="prj-row prj-graph-fork" data-testid="prj-graph-fork">
                  <input type="text" aria-label={tt("graph.forkMessage")} placeholder={tt("graph.forkMessage")} value={forkMessage()} onInput={(e) => setForkMessage(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && forkSelected(d().docId)} />
                  <button class="btn" disabled={busy()} onClick={() => forkSelected(d().docId)}>
                    ⑂ {tt("graph.fork")}
                  </button>
                  <button class="btn" data-testid="prj-graph-wiki" onClick={() => {
                      const id = d().docId;
                      close();
                      openWiki(id);
                    }}>
                    📖 {tt("wiki.button")}
                  </button>
                </div>
              )}
            </Show>
            <Show when={cycles().length}>
              <p class="prj-hint warn">
                {tt("graph.cycles").replace("{list}", cycles()[0]!.map((id) => byId().get(id)?.name ?? id).join(" → "))}
              </p>
            </Show>
            <For each={mixed()}>
              {(m) => (
                <p class="prj-hint warn" data-testid="prj-mixed">
                  {tt("graph.mixed")
                    .replace("{part}", byId().get(`doc:${m.docId}`)?.name ?? m.docId)
                    .replace("{root}", byId().get(`doc:${m.root}`)?.name ?? m.root)
                    .replace("{n}", String(m.versions.length))}
                </p>
              )}
            </For>
            <div class="prj-graph-scroll">
              <Show when={graph().nodes.length} fallback={<p class="prj-hint">{tt("graph.none")}</p>}>
                <svg class="prj-graph" data-mode={mode()} width={size().w} height={size().h} viewBox={`0 0 ${size().w} ${size().h}`} onClick={() => setSelected(null)}>
                  <defs>
                    <marker id="prj-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                      <path d="M0,0 L10,5 L0,10 z" fill="context-stroke" />
                    </marker>
                  </defs>
                  <For each={graph().edges}>
                    {(e) => (
                      <path
                        class="prj-edge"
                        classList={{ lit: edgeLit(e), dim: !!selected() && !edgeLit(e), update: !!e.updateAvailable }}
                        data-kind={e.kind}
                        d={edgePath(e)}
                        marker-end="url(#prj-arrow)"
                      >
                        <title>
                          {tt(`graph.edge.${e.kind}` as ProjectKey)}
                          {e.count > 1 ? ` ×${e.count}` : ""}
                          {e.frozen ? ` · ${tt("occ.frozen").replace("{v}", shortId(e.frozen))}` : ""}
                          {e.branch ? ` · ${tt("occ.branch").replace("{branch}", e.branch)}` : ""}
                        </title>
                      </path>
                    )}
                  </For>
                  <For each={graph().nodes}>
                    {(n) => {
                      const c = () => centre()[n.id] ?? { x: 0, y: 0 };
                      const s = sizeOf(n);
                      const doc = n.type === "document" ? (n as GraphDocNode) : null;
                      return (
                        <g
                          class="prj-node"
                          classList={{ sel: nodeClass(n.id) === "sel", hit: nodeClass(n.id) === "hit", dim: nodeClass(n.id) === "dim", iface: !doc, missing: n.type === "interface" && !!n.missing, unreadable: !!doc?.unreadable }}
                          data-node={n.id}
                          data-name={n.name}
                          data-state={doc?.state ?? "iface"}
                          transform={`translate(${c().x - s.w / 2},${c().y - s.h / 2})`}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setSelected(selected() === n.id ? null : n.id);
                          }}
                          onDblClick={(ev) => {
                            ev.stopPropagation();
                            activateNode(n);
                          }}
                          onContextMenu={(ev) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            setSelected(n.id);
                          }}
                        >
                          <title>{title(n)}</title>
                          <NodeBody n={n} />
                        </g>
                      );
                    }}
                  </For>
                </svg>
              </Show>
            </div>
            <div class="prj-graph-edges">
              <For each={["occurrence", "interface", "derive", "mate", "drawing", "cam"] as const}>
                {(k) => (
                  <span class="prj-graph-edge-key" data-kind={k}>
                    {tt(`graph.edge.${k}` as ProjectKey)}
                  </span>
                )}
              </For>
            </div>
            <div class="dialog-actions">
              <button class="btn" onClick={close}>
                {tt("graph.close")}
              </button>
            </div>
          </div>
        </div>
      </Portal>
    </Show>
  );
}
