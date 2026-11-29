import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readFreecad, writeFreecad } from "../src/exchange/freecad.ts";
import { readSolidcraft, writeSolidcraft } from "../src/exchange/solidcraft.ts";
import { closedFormat } from "../src/exchange/proprietary.ts";
import { CONVERTER_INPUTS, converterExtension, converterInfo, converterInputs, isLossy, parseConversion, refusedByCheck } from "../src/exchange/converter.ts";

/** Text BReps as OCCT writes them, reduced to the shape list: a solid with faces, and a sketch (wire). */
const SOLID_BREP = "DBRep_DrawableShape\n\nCASCADE Topology V1, (c) Matra-Datavision\nLocations 0\nCurve2ds 0\nCurves 0\nTShapes 3\nVe\n\nEd\n\nFa\n0 0 0 0\n\nSo\n\n+1 0 \n";
const WIRE_BREP = "DBRep_DrawableShape\n\nCASCADE Topology V1, (c) Matra-Datavision\nLocations 0\nTShapes 2\nVe\n\nEd\n\nWi\n\n+1 0 \n";

/** FreeCAD 1.0 style document: a PartDesign body (visible), its pad (hidden), its sketch, an origin plane, a box. */
function freecadFile(opts: { gui?: boolean } = {}): Uint8Array {
  const shape = (file: string) => `<Property name="Shape" type="Part::PropertyPartShape" status="1"><Part ElementMap="" file="${file}"/></Property>`;
  const label = (v: string) => `<Property name="Label" type="App::PropertyString" status="134217728"><String value="${v}"/></Property>`;
  const vis = (v: boolean) => `<Property name="Visibility" type="App::PropertyBool" status="1"><Bool value="${v}"/></Property>`;
  const doc = `<?xml version='1.0' encoding='utf-8'?>
<Document SchemaVersion="4" ProgramVersion="1.0R39244 (Git)" FileVersion="1" StringHasher="1">
  <Properties Count="1" TransientCount="0"><Property name="Label" type="App::PropertyString"><String value="Unnamed"/></Property></Properties>
  <Objects Count="5" Dependencies="1">
    <ObjectDeps Name="Body" Count="1"><Dep Name="Pad"/></ObjectDeps>
    <Object type="PartDesign::Body" name="Body" id="1"/>
    <Object type="Sketcher::SketchObject" name="Sketch" id="2"/>
    <Object type="PartDesign::Pad" name="Pad" id="3"/>
    <Object type="App::Origin" name="Origin" id="4"/>
    <Object type="Part::Box" name="Box" id="5"/>
  </Objects>
  <ObjectData Count="5">
    <Object name="Body"><Properties Count="3" TransientCount="0">${label("Support &amp; pied")}${shape("Body.Shape.brp")}${vis(true)}</Properties></Object>
    <Object name="Sketch"><Properties Count="3" TransientCount="0">${label("Sketch")}${shape("Sketch.Shape.brp")}${vis(false)}</Properties></Object>
    <Object name="Pad"><Properties Count="3" TransientCount="0">${label("Pad")}${shape("Pad.Shape.brp")}${vis(false)}</Properties></Object>
    <Object name="Origin"><Properties Count="1" TransientCount="0">${label("Origin")}</Properties></Object>
    <Object name="Box"><Properties Count="3" TransientCount="0">${label("Cube")}${shape("Box.Shape.brp")}${vis(false)}</Properties></Object>
  </ObjectData>
</Document>`;
  const files: Record<string, Uint8Array> = {
    "Document.xml": strToU8(doc),
    "Body.Shape.brp": strToU8(SOLID_BREP),
    "Sketch.Shape.brp": strToU8(WIRE_BREP),
    "Pad.Shape.brp": strToU8(SOLID_BREP),
    "Box.Shape.brp": strToU8(SOLID_BREP),
  };
  // GuiDocument.xml, when present, decides visibility: the box is shown there although Document.xml hides it.
  if (opts.gui)
    files["GuiDocument.xml"] = strToU8(
      `<Document SchemaVersion="1"><ViewProviderData Count="2"><ViewProvider name="Body" expanded="1"><Properties Count="1">${vis(true)}</Properties></ViewProvider><ViewProvider name="Box"><Properties Count="1">${vis(true)}</Properties></ViewProvider></ViewProviderData></Document>`,
    );
  return zipSync(files);
}

describe("FreeCAD import", () => {
  it("keeps the visible solids: the body, not its features, sketches or origin", () => {
    const sources = readFreecad(freecadFile());
    expect(sources.map((s) => s.name)).toEqual(["Support & pied"]);
    expect(sources[0]!.format).toBe("brep");
    expect(strFromU8(sources[0]!.bytes)).toBe(SOLID_BREP);
  });

  it("reads visibility from GuiDocument.xml first", () => {
    expect(readFreecad(freecadFile({ gui: true })).map((s) => s.name)).toEqual(["Support & pied", "Cube"]);
  });

  it("refuses an archive without Document.xml", () => {
    expect(() => readFreecad(zipSync({ "a.txt": strToU8("x") }))).toThrow();
  });
});

describe("FreeCAD export", () => {
  const file = writeFreecad("Palier <A>", [
    { label: "Palier <A>", brep: strToU8(SOLID_BREP) },
    { label: "Vis", brep: strToU8(SOLID_BREP) },
  ]);

  it("writes Document.xml first, then the shapes in the order it cites them", () => {
    expect(Object.keys(unzipSync(file))).toEqual(["Document.xml", "Shape.Shape.brp", "Shape001.Shape.brp"]);
    const xml = strFromU8(unzipSync(file)["Document.xml"]!);
    expect(xml.indexOf('file="Shape.Shape.brp"')).toBeLessThan(xml.indexOf('file="Shape001.Shape.brp"'));
    expect(xml).toContain('<Object type="Part::Feature" name="Shape001" id="2"/>');
    expect(xml).toContain('<String value="Palier &lt;A&gt;"/>');
  });

  it("reads back what it writes", () => {
    expect(readFreecad(file).map((s) => s.name)).toEqual(["Palier <A>", "Vis"]);
  });
});

describe("SolidCraft", () => {
  const STEP = "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n";

  it("writes a plain JSON design with one import feature holding the STEP text", () => {
    const doc = JSON.parse(strFromU8(writeSolidcraft("Bride", strToU8(STEP))));
    expect(doc).toMatchObject({ format: "solidcraft/22", name: "Bride", units: "mm", params: [], next_id: 2 });
    expect(doc.features).toEqual([{ id: 1, name: "Bride", type: "import", file: "Bride.step", step: STEP }]);
  });

  it("reads back its own designs", () => {
    const r = readSolidcraft(writeSolidcraft("Bride", strToU8(STEP)), "Bride.sc");
    expect(r).toMatchObject({ name: "Bride", parametric: 0 });
    expect(r.sources.map((s) => [s.name, s.format, strFromU8(s.bytes)])).toEqual([["Bride.step", "step", STEP]]);
  });

  it("reads the STEP of a container from its blob, and counts the parametric features it cannot rebuild", () => {
    const blob = "blobs/" + "a".repeat(64) + ".step";
    const doc = {
      format: "solidcraft/64",
      name: "Boîtier",
      params: [],
      features: [
        { id: 1, name: "Import", type: "import", file: "base.step", step: "", step_blob: blob },
        { id: 2, name: "Sketch1", type: "sketch", plane: { type: "origin", name: "XY" }, sketch: {} },
        { id: 3, name: "Extrude1", type: "extrude", sketch: 2, profiles: [], extent: { distance: "12" } },
        { id: 4, name: "Fillet1", type: "fillet", suppressed: true },
      ],
    };
    const zip = zipSync({ "container.json": strToU8('{"format":"solidcraft-container/1"}'), "document.json": strToU8(JSON.stringify(doc)), [blob]: strToU8(STEP) });
    const r = readSolidcraft(zip, "boitier.sc");
    expect(r.name).toBe("Boîtier");
    expect(r.parametric).toBe(1);
    expect(r.sources.map((s) => strFromU8(s.bytes))).toEqual([STEP]);
  });

  it("reads legacy untagged and solvecraft designs, refuses other JSON", () => {
    expect(readSolidcraft(strToU8('{"params":[],"features":[]}'), "old.solidcraft").sources).toEqual([]);
    expect(readSolidcraft(strToU8('{"format":"solvecraft/3","name":"x","params":[],"features":[]}'), "x.solidcraft").name).toBe("x");
    expect(() => readSolidcraft(strToU8('{"format":"other/1","features":[]}'), "x.sc")).toThrow();
    expect(() => readSolidcraft(strToU8('{"name":"x"}'), "x.sc")).toThrow();
  });
});

describe("SolidWorks and Fusion", () => {
  it("are recognized, with the way to get a STEP out of them", () => {
    expect(closedFormat("Bracket.SLDPRT")).toEqual({ app: "SolidWorks", how: "import.howSolidworks" });
    expect(closedFormat("robot.sldasm")?.app).toBe("SolidWorks");
    expect(closedFormat("Bracket.f3d")).toEqual({ app: "Fusion", how: "import.howFusion" });
    expect(closedFormat("Bracket.f3z")?.app).toBe("Fusion");
    expect(closedFormat("Bracket.step")).toBeUndefined();
    for (const n of ["carter.par", "tole.PSM", "ensemble.asm", "chassis.pwd"]) expect(closedFormat(n)?.app, n).toBe("Solid Edge");
  });
});

describe("External converter", () => {
  it("handles the formats of closed kernels and those the kernel does not read", () => {
    for (const n of ["a.f3d", "a.SLDPRT", "a.sldasm", "a.ipt", "a.iam", "a.CATPart", "a.prt", "a.sat", "a.3dm", "a.usdz", "a.pvz"])
      expect(converterExtension(n), n).toBeDefined();
    // Read by the kernel or by Solidus itself: never sent to the converter.
    for (const n of ["a.step", "a.igs", "a.FCStd", "a.sc", "a.vpart"]) expect(converterExtension(n), n).toBeUndefined();
    expect(CONVERTER_INPUTS["3dm"]).toBe("Rhino");
  });

  it("offers every format the installed converter reads, except those Solidus reads itself", () => {
    // As `cadmpeg formats` lists them (cadmpeg 0.6.12).
    const formats = [
      { id: "fcstd", read: true, write: true, extensions: ["fcstd"] },
      { id: "f3d", read: true, write: true, extensions: ["f3d", "f3z"] },
      { id: "creo", read: true, write: false, extensions: ["prt"] },
      { id: "nx", read: true, write: false, extensions: ["prt"] },
      { id: "step", read: true, write: true, extensions: ["step", "stp"] },
      { id: "cadir", read: true, write: true, extensions: ["cadir", "json"] },
      { id: "future", read: true, write: false, extensions: ["fut"] },
      { id: "writer", read: false, write: true, extensions: ["wo"] },
    ];
    const inputs = converterInputs(formats);
    expect(inputs).toEqual({ f3d: "Fusion", f3z: "Fusion", prt: "Creo / NX", cadir: "CADIR", json: "CADIR", fut: "FUTURE" });
    expect(converterExtension("a.FUT", inputs)).toBe("fut");
    expect(converterExtension("a.sldasm", inputs)).toBeUndefined();
    // SolidWorks assemblies are read by the SolidWorks reader, which lists only .sldprt.
    expect(converterInputs([{ id: "sldprt", read: true, write: true, extensions: ["sldprt"] }])).toEqual({ sldprt: "SolidWorks", sldasm: "SolidWorks" });
    // A converter that lists nothing: the built-in list.
    expect(converterInputs([])).toBe(CONVERTER_INPUTS);
  });

  it("splits the desktop response into the outcome of the converter and the file", () => {
    const outcome = { ok: true, code: 0, timed_out: false, args: ["convert", "a.f3d", "-o", "output.step"], log: "decode report (f3d): lossy", report: null, ms: 12 };
    const meta = new TextEncoder().encode(JSON.stringify(outcome));
    const raw = new Uint8Array([meta.length & 255, meta.length >> 8, 0, 0, ...meta, 1, 2, 3]);
    const r = parseConversion(raw);
    expect(r.log).toBe("decode report (f3d): lossy");
    expect(r.code).toBe(0);
    expect([...r.data]).toEqual([1, 2, 3]);
    expect(isLossy(r.log)).toBe(true);
    // Refused by the check of cadmpeg (exit 1): a retry despite the errors is offered, once.
    expect(refusedByCheck({ ...outcome, ok: false, code: 1 })).toBe(true);
    expect(refusedByCheck({ ...outcome, ok: false, code: 1, args: [...outcome.args, "--allow-errors"] })).toBe(false);
    expect(refusedByCheck({ ...outcome, ok: false, code: 2 })).toBe(false);
    expect(isLossy("wrote part.step (120 entities)\ncheck: OK (0 error(s), 0 warning(s))")).toBe(false);
    expect(() => parseConversion(new Uint8Array([9, 0, 0, 0, 1]))).toThrow();
  });

  it("is absent in the browser", async () => {
    expect(await converterInfo()).toBeNull();
  });
});
