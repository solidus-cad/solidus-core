import { THREAD_SIZE_KEY, THREADS, type FeatureDefinition, type ParamSpec } from "@solidus-cad/sdk";

/**
 * Part modeling details and direct editing: thread on a cylindrical face (core/part/thread.cpp), text or contours
 * wrapped on a face, editing of faces without history (also on an imported STEP body).
 */

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

const yesNo = (key: string, fr: string, en: string, def = "no"): ParamSpec => ({
  key,
  label: { fr, en },
  kind: "enum",
  default: def,
  options: [
    { value: "no", label: { fr: "Non", en: "No" } },
    { value: "yes", label: { fr: "Oui", en: "Yes" } },
  ],
});

/** Cylindrical standards of the thread feature (the taper Rc and NPT are left to the tapped holes). */
const THREAD_STANDARDS = ["M", "MF", "G", "UNC", "UNF"] as const;

export const threadFeature: FeatureDefinition = {
  type: "thread",
  label: { fr: "Filetage", en: "Thread" },
  icon: svg('<path d="M8 3h8v18H8z"/><path d="M8 6l8 2M8 10l8 2M8 14l8 2M8 18l8 2"/>'),
  params: [
    {
      key: "mode",
      label: { fr: "Représentation", en: "Representation" },
      kind: "enum",
      default: "cosmetic",
      options: [
        { value: "cosmetic", label: { fr: "Cosmétique (traits fins, mise en plan)", en: "Cosmetic (thin lines, drawing)" } },
        { value: "modeled", label: { fr: "Modélisé (hélice, profil ISO 60°)", en: "Modeled (helix, ISO 60° profile)" } },
      ],
    },
    {
      key: "thread",
      label: { fr: "Norme de filetage", en: "Thread standard" },
      kind: "enum",
      default: "M",
      options: [
        { value: "M", label: { fr: "Métrique ISO (M)", en: "ISO metric (M)" } },
        { value: "MF", label: { fr: "Métrique pas fin (M×P)", en: "ISO metric fine (M×P)" } },
        { value: "G", label: { fr: "Gaz cylindrique G (ISO 228)", en: "Pipe parallel G (ISO 228)" } },
        { value: "UNC", label: { fr: "UNC (unifié gros pas)", en: "UNC (unified coarse)" } },
        { value: "UNF", label: { fr: "UNF (unifié pas fin)", en: "UNF (unified fine)" } },
        { value: "custom", label: { fr: "Personnalisé (Ø × pas)", en: "Custom (Ø × pitch)" } },
      ],
    },
    ...THREAD_STANDARDS.map((std): ParamSpec => {
      const sizes = Object.keys(THREADS[std]);
      return {
        key: THREAD_SIZE_KEY[std],
        label: { fr: "Taille", en: "Size" },
        kind: "enum",
        default: std === "M" ? "M8" : sizes[Math.min(2, sizes.length - 1)]!,
        when: { key: "thread", is: [std] },
        options: sizes.map((n) => ({ value: n, label: { fr: n, en: n } })),
      };
    }),
    { key: "threadD", label: { fr: "Diamètre nominal", en: "Nominal diameter" }, kind: "length", default: "10", when: { key: "thread", is: ["custom"] } },
    { key: "threadPitch", label: { fr: "Pas", en: "Pitch" }, kind: "length", default: "1.5", when: { key: "thread", is: ["custom"] } },
    {
      key: "lengthMode",
      label: { fr: "Longueur filetée", en: "Thread length" },
      kind: "enum",
      default: "full",
      options: [
        { value: "full", label: { fr: "Toute la face", en: "Whole face" } },
        { value: "length", label: { fr: "Longueur saisie", en: "Custom length" } },
      ],
    },
    { key: "length", label: { fr: "Longueur", en: "Length" }, kind: "length", default: "10", when: { key: "lengthMode", is: ["length"] } },
    yesNo("reverse", "Partir de l'autre extrémité", "Start from the other end"),
  ],
  refGroups: [
    {
      key: "face",
      kind: "face",
      label: { fr: "Face cylindrique", en: "Cylindrical face" },
      hint: {
        fr: "Cliquez la face cylindrique à fileter : un arbre (filetage extérieur) ou un perçage à l'avant-trou (taraudage).",
        en: "Click the cylindrical face to thread: a shaft (external thread) or a bore at the tap drill size (internal thread).",
      },
      min: 1,
      max: 1,
      filter: "solid",
    },
  ],
};

export const wrapFeature: FeatureDefinition = {
  type: "wrap",
  label: { fr: "Enroulement", en: "Wrap" },
  icon: svg('<path d="M6 5v14M18 5v14"/><ellipse cx="12" cy="5" rx="6" ry="2"/><path d="M6 19c0 1.1 2.7 2 6 2s6-.9 6-2"/><path d="M9 10h3l-2 4h3"/>'),
  params: [
    { key: "sketch", label: { fr: "Esquisse (texte, logo, contours)", en: "Sketch (text, logo, contours)" }, kind: "sketch", default: "" },
    {
      key: "mode",
      label: { fr: "Type", en: "Type" },
      kind: "enum",
      default: "emboss",
      options: [
        { value: "emboss", label: { fr: "En relief (ajout de matière)", en: "Emboss (add material)" } },
        { value: "engrave", label: { fr: "Gravé (enlèvement de matière)", en: "Engrave (remove material)" } },
      ],
    },
    { key: "depth", label: { fr: "Hauteur ou profondeur", en: "Height or depth" }, kind: "length", default: "1" },
  ],
  refGroups: [
    {
      key: "face",
      kind: "face",
      label: { fr: "Face cylindrique ou conique", en: "Cylindrical or conical face" },
      hint: {
        fr: "Cliquez la face cylindrique ou conique sur laquelle enrouler l'esquisse (son plan doit être parallèle à l'axe : la partie face à l'esquisse est recouverte ; sur un cône, l'esquisse est son développement à plat).",
        en: "Click the cylindrical or conical face to wrap the sketch onto (its plane must be parallel to the axis: the side facing the sketch is covered; on a cone, the sketch is its flat development).",
      },
      min: 1,
      max: 1,
      filter: "solid",
    },
  ],
};

/** Features of the "Details" group of the Part ribbon. */
export const detailFeatures: FeatureDefinition[] = [threadFeature, wrapFeature];

/** Picking of the faces of a direct editing feature. */
const facesGroup = (fr: string, en: string, hintFr: string, hintEn: string): NonNullable<FeatureDefinition["refGroups"]>[number] => ({
  key: "faces",
  kind: "face",
  label: { fr, en },
  hint: { fr: hintFr, en: hintEn },
  min: 1,
  filter: "solid",
});

export const deleteFaceFeature: FeatureDefinition = {
  type: "deleteFace",
  label: { fr: "Supprimer des faces", en: "Delete faces" },
  icon: svg('<path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M9 9l6 6M15 9l-6 6"/>'),
  params: [],
  refGroups: [
    facesGroup(
      "Faces à supprimer",
      "Faces to delete",
      "Cliquez les faces à supprimer (un trou, un congé, un bossage…) : les faces voisines se prolongent pour refermer le solide. Fonctionne aussi sur un corps STEP importé.",
      "Click the faces to delete (a hole, a fillet, a boss…): the neighbouring faces extend to close the solid. Also works on an imported STEP body.",
    ),
  ],
};

export const moveHoleFeature: FeatureDefinition = {
  type: "moveHole",
  label: { fr: "Déplacer un trou", en: "Move hole" },
  icon: svg('<path d="M3 9l9-4 9 4-9 4z"/><ellipse cx="9" cy="9" rx="2.5" ry="1.1" stroke-dasharray="1.5 1.5"/><ellipse cx="15" cy="9" rx="2.5" ry="1.1"/><path d="M10 15h7m-2-2 2 2-2 2"/>'),
  params: [
    { key: "dx", label: { fr: "Déplacement X", en: "Move X" }, kind: "length", default: "10" },
    { key: "dy", label: { fr: "Déplacement Y", en: "Move Y" }, kind: "length", default: "0" },
    { key: "dz", label: { fr: "Déplacement Z", en: "Move Z" }, kind: "length", default: "0" },
  ],
  refGroups: [
    facesGroup(
      "Faces du trou ou du bossage",
      "Faces of the hole or boss",
      "Cliquez toutes les faces du trou (paroi, fond, chanfrein…) ou du bossage : la forme est rebouchée puis refaite plus loin. Fonctionne aussi sur un corps STEP importé.",
      "Click all the faces of the hole (wall, bottom, chamfer…) or of the boss: the form is filled then made again further on. Also works on an imported STEP body.",
    ),
  ],
};

export const offsetFaceFeature: FeatureDefinition = {
  type: "offsetFace",
  label: { fr: "Décaler des faces", en: "Offset faces" },
  icon: svg('<path d="M4 9l8-4 8 4v8l-8 4-8-4z"/><path d="M4 9l8 4 8-4M12 13v8"/><path d="M12 9V3m-2 2 2-2 2 2"/>'),
  params: [{ key: "distance", label: { fr: "Distance (négative : vers la matière)", en: "Distance (negative: into the material)" }, kind: "length", default: "2" }],
  refGroups: [
    facesGroup(
      "Faces à décaler",
      "Faces to offset",
      "Cliquez les faces à déplacer suivant leur normale : les faces voisines suivent. Fonctionne aussi sur un corps STEP importé.",
      "Click the faces to move along their normal: the neighbouring faces follow. Also works on an imported STEP body.",
    ),
  ],
};

/** Features of the "Direct editing" group of the Part ribbon: they work on the faces, without the history. */
export const directFeatures: FeatureDefinition[] = [deleteFaceFeature, moveHoleFeature, offsetFaceFeature];
