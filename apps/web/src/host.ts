import { createSignal, type Component } from "solid-js";
import type { AssemblyDocument, Feature as PartFeature, FixtureDefinition, MachineDefinition, PartDocument } from "@solidus-cad/sdk";
import type { Feature } from "./license.ts";
import type { Viewer } from "@solidus-cad/viewer";
import type { RibbonGroup } from "./components/DeclarativeRibbon.tsx";
import type { RibbonEditableProps, RibbonGroupSpec, RibbonItemSpec } from "./components/RibbonEditable.tsx";

/**
 * Application extension points for the modules (CAM…) compiled with it (`CAD_EXTENSIONS`, see
 * vite-extensions.js). The core knows no module: it consults these registries. A module registers when its
 * `AppExtension` is activated (before the first render); everything is reactive, so the registration order
 * does not matter for the interface.
 *
 * Modules are first-party (same build repository, same types): they import the application's internal modules
 * through the `@app/*` alias. Third-party plugins go through `definePlugin` (@solidus-cad/sdk) instead.
 */

// --- Re-edit guards ----------------------------------------------------------------------

/** Guard of a function type (paid module): calls `run` if the right is granted, otherwise explains the refusal. */
export type EditGuard = (run: () => void) => void;

const [editGuards, setEditGuards] = createSignal<Record<string, EditGuard>>({});

/**
 * Functions of these types are modified (re-edit, dimensions in the view) only through `guard`: the commands of a
 * module's ribbon are already guarded; re-editing an existing function goes through here.
 */
export function registerEditGuard(types: readonly string[], guard: EditGuard): void {
  setEditGuards((g) => ({ ...g, ...Object.fromEntries(types.map((t) => [t, guard])) }));
}

/** Runs `run` under the guard of the function type, if it has one. */
export function guardEdit(type: string, run: () => void): void {
  const guard = editGuards()[type];
  if (guard) guard(run);
  else run();
}

// --- Links between documents -----------------------------------------------------------------------------------

/** New dependency between two documents (application ids): `from` will use `to` (occurrence inserted, derive feature). */
export interface DocLinkRequest {
  kind: "component" | "derive";
  from: string;
  to: string;
}
/** Message refusing the link (it would close a cycle a module knows of, e.g. in the project graph), or null. */
export type LinkGuard = (link: DocLinkRequest) => string | null;

const [linkGuards, setLinkGuards] = createSignal<Record<string, LinkGuard>>({});

export function registerLinkGuard(id: string, guard: LinkGuard): void {
  setLinkGuards((g) => ({ ...g, [id]: guard }));
}

/** First refusal of the registered guards (null: the link may be made). A guard that throws says nothing. */
export function linkRefusal(link: DocLinkRequest): string | null {
  for (const g of Object.values(linkGuards())) {
    try {
      const m = g(link);
      if (m) return m;
    } catch {
      // a broken guard never blocks the modeling
    }
  }
  return null;
}

// --- File importers --------------------------------------------------------------------------

/**
 * Format read by a module in File › Import (STL, OBJ, 3MF of the mesh module): `exts` in lower case with the dot.
 * `load` receives the file and opens or modifies the documents itself (license checks included).
 */
export interface FileImporter {
  id: string;
  exts: readonly string[];
  load(fileName: string, data: Uint8Array): void | Promise<void>;
}

const [importers, setImporters] = createSignal<readonly FileImporter[]>([]);

export function registerFileImporter(importer: FileImporter): void {
  setImporters((list) => [...list.filter((i) => i.id !== importer.id), importer]);
}

/** Importer of a file name (by its extension), if a module reads it. */
export function importerOf(fileName: string): FileImporter | undefined {
  const lower = fileName.toLowerCase();
  return importers().find((i) => i.exts.some((e) => lower.endsWith(e)));
}

export const importedExtensions = (): string[] => importers().flatMap((i) => [...i.exts]);

// --- Document types ------------------------------------------------------------------------

/** Document type provided by a module (CAM program…) and plugged into the workspace. */
export interface DocKindExtension {
  kind: string;
  /** Icon and name shown in the document tabs. */
  icon: string;
  label: () => string;
  /** The document becomes active / is no longer active / stays open but its history may be compressed. */
  enter(id: string): void;
  leave(id: string): void;
  pack(activeId: string): void;
  /** Content to compare to detect changes; source document (part) it depends on. */
  doc(id: string): object | undefined;
  source(id: string): string | undefined;
  /** Is document `id` (part, assembly) used by a document of this type? */
  usesDoc(id: string): boolean;
  forget(id: string): void;
  /** Saves the active document; false if the user cancels. */
  save(): Promise<boolean>;
  /** Opens the most recent document of this type, or creates one. */
  openOrCreate(): void;
  /** Paid function required to create a document of this type. */
  feature?: Feature;
  /** Creation from the "+" menu of the tabs. */
  create?(): void;
  /** File extensions opened by this type (".vcam") and how they are loaded. */
  files?: { ext: string; load(data: Uint8Array): void }[];
  /** Kinematics shown when this document type is active (machine of the program). */
  machine?: () => MachineDefinition | FixtureDefinition | null;
  machineAsm?: () => AssemblyDocument | null;
  /** Drawing linked to this document, if it is open (a quote points back to the drawing it comes from). */
  drawingId?(id: string): string | undefined;
  /** Label of the creation entry of the "+" menu (default: `label`). */
  newLabel?: () => string;
  /** Workbench whose deactivation (module choice) hides the creation entries, e.g. "drawing". */
  module?: string;
  /** No checkpoints for this type (tab context menu). */
  noCheckpoints?: boolean;
  /** A part or assembly dragged onto a tab of this type (Documents panel, tabs): accepted / dropped. */
  acceptsDrop?(sourceId: string): boolean;
  drop?(targetId: string, sourceId: string): void;
  /** Entry of the context menu of a part or assembly tab: creates a document of this type from it. */
  createFrom?: { label: () => string; run(sourceId: string): void };
}

const [kinds, setKinds] = createSignal<readonly DocKindExtension[]>([]);

export function registerDocKind(k: DocKindExtension): void {
  setKinds((all) => [...all.filter((x) => x.kind !== k.kind), k]);
}
export const docKind = (kind: string): DocKindExtension | undefined => kinds().find((k) => k.kind === kind);
export const docKinds = (): readonly DocKindExtension[] => kinds();

// --- Interface components -------------------------------------------------------------------

export interface Slots {
  /** Dialog windows, permanently rendered at the root of the application (they hide themselves). */
  dialogs: { id: string; component: Component };
  /** Left panel: the first one whose `when()` is true replaces the default tree. */
  leftPanels: { id: string; when: () => boolean; component: Component };
  /** Banner above the assembly tree (editing context of a machine). */
  assemblyBanners: { id: string; component: Component };
  /** Buttons of the 3D view toolbar. */
  viewportTools: { id: string; component: Component };
  /** Floating panels of the 3D view. */
  viewportOverlays: { id: string; component: Component };
  /**
   * Replaces the 3D view (kept mounted, hidden) while `when()` is true: drawing sheet. Several true at once: the highest
   * `priority` (default 0) wins (the Project view over the sheet of the active drawing).
   */
  centerViews: { id: string; when: () => boolean; component: Component; priority?: number };
  /** Footer of the central area, below the 3D view (timeline of a motion study). */
  centerFooters: { id: string; when: () => boolean; component: Component };
  /** Extra column to the right of the 3D view (quote scene). */
  stages: { id: string; when: () => boolean; component: Component };
  /** Right panel: the first one whose `when()` is true replaces the Documents/Library panel. */
  rightPanels: { id: string; when: () => boolean; component: Component };
  /**
   * Tab of the right band (AI assistant…), after the built-in tabs: SVG icon (24×24), label, legend shown by the
   * tips pane, panel width while open (CSS length, default 250px), class of the panel body and position (built-in tabs:
   * tips 0, documents 20, properties 30, appearance 40; default 100).
   */
  rightTabs: { id: string; icon: string; label: () => string; legend?: () => string; width?: string; bodyClass?: string; order?: number; component: Component; /** Count shown on the icon (things waiting: invitations…); 0 / null: none. */ badge?: () => number | null };
  /** CSS class added to the application (`app`), the work area (`workspace`) or the central area (`center`) while `when()` is true. */
  classes: { id: string; target: "app" | "workspace" | "center"; name: string; when: () => boolean };
  /**
   * Entries added by a module to the context menu of an assembly occurrence (tree and 3D view), after the frequent
   * actions: `items` receives the top-level occurrence id and returns nothing when it does not concern the module.
   */
  componentMenuItems: { id: string; items: (componentId: string) => { label: string; run: () => void }[] };
  /**
   * Indicator drawn in the row of a top-level occurrence of the assembly tree, before the visibility button (person
   * taking care of the part, version followed or frozen…): `componentId` of the active assembly.
   */
  componentBadges: { id: string; component: Component<{ componentId: string }> };
  /** Indicator drawn in a document tab, after its name (branch of a versioned project…). */
  docTabBadges: { id: string; component: Component<{ docId: string }> };
  /**
   * Entries added by a module to the context menu of a body of the part (Bodies of the tree), before Delete: `items`
   * receives the body id and returns nothing when it does not concern the module.
   */
  bodyMenuItems: { id: string; items: (bodyId: string) => { label: string; run: () => void }[] };
  /**
   * Command group added by a module at the end of the ribbon of a part workbench (`bench`: "part", "sheetmetal"…), by
   * increasing `order`: commands of the command registry (`commandRegistry.add`), hidden when the module is absent.
   */
  benchRibbonGroups: { id: string; bench: string; order?: number; group: RibbonGroup };
  /** Called when the 3D view is created; optionally returns a cleanup function. */
  viewerBinders: { id: string; bind: (viewer: Viewer) => void | (() => void) };
  /** Editor drawn over the 3D view, which receives the viewer (welded frame editor…), while `when()` is true. */
  viewerEditors: { id: string; when: () => boolean; component: Component<{ viewer: Viewer }> };
  /** Extra field of Settings › Appearance (activation code of the themes…), after the accents. */
  appearanceFields: { id: string; component: Component };
  /** Indicator of the status bar (license, update…), at its right end. */
  statusFlags: { id: string; component: Component };
  /** Items of the status bar (bottom), before the unit: buttons or indicators of a module, by increasing `order`. */
  statusItems: { id: string; order?: number; component: Component };
  /** Menu of the menu bar, before the built-in menus (desktop downloads…): open state and actions given by the bar. */
  menuBarMenus: { id: string; component: Component<{ open: boolean; toggle(): void; hover(): void; close(): void }> };
  /** Button at the right end of the menu bar, after the bug report (profile and sign-in of the account module…). */
  menuBarEnd: { id: string; order?: number; component: Component };
  /** Unused since the Home tab replaced the first-startup wizard; kept for modules built against older versions. */
  firstRunBanners: { id: string; component: Component };
  /** Card of the Home tab's side column (account…), by increasing `order`; replaced by a tip from the sixth opening. */
  homeCards: { id: string; order?: number; component: Component };
  /**
   * Question asked in the Home tab from the `from`-th opening of the application while `pending()` (create an account…):
   * one question per opening, the first pending one; "Later" asks it again at the next opening, none from the sixth.
   * `hidesCard`: id of a `homeCards` card hidden while the question is shown (same subject).
   */
  /** Section of the Home tab's main column, after the community models (community projects…), by increasing `order`. */
  homeSections: { id: string; order?: number; component: Component };
  homeQuestions: { id: string; from: number; order?: number; hidesCard?: string; pending: () => boolean; title: () => string; text: () => string; component: Component<{ done: () => void }> };
  /** Paragraph of the About window, after its text (licence agreement of the official builds…). */
  aboutItems: { id: string; component: Component };
  /** Banner under the menu bar (read-only state…). */
  appBanners: { id: string; component: Component };
  /**
   * Button of the Motion tab contributed by another module (photorealistic render…), in groups after the built-in
   * ones: `groupLabel` names its group, `needs` a feature the core checks before `run` (lock shown without it).
   */
  motionTools: { id: string; group: string; groupLabel: () => string; label: () => string; title?: () => string; icon: string; order?: number; needs?: string; pressed?: () => boolean; enabled?: () => boolean; run: () => void };
  /**
   * Tool offered to the AI assistants (chat of the AI tab and MCP server, local or online) by a module: `id` is the tool
   * name, `spec` its description and JSON schema (French, as the built-in tools), `run` executes it on the open documents.
   */
  aiTools: { id: string; spec: AiToolSpec; run: (args: Record<string, unknown>) => Promise<AiToolOutcome> };
  /**
   * Tab of the bottom bar of the viewer mode (viewer/ViewerApp.tsx: phone, viewer.cadycam.com), after the built-in ones
   * (tree 10, comments 20, measure 30, drawings 50) by increasing `order`: SVG path(s) of a 24×24 icon, label, shown
   * while `when()`; `component` fills the bottom sheet while the tab is open.
   */
  viewerTabs: { id: string; order?: number; icon: string; label: () => string; when: () => boolean; component: Component };
}

/** Description of an AI tool: same form as the built-in tools of the AI module. */
export interface AiToolSpec {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  /** MCP annotations (title, read-only, destructive, idempotent, external world): sent to MCP clients only. */
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}

/** Result of an AI tool: text (often JSON) and images (base64). */
export interface AiToolOutcome {
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  isError?: boolean;
}

type Store = { [S in keyof Slots]: Slots[S][] };
const [store, setStore] = createSignal<Store>({ dialogs: [], leftPanels: [], assemblyBanners: [], viewportTools: [], viewportOverlays: [], centerFooters: [], stages: [], rightPanels: [], rightTabs: [], classes: [], viewerBinders: [], componentMenuItems: [], componentBadges: [], docTabBadges: [], bodyMenuItems: [], benchRibbonGroups: [], viewerEditors: [], appearanceFields: [], statusFlags: [], statusItems: [], menuBarMenus: [], menuBarEnd: [], firstRunBanners: [], homeCards: [], homeSections: [], homeQuestions: [], appBanners: [], centerViews: [], aboutItems: [], motionTools: [], aiTools: [], viewerTabs: [] });

export function contribute<S extends keyof Slots>(slot: S, item: Slots[S]): void {
  setStore((s) => ({ ...s, [slot]: [...(s[slot] as { id: string }[]).filter((x) => x.id !== item.id), item] }) as Store);
}
export const contributions = <S extends keyof Slots>(slot: S): Slots[S][] => store()[slot];

// --- Server of the official builds ------------------------------------------------------------------------

/** Server and token of the signed-in user, provided by the account module (`ctx.library` of the extensions). */
export interface LibraryAccess {
  url: string;
  /** Current token, as is. */
  accessToken(): string | null;
  /** Token valid for the request to come, renewed if needed; null when signed out or if it cannot be renewed for now. */
  freshToken?(): Promise<string | null>;
}
const [libraryAccess, setLibraryAccessSignal] = createSignal<LibraryAccess | null>(null);
export { libraryAccess };
export function setLibraryAccess(a: LibraryAccess): void {
  setLibraryAccessSignal(a);
}

// --- Customisable ribbon (core 3.2) --------------------------------------------------------------------

export type { RibbonEditableProps, RibbonGroupSpec, RibbonItemSpec };

/**
 * Customisable ribbon body for the modules' own tabs (right-click → Customise the ribbon…, hidden tools, groups moved
 * and renamed, user layout per `bench`). Each button needs a stable `id`, each group too: they key the user layout.
 * Version 1: `Ribbon` takes RibbonEditableProps.
 *
 * Absent from cores before 3.2: a module that must still build and run against them looks it up at runtime,
 * `Reflect.get(hostModule, "editableRibbon")` (`import * as hostModule from "@app/host.ts"`), and keeps its own
 * rendering when it is missing or returns null.
 */
export interface EditableRibbonApi {
  version: 1;
  Ribbon: Component<RibbonEditableProps>;
}
let ribbonApi: EditableRibbonApi | null = null;
/** Set by the core (RibbonEditable.tsx, loaded with the built-in workbenches). */
export function provideEditableRibbon(api: EditableRibbonApi): void {
  ribbonApi = api;
}
export const editableRibbon = (): EditableRibbonApi | null => ribbonApi;

// --- Startup -------------------------------------------------------------------------------------------

/**
 * Asynchronous work of a module awaited before the first render (local license or activation codes read back), so that
 * locked workbenches or themes do not flash. Registered from `activate`; a failure is ignored (logged).
 */
const startups: (() => Promise<void> | void)[] = [];
export function registerStartup(fn: () => Promise<void> | void): void {
  startups.push(fn);
}
export async function runStartup(): Promise<void> {
  for (const f of startups) {
    try {
      await f();
    } catch (e) {
      console.error(e);
    }
  }
}

// --- Right band ---------------------------------------------------------------------------

/** Tab of the right band asked by a module (Home › community projects → Project tab); RightPanel opens it. */
const [rightTabRequest, setRightTabRequest] = createSignal<{ id: string; at: number } | null>(null);
export { rightTabRequest };
export const showRightTab = (id: string): void => void setRightTabRequest({ id, at: performance.now() });

// --- Named actions --------------------------------------------------------------------------

/**
 * Actions a module provides to the core ("catalog.machines", "project.publish", "frame.start", "library.pick"…), with
 * optional arguments (identifiers, callback). The interface shows the button or command only if the action exists.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ModuleAction = (...args: any[]) => void;
const [actions, setActions] = createSignal<Readonly<Record<string, ModuleAction>>>({});

export function registerModuleAction(id: string, run: ModuleAction): void {
  setActions((a) => ({ ...a, [id]: run }));
}
export const hasModuleAction = (id: string): boolean => id in actions();
export const runModuleAction = (id: string, ...args: unknown[]): void => actions()[id]?.(...args);

/**
 * Sign-in of the account, for a module whose action needs one (« Sign in » button): the account module registers the
 * action `account.signIn` (opens its sign-in dialog). `canSignIn` is reactive; `requestSignIn` is false when absent.
 */
export const SIGN_IN_ACTION = "account.signIn";
export const canSignIn = (): boolean => hasModuleAction(SIGN_IN_ACTION);
export function requestSignIn(): boolean {
  if (!canSignIn()) return false;
  runModuleAction(SIGN_IN_ACTION);
  return true;
}

// --- Feature recognition of an imported STEP ---------------------------------------------------------------

/**
 * Rebuild of a STEP part as native features (kernel recognition, see core/analysis/recognize.cpp), provided by a
 * module: the STEP import dialog offers it only when one is registered, behind the right `STEP_RECOGNITION_FEATURE`.
 * `doc` is a part whose last feature imports the STEP; the result lists the features to add after it (base as a new
 * body, then pockets, holes, chamfers, fillets) and the number of elements left unrecognized, or null when no base
 * was recognized.
 */
export type StepRecognizer = (doc: PartDocument) => Promise<{ features: PartFeature[]; unrecognized: number } | null>;
export const STEP_RECOGNITION_FEATURE = "utilities";
const [stepRecognizer, setStepRecognizer] = createSignal<StepRecognizer | null>(null);
export { stepRecognizer };
export function registerStepRecognizer(fn: StepRecognizer): void {
  setStepRecognizer(() => fn);
}

// --- Runner of the design tools ------------------------------------------------------------------------

/**
 * Runner of the design tools of the AI assistants (`runTool(name, args)` of the AI module, which also dispatches to
 * the `aiTools` of the modules): lets another module (film studio) replay tool calls. Null without the AI module.
 */
export type ToolRunner = (name: string, args: Record<string, unknown>) => Promise<AiToolOutcome>;
const [toolRunner, setToolRunnerSignal] = createSignal<ToolRunner | null>(null);
export { toolRunner };
export function registerToolRunner(fn: ToolRunner): void {
  setToolRunnerSignal(() => fn);
}

// --- Open project ---------------------------------------------------------------------------------

/**
 * Folder of the open project, given by the Project module: absolute path on the desktop, a folder relative to the
 * web folder ("" for its root); null when no project is open. The AI tools resolve the paths they are given from it.
 */
let projectRootFn: (() => string | null) | null = null;
export function registerProjectRoot(fn: (() => string | null) | null): void {
  projectRootFn = fn;
}
export const projectRoot = (): string | null => projectRootFn?.() ?? null;

/**
 * A document file was moved or renamed by the application (AI tools: rename_document, save_document as): the
 * Project module moves the document of the project with it (`.cadycam/project.json`), its versions kept.
 */
export type DocMoveListener = (from: string, to: string, name: string) => Promise<void> | void;
const moveListeners: DocMoveListener[] = [];
export function onDocMoved(fn: DocMoveListener): void {
  moveListeners.push(fn);
}
export async function notifyDocMoved(from: string, to: string, name: string): Promise<void> {
  for (const fn of moveListeners) await fn(from, to, name);
}

// --- Keyboard of a module editing mode -------------------------------------------------------------

/**
 * Editing mode of a module (welded frame…) that owns the keyboard while `active()`: `key` receives the
 * normalised key ("enter", "escape"…) and returns true if it handled it. Shortcuts of the registry still apply
 * (scope given by `registerContextProvider` or keymap/scopes.ts); other keys are swallowed.
 */
export interface KeyMode {
  id: string;
  active(): boolean;
  key(key: string): boolean;
}
const [keyModes, setKeyModes] = createSignal<readonly KeyMode[]>([]);
export function registerKeyMode(m: KeyMode): void {
  setKeyModes((all) => [...all.filter((x) => x.id !== m.id), m]);
}
export const activeKeyMode = (): KeyMode | undefined => keyModes().find((m) => m.active());

// --- Overlays (analysis…) and editing contexts (motion study…) ---------------------------------------

/** Workspace overlaid on the document (Calculation): the core knows whether it is active and can close it without knowing it. */
export interface OverlayExtension {
  id: string;
  isOn(): boolean;
  close(): void;
}
const [overlays, setOverlays] = createSignal<readonly OverlayExtension[]>([]);
export function registerOverlay(o: OverlayExtension): void {
  setOverlays((all) => [...all.filter((x) => x.id !== o.id), o]);
}
export const moduleOverlayOn = (): boolean => overlays().some((o) => o.isOn());
export function closeModuleOverlays(): void {
  for (const o of overlays()) if (o.isOn()) o.close();
}

/** Editing contexts to finish by returning to the Assembly workspace (end of a motion study…). */
const [contextClosers, setContextClosers] = createSignal<readonly (() => void)[]>([]);
export function registerContextCloser(fn: () => void): void {
  setContextClosers((all) => [...all, fn]);
}
export function closeModuleContexts(): void {
  for (const f of contextClosers()) f();
}

/** Body of the part hidden by a module (volume calculation displays its mesh instead). */
const [bodyHiders, setBodyHiders] = createSignal<readonly (() => boolean)[]>([]);
export function registerBodyHider(fn: () => boolean): void {
  setBodyHiders((all) => [...all, fn]);
}
export const moduleHidesBody = (): boolean => bodyHiders().some((f) => f());

/** Shortcut context provided by a module (key of CONTEXTS, keymap/registry.ts); the first non-null one wins. */
const [contextProviders, setContextProviders] = createSignal<readonly (() => string | undefined)[]>([]);
export function registerContextProvider(fn: () => string | undefined): void {
  setContextProviders((all) => [...all, fn]);
}
export const moduleContext = (): string | undefined => {
  for (const f of contextProviders()) {
    const c = f();
    if (c) return c;
  }
  return undefined;
};
