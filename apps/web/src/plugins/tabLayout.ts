import type { I18nText } from "@solidus-cad/sdk";

/**
 * Layout of the ribbon: the steps of the design chain (header row) and their workbenches (rail at the left of the
 * ribbon body), with the icon in front of each name.
 *
 * Each step only uses what the steps to its left produce:
 *  -1. Project       Project (versioned project module): the projects, their architecture and their discussion,
 *                    first, before what they are made of; shown only to who has a project.
 *   0. Design        Part, Sheet metal, Surfaces, Mesh (+ contextual Sketch): they make parts.
 *   1. Assembly      Assembly (+ 3D sketch, Frame): puts the parts together.
 *   2. Simulation    Structures, FEM, Flow, Motion: check a part or an assembly.
 *   3. Documentation Drawing: views of a part or an assembly.
 *   4. Manufacturing CAM (+ Machine), Quoting: from the part and its drawing.
 *   5. Tools         Tools (measure, routing…), PLM: on any document.
 *   6. Plugins       tabs of third-party plugins.
 *
 * The table is kept here rather than in each module: the order of the whole ribbon reads in one place, and a module
 * keeps its own `order` only as a fallback (unknown tab).
 */

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${body}</svg>`;

/** Module icons, shared by the ribbon tabs and the module tiles (File › Plugins). */
export const MODULE_ICONS: Record<string, string> = {
  part: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>'),
  sketch: svg('<path d="M3 21h7"/><path d="M14.5 4.5l5 5L9 20H4v-5z"/><path d="M12.5 6.5l5 5"/>'),
  sheetmetal: svg('<path d="M3 17h8V9h10"/><path d="M3 17l2 3h8l-2-3M11 9l2-3h8l-2 3"/>'),
  surface: svg('<path d="M3 18c3-1 5-6 8-10s6-4 10-3"/><path d="M3 18c4 1 8 1 11-1s5-5 7-12"/><path d="M8 17.5c1-3 3-6 5-8.5"/>'),
  mesh: svg('<path d="M3 19L12 4l9 15z"/><path d="M7.5 11.5h9M12 19l-4.5-7.5M12 19l4.5-7.5"/>'),
  assembly: svg('<rect x="3" y="10" width="11" height="10" rx="1"/><path d="M10 10V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-6"/>'),
  sketch3d: svg('<path d="M5 19V5M5 19h14M5 19l-3 3"/><path d="M8 15l4-6 6 2"/><circle cx="12" cy="9" r="1"/>'),
  frame: svg('<path d="M3 20h18M4 20V6h16v14"/><path d="M4 6l8 7 8-7M12 13v7"/>'),
  structures: svg('<path d="M3 20h18M5 20V8l7-4 7 4v12M5 8l14 12M19 8 5 20"/>'),
  fem: svg('<path d="M4 4h16v16H4zM4 12h16M12 4v16M4 4l8 8 8-8M4 20l8-8 8 8"/>'),
  flow: svg('<path d="M3 8h9c3 0 3-3 0-3M3 12h14c3 0 3 4 0 4M3 16h7"/>'),
  drawing: svg('<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M7 16V9h5v7zM15 9h3M15 13h3"/>'),
  cam: svg('<path d="M12 3v8M9 11h6l-1 5h-4zM12 16v2"/><path d="M4 21h16M6 21l2-3M18 21l-2-3"/>'),
  machine: svg('<rect x="4" y="3" width="16" height="6" rx="1"/><path d="M12 9v5M10 14h4l-1 3h-2zM3 21h18M6 21v-2h12v2"/>'),
  quote: svg('<path d="M6 3h9l3 3v15H6z"/><path d="M15 3v3h3M9 10h6M9 14h6M9 18h3"/>'),
  measure: svg('<path d="M3 15L15 3l6 6L9 21z"/><path d="M7 11l2 2M10 8l2 2M13 5l2 2"/>'),
  plm: svg('<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/>'),
  motion: svg('<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="12" r="2.5"/><path d="M8.5 12h7M13 9l3 3-3 3"/>'),
  project: svg('<path d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 18V9a1.5 1.5 0 0 0-1.5-1.5h-8L9.5 5H4.5A1.5 1.5 0 0 0 3 6.5z"/><circle cx="9" cy="11.5" r="1.2"/><circle cx="9" cy="16.5" r="1.2"/><circle cx="15" cy="12.5" r="1.2"/><path d="M9 12.7v2.6M15 13.7c0 1.6-1.2 2.3-4.6 2.7"/>'),
  plugin: svg('<path d="M9 3h6v4h-6zM5 7h14v5H5zM8 12v5a4 4 0 0 0 8 0v-5M12 21v-2"/>'),
};

export interface TabPlace {
  group: number;
  order: number;
  icon: string;
}

/** Place of the known tabs: by tab id; announced tabs ("soon:x") take the place of the real tab. */
const PLACES: Record<string, TabPlace> = {
  // Single tab of its step, at the far left (step -1: never grouped, its own name in the header row).
  project: { group: -1, order: 0, icon: "project" },

  "bench:part": { group: 0, order: 0, icon: "part" },
  sketch: { group: 0, order: 1, icon: "sketch" },
  "bench:sheetmetal": { group: 0, order: 2, icon: "sheetmetal" },
  "bench:surface": { group: 0, order: 3, icon: "surface" },
  "bench:mesh": { group: 0, order: 4, icon: "mesh" },

  assembly: { group: 1, order: 0, icon: "assembly" },
  sketch3d: { group: 1, order: 1, icon: "sketch3d" },
  frame: { group: 1, order: 2, icon: "frame" },

  analysis: { group: 2, order: 0, icon: "structures" },
  fem: { group: 2, order: 1, icon: "fem" },
  flow: { group: 2, order: 2, icon: "flow" },
  // Motion study of an assembly: a study like the others, and no "Assembly › Assembly" in the Assembly step. Last: a
  // click on Simulation from a part opens Structures, not a new assembly for Motion.
  motion: { group: 2, order: 3, icon: "motion" },

  drawing: { group: 3, order: 0, icon: "drawing" },

  cam: { group: 4, order: 0, icon: "cam" },
  machine: { group: 4, order: 1, icon: "machine" },
  quote: { group: 4, order: 2, icon: "quote" },

  measure: { group: 5, order: 0, icon: "measure" },
  plm: { group: 5, order: 1, icon: "plm" },
};

/** Workbenches still in preview: a "Preview" tag next to their name in the ribbon. */
export const PREVIEW_TABS: ReadonlySet<string> = new Set(["cam", "quote"]);

const PLUGIN_GROUP = 6;

/** Steps of the design chain: name (a step holding a single workbench shows that workbench's name) and icon. */
export const STEPS: readonly { label: I18nText; icon: string }[] = [
  {
    label: { fr: "Conception", en: "Design", de: "Konstruktion", es: "Diseño", it: "Progettazione", pt: "Projeto", pl: "Projektowanie", ru: "Проектирование", cs: "Návrh", tr: "Tasarım", zh: "设计", "zh-TW": "設計", ja: "設計", ko: "설계", ar: "التصميم" },
    icon: "part",
  },
  {
    label: { fr: "Assemblage", en: "Assembly", de: "Baugruppe", es: "Ensamblaje", it: "Assieme", pt: "Montagem", pl: "Złożenie", ru: "Сборка", cs: "Sestava", tr: "Montaj", zh: "装配", "zh-TW": "組裝", ja: "アセンブリ", ko: "어셈블리", ar: "التجميع" },
    icon: "assembly",
  },
  {
    label: { fr: "Simulation", en: "Simulation", de: "Simulation", es: "Simulación", it: "Simulazione", pt: "Simulação", pl: "Symulacja", ru: "Моделирование", cs: "Simulace", tr: "Simülasyon", zh: "仿真", "zh-TW": "模擬", ja: "シミュレーション", ko: "시뮬레이션", ar: "المحاكاة" },
    icon: "fem",
  },
  {
    label: { fr: "Documentation", en: "Documentation", de: "Dokumentation", es: "Documentación", it: "Documentazione", pt: "Documentação", pl: "Dokumentacja", ru: "Документация", cs: "Dokumentace", tr: "Dokümantasyon", zh: "文档", "zh-TW": "文件", ja: "ドキュメント", ko: "문서", ar: "التوثيق" },
    icon: "drawing",
  },
  {
    label: { fr: "Fabrication", en: "Manufacturing", de: "Fertigung", es: "Fabricación", it: "Produzione", pt: "Fabricação", pl: "Produkcja", ru: "Производство", cs: "Výroba", tr: "Üretim", zh: "制造", "zh-TW": "製造", ja: "製造", ko: "제조", ar: "التصنيع" },
    icon: "cam",
  },
  {
    label: { fr: "Outils", en: "Tools", de: "Werkzeuge", es: "Herramientas", it: "Strumenti", pt: "Ferramentas", pl: "Narzędzia", ru: "Инструменты", cs: "Nástroje", tr: "Araçlar", zh: "工具", "zh-TW": "工具", ja: "ツール", ko: "도구", ar: "الأدوات" },
    icon: "measure",
  },
  {
    label: { fr: "Plugins", en: "Plugins", de: "Plugins", es: "Plugins", it: "Plugin", pt: "Plugins", pl: "Wtyczki", ru: "Плагины", cs: "Zásuvné moduly", tr: "Eklentiler", zh: "插件", "zh-TW": "外掛", ja: "プラグイン", ko: "플러그인", ar: "الإضافات" },
    icon: "plugin",
  },
];

/** Step of a plugin tab, by the document type it works on. */
const STEP_OF_KIND: Record<string, number> = { part: 0, assembly: 1, drawing: 3, cam: 4, quote: 4 };

/**
 * Place of a tab in the ribbon; unknown tabs: part workbenches at the end of Design, plugin tabs in the step of the
 * document they work on (a part plugin next to the part workbenches), otherwise in the last step.
 */
export function tabPlace(tab: { id: string; order: number; docKinds?: readonly string[] }): TabPlace {
  const id = tab.id.replace(/^soon:/, "");
  const known = PLACES[id] ?? PLACES[`bench:${id}`];
  if (known) return known;
  if (tab.id.startsWith("bench:")) return { group: 0, order: 100 + tab.order, icon: "part" };
  const step = STEP_OF_KIND[tab.docKinds?.[0] ?? ""];
  return { group: step ?? PLUGIN_GROUP, order: 200 + tab.order, icon: "plugin" };
}

/** Icon (SVG markup) of a tab. */
export const tabIcon = (tab: { id: string; order: number; docKinds?: readonly string[] }): string => MODULE_ICONS[tabPlace(tab).icon] ?? "";
