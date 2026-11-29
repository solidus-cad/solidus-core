import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { ImportedSource } from "@solidus-cad/sdk";

/**
 * FreeCAD documents (.FCStd): a zip holding Document.xml (objects and properties), GuiDocument.xml (display,
 * optional) and one OCCT BRep file per shape. The kernel reads and writes BRep itself (format "brep"):
 * this module only reads and writes the envelope. Geometry only: the FreeCAD feature tree is not rebuilt.
 */

/** Object types whose shape is not a part: construction geometry, sketches, containers. */
const SKIPPED_TYPE = /^(Sketcher::|App::|Spreadsheet::|TechDraw::|Fem::|Mesh::|PartDesign::(Plane|Line|Point|CoordinateSystem)$)/;

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (XML_ENTITIES[e] ?? m),
  );
const escapeXml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) out[m[1]!] = unescapeXml(m[2]!);
  return out;
}

/** Contents of the first `<tag …>…</tag>` section (empty if absent). */
const section = (xml: string, tag: string): string => xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] ?? "";

interface FcProperty {
  type: string;
  body: string;
}

/** `<Object name="…">…<Property name="…" type="…">…</Property>…</Object>` blocks of an ObjectData or ViewProviderData section. */
function objectProperties(xml: string, element: "Object" | "ViewProvider"): Map<string, Map<string, FcProperty>> {
  const out = new Map<string, Map<string, FcProperty>>();
  for (const m of xml.matchAll(new RegExp(`<${element}\\b([^>]*[^/])>([\\s\\S]*?)</${element}>`, "g"))) {
    const name = attrs(m[1]!).name;
    if (!name) continue;
    const props = new Map<string, FcProperty>();
    for (const p of m[2]!.matchAll(/<Property\b([^>]*)>([\s\S]*?)<\/Property>/g)) {
      const a = attrs(p[1]!);
      if (a.name) props.set(a.name, { type: a.type ?? "", body: p[2]! });
    }
    out.set(name, props);
  }
  return out;
}

const boolOf = (p: FcProperty | undefined): boolean | undefined => {
  const v = p?.body.match(/<Bool\b[^>]*\bvalue="([^"]*)"/)?.[1];
  return v === undefined ? undefined : v === "true";
};

/** A BRep shape with at least one face: sketches, wires and points are not imported. */
function hasFaces(bytes: Uint8Array): boolean {
  if (/^[\r\n]*Open CASCADE Topology/.test(strFromU8(bytes.subarray(0, 32)))) return true; // binary: not inspected
  return /^Fa\s*$/m.test(strFromU8(bytes));
}

export const isFreecadFile = (name: string): boolean => name.toLowerCase().endsWith(".fcstd");

/**
 * Visible solid or surface shapes of a FreeCAD document, in the order of the document. Visibility comes
 * from GuiDocument.xml, otherwise from the Visibility property of Document.xml (FreeCAD 0.19 and later):
 * a PartDesign body is shown, its intermediate features are hidden, so the result is the finished part.
 */
export function readFreecad(data: Uint8Array): ImportedSource[] {
  const zip = unzipSync(data);
  const docXml = zip["Document.xml"];
  if (!docXml) throw new Error("Document.xml missing");
  const xml = strFromU8(docXml);
  const types = new Map<string, string>();
  for (const m of section(xml, "Objects").matchAll(/<Object\b([^>]*)\/?>/g)) {
    const a = attrs(m[1]!);
    if (a.name) types.set(a.name, a.type ?? "");
  }
  const objects = objectProperties(section(xml, "ObjectData"), "Object");
  const gui = zip["GuiDocument.xml"] ? objectProperties(strFromU8(zip["GuiDocument.xml"]), "ViewProvider") : new Map<string, Map<string, FcProperty>>();

  const candidates: (ImportedSource & { visible: boolean })[] = [];
  for (const [name, props] of objects) {
    if (SKIPPED_TYPE.test(types.get(name) ?? "")) continue;
    const shape = [...props.values()].find((p) => p.type === "Part::PropertyPartShape");
    const file = shape?.body.match(/<Part\b[^>]*\bfile="([^"]*)"/)?.[1];
    const bytes = file ? zip[unescapeXml(file)] : undefined;
    if (!bytes?.length || !hasFaces(bytes)) continue;
    const label = props.get("Label")?.body.match(/<String\b[^>]*\bvalue="([^"]*)"/)?.[1];
    const visible = boolOf(gui.get(name)?.get("Visibility")) ?? boolOf(props.get("Visibility")) ?? true;
    candidates.push({ name: label ? unescapeXml(label) : name, format: "brep", bytes, visible });
  }
  const shown = candidates.filter((c) => c.visible);
  return (shown.length ? shown : candidates).map(({ name, format, bytes }) => ({ name, format, bytes }));
}

/** One FreeCAD object per shape: its label and its BRep (text, mm). */
export interface FreecadObject {
  label: string;
  brep: Uint8Array;
}

/**
 * FreeCAD document of Part::Feature objects (non-parametric shapes, like a STEP import in FreeCAD).
 * Document.xml comes first and the shapes follow in the order Document.xml cites them: FreeCAD reads the
 * archive sequentially.
 */
export function writeFreecad(label: string, objects: FreecadObject[]): Uint8Array {
  const names = objects.map((_, i) => (i === 0 ? "Shape" : `Shape${String(i).padStart(3, "0")}`));
  const prop = (name: string, type: string, body: string) => `                <Property name="${name}" type="${type}">\n                    ${body}\n                </Property>`;
  const xml = [
    `<?xml version='1.0' encoding='utf-8'?>`,
    `<!--`,
    ` Written by Solidus: Part::Feature shapes, no feature history.`,
    `-->`,
    `<Document SchemaVersion="4" ProgramVersion="0.21" FileVersion="1">`,
    `    <Properties Count="1" TransientCount="0">`,
    prop("Label", "App::PropertyString", `<String value="${escapeXml(label)}"/>`).replace(/^ {8}/gm, ""),
    `    </Properties>`,
    `    <Objects Count="${objects.length}" Dependencies="1">`,
    ...names.map((n) => `        <ObjectDeps Name="${n}" Count="0"/>`),
    ...names.map((n, i) => `        <Object type="Part::Feature" name="${n}" id="${i + 1}"/>`),
    `    </Objects>`,
    `    <ObjectData Count="${objects.length}">`,
    ...objects.flatMap((o, i) => [
      `        <Object name="${names[i]}">`,
      `            <Properties Count="2" TransientCount="0">`,
      prop("Label", "App::PropertyString", `<String value="${escapeXml(o.label)}"/>`),
      prop("Shape", "Part::PropertyPartShape", `<Part file="${names[i]}.Shape.brp"/>`),
      `            </Properties>`,
      `        </Object>`,
    ]),
    `    </ObjectData>`,
    `</Document>`,
    ``,
  ].join("\n");
  const files: Record<string, Uint8Array> = { "Document.xml": strToU8(xml) };
  objects.forEach((o, i) => (files[`${names[i]}.Shape.brp`] = o.brep));
  return zipSync(files);
}
