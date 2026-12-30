import { SECTION_FAMILIES, THREAD_SIZE_KEY, THREADS, type Bench, type FeatureDefinition, type ParamCondition, type ParamSpec, type RefGroup } from "@solidus-cad/sdk";
import { detailFeatures, directFeatures } from "./modeling.ts";

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

const ICONS = {
  sketch: svg('<path d="M4 18h16M4 18V6"/><rect x="7" y="8" width="8" height="6" stroke-dasharray="2 1.5"/><path d="m14 4 6 6-8 8H6v-6z" fill="none"/>'),
  extrude: svg('<path d="M5 15h10l4-3H9z"/><path d="M5 15V8l4-3h10v7M5 8h10l4-3M15 8v7"/><path d="M12 2v3" />'),
  twistExtrude: svg('<path d="M5 19h10l4-3H9z"/><path d="M7 16C7 11 15 12 15 7M11 16C11 11 19 12 19 7"/><path d="M9 4h10l-2 3H7z"/>'),
  thinExtrude: svg('<path d="M4 16h4V9h7l4-3h-7l-4 3"/><path d="M4 16l4-3V6M8 9V6M8 6h7" /><path d="M6 17.5h3.5V10.5" stroke-dasharray="1.5 1.5"/>'),
  revolve: svg('<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M8 7h-2a2 3 0 0 0 0 10h2"/><path d="M16 7h2a2 3 0 0 1 0 10h-2"/><path d="m18 14 0 3-3 0"/>'),
  rib: svg('<path d="M4 20V5M4 20h16"/><path d="M4 9l11 11" stroke-dasharray="2 1.5"/><path d="M6 7l11 11"/>'),
  pull: svg('<path d="M3 19h6v-4"/><path d="M9 15c0-5 2-9 7-9h3"/><path d="M3 19v-4h6"/><path d="m17 3 3 3-3 3"/>'),
  loft: svg('<path d="M4 19h8l3-2H7z"/><path d="M6 11h10l2-2H8z"/><path d="M9 4h6l1-1h-6z"/><path d="M4 19 6 11 9 4M15 17l3-8-2-6" stroke-dasharray="2 1.5"/>'),
  sweep: svg('<path d="M4 18c4 0 5-12 10-12h6" /><ellipse cx="4" cy="18" rx="1.5" ry="3"/><ellipse cx="20" cy="6" rx="1.5" ry="3"/>'),
  helixSweep: svg('<path d="M12 2v20" stroke-dasharray="2 2"/><path d="M6 20c0-2.2 12-1.3 12-3.6S6 13.9 6 11.6s12-1.3 12-3.6S6 5.5 6 3.5"/><circle cx="6" cy="20" r="1.6"/>'),
  spring: svg('<path d="M7 3h10M7 21h10"/><path d="M7 3l10 3-10 3 10 3-10 3 10 3-10 3"/>'),
  hole: svg('<path d="M3 9l9-4 9 4-9 4z"/><ellipse cx="12" cy="9" rx="3" ry="1.3"/><path d="M9 9v8a3 1.3 0 0 0 6 0V9" stroke-dasharray="2 1.5"/>'),
  slot: svg('<path d="M3 9l9-4 9 4-9 4z"/><rect x="7" y="7.6" width="10" height="2.8" rx="1.4"/><path d="M7 9v7M17 9v7" stroke-dasharray="2 1.5"/>'),
  mirror: svg('<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M9 7 4 9v8l5-2zM15 7l5 2v8l-5-2z"/>'),
  linearPattern: svg('<rect x="3" y="9" width="5" height="5"/><rect x="10" y="9" width="5" height="5" stroke-dasharray="2 1.5"/><rect x="17" y="9" width="4" height="5" stroke-dasharray="2 1.5"/>'),
  circularPattern: svg('<circle cx="12" cy="12" r="7" stroke-dasharray="2 2"/><circle cx="12" cy="5" r="2"/><circle cx="18" cy="15" r="2"/><circle cx="6" cy="15" r="2"/>'),
  sketchPattern: svg('<rect x="3" y="15" width="5" height="5"/><rect x="10" y="9" width="5" height="5" stroke-dasharray="2 1.5"/><rect x="16" y="3" width="5" height="5" stroke-dasharray="2 1.5"/><path d="M12.5 20h.01M18.5 14h.01"/>'),
  curvePattern: svg('<path d="M3 19c5 0 4-12 9-12s5 8 9 8" stroke-dasharray="1.5 2"/><rect x="1.5" y="16.5" width="4" height="4"/><rect x="10" y="5" width="4" height="4" stroke-dasharray="2 1.5"/><rect x="18" y="13" width="4" height="4" stroke-dasharray="2 1.5"/>'),
  tablePattern: svg('<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M3 9h18M3 15h18M9 3v18"/><rect x="12" y="11" width="3" height="3" stroke-dasharray="1.5 1"/>'),
  shell: svg('<path d="M4 8l8-4 8 4v9l-8 4-8-4z"/><path d="M7 9.5l5-2.5 5 2.5v6l-5 2.5-5-2.5z" stroke-dasharray="2 1.5"/>'),
  draft: svg('<path d="M3 20h18"/><path d="M5 20 8 5h8l3 15"/><path d="M8 20V5M16 20V5" stroke-dasharray="1.5 2"/>'),
  profile: svg('<path d="M5 6h8M5 18h8M9 6v12"/><path d="M13 6l6-3M13 18l6-3M19 3v12" stroke-dasharray="2 1.5"/>'),
  box: svg('<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>'),
  cylinder: svg('<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/>'),
  fillet: svg('<path d="M4 20V10a6 6 0 0 1 6-6h10"/><path d="M4 4h4M4 4v4" stroke-dasharray="1.5 2"/>'),
  faceFillet: svg('<path d="M4 20V11a7 7 0 0 1 7-7h9"/><path d="M2 14h4M14 2v4" stroke-dasharray="1.5 2"/>'),
  chamfer: svg('<path d="M4 20V10l6-6h10"/><path d="M4 4h4M4 4v4" stroke-dasharray="1.5 2"/>'),
  combineBodies: svg('<rect x="3" y="7" width="11" height="11"/><rect x="10" y="4" width="11" height="11" stroke-dasharray="2 1.5"/>'),
  deleteBody: svg('<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M9 10l6 6M15 10l-6 6"/>'),
  moveBody: svg('<rect x="3" y="11" width="9" height="9" stroke-dasharray="2 1.5"/><rect x="12" y="4" width="9" height="9"/><path d="M8 11 12 7"/>'),
  splitBody: svg('<path d="M4 8l8-4 8 4v9l-8 4-8-4z"/><path d="M2 13h20" stroke-dasharray="2 1.5"/>'),
};

const position: ParamSpec[] = [
  { key: "x", label: { fr: "Position X", en: "Position X" }, kind: "length", default: "0" },
  { key: "y", label: { fr: "Position Y", en: "Position Y" }, kind: "length", default: "0" },
  { key: "z", label: { fr: "Position Z", en: "Position Z" }, kind: "length", default: "0" },
];

const operation: ParamSpec = {
  key: "op",
  label: { fr: "Opération", en: "Operation" },
  kind: "enum",
  default: "add",
  options: [
    { value: "add", label: { fr: "Ajout de matière", en: "Add material" } },
    { value: "cut", label: { fr: "Enlèvement de matière", en: "Remove material" } },
    { value: "intersect", label: { fr: "Intersection", en: "Intersect" } },
    { value: "new", label: { fr: "Nouveau corps", en: "New body" } },
  ],
};

/** "Up to face" limit of the extrusions: the depth and the direction come from the picked face. */
const notUpToFace = { key: "mode", is: ["blind", "symmetric", "throughAll"] };
/** "Up to vertex" limit: the length and the direction come from the vertex, read again at each recomputation. */
const upToVertexGroup: RefGroup = {
  key: "upToVertex",
  kind: "vertex",
  label: { fr: "Sommet d'arrivée", en: "End vertex" },
  hint: {
    fr: "Cliquez le sommet où l'extrusion s'arrête (en surbrillance au survol) : la longueur le suit quand le modèle change.",
    en: "Click the vertex where the extrusion stops (highlighted on hover): the length follows it when the model changes.",
  },
  min: 1,
  max: 1,
  when: { key: "mode", is: ["upToVertex"] },
};
const upToFaceGroup: RefGroup = {
  key: "upTo",
  kind: "face",
  label: { fr: "Face d'arrivée", en: "End face" },
  hint: {
    fr: "Cliquez la face où l'extrusion s'arrête (plane ou courbe, prolongée au-delà de ses bords).",
    en: "Click the face where the extrusion stops (planar or curved, extended past its edges).",
  },
  min: 1,
  max: 1,
  when: { key: "mode", is: ["upToFace"] },
};

const reverse: ParamSpec = {
  key: "reverse",
  label: { fr: "Inverser le sens", en: "Reverse direction" },
  kind: "enum",
  default: "no",
  options: [
    { value: "no", label: { fr: "Non", en: "No" } },
    { value: "yes", label: { fr: "Oui", en: "Yes" } },
  ],
};

const sketchFeatures: FeatureDefinition[] = [
  {
    type: "sketch",
    label: { fr: "Esquisse", en: "Sketch" },
    icon: ICONS.sketch,
    params: [],
  },
  {
    type: "extrude",
    label: { fr: "Extrusion", en: "Extrude" },
    icon: ICONS.extrude,
    params: [
      { key: "sketch", label: { fr: "Esquisse", en: "Sketch" }, kind: "sketch", default: "" },
      operation,
      {
        key: "mode",
        label: { fr: "Limite", en: "End condition" },
        kind: "enum",
        default: "blind",
        options: [
          { value: "blind", label: { fr: "Longueur", en: "Blind" } },
          { value: "symmetric", label: { fr: "Symétrique", en: "Mid-plane" } },
          { value: "throughAll", label: { fr: "À travers tout", en: "Through all" } },
          { value: "upToFace", label: { fr: "Jusqu'à une face", en: "Up to face" } },
          { value: "upToVertex", label: { fr: "Jusqu'à un sommet", en: "Up to vertex" } },
        ],
      },
      { key: "depth", label: { fr: "Longueur", en: "Depth" }, kind: "length", default: "20", when: notUpToFace },
      { ...reverse, when: notUpToFace },
    ],
    refGroups: [upToFaceGroup, upToVertexGroup],
  },
  {
    type: "twistExtrude",
    label: { fr: "Extrusion torsadée", en: "Twisted extrude" },
    icon: ICONS.twistExtrude,
    params: [
      { key: "sketch", label: { fr: "Esquisse", en: "Sketch" }, kind: "sketch", default: "" },
      operation,
      {
        key: "mode",
        label: { fr: "Limite", en: "End condition" },
        kind: "enum",
        default: "blind",
        options: [
          { value: "blind", label: { fr: "Longueur", en: "Blind" } },
          { value: "symmetric", label: { fr: "Symétrique", en: "Mid-plane" } },
        ],
      },
      { key: "depth", label: { fr: "Longueur", en: "Depth" }, kind: "length", default: "20" },
      { key: "twist", label: { fr: "Torsion totale", en: "Total twist" }, kind: "angle", default: "30" },
      reverse,
    ],
  },
  {
    type: "thinExtrude",
    label: { fr: "Extrusion mince", en: "Thin extrude" },
    icon: ICONS.thinExtrude,
    params: [
      { key: "sketch", label: { fr: "Esquisse (profil ouvert)", en: "Sketch (open profile)" }, kind: "sketch", default: "" },
      operation,
      {
        key: "mode",
        label: { fr: "Limite", en: "End condition" },
        kind: "enum",
        default: "blind",
        options: [
          { value: "blind", label: { fr: "Longueur", en: "Blind" } },
          { value: "symmetric", label: { fr: "Symétrique", en: "Mid-plane" } },
          { value: "throughAll", label: { fr: "À travers tout", en: "Through all" } },
          { value: "upToFace", label: { fr: "Jusqu'à une face", en: "Up to face" } },
          { value: "upToVertex", label: { fr: "Jusqu'à un sommet", en: "Up to vertex" } },
        ],
      },
      { key: "depth", label: { fr: "Longueur", en: "Depth" }, kind: "length", default: "20", when: notUpToFace },
      { ...reverse, when: notUpToFace },
      { key: "thickness", label: { fr: "Épaisseur", en: "Thickness" }, kind: "length", default: "2" },
      {
        key: "thinSide",
        label: { fr: "Côté de l'épaisseur", en: "Thickness side" },
        kind: "enum",
        default: "side1",
        options: [
          { value: "side1", label: { fr: "Un côté", en: "One side" } },
          { value: "side2", label: { fr: "Autre côté", en: "Other side" } },
          { value: "both", label: { fr: "Centrée", en: "Mid-plane" } },
        ],
      },
    ],
    refGroups: [upToFaceGroup, upToVertexGroup],
  },
  {
    type: "revolve",
    label: { fr: "Révolution", en: "Revolve" },
    icon: ICONS.revolve,
    params: [
      { key: "sketch", label: { fr: "Esquisse", en: "Sketch" }, kind: "sketch", default: "" },
      operation,
      { key: "axis", label: { fr: "Axe", en: "Axis" }, kind: "sketchAxis", default: "axis:V" },
      { key: "angle", label: { fr: "Angle", en: "Angle" }, kind: "angle", default: "360" },
      // Direction of the revolution: right-hand rule around the axis (axis:H = sketch x, axis:V = sketch y, a line: from its
      // first to its second point); yes turns the other way.
      reverse,
    ],
  },
];

/** Pull: up to 6 chained segments (bend then straight), from a sketch or a planar face (core/part/pull.cpp). */
export const PULL_MAX_SEGMENTS = 6;
const segmentsFrom = (k: number) => Array.from({ length: PULL_MAX_SEGMENTS - k + 1 }, (_, i) => String(k + i));
const pullSegmentParams = (k: number): ParamSpec[] => {
  const shown: ParamCondition = { key: "segments", is: segmentsFrom(k) };
  const seg = { fr: `Segment ${k} : `, en: `Segment ${k}: ` };
  return [
    { key: `angle${k}`, label: { fr: `${seg.fr}angle du coude`, en: `${seg.en}bend angle` }, kind: "angle", default: k === 1 ? "0" : "90", when: shown },
    { key: `turn${k}`, label: { fr: `${seg.fr}direction du coude`, en: `${seg.en}bend direction` }, kind: "angle", default: "0", when: shown },
    { key: `radius${k}`, label: { fr: `${seg.fr}rayon intérieur`, en: `${seg.en}inner radius` }, kind: "length", default: k === 1 ? "0" : "10", when: shown },
    {
      key: `length${k}`,
      label: { fr: `${seg.fr}longueur`, en: `${seg.en}length` },
      kind: "length",
      default: "20",
      // The length of the last segment is not used when it ends on a face.
      when: { key: "segments", is: segmentsFrom(k + 1), or: { key: "end", is: ["length"], and: shown } },
    },
  ];
};

const pullFeature: FeatureDefinition = {
  type: "pull",
  label: { fr: "Tirer", en: "Pull" },
  icon: ICONS.pull,
  params: [
    {
      key: "from",
      label: { fr: "Profil", en: "Profile" },
      kind: "enum",
      default: "sketch",
      options: [
        { value: "sketch", label: { fr: "Régions d'une esquisse", en: "Sketch regions" } },
        { value: "face", label: { fr: "Face plane du corps", en: "Planar face of the body" } },
      ],
    },
    { key: "sketch", label: { fr: "Esquisse", en: "Sketch" }, kind: "sketch", default: "", when: { key: "from", is: ["sketch"] } },
    operation,
    reverse,
    {
      key: "segments",
      label: { fr: "Segments", en: "Segments" },
      kind: "enum",
      default: "1",
      options: Array.from({ length: PULL_MAX_SEGMENTS }, (_, i) => ({ value: String(i + 1), label: { fr: String(i + 1), en: String(i + 1) } })),
    },
    ...Array.from({ length: PULL_MAX_SEGMENTS }, (_, i) => pullSegmentParams(i + 1)).flat(),
    {
      key: "end",
      label: { fr: "Fin du dernier segment", en: "End of the last segment" },
      kind: "enum",
      default: "length",
      options: [
        { value: "length", label: { fr: "Longueur", en: "Length" } },
        { value: "upToFace", label: { fr: "Jusqu'à une face (refermé sur le corps)", en: "Up to face (closed on the body)" } },
      ],
    },
  ],
  refGroups: [
    {
      key: "face",
      kind: "face",
      label: { fr: "Face à tirer", en: "Face to pull" },
      hint: { fr: "Cliquez la face plane à tirer : elle part suivant sa normale extérieure.", en: "Click the planar face to pull: it leaves along its outer normal." },
      min: 1,
      max: 1,
      filter: "solid",
      when: { key: "from", is: ["face"] },
    },
    {
      ...upToFaceGroup,
      label: { fr: "Face d'arrivée du dernier segment", en: "End face of the last segment" },
      hint: {
        fr: "Cliquez la face où le dernier segment s'arrête et se soude (plane ou courbe, prolongée au-delà de ses bords).",
        en: "Click the face where the last segment stops and merges (planar or curved, extended past its edges).",
      },
      when: { key: "end", is: ["upToFace"] },
    },
  ],
};

const yesNo = (key: string, fr: string, en: string): ParamSpec => ({ ...reverse, key, label: { fr, en } });

const axisOptions = (["X", "Y", "Z"] as const).map((a) => ({ value: a, label: { fr: a, en: a } }));

const holeSize: ParamSpec = {
  key: "size",
  label: { fr: "Taille", en: "Size" },
  kind: "enum",
  default: "M6",
  options: ["M3", "M4", "M5", "M6", "M8", "M10", "M12", "M16", "M20", "M24"].map((m) => ({ value: m, label: { fr: m, en: m } })),
};

const tapped = { key: "type", is: ["tapped"] };

/** Thread of a tapped hole: standard, then the size in that standard (or nominal diameter and pitch). */
const threadParams: ParamSpec[] = [
  {
    key: "thread",
    label: { fr: "Norme de filetage", en: "Thread standard" },
    kind: "enum",
    default: "M",
    when: tapped,
    options: [
      { value: "M", label: { fr: "Métrique ISO (M)", en: "ISO metric (M)" } },
      { value: "MF", label: { fr: "Métrique pas fin (M×P)", en: "ISO metric fine (M×P)" } },
      { value: "G", label: { fr: "Gaz cylindrique G (ISO 228)", en: "Pipe parallel G (ISO 228)" } },
      { value: "Rc", label: { fr: "Gaz conique Rc (ISO 7)", en: "Pipe taper Rc (ISO 7)" } },
      { value: "NPT", label: { fr: "NPT (gaz américain)", en: "NPT (American pipe)" } },
      { value: "UNC", label: { fr: "UNC (unifié gros pas)", en: "UNC (unified coarse)" } },
      { value: "UNF", label: { fr: "UNF (unifié pas fin)", en: "UNF (unified fine)" } },
      { value: "custom", label: { fr: "Personnalisé (Ø × pas)", en: "Custom (Ø × pitch)" } },
    ],
  },
  ...(["MF", "G", "Rc", "NPT", "UNC", "UNF"] as const).map((std): ParamSpec => {
    const sizes = Object.keys(THREADS[std]);
    return {
      key: THREAD_SIZE_KEY[std],
      label: { fr: "Taille", en: "Size" },
      kind: "enum",
      default: sizes[Math.min(2, sizes.length - 1)]!,
      when: { key: "thread", is: [std], and: tapped },
      options: sizes.map((n) => ({ value: n, label: { fr: n, en: n } })),
    };
  }),
  { key: "threadD", label: { fr: "Diamètre nominal", en: "Nominal diameter" }, kind: "length", default: "10", when: { key: "thread", is: ["custom"], and: tapped } },
  { key: "threadPitch", label: { fr: "Pas", en: "Pitch" }, kind: "length", default: "1.5", when: { key: "thread", is: ["custom"], and: tapped } },
];

/** Plane, offset and centre of a helix axis: normal of the plane through the point (cx, cy) of that plane. */
const helixAxisParams = (when?: ParamCondition): ParamSpec[] =>
  (
    [
      { key: "plane", label: { fr: "Plan de base (axe = sa normale)", en: "Base plane (axis = its normal)" }, kind: "plane", default: "XY" },
      { key: "offset", label: { fr: "Décalage du plan", en: "Plane offset" }, kind: "length", default: "0" },
      { key: "cx", label: { fr: "Centre X dans le plan", en: "Centre X in the plane" }, kind: "length", default: "0" },
      { key: "cy", label: { fr: "Centre Y dans le plan", en: "Centre Y in the plane" }, kind: "length", default: "0" },
    ] as ParamSpec[]
  ).map((p) => (when ? { ...p, when } : p));
const handParam: ParamSpec = {
  key: "hand",
  label: { fr: "Sens d'enroulement", en: "Handedness" },
  kind: "enum",
  default: "right",
  options: [
    { value: "right", label: { fr: "À droite", en: "Right-hand" } },
    { value: "left", label: { fr: "À gauche", en: "Left-hand" } },
  ],
};
const startAngleParam: ParamSpec = { key: "startAngle", label: { fr: "Angle de départ", en: "Start angle" }, kind: "angle", default: "0" };

/**
 * Helical sweep (core/part/helix.cpp): a circle (wire, tube) around the normal of a plane, or the closed regions of a sketch
 * drawn in a plane through the axis (a line of the sketch, or its H/V axis), swept along a cylindrical or conical helix or a
 * flat spiral. Cut: helical grooves, threads of any profile.
 */
const circleSection = { key: "section", is: ["circle"] };
const helixSweepFeature: FeatureDefinition = {
  type: "helixSweep",
  label: { fr: "Balayage hélicoïdal", en: "Helical sweep" },
  icon: ICONS.helixSweep,
  params: [
    {
      key: "section",
      label: { fr: "Section", en: "Section" },
      kind: "enum",
      default: "circle",
      options: [
        { value: "circle", label: { fr: "Circulaire", en: "Circular" } },
        { value: "sketch", label: { fr: "Esquisse (contient l'axe)", en: "Sketch (contains the axis)" } },
      ],
    },
    { key: "sketch", label: { fr: "Esquisse de section", en: "Profile sketch" }, kind: "sketch", default: "", when: { key: "section", is: ["sketch"] } },
    { key: "axis", label: { fr: "Axe de l'hélice", en: "Helix axis" }, kind: "sketchAxis", default: "axis:V", when: { key: "section", is: ["sketch"] } },
    ...helixAxisParams(circleSection),
    { key: "diameter", label: { fr: "Diamètre de l'hélice", en: "Helix diameter" }, kind: "length", default: "20", when: circleSection },
    { key: "wire", label: { fr: "Diamètre de section", en: "Section diameter" }, kind: "length", default: "2", when: circleSection },
    { key: "inner", label: { fr: "Diamètre intérieur (0 = plein)", en: "Inner diameter (0 = solid)" }, kind: "length", default: "0", when: circleSection },
    operation,
    {
      key: "definition",
      label: { fr: "Définition", en: "Defined by" },
      kind: "enum",
      default: "pitchHeight",
      options: [
        { value: "pitchHeight", label: { fr: "Pas et hauteur", en: "Pitch and height" } },
        { value: "pitchTurns", label: { fr: "Pas et nombre de tours", en: "Pitch and turns" } },
        { value: "heightTurns", label: { fr: "Hauteur et nombre de tours", en: "Height and turns" } },
      ],
    },
    { key: "pitch", label: { fr: "Pas", en: "Pitch" }, kind: "length", default: "5", when: { key: "definition", is: ["pitchHeight", "pitchTurns"] } },
    { key: "height", label: { fr: "Hauteur", en: "Height" }, kind: "length", default: "30", when: { key: "definition", is: ["pitchHeight", "heightTurns"] } },
    { key: "turns", label: { fr: "Nombre de tours", en: "Turns" }, kind: "number", default: "6", when: { key: "definition", is: ["pitchTurns", "heightTurns"] } },
    {
      key: "shape",
      label: { fr: "Forme", en: "Shape" },
      kind: "enum",
      default: "cylindrical",
      options: [
        { value: "cylindrical", label: { fr: "Cylindrique", en: "Cylindrical" } },
        { value: "conical", label: { fr: "Conique", en: "Conical" } },
        { value: "spiral", label: { fr: "Spirale plane (le pas fait croître le rayon)", en: "Flat spiral (the pitch grows the radius)" } },
      ],
    },
    { key: "taper", label: { fr: "Angle de conicité", en: "Taper angle" }, kind: "angle", default: "5", when: { key: "shape", is: ["conical"] } },
    handParam,
    { ...startAngleParam, when: circleSection },
    reverse,
  ],
};

/** Helical compression spring (core/part/helix.cpp): closed ends = one coil at the wire pitch, ground = cut flat. */
const springFeature: FeatureDefinition = {
  type: "spring",
  label: { fr: "Ressort", en: "Spring" },
  icon: ICONS.spring,
  params: [
    ...helixAxisParams(),
    { key: "wire", label: { fr: "Diamètre du fil", en: "Wire diameter" }, kind: "length", default: "2" },
    { key: "outerDiameter", label: { fr: "Diamètre extérieur", en: "Outside diameter" }, kind: "length", default: "20" },
    { key: "freeLength", label: { fr: "Longueur libre", en: "Free length" }, kind: "length", default: "50" },
    { key: "activeCoils", label: { fr: "Spires actives", en: "Active coils" }, kind: "number", default: "8" },
    {
      key: "ends",
      label: { fr: "Extrémités", en: "Ends" },
      kind: "enum",
      default: "closedGround",
      options: [
        { value: "closedGround", label: { fr: "Rapprochées et meulées", en: "Closed and ground" } },
        { value: "closed", label: { fr: "Rapprochées", en: "Closed" } },
        { value: "open", label: { fr: "Ouvertes", en: "Open" } },
      ],
    },
    handParam,
    startAngleParam,
    reverse,
    operation,
  ],
};

const holeFeatures: FeatureDefinition[] = [
  {
    type: "sweep",
    label: { fr: "Balayage", en: "Sweep" },
    icon: ICONS.sweep,
    params: [
      { key: "path", label: { fr: "Chemin (esquisse 2D ou 3D)", en: "Path (2D or 3D sketch)" }, kind: "sketch", space: "any", default: "" },
      operation,
      {
        key: "profile",
        label: { fr: "Section", en: "Profile" },
        kind: "enum",
        default: "circle",
        options: [
          { value: "circle", label: { fr: "Circulaire", en: "Circular" } },
          { value: "sketch", label: { fr: "Esquisse", en: "Sketch" } },
        ],
      },
      { key: "diameter", label: { fr: "Diamètre", en: "Diameter" }, kind: "length", default: "10", when: { key: "profile", is: ["circle"] } },
      { key: "inner", label: { fr: "Diamètre intérieur (0 = plein)", en: "Inner diameter (0 = solid)" }, kind: "length", default: "0", when: { key: "profile", is: ["circle"] } },
      { key: "profileSketch", label: { fr: "Esquisse de section", en: "Profile sketch" }, kind: "sketch", default: "", when: { key: "profile", is: ["sketch"] } },
    ],
  },
  helixSweepFeature,
  {
    // Same constructor as the surface loft of the Surfaces module (core/part/loft.cpp), with closed sections.
    type: "loft",
    label: { fr: "Lissage", en: "Loft" },
    icon: ICONS.loft,
    params: [
      { key: "sections", label: { fr: "Sections (dans l'ordre)", en: "Sections (in order)" }, kind: "sketches", default: "" },
      operation,
      { key: "guides", label: { fr: "Courbes guides (facultatives)", en: "Guide curves (optional)" }, kind: "sketches", space: "any", max: 2, default: "" },
      yesNo("ruled", "Réglé (faces planes entre sections)", "Ruled (flat faces between sections)"),
    ],
  },
  {
    type: "hole",
    label: { fr: "Perçage", en: "Hole" },
    icon: ICONS.hole,
    params: [
      { key: "sketch", label: { fr: "Positions (points d'esquisse)", en: "Positions (sketch points)" }, kind: "sketch", default: "" },
      {
        key: "type",
        label: { fr: "Type", en: "Type" },
        kind: "enum",
        default: "simple",
        options: [
          { value: "simple", label: { fr: "Passage", en: "Clearance" } },
          { value: "tapped", label: { fr: "Taraudé", en: "Tapped" } },
          { value: "counterbore", label: { fr: "Lamé (ISO 4762)", en: "Counterbore (ISO 4762)" } },
          { value: "countersink", label: { fr: "Fraisé 90° (ISO 10642)", en: "Countersink 90° (ISO 10642)" } },
        ],
      },
      // Metric coarse size: also the clearance / counterbore / countersink size.
      { ...holeSize, when: { key: "type", is: ["simple", "counterbore", "countersink"], or: { key: "thread", is: ["M"] } } },
      ...threadParams,
      {
        key: "mode",
        label: { fr: "Limite", en: "End condition" },
        kind: "enum",
        default: "throughAll",
        options: [
          { value: "throughAll", label: { fr: "Débouchant", en: "Through all" } },
          { value: "blind", label: { fr: "Borgne", en: "Blind" } },
        ],
      },
      { key: "depth", label: { fr: "Profondeur", en: "Depth" }, kind: "length", default: "10", when: { key: "mode", is: ["blind"] } },
      reverse,
    ],
  },
  {
    type: "slot",
    label: { fr: "Oblong", en: "Slot" },
    icon: ICONS.slot,
    params: [
      { key: "sketch", label: { fr: "Axes (lignes d'esquisse)", en: "Axes (sketch lines)" }, kind: "sketch", default: "" },
      {
        key: "widthMode",
        label: { fr: "Largeur", en: "Width" },
        kind: "enum",
        default: "clearance",
        options: [
          { value: "clearance", label: { fr: "Passage de vis (ISO 273)", en: "Screw clearance (ISO 273)" } },
          { value: "manual", label: { fr: "Valeur saisie", en: "Custom value" } },
        ],
      },
      { ...holeSize, when: { key: "widthMode", is: ["clearance"] } },
      {
        key: "type",
        label: { fr: "Type", en: "Type" },
        kind: "enum",
        default: "simple",
        options: [
          { value: "simple", label: { fr: "Passage", en: "Clearance" } },
          { value: "counterbore", label: { fr: "Lamé (ISO 4762)", en: "Counterbore (ISO 4762)" } },
          { value: "countersink", label: { fr: "Fraisé 90° (ISO 10642)", en: "Countersink 90° (ISO 10642)" } },
        ],
        when: { key: "widthMode", is: ["clearance"] },
      },
      { key: "width", label: { fr: "Largeur", en: "Width" }, kind: "length", default: "10", when: { key: "widthMode", is: ["manual"] } },
      {
        key: "mode",
        label: { fr: "Limite", en: "End condition" },
        kind: "enum",
        default: "throughAll",
        options: [
          { value: "throughAll", label: { fr: "Débouchant", en: "Through all" } },
          { value: "blind", label: { fr: "Borgne", en: "Blind" } },
        ],
      },
      { key: "depth", label: { fr: "Profondeur", en: "Depth" }, kind: "length", default: "10", when: { key: "mode", is: ["blind"] } },
      reverse,
    ],
  },
];

const profileFeature: FeatureDefinition = {
  type: "profile",
  label: { fr: "Profilé", en: "Structural profile" },
  icon: ICONS.profile,
  params: [
    { key: "path", label: { fr: "Chemin (esquisse)", en: "Path (sketch)" }, kind: "sketch", default: "" },
    {
      key: "family",
      label: { fr: "Famille", en: "Family" },
      kind: "enum",
      default: "IPE",
      options: SECTION_FAMILIES.map((f) => ({ value: f.id, label: f.label })),
    },
    ...SECTION_FAMILIES.map(
      (f): ParamSpec => ({
        key: `size_${f.id}`,
        label: { fr: "Taille", en: "Size" },
        kind: "enum",
        default: f.sizes[Math.floor(f.sizes.length / 3)]!,
        options: f.sizes.map((s) => ({ value: s, label: { fr: s, en: s } })),
        when: { key: "family", is: [f.id] },
      }),
    ),
    { key: "rotation", label: { fr: "Rotation de la section", en: "Section rotation" }, kind: "angle", default: "0" },
  ],
};

/** Rib: open sketch line thickened and extended up to the body (core/part/rib.cpp). */
const ribFeature: FeatureDefinition = {
  type: "rib",
  label: { fr: "Nervure", en: "Rib" },
  icon: ICONS.rib,
  params: [
    { key: "sketch", label: { fr: "Esquisse (ligne ouverte)", en: "Sketch (open line)" }, kind: "sketch", default: "" },
    { key: "thickness", label: { fr: "Épaisseur", en: "Thickness" }, kind: "length", default: "3" },
    {
      key: "direction",
      label: { fr: "Direction de la matière", en: "Material direction" },
      kind: "enum",
      default: "parallel",
      options: [
        { value: "parallel", label: { fr: "Dans le plan de l'esquisse", en: "In the sketch plane" } },
        { value: "normal", label: { fr: "Normale au plan de l'esquisse", en: "Normal to the sketch plane" } },
      ],
    },
    {
      key: "sides",
      label: { fr: "Côtés de la ligne", en: "Sides of the line" },
      kind: "enum",
      default: "both",
      options: [
        { value: "both", label: { fr: "Des deux côtés de la ligne", en: "Both sides of the line" } },
        { value: "one", label: { fr: "D'un seul côté", en: "One side" } },
      ],
    },
    { ...yesNo("flip", "Épaisseur de l'autre côté", "Thickness on the other side"), when: { key: "sides", is: ["one"] } },
    yesNo("reverse", "Inverser le sens de la matière", "Reverse material direction"),
  ],
};

const patternFeatures: FeatureDefinition[] = [
  {
    type: "mirror",
    label: { fr: "Symétrie", en: "Mirror" },
    icon: ICONS.mirror,
    params: [
      { key: "feature", label: { fr: "Fonction à répéter", en: "Feature to mirror" }, kind: "feature", default: "", allowBody: true },
      { key: "plane", label: { fr: "Plan de symétrie", en: "Mirror plane" }, kind: "plane", default: "YZ" },
      { key: "offset", label: { fr: "Décalage du plan", en: "Plane offset" }, kind: "length", default: "0" },
    ],
  },
  {
    type: "linearPattern",
    label: { fr: "Matrice linéaire", en: "Linear pattern" },
    icon: ICONS.linearPattern,
    params: [
      { key: "feature", label: { fr: "Fonction à répéter", en: "Feature to pattern" }, kind: "feature", default: "" },
      { key: "direction", label: { fr: "Direction 1", en: "Direction 1" }, kind: "enum", default: "X", options: axisOptions },
      yesNo("reverse", "Inverser la direction 1", "Reverse direction 1"),
      { key: "count", label: { fr: "Nombre (direction 1)", en: "Count (direction 1)" }, kind: "number", default: "3" },
      { key: "spacing", label: { fr: "Pas (direction 1)", en: "Spacing (direction 1)" }, kind: "length", default: "20" },
      {
        key: "direction2",
        label: { fr: "Direction 2", en: "Direction 2" },
        kind: "enum",
        default: "none",
        options: [{ value: "none", label: { fr: "Aucune", en: "None" } }, ...axisOptions],
      },
      { key: "count2", label: { fr: "Nombre (direction 2)", en: "Count (direction 2)" }, kind: "number", default: "2", when: { key: "direction2", is: ["X", "Y", "Z"] } },
      { key: "spacing2", label: { fr: "Pas (direction 2)", en: "Spacing (direction 2)" }, kind: "length", default: "20", when: { key: "direction2", is: ["X", "Y", "Z"] } },
    ],
  },
  {
    type: "circularPattern",
    label: { fr: "Matrice circulaire", en: "Circular pattern" },
    icon: ICONS.circularPattern,
    params: [
      { key: "feature", label: { fr: "Fonction à répéter", en: "Feature to pattern" }, kind: "feature", default: "" },
      { key: "axis", label: { fr: "Axe (passant par l'origine)", en: "Axis (through origin)" }, kind: "enum", default: "Z", options: axisOptions },
      { key: "count", label: { fr: "Nombre", en: "Count" }, kind: "number", default: "6" },
      { key: "angle", label: { fr: "Angle total", en: "Total angle" }, kind: "angle", default: "360" },
    ],
  },
  {
    type: "sketchPattern",
    label: { fr: "Répétition sur points", en: "Sketch-driven pattern" },
    icon: ICONS.sketchPattern,
    params: [
      { key: "feature", label: { fr: "Fonction à répéter", en: "Feature to pattern" }, kind: "feature", default: "" },
      { key: "sketch", label: { fr: "Positions (points d'esquisse)", en: "Positions (sketch points)" }, kind: "sketch", default: "" },
      {
        key: "reference",
        label: { fr: "Point de référence", en: "Reference point" },
        kind: "enum",
        default: "feature",
        options: [
          { value: "feature", label: { fr: "Centre de la fonction", en: "Feature centre" } },
          { value: "first", label: { fr: "Premier point de l'esquisse", en: "First sketch point" } },
          { value: "origin", label: { fr: "Origine de l'esquisse", en: "Sketch origin" } },
        ],
      },
    ],
  },
  {
    type: "curvePattern",
    label: { fr: "Répétition le long d'une courbe", en: "Curve-driven pattern" },
    icon: ICONS.curvePattern,
    params: [
      { key: "feature", label: { fr: "Fonction à répéter", en: "Feature to pattern" }, kind: "feature", default: "" },
      { key: "path", label: { fr: "Courbe (esquisse 2D ou 3D)", en: "Curve (2D or 3D sketch)" }, kind: "sketch", space: "any", default: "" },
      { key: "count", label: { fr: "Nombre", en: "Count" }, kind: "number", default: "4" },
      {
        key: "spacingMode",
        label: { fr: "Répartition", en: "Spacing" },
        kind: "enum",
        default: "equal",
        options: [
          { value: "equal", label: { fr: "Égale sur toute la courbe", en: "Even over the whole curve" } },
          { value: "pitch", label: { fr: "Pas imposé", en: "Fixed pitch" } },
        ],
      },
      { key: "spacing", label: { fr: "Pas (le long de la courbe)", en: "Pitch (along the curve)" }, kind: "length", default: "20", when: { key: "spacingMode", is: ["pitch"] } },
      {
        key: "orientation",
        label: { fr: "Orientation des copies", en: "Copy orientation" },
        kind: "enum",
        default: "translate",
        options: [
          { value: "translate", label: { fr: "Identique à l'original", en: "Same as original" } },
          { value: "tangent", label: { fr: "Suivre la courbe", en: "Follow the curve" } },
        ],
      },
      yesNo("reverse", "Partir de l'autre extrémité", "Start from the other end"),
    ],
  },
  {
    type: "tablePattern",
    label: { fr: "Répétition sur tableau", en: "Table-driven pattern" },
    icon: ICONS.tablePattern,
    params: [
      { key: "feature", label: { fr: "Fonction à répéter", en: "Feature to pattern" }, kind: "feature", default: "" },
      {
        key: "reference",
        label: { fr: "Coordonnées", en: "Coordinates" },
        kind: "enum",
        default: "relative",
        options: [
          { value: "relative", label: { fr: "Décalages depuis l'original", en: "Offsets from the original" } },
          { value: "absolute", label: { fr: "Positions du centre de chaque copie", en: "Positions of the centre of each copy" } },
        ],
      },
      { key: "axis", label: { fr: "Axe de rotation (par le centre de la copie)", en: "Rotation axis (through the copy centre)" }, kind: "enum", default: "Z", options: axisOptions },
      {
        key: "positions",
        label: { fr: "Positions des copies", en: "Copy positions" },
        kind: "table",
        default: "[]",
        columns: [
          { label: { fr: "X", en: "X" }, kind: "length" },
          { label: { fr: "Y", en: "Y" }, kind: "length" },
          { label: { fr: "Z", en: "Z" }, kind: "length" },
          { label: { fr: "Rotation", en: "Rotation" }, kind: "angle", optional: true },
        ],
      },
    ],
  },
];

const features: FeatureDefinition[] = [
  {
    type: "box",
    label: { fr: "Boîte", en: "Box" },
    icon: ICONS.box,
    params: [
      operation,
      { key: "width", label: { fr: "Largeur (X)", en: "Width (X)" }, kind: "length", default: "100" },
      { key: "depth", label: { fr: "Profondeur (Y)", en: "Depth (Y)" }, kind: "length", default: "60" },
      { key: "height", label: { fr: "Hauteur (Z)", en: "Height (Z)" }, kind: "length", default: "40" },
      ...position,
    ],
  },
  {
    type: "cylinder",
    label: { fr: "Cylindre", en: "Cylinder" },
    icon: ICONS.cylinder,
    params: [
      operation,
      { key: "radius", label: { fr: "Rayon", en: "Radius" }, kind: "length", default: "15" },
      { key: "height", label: { fr: "Hauteur", en: "Height" }, kind: "length", default: "40" },
      {
        key: "axis",
        label: { fr: "Axe", en: "Axis" },
        kind: "enum",
        default: "z",
        options: (["x", "y", "z"] as const).map((a) => ({ value: a, label: { fr: a.toUpperCase(), en: a.toUpperCase() } })),
      },
      ...position,
    ],
  },
  {
    type: "fillet",
    label: { fr: "Congé", en: "Fillet" },
    icon: ICONS.fillet,
    params: [
      { key: "radius", label: { fr: "Rayon", en: "Radius" }, kind: "length", default: "3" },
      {
        key: "mode",
        label: { fr: "Évolution le long de l'arête", en: "Variation along the edge" },
        kind: "enum",
        default: "constant",
        options: [
          { value: "constant", label: { fr: "Constant", en: "Constant" } },
          { value: "variable", label: { fr: "Variable le long de l'arête", en: "Variable along the edge" } },
        ],
      },
      // Variable: "radius" at the start = end of the edge (or chain of tangent edges) closest to the part origin.
      { key: "radius2", label: { fr: "Rayon à l'extrémité la plus éloignée de l'origine", en: "Radius at the end farthest from the origin" }, kind: "length", default: "6", when: { key: "mode", is: ["variable"] } },
      {
        key: "points",
        label: { fr: "Rayons intermédiaires", en: "Intermediate radii" },
        kind: "table",
        default: "[]",
        columns: [
          { label: { fr: "Position", en: "Position" }, kind: "percent" },
          { label: { fr: "Rayon", en: "Radius" }, kind: "length" },
        ],
        when: { key: "mode", is: ["variable"] },
      },
    ],
    refs: {
      kind: "edge",
      label: { fr: "Arêtes", en: "Edges" },
      hint: { fr: "Cliquez les arêtes dans la vue. Aucune arête : toutes les arêtes.", en: "Click edges in the view. No edge: all edges." },
    },
  },
  {
    type: "chamfer",
    label: { fr: "Chanfrein", en: "Chamfer" },
    icon: ICONS.chamfer,
    params: [
      {
        key: "mode",
        label: { fr: "Type", en: "Type" },
        kind: "enum",
        default: "distance",
        options: [
          { value: "distance", label: { fr: "Distances égales", en: "Equal distances" } },
          { value: "twoDistances", label: { fr: "Deux distances", en: "Two distances" } },
          { value: "distanceAngle", label: { fr: "Distance et angle", en: "Distance and angle" } },
        ],
      },
      { key: "distance", label: { fr: "Distance", en: "Distance" }, kind: "length", default: "2" },
      { key: "distance2", label: { fr: "Seconde distance", en: "Second distance" }, kind: "length", default: "4", when: { key: "mode", is: ["twoDistances"] } },
      { key: "angle", label: { fr: "Angle depuis la face de référence", en: "Angle from the reference face" }, kind: "angle", default: "30", when: { key: "mode", is: ["distanceAngle"] } },
      { ...yesNo("flip", "Mesurer la distance sur l'autre face", "Measure the distance on the other face"), when: { key: "mode", is: ["twoDistances", "distanceAngle"] } },
    ],
    refs: {
      kind: "edge",
      label: { fr: "Arêtes", en: "Edges" },
      hint: { fr: "Cliquez les arêtes dans la vue. Aucune arête : toutes les arêtes.", en: "Click edges in the view. No edge: all edges." },
    },
  },
  {
    type: "faceFillet",
    label: { fr: "Congé de faces", en: "Face fillet" },
    icon: ICONS.faceFillet,
    params: [{ key: "radius", label: { fr: "Rayon", en: "Radius" }, kind: "length", default: "3" }],
    // Faces of each side: the fillet rounds the edges they share (adjacent faces).
    refGroups: [
      {
        key: "faces1",
        kind: "face",
        label: { fr: "Faces du premier côté", en: "First side faces" },
        hint: { fr: "Cliquez les faces d'un côté du congé.", en: "Click the faces on one side of the fillet." },
        min: 1,
        filter: "solid",
      },
      {
        key: "faces2",
        kind: "face",
        label: { fr: "Faces du second côté", en: "Second side faces" },
        hint: { fr: "Cliquez les faces de l'autre côté : elles doivent toucher celles du premier côté.", en: "Click the faces on the other side: they must touch those of the first side." },
        min: 1,
        filter: "solid",
      },
    ],
  },
  {
    type: "shell",
    label: { fr: "Coque", en: "Shell" },
    icon: ICONS.shell,
    params: [
      { key: "thickness", label: { fr: "Épaisseur", en: "Thickness" }, kind: "length", default: "2" },
      {
        key: "direction",
        label: { fr: "Côté", en: "Side" },
        kind: "enum",
        default: "inside",
        options: [
          { value: "inside", label: { fr: "Vers l'intérieur", en: "Inside" } },
          { value: "outside", label: { fr: "Vers l'extérieur", en: "Outside" } },
        ],
      },
    ],
    refs: {
      kind: "face",
      label: { fr: "Faces à retirer", en: "Faces to remove" },
      hint: { fr: "Cliquez les faces à ouvrir. Aucune face : coque fermée.", en: "Click the faces to open. No face: closed shell." },
    },
  },
  {
    type: "draft",
    label: { fr: "Dépouille", en: "Draft" },
    icon: ICONS.draft,
    params: [
      { key: "angle", label: { fr: "Angle de dépouille", en: "Draft angle" }, kind: "angle", default: "3" },
      {
        key: "mode",
        label: { fr: "Type", en: "Type" },
        kind: "enum",
        default: "neutral",
        options: [
          { value: "neutral", label: { fr: "Plan neutre", en: "Neutral plane" } },
          { value: "parting", label: { fr: "Ligne de joint (des deux côtés)", en: "Parting line (both sides)" } },
        ],
      },
      {
        key: "neutralFrom",
        label: { fr: "Plan neutre ou de joint", en: "Neutral or parting plane" },
        kind: "enum",
        default: "auto",
        options: [
          // Pull direction deduced from the faces, upward; each face keeps its size at its base, parting line in the
          // middle of the faces.
          { value: "auto", label: { fr: "Automatique (base gardée)", en: "Automatic (base kept)" } },
          { value: "face", label: { fr: "Face plane du corps", en: "Planar face of the body" } },
          { value: "plane", label: { fr: "Plan de base ou de référence", en: "Base or reference plane" } },
        ],
      },
      { key: "plane", label: { fr: "Plan", en: "Plane" }, kind: "plane", default: "XY", when: { key: "neutralFrom", is: ["plane"] } },
      { key: "offset", label: { fr: "Décalage du plan", en: "Plane offset" }, kind: "length", default: "0", when: { key: "neutralFrom", is: ["plane"] } },
      // Parting line: each side narrows away from the plane, the reverse would be an undercut.
      { ...reverse, label: { fr: "Inverser la direction de démoulage", en: "Reverse pull direction" }, when: { key: "mode", is: ["neutral"] } },
    ],
    // Neutral face first: once picked, the clicks go to the faces to draft.
    refGroups: [
      {
        key: "neutral",
        kind: "face",
        label: { fr: "Face neutre", en: "Neutral face" },
        hint: {
          fr: "Cliquez la face plane qui garde ses dimensions : la pièce se rétrécit en s'en éloignant.",
          en: "Click the planar face that keeps its size: the part narrows away from it.",
        },
        min: 1,
        max: 1,
        filter: "solid",
        when: { key: "neutralFrom", is: ["face"] },
      },
      {
        key: "faces",
        kind: "face",
        label: { fr: "Faces à dépouiller", en: "Faces to draft" },
        hint: { fr: "Cliquez les faces à incliner (parois parallèles à la direction de démoulage).", en: "Click the faces to tilt (walls parallel to the pull direction)." },
        min: 1,
        filter: "solid",
      },
    ],
  },
];

/**
 * Reference plane: built on planes, faces, edges or vertices (offset, parallel, midplane, inclined,
 * through an axis, tangent, through three points, normal to an axis). Its construction is in `Feature.datum`,
 * edited by a dedicated panel (the generic parameters are not enough to select the elements).
 */
export const planeFeature: FeatureDefinition = {
  type: "plane",
  label: { fr: "Plan", en: "Plane" },
  icon: svg('<path d="M3 16 8 7h13l-5 9z"/><path d="M12 11.5v-8M10 5.5l2-2 2 2"/>'),
  params: [],
};

/**
 * Derive (reference mode): published interfaces of another part (skeleton) brought in as reference planes, curves and
 * parameters. Its source, interfaces and copy are in `Feature.derive`, edited by a dedicated panel.
 */
export const deriveFeature: FeatureDefinition = {
  type: "derive",
  label: { fr: "Dériver", en: "Derive" },
  icon: svg('<path d="M4 5h7v7H4z" stroke-dasharray="2 1.5"/><path d="M11 8.5h3.5a2.5 2.5 0 0 1 2.5 2.5v3"/><path d="m14.5 12.5 2.5 2.5 2.5-2.5"/><path d="M12 17h9v3h-9z"/>'),
  params: [],
  bodyTarget: "none",
};

/** Ribbon labels shorter than the feature name, read under the title of their group (the full name stays in the panel and the tree). */
const RIBBON_LABELS: Record<string, { fr: string; en: string }> = {
  sketchPattern: { fr: "Sur points", en: "On points" },
  curvePattern: { fr: "Sur courbe", en: "Along curve" },
  tablePattern: { fr: "Sur tableau", en: "From table" },
  // Not "Congé de faces": the ribbon button "Congé" must stay unique.
  faceFillet: { fr: "Raccord de faces", en: "Face blend" },
};

const command = (f: FeatureDefinition) => ({
  id: `part.${f.type}`,
  label: RIBBON_LABELS[f.type] ?? f.label,
  icon: f.icon,
  run: (ctx: { beginFeature(type: string): void }) => ctx.beginFeature(f.type),
});

/** Imported body (STEP): created by Fichier › Importer, with no parameter or ribbon button. */
const importFeature: FeatureDefinition = {
  type: "importStep",
  label: { fr: "Corps importé", en: "Imported body" },
  icon: svg('<path d="M12 3v11m-4-4 4 4 4-4"/><path d="M4 15v4h16v-4"/>'),
  params: [],
};

/** Multi-body features: they act on the target body (`Feature.body`, otherwise the active body). */
const bodyFeatures: FeatureDefinition[] = [
  {
    type: "combineBodies",
    label: { fr: "Combiner des corps", en: "Combine bodies" },
    icon: ICONS.combineBodies,
    params: [
      {
        key: "op",
        label: { fr: "Opération", en: "Operation" },
        kind: "enum",
        default: "add",
        options: [
          { value: "add", label: { fr: "Union", en: "Union" } },
          { value: "cut", label: { fr: "Soustraction", en: "Subtract" } },
          { value: "intersect", label: { fr: "Intersection", en: "Intersect" } },
        ],
      },
      { key: "tools", label: { fr: "Corps outils", en: "Tool bodies" }, kind: "bodies", filter: "solid", default: "" },
      yesNo("keep", "Garder les corps outils", "Keep tool bodies"),
    ],
  },
  {
    type: "moveBody",
    label: { fr: "Déplacer un corps", en: "Move body" },
    icon: ICONS.moveBody,
    bodyTarget: "any",
    params: [
      { key: "dx", label: { fr: "Translation X", en: "Translation X" }, kind: "length", default: "0" },
      { key: "dy", label: { fr: "Translation Y", en: "Translation Y" }, kind: "length", default: "0" },
      { key: "dz", label: { fr: "Translation Z", en: "Translation Z" }, kind: "length", default: "0" },
      { key: "axis", label: { fr: "Axe de rotation (par l'origine)", en: "Rotation axis (through origin)" }, kind: "enum", default: "Z", options: axisOptions },
      { key: "angle", label: { fr: "Angle de rotation", en: "Rotation angle" }, kind: "angle", default: "0" },
      yesNo("copy", "Copie (nouveau corps)", "Copy (new body)"),
    ],
  },
  {
    type: "splitBody",
    label: { fr: "Scinder un corps", en: "Split body" },
    icon: ICONS.splitBody,
    params: [
      { key: "plane", label: { fr: "Plan de coupe", en: "Split plane" }, kind: "plane", default: "YZ" },
      { key: "offset", label: { fr: "Décalage du plan", en: "Plane offset" }, kind: "length", default: "0" },
    ],
  },
  {
    type: "deleteBody",
    label: { fr: "Supprimer un corps", en: "Delete body" },
    icon: ICONS.deleteBody,
    bodyTarget: "any",
    params: [],
  },
];

/**
 * Features that add or remove a tool: they also act on a mesh body (STL…), whose result stays a mesh (core/part/meshedit.cpp).
 * Same list as the TargetKind::SolidOrMesh registrations of cad-core (core/part/registry.cpp).
 */
export const MESH_TARGET_TYPES = [
  "box",
  "cylinder",
  "extrude",
  "twistExtrude",
  "thinExtrude",
  "revolve",
  "sweep",
  "helixSweep",
  "spring",
  "loft",
  "hole",
  "slot",
  "profile",
  "mirror",
  "linearPattern",
  "circularPattern",
  "importStep",
];
for (const f of [...sketchFeatures, ...holeFeatures, profileFeature, ...patternFeatures, ...features, springFeature, importFeature])
  if (MESH_TARGET_TYPES.includes(f.type) && !f.bodyTarget) f.bodyTarget = "solidOrMesh";

export const partBench: Bench = {
  id: "part",
  label: { fr: "Pièce", en: "Part" },
  features: [...sketchFeatures, pullFeature, ribFeature, ...holeFeatures, profileFeature, ...patternFeatures, ...features, springFeature, ...bodyFeatures, planeFeature, deriveFeature, importFeature],
  ribbon: [
    { id: "sketch", label: { fr: "Esquisse", en: "Sketch" }, commands: sketchFeatures.slice(0, 1).map(command) },
    { id: "reference", label: { fr: "Référence", en: "Reference" }, commands: [planeFeature, deriveFeature].map(command) },
    { id: "from-sketch", label: { fr: "Depuis une esquisse", en: "From sketch" }, stacked: true, commands: [...sketchFeatures.slice(1), pullFeature, ribFeature, ...holeFeatures, profileFeature].map(command) },
    { id: "pattern", label: { fr: "Répétition", en: "Pattern" }, stacked: true, commands: patternFeatures.map(command) },
    { id: "primitives", label: { fr: "Primitives", en: "Primitives" }, stacked: true, commands: [...features.slice(0, 2), springFeature].map(command) },
    { id: "dress-up", label: { fr: "Finition", en: "Dress-up" }, stacked: true, commands: features.slice(2).map(command) },
    { id: "bodies", label: { fr: "Corps", en: "Bodies" }, stacked: true, commands: bodyFeatures.map(command) },
  ],
};

// Modeling details and direct editing (modeling.ts): a group after Dress-up.
partBench.features.push(...detailFeatures);
partBench.ribbon.splice(partBench.ribbon.findIndex((g) => g.id === "dress-up") + 1, 0, {
  id: "details",
  label: { fr: "Détails", en: "Details" },
  stacked: true,
  commands: detailFeatures.map(command),
});
partBench.features.push(...directFeatures);
partBench.ribbon.splice(partBench.ribbon.findIndex((g) => g.id === "details") + 1, 0, {
  id: "direct-editing",
  label: { fr: "Édition directe", en: "Direct editing" },
  stacked: true,
  commands: directFeatures.map(command),
});
