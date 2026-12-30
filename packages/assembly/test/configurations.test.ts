import { describe, expect, it } from "vitest";
import { IDENTITY, type AssemblyDocument } from "@solidus-cad/sdk";
import { activateConfiguration, captureConfiguration, configurationState, documentInConfiguration, pruneConfigurations } from "../src/index.ts";

const ref = (component: string) => ({ component, p: [0, 0, 0] as [number, number, number], d: [0, 0, 1] as [number, number, number], kind: "plane" as const });

function doc(): AssemblyDocument {
  return {
    format: "cad.assembly",
    formatVersion: 1,
    id: "a",
    name: "A",
    groups: [],
    components: [
      { id: "base", name: "Base <1>", partId: "p1", matrix: [...IDENTITY], fixed: true },
      { id: "arm", name: "Bras <1>", partId: "p2", matrix: [...IDENTITY] },
      { id: "opt", name: "Option <1>", partId: "p3", matrix: [...IDENTITY] },
      { id: "copy", name: "Option <2>", partId: "p3", matrix: [...IDENTITY], pattern: { id: "pat", seed: "opt", index: 1 } },
    ],
    mates: [
      { id: "m1", type: "distance", a: ref("base"), b: ref("arm"), value: "10" },
      { id: "m2", type: "coincident", a: ref("base"), b: ref("opt") },
    ],
  };
}

describe("assembly configurations", () => {
  it("captures hidden and suppressed occurrences and mate values", () => {
    const d = doc();
    d.components[2]!.suppressed = true;
    d.components[1]!.hidden = true;
    d.mates[1]!.suppressed = true;
    const c = captureConfiguration(d, { id: "c", name: "Sans option" });
    expect(c.suppressed).toEqual(["opt"]);
    expect(c.hidden).toEqual(["arm"]);
    expect(c.mates).toEqual({ m1: { value: "10" }, m2: { suppressed: true } });
  });

  it("switches: the active configuration records the document, the other is applied", () => {
    const d = doc();
    d.configurations = [
      { id: "full", name: "Complet" },
      { id: "lite", name: "Allégé", suppressed: ["opt"], mates: { m1: { value: "25" }, m2: { suppressed: true } } },
    ];
    d.activeConfiguration = "full";
    // Edit made while "full" is active: arm hidden.
    d.components[1]!.hidden = true;
    expect(activateConfiguration(d, "lite")).toBe(true);
    expect(d.activeConfiguration).toBe("lite");
    expect(d.components.find((c) => c.id === "opt")!.suppressed).toBe(true);
    // Pattern copy follows its seed.
    expect(d.components.find((c) => c.id === "copy")!.suppressed).toBe(true);
    expect(d.components.find((c) => c.id === "arm")!.hidden).toBeUndefined();
    expect(d.mates[0]!.value).toBe("25");
    expect(d.mates[1]!.suppressed).toBe(true);
    // Back to "full": its recorded state (arm hidden, value 10).
    activateConfiguration(d, "full");
    expect(d.components.find((c) => c.id === "arm")!.hidden).toBe(true);
    expect(d.components.find((c) => c.id === "opt")!.suppressed).toBeUndefined();
    expect(d.mates[0]!.value).toBe("10");
    expect(d.mates[1]!.suppressed).toBeUndefined();
    expect(activateConfiguration(d, "nope")).toBe(false);
  });

  it("gives a copy in another configuration without touching the document", () => {
    const d = doc();
    d.configurations = [
      { id: "full", name: "Complet" },
      { id: "lite", name: "Allégé", suppressed: ["opt"] },
    ];
    d.activeConfiguration = "full";
    const lite = documentInConfiguration(d, "lite");
    expect(lite.components.filter((c) => c.suppressed).map((c) => c.id)).toEqual(["opt", "copy"]);
    expect(d.components.some((c) => c.suppressed)).toBe(false);
    expect(d.activeConfiguration).toBe("full");
  });

  it("prunes deleted occurrences and constraints", () => {
    const d = doc();
    d.configurations = [{ id: "x", name: "X", hidden: ["arm", "gone"], mates: { m1: { value: "3" }, mX: { suppressed: true } } }];
    pruneConfigurations(d);
    expect(d.configurations[0]!.hidden).toEqual(["arm"]);
    expect(Object.keys(d.configurations[0]!.mates!)).toEqual(["m1"]);
  });
});

describe("pattern copies", () => {
  it("follow the suppression of their seed", async () => {
    const { copiesFollowSeeds } = await import("../src/index.ts");
    const d = doc();
    d.components[2]!.suppressed = true;
    copiesFollowSeeds(d);
    expect(d.components[3]!.suppressed).toBe(true);
    delete d.components[2]!.suppressed;
    copiesFollowSeeds(d);
    expect(d.components[3]!.suppressed).toBeUndefined();
  });

  it("nested configurations: each sub-assembly occurrence records the configuration of the sub-assembly it uses", () => {
    const d = doc();
    d.components.push({ id: "sub1", name: "Train <1>", partId: "", assemblyId: "train", matrix: [...IDENTITY], configuration: "gtl" });
    d.components.push({ id: "sub2", name: "Train <2>", partId: "", assemblyId: "train", matrix: [...IDENTITY], pattern: { id: "pt", seed: "sub1", index: 1 } });
    const gtl = captureConfiguration(d, { id: "v-gtl", name: "GTL" });
    expect(gtl.components).toEqual({ sub1: "gtl" });
    d.configurations = [gtl, { id: "v-tl", name: "TL", components: { sub1: "tl" } }];
    d.activeConfiguration = "v-gtl";
    activateConfiguration(d, "v-tl");
    expect(d.components.find((c) => c.id === "sub1")!.configuration).toBe("tl");
    // Pattern copy: that of its seed.
    expect(d.components.find((c) => c.id === "sub2")!.configuration).toBe("tl");
    activateConfiguration(d, "v-gtl");
    expect(d.components.find((c) => c.id === "sub1")!.configuration).toBe("gtl");
    // Occurrence removed: forgotten by the configurations.
    d.components = d.components.filter((c) => c.id !== "sub1" && c.id !== "sub2");
    pruneConfigurations(d);
    expect(d.configurations!.every((c) => !c.components)).toBe(true);
  });

  it("configurationState: lists of a configuration other than the active one", () => {
    const d = doc();
    d.configurations = [
      { id: "full", name: "Complet" },
      { id: "lite", name: "Allégé", suppressed: ["opt"], hidden: ["arm"], components: { s: "x" } },
    ];
    d.activeConfiguration = "full";
    expect(configurationState(d, "full")).toBeNull();
    expect(configurationState(d, undefined)).toBeNull();
    expect(configurationState(d, "nope")).toBeNull();
    const st = configurationState(d, "lite")!;
    expect([...st.suppressed]).toEqual(["opt"]);
    expect([...st.hidden]).toEqual(["arm"]);
    expect(st.components).toEqual({ s: "x" });
  });
});
