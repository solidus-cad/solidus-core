import { createPartDocument, type Feature, type FeatureDefinition, type PartDocument } from "@solidus-cad/sdk";
import { designationFields, fill, GRADES, isSize, isStainless, recipeOf, referenceOf, SIZES, type FastenerSpec, type Grade } from "../engine/index.ts";
import { bt } from "./texts.ts";

export const PLUGIN_ID = "pro.solidus.bolts";
export const VERSION = "0.1.0";
export const FASTENER = `${PLUGIN_ID}/fastener`;

const ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><path d="M7 3h10v4H7z"/><path d="M10 7v13l2 1.5 2-1.5V7"/><path d="M10 10l4 1.5M10 13l4 1.5M10 16l4 1.5"/></svg>';
export const BOLT_ICON = ICON;

/** Feature of a fastener part: re-editable (size, length, class), geometry built by the module. */
export const FASTENER_DEF: FeatureDefinition = {
  type: FASTENER,
  label: { fr: "Visserie", en: "Fastener" },
  icon: ICON,
  params: [
    {
      key: "kind",
      label: { fr: "Élément", en: "Item" },
      kind: "enum",
      default: "screw",
      options: [
        { value: "screw", label: { fr: "Vis", en: "Screw" } },
        { value: "nut", label: { fr: "Écrou", en: "Nut" } },
        { value: "washer", label: { fr: "Rondelle", en: "Washer" } },
      ],
    },
    {
      key: "standard",
      label: { fr: "Norme", en: "Standard" },
      kind: "enum",
      default: "ISO 4762",
      options: ["ISO 4762", "ISO 4017", "ISO 4032", "ISO 7089"].map((s) => ({ value: s, label: { fr: s, en: s } })),
    },
    { key: "size", label: { fr: "Diamètre", en: "Size" }, kind: "enum", default: "8", options: SIZES.map((d) => ({ value: String(d), label: { fr: `M${d}`, en: `M${d}` } })) },
    { key: "length", label: { fr: "Longueur", en: "Length" }, kind: "length", default: "30", when: { key: "kind", is: ["screw"] } },
    { key: "grade", label: { fr: "Classe", en: "Class" }, kind: "enum", default: "8.8", options: GRADES.map((g) => ({ value: g, label: { fr: g, en: g } })) },
  ],
};

/** Spec of the feature's evaluated parameters. */
export function specOfValues(v: Record<string, number | string>): FastenerSpec {
  const d = Number(v.size);
  if (!isSize(d)) throw new Error(`M${d}`);
  const kind = v.kind === "nut" || v.kind === "washer" ? v.kind : "screw";
  const standard = kind === "nut" ? "ISO 4032" : kind === "washer" ? "ISO 7089" : v.standard === "ISO 4017" ? "ISO 4017" : "ISO 4762";
  return { kind, standard, d, length: Number(v.length), grade: (GRADES as readonly string[]).includes(String(v.grade)) ? (v.grade as Grade) : "8.8" };
}

/** Designation in the interface language: "Vis CHC ISO 4762 M8×30 - 8.8". */
export const designationOf = (f: FastenerSpec): string => fill(bt(`des.${f.standard}` as "des.ISO 4762"), designationFields(f));

/** Part document of a fastener: one feature, designation and reference for the bill of materials. */
export function fastenerPart(f: FastenerSpec): PartDocument {
  const designation = designationOf(f);
  const doc = createPartDocument(designation);
  const feature: Feature = {
    id: "fastener",
    name: bt(`f.${f.kind}`),
    type: FASTENER,
    params: { kind: f.kind, standard: f.standard, size: String(f.d), length: String(f.length ?? 30), grade: f.grade },
    plugin: { id: PLUGIN_ID, version: VERSION, recipe: recipeOf(f) },
  };
  doc.features = [feature];
  doc.rollback = 1;
  doc.appearance = { color: isStainless(f.grade) ? "#b9bec4" : "#3a3f47" };
  doc.material = { name: fill(bt(isStainless(f.grade) ? "stainless" : "steel"), { g: f.grade }), density: isStainless(f.grade) ? 7.93 : 7.85 };
  doc.properties = {
    reference: referenceOf(f),
    designation,
    author: "",
    revision: "",
    custom: [
      { label: bt("f.standard"), value: f.standard },
      { label: bt("size"), value: `M${f.d}` },
      ...(f.kind === "screw" ? [{ label: bt("length"), value: `${f.length} mm` }] : []),
      { label: bt("grade"), value: f.grade },
    ],
  };
  return doc;
}
