import { strFromU8, strToU8 } from "fflate";
import { docFs } from "@app/docfiles/fs.ts";
import { join } from "@app/docfiles/path.ts";
import {
  applyOp,
  changedSlots,
  mergeReservations,
  readReservationSlot,
  reservationFile,
  type ReservationSlot,
  type Reservations,
  emptyReservations,
  emptyTeam,
  newProject,
  objectFile,
  prettyJson,
  PROJECT_FORMAT,
  PROJECT_FILE,
  ProjectError,
  readProject,
  readRefs,
  readReservations,
  readTask,
  readTeamIndex,
  readThread,
  readVersion,
  refsFile,
  RESERVATIONS_FILE,
  taskFile,
  TEAM_FILE,
  teamIndex,
  threadFile,
  commentFile,
  commentIdsFile,
  commentIdsText,
  canonicalJson,
  parseCommentIds,
  type TeamComment,
  type Thread,
  versionFile,
  type Actor,
  type ContentObject,
  type DocRefs,
  type ProjectOp,
  type ProjectState,
  type Team,
  type Version,
  listLines,
  listText,
  PAGE_IDS_FILE,
  pageMetaFile,
  pollClosedFile,
  pollsOf,
  readClosing,
  readPage,
  readVote,
  validPagePath,
  voteFile,
  voteKey,
  votersFile,
  badgesFile,
  readDocBadges,
  type Project,
} from "../engine/index.ts";

/**
 * Where a project lives. The working files are always in a local folder (`root`); the project data (`.cadycam/`) is in
 * that folder (local project) or on the server (ServerProjectBackend in server-backend.ts: same operations,
 * `POST /projects/:id/ops`, objects and versions uploaded by hash).
 */
export interface ProjectBackend {
  kind: "local" | "server";
  /** Name of the account in an online project (author of versions and reservations, checked by the server). */
  readonly userName?: string;
  /** Folder of the working files: "" on the web (the project folder), an absolute path on the desktop. */
  root: string;
  load(): Promise<ProjectState>;
  /** Applies an operation to the latest state and returns it (`versions`: known versions of the documents concerned). */
  run(op: ProjectOp, actor: Actor, versions: readonly Version[]): Promise<ProjectState>;
  getVersion(docId: string, id: string): Promise<Version | null>;
  hasObject(hash: string): Promise<boolean>;
  getObject(hash: string): Promise<ContentObject>;
  putObject(hash: string, obj: ContentObject): Promise<void>;
}

const at = (root: string, rel: string) => (root ? join(root, rel) : rel);

/**
 * Most file operations of a project at the same time. Loading reads a few files per document: without a bound, a
 * project of a thousand documents started several thousand reads at once, which the desktop's IPC (and some
 * browsers) fail; the load then failed and the project open before stayed in place, with its old list of documents.
 */
export const FILE_CONCURRENCY = 16;
let running = 0;
const waiting: (() => void)[] = [];
/** Runs `fn` when fewer than FILE_CONCURRENCY file operations are under way. */
export async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= FILE_CONCURRENCY) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(strFromU8(await limited(() => docFs.read(path))));
}
const writeJson = (path: string, v: unknown) => limited(() => docFs.write(path, strToU8(prettyJson(v))));
const exists = (path: string) => limited(() => docFs.exists(path)).catch(() => false);

/** Project in a local folder: `.cadycam/` next to the documents (also a folder shared on the network). */
export class LocalProjectBackend implements ProjectBackend {
  readonly kind = "local";
  constructor(readonly root: string) {}

  static exists(root: string): Promise<boolean> {
    return exists(at(root, PROJECT_FILE));
  }

  /** Creates `.cadycam/project.json` (refused if a project is already there). */
  static async create(root: string, id: string, name: string, actor: Actor): Promise<LocalProjectBackend> {
    if (await LocalProjectBackend.exists(root)) throw new ProjectError("duplicate-path", PROJECT_FILE);
    await writeJson(at(root, PROJECT_FILE), newProject(id, name, actor));
    return new LocalProjectBackend(root);
  }

  /** Text of `project.json` at the last reading or writing by this backend (to see a change made outside). */
  private seen: string | null = null;

  /** Has `project.json` been changed outside this application (script, editor, git, other user) since it was read? */
  async changedOnDisk(): Promise<boolean> {
    if (this.seen === null) return false;
    const now = await limited(() => docFs.read(at(this.root, PROJECT_FILE)))
      .then(strFromU8)
      .catch(() => null);
    return now !== null && now !== this.seen;
  }

  async load(): Promise<ProjectState> {
    const raw = strFromU8(await limited(() => docFs.read(at(this.root, PROJECT_FILE))));
    const project = readProject(JSON.parse(raw));
    this.seen = raw;
    const refs: Record<string, DocRefs> = {};
    await Promise.all(
      project.documents.map(async (d) => {
        const p = at(this.root, refsFile(d.id));
        if (await exists(p)) refs[d.id] = readRefs(await readJson(p));
      }),
    );
    const team = await this.loadTeam();
    await this.loadDiscussion(team, project);
    await this.loadBadges(team, project);
    return { project, refs, reservations: await this.loadReservations(project.documents.map((d) => d.id)), team };
  }

  /**
   * One file per document (`.cadycam/reservations/<docId>.json`), over the older single file: its reservations are
   * moved to their own files on the first reading (then it is emptied), if the folder can be written.
   */
  private async loadReservations(docIds: string[]): Promise<Reservations> {
    const lp = at(this.root, RESERVATIONS_FILE);
    let legacy: Reservations | null = null;
    try {
      legacy = (await exists(lp)) ? readReservations(await readJson(lp)) : null;
    } catch {
      legacy = null;
    }
    const slots: ReservationSlot[] = [];
    await Promise.all(
      docIds.map(async (id) => {
        const p = at(this.root, reservationFile(id));
        try {
          if (await exists(p)) slots.push(readReservationSlot(await readJson(p), id));
        } catch {
          // unreadable (a merge left markers in it): the document shows as free until the file is repaired
        }
      }),
    );
    const merged = mergeReservations(legacy, slots);
    if (legacy?.list.length) {
      try {
        for (const s of changedSlots(mergeReservations(null, slots), merged)) await writeJson(at(this.root, reservationFile(s.docId)), s);
        await writeJson(lp, emptyReservations());
      } catch {
        // read-only folder: read again from the older file next time
      }
    }
    return merged;
  }

  /** Tasks and comments: the index, then one file per task and per thread (a file not there yet is skipped). */
  private async loadTeam(): Promise<Team> {
    const team = emptyTeam();
    const ip = at(this.root, TEAM_FILE);
    if (!(await exists(ip))) return team;
    const index = readTeamIndex(await readJson(ip));
    team.progress = index.progress;
    const read = async <T>(path: string, fn: (raw: unknown) => T): Promise<T | null> => {
      try {
        return (await exists(path)) ? fn(await readJson(path)) : null;
      } catch {
        return null;
      }
    };
    await Promise.all([
      ...index.tasks.map(async (id) => {
        const t = await read(at(this.root, taskFile(id)), readTask);
        if (t) team.tasks[id] = t;
      }),
      ...index.threads.map(async (key) => {
        const t = await this.loadThread(key);
        if (t) team.threads[key] = t;
      }),
    ]);
    return team;
  }

  /**
   * Discussion pages (`ids.txt`, metadata, the text from the Markdown file itself, which may have been edited by hand),
   * then for each poll of the pages its votes (voters of `voters.txt` and members of the project) and its closing.
   */
  private async loadDiscussion(team: Team, project: Project): Promise<void> {
    const text = async (path: string): Promise<string | null> => {
      try {
        return (await exists(path)) ? strFromU8(await limited(() => docFs.read(path))) : null;
      } catch {
        return null;
      }
    };
    const ids = listLines((await text(at(this.root, PAGE_IDS_FILE))) ?? "");
    await Promise.all(
      ids.map(async (id) => {
        try {
          const raw = await text(at(this.root, pageMetaFile(id)));
          if (raw === null) return;
          const meta = readPage(JSON.parse(raw), "");
          if (meta.id !== id || !validPagePath(meta.path)) return;
          team.pages![id] = { ...meta, text: (await text(at(this.root, meta.path))) ?? "" };
        } catch {
          // unreadable (a merge left markers in it): skipped until the file is repaired
        }
      }),
    );
    const polls = new Set(Object.values(team.pages!).flatMap((p) => pollsOf(p.text).map((x) => x.id)));
    await Promise.all(
      [...polls].map(async (poll) => {
        const names = new Set([...listLines((await text(at(this.root, votersFile(poll)))) ?? ""), ...project.members.map((m) => m.name)]);
        await Promise.all(
          [...names].map(async (name) => {
            try {
              const raw = await text(at(this.root, voteFile(poll, name)));
              if (raw === null) return;
              const v = readVote(JSON.parse(raw));
              if (v.poll === poll && v.member === name) team.votes![voteKey(poll, name)] = v;
            } catch {
              // unreadable: this vote is not counted until the file is repaired
            }
          }),
        );
        try {
          const raw = await text(at(this.root, pollClosedFile(poll)));
          if (raw !== null) team.closings![poll] = readClosing(JSON.parse(raw));
        } catch {
          // unreadable: open until repaired
        }
      }),
    );
  }

  /** Badges of the documents: `.cadycam/badges/<docId>.json`, one file each (an unreadable file: no badge until repaired). */
  private async loadBadges(team: Team, project: Project): Promise<void> {
    await Promise.all(
      project.documents.map(async (d) => {
        try {
          const p = at(this.root, badgesFile(d.id));
          if (await exists(p)) team.badges![d.id] = readDocBadges(await readJson(p), d.id);
        } catch {
          // a merge left markers in it: skipped until the file is repaired
        }
      }),
    );
  }

  /** Pages, votes and closings an operation changed: their files, then the lists (`ids.txt`, `voters.txt`). */
  private async writeDiscussion(team: Team, touched: { pages?: string[]; votes?: string[]; closings?: string[] }, before: Team | undefined): Promise<void> {
    const addLines = async (path: string, items: string[]) => {
      const p = at(this.root, path);
      const onDisk = (await exists(p)) ? listLines(strFromU8(await docFs.read(p))) : [];
      if (items.every((x) => onDisk.includes(x))) return;
      await docFs.write(p, strToU8(listText([...onDisk, ...items])));
    };
    for (const id of touched.pages ?? []) {
      const page = team.pages?.[id];
      if (!page || !validPagePath(page.path)) continue;
      const { text, ...meta } = page;
      if (before?.pages?.[id]?.text !== text) await docFs.write(at(this.root, page.path), strToU8(text));
      await writeJson(at(this.root, pageMetaFile(id)), meta);
    }
    if (touched.pages?.length) await addLines(PAGE_IDS_FILE, touched.pages);
    for (const key of touched.votes ?? []) {
      const v = team.votes?.[key];
      if (!v) continue;
      await writeJson(at(this.root, voteFile(v.poll, v.member)), v);
      await addLines(votersFile(v.poll), [v.member]);
    }
    for (const poll of touched.closings ?? []) if (team.closings?.[poll]) await writeJson(at(this.root, pollClosedFile(poll)), team.closings[poll]);
  }

  /**
   * One thread: its comments, one file each (`ids.txt` lists them), over the older single file of the thread, whose
   * comments are moved to their own files on the first reading (then it is removed), if the folder can be written.
   */
  private async loadThread(key: string): Promise<Thread | null> {
    const comments = new Map<string, TeamComment>();
    const idsPath = at(this.root, commentIdsFile(key));
    const ids = (await exists(idsPath)) ? parseCommentIds(strFromU8(await docFs.read(idsPath))) : [];
    await Promise.all(
      ids.map(async (id) => {
        try {
          const p = at(this.root, commentFile(key, id));
          const c = (await exists(p)) ? ((await readJson(p)) as TeamComment) : null;
          if (c && c.id === id && typeof c.created === "string") comments.set(id, c);
        } catch {
          // unreadable (a merge left markers in it): skipped until the file is repaired
        }
      }),
    );
    const legacyPath = at(this.root, threadFile(key));
    let legacy: Thread | null = null;
    try {
      legacy = (await exists(legacyPath)) ? readThread(await readJson(legacyPath)) : null;
    } catch {
      legacy = null;
    }
    if (legacy) {
      const moved = legacy.comments.filter((c) => typeof c?.id === "string" && !comments.has(c.id));
      for (const c of moved) comments.set(c.id, c);
      try {
        for (const c of moved) await writeJson(at(this.root, commentFile(key, c.id)), c);
        await docFs.write(idsPath, strToU8(commentIdsText(comments.keys())));
        if (docFs.remove) await docFs.remove(legacyPath);
        else await writeJson(legacyPath, { ...legacy, comments: [] });
      } catch {
        // read-only folder: read again from the older file next time
      }
    }
    if (!comments.size && !legacy) return null;
    // Thread order: by date, then id (the same on every machine, whatever the order of ids.txt).
    const list = [...comments.values()].sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
    return { format: legacy?.format ?? PROJECT_FORMAT, key, comments: list };
  }

  /** Comments of a thread that changed, each in its file, then `ids.txt` if a comment is new. */
  private async writeThread(key: string, before: Thread | undefined, after: Thread): Promise<void> {
    const old = new Map((before?.comments ?? []).map((c) => [c.id, canonicalJson(c)]));
    let added = false;
    for (const c of after.comments) {
      if (old.get(c.id) === canonicalJson(c)) continue;
      await writeJson(at(this.root, commentFile(key, c.id)), c);
      if (!old.has(c.id)) added = true;
    }
    if (added) {
      // Ids written by others since our reading are kept (shared folder).
      const p = at(this.root, commentIdsFile(key));
      const onDisk = (await exists(p)) ? parseCommentIds(strFromU8(await docFs.read(p))) : [];
      await docFs.write(p, strToU8(commentIdsText([...onDisk, ...after.comments.map((c) => c.id)])));
    }
  }

  /**
   * Reads the state again before each operation (a project on a shared folder may have changed), applies it, writes
   * what changed: versions first, then the refs that point to them, then the project.
   */
  /** Project file written as it is (numbers fixed after a git merge). */
  async saveProject(p: Project): Promise<void> {
    await writeJson(at(this.root, PROJECT_FILE), p);
    this.seen = prettyJson(p);
  }

  async run(op: ProjectOp, actor: Actor, versions: readonly Version[]): Promise<ProjectState> {
    const before = await this.load();
    const r = applyOp(before, op, actor, versions);
    for (const v of r.touched.versions ?? []) await writeJson(at(this.root, versionFile(v.docId, v.id)), v);
    for (const id of r.touched.refs ?? []) await writeJson(at(this.root, refsFile(id)), r.state.refs[id]);
    if (r.touched.reservations) for (const slot of changedSlots(before.reservations, r.state.reservations)) await writeJson(at(this.root, reservationFile(slot.docId)), slot);
    const team = r.state.team;
    if (team) {
      for (const id of r.touched.tasks ?? []) await writeJson(at(this.root, taskFile(id)), team.tasks[id]);
      for (const key of r.touched.threads ?? []) if (team.threads[key]) await this.writeThread(key, before.team?.threads[key], team.threads[key]!);
      await this.writeDiscussion(team, r.touched, before.team);
      for (const id of r.touched.badges ?? []) if (team.badges?.[id]) await writeJson(at(this.root, badgesFile(id)), team.badges[id]);
      // The index last: a reader never meets an id whose file is not written yet.
      if (r.touched.team) await writeJson(at(this.root, TEAM_FILE), teamIndex(team));
    }
    if (r.touched.project) {
      await writeJson(at(this.root, PROJECT_FILE), r.state.project);
      this.seen = prettyJson(r.state.project);
    }
    return r.state;
  }

  async getVersion(docId: string, id: string): Promise<Version | null> {
    const p = at(this.root, versionFile(docId, id));
    return (await exists(p)) ? readVersion(await readJson(p)) : null;
  }

  hasObject(hash: string): Promise<boolean> {
    return exists(at(this.root, objectFile(hash)));
  }

  async getObject(hash: string): Promise<ContentObject> {
    return (await readJson(at(this.root, objectFile(hash)))) as ContentObject;
  }

  async putObject(hash: string, obj: ContentObject): Promise<void> {
    if (!(await this.hasObject(hash))) await writeJson(at(this.root, objectFile(hash)), obj);
  }
}
