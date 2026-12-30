import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterAll, describe, expect, it } from "vitest";
import {
  changedSlots,
  checkGitArgs,
  mergeReservations,
  readReservationSlot,
  commitMessage,
  describeConflicts,
  foldArchive,
  foldEntries,
  foldedPath,
  GitRepo,
  LOG_FORMAT,
  memoryReader,
  mergeLines,
  GITIGNORE,
  parseStatus,
  sameArchive,
  sameEntries,
  UNFOLD_MANIFEST,
  unfoldArchive,
  unfoldEntries,
  unfoldedPath,
  unfoldedFileList,
  contentHash,
  newVersion,
  parseVersionTags,
  TAG_FORMAT,
  TAG_MESSAGE_FILE,
  TAG_ARCHIVE_FILE,
  objectFromFolderZip,
  untaggedVersions,
  validVersionTag,
  versionNumber,
  versionTagMessage,
  versionTagName,
  type ContentObject,
  type GitRunner,
  type Project,
  type Version,
} from "../src/engine/index.ts";

const j = (v: unknown) => strToU8(JSON.stringify(v, null, 2));
const text = (d: Uint8Array | undefined) => (d ? strFromU8(d) : "");

const part = {
  format: "cad.part",
  formatVersion: 1,
  id: "p1",
  name: "Bride",
  units: "mm",
  parameters: [{ name: "L", expr: "40" }],
  features: [
    { id: "sk1", type: "sketch", name: "Esquisse", plane: "XY", entities: [{ id: "a", kind: "line" }] },
    { id: "ex1", type: "extrude", name: "Extrusion", sketch: "sk1", depth: "L" },
    { id: "f1", type: "fillet", radius: 2, edges: [] },
  ],
  rollback: 3,
  appearance: { color: "#888888" },
  interfaces: [{ id: "i1", kind: "face", name: "Appui" }],
  comments: [],
};
const partZip = () =>
  zipSync({
    "document.json": j(part),
    "checkpoints/p1/index.json": j([{ number: 1 }]),
    "shape.brp": new Uint8Array([1, 2, 3, 4]),
    "mesh.bin": new Uint8Array([9, 9, 9]),
    "thumbnail.jpg": new Uint8Array([0xff, 0xd8, 0xff]),
  });

const assembly = {
  format: "cad.assembly",
  formatVersion: 1,
  id: "a1",
  name: "Presse",
  components: [
    { id: "c1", ref: "p1", name: "Bride<1>", fixed: true, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] },
    { id: "c2", ref: "p1", name: "Bride<2>", transform: [1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0] },
  ],
  groups: [],
  mates: [{ id: "m1", kind: "coincident", a: { component: "c1" }, b: { component: "c2" } }],
};
const asmZip = () =>
  zipSync({
    "assembly.json": j(assembly),
    "references.json": j({ format: "cad.references", references: [{ id: "p1", kind: "part", name: "Bride", path: "bride.vpart" }] }),
    "thumbnail.jpg": new Uint8Array([0xff, 0xd8]),
  });

const drawing = { format: "cad.drawing", id: "d1", name: "Plan", sheets: [{ id: "s1", format: "A3", views: [{ id: "v1", kind: "front" }] }], notes: [{ id: "n1", text: "Ébavurer" }] };
const drwZip = () =>
  zipSync({
    "drawing.json": j(drawing),
    "references.json": j({ format: "cad.references", references: [{ id: "p1", kind: "part", name: "Bride", path: "bride.vpart" }] }),
  });

describe("unfolded documents", () => {
  it("unfolds a part into stable files and folds it back to the same document", async () => {
    const zip = partZip();
    const files = unfoldArchive(zip, ".vpart");
    expect(Object.keys(files).sort()).toEqual(
      [UNFOLD_MANIFEST, "document.json", "features/sk1.json", "features/ex1.json", "features/f1.json", "parameters.json", "interfaces.json", "files/checkpoints/p1/index.json"].sort(),
    );
    const skeleton = JSON.parse(text(files["document.json"]));
    expect(skeleton.features).toEqual({ $unfolded: "features", ids: ["sk1", "ex1", "f1"] });
    expect(Object.keys(skeleton)).toEqual([...Object.keys(skeleton)].sort()); // sorted keys
    expect(text(files["features/ex1.json"]).endsWith("}\n")).toBe(true);
    const back = await foldArchive(memoryReader(files));
    expect(back.ext).toBe(".vpart");
    // Heavy data left out (computed again at the opening); the rest identical.
    expect(sameArchive(zip, back.zip, true)).toBe(true);
    expect(Object.keys(unzipSync(back.zip))).not.toContain("shape.brp");
    // Second round: the same bytes (stable files, clean diffs).
    const again = unfoldArchive(back.zip, ".vpart");
    expect(Object.keys(again).sort()).toEqual(Object.keys(files).sort());
    for (const k of Object.keys(files)) expect(text(again[k])).toBe(text(files[k]));
  });

  it("keeps heavy files for LFS when asked and gives back the same archive", async () => {
    const zip = partZip();
    const files = unfoldArchive(zip, ".vpart", { heavy: "keep" });
    expect(files["shape.brp"]).toEqual(new Uint8Array([1, 2, 3, 4]));
    const back = await foldArchive(memoryReader(files));
    expect(sameArchive(zip, back.zip)).toBe(true);
    // An LFS pointer (content not fetched) is dropped: computed again.
    files["shape.brp"] = strToU8("version https://git-lfs.github.com/spec/v1\noid sha256:00\nsize 4\n");
    const { entries } = await foldEntries(memoryReader(files));
    expect(entries["shape.brp"]).toBeUndefined();
  });

  it("round-trips an assembly (components, mates, references) and a drawing", async () => {
    for (const [zip, ext, expected] of [
      [asmZip(), ".vasm", ["components/c1.json", "components/c2.json", "mates/m1.json", "references.json"]],
      [drwZip(), ".vdrw", ["sheets/s1.json", "notes/n1.json", "drawing.json"]],
    ] as const) {
      const files = unfoldArchive(zip, ext);
      for (const f of expected) expect(Object.keys(files)).toContain(f);
      const back = await foldArchive(memoryReader(files));
      expect(back.ext).toBe(ext);
      expect(sameArchive(zip, back.zip, true)).toBe(true);
    }
  });

  it("keeps arrays that cannot be split (duplicate or unsafe ids) whole", async () => {
    const doc = { ...part, features: [{ id: "A" }, { id: "a" }], pmi: [{ id: "../x" }] };
    const files = unfoldEntries({ "document.json": j(doc) }, ".vpart");
    expect(JSON.parse(text(files["document.json"])).features).toEqual([{ id: "A" }, { id: "a" }]);
    expect(Object.keys(files).some((k) => k.includes(".."))).toBe(false);
    const { entries } = await foldEntries(memoryReader(files));
    expect(sameEntries({ "document.json": j(doc) }, entries)).toBe(true);
  });

  it("refuses unsafe paths and reports a lost or conflicting file", async () => {
    expect(() => unfoldEntries({ "../evil.json": j({}) }, ".vpart")).toThrow();
    const files = unfoldArchive(partZip(), ".vpart");
    const lost = { ...files };
    delete lost["features/ex1.json"];
    await expect(foldEntries(memoryReader(lost))).rejects.toThrow(/missing features\/ex1.json/);
    const conflicted = { ...files, "features/ex1.json": strToU8('<<<<<<< HEAD\n{"id":"ex1"}\n=======\n{"id":"ex1","depth":5}\n>>>>>>> theirs\n') };
    await expect(foldEntries(memoryReader(conflicted))).rejects.toThrow(/conflict features\/ex1.json/);
    const evil = { ...files, [UNFOLD_MANIFEST]: j({ format: "cadycam.unfolded", version: 1, ext: ".vpart", json: [], raw: { x: "../../etc/passwd" } }) };
    await expect(foldEntries(memoryReader(evil))).rejects.toThrow(/path/);
  });

  it("lists the files of an unfolded folder (stale ones to remove)", async () => {
    const files = unfoldArchive(partZip(), ".vpart");
    expect(await unfoldedFileList(memoryReader(files))).toEqual(Object.keys(files).sort());
    expect(await unfoldedFileList(memoryReader({}))).toEqual([]);
  });

  it("names unfolded folders", () => {
    expect(unfoldedPath("a/b.vpart")).toBe("a/b.vpart.d");
    expect(foldedPath("a/b.vasm.d/")).toBe("a/b.vasm");
    expect(foldedPath("a/b.txt.d")).toBeNull();
  });
});

describe("reservations, one file per document", () => {
  const r = (docId: string, by: string) => ({ docId, by, message: "", since: "2026-12-25T10:00:00.000Z" });
  it("reads the older single file under the per-document files and writes only what changed", () => {
    const legacy = { format: 1, list: [r("d1", "Alice"), r("d2", "Bob")] };
    const merged = mergeReservations(legacy, [{ format: 1, docId: "d2", reservation: null }, { format: 1, docId: "d3", reservation: r("d3", "Eve") }]);
    expect(merged.list.map((x) => `${x.docId}:${x.by}`)).toEqual(["d1:Alice", "d3:Eve"]);
    const after = { format: 1, list: [r("d1", "Alice"), r("d2", "Bob")] };
    expect(changedSlots(merged, after)).toEqual([
      { format: 1, docId: "d2", reservation: r("d2", "Bob") },
      { format: 1, docId: "d3", reservation: null },
    ]);
    expect(readReservationSlot({ format: 1, docId: "d1", reservation: null }, "d1").reservation).toBeNull();
    expect(() => readReservationSlot({ docId: "d1", reservation: r("d2", "x") }, "d1")).toThrow();
  });
});

describe("git commands", () => {
  it("allows only the fixed forms", () => {
    expect(checkGitArgs(["status", "--porcelain=v1", "-b", "-z"])).toBe(true);
    expect(checkGitArgs(["add", "-A", "--", "."])).toBe(true);
    expect(checkGitArgs(["add", "-A", "--", "../outside"])).toBe(false);
    expect(checkGitArgs(["add", "-A", "--", "/etc/passwd"])).toBe(false);
    expect(checkGitArgs(["add", "-A", "--", ".git/config"])).toBe(false);
    expect(checkGitArgs(["commit", "--no-gpg-sign", "-m", "--amend"])).toBe(true); // a message, after -m
    expect(checkGitArgs(["commit", "-m", "x"])).toBe(false); // always unsigned
    expect(checkGitArgs(["commit", "--amend"])).toBe(false);
    expect(checkGitArgs(["-c", "core.hooksPath=/tmp", "commit", "-m", "x"])).toBe(false);
    expect(checkGitArgs(["pull", "--rebase"])).toBe(true);
    expect(checkGitArgs(["pull", "--upload-pack=touch /tmp/x"])).toBe(false);
    expect(checkGitArgs(["push", "origin", "main"])).toBe(true);
    expect(checkGitArgs(["push", "--force", "origin", "main"])).toBe(false);
    expect(checkGitArgs(["push", "origin", "--delete"])).toBe(false);
    expect(checkGitArgs(["remote", "add", "origin", "https://github.com/a/b.git"])).toBe(true);
    expect(checkGitArgs(["remote", "add", "origin", "ext::sh -c touch% /tmp/pwned"])).toBe(false);
    expect(checkGitArgs(["remote", "add", "origin", "-uhack"])).toBe(false);
    for (const u of ["https://github.com/a/b.git", "https://gitea.example.org:3000/team/robot", "git@gitlab.com:a/b.git", "ssh://git@codeberg.org/a/b.git"]) {
      expect(checkGitArgs(["clone", "--", u, "."])).toBe(true);
      expect(checkGitArgs(["remote", "set-url", "origin", u])).toBe(true);
    }
    for (const u of ["file:///etc", "/srv/repo.git", "-oProxyCommand=x@h:a", "https://user:token@github.com/a/b", "ext::sh", "https://h/a b"]) {
      expect(checkGitArgs(["clone", "--", u, "."])).toBe(false);
      expect(checkGitArgs(["remote", "add", "origin", u])).toBe(false);
    }
    expect(checkGitArgs(["clone", "--", "https://github.com/a/b", "../x"])).toBe(false);
    expect(checkGitArgs(["clone", "https://github.com/a/b", "."])).toBe(false);
    expect(checkGitArgs(["log", "-n", "20", LOG_FORMAT])).toBe(true);
    expect(checkGitArgs(["log", "-p"])).toBe(false);
    expect(checkGitArgs(["checkout", "--theirs", "--", "a.vpart.d/features/x.json"])).toBe(true);
    expect(checkGitArgs(["checkout", "main"])).toBe(false);
    expect(checkGitArgs(["clean", "-fdx"])).toBe(false);
    expect(checkGitArgs(["push", "--follow-tags", "-u", "origin", "main"])).toBe(true);
    expect(checkGitArgs(["push", "--tags", "origin", "main"])).toBe(false);
    expect(checkGitArgs(["tag", "-a", "-f", "--no-sign", "-F", TAG_MESSAGE_FILE, "cadycam/d1/3-0123456789ab", "HEAD"])).toBe(true);
    expect(checkGitArgs(["tag", "-a", "-f", "-F", TAG_MESSAGE_FILE, "cadycam/d1/3-0123456789ab", "HEAD"])).toBe(false);
    expect(checkGitArgs(["tag", "-a", "-f", "--no-sign", "-F", "/etc/passwd", "cadycam/d1/3-0123456789ab", "HEAD"])).toBe(false);
    expect(checkGitArgs(["tag", "-a", "-f", "--no-sign", "-F", TAG_MESSAGE_FILE, "v1", "HEAD"])).toBe(false);
    const arch = (ref: string, path: string, out = TAG_ARCHIVE_FILE) => checkGitArgs(["archive", "--format=zip", "-o", out, ref, "--", path]);
    expect(arch("refs/tags/cadycam/d1/3-0123456789ab", "a/bride.vpart.d")).toBe(true);
    expect(arch("refs/tags/cadycam/d1/3-0123456789ab", "a/bride.vpart.d", "/tmp/x.zip")).toBe(false);
    expect(arch("HEAD", "a/bride.vpart.d")).toBe(false);
    expect(arch("refs/tags/cadycam/d1/3-0123456789ab", "../x")).toBe(false);
    expect(arch("refs/tags/cadycam/d1/3-0123456789ab", "--remote=x")).toBe(false);
    expect(arch("refs/tags/cadycam/d1/3-0123456789ab", ".")).toBe(false);
    expect(checkGitArgs(["tag", "-d", "cadycam/d1/3-0123456789ab"])).toBe(false);
    expect(checkGitArgs(["for-each-ref", TAG_FORMAT, "refs/tags/cadycam/"])).toBe(true);
    expect(checkGitArgs(["for-each-ref", TAG_FORMAT, "refs/heads/"])).toBe(false);
    expect(checkGitArgs(["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ".cadycam/objects", ".cadycam/versions"])).toBe(true);
    expect(checkGitArgs(["rm", "-r", "--", "."])).toBe(false);
    expect(validVersionTag("cadycam/d1/0-0123456789ab")).toBe(false);
    expect(validVersionTag("cadycam/../1-0123456789ab")).toBe(false);
  });

  it("parses the status, the log and describes conflicts in project terms", () => {
    const s = parseStatus("## main...origin/main [ahead 2, behind 1]\0UU bride.vpart.d/features/ex1.json\0 M .cadycam/project.json\0R  new.json\0old.json\0?? x.txt\0");
    expect(s).toMatchObject({ branch: "main", upstream: "origin/main", ahead: 2, behind: 1, conflicts: ["bride.vpart.d/features/ex1.json"] });
    expect(s.files.map((f) => f.path)).toEqual(["bride.vpart.d/features/ex1.json", ".cadycam/project.json", "new.json", "x.txt"]);
    expect(parseStatus("## No commits yet on main\0").branch).toBe("main");
    const p = { documents: [{ id: "d1", path: "parts/bride.vpart", name: "Bride", kind: "part" }] } as unknown as Project;
    expect(describeConflicts(["parts/bride.vpart.d/features/ex1.json", "parts/bride.vpart.d/document.json", ".cadycam/team.json", "README.md"], p)).toEqual([
      { path: "parts/bride.vpart.d/features/ex1.json", docId: "d1", docName: "Bride", part: "features", itemId: "ex1" },
      { path: "parts/bride.vpart.d/document.json", docId: "d1", docName: "Bride", part: "document" },
      { path: ".cadycam/team.json", part: "project" },
      { path: "README.md", part: "file" },
    ]);
    expect(describeConflicts([".cadycam/reservations/d1.json"], p)).toEqual([{ path: ".cadycam/reservations/d1.json", part: "reservation", docId: "d1", docName: "Bride" }]);
    expect(commitMessage("Bride v2", [{ docId: "d1", version: "a".repeat(64) }])).toBe(`Bride v2\n\nCadycam-Version: d1 ${"a".repeat(64)}`);
    expect(mergeLines("*.log\n", GITIGNORE)).toContain(".cadycam/work/");
    expect(mergeLines(GITIGNORE, GITIGNORE)).toBe(GITIGNORE);
  });
});

// --- A real repository, with the system git, as the desktop command runs it --------------------------------------------------

const exec = promisify(execFile);
const tmp = mkdtempSync(join(tmpdir(), "cadycam-git-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Like apps/desktop/src-tauri/src/git.rs: checked arguments, no user config, no prompt, no editor. */
const nodeRunner =
  (cwd: string): GitRunner =>
  async (args, env) => {
    if (!checkGitArgs(args)) throw new Error("refused");
    const e = { PATH: process.env.PATH ?? "", HOME: tmp, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", ...env };
    try {
      const r = await exec("git", args, { cwd, env: e });
      return { code: 0, stdout: r.stdout, stderr: r.stderr };
    } catch (err) {
      const x = err as { code?: number; stdout?: string; stderr?: string };
      return { code: typeof x.code === "number" ? x.code : 1, stdout: x.stdout ?? "", stderr: x.stderr ?? "" };
    }
  };

function writeTree(root: string, files: Record<string, Uint8Array>) {
  for (const [rel, data] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), data);
  }
}
const folderReader = (dir: string) => async (rel: string) => (existsSync(join(dir, rel)) ? new Uint8Array(readFileSync(join(dir, rel))) : null);

describe("git repository of a project", () => {
  const remote = join(tmp, "remote.git");
  const alice = join(tmp, "alice");
  const bob = join(tmp, "bob");
  const ann = { name: "Alice Martin" };
  const ben = { name: "Bob" };

  it("commits, pushes, pulls and resolves a conflict on one feature", async () => {
    await exec("git", ["init", "--bare", "-b", "main", remote]);
    mkdirSync(alice);
    const a = new GitRepo(nodeRunner(alice));
    expect(await a.isRepo()).toBe(false);
    await a.init();
    writeTree(alice, { ".gitignore": strToU8(GITIGNORE), ".cadycam/project.json": j({ id: "x" }), "bride.vpart": partZip() });
    writeTree(join(alice, "bride.vpart.d"), unfoldArchive(partZip(), ".vpart"));
    expect(await a.commitAll("Première bride", ann, [{ docId: "d1", version: "b".repeat(64) }])).toBe(true);
    expect(await a.commitAll("nothing", ann)).toBe(false);
    const log = await a.log();
    expect(log[0]).toMatchObject({ author: "Alice Martin", subject: "Première bride", versions: [{ docId: "d1", version: "b".repeat(64) }] });
    // The archive is ignored: only the unfolded folder is in git.
    const tracked = (await exec("git", ["ls-files"], { cwd: alice })).stdout;
    expect(tracked).toContain("bride.vpart.d/features/ex1.json");
    expect(tracked).not.toMatch(/^bride\.vpart$/m);
    // A local remote for the test (the application only takes https and ssh remotes).
    await exec("git", ["remote", "add", "origin", remote], { cwd: alice });
    expect(await a.remotes()).toEqual({ origin: remote });
    await expect(a.setRemote(remote)).rejects.toThrow(/refused/);
    await a.push("origin", "main", true);

    await exec("git", ["clone", "-q", remote, bob]);
    const b = new GitRepo(nodeRunner(bob));
    // Both change the same feature, Bob also adds one: Bob pushes first.
    const edit = (dir: string, depth: string, extra?: object) => {
      const f = join(dir, "bride.vpart.d/features/ex1.json");
      writeFileSync(f, readFileSync(f, "utf8").replace('"depth": "L"', `"depth": "${depth}"`));
      if (extra) {
        writeFileSync(join(dir, "bride.vpart.d/features/f2.json"), JSON.stringify(extra, null, 2) + "\n");
        const sk = join(dir, "bride.vpart.d/document.json");
        writeFileSync(sk, readFileSync(sk, "utf8").replace('"f1"\n', '"f1",\n      "f2"\n'));
      }
    };
    edit(bob, "L+5", { id: "f2", type: "chamfer" });
    await b.commitAll("Plus profond", ben);
    await b.push("origin", "main");
    edit(alice, "2*L");
    await a.commitAll("Deux fois", ann);
    // ff-only refuses (both sides changed), nothing touched.
    await expect(a.pull("ff-only")).rejects.toThrow();
    const r = await a.pull("rebase");
    expect(r.conflicts).toEqual(["bride.vpart.d/features/ex1.json"]);
    expect(await a.rebasing()).toBe(true);
    const items = describeConflicts(r.conflicts, { documents: [{ id: "d1", path: "bride.vpart", name: "Bride", kind: "part" }] } as unknown as Project);
    expect(items[0]).toMatchObject({ docName: "Bride", part: "features", itemId: "ex1" });
    // Alice keeps hers (during a rebase, git's sides are swapped: checked here).
    await a.resolve("bride.vpart.d/features/ex1.json", "mine");
    await a.continue(ann);
    expect(await a.rebasing()).toBe(false);
    const doc = await foldEntries(folderReader(join(alice, "bride.vpart.d")));
    const merged = JSON.parse(text(doc.entries["document.json"]));
    expect(merged.features.map((f: { id: string }) => f.id)).toEqual(["sk1", "ex1", "f1", "f2"]);
    expect(merged.features[1].depth).toBe("2*L");
    await a.push("origin", "main");
    expect((await a.status()).ahead).toBe(0);
    // Bob pulls fast-forward and gets Alice's depth.
    expect((await b.pull("ff-only")).conflicts).toEqual([]);
    const bobDoc = JSON.parse(text((await foldEntries(folderReader(join(bob, "bride.vpart.d")))).entries["document.json"]));
    expect(bobDoc.features[1].depth).toBe("2*L");
    // A proposal of Bob refused on the forge: his main goes back to origin/main (reset --keep), refused with local changes.
    writeFileSync(join(bob, "bride.vpart.d/features/f3.json"), '{ "id": "f3" }\n');
    expect(await b.commitAll("Proposition refusée", ben)).toBe(true);
    expect((await b.status()).ahead).toBe(1);
    writeFileSync(join(bob, "bride.vpart.d/features/f3.json"), '{ "id": "f3", "x": 1 }\n');
    await b.fetch("origin");
    await expect(b.resetKeep("origin", "main")).rejects.toThrow();
    await exec("git", ["checkout", "--", "."], { cwd: bob });
    await b.resetKeep("origin", "main");
    expect((await b.status()).ahead).toBe(0);
    expect(existsSync(join(bob, "bride.vpart.d/features/f3.json"))).toBe(false);
  }, 60_000);
});

// --- Versions as annotated tags -------------------------------------------------------------------------------------------------

const object = (depth: string): ContentObject => ({ format: "cadycam.object", kind: "part", ext: ".vpart", files: { "document.json": { ...part, id: "d1", features: [{ id: "ex1", depth }] } } });
async function version(obj: ContentObject, parents: string[], at: string): Promise<Version> {
  return newVersion({ docId: "d1", content: await contentHash(obj), parents, author: "Alice", message: "v", at, branch: "main", ext: ".vpart" });
}

describe("versions as tags", () => {
  it("names, numbers and orders the versions to tag, and reads a tag back with its checks", async () => {
    const o1 = object("L");
    const o2 = object("2*L");
    const v1 = await version(o1, [], "2026-12-25T10:00:00.000Z");
    const v2 = await version(o2, [v1.id], "2026-12-25T11:00:00.000Z");
    const byId = new Map([v1, v2].map((v) => [v.id, v]));
    expect(versionNumber(v2, byId)).toBe(2);
    expect(versionTagName(v2, byId)).toBe(`cadycam/d1/2-${v2.id.slice(0, 12)}`);
    expect(validVersionTag(versionTagName(v2, byId))).toBe(true);
    expect(untaggedVersions([v2, v1], new Set()).map((v) => v.id)).toEqual([v1.id, v2.id]);
    expect(untaggedVersions([v2, v1], new Set([v1.id])).map((v) => v.id)).toEqual([v2.id]);
    const rec = (tag: string, msg: string) => `${tag}\x1f${msg}\x1e\n`;
    const good = rec(versionTagName(v1, byId), versionTagMessage(v1, o1));
    const forged = rec(versionTagName(v2, byId), versionTagMessage(v2, o1)); // object of another version
    const misnamed = rec(`cadycam/d2/1-${v1.id.slice(0, 12)}`, versionTagMessage(v1, o1));
    const r = await parseVersionTags(good + forged + misnamed + rec("cadycam/d1/1-000000000000", "not json"));
    expect(r.tags.map((t) => t.version.id)).toEqual([v1.id]);
    expect(r.tags[0]!.object).toEqual(o1);
    expect(r.invalid).toHaveLength(3);
  });

  it("tags versions in a real repository, pushes them with the branch, reads them back in a clone and finds the ones a rebase left behind", async () => {
    const remote = join(tmp, "tags.git");
    const a = join(tmp, "tags-a");
    const b = join(tmp, "tags-b");
    await exec("git", ["init", "--bare", "-b", "main", remote]);
    mkdirSync(a);
    const ra = new GitRepo(nodeRunner(a));
    await ra.init();
    // A repository made before the rule: versions committed; they leave the index, not the disk.
    writeTree(a, { ".cadycam/project.json": j({ id: "x" }), ".cadycam/versions/d1/x.json": j({}), "notes.txt": strToU8("1") });
    await ra.commitAll("old", { name: "Alice" });
    writeTree(a, { ".gitignore": strToU8(GITIGNORE) });
    await ra.untrackDerived();
    await ra.commitAll("tags", { name: "Alice" });
    expect((await exec("git", ["ls-files"], { cwd: a })).stdout).not.toContain(".cadycam/versions");
    expect(existsSync(join(a, ".cadycam/versions/d1/x.json"))).toBe(true);
    const o1 = object("L");
    const v1 = await version(o1, [], "2026-12-25T10:00:00.000Z");
    const name = versionTagName(v1, new Map([[v1.id, v1]]));
    writeTree(a, { [TAG_MESSAGE_FILE]: strToU8(versionTagMessage(v1, o1)) });
    await ra.tag(name, { name: "Alice" });
    expect((await ra.versionTags()).map((t) => t.version.id)).toEqual([v1.id]);
    await exec("git", ["remote", "add", "origin", remote], { cwd: a });
    await ra.push("origin", "main", true);
    await exec("git", ["clone", "-q", remote, b]);
    const rb = new GitRepo(nodeRunner(b));
    const inClone = await rb.versionTags();
    expect(inClone.map((t) => [t.tag, t.object])).toEqual([[name, o1]]);
    // Bob pushes, Alice tags a local commit, then rebases: the tag is left behind until made again on HEAD.
    writeTree(b, { "bob.txt": strToU8("b") });
    await rb.commitAll("bob", { name: "Bob" });
    await rb.push("origin", "main");
    writeTree(a, { "notes.txt": strToU8("2") });
    await ra.commitAll("alice", { name: "Alice" });
    const v2 = await version(object("2*L"), [v1.id], "2026-12-25T11:00:00.000Z");
    const name2 = versionTagName(v2, new Map([v1, v2].map((v) => [v.id, v])));
    writeTree(a, { [TAG_MESSAGE_FILE]: strToU8(versionTagMessage(v2, object("2*L"))) });
    await ra.tag(name2, { name: "Alice" });
    expect(await ra.unmergedTags()).toEqual([]);
    expect((await ra.pull("rebase", undefined, undefined, { name: "Alice" })).conflicts).toEqual([]);
    expect(await ra.unmergedTags()).toEqual([name2]);
    await ra.tag(name2, { name: "Alice" });
    expect(await ra.unmergedTags()).toEqual([]);
    await ra.push("origin", "main");
    expect((await rb.pull("ff-only")).conflicts).toEqual([]);
    expect((await rb.versionTags()).map((t) => t.tag).sort()).toEqual([name, name2].sort());
  }, 60_000);
});

describe("version tags without the content", () => {
  it("rebuilds the object of a version from the unfolded folder at the tagged commit, in a clone; reads the first format still", async () => {
    const remote = join(tmp, "tags2.git");
    const a = join(tmp, "tags2-a");
    const b = join(tmp, "tags2-b");
    await exec("git", ["init", "--bare", "-b", "main", remote]);
    mkdirSync(a);
    const ra = new GitRepo(nodeRunner(a));
    await ra.init();
    const o1 = object("L");
    const v1 = await version(o1, [], "2026-12-25T10:00:00.000Z");
    const entries = Object.fromEntries(Object.entries(o1.files).map(([n, x]) => [n, strToU8(JSON.stringify(x))]));
    const unfolded = unfoldEntries(entries, ".vpart");
    writeTree(a, { ".gitignore": strToU8(GITIGNORE), ...Object.fromEntries(Object.entries(unfolded).map(([p, d]) => [`parts/bride.vpart.d/${p}`, d])) });
    await ra.commitAll("v1", { name: "Alice" });
    const name = versionTagName(v1, new Map([[v1.id, v1]]));
    const msg = versionTagMessage(v1, { folder: "parts/bride.vpart.d" });
    expect(msg).not.toContain('"files"');
    writeTree(a, { [TAG_MESSAGE_FILE]: strToU8(msg) });
    await ra.tag(name, { name: "Alice" });
    await exec("git", ["remote", "add", "origin", remote], { cwd: a });
    await ra.push("origin", "main", true);
    await exec("git", ["clone", "-q", remote, b]);
    // The folder changes after the version: the tag still gives the content of its commit.
    writeTree(b, { "parts/bride.vpart.d/features/ex1.json": strToU8(JSON.stringify({ id: "ex1", depth: "9*L" })) });
    const rb = new GitRepo(nodeRunner(b));
    mkdirSync(join(b, ".cadycam/cache"), { recursive: true });
    const [t] = await rb.versionTags();
    expect(t).toMatchObject({ tag: name, folder: "parts/bride.vpart.d" });
    expect(t!.object).toBeUndefined();
    expect(await rb.archiveAt(name, "parts/bride.vpart.d")).toBe(true);
    const zip = unzipSync(new Uint8Array(readFileSync(join(b, TAG_ARCHIVE_FILE))));
    const rebuilt = await objectFromFolderZip(zip, "parts/bride.vpart.d", "d1", "part", () => null);
    expect(rebuilt && (await contentHash(rebuilt))).toBe(v1.content);
    // A folder outside the documents or escaping the project is refused when the tag is read.
    const rec = (tag: string, m: string) => `${tag}\x1f${m}\x1e\n`;
    const bad = await parseVersionTags(rec(name, versionTagMessage(v1, { folder: "../x.vpart.d" })) + rec(name, versionTagMessage(v1, { folder: ".cadycam/x.vpart.d" })));
    expect(bad.tags).toEqual([]);
    // First format (object in the tag) still read.
    const old = await parseVersionTags(rec(name, versionTagMessage(v1, o1)));
    expect(old.tags[0]!.object).toEqual(o1);
  }, 60_000);
});
