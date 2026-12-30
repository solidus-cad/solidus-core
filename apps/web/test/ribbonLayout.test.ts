import { describe, expect, it } from "vitest";
import {
  addGroup,
  deleteGroup,
  hideItem,
  moveGroup,
  moveItem,
  parseStored,
  renameGroup,
  resolveLayout,
  showItem,
  targetToolId,
  toggleSize,
  toOverride,
  type BenchOverride,
  type DefaultGroup,
  type Resolved,
} from "../src/components/ribbonLayout.ts";

const DEFAULTS: DefaultGroup[] = [
  { id: "sketch", items: ["part.sketch"] },
  { id: "from-sketch", stacked: true, items: ["part.extrude", "part.revolve", "part.sweep"] },
  { id: "dress-up", stacked: true, items: ["part.fillet", "part.chamfer"] },
];

const ids = (r: Resolved) => r.groups.map((g) => `${g.id}:${g.items.map((i) => i.id).join(",")}`);
/** Saves then reloads, as after a restart. */
const reload = (ov: BenchOverride) => resolveLayout(DEFAULTS, parseStored(JSON.stringify({ v: 1, benches: { part: ov } })).part);

describe("ribbon layout", () => {
  const base = resolveLayout(DEFAULTS, null);

  it("is the default layout without override", () => {
    expect(base.customized).toBe(false);
    expect(ids(base)).toEqual(["sketch:part.sketch", "from-sketch:part.extrude,part.revolve,part.sweep", "dress-up:part.fillet,part.chamfer"]);
    expect(base.groups[1]!.items.every((i) => i.small && !i.isNew)).toBe(true);
    expect(base.groups[0]!.items[0]!.small).toBe(false);
  });

  it("round-trips the default layout unchanged", () => {
    expect(ids(reload(toOverride(base)))).toEqual(ids(base));
  });

  it("hides a tool and brings it back from the tray", () => {
    const r = reload(hideItem(base, "part.revolve"));
    expect(r.hidden).toEqual(["part.revolve"]);
    expect(ids(r)[1]).toBe("from-sketch:part.extrude,part.sweep");
    const back = reload(showItem(r, DEFAULTS, "part.revolve"));
    expect(back.hidden).toEqual([]);
    expect(ids(back)[1]).toBe("from-sketch:part.extrude,part.sweep,part.revolve");
  });

  it("moves a tool within its group and to another group", () => {
    const within = reload(moveItem(base, "part.sweep", "from-sketch", 0));
    expect(ids(within)[1]).toBe("from-sketch:part.sweep,part.extrude,part.revolve");
    // Index counted before the move: before "part.sweep" (index 2) → just before it.
    const forward = reload(moveItem(base, "part.extrude", "from-sketch", 2));
    expect(ids(forward)[1]).toBe("from-sketch:part.revolve,part.extrude,part.sweep");
    const across = reload(moveItem(base, "part.fillet", "sketch"));
    expect(ids(across)).toEqual(["sketch:part.sketch,part.fillet", "from-sketch:part.extrude,part.revolve,part.sweep", "dress-up:part.chamfer"]);
    // Moved into a large group: shown large (size of the group).
    expect(across.groups[0]!.items[1]!.small).toBe(false);
  });

  it("toggles a tool between large and small", () => {
    const r = reload(toggleSize(base, "part.extrude"));
    expect(r.groups[1]!.items[0]).toMatchObject({ id: "part.extrude", size: "large", small: false });
    const back = reload(toggleSize(r, "part.extrude"));
    expect(back.groups[1]!.items[0]).toMatchObject({ id: "part.extrude", small: true });
    expect(back.groups[1]!.items[0]!.size).toBeUndefined();
  });

  it("renames a group with a custom text, and back to the default name", () => {
    const r = reload(renameGroup(base, "dress-up", "Mes finitions"));
    expect(r.groups[2]).toMatchObject({ id: "dress-up", label: "Mes finitions", custom: true });
    const back = reload(renameGroup(r, "dress-up", "  "));
    expect(back.groups[2]!.custom).toBe(false);
    expect(back.groups[2]!.label).toBeUndefined();
  });

  it("creates, reorders and deletes (empty) groups", () => {
    const { ov, id } = addGroup(base, "Favoris", "sketch", "u1");
    expect(id).toBe("u1");
    let r = reload(ov);
    expect(r.groups.map((g) => g.id)).toEqual(["sketch", "u1", "from-sketch", "dress-up"]);
    expect(r.groups[1]).toMatchObject({ label: "Favoris", custom: true, builtin: false, items: [] });
    r = reload(moveItem(r, "part.extrude", "u1"));
    expect(ids(r)[1]).toBe("u1:part.extrude");
    // Not empty: not deleted.
    expect(ids(reload(deleteGroup(r, "u1")))[1]).toBe("u1:part.extrude");
    r = reload(moveGroup(r, "u1", -1));
    expect(r.groups[0]!.id).toBe("u1");
    expect(reload(moveGroup(r, "u1", -1)).groups[0]!.id).toBe("u1");
    r = reload(moveItem(r, "part.extrude", "from-sketch", 0));
    r = reload(deleteGroup(r, "u1"));
    expect(r.groups.map((g) => g.id)).toEqual(["sketch", "from-sketch", "dress-up"]);
  });

  it("shows a tool new in an update in its default group, marked new until the next edit", () => {
    const saved = toOverride(reload(moveItem(base, "part.sweep", "from-sketch", 0)));
    const updated: DefaultGroup[] = [DEFAULTS[0]!, { ...DEFAULTS[1]!, items: ["part.extrude", "part.loft", "part.revolve", "part.sweep"] }, DEFAULTS[2]!];
    const r = resolveLayout(updated, saved);
    expect(ids(r)[1]).toBe("from-sketch:part.sweep,part.extrude,part.loft,part.revolve");
    expect(r.groups[1]!.items.find((i) => i.id === "part.loft")!.isNew).toBe(true);
    expect(r.groups[1]!.items.filter((i) => i.isNew)).toHaveLength(1);
    // Next edit: no longer new.
    const next = resolveLayout(updated, hideItem(r, "part.chamfer"));
    expect(next.groups.flatMap((g) => g.items).some((i) => i.isNew)).toBe(false);
  });

  it("recreates a new default group at its place for a new tool", () => {
    const saved = toOverride(base);
    const updated: DefaultGroup[] = [...DEFAULTS.slice(0, 2), { id: "pattern", stacked: true, items: ["part.linearPattern"] }, DEFAULTS[2]!];
    const r = resolveLayout(updated, saved);
    expect(r.groups.map((g) => g.id)).toEqual(["sketch", "from-sketch", "pattern", "dress-up"]);
    expect(r.groups[2]!.items[0]).toMatchObject({ id: "part.linearPattern", isNew: true, small: true });
  });

  it("drops silently the tools and default groups that no longer exist", () => {
    const saved = toOverride(reload(hideItem(base, "part.chamfer")));
    saved.groups[1]!.items.push({ id: "part.removed" });
    saved.hidden.push("part.gone");
    saved.groups.push({ id: "old-group", items: [{ id: "part.removed2" }] });
    const r = resolveLayout(DEFAULTS, saved);
    expect(ids(r)).toEqual(["sketch:part.sketch", "from-sketch:part.extrude,part.revolve,part.sweep", "dress-up:part.fillet"]);
    expect(r.hidden).toEqual(["part.chamfer"]);
  });

  it("keeps a fixed group with its own controls and no tools", () => {
    const defs: DefaultGroup[] = [...DEFAULTS, { id: "config", items: [], fixed: true }];
    const r = resolveLayout(defs, toOverride(base));
    expect(r.groups.map((g) => g.id)).toContain("config");
    expect(resolveLayout(defs, deleteGroup(resolveLayout(defs, null), "config")).groups.map((g) => g.id)).toContain("config");
  });

  it("resets: no override gives the default layout back", () => {
    const custom = reload(hideItem(base, "part.extrude"));
    expect(custom.customized).toBe(true);
    expect(ids(resolveLayout(DEFAULTS, null))).toEqual(ids(base));
  });

  it("reveals a hidden tool for a guided tour", () => {
    const r = reload(hideItem(base, "part.extrude"));
    const shown = resolveLayout(DEFAULTS, toOverride(r), ["part.extrude"]);
    expect(ids(shown)[1]).toBe("from-sketch:part.extrude,part.revolve,part.sweep");
    expect(shown.hidden).toEqual([]);
    expect(targetToolId('.ribbon-btn[data-cmd="part.extrude"]')).toBe("part.extrude");
    expect(targetToolId('.ribbon-btn[data-action="sketch.rect"]')).toBe("sketch.rect");
    expect(targetToolId(".property-panel")).toBeNull();
  });

  it("ignores unreadable or older stored layouts", () => {
    expect(parseStored("{")).toEqual({});
    expect(parseStored(JSON.stringify({ v: 0, benches: { part: { hidden: [], groups: [] } } }))).toEqual({});
    expect(parseStored(null)).toEqual({});
  });
});
