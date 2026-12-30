import { afterEach, describe, expect, it } from "vitest";
import { closedLicenseProvider } from "@solidus-cad/sdk";
import { activeGrant, commercialUse, explainLocked, featureNote, hasFeature, hasPlugin, hasPremiumPlan, licenseProvider, requireFeature, setLicenseBackend } from "@app/license.ts";
import { readOnly, setReadOnlySource } from "@app/edition.ts";
import { installOfficialGrant, isOfficial, noteOfficial, officialGrantDecision, officialVerdicts, resetOfficialVerdicts, type OfficialGrantInput } from "../src/ui/official-grant.ts";
import { tt } from "../src/ui/texts.ts";

/**
 * Lot 10: every Premium tool offered while the active document is one of an official public project of the team.
 * The decision (official-grant.ts) and its effect on the one decision point of the application (apps/web license.ts).
 */

const OFFICIAL = "11111111-1111-4111-8111-111111111111";
const FORK = "22222222-2222-4222-8222-222222222222";

const base = (over: Partial<OfficialGrantInput> = {}): OfficialGrantInput => ({
  backendKind: "server",
  online: { id: OFFICIAL, visibility: "public" },
  verified: { [OFFICIAL]: true },
  inProject: true,
  ...over,
});

describe("decision: official project of the server only", () => {
  it("online project the server says official, public, active document in it: granted", () => {
    expect(officialGrantDecision(base())).toBe(true);
  });

  it("working copy (branch « My working copy », version copy): still a document of the project, granted", () => {
    // linkOf gives a link for main, a branch working file and a version copy alike: inProject is true for all three.
    expect(officialGrantDecision(base({ inProject: true }))).toBe(true);
  });

  it("local project (project.json that claims official, copied folder): never", () => {
    expect(officialGrantDecision(base({ backendKind: "local", online: null }))).toBe(false);
    // Even with a verdict for an id that the local file would carry: no server backend, no grant.
    expect(officialGrantDecision(base({ backendKind: "local" }))).toBe(false);
  });

  it("no word from the server for this project (offline, older server): not granted", () => {
    expect(officialGrantDecision(base({ verified: {} }))).toBe(false);
  });

  it("fork « Make my copy »: a project of its own, the server says not official: locked as usual", () => {
    expect(officialGrantDecision(base({ online: { id: FORK, visibility: "public" }, verified: { [OFFICIAL]: true, [FORK]: false } }))).toBe(false);
    expect(officialGrantDecision(base({ online: { id: FORK, visibility: "public" }, verified: { [OFFICIAL]: true } }))).toBe(false);
  });

  it("document out of the project (Save as elsewhere, other file, Home tab): nothing changes", () => {
    expect(officialGrantDecision(base({ inProject: false }))).toBe(false);
  });

  it("official project made private: not a public official project, not granted", () => {
    expect(officialGrantDecision(base({ online: { id: OFFICIAL, visibility: "private" } }))).toBe(false);
  });

  it("no project open: not granted", () => {
    expect(officialGrantDecision({ backendKind: null, online: null, verified: { [OFFICIAL]: true }, inProject: false })).toBe(false);
  });
});

describe("session verdicts: the server's answers only", () => {
  afterEach(() => resetOfficialVerdicts());

  it("kept for the session; an answer without the flag leaves the verdict", () => {
    noteOfficial(OFFICIAL, true);
    expect(isOfficial(OFFICIAL)).toBe(true);
    noteOfficial(OFFICIAL, undefined);
    noteOfficial(OFFICIAL, "true");
    expect(isOfficial(OFFICIAL)).toBe(true);
    // The badge taken away by the team: the next answer says so.
    noteOfficial(OFFICIAL, false);
    expect(isOfficial(OFFICIAL)).toBe(false);
    expect(officialVerdicts()).toEqual({ [OFFICIAL]: false });
    expect(isOfficial(null)).toBe(false);
  });
});

describe("effect on the license of the application", () => {
  const state: Omit<OfficialGrantInput, "verified"> = { backendKind: "server", online: { id: OFFICIAL, visibility: "public" }, inProject: true };
  let uninstall: (() => void) | null = null;
  const explained: string[] = [];

  const setup = () => {
    // A free account: nothing paid is granted by the license itself.
    setLicenseBackend({
      provider: closedLicenseProvider,
      hasPremiumPlan: () => false,
      commercialUse: () => false,
      explainLocked: (f) => void explained.push(f),
      note: () => "own note",
    });
    uninstall = installOfficialGrant(() => state);
  };

  afterEach(() => {
    uninstall?.();
    uninstall = null;
    resetOfficialVerdicts();
    explained.length = 0;
    Object.assign(state, { backendKind: "server", online: { id: OFFICIAL, visibility: "public" }, inProject: true });
    setReadOnlySource(() => false, () => undefined);
  });

  it("official project joined without subscription: every Premium feature and plugin usable, no lock", () => {
    setup();
    noteOfficial(OFFICIAL, true);
    expect(activeGrant()?.id).toBe("project.official");
    for (const f of ["cam", "fem", "render", "mesh", "nest", "drawing", "topopt", "utilities", "account"]) expect(hasFeature(f)).toBe(true);
    expect(hasPlugin("pro.solidus.cam")).toBe(true);
    expect(hasPremiumPlan()).toBe(true);
    // Modules ask through ctx.license (the same provider): granted too.
    expect(licenseProvider.can({ feature: "cam" })).toBe(true);
    expect(licenseProvider.decide({ feature: "fem" })).toEqual({ granted: true });
    let ran = 0;
    requireFeature("cam", () => ran++);
    licenseProvider.require({ feature: "mesh" }, () => ran++);
    expect(ran).toBe(2);
    // The "i" next to the unlocked buttons says why.
    expect(featureNote("cam")).toBe(tt("grant.note"));
    // Commercial use is not part of the gift.
    expect(commercialUse()).toBe(false);
  });

  it("read-only application (license ended) lifted in the official project only", () => {
    setup();
    setReadOnlySource(() => true, () => undefined);
    expect(readOnly()).toBe(true);
    noteOfficial(OFFICIAL, true);
    expect(readOnly()).toBe(false);
    state.inProject = false;
    expect(readOnly()).toBe(true);
  });

  it("not verified by the server, fork, document copied out: locked as without the grant", async () => {
    setup();
    // No verdict yet (local project.json, offline): locked.
    expect(hasFeature("cam")).toBe(false);
    expect(licenseProvider.decide({ feature: "cam" })).toEqual({ granted: false, reason: "no-license" });
    let ran = 0;
    requireFeature("cam", () => ran++);
    expect(ran).toBe(0);
    await explainLocked("cam");
    expect(explained).toEqual(["cam"]);

    // Fork: its own id, not official for the server.
    noteOfficial(OFFICIAL, true);
    noteOfficial(FORK, false);
    state.online = { id: FORK, visibility: "public" };
    expect(hasFeature("fem")).toBe(false);
    expect(hasPremiumPlan()).toBe(false);

    // Back in the official project, then the document saved elsewhere (out of the project): locked again.
    state.online = { id: OFFICIAL, visibility: "public" };
    expect(hasFeature("fem")).toBe(true);
    state.inProject = false;
    expect(hasFeature("fem")).toBe(false);
    expect(featureNote("fem")).toBeUndefined();

    // Local project (project.json, whatever it says): never.
    Object.assign(state, { backendKind: "local", online: null, inProject: true });
    expect(hasFeature("render")).toBe(false);
  });

  it("grant removed (module deactivated): back to the license", () => {
    setup();
    noteOfficial(OFFICIAL, true);
    expect(hasFeature("cam")).toBe(true);
    uninstall!();
    uninstall = null;
    expect(activeGrant()).toBeNull();
    expect(hasFeature("cam")).toBe(false);
  });
});
