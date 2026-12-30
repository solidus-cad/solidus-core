import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { buildProjectGraph, docNodeId, impactOf, layoutGraph, shortId, teamNode, withFollowUp, type GraphDocNode, type GraphEdge, type GraphLayoutMode, type GraphNode } from "../engine/index.ts";
import { busy, forkDocument, nowIso, openProjectDoc, project, readGraphFiles, state, versions } from "./store.ts";
import { focusNode } from "./team-store.ts";
import { hasWiki, openWiki } from "./wiki.ts";
import { BadgePills } from "./DocBadges.tsx";
import { edgePathOf, KIND_ICON, NodeBody, nodeTitle, placeNodes, sizeOf } from "./GraphDialog.tsx";
import { clampZoom, fitView, foldGraph, insertCandidates, zoomAt } from "./view-logic.ts";
import { addHere, adding, denialOf, denialText } from "./add-here.ts";
import { closeProjectView, setSubview } from "./view-state.ts";
import { tt, type ProjectKey } from "./texts.ts";

/**
 * Architecture of the project, full size in the Project tab: the product graph (documents, published interfaces, typed
 * dependencies) of the Project graph dialog, navigable (wheel zoom about the cursor, background dragged, Fit), with
 * folded sub-assemblies. A click selects a node (details on the right: state, holder, badges, version, wiki); a double
 * click opens its document in its workbench; a right click opens the menu of the node: on an assembly, a new part or
 * sub-assembly, or an existing project document, added below it (add-here.ts), the graph read again afterwards.
 */

const [mode, setMode] = createSignal<GraphLayoutMode>("tree");
const [selected, setSelected] = createSignal<string | null>(null);
const [folded, setFolded] = createSignal<ReadonlySet<string>>(new Set());
const [files, setFiles] = createSignal<Record<string, Record<string, unknown> | undefined>>({});
const [loading, setLoading] = createSignal(false);

/** Selects the node of a document (Members view, « who works on what »): the Architecture view shows its details. */
export function selectArchDoc(docId: string): void {
  setSelected(docNodeId(docId));
}

async function reload(): Promise<void> {
  setLoading(true);
  try {
    setFiles(await readGraphFiles());
  } finally {
    setLoading(false);
  }
}

/** Opens the document of a node in its workbench (the Project view gives way). */
function openNode(n: GraphNode): void {
  closeProjectView();
  void openProjectDoc(n.docId);
}

/** Tasks and comments of a node: the Tasks sub-view, filtered on it. */
function showTasks(n: GraphNode): void {
  focusNode(teamNode(n));
  setSubview("tasks");
}

export function ArchitectureView() {
  let box!: HTMLDivElement;
  const [view, setView] = createSignal({ zoom: 1, pan: { x: 0, y: 0 } });
  const [menu, setMenu] = createSignal<{ id: string; x: number; y: number } | null>(null);
  const [forkMessage, setForkMessage] = createSignal("");
  // Small dialog of « add here »: what is added under which assembly, the name typed or the document picked.
  const [adder, setAdder] = createSignal<{ node: GraphDocNode; mode: "part" | "assembly" | "existing"; x: number; y: number } | null>(null);
  const [addName, setAddName] = createSignal("");
  const [addPick, setAddPick] = createSignal("");
  const candidates = createMemo(() => (adder()?.mode === "existing" ? insertCandidates(full(), adder()!.node.id) : []));
  const openAdder = (node: GraphDocNode, mode: "part" | "assembly" | "existing", at: { x: number; y: number }) => {
    setMenu(null);
    setAddName("");
    // Kept inside the drawing area.
    const r = box.getBoundingClientRect();
    setAdder({ node, mode, x: Math.max(8, Math.min(at.x, r.width - 330)), y: Math.max(8, Math.min(at.y, r.height - 240)) });
    if (mode === "existing") setAddPick(candidates()[0]?.docId ?? "");
  };
  const submitAdd = async () => {
    const a = adder();
    if (!a || adding()) return;
    const what = a.mode === "existing" ? { existing: addPick() } : { kind: a.mode, name: addName() };
    if ("existing" in what ? !what.existing : !what.name.trim()) return;
    setAdder(null);
    if (await addHere(a.node, what)) await reload();
  };

  // Files read again each time the project changes (published versions, documents added).
  createEffect(on(() => state()?.project, () => void reload()));

  const full = createMemo(() => {
    const s = state();
    if (!s) return { nodes: [], edges: [] };
    return withFollowUp(buildProjectGraph({ project: s.project, files: files(), refs: s.refs, reservations: s.reservations, versions: versions(), now: nowIso() }), s.team);
  });
  const fold = createMemo(() => foldGraph(full(), folded()));
  const graph = () => fold().graph;
  const placed = createMemo(() => placeNodes(layoutGraph(graph(), mode()), mode()));
  const byId = createMemo(() => new Map(full().nodes.map((n) => [n.id, n])));
  const impact = createMemo(() => new Set(selected() ? impactOf(graph(), selected()!) : []));
  const nodeClass = (id: string) => (!selected() ? "" : id === selected() ? "sel" : impact().has(id) ? "hit" : "dim");
  const edgeLit = (e: GraphEdge) => !!selected() && (e.to === selected() || impact().has(e.to)) && impact().has(e.from);
  const sel = () => (selected() ? byId().get(selected()!) : undefined);

  const fit = () => {
    const r = box?.getBoundingClientRect();
    if (r) setView(fitView(placed().size, { w: r.width, h: r.height }));
  };
  // A new layout (mode, folding, first reading): fitted to the view.
  createEffect(on(() => [mode(), graph().nodes.length, folded()], () => requestAnimationFrame(fit)));

  const zoomBy = (factor: number, at?: { x: number; y: number }) => {
    const r = box.getBoundingClientRect();
    setView((v) => zoomAt(v, factor, at ?? { x: r.width / 2, y: r.height / 2 }));
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = box.getBoundingClientRect();
    zoomBy(Math.exp(-e.deltaY * 0.0015), { x: e.clientX - r.left, y: e.clientY - r.top });
  };
  // Background dragged: the drawing moves.
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest(".prj-node, .prj-arch-menu")) return;
    const start = { x: e.clientX, y: e.clientY, pan: view().pan };
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      setView((v) => ({ zoom: v.zoom, pan: { x: start.pan.x + dx, y: start.pan.y + dy } }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (!moved) setSelected(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    setMenu(null);
    setAdder(null);
  };
  onMount(() => {
    box.addEventListener("wheel", onWheel, { passive: false });
    onCleanup(() => box.removeEventListener("wheel", onWheel));
    const close = (e: KeyboardEvent) => e.key === "Escape" && (adder() ? setAdder(null) : (setMenu(null), setSelected(null)));
    window.addEventListener("keydown", close);
    onCleanup(() => window.removeEventListener("keydown", close));
  });

  const toggleFold = (id: string) =>
    setFolded((f) => {
      const next = new Set(f);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const foldAll = () => setFolded(new Set([...fold().foldable].filter((id) => full().edges.some((e) => e.kind === "occurrence" && e.to === id))));
  const forkSelected = (docId: string) => {
    const message = forkMessage();
    setForkMessage("");
    closeProjectView();
    void forkDocument(docId, message);
  };

  return (
    <div class="prj-arch" data-testid="prj-arch">
      <div class="prj-arch-bar">
        <div class="prj-graph-modes" role="radiogroup">
          <label class="check">
            <input type="radio" name="prj-arch-mode" checked={mode() === "tree"} onChange={() => setMode("tree")} />
            {tt("graph.tree")}
          </label>
          <label class="check">
            <input type="radio" name="prj-arch-mode" checked={mode() === "deps"} onChange={() => setMode("deps")} />
            {tt("graph.deps")}
          </label>
        </div>
        <span class="prj-arch-tools">
          <button class="btn" title={tt("arch.zoomOut")} aria-label={tt("arch.zoomOut")} onClick={() => zoomBy(1 / 1.25)}>
            −
          </button>
          <span class="prj-arch-zoom" data-testid="prj-arch-zoom">
            {Math.round(clampZoom(view().zoom) * 100)} %
          </span>
          <button class="btn" title={tt("arch.zoomIn")} aria-label={tt("arch.zoomIn")} onClick={() => zoomBy(1.25)}>
            +
          </button>
          <button class="btn" data-testid="prj-arch-fit" onClick={fit}>
            {tt("arch.fit")}
          </button>
          <button class="btn" data-testid="prj-arch-fold-all" disabled={!fold().foldable.size} onClick={foldAll}>
            {tt("arch.foldAll")}
          </button>
          <button class="btn" data-testid="prj-arch-unfold-all" disabled={!folded().size} onClick={() => setFolded(new Set())}>
            {tt("arch.unfoldAll")}
          </button>
          <button class="btn" disabled={loading() || busy()} onClick={() => void reload()}>
            {tt("cmd.refresh")}
          </button>
        </span>
        <span class="prj-graph-legend">
          <For each={["todo", "progress", "review", "done"] as const}>
            {(s) => (
              <span class="prj-graph-key" data-state={s}>
                {tt(`graph.state.${s}` as ProjectKey)}
              </span>
            )}
          </For>
        </span>
      </div>
      <div class="prj-arch-main">
        <div class="prj-arch-canvas" ref={box} onPointerDown={onPointerDown}>
          <Show when={graph().nodes.length} fallback={<p class="prj-hint prj-arch-empty">{tt("graph.none")}</p>}>
            <svg class="prj-graph" data-mode={mode()} width="100%" height="100%">
              <defs>
                <marker id="prj-arch-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" fill="context-stroke" />
                </marker>
              </defs>
              <g transform={`translate(${view().pan.x},${view().pan.y}) scale(${view().zoom})`}>
                <For each={graph().edges}>
                  {(e) => (
                    <path
                      class="prj-edge"
                      classList={{ lit: edgeLit(e), dim: !!selected() && !edgeLit(e), update: !!e.updateAvailable }}
                      data-kind={e.kind}
                      d={edgePathOf(e, placed().centre, byId(), mode())}
                      marker-end="url(#prj-arch-arrow)"
                    >
                      <title>{tt(`graph.edge.${e.kind}` as ProjectKey)}</title>
                    </path>
                  )}
                </For>
                <For each={graph().nodes}>
                  {(n) => {
                    const c = () => placed().centre[n.id] ?? { x: 0, y: 0 };
                    const s = sizeOf(n);
                    const doc = n.type === "document" ? (n as GraphDocNode) : null;
                    const foldable = () => fold().foldable.has(n.id);
                    const isFolded = () => folded().has(n.id);
                    return (
                      <g
                        class="prj-node"
                        classList={{ sel: nodeClass(n.id) === "sel", hit: nodeClass(n.id) === "hit", dim: nodeClass(n.id) === "dim", iface: !doc, folded: isFolded(), missing: n.type === "interface" && !!n.missing, unreadable: !!doc?.unreadable }}
                        data-node={n.id}
                        data-name={n.name}
                        data-state={doc?.state ?? "iface"}
                        transform={`translate(${c().x - s.w / 2},${c().y - s.h / 2})`}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setMenu(null);
                          setSelected(selected() === n.id ? null : n.id);
                        }}
                        onDblClick={(ev) => {
                          ev.stopPropagation();
                          if (doc) openNode(n);
                        }}
                        onContextMenu={(ev) => {
                          ev.preventDefault();
                          ev.stopPropagation();
                          setSelected(n.id);
                          const r = box.getBoundingClientRect();
                          setMenu({ id: n.id, x: ev.clientX - r.left, y: ev.clientY - r.top });
                        }}
                      >
                        <title>{nodeTitle(n, byId())}</title>
                        <NodeBody n={n} onShowTasks={(e, x) => (e.stopPropagation(), showTasks(x))} />
                        <Show when={foldable()}>
                          <g
                            class="prj-node-fold"
                            data-testid="prj-arch-fold"
                            transform={mode() === "tree" ? `translate(${s.w + 10},${s.h / 2})` : `translate(${s.w / 2},${s.h + 10})`}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              toggleFold(n.id);
                            }}
                            onDblClick={(ev) => ev.stopPropagation()}
                          >
                            <title>{isFolded() ? tt("arch.unfold").replace("{n}", String(fold().hiddenUnder[n.id] ?? 0)) : tt("arch.fold")}</title>
                            <circle r="8" />
                            <text y="4" text-anchor="middle">
                              {isFolded() ? `+${fold().hiddenUnder[n.id] ?? 0}` : "−"}
                            </text>
                          </g>
                        </Show>
                      </g>
                    );
                  }}
                </For>
              </g>
            </svg>
          </Show>
          <Show when={menu()}>
            {(m) => (
              <Show when={byId().get(m().id)}>
                {(n) => (
                  <div class="prj-arch-menu context-menu" role="menu" aria-label={tt("arch.menu")} data-testid="prj-arch-menu" style={{ left: `${m().x}px`, top: `${m().y}px` }} onPointerDown={(e) => e.stopPropagation()}>
                    <Show when={n().type === "document"}>
                      <button role="menuitem" onClick={() => (setMenu(null), openNode(n()))}>
                        {tt("arch.open")}
                      </button>
                      <button role="menuitem" onClick={() => (setMenu(null), openWiki(n().docId))}>
                        📖 {tt("wiki.button")}
                      </button>
                    </Show>
                    <button role="menuitem" onClick={() => (setMenu(null), showTasks(n()))}>
                      ☐ {tt("arch.tasks")}
                    </button>
                    <Show when={fold().foldable.has(n().id)}>
                      <button role="menuitem" onClick={() => (setMenu(null), toggleFold(n().id))}>
                        {folded().has(n().id) ? tt("arch.unfold").replace("{n}", String(fold().hiddenUnder[n().id] ?? 0)) : tt("arch.fold")}
                      </button>
                    </Show>
                    {/* An assembly: a part or a sub-assembly added below it (whoever may change the project and that assembly). */}
                    <Show when={n().type === "document" && (n() as GraphDocNode).kind === "assembly" ? (n() as GraphDocNode) : null}>
                      {(d) => {
                        const denied = () => denialOf(d());
                        const why = () => (denied() ? denialText(d(), denied()!) : undefined);
                        const at = () => ({ x: m().x, y: m().y });
                        return (
                          <>
                            <hr />
                            <button role="menuitem" data-testid="prj-arch-add-part" disabled={!!denied() || adding()} title={why()} onClick={() => openAdder(d(), "part", at())}>
                              ＋ {tt("arch.addPart")}
                            </button>
                            <button role="menuitem" data-testid="prj-arch-add-assembly" disabled={!!denied() || adding()} title={why()} onClick={() => openAdder(d(), "assembly", at())}>
                              ＋ {tt("arch.addAssembly")}
                            </button>
                            <button role="menuitem" data-testid="prj-arch-add-existing" disabled={!!denied() || adding()} title={why()} onClick={() => openAdder(d(), "existing", at())}>
                              ⤵ {tt("arch.addExisting")}
                            </button>
                            <Show when={why()}>
                              <p class="prj-hint prj-arch-menu-why" data-testid="prj-arch-add-why">
                                {why()}
                              </p>
                            </Show>
                          </>
                        );
                      }}
                    </Show>
                  </div>
                )}
              </Show>
            )}
          </Show>
          <Show when={adder()}>
            {(a) => (
              <form
                class="prj-arch-add"
                role="dialog"
                aria-label={tt(a().mode === "part" ? "add.titlePart" : a().mode === "assembly" ? "add.titleAssembly" : "add.titleExisting").replace("{name}", a().node.name)}
                data-testid="prj-arch-add-dialog"
                style={{ left: `${a().x}px`, top: `${a().y}px` }}
                onPointerDown={(e) => e.stopPropagation()}
                onSubmit={(e) => (e.preventDefault(), void submitAdd())}
              >
                <h4>{tt(a().mode === "part" ? "add.titlePart" : a().mode === "assembly" ? "add.titleAssembly" : "add.titleExisting").replace("{name}", a().node.name)}</h4>
                <Show
                  when={a().mode !== "existing"}
                  fallback={
                    <Show when={candidates().length} fallback={<p class="prj-hint">{tt("add.noCandidate")}</p>}>
                      <label>
                        {tt("add.pick")}
                        <select data-testid="prj-arch-add-pick" value={addPick()} onChange={(e) => setAddPick(e.currentTarget.value)}>
                          <For each={candidates()}>{(c) => <option value={c.docId}>{`${KIND_ICON[(c as GraphDocNode).kind] ?? "◇"} ${c.name}`}</option>}</For>
                        </select>
                      </label>
                    </Show>
                  }
                >
                  <label>
                    {tt("add.name")}
                    <input
                      type="text"
                      data-testid="prj-arch-add-name"
                      ref={(el) => requestAnimationFrame(() => el.focus())}
                      placeholder={tt(a().mode === "part" ? "add.placeholderPart" : "add.placeholderAssembly")}
                      value={addName()}
                      maxLength={80}
                      onInput={(e) => setAddName(e.currentTarget.value)}
                    />
                  </label>
                </Show>
                <p class="prj-hint">{tt("add.hint").replace("{name}", a().node.name)}</p>
                <div class="prj-actions">
                  <button type="button" class="btn" onClick={() => setAdder(null)}>
                    {tt("add.cancel")}
                  </button>
                  <button type="submit" class="btn primary" data-testid="prj-arch-add-ok" disabled={adding() || (a().mode === "existing" ? !addPick() : !addName().trim())}>
                    {tt("add.ok")}
                  </button>
                </div>
              </form>
            )}
          </Show>
          <p class="prj-hint prj-arch-hint">{tt("arch.hint")}</p>
        </div>
        <aside class="prj-arch-details" data-testid="prj-arch-details">
          <Show when={sel()} fallback={<p class="prj-hint">{tt("arch.pick")}</p>}>
            {(n) => (
              <>
                <h3>
                  {n().type === "document" ? (KIND_ICON[(n() as GraphDocNode).kind] ?? "◇") : "◇"} {n().name}
                </h3>
                <p class="prj-hint" data-testid="prj-arch-impact">
                  {tt("graph.impact").replace("{n}", String(impact().size)).replace("{name}", n().name)}
                </p>
                <Show when={n().type === "document" ? (n() as GraphDocNode) : null}>
                  {(d) => (
                    <>
                      <dl class="prj-arch-facts">
                        <dt>{tt("arch.state")}</dt>
                        <dd data-testid="prj-arch-state" data-state={d().state}>
                          {tt(`graph.state.${d().state}` as ProjectKey)}
                        </dd>
                        <dt>{tt("arch.holder")}</dt>
                        <dd>{d().holder ?? tt("arch.nobody")}</dd>
                        <dt>{tt("arch.version")}</dt>
                        <dd>
                          <Show when={d().head} fallback={tt("pane.noVersion")}>
                            v{d().versions} · <code>{shortId(d().head!)}</code>
                          </Show>
                        </dd>
                        <Show when={d().branches.length}>
                          <dt>{tt("pane.branches")}</dt>
                          <dd>{d().branches.join(", ")}</dd>
                        </Show>
                        <Show when={d().updates}>
                          <dt>↻</dt>
                          <dd>{tt("graph.updates").replace("{n}", String(d().updates))}</dd>
                        </Show>
                      </dl>
                      <p class="prj-hint prj-arch-path" title={d().path}>
                        {d().path}
                      </p>
                      <div class="prj-row">
                        <BadgePills docId={d().docId} />
                      </div>
                      <div class="prj-actions prj-arch-actions">
                        <button class="btn primary" data-testid="prj-arch-open" onClick={() => openNode(d())}>
                          {tt("arch.open")}
                        </button>
                        <button class="btn" data-testid="prj-arch-wiki" classList={{ empty: !hasWiki(d().docId) }} title={tt(hasWiki(d().docId) ? "wiki.openTitle" : "wiki.emptyTitle")} onClick={() => openWiki(d().docId)}>
                          📖 {tt("wiki.button")}
                        </button>
                        <button class="btn" onClick={() => showTasks(d())}>
                          ☐ {tt("arch.tasks")}
                        </button>
                      </div>
                      <Show when={d().head}>
                        <div class="prj-row prj-graph-fork">
                          <input type="text" aria-label={tt("graph.forkMessage")} placeholder={tt("graph.forkMessage")} value={forkMessage()} onInput={(e) => setForkMessage(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && forkSelected(d().docId)} />
                          <button class="btn" disabled={busy()} onClick={() => forkSelected(d().docId)}>
                            ⑂ {tt("graph.fork")}
                          </button>
                        </div>
                      </Show>
                    </>
                  )}
                </Show>
              </>
            )}
          </Show>
          <Show when={project()}>
            <div class="prj-graph-edges">
              <For each={["occurrence", "interface", "derive", "mate", "drawing", "cam"] as const}>
                {(k) => (
                  <span class="prj-graph-edge-key" data-kind={k}>
                    {tt(`graph.edge.${k}` as ProjectKey)}
                  </span>
                )}
              </For>
            </div>
          </Show>
        </aside>
      </div>
    </div>
  );
}
