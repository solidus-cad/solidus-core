import { describe, expect, it } from "vitest";
import {
  applyOp,
  canonicalJson,
  contentHash,
  emptyReservations,
  newProject,
  newVersion,
  ProjectError,
  sha256Hex,
  type ContentObject,
  type DocRefs,
  type ProjectOp,
  type ProjectState,
  type Version,
} from "../src/engine/index.ts";
import type { ProjectBackend } from "../src/ui/backend.ts";
import { forkOnline, listOnline, OnlineError, ServerProjectBackend, type ProjectApi } from "../src/ui/server-backend.ts";

/**
 * ServerProjectBackend against a mocked fetch: a tiny in-memory server that answers like the `/projects` routes of the
 * library server (same engine, identity from the token, `project:<code>` errors, cursor of changes).
 */

interface Stored {
  state: ProjectState;
  seq: number;
  versions: Map<string, { v: Version; seq: number }>;
  refSeq: Map<string, number>;
  /** Operation that last changed each team item (`task:<id>`, `thread:<key>`, `progress`). */
  teamSeq: Map<string, number>;
  objects: Map<string, string>;
  members: { name: string; role: "owner" | "contributor" }[];
  visibility: "public" | "private";
}

function fakeServer() {
  const users: Record<string, string> = { "tok-alice": "alice", "tok-bob": "bob" };
  const projects = new Map<string, Stored>();
  const calls: string[] = [];
  let n = 0;
  const view = (id: string, p: Stored, me: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: p.state.project.name,
    visibility: p.visibility,
    forkedFrom: null,
    cursor: p.seq,
    me: p.members.find((m) => m.name === me) ?? null,
    members: p.members.map((m) => ({ userId: `u-${m.name}`, name: m.name, role: m.role, since: "" })),
    project: { ...p.state.project, members: p.members.map((m) => ({ name: m.name, role: m.role, since: "" })) },
    reservations: p.state.reservations,
    refs: p.state.refs,
    ...extra,
  });
  /** Team items changed after `since`. */
  const teamSince = (p: Stored, since: number) => {
    const t = p.state.team;
    const changed = (k: string) => (p.teamSeq.get(k) ?? 0) > since;
    return {
      tasks: Object.values(t?.tasks ?? {}).filter((x) => changed(`task:${x.id}`)),
      threads: Object.values(t?.threads ?? {}).filter((x) => changed(`thread:${x.key}`)),
      ...(t && changed("progress") ? { progress: t.progress } : {}),
    };
  };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}${url.search}`);
    const me = users[String((init?.headers as Record<string, string>)?.authorization ?? "").replace("Bearer ", "")];
    if (!me) return reply(401, { error: { code: "unauthenticated", message: "no" } });
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = url.pathname.replace(/^\/api/, "");
    if (path === "/projects" && method === "POST") {
      const id = `p${++n}`;
      const actor = { user: me, now: new Date().toISOString() };
      projects.set(id, { state: { project: newProject(id, body.name, actor), refs: {}, reservations: emptyReservations() }, seq: 1, versions: new Map(), refSeq: new Map(), teamSeq: new Map(), objects: new Map(), members: [{ name: me, role: "owner" }], visibility: body.visibility });
      return reply(201, view(id, projects.get(id)!, me));
    }
    if (path === "/projects" && method === "GET") return reply(200, { projects: [...projects.entries()].filter(([, p]) => url.searchParams.get("scope") === "public" ? p.visibility === "public" : p.members.some((m) => m.name === me)).map(([id, p]) => ({ id, name: p.state.project.name, visibility: p.visibility, role: p.members.find((m) => m.name === me)?.role ?? null })) });
    const m = /^\/projects\/([^/]+)(\/.*)?$/.exec(path)!;
    const id = m[1]!;
    const rest = m[2] ?? "";
    const p = projects.get(id);
    if (!p) return reply(404, { error: { code: "not_found", message: "Projet introuvable" } });
    const member = p.members.some((x) => x.name === me);
    if (!member && p.visibility !== "public") return reply(404, { error: { code: "not_found", message: "Projet introuvable" } });
    if (rest === "") return reply(200, view(id, p, me, { team: teamSince(p, 0) }));
    if (rest === "/ops") {
      if (!member) return reply(403, { error: { code: "not_member", message: "Rejoignez" } });
      const op = body.op as ProjectOp;
      const docId = op.type === "publish" ? op.version.docId : "docId" in op ? op.docId : null;
      try {
        // Members come from the membership table, as on the server.
        const state = { ...p.state, project: { ...p.state.project, members: p.members.map((m) => ({ name: m.name, role: m.role, since: "" })) } };
        const r = applyOp(state, op, { user: me, now: new Date().toISOString() }, docId ? [...p.versions.values()].map((x) => x.v).filter((v) => v.docId === docId) : []);
        p.seq++;
        p.state = r.state;
        for (const v of r.touched.versions ?? []) p.versions.set(v.id, { v, seq: p.seq });
        for (const d of r.touched.refs ?? []) p.refSeq.set(d, p.seq);
        for (const k of r.touched.tasks ?? []) p.teamSeq.set(`task:${k}`, p.seq);
        for (const k of r.touched.threads ?? []) p.teamSeq.set(`thread:${k}`, p.seq);
        if (r.touched.team) p.teamSeq.set("progress", p.seq);
        return reply(200, view(id, p, me, { team: teamSince(p, p.seq - 1) }));
      } catch (e) {
        const err = e as ProjectError;
        return reply(err.code === "stale" || err.code === "reserved" ? 409 : 403, { error: { code: `project:${err.code}`, message: err.message, details: { target: err.target } } });
      }
    }
    if (rest.startsWith("/changes")) {
      const since = Number(url.searchParams.get("since"));
      if (since >= p.seq) return reply(200, { cursor: p.seq, unchanged: true });
      const refs = Object.fromEntries(Object.entries(p.state.refs).filter(([d]) => (p.refSeq.get(d) ?? 0) > since));
      return reply(200, view(id, p, me, { refs, versions: [...p.versions.values()].filter((x) => x.seq > since).map((x) => x.v), team: teamSince(p, since), more: false }));
    }
    if (rest === "/objects/missing") return reply(200, { missing: (body.hashes as string[]).filter((h) => !p.objects.has(h)) });
    const obj = /^\/objects\/([0-9a-f]{64})$/.exec(rest);
    if (obj && method === "PUT") {
      const text = canonicalJson(body);
      if ((await sha256Hex(text)) !== obj[1]) return reply(400, { error: { code: "hash_mismatch", message: "bad" } });
      p.objects.set(obj[1]!, text);
      return reply(201, { ok: true });
    }
    if (obj) return p.objects.has(obj[1]!) ? new Response(p.objects.get(obj[1]!)!, { status: 200 }) : reply(404, { error: { code: "not_found", message: "x" } });
    const ver = /^\/versions\/([0-9a-f]{64})$/.exec(rest);
    if (ver) return p.versions.has(ver[1]!) ? reply(200, p.versions.get(ver[1]!)!.v) : reply(404, { error: { code: "not_found", message: "x" } });
    if (rest === "/join") {
      if (!member) p.members.push({ name: me, role: "contributor" });
      p.seq++;
      return reply(200, view(id, p, me));
    }
    if (rest === "/fork") {
      const fid = `p${++n}`;
      projects.set(fid, { ...structuredClone({ state: p.state, versions: p.versions, refSeq: p.refSeq, teamSeq: p.teamSeq, objects: p.objects }), seq: 1, members: [{ name: me, role: "owner" }], visibility: p.visibility });
      return reply(201, { ...view(fid, projects.get(fid)!, me), forkedFrom: id });
    }
    if (rest === "/import") {
      p.state = { ...p.state, project: { ...body.project, id }, refs: body.refs };
      for (const v of body.versions as Version[]) p.versions.set(v.id, { v, seq: p.seq + 1 });
      for (const d of Object.keys(body.refs)) p.refSeq.set(d, p.seq + 1);
      if (body.team) {
        const team = { format: 1, tasks: Object.fromEntries(body.team.tasks.map((t: { id: string }) => [t.id, t])), threads: Object.fromEntries(body.team.threads.map((t: { key: string }) => [t.key, t])), progress: body.team.progress };
        p.state = { ...p.state, team };
        for (const k of Object.keys(team.tasks)) p.teamSeq.set(`task:${k}`, p.seq + 1);
        for (const k of Object.keys(team.threads)) p.teamSeq.set(`thread:${k}`, p.seq + 1);
        p.teamSeq.set("progress", p.seq + 1);
      }
      p.seq++;
      return reply(200, view(id, p, me, { team: teamSince(p, 0) }));
    }
    return reply(404, { error: { code: "not_found", message: "route" } });
  }) as typeof fetch;
  return { fetch: fetchFn, projects, calls };
}

const obj = (n: number): ContentObject => ({ format: "cadycam.object", kind: "part", ext: ".vpart", files: { "document.json": { n } } });
const api = (server: ReturnType<typeof fakeServer>, token: string): ProjectApi => ({ url: "http://lib.test/api/", token: () => token, fetch: server.fetch });

async function setup() {
  const server = fakeServer();
  const a = api(server, "tok-alice");
  const res = await a.fetch!("http://lib.test/api/projects", { method: "POST", headers: { authorization: "Bearer tok-alice" }, body: JSON.stringify({ name: "Robot", visibility: "public" }) });
  const { id } = (await res.json()) as { id: string };
  const alice = new ServerProjectBackend("/work", id, a);
  return { server, id, alice };
}

async function publish(b: ServerProjectBackend, _before: ProjectState, author: string, o: ContentObject, parents: string[]): Promise<{ v: Version; s: ProjectState }> {
  const hash = await contentHash(o);
  await b.putObject(hash, o);
  const v = await newVersion({ docId: "bride", content: hash, parents, author, message: "m", at: new Date().toISOString(), branch: "main", ext: ".vpart" });
  return { v, s: await b.run({ type: "publish", version: v }, { user: author, now: v.at }, []) };
}

describe("ServerProjectBackend", () => {
  it("loads the project with the name of the account, runs operations on the server", async () => {
    const { alice } = await setup();
    const s0 = await alice.load();
    expect(alice.kind).toBe("server");
    expect(alice.userName).toBe("alice");
    expect(s0.project.name).toBe("Robot");
    const s1 = await alice.run({ type: "add-document", doc: { id: "bride", path: "Bride.vpart", kind: "part", name: "Bride" } }, { user: "alice", now: "" }, []);
    expect(s1.refs.bride!.branches.main!.head).toBeNull();
    const { v, s } = await publish(alice, s1, "alice", obj(1), []);
    expect(s.refs.bride!.branches.main!.head).toBe(v.id);
    expect(await alice.getVersion("bride", v.id)).toEqual(v);
    expect(await alice.hasObject(v.content)).toBe(true);
    expect(await alice.getObject(v.content)).toEqual(obj(1));
  });

  it("turns a refused operation into the same ProjectError as a local project (stale head, reservation)", async () => {
    const { server, id, alice } = await setup();
    await alice.load();
    await alice.run({ type: "add-document", doc: { id: "bride", path: "Bride.vpart", kind: "part", name: "Bride" } }, { user: "alice", now: "" }, []);
    const first = await publish(alice, (await alice.load()), "alice", obj(1), []);
    await publish(alice, first.s, "alice", obj(2), [first.v.id]);
    // Same parent again: someone published meanwhile.
    const err = await publish(alice, first.s, "alice", obj(3), [first.v.id]).catch((e) => e);
    expect(err).toBeInstanceOf(ProjectError);
    expect(err.code).toBe("stale");

    const bob = new ServerProjectBackend("/bob", id, api(server, "tok-bob"));
    await bob.load();
    expect(bob.userName).toBeUndefined();
    const notMember = await bob.run({ type: "reserve", docId: "bride", message: "x" }, { user: "bob", now: "" }, []).catch((e) => e);
    expect(notMember).toBeInstanceOf(OnlineError);
    expect(notMember.code).toBe("not_member");
    await alice.run({ type: "reserve", docId: "bride", message: "allègement" }, { user: "alice", now: "" }, []);
    await server.fetch(`http://lib.test/api/projects/${id}/join`, { method: "POST", headers: { authorization: "Bearer tok-bob" } });
    await bob.load();
    expect(bob.userName).toBe("bob");
    const reserved = await bob.run({ type: "reserve", docId: "bride", message: "x" }, { user: "bob", now: "" }, []).catch((e) => e);
    expect(reserved).toBeInstanceOf(ProjectError);
    expect([reserved.code, reserved.target]).toEqual(["reserved", "alice"]);
  });

  it("pulls only what changed since its cursor, and nothing when up to date", async () => {
    const { server, id, alice } = await setup();
    await alice.run({ type: "add-document", doc: { id: "bride", path: "Bride.vpart", kind: "part", name: "Bride" } }, { user: "alice", now: "" }, []);
    const other = new ServerProjectBackend("/other", id, api(server, "tok-alice"));
    const base = await other.load();
    expect(await other.sync(base)).toBeNull();
    const { v } = await publish(alice, await alice.load(), "alice", obj(1), []);
    const s = await other.sync(base);
    expect(s!.refs.bride!.branches.main!.head).toBe(v.id);
    // The version came with the changes: no request for it.
    const before = server.calls.length;
    expect((await other.getVersion("bride", v.id))!.id).toBe(v.id);
    expect(server.calls.length).toBe(before);
    expect(await other.sync(s)).toBeNull();
  });

  it("publishes a local project online: only the missing objects, then documents, branches and versions", async () => {
    const { server, alice } = await setup();
    const o1 = obj(1);
    const h1 = await contentHash(o1);
    const v1 = await newVersion({ docId: "socle", content: h1, parents: [], author: "Bob (local)", message: "a", at: "2026-12-01T00:00:00.000Z", branch: "main", ext: ".vpart" });
    const v2 = await newVersion({ ...{ docId: "socle", content: h1, parents: [v1.id], author: "Bob (local)", message: "b", at: "2026-12-02T00:00:00.000Z", branch: "main", ext: ".vpart" } });
    const refs: Record<string, DocRefs> = { socle: { format: 1, docId: "socle", branches: { main: { name: "main", head: v2.id, from: null, createdAt: "", createdBy: "Bob (local)", fork: false, status: "active" } } } };
    const project = { ...newProject("local", "Local", { user: "Bob (local)", now: "" }), documents: [{ id: "socle", path: "Socle.vpart", kind: "part", name: "Socle", addedAt: "", addedBy: "" }] };
    const local: ProjectBackend = {
      kind: "local",
      root: "/work",
      load: async () => ({
        project,
        refs,
        reservations: emptyReservations(),
        team: { format: 1, tasks: { lt: { format: 1, id: "lt", title: "Socle", node: "socle", assignee: "Bob (local)", status: "doing", progress: 30, dependsOn: [], createdBy: "Bob (local)", created: "", updatedBy: "", updated: "" } }, threads: {}, progress: {} },
      }),
      run: async () => {
        throw new Error("no");
      },
      getVersion: async (_d, id) => [v1, v2].find((v) => v.id === id) ?? null,
      hasObject: async () => true,
      getObject: async () => o1,
      putObject: async () => undefined,
    };
    const s = await alice.importFrom(local);
    expect(s.refs.socle!.branches.main!.head).toBe(v2.id);
    expect(server.calls.filter((c) => c.startsWith("PUT")).length).toBe(1);
    const sent = [...server.projects.values()][0]!;
    expect(new Set(sent.versions.keys())).toEqual(new Set([v1.id, v2.id]));
    // Tasks go along, nobody in charge (local names are not accounts).
    expect(s.team!.tasks.lt).toMatchObject({ title: "Socle", progress: 30 });
    expect(s.team!.tasks.lt!.assignee).toBeUndefined();
  });

  it("tasks and comments: pushed as operations, merged from the changes of other members", async () => {
    const { server, id, alice } = await setup();
    await alice.load();
    await alice.run({ type: "add-document", doc: { id: "bride", path: "Bride.vpart", kind: "part", name: "Bride" } }, { user: "alice", now: "" }, []);
    await server.fetch(`http://lib.test/api/projects/${id}/join`, { method: "POST", headers: { authorization: "Bearer tok-bob" } });
    const bob = new ServerProjectBackend("/bob", id, api(server, "tok-bob"));
    const b0 = await bob.load();
    expect(b0.team!.tasks).toEqual({});
    let s = await alice.run({ type: "task", task: { id: "t1", title: "Perçages", node: "bride", assignee: "bob" } }, { user: "alice", now: "" }, []);
    s = await alice.run({ type: "task", task: { id: "t2", title: "Chanfreins", node: "bride" } }, { user: "alice", now: "" }, []);
    // The answer of an operation carries only what it changed: the client keeps the rest.
    expect(Object.keys(s.team!.tasks)).toEqual(["t1", "t2"]);
    const b1 = await bob.sync(b0);
    expect(Object.keys(b1!.team!.tasks).sort()).toEqual(["t1", "t2"]);
    await bob.run({ type: "take", docId: "bride", task: "t1" }, { user: "bob", now: "" }, []);
    const b2 = await bob.run({ type: "comment", comment: { id: "c1", node: "bride", task: "t1", text: "Je commence" } }, { user: "bob", now: "" }, []);
    expect(b2.team!.tasks.t1!.status).toBe("doing");
    expect(b2.reservations.list[0]).toMatchObject({ by: "bob", task: "t1" });
    const a2 = await alice.sync(s);
    expect(a2!.team!.tasks.t1!.status).toBe("doing");
    expect(a2!.team!.threads["t-t1"]!.comments.map((c) => c.text)).toEqual(["Je commence"]);
    expect(Object.keys(a2!.team!.tasks)).toEqual(["t1", "t2"]);
    // Bob sets t2 to 50 % while Alice, not pulled yet, runs an operation of her own: her next pull still brings it.
    await bob.run({ type: "task-update", id: "t2", patch: { progress: 50 } }, { user: "bob", now: "" }, []);
    const a3 = await alice.run({ type: "comment", comment: { id: "c2", node: "bride", text: "Vu" } }, { user: "alice", now: "" }, []);
    const a4 = await alice.sync(a3);
    expect(a4!.team!.tasks.t2!.progress).toBe(50);
    const err = await alice.run({ type: "task-update", id: "zz", patch: { progress: 1 } }, { user: "alice", now: "" }, []).catch((e) => e);
    expect([err instanceof ProjectError, err.code]).toEqual([true, "unknown-task"]);
  });

  it("lists online projects and forks a public one in one click", async () => {
    const { server, id } = await setup();
    const bobApi = api(server, "tok-bob");
    expect(await listOnline(bobApi, "mine")).toEqual([]);
    expect((await listOnline(bobApi, "public")).map((p) => p.id)).toEqual([id]);
    const fork = await forkOnline(bobApi, id);
    expect(fork.forkedFrom).toBe(id);
    expect(fork.me).toEqual({ name: "bob", role: "owner" });
    expect(server.calls.at(-1)).toBe(`POST /api/projects/${id}/fork`);
  });

  it("asks to sign in without a token", async () => {
    const server = fakeServer();
    const err = await listOnline({ url: "http://lib.test", token: () => null, fetch: server.fetch }, "mine").catch((e) => e);
    expect(err).toBeInstanceOf(OnlineError);
    expect(err.code).toBe("unauthenticated");
    expect(server.calls).toEqual([]);
  });
});
