// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
import type { ProjectGraph } from "./graph.ts";
import { documentOf } from "./project.ts";
import { headOf, isAncestor, newVersion } from "./versions.ts";
import { MAIN, type Branch, type ContentObject, type DecisionRule, type DocRefs, type Project, type Proposal, type RequestVote, type Version } from "./types.ts";

/**
 * Change requests (L7, rule "owner"): a fork proposed with a message, accepted or rejected by the owner or a maintainer
 * (ops "branch-status", "accept", "reject" of applyOp). This file only reads: the list of the Projet panel, a summary
 * of what changed, the merge version to publish, and the occurrences of one part frozen on different versions.
 */

export type ChangeRequestState = "pending" | "accepted" | "rejected";

export interface ChangeRequest {
  docId: string;
  docName: string;
  branch: string;
  state: ChangeRequestState;
  author: string;
  message: string;
  at: string;
  head: string | null;
  proposal: Proposal | null;
  /** Main moved since the branch was made (pending only): accepting needs "accept anyway". */
  mainMoved: boolean;
  /** 👍 / 👎 of the members, by name. */
  votes: Record<string, RequestVote>;
  /** Members whose vote was cast on an earlier version of the proposal (updated or changed since): still counted. */
  earlierVotes: string[];
}

/** Change requests of the project, pending first, then the newest. */
export function changeRequests(project: Project, refs: Record<string, DocRefs>, get: (id: string) => Version | undefined): ChangeRequest[] {
  const out: ChangeRequest[] = [];
  for (const r of Object.values(refs)) {
    const doc = documentOf(project, r.docId);
    if (!doc) continue;
    for (const b of Object.values(r.branches) as Branch[]) {
      if (b.name === MAIN || b.status === "active") continue;
      // A branch closed by its author without any proposal is not a request.
      if (!b.proposal && b.status !== "proposed") continue;
      const state: ChangeRequestState = b.status === "proposed" ? "pending" : b.status === "merged" ? "accepted" : "rejected";
      const main = headOf(r, MAIN);
      out.push({
        docId: r.docId,
        docName: doc.name,
        branch: b.name,
        state,
        author: b.proposal?.by ?? b.createdBy,
        message: b.proposal?.message ?? "",
        at: b.proposal?.decidedAt ?? b.proposal?.at ?? b.createdAt,
        head: b.head,
        proposal: b.proposal ?? null,
        mainMoved: state === "pending" && !!main && !!b.head && !isAncestor(get, main, b.head),
        votes: b.proposal?.votes ?? {},
        earlierVotes: b.head ? votedOnEarlier(b.proposal?.votes ?? {}, b.head, get) : [],
      });
    }
  }
  const rank = { pending: 0, accepted: 1, rejected: 1 } as const;
  return out.sort((a, b) => rank[a.state] - rank[b.state] || b.at.localeCompare(a.at) || a.branch.localeCompare(b.branch));
}

export interface RequestTally {
  rule: DecisionRule;
  up: string[];
  down: string[];
  /** 👍 needed before the request is ready (0 with the rule "owner": a manager decides alone). */
  needed: number;
  /** Enough 👍 for the rule: a manager is invited to accept. */
  ready: boolean;
}

/**
 * Votes of a change request against the rule of the project: "owner" (a manager decides, votes are advice), "review"
 * (N 👍 of reviewers, no 👎 of a manager), "vote" (a majority of the members other than the author).
 */
export function tallyOf(project: Project, r: Pick<ChangeRequest, "author" | "votes">): RequestTally {
  const entries = Object.entries(r.votes ?? {}).filter(([who]) => who !== r.author);
  const up = entries.filter(([, v]) => v.vote === "up").map(([w]) => w).sort();
  const down = entries.filter(([, v]) => v.vote === "down").map(([w]) => w).sort();
  const rule = project.settings.decision ?? "owner";
  const managers = new Set(project.members.filter((m) => m.role === "owner" || m.role === "maintainer").map((m) => m.name));
  if (rule === "vote") {
    const voters = new Set([...project.members.map((m) => m.name), ...up, ...down]);
    voters.delete(r.author);
    const needed = Math.floor(Math.max(1, voters.size) / 2) + 1;
    return { rule, up, down, needed, ready: up.length >= needed && up.length > down.length };
  }
  if (rule === "review") {
    const needed = Math.max(1, project.settings.reviewers || 1);
    return { rule, up, down, needed, ready: up.length >= needed && !down.some((w) => managers.has(w)) };
  }
  return { rule: "owner", up, down, needed: 0, ready: true };
}

/**
 * May `user` update this request with the official version (« Update the proposal »): pending, main moved, by its
 * author or a manager (`manager`: owner or maintainer).
 */
export const canUpdate = (r: Pick<ChangeRequest, "state" | "mainMoved" | "head" | "author">, user: string, manager: boolean): boolean =>
  r.state === "pending" && r.mainMoved && !!r.head && (r.author === user || manager);

/**
 * Votes cast on an earlier version of the proposal than its head `head`: the head the vote names when it names one,
 * else (votes recorded before the head was kept with them) a vote older than the date of the head version.
 */
export function votedOnEarlier(votes: Record<string, RequestVote>, head: string, get: (id: string) => Version | undefined): string[] {
  const at = get(head)?.at;
  return Object.entries(votes)
    .filter(([, v]) => (v.head ? v.head !== head : !!at && v.at < at))
    .map(([who]) => who)
    .sort();
}

/**
 * Version that brings a proposal up to date with main (« Update the proposal »): published on the branch with the
 * merged content `content` (hash), parents [head of the branch, head of main]. Main is then an ancestor of the branch:
 * the normal accept takes it.
 */
export function updateVersion(refs: DocRefs, branch: string, content: string, get: (id: string) => Version | undefined, author: string, at: string, message: string): Promise<Version> | null {
  const b = refs.branches[branch];
  const main = headOf(refs, MAIN);
  const head = b?.head ? get(b.head) : undefined;
  if (!b || branch === MAIN || !main || !head) return null;
  return newVersion({ docId: refs.docId, content, parents: [head.id, main], author, message, at, branch, ext: head.ext });
}

/** Version that takes a proposed branch into main: content of its head, parents [head of main, head of the branch]. */
export function mergeVersion(refs: DocRefs, branch: string, get: (id: string) => Version | undefined, author: string, at: string, message: string): Promise<Version> | null {
  const b = refs.branches[branch];
  const main = headOf(refs, MAIN);
  const head = b?.head ? get(b.head) : undefined;
  if (!b || !main || !head) return null;
  return newVersion({ docId: refs.docId, content: head.content, parents: [main, head.id], author, message, at, branch: MAIN, ext: head.ext });
}

export interface ContentDiff {
  added: string[];
  removed: string[];
  changed: string[];
  /** Parameters (global variables) whose value changed, added or removed. */
  params: string[];
}

type Entry = { id?: unknown; name?: unknown; type?: unknown; value?: unknown; expr?: unknown };
const listOf = (v: unknown): Entry[] => (Array.isArray(v) ? (v as Entry[]) : []);

/** Readable name of an item: its name, else its type, else its id. */
const labelOf = (it: Entry, id: string): string => (typeof it.name === "string" && it.name.trim() ? it.name : typeof it.type === "string" ? `${it.type} (${id})` : id);
/** Value of a parameter, short (expression or value). */
const valueOf = (raw: string | undefined): string => {
  if (raw === undefined) return "—";
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === "object") {
      const o = v as Entry;
      const x = o.expr ?? o.value;
      return typeof x === "string" || typeof x === "number" ? String(x) : raw.slice(0, 20);
    }
    return String(v);
  } catch {
    return raw.slice(0, 20);
  }
};

const short = (v: unknown): string => (v === undefined ? "—" : typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : "…");
function paramsOf(raw: string | undefined): Record<string, unknown> {
  try {
    const p = raw ? (JSON.parse(raw) as { params?: unknown }).params : undefined;
    return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function keyed(files: Record<string, unknown>): { items: Map<string, string>; labels: Map<string, string>; params: Map<string, string> } {
  const items = new Map<string, string>();
  const labels = new Map<string, string>();
  const params = new Map<string, string>();
  for (const json of Object.values(files)) {
    const j = (json ?? {}) as Record<string, unknown>;
    for (const field of ["features", "components", "constraints", "mates", "views", "operations"]) {
      for (const it of listOf(j[field])) {
        const id = typeof it.id === "string" ? it.id : null;
        if (id) {
          items.set(`${field}:${id}`, JSON.stringify(it));
          labels.set(`${field}:${id}`, labelOf(it, id));
        }
      }
    }
    for (const field of ["parameters", "variables", "params"]) {
      const v = j[field];
      if (Array.isArray(v)) for (const p of v as Entry[]) (typeof p.name === "string" ? params.set(p.name, JSON.stringify(p)) : null);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) params.set(k, JSON.stringify(x));
    }
  }
  return { items, labels, params };
}

/**
 * What changed between two contents, by id (features, components, constraints…) and by parameter name; cheap, read
 * from the JSON files of the versions.
 */
export function diffContent(a: ContentObject | null, b: ContentObject): ContentDiff {
  const x = keyed(a?.files ?? {});
  const y = keyed(b.files);
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [k, v] of y.items) {
    const w = x.items.get(k);
    if (w === undefined) added.push(k);
    else if (w !== v) changed.push(k);
  }
  for (const k of x.items.keys()) if (!y.items.has(k)) removed.push(k);
  const params: string[] = [];
  for (const k of [...new Set([...x.params.keys(), ...y.params.keys()])].sort()) if (x.params.get(k) !== y.params.get(k)) params.push(`${k} ${valueOf(x.params.get(k))} → ${valueOf(y.params.get(k))}`);
  const label = (k: string) => y.labels.get(k) ?? x.labels.get(k) ?? k.slice(k.indexOf(":") + 1);
  // A changed item: its values that changed, in words (« Bride (radius 30 → 40) »), three at most.
  const detail = (k: string) => {
    const pa = paramsOf(x.items.get(k));
    const pb = paramsOf(y.items.get(k));
    const keys = [...new Set([...Object.keys(pa), ...Object.keys(pb)])].filter((n) => JSON.stringify(pa[n]) !== JSON.stringify(pb[n]));
    if (!keys.length) return label(k);
    const shown = keys.slice(0, 3).map((n) => `${n} ${short(pa[n])} → ${short(pb[n])}`);
    return `${label(k)} (${shown.join(", ")}${keys.length > 3 ? ", …" : ""})`;
  };
  return { added: added.map(label), removed: removed.map(label), changed: changed.map(detail), params };
}

export interface MixedVersions {
  /** Top assembly (a product: placed in no other assembly). */
  root: string;
  docId: string;
  /** Versions seen in that product: frozen version ids, "main" for an occurrence that follows, "branch:<name>". */
  versions: string[];
}

/**
 * One part placed on different versions in the same product (frozen on two versions, or frozen and followed): shown
 * as a warning in the graph and the panel.
 */
export function mixedVersions(g: ProjectGraph): MixedVersions[] {
  const occ = g.edges.filter((e) => e.kind === "occurrence");
  const targets = new Set(occ.map((e) => e.to));
  const roots = [...new Set(occ.map((e) => e.from))].filter((f) => !targets.has(f));
  const out: MixedVersions[] = [];
  for (const root of roots) {
    const seen = new Map<string, Set<string>>();
    const visited = new Set<string>();
    const stack = [root];
    while (stack.length) {
      const n = stack.pop()!;
      if (visited.has(n)) continue;
      visited.add(n);
      for (const e of occ) {
        if (e.from !== n) continue;
        const tag = e.frozen ?? (e.branch ? `branch:${e.branch}` : MAIN);
        seen.set(e.to, (seen.get(e.to) ?? new Set()).add(tag));
        stack.push(e.to);
      }
    }
    for (const [to, set] of seen) if (set.size > 1) out.push({ root: root.replace(/^doc:/, ""), docId: to.replace(/^doc:/, ""), versions: [...set].sort() });
  }
  return out;
}
