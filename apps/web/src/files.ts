import { unwrap } from "solid-js/store";
import { createAssemblyDocument, createImportedBodiesPart, createImportedPart, newId, type AssemblyComponent, type PartDocument } from "@solidus-cad/sdk";
import { exportPlaced, exportShape, setMessage, state, type FileExportFormat } from "./store.ts";
import { isFreecadFile, readFreecad } from "./exchange/freecad.ts";
import { isSolidcraftFile, readSolidcraft } from "./exchange/solidcraft.ts";
import { closedFormat } from "./exchange/proprietary.ts";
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
import { activate, activeKind, addPartDocument, asmLeaves, insertPart, openAssemblyBundle, partDoc, openPartDocument, ws } from "./workspace.ts";
import { ASSEMBLY_FILTER, importNative, isFileDoc, isNativeFile, nameOf, nativeFilters, openFile, PART_FILTER, saveDoc } from "./docfiles/documents.ts";
import { docFs } from "./docfiles/fs.ts";
import { buildPack, openPack } from "./docfiles/pack.ts";
import { docKind, docKinds } from "./host.ts";
import { t } from "./i18n.ts";
import { extname, safeFileName } from "./docfiles/path.ts";
import { editBlocked, readOnly } from "./edition.ts";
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

/** Saves the active document to its file (asks where the first time); false if the user cancelled. */
export function saveActive(): Promise<boolean> {
  if (editBlocked()) return Promise.resolve(false);
  const kind = activeKind();
  const module = kind !== "part" && kind !== "assembly" ? docKind(kind) : undefined;
  return module ? module.save() : saveDoc(ws.activeId);
}

/** Saves the active document to a new file; open assemblies and drawings then reference it there. */
export function saveActiveAs(): Promise<boolean> {
  if (editBlocked()) return Promise.resolve(false);
  return isFileDoc(ws.activeId) ? saveDoc(ws.activeId, { as: true }) : saveActive();
}

/** Opens a part, an assembly, a drawing or a module document (and the documents it references). */
export async function openDocument(): Promise<void> {
  const path = await docFs.pickOpen(nativeFilters());
  if (path) await openFile(path);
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
    openPartDocument(createImportedBodiesPart(base, [{ name, format: "iges", bytes: data }]));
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
    ...(openOnly ? [] : [".par", ".psm", ".asm", ".pwd", ...Object.keys({ ...CONVERTER_INPUTS, ...importableThroughConverter() }).map((e) => `.${e}`)]),
    ...nativeFilters()[0]!.exts.map((e) => `.${e}`),
    ...docKinds().flatMap((k) => k.files?.map((f) => f.ext) ?? []),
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
  const choice = steps.length ? await askStepImport(steps.length, asmId !== null) : null;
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
        if (!choice) continue;
        const doc = createImportedPart(file.name, data);
        if (choice === "insert" && asmId && ws.entries.some((e) => e.id === asmId)) {
          const id = addPartDocument(doc);
          if (ws.activeId !== asmId) activate(asmId);
          insertPart(id);
        } else openPartDocument(doc);
        continue;
      }
      await importOther(file.name, data, isConvAsm(file) ? { files: companions, used } : undefined);
    } catch {
      setMessage(t("status.openError"));
    }
  }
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
  await importForeign(name, data, companions);
}

/** Pack & Export: zip of the active document and of everything it references (see docfiles/pack.ts). */
export async function packActive(): Promise<void> {
  try {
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
  const path = await docFs.pickOpen([{ name: "Solidus", exts: ["vpart", "vasm"] }, PART_FILTER, ASSEMBLY_FILTER]);
  const id = path ? await openFile(path, { activate: false }) : null;
  const kind = id ? ws.entries.find((e) => e.id === id)?.kind : undefined;
  return id && (kind === "part" || kind === "assembly") ? { kind, id } : null;
}

/** Exports the active assembly; `visibleOnly` excludes hidden parts. Skeletons are never exported. */
export async function exportAssemblyAs(format: FileExportFormat, visibleOnly: boolean): Promise<void> {
  try {
    const placed = asmLeaves()
      .filter((l) => !l.skeleton && !(visibleOnly && l.hidden))
      .flatMap((l) => {
        const d = partDoc(l.partId);
        return d ? [{ key: l.key, doc: JSON.parse(JSON.stringify(unwrap(d))) as PartDocument, matrix: [...l.matrix] }] : [];
      });
    const name = ws.entries.find((e) => e.id === ws.activeId)?.name ?? "assemblage";
    const data = await exportPlaced(format, placed, name);
    const { ext, mime } = EXPORT_FILES[format];
    await saveBlob(data, name + ext, mime, ext);
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") setMessage((e as Error).message);
  }
}

export async function exportAs(format: FileExportFormat): Promise<void> {
  try {
    const data = await exportShape(format);
    const { ext, mime } = EXPORT_FILES[format];
    await saveBlob(data, state.doc.name + ext, mime, ext);
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") setMessage((e as Error).message);
  }
}
