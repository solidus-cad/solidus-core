// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import {
  DEFAULT_NAMING_TEMPLATE,
  DEFAULT_PREFIXES,
  DEFAULT_RESERVATION_DAYS,
  MEMBER_ROLES,
  PROJECT_FORMAT,
  ProjectError,
  type Actor,
  type DocKind,
  type MemberRole,
  type NamingSettings,
  type Project,
  type ProjectDocument,
  type ProjectSettings,
} from "./types.ts";
import { normalizeForge } from "./forge-settings.ts";
import { normalizeBadgeDefs } from "./badges.ts";

/**
 * Project file (`.cadycam/project.json`): name, local members, settings and the documents with their path. Every
 * function returns a NEW project; the input is left unchanged.
 */

export function newProject(id: string, name: string, actor: Actor): Project {
  return {
    format: PROJECT_FORMAT,
    id,
    name: name.trim() || "Project",
    createdAt: actor.now,
    createdBy: actor.user,
    members: [{ name: actor.user, role: "owner", since: actor.now }],
    settings: { reservationDays: DEFAULT_RESERVATION_DAYS, decision: "owner", reviewers: 1 },
    documents: [],
  };
}

/** Project read from its file: checked, completed with the defaults of later fields. */
export function readProject(raw: unknown): Project {
  const p = raw as Partial<Project> | null;
  if (!p || typeof p !== "object" || typeof p.id !== "string" || typeof p.format !== "number" || p.format > PROJECT_FORMAT || !Array.isArray(p.documents)) throw new ProjectError("bad-format", "project.json");
  return {
    format: p.format,
    id: p.id,
    name: String(p.name ?? ""),
    createdAt: String(p.createdAt ?? ""),
    createdBy: String(p.createdBy ?? ""),
    // "admin" (written by hand, or by an early build) is the maintainer of the server.
    members: Array.isArray(p.members) ? p.members.map((m) => ((m.role as string) === "admin" ? { ...m, role: "maintainer" as const } : m)) : [],
    settings: { reservationDays: DEFAULT_RESERVATION_DAYS, decision: "owner", reviewers: 1, ...p.settings },
    documents: p.documents.map((d) => {
      if (!d || typeof d !== "object" || typeof d.id !== "string" || !validDocId(d.id) || !validDocPath(d.path)) throw new ProjectError("bad-format", "project.json");
      return d;
    }),
    ...(p.counters && typeof p.counters === "object" ? { counters: Object.fromEntries(Object.entries(p.counters).filter(([, n]) => Number.isInteger(n) && n >= 0)) } : {}),
  };
}

/**
 * Path of a document in the project: relative, inside the folder, not in `.cadycam/`. A project file comes from others
 * (git, server): a path such as `../x.vpart` would make every member write outside the project folder.
 */
export function validDocPath(path: unknown): path is string {
  if (typeof path !== "string" || !path || path.length > 400) return false;
  const p = path.replace(/\\/g, "/");
  if (p.includes("\0") || p.startsWith("/") || /^[A-Za-z]:/.test(p)) return false;
  const segs = p.split("/");
  return segs[0]!.toLowerCase() !== ".cadycam" && segs[0] !== ".git" && segs.every((s) => s !== "" && s !== "." && s !== "..");
}

/** Same path, whatever the case and the separators (Windows, macOS). */
export const samePath = (a: string, b: string): boolean => a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();

export const documentOf = (p: Project, id: string): ProjectDocument | undefined => p.documents.find((d) => d.id === id);
export const documentAt = (p: Project, path: string): ProjectDocument | undefined => p.documents.find((d) => samePath(d.path, path));

/** Identifier usable in a file name (`refs/<id>.json`): letters, digits, `-` and `_`. */
export const validDocId = (id: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(id);

export function addDocument(p: Project, doc: { id: string; path: string; kind: DocKind; name: string }, actor: Actor): Project {
  if (!validDocId(doc.id)) throw new ProjectError("bad-format", doc.id);
  if (!validDocPath(doc.path)) throw new ProjectError("bad-format", doc.path);
  if (documentOf(p, doc.id)) throw new ProjectError("duplicate-document", doc.id);
  if (documentAt(p, doc.path)) throw new ProjectError("duplicate-path", doc.path);
  const entry: ProjectDocument = { id: doc.id, path: doc.path.replace(/\\/g, "/"), kind: doc.kind, name: doc.name, addedAt: actor.now, addedBy: actor.user };
  return touchMember({ ...p, documents: [...p.documents, entry] }, actor);
}

/** The working file of a document moved or was renamed (its versions and branches stay). */
export function moveDocument(p: Project, id: string, path: string, name?: string): Project {
  if (!documentOf(p, id)) throw new ProjectError("unknown-document", id);
  if (!validDocPath(path)) throw new ProjectError("bad-format", path);
  const other = documentAt(p, path);
  if (other && other.id !== id) throw new ProjectError("duplicate-path", path);
  return { ...p, documents: p.documents.map((d) => (d.id === id ? { ...d, path: path.replace(/\\/g, "/"), ...(name ? { name } : {}) } : d)) };
}

/** Removed from the project (its versions stay in `.cadycam/`, unreachable from the list). */
export function removeDocument(p: Project, id: string): Project {
  if (!documentOf(p, id)) throw new ProjectError("unknown-document", id);
  return { ...p, documents: p.documents.filter((d) => d.id !== id) };
}

export const isOwner = (p: Project, user: string): boolean => p.members.some((m) => m.name === user && m.role === "owner");

/** Owner or maintainer ("admin"): project settings, naming, decisions on change requests, moderation. */
export const isManager = (p: Project, user: string): boolean => p.members.some((m) => m.name === user && (m.role === "owner" || m.role === "maintainer"));

export const roleOf = (p: Project, user: string): MemberRole | null => p.members.find((m) => m.name === user)?.role ?? null;

/** Someone who publishes or reserves becomes a member (contributor) of a local project. */
export function touchMember(p: Project, actor: Actor): Project {
  if (!actor.user || p.members.some((m) => m.name === actor.user)) return p;
  return { ...p, members: [...p.members, { name: actor.user, role: "contributor", since: actor.now }] };
}

/** Only an owner adds, promotes (maintainer), demotes or removes a member; a maintainer cannot change an owner. */
export function setMember(p: Project, name: string, role: MemberRole | null, actor: Actor): Project {
  if (!isOwner(p, actor.user)) throw new ProjectError("forbidden", name);
  if (role !== null && !MEMBER_ROLES.includes(role)) throw new ProjectError("bad-format", role);
  const others = p.members.filter((m) => m.name !== name);
  if (role === null) {
    if (!others.some((m) => m.role === "owner")) throw new ProjectError("forbidden", name);
    return { ...p, members: others };
  }
  const was = p.members.find((m) => m.name === name);
  if (was?.role === "owner" && role !== "owner" && !others.some((m) => m.role === "owner")) throw new ProjectError("forbidden", name);
  return { ...p, members: was ? p.members.map((m) => (m.name === name ? { ...m, role } : m)) : [...p.members, { name, role, since: actor.now }] };
}

export function updateSettings(p: Project, patch: Partial<ProjectSettings>, actor: Actor): Project {
  if (!isManager(p, actor.user)) throw new ProjectError("forbidden", "settings");
  const s = { ...p.settings, ...patch };
  if (patch.naming) s.naming = normalizeNaming(patch.naming);
  if (patch.forge) s.forge = normalizeForge(patch.forge);
  if (patch.badges !== undefined) s.badges = normalizeBadgeDefs(patch.badges);
  s.reservationDays = Math.max(1, Math.round(Number(s.reservationDays) || 1));
  s.reviewers = Math.max(1, Math.round(Number(s.reviewers) || 1));
  return { ...p, settings: s };
}

/** Naming settings checked: a template of at most 200 characters, prefixes of letters and digits. */
export function normalizeNaming(n: Partial<NamingSettings>): NamingSettings {
  const prefixes: Record<string, string> = { ...DEFAULT_PREFIXES };
  for (const [k, v] of Object.entries(n.prefixes ?? {})) if (/^[A-Za-z0-9_-]{1,40}$/.test(k) && typeof v === "string" && /^[A-Za-z0-9_-]{0,8}$/.test(v)) prefixes[k] = v;
  const template = typeof n.template === "string" && n.template.trim() ? n.template.trim().slice(0, 200) : DEFAULT_NAMING_TEMPLATE;
  const code = typeof n.code === "string" ? n.code.trim().slice(0, 40) : "";
  return { enabled: n.enabled === true, template, prefixes, renameFile: n.renameFile === true, ...(code ? { code } : {}) };
}
