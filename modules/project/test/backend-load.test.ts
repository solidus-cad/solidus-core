import { describe, expect, it, vi } from "vitest";
import { strToU8 } from "fflate";

/**
 * Loading a local project of a thousand documents (relevé MCP 4L, entries 9 and 14): the reads are bounded in number
 * (an unbounded load made thousands of reads at once, which the desktop IPC failed: the project open before stayed in
 * place with 2 documents out of 1 031), and a change of project.json made outside the application is seen.
 */

const fsState = vi.hoisted(() => ({ files: new Map<string, Uint8Array>(), pending: 0, peak: 0, limit: 64 }));

vi.mock("@app/docfiles/fs.ts", () => {
  /** Like the IPC of the desktop: an operation fails when too many are under way. */
  const op = async <T>(fn: () => T): Promise<T> => {
    fsState.pending++;
    fsState.peak = Math.max(fsState.peak, fsState.pending);
    try {
      if (fsState.pending > fsState.limit) throw new Error("net::ERR_INSUFFICIENT_RESOURCES");
      await new Promise((r) => setTimeout(r, 0));
      return fn();
    } finally {
      fsState.pending--;
    }
  };
  return {
    docFs: {
      kind: "desktop",
      read: (p: string) =>
        op(() => {
          const d = fsState.files.get(p);
          if (!d) throw new Error(`not found: ${p}`);
          return d;
        }),
      write: (p: string, d: Uint8Array) => op(() => void fsState.files.set(p, d)),
      exists: (p: string) => op(() => fsState.files.has(p)),
    },
  };
});

const { LocalProjectBackend, FILE_CONCURRENCY } = await import("../src/ui/backend.ts");

const ROOT = "C:/4L/CAO";
const json = (v: unknown) => strToU8(JSON.stringify(v, null, 2));

function writeProject(n: number): void {
  const documents = Array.from({ length: n }, (_, i) => ({ id: `doc-${i}`, path: `R4-${i}.vpart`, kind: "part", name: `R4-${i}`, addedAt: "2026-12-26T10:00:00Z", addedBy: "gs" }));
  fsState.files.set(`${ROOT}/.cadycam/project.json`, json({ format: 1, id: "p4l", name: "4L GTL", createdAt: "", createdBy: "gs", members: [{ name: "gs", role: "owner" }], settings: {}, documents }));
  for (const d of documents) fsState.files.set(`${ROOT}/.cadycam/refs/${d.id}.json`, json({ format: 1, docId: d.id, branches: { main: { name: "main", head: null, fork: false, from: null, status: "active", createdAt: "", createdBy: "gs" } } }));
}

describe("local project of 1 032 documents", () => {
  it("loads every document with a bounded number of file operations at once", async () => {
    fsState.files.clear();
    writeProject(1032);
    const b = new LocalProjectBackend(ROOT);
    fsState.peak = 0;
    const s = await b.load();
    expect(s.project.documents).toHaveLength(1032);
    expect(Object.keys(s.refs)).toHaveLength(1032);
    expect(fsState.peak).toBeLessThanOrEqual(FILE_CONCURRENCY);
  });

  it("sees project.json changed outside the application, not its own writes", async () => {
    fsState.files.clear();
    writeProject(2);
    const b = new LocalProjectBackend(ROOT);
    expect(await b.changedOnDisk()).toBe(false); // never read: nothing to compare
    expect((await b.load()).project.documents).toHaveLength(2);
    expect(await b.changedOnDisk()).toBe(false);
    // A script adds 1 030 documents (writing project.json and the refs).
    writeProject(1032);
    expect(await b.changedOnDisk()).toBe(true);
    expect((await b.load()).project.documents).toHaveLength(1032);
    expect(await b.changedOnDisk()).toBe(false);
    // The application's own operation: not a change made outside.
    await b.run({ type: "settings", patch: { reservationDays: 3 } }, { user: "gs", now: "2026-12-27T10:00:00Z" }, []);
    expect(await b.changedOnDisk()).toBe(false);
  });
});
