import { unwrap } from "solid-js/store";
import { createAssemblyDocument, createImportedBodiesPart, createImportedPart, newId, type AssemblyComponent, type AssemblyDocument, type Feature, type PartDocument } from "@solidus-cad/sdk";
import { exportPlaced, exportShape, kernelQuery, lastPartResult, setMessage, state, type FileExportFormat } from "./store.ts";
import { isFreecadFile, readFreecad } from "./exchange/freecad.ts";
import { isSolidcraftFile, readSolidcraft } from "./exchange/solidcraft.ts";
import { closedFormat, unreadableFormat } from "./exchange/proprietary.ts";
import { igesPartColors, stepPmiDims, type IgesColors, type MeasuredNote, type StepPmiResult } from "./exchange/stepPmi.ts";
import { assemblyContext, meshContext, pmiDrawing, pmiGeometry, type PmiGeometry } from "./pmi.ts";
import {
  CONVERTER_ASSEMBLIES,
  CONVERTER_INPUTS,
  converterExtension,
  converterInfo,
  converterInputs,
  converterKnown,
  convertFile,
  importableThroughConverter,
  isLossy,
  refusedByCheck,
  type Conversion,
} from "./exchange/converter.ts";
import { assemblyStructure, fileOfPath, matchComponents } from "./exchange/assembly.ts";
import { recordConversion, type ConversionStep } from "./components/ConversionDialog.tsx";
import { isDesktop } from "./desktop.ts";
import { activate, activeKind, addPartDocument, asmLeaves, canDropInto, dropInto, insertAssembly, insertPart, openAssemblyBundle, partDoc, partMeshReady, openPartDocument, ws } from "./workspace.ts";
import { leafCount, partStep, stepPartColors, stepStructure, type StepColors, type StepStructure } from "./exchange/stepAssembly.ts";
import { nextFrame, setImportProgress, watchImportProgress } from "./components/ImportProgress.tsx";
import { ASSEMBLY_FILTER, importNative, isFileDoc, isNativeFile, nameOf, nativeFilters, openFile, PART_FILTER, saveDoc } from "./docfiles/documents.ts";
import { docFile, docFs } from "./docfiles/fs.ts";
import { buildPack, openPack, preparePackShapes } from "./docfiles/pack.ts";
import { docKind, docKinds, importedExtensions, importerOf, stepRecognizer } from "./host.ts";
import { t, tx } from "./i18n.ts";
import { definitionOf } from "./plugins/benches.ts";
import { extname, safeFileName } from "./docfiles/path.ts";
import { docLockReason, editBlocked, readOnly } from "./edition.ts";
import { ask } from "./components/Dialog.tsx";
import { askStepImport } from "./components/StepImportDialog.tsx";
import { askImportFormats } from "./components/ImportFormatsDialog.tsx";

/** Native formats (.vpart, .vasm, .vdrw): see docfiles/documents.ts. */

type Picker = (opts: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>;

export async function saveBlob(data: Uint8Array, name: string, mime: string, ext: string): Promise<void> {
  const blob = new Blob([data as BlobPart], { type: mime });
  const picker = (window as unknown as { showSaveFilePicker?: Picker }).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker({ suggestedName: name, types: [{ description: ext, accept: { [mime]: [ext] } }] });
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
      return;
    } catch (e) {
      if ((e as DOMException).name === "AbortError") throw e;
      // otherwise: fall back to the download
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Saves the active document to its file (asks where the first time); false if the user cancelled. A document that
 * cannot be saved where it is (read-only copy of a published version, released revision…) is not refused: a copy
 * is offered instead.
 */
export function saveActive(): Promise<boolean> {
  if (readOnly()) return (editBlocked(), Promise.resolve(false));
  const kind = activeKind();
  const module = kind !== "part" && kind !== "assembly" ? docKind(kind) : undefined;
  const locked = docLockReason(ws.activeId);
  if (locked && isFileDoc(ws.activeId)) return saveCopyInstead(locked);
  if (locked) return (editBlocked(), Promise.resolve(false));
  return module ? module.save() : saveDoc(ws.activeId);
}

/** Saves the active document to a new file; open assemblies and drawings then reference it there. */
export function saveActiveAs(): Promise<boolean> {
  if (readOnly()) return (editBlocked(), Promise.resolve(false));
  // Saving a copy is always allowed, even for a locked document: the copy is a new, editable file.
  if (isFileDoc(ws.activeId)) return saveDoc(ws.activeId, { as: true, ...(docLockReason(ws.activeId) ? { dir: copyDir(ws.activeId), name: copyName(ws.activeId) } : {}) });
  return saveActive();
}

/** A locked document: "Save a copy" proposed (next to the project folder root, not inside the locked copies). */
async function saveCopyInstead(reason: string): Promise<boolean> {
  const id = ws.activeId;
  const choice = await ask(t("file.lockedTitle"), `${reason} ${t("file.lockedCopy")}`, [
    { id: "copy", label: t("file.saveCopy"), primary: true },
    { id: "cancel", label: t("ws.cancel") },
  ], "cancel");
  if (choice !== "copy") return false;
  return saveDoc(id, { as: true, dir: copyDir(id), name: copyName(id) });
}

const copyName = (id: string) => t("file.copyName").replace("{name}", nameOf(id));

/** Folder offered for the copy of a locked document: outside the hidden `.cadycam/` folder of a project. */
function copyDir(id: string): string | undefined {
  const f = docFile(id);
  if (!f) return undefined;
  const i = f.search(/(^|\/)\.cadycam\//);
  return i >= 0 ? f.slice(0, i) : f.replace(/\/[^/]*$/, "");
}

const STEP_FILTER = { name: "STEP", exts: ["step", "stp"] };
const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/**
 * Opens a part, an assembly, a drawing or a module document (and the documents it references), or a STEP file
 * directly (one part, or an assembly when the file holds one), without going through File › Import.
 */
export async function openDocument(): Promise<void> {
  const own = nativeFilters();
  const path = await docFs.pickOpen([{ name: own[0]!.name, exts: [...own[0]!.exts, ...STEP_FILTER.exts] }, ...own.slice(1), STEP_FILTER]);
  if (!path) return;
  if (isStep(path)) await stepFromDisk(path, null);
  else await openFile(path);
}

/**
 * Assembly toolbar and Documents panel: a part or an assembly (.vpart, .vasm, opened with its file) or a STEP
 * file picked on disk is inserted into the active assembly.
 */
export async function insertFromFile(): Promise<void> {
  const asmId = activeKind() === "assembly" && ws.asm && !readOnly() ? ws.activeId : null;
  if (!asmId) return;
  const path = await docFs.pickOpen([{ name: "cadycam, STEP", exts: [...PART_FILTER.exts, ...ASSEMBLY_FILTER.exts, ...STEP_FILTER.exts] }, PART_FILTER, ASSEMBLY_FILTER, STEP_FILTER]);
  if (!path) return;
  if (isStep(path)) return stepFromDisk(path, asmId);
  const id = await openFile(path, { activate: false });
  if (!id || !ws.entries.some((e) => e.id === asmId)) return;
  if (ws.activeId !== asmId) activate(asmId);
  if (canDropInto(id, asmId)) dropInto(id, asmId);
  else setMessage(t("ws.cannotInsert").replace("{name}", nameOf(id)));
}

/** STEP file of the disk: opened, or inserted into the assembly `intoAsm`. */
async function stepFromDisk(path: string, intoAsm: string | null): Promise<void> {
  try {
    await importStep(fileName(path), await docFs.read(path), intoAsm);
  } catch {
    setMessage(t("status.openError"));
  }
}

/**
 * A STEP file: an assembly when it holds one (one part per product), otherwise one part with the colors of the
 * file; opened in its own tab, and also inserted into the assembly `intoAsm` when given.
 */
async function importStep(name: string, data: Uint8Array, intoAsm: string | null, recognize = false): Promise<void> {
  if (await importStepAssembly(name, data, intoAsm, recognize)) return;
  const doc = createImportedPart(name, data);
  try {
    paintStepPart(doc, stepPartColors(new TextDecoder("latin1").decode(data)));
  } catch (e) {
    console.warn(`STEP ${name}: colors not read`, e);
  }
  if (recognize) await recognizeStepParts(name, [doc]);
  if (intoAsm && ws.entries.some((e) => e.id === intoAsm)) {
    const id = addPartDocument(doc);
    if (ws.activeId !== intoAsm) activate(intoAsm);
    insertPart(id);
  } else openPartDocument(doc);
}

/** File name extension and type of each export format. */
const EXPORT_FILES: Record<FileExportFormat, { ext: string; mime: string }> = {
  step: { ext: ".step", mime: "model/step" },
  stl: { ext: ".stl", mime: "model/stl" },
  obj: { ext: ".obj", mime: "model/obj" },
  "3mf": { ext: ".3mf", mime: "model/3mf" },
  iges: { ext: ".igs", mime: "model/iges" },
  fcstd: { ext: ".FCStd", mime: "application/zip" },
  "3dm": { ext: ".3dm", mime: "application/octet-stream" },
  usd: { ext: ".usda", mime: "model/vnd.usda" },
  sc: { ext: ".sc", mime: "application/json" },
};

/** Files of other CAD applications: STEP, IGES, FreeCAD and SolidCraft read here; the others through the converter. */
async function importForeign(name: string, data: Uint8Array, companions?: Companions): Promise<boolean> {
  const base = name.replace(/\.[^.]+$/, "");
  if (/\.(igs|iges)$/i.test(name)) {
    const doc = createImportedBodiesPart(base, [{ name, format: "iges", bytes: data }]);
    // Colors of the entities of the file (read by the kernel, as the faces are named): optional.
    const colors = await kernelQuery<IgesColors>(doc, { kind: "igesColors", data: doc.features[0]!.imported!.data }).catch(() => null);
    paintStepPart(doc, igesPartColors(colors));
    openPartDocument(doc);
    return true;
  }
  if (isFreecadFile(name)) {
    const sources = readFreecad(data);
    if (!sources.length) throw new Error("no shape");
    openPartDocument(createImportedBodiesPart(base, sources));
    return true;
  }
  if (isSolidcraftFile(name)) {
    const sc = readSolidcraft(data, name);
    if (!sc.sources.length) {
      setMessage(t("import.solidcraftParametric"));
      return true;
    }
    openPartDocument(createImportedBodiesPart(sc.name, sc.sources));
    if (sc.parametric) setMessage(t("import.solidcraftPartial").replace("{n}", String(sc.parametric)));
    return true;
  }
  const unreadable = unreadableFormat(name);
  if (unreadable) {
    setMessage(t(unreadable));
    return true;
  }
  const found = await converterInfo();
  const inputs = converterInputs(found?.formats);
  const ext = converterExtension(name, inputs) ?? converterExtension(name, CONVERTER_INPUTS);
  if (!ext) {
    // A closed format no converter reads (Solid Edge): how to get a STEP out of it, not "unreadable file".
    const closed = closedFormat(name);
    if (!closed) return false;
    // A converter is installed but does not read it (Solid Edge before cadmpeg reads it): say which one.
    const which = found ? `${t("import.closedConverter").replace("{version}", found.version || "cadmpeg").replace("{app}", closed.app)} ` : "";
    setMessage(which + t("import.closed").replace(/\{app\}/g, closed.app).replace("{how}", t(closed.how)));
    return true;
  }
  const app = inputs[ext] ?? CONVERTER_INPUTS[ext]!;
  if (!found) {
    const closed = closedFormat(name);
    const how = closed ? t("import.closed").replace(/\{app\}/g, closed.app).replace("{how}", t(closed.how)) : "";
    setMessage(`${how} ${t(isDesktop ? "import.needConverter" : "import.needDesktop").replace("{app}", app)}`.trim());
    return true;
  }
  if (!Object.hasOwn(inputs, ext)) {
    setMessage(t("import.converterNoFormat").replace("{ext}", `.${ext}`).replace("{app}", app));
    return true;
  }
  if (CONVERTER_ASSEMBLIES.has(ext)) return importConvertedAssembly(name, data, ext, app, companions);
  await convertPart(name, data, ext, app, false);
  return true;
}

/** Outcome of a conversion that threw (desktop app unreachable, refused request) as a failed run. */
const thrown = (e: unknown): Conversion => ({ ok: false, code: null, timed_out: false, args: [], log: String((e as Error)?.message ?? e), report: null, ms: 0, data: new Uint8Array() });

/** A part file converted to STEP and opened; on failure, the details window (with a retry despite the errors). */
async function convertPart(name: string, data: Uint8Array, ext: string, app: string, allowErrors: boolean): Promise<void> {
  const base = name.replace(/\.[^.]+$/, "");
  setMessage(t("import.converting").replace("{app}", app));
  const c = await convertFile(data, ext, "step", { name, allowErrors }).catch(thrown);
  if (c.log) console.info(`cadmpeg (${name}) :\n${c.log}`);
  const steps: ConversionStep[] = [{ file: name, outcome: c }];
  if (!c.ok) {
    const retry = refusedByCheck(c) ? () => void convertPart(name, data, ext, app, true) : undefined;
    recordConversion({ file: name, app, status: "failed", steps, ...(retry ? { retry } : {}) }, true);
    setMessage(t("import.convertFailed").replace("{app}", app));
    return;
  }
  openPartDocument(createImportedBodiesPart(base, [{ name: `${base}.step`, format: "step", bytes: c.data }]));
  const lossy = isLossy(c.log) || allowErrors;
  recordConversion({ file: name, app, status: lossy ? "lossy" : "ok", steps }, false);
  setMessage(t(lossy ? "import.convertedLossy" : "import.converted").replace("{app}", app));
}

/**
 * Assembly read through the converter: its tree (CADIR: occurrences, the file of each component, placements), then
 * each component file given with it (picked or dropped together) converted to STEP, then a Solidus assembly with the
 * components placed as in the source (mates are not transferred: the first component is fixed, the others free).
 */
async function importConvertedAssembly(name: string, data: Uint8Array, ext: string, app: string, companions: Companions = { files: [], used: new Set() }): Promise<boolean> {
  const base = name.replace(/\.[^.]+$/, "");
  setMessage(t("import.converting").replace("{app}", app));
  // The tree only: written even when the check finds errors (a tree without geometry is what it holds).
  const tree = await convertFile(data, ext, "cadir", { name, allowErrors: true }).catch(thrown);
  const steps: ConversionStep[] = [{ file: name, outcome: tree }];
  let structure: ReturnType<typeof assemblyStructure> | null = null;
  try {
    if (tree.ok) structure = assemblyStructure(new TextDecoder().decode(tree.data));
  } catch (e) {
    tree.log = `${tree.log}\n${(e as Error).message}`.trim();
  }
  if (!structure || !structure.leaves.length) {
    recordConversion({ file: name, app, status: "failed", steps, ...(structure?.unresolved.length ? { unresolved: structure.unresolved } : {}) }, true);
    setMessage(t("import.convertFailed").replace("{app}", app));
    return true;
  }
  const { found, missing } = matchComponents(structure.leaves, companions.files);
  for (const f of found.values()) companions.used.add(f);
  setMessage(t("import.asmConverting").replace("{app}", app).replace("{n}", String(found.size)));
  // One part document per component file, converted once however many times it is placed.
  const parts = new Map<string, PartDocument>();
  for (const [key, file] of found) {
    const cext = converterExtension(file.name) ?? file.name.toLowerCase().split(".").pop() ?? "";
    const bytes = new Uint8Array(await file.arrayBuffer());
    let c = await convertFile(bytes, cext, "step", { name: file.name }).catch(thrown);
    // A part refused by the check of the converter: written anyway, its losses are in the details.
    if (refusedByCheck(c)) {
      steps.push({ file: file.name, outcome: c });
      c = await convertFile(bytes, cext, "step", { name: file.name, allowErrors: true }).catch(thrown);
    }
    steps.push({ file: file.name, outcome: c });
    if (!c.ok) continue;
    const pbase = fileOfPath(file.name).replace(/\.[^.]+$/, "");
    parts.set(key, createImportedBodiesPart(pbase, [{ name: `${pbase}.step`, format: "step", bytes: c.data }]));
  }
  const components: AssemblyComponent[] = [];
  for (const l of structure.leaves) {
    const part = parts.get(l.file.toLowerCase());
    if (!part?.id) continue;
    components.push({ id: newId(), name: l.name, partId: part.id, matrix: [...l.matrix], ...(components.length ? {} : { fixed: true }), ...(l.hidden ? { hidden: true } : {}) });
  }
  const total = structure.leaves.length;
  if (components.length) {
    const assembly = { ...createAssemblyDocument(base), components };
    openAssemblyBundle({ assembly, parts: [...parts.values()], assemblies: [] });
  }
  const complete = components.length === total && !structure.unresolved.length;
  const lossy = steps.some((s) => isLossy(s.outcome.log) || s.outcome.args.includes("--allow-errors"));
  recordConversion(
    {
      file: name,
      app,
      status: !components.length ? "failed" : !complete ? "partial" : lossy ? "lossy" : "ok",
      steps,
      placed: { done: components.length, total },
      ...(missing.length ? { missing } : {}),
      ...(structure.unresolved.length ? { unresolved: structure.unresolved } : {}),
    },
    !complete,
  );
  if (!components.length) setMessage(t("import.convertFailed").replace("{app}", app));
  else if (!complete) setMessage(t("import.asmPartial").replace("{app}", app).replace("{n}", String(components.length)).replace("{total}", String(total)));
  else setMessage(t(lossy ? "import.convertedLossy" : "import.asmDone").replace("{app}", app).replace("{n}", String(components.length)));
  return true;
}

/** Open formats, read by Solidus itself. */
const OPEN_EXTENSIONS = [".step", ".stp", ".zip", ".igs", ".iges", ".fcstd", ".sc", ".solidcraft"];

/**
 * Extensions accepted by File › Import and by a file dropped on the window. `openOnly`: without the closed formats
 * (picker of File › Import when no converter is found); a dropped closed file still gets the how-to-STEP message.
 */
function importExtensions(openOnly = false): string[] {
  return [
    ...OPEN_EXTENSIONS,
    ...(openOnly ? [] : [".par", ".psm", ".asm", ".pwd", ".jt", ...Object.keys({ ...CONVERTER_INPUTS, ...importableThroughConverter() }).map((e) => `.${e}`)]),
    ...nativeFilters()[0]!.exts.map((e) => `.${e}`),
    ...docKinds().flatMap((k) => k.files?.map((f) => f.ext) ?? []),
    ...importedExtensions(),
  ];
}

const isStep = (name: string) => /\.(step|stp)$/i.test(name);

/**
 * Imports a file, from anywhere: STEP, IGES, FreeCAD, SolidCraft, the formats of the converter, module documents, or a native document outside the project folder
 * (examples, old files with embedded parts). It is not linked to its file: saving it asks where.
 * A pack (.zip) is extracted, its files stay linked: see docfiles/pack.ts.
 * Without the cadmpeg converter (always in the browser), a dialog first says that only open formats are read
 * (ImportFormatsDialog); its "Choose a file" button opens the picker, limited to those formats.
 */
export async function importDocument(): Promise<void> {
  // Last known answer: waiting for the desktop app here would lose the click that opens the picker.
  const found = converterKnown();
  void converterInfo();
  if (!found && !(await askImportFormats())) return;
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.accept = importExtensions(!found).join(",");
  input.onchange = () => void importFiles([...(input.files ?? [])]);
  input.click();
}

/**
 * Imports files picked in File › Import or dropped on the window (browser and desktop). STEP files first show
 * a warning (StepImportDialog), asked once for all of them; with an active assembly, the user can also insert
 * the new parts into it. Files of another type are ignored with a message.
 */
export async function importFiles(files: File[]): Promise<void> {
  const exts = importExtensions();
  const known = files.filter((f) => exts.some((e) => f.name.toLowerCase().endsWith(e)));
  if (known.length < files.length) setMessage(t("status.importUnknown").replace("{name}", files.find((f) => !known.includes(f))!.name));
  const steps = known.filter((f) => isStep(f.name));
  const asmId = activeKind() === "assembly" && ws.asm && !readOnly() ? ws.activeId : null;
  const answer = steps.length ? await askStepImport(steps.length, asmId !== null) : null;
  // Assemblies read through the converter take the other files given with them as their components: those they
  // name are not imported on their own.
  const isConvAsm = (f: File) => CONVERTER_ASSEMBLIES.has(f.name.toLowerCase().split(".").pop() ?? "");
  const companions = known.filter((f) => !isConvAsm(f) && !!converterExtension(f.name));
  const used = new Set<File>();
  // Assemblies first: the parts they place are not imported again on their own.
  for (const file of [...known.filter(isConvAsm), ...known.filter((f) => !isConvAsm(f))]) {
    if (used.has(file)) continue;
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      if (isStep(file.name)) {
        if (answer) await importStep(file.name, data, answer.choice === "insert" ? asmId : null, answer.recognize);
        continue;
      }
      await importOther(file.name, data, isConvAsm(file) ? { files: companions, used } : undefined);
    } catch {
      setMessage(t("status.openError"));
    }
  }
}

/**
 * Colors of the STEP on the imported part: part color, and colored faces named as the kernel names the faces of
 * an import (`<feature>/face(k)`, core/NAMING.md). The point of the reference is out of reach: a face is found by
 * its name only, never by position.
 */
function paintStepPart(doc: PartDocument, colors: StepColors | null): void {
  const feature = doc.features[0]?.id;
  if (!colors || !feature) return;
  if (colors.color) doc.appearance = { ...doc.appearance, color: colors.color };
  if (colors.faces.length) {
    doc.appearance.faces = colors.faces.map(({ rank, color }) => ({ ref: { name: `${feature}/face(${rank})`, kind: "face" as const, p: [1e30, 1e30, 1e30] as [number, number, number], size: 0 }, color }));
  }
}

/**
 * Rebuilds STEP parts as native features (module of host.ts `registerStepRecognizer`), one after the other, with a
 * progress bar: the recognized features follow the import, which stays in the tree, suppressed, for comparison. A part
 * whose shape is not recognized keeps its plain import. A message sums up the result.
 */
async function recognizeStepParts(file: string, docs: PartDocument[]): Promise<void> {
  const recognizer = stepRecognizer();
  if (!recognizer || !docs.length) return;
  let rebuilt = 0,
    unrecognized = 0;
  for (const [i, doc] of docs.entries()) {
    setImportProgress({ file, step: "stepRec.recognizing", done: i, total: docs.length });
    await nextFrame();
    try {
      const r = await recognizer(doc);
      if (!r?.features.length) continue;
      applyRecognition(doc, r.features);
      rebuilt++;
      unrecognized += r.unrecognized;
    } catch (e) {
      console.warn(`STEP ${doc.name}: recognition failed`, e);
    }
  }
  setImportProgress(null);
  const key = !rebuilt ? "stepRec.none" : docs.length > 1 ? "stepRec.doneN" : unrecognized ? "stepRec.partial" : "stepRec.done";
  setMessage(
    t(key)
      .replace("{name}", docs[0]!.name)
      .replace("{n}", String(docs.length > 1 ? rebuilt : docs[0]!.features.filter((f) => !f.suppressed).length))
      .replace("{total}", String(docs.length))
      .replace("{k}", String(unrecognized)),
  );
}

/** Appends the recognized features after the import (suppressed), named as the core names new features. */
function applyRecognition(doc: PartDocument, features: Feature[]): void {
  const counts = new Map<string, number>();
  const label = (type: string): string => {
    const def = definitionOf(type);
    const base = def ? tx(def.label) : type;
    let n = (counts.get(type) ?? 0) + 1;
    while (doc.features.some((f) => f.name === `${base}${n}`)) n++;
    counts.set(type, n);
    return `${base}${n}`;
  };
  for (const f of doc.features) f.suppressed = true;
  for (const f of features) doc.features.push({ ...f, name: label(f.type) });
  doc.rollback = doc.features.length;
}

/**
 * A STEP file holding an assembly: one part per product (its own STEP, cut out of the file), subassemblies kept,
 * occurrences placed as in the file. False when the file holds no assembly (imported as one part, as before).
 * A progress bar follows the reading, the splitting and then the computation of the parts by the kernel.
 * `intoAsm`: the new assembly is also inserted into that open assembly.
 */
async function importStepAssembly(name: string, data: Uint8Array, intoAsm: string | null, recognize = false): Promise<boolean> {
  const base = name.replace(/\.(step|stp)$/i, "");
  setImportProgress({ file: name, step: "stepAsm.reading", done: 0, total: 0 });
  await nextFrame();
  let s: StepStructure | null = null;
  try {
    // Byte for byte: the parts are written back the same way (stepAssembly.ts).
    s = stepStructure(new TextDecoder("latin1").decode(data));
  } catch (e) {
    console.warn(`STEP ${name}: structure not read, imported as one part`, e);
  }
  if (!s) {
    setImportProgress(null);
    return false;
  }
  // Products reached from the top ones: parts (own geometry) and assemblies (occurrences).
  const reached: number[] = [];
  const seen = new Set<number>();
  const visit = (pd: number, depth: number) => {
    if (seen.has(pd) || depth > 32) return;
    seen.add(pd);
    for (const c of s.products.get(pd)!.children) visit(c.pd, depth + 1);
    reached.push(pd); // children first
  };
  for (const r of s.roots) visit(r, 0);
  const withShape = reached.filter((pd) => s.products.get(pd)!.shapes.length);
  const parts = new Map<number, PartDocument>();
  for (const [i, pd] of withShape.entries()) {
    const p = s.products.get(pd)!;
    const doc = createImportedBodiesPart(p.name, [{ name: `${p.name}.step`, format: "step", bytes: partStep(s, pd) }]);
    paintStepPart(doc, p.colors ?? null);
    parts.set(pd, doc);
    if (i % 4 === 0) {
      setImportProgress({ file: name, step: "stepAsm.splitting", done: i, total: withShape.length });
      await nextFrame();
    }
  }
  // Assemblies, children first: each product with occurrences, its own geometry as a first component.
  const asms = new Map<number, AssemblyDocument>();
  for (const pd of reached) {
    const p = s.products.get(pd)!;
    if (!p.children.length) continue;
    const a = createAssemblyDocument(p.name);
    const count = new Map<string, number>();
    const label = (n: string) => {
      const k = (count.get(n) ?? 0) + 1;
      count.set(n, k);
      return `${n} <${k}>`;
    };
    const own = parts.get(pd);
    if (own) a.components.push({ id: newId(), name: label(p.name), partId: own.id!, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] });
    for (const c of p.children) {
      const child = s.products.get(c.pd)!;
      const sub = asms.get(c.pd);
      const part = parts.get(c.pd);
      if (!sub && !part) continue;
      const n = c.name || label(child.name);
      a.components.push({ id: newId(), name: n, partId: sub ? "" : part!.id!, ...(sub ? { assemblyId: sub.id } : {}), matrix: [...c.matrix] });
    }
    if (a.components[0]) a.components[0].fixed = true;
    asms.set(pd, a);
  }
  // Top assembly: the single top product, or one gathering several.
  const tops = s.roots.filter((r) => asms.has(r) || parts.has(r));
  let top: AssemblyDocument;
  if (tops.length === 1 && asms.has(tops[0]!)) {
    top = asms.get(tops[0]!)!;
    asms.delete(tops[0]!);
  } else {
    top = createAssemblyDocument(base);
    for (const r of tops) {
      const sub = asms.get(r);
      top.components.push({ id: newId(), name: s.products.get(r)!.name, partId: sub ? "" : parts.get(r)!.id!, ...(sub ? { assemblyId: sub.id } : {}), matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] });
    }
    if (top.components[0]) top.components[0].fixed = true;
  }
  // The file name rather than the product name of the top (often "Assembly1" or the name of the exporter).
  top.name = base;
  if (recognize) await recognizeStepParts(name, [...parts.values()]);
  const into = intoAsm && ws.entries.some((e) => e.id === intoAsm) ? intoAsm : null;
  const id = openAssemblyBundle({ assembly: top, parts: [...parts.values()], assemblies: [...asms.values()] }, { activate: !into });
  if (into) {
    activate(into);
    insertAssembly(id);
  }
  // The kernel computes the parts as the assembly shows them.
  const ids = [...parts.values()].map((d) => d.id!);
  watchImportProgress(name, "stepAsm.computing", ids.length, () => ids.filter(partMeshReady).length);
  setMessage(t("stepAsm.done").replace("{n}", String(leafCount(s))).replace("{parts}", String(ids.length)));
  return true;
}

/** Files given with an assembly read through the converter, and those it placed (filled by the import). */
interface Companions {
  files: File[];
  used: Set<File>;
}

async function importOther(name: string, data: Uint8Array, companions?: Companions): Promise<void> {
  if (name.toLowerCase().endsWith(".zip")) return void (await openPack(name, data));
  if (isNativeFile(name)) return void (await importNative(name.toLowerCase(), data));
  const byModule = docKinds().flatMap((k) => k.files ?? []).find((f) => name.toLowerCase().endsWith(f.ext));
  if (byModule) return byModule.load(data);
  // Formats read by a module (meshes: STL, OBJ, 3MF…).
  const importer = importerOf(name);
  if (importer) return void (await importer.load(name, data));
  await importForeign(name, data, companions);
}

/** Pack & Export: zip of the active document and of everything it references (see docfiles/pack.ts). */
export async function packActive(): Promise<void> {
  try {
    await preparePackShapes(ws.activeId);
    const pack = buildPack(ws.activeId);
    if (!pack) return;
    const name = `${safeFileName(nameOf(ws.activeId))}.zip`;
    if (docFs.kind === "desktop") {
      const path = await docFs.pickSave(name, { name: "Zip", exts: ["zip"] });
      if (!path) return;
      await docFs.write(extname(path) === ".zip" ? path : `${path}.zip`, pack.data);
    } else await saveBlob(pack.data, name, "application/zip", ".zip");
    setMessage(t("pack.done").replace("{n}", String(pack.count)));
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") setMessage(`${t("file.writeError")} ${(e as Error).message ?? ""}`.trim());
  }
}

/**
 * Picks a part or an assembly from disk (replacing an instance): the document is added
 * to the open documents without being activated. Null if the user cancels or if the file is unreadable.
 */
export async function pickDocumentFile(): Promise<{ kind: "part" | "assembly"; id: string } | null> {
  const path = await docFs.pickOpen([{ name: "cadycam", exts: ["vpart", "vasm"] }, PART_FILTER, ASSEMBLY_FILTER]);
  const id = path ? await openFile(path, { activate: false }) : null;
  const kind = id ? ws.entries.find((e) => e.id === id)?.kind : undefined;
  return id && (kind === "part" || kind === "assembly") ? { kind, id } : null;
}

/** Exports the active assembly; `visibleOnly` excludes hidden parts. Skeletons are never exported. */
/**
 * STEP AP242 with the 3D dimensions (PMI), written by the kernel (query "stepPmi", core/io/pmi.hpp): each dimension
 * measured again where the model is now, on the faces it designates. A message says how many were written.
 */
async function stepWithPmi(doc: PartDocument, notes: NonNullable<PartDocument["pmi"]>, geometries: (PmiGeometry | null)[], placed?: { docId: string; matrix: number[] }[], docs?: PartDocument[]): Promise<Uint8Array> {
  // Graphic presentation: the lines and label of the 3D view, with a decimal point.
  const drawings = geometries.map((g, i) => (g ? pmiDrawing(notes[i]!, g, false) : null));
  const { dims, left } = stepPmiDims(notes, geometries as (MeasuredNote | null)[], drawings);
  const r = await kernelQuery<StepPmiResult>(doc, { kind: "stepPmi", dims, ...(placed ? { parts: placed, docs } : {}) });
  const missing = left + r.skipped.length;
  setMessage((missing ? t("exp.pmiPartial").replace("{m}", String(missing)) : t("exp.pmiDone")).replace("{n}", String(r.written)));
  return new TextEncoder().encode(r.step);
}

export async function exportAssemblyAs(format: FileExportFormat, visibleOnly: boolean, opts: { pmi?: boolean } = {}): Promise<void> {
  try {
    const placed = asmLeaves()
      .filter((l) => !l.skeleton && !(visibleOnly && l.hidden))
      .flatMap((l) => {
        const d = partDoc(l.partId);
        return d ? [{ key: l.key, doc: JSON.parse(JSON.stringify(unwrap(d))) as PartDocument, matrix: [...l.matrix] }] : [];
      });
    const name = ws.entries.find((e) => e.id === ws.activeId)?.name ?? "assemblage";
    const notes = ws.asm?.pmi ?? [];
    let data: Uint8Array;
    if (format === "step" && opts.pmi && notes.length && placed.length) {
      // Anchors of the occurrences exported only: the others are left out (counted in the message).
      const matrices = new Map(placed.map((p) => [p.key, p.matrix]));
      const ctx = assemblyContext((occ) => matrices.get(occ) ?? null);
      const parts = placed.map((p) => ({ docId: p.doc.id ?? "", matrix: p.matrix }));
      data = await stepWithPmi(placed[0]!.doc, notes, notes.map((n) => pmiGeometry(n, ctx)), parts, placed.map((p) => p.doc));
    } else data = await exportPlaced(format, placed, name);
    const { ext, mime } = EXPORT_FILES[format];
    await saveBlob(data, name + ext, mime, ext);
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") setMessage((e as Error).message);
  }
}

export async function exportAs(format: FileExportFormat, opts: { pmi?: boolean } = {}): Promise<void> {
  try {
    const notes = state.doc.pmi ?? [];
    const mesh = lastPartResult()?.mesh;
    const data =
      format === "step" && opts.pmi && notes.length && mesh
        ? await stepWithPmi(JSON.parse(JSON.stringify(unwrap(state.doc))) as PartDocument, notes, notes.map((n) => pmiGeometry(n, meshContext(mesh))))
        : await exportShape(format);
    const { ext, mime } = EXPORT_FILES[format];
    await saveBlob(data, state.doc.name + ext, mime, ext);
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") setMessage((e as Error).message);
  }
}
