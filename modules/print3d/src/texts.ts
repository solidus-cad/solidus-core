import { defineTexts } from "@app/i18n.ts";

/** Texts of the 3D printing module: plugin-specific dictionary, translations in `locales/` (see `defineTexts`). */
const dict = {
  "bench": { fr: "Impression 3D", en: "3D printing" },
  "tool": { fr: "Impression 3D", en: "3D print" },
  "toolHint": {
    fr: "Orientation sur le plateau, porte-à-faux et supports, parois et trous trop fins, export 3MF vers les trancheurs, treillis",
    en: "Orientation on the build plate, overhangs and supports, thin walls and holes, 3MF export to slicers, lattices",
  },
  "noPart": { fr: "Aucun solide à imprimer dans la pièce.", en: "No solid to print in the part." },
  "show": { fr: "Afficher", en: "Show" },
  "view.overhang": { fr: "Porte-à-faux", en: "Overhangs" },
  "view.walls": { fr: "Parois", en: "Walls" },
  "view.lattice": { fr: "Treillis", en: "Lattice" },

  "sec.orient": { fr: "Orientation", en: "Orientation" },
  "criterion": { fr: "Critère", en: "Criterion" },
  "crit.support": { fr: "Moins de support", en: "Least support" },
  "crit.height": { fr: "Hauteur minimale", en: "Lowest height" },
  "crit.contact": { fr: "Plus grand appui", en: "Largest contact" },
  "orientRule": {
    fr: "Liste fixe : les six directions des axes et les plus grandes faces planes, mesurées avec les mêmes règles et triées par le critère choisi. La première est proposée.",
    en: "Fixed list: the six axis directions and the largest flat faces, measured with the same rules and sorted by the chosen criterion. The first one is proposed.",
  },
  "col.down": { fr: "Au plateau", en: "On the plate" },
  "col.support": { fr: "Support cm³", en: "Support cm³" },
  "col.overhang": { fr: "Débord cm²", en: "Overhang cm²" },
  "col.height": { fr: "Haut. mm", en: "Height mm" },
  "col.contact": { fr: "Appui cm²", en: "Contact cm²" },
  "face": { fr: "Face", en: "Face" },
  "pickFace": { fr: "Poser une face", en: "Lay a face flat" },
  "pickHint": { fr: "Cliquer une face de la pièce : elle est posée sur le plateau.", en: "Click a face of the part: it is laid on the plate." },
  "rotZ": { fr: "Rotation sur le plateau", en: "Turn on the plate" },
  "original": { fr: "Orientation d'origine", en: "Original orientation" },

  "sec.overhang": { fr: "Porte-à-faux", en: "Overhangs" },
  "angle": { fr: "Angle critique (depuis la verticale)", en: "Critical angle (from the vertical)" },
  "overhangArea": { fr: "Surface en porte-à-faux", en: "Overhanging area" },
  "supportVolume": { fr: "Volume de support estimé", en: "Estimated support volume" },
  "height": { fr: "Hauteur d'impression", en: "Print height" },
  "bedArea": { fr: "Surface d'appui", en: "Contact area" },
  "overhangRule": {
    fr: "Une face déborde quand sa normale descend plus que l'angle ne le permet (n·haut < −sin α). Support = surface projetée × hauteur jusqu'au plateau ou à la pièce en dessous (estimation haute).",
    en: "A face overhangs when its normal points down more than the angle allows (n·up < −sin α). Support = projected area × height down to the plate or the part below (upper estimate).",
  },
  "legend.ok": { fr: "Imprimable", en: "Printable" },
  "legend.overhang": { fr: "Porte-à-faux", en: "Overhang" },
  "legend.bed": { fr: "Sur le plateau", en: "On the plate" },

  "sec.walls": { fr: "Parois et trous", en: "Walls and holes" },
  "minWall": { fr: "Paroi minimale", en: "Minimum wall" },
  "minHole": { fr: "Trou minimal (Ø)", en: "Minimum hole (Ø)" },
  "thinArea": { fr: "Surface trop fine", en: "Area too thin" },
  "thinnest": { fr: "Paroi la plus fine", en: "Thinnest wall" },
  "holes": { fr: "Trous trop petits", en: "Holes too small" },
  "none": { fr: "aucun", en: "none" },
  "wallsRule": {
    fr: "Des rayons partent des faces vers l'intérieur de la matière : la distance à la face opposée est l'épaisseur locale. Trous : faces cylindriques d'alésage.",
    en: "Rays go from the faces into the material: the distance to the opposite face is the local thickness. Holes: cylindrical bore faces.",
  },
  "legend.thin": { fr: "Trop fin", en: "Too thin" },

  "sec.plate": { fr: "Plateau et export", en: "Plate and export" },
  "plateSize": { fr: "Plateau (mm)", en: "Plate (mm)" },
  "copies": { fr: "Exemplaires", en: "Copies" },
  "gap": { fr: "Écart", en: "Gap" },
  "overflow": { fr: "Le plateau est trop petit pour ces exemplaires.", en: "The plate is too small for these copies." },
  "export3mf": { fr: "Exporter le 3MF", en: "Export 3MF" },
  "openIn": { fr: "Ouvrir dans {name}", en: "Open in {name}" },
  "noSlicer": {
    fr: "Aucun trancheur trouvé (PrusaSlicer, Cura, Bambu Studio, OrcaSlicer) : exporter le 3MF puis l'ouvrir dans le trancheur.",
    en: "No slicer found (PrusaSlicer, Cura, Bambu Studio, OrcaSlicer): export the 3MF, then open it in the slicer.",
  },
  "webSlicer": { fr: "Exporter le 3MF puis l'ouvrir dans le trancheur (PrusaSlicer, Cura, Bambu Studio, OrcaSlicer).", en: "Export the 3MF, then open it in the slicer (PrusaSlicer, Cura, Bambu Studio, OrcaSlicer)." },
  "opened": { fr: "Plateau ouvert dans {name}", en: "Plate opened in {name}" },
  "exportNote": { fr: "Orientation, millimètres et couleur de la pièce ; une occurrence par exemplaire.", en: "Orientation, millimeters and part color; one build item per copy." },

  "sec.lattice": { fr: "Treillis", en: "Lattice" },
  "kind": { fr: "Motif", en: "Pattern" },
  "k.cubic": { fr: "Cubique", en: "Cubic" },
  "k.octet": { fr: "Octet", en: "Octet" },
  "k.gyroid": { fr: "Gyroïde (approché)", en: "Gyroid (approximate)" },
  "pitch": { fr: "Pas", en: "Pitch" },
  "thickness": { fr: "Épaisseur", en: "Thickness" },
  "shell": { fr: "Coque", en: "Shell" },
  "generate": { fr: "Générer", en: "Generate" },
  "computing": { fr: "Calcul…", en: "Computing…" },
  "latticeInfo": { fr: "{n} triangles, {v} cm³ ({p} % de la pièce)", en: "{n} triangles, {v} cm³ ({p} % of the part)" },
  "latticeNote": { fr: "Maillage d'impression : la pièce elle-même n'est pas modifiée.", en: "Print mesh: the part itself is not changed." },
  "useLattice": { fr: "Exporter le treillis à la place de la pièce", en: "Export the lattice instead of the part" },
  "clearLattice": { fr: "Effacer", en: "Clear" },
} as const;

export type PKey = keyof typeof dict;

export const pt: (key: PKey) => string = defineTexts("print3d", dict, import.meta.glob<Record<string, string>>("./locales/*.json", { import: "default" }));

/** Text with `{name}` placeholders replaced. */
export const ptf = (key: PKey, values: Record<string, string | number>): string => pt(key).replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? ""));
