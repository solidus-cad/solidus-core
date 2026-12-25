import { afterEach, describe, expect, it, vi } from "vitest";
import type { KernelClient, PartDocument, RecomputeResult } from "@solidus-cad/sdk";

vi.mock("@solidus-cad/kernel-wasm", () => ({ NativeKernelClient: class {}, NativeKernelEngine: class {}, tauriExchange: () => undefined, WasmKernelClient: class {} }));
vi.mock("@solidus-cad/sketch", () => ({ SketchSolver: { create: async () => ({}) } }));
vi.mock("@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url", () => ({ default: "" }));
vi.mock("../src/desktop.ts", () => ({ invokeDesktop: async () => undefined, isDesktop: false }));

const { createMeshKernels, laneCount } = await import("../src/kernel.ts");

/** Kernel whose recomputes end when the test says so. */
function fakeKernel(name: string, log: string[]) {
  const running: { id: string; done: () => void }[] = [];
  const client = {
    ready: Promise.resolve(),
    disposed: false,
    recompute(doc: PartDocument) {
      log.push(`${name}:${doc.id}`);
      return new Promise<RecomputeResult>((resolve) => running.push({ id: doc.id!, done: () => resolve({ ms: 0, rebuilt: 1 } as RecomputeResult) }));
    },
    dispose() {
      this.disposed = true;
    },
  };
  return { client: client as unknown as KernelClient & { disposed: boolean }, running };
}

const doc = (id: string, width = 1) => ({ id, features: [{ width }] }) as unknown as PartDocument;
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("mesh kernels", () => {
  afterEach(() => vi.useRealTimers());

  it("uses about half the cores, between 1 and 4 lanes", () => {
    expect(laneCount(1)).toBe(1);
    expect(laneCount(4)).toBe(2);
    expect(laneCount(32)).toBe(4);
  });

  it("computes several parts at a time, starting lanes only when parts wait", async () => {
    const log: string[] = [];
    const main = fakeKernel("main", log);
    const extras: ReturnType<typeof fakeKernel>[] = [];
    const pool = createMeshKernels(main.client, 3, (lane) => {
      const k = fakeKernel(`lane${lane}`, log);
      extras.push(k);
      return k.client;
    });
    const a = pool.recompute(doc("a"), undefined, 0);
    expect(extras).toHaveLength(0); // one part: the main kernel alone
    void pool.recompute(doc("b"), undefined, 0);
    void pool.recompute(doc("c"), undefined, 0);
    void pool.recompute(doc("d"), undefined, 0);
    expect(log).toEqual(["main:a", "lane1:b", "lane2:c"]); // 3 lanes, d waits
    main.running[0]!.done();
    await a;
    await flush();
    expect(log).toEqual(["main:a", "lane1:b", "lane2:c", "main:d"]);
  });

  it("runs the waiting parts by priority, and merges a part requested again while it waits", async () => {
    const log: string[] = [];
    const main = fakeKernel("main", log);
    const pool = createMeshKernels(main.client, 1);
    const first = pool.recompute(doc("busy"), undefined, 0);
    const late = pool.recompute(doc("hidden"), undefined, 1_000_000);
    const old = pool.recompute(doc("x", 1), undefined, 5);
    const big = pool.recompute(doc("big"), undefined, -12);
    const again = pool.recompute(doc("x", 2), undefined, 5);
    main.running[0]!.done();
    await first;
    await flush();
    expect(log.at(-1)).toBe("main:big");
    main.running[1]!.done();
    await big;
    await flush();
    expect(log.at(-1)).toBe("main:x");
    expect(main.running[2]!.id).toBe("x");
    main.running[2]!.done();
    // Both requests of x are answered by the one recompute of its latest content.
    await expect(old).resolves.toBeDefined();
    await expect(again).resolves.toBeDefined();
    await flush();
    expect(log.at(-1)).toBe("main:hidden");
    main.running[3]!.done();
    await late;
    expect(log.filter((l) => l === "main:x")).toHaveLength(1);
  });

  it("stops an extra lane after a while without work, never the main kernel", async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const main = fakeKernel("main", log);
    let extra: ReturnType<typeof fakeKernel> | undefined;
    const pool = createMeshKernels(main.client, 2, (lane) => (extra = fakeKernel(`lane${lane}`, log)).client);
    void pool.recompute(doc("a"), undefined, 0);
    void pool.recompute(doc("b"), undefined, 0);
    main.running[0]!.done();
    extra!.running[0]!.done();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(extra!.client.disposed).toBe(true);
    expect((main.client as unknown as { disposed: boolean }).disposed).toBe(false);
    // Started again when needed.
    void pool.recompute(doc("c"), undefined, 0);
    void pool.recompute(doc("d"), undefined, 0);
    expect(log.slice(-2)).toEqual(["main:c", "lane1:d"]);
  });

  it("keeps working on the main kernel when an extra lane cannot start", () => {
    const log: string[] = [];
    const main = fakeKernel("main", log);
    const pool = createMeshKernels(main.client, 3, () => {
      throw new Error("no worker");
    });
    void pool.recompute(doc("a"), undefined, 0);
    void pool.recompute(doc("b"), undefined, 0);
    expect(log).toEqual(["main:a"]);
    main.running[0]!.done();
  });
});
