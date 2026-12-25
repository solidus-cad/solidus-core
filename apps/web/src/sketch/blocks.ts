import { createSignal } from "solid-js";
import { unwrap } from "solid-js/store";
import type { SkBlock, SkBlockInstance, SketchData } from "@solidus-cad/sdk";
import {
  blockFromFile,
  blockToFile,
  createBlock,
  deleteBlock,
  explodeInstance,
  importBlock,
  insertBlock,
  instanceOf,
  instancePose,
  placeInstance,
  redefineBlock,
  setInstanceProfile,
  type BlockError,
} from "@solidus-cad/sketch";
import { t, type TKey } from "../i18n.ts";
import { saveBlob } from "../files.ts";
import { message, session, setSession, sketch, sketchOp, type PickPoint } from "./session.ts";

/**
 * Sketch blocks in the editor: make a block from the selection, insert, redefine, explode, files.
 * Picking an insertion point is a short mode of its own (the active tool stays the selection).
 */

type BlockPick = { mode: "create" | "redefine"; ids: string[]; block?: string } | { mode: "insert"; block: string };

const [picking, setPicking] = createSignal<BlockPick | null>(null);
/** An insertion point is being picked: the next click in the view goes to `blockPick`. */
export const blockPicking = picking;

const ERRORS: Record<BlockError, TKey> = {
  empty: "sk.blk.e.empty",
  origin: "sk.blk.e.origin",
  projected: "sk.blk.e.projected",
  instance: "sk.blk.e.instance",
};

const copy = (s: SketchData): SketchData => JSON.parse(JSON.stringify(unwrap(s))) as SketchData;

function selected(): string[] {
  return session.selection.filter((id) => sketch()?.geometry.some((g) => g.id === id));
}

/** "Block" button: the selection will make a block, its insertion point is clicked next. */
export function startCreateBlock(): void {
  const ids = selected();
  if (ids.length === 0) return message(t("sk.blk.e.empty"));
  setPicking({ mode: "create", ids });
  message(t("sk.blk.hintBase"));
}

export function startRedefineBlock(block: string): void {
  const ids = selected();
  if (ids.length === 0) return message(t("sk.blk.e.empty"));
  setPicking({ mode: "redefine", ids, block });
  message(t("sk.blk.hintBase"));
}

export function startInsertBlock(block: string): void {
  setPicking({ mode: "insert", block });
  message(t("sk.blk.hintInsert"));
}

export function cancelBlockPick(): void {
  if (!picking()) return;
  setPicking(null);
  message("");
}

function nextName(s: SketchData): string {
  const names = new Set((s.blocks ?? []).map((b) => b.name));
  let n = (s.blocks?.length ?? 0) + 1;
  while (names.has(`${t("sk.blk.name")} ${n}`)) n++;
  return `${t("sk.blk.name")} ${n}`;
}

/** Click in the view while picking: insertion point of the new block, or position of the new instance. */
export function blockPick(p: PickPoint): void {
  const pk = picking();
  const sk = sketch();
  if (!pk || !sk) return;
  setPicking(null);
  const at = { x: p.x, y: p.y };
  if (pk.mode === "insert") {
    sketchOp((s) => void insertBlock(s, pk.block, at));
    return message("");
  }
  // Tried on a copy first: an invalid selection leaves no history entry.
  const trial = copy(sk);
  const r = pk.mode === "create" ? createBlock(trial, pk.ids, { name: nextName(trial), base: at }) : redefineBlock(trial, pk.block!, pk.ids, at);
  if (!r || "error" in r) return message(r ? t(ERRORS[r.error]) : "");
  if (pk.mode === "create") sketchOp((s) => void createBlock(s, pk.ids, { name: nextName(s), base: at }));
  else sketchOp((s) => void redefineBlock(s, pk.block!, pk.ids, at));
  setSession("selection", []);
  message("");
}

export function renameBlock(block: string, name: string): void {
  if (!name.trim()) return;
  sketchOp((s) => {
    const b = s.blocks?.find((x) => x.id === block);
    if (b) b.name = name.trim();
  });
}

export function removeBlock(block: string): void {
  sketchOp((s) => deleteBlock(s, block));
}

/** Instance of the selected entities (the first one found). */
export function selectedInstance(): SkBlockInstance | undefined {
  const sk = sketch();
  if (!sk?.instances?.length) return undefined;
  for (const id of session.selection) {
    const i = instanceOf(sk, id);
    if (i && sk.geometry.some((g) => g.id === id && g.instance === i.id)) return i;
  }
  return undefined;
}

export function instancePoseOf(inst: SkBlockInstance) {
  return instancePose(sketch()!, inst);
}

export function setInstance(inst: string, pose: { angle?: number; scale?: number }): void {
  sketchOp((s) => void placeInstance(s, inst, pose));
}

export function setInstanceProfileOf(inst: string, profile: boolean): void {
  sketchOp((s) => setInstanceProfile(s, inst, profile));
}

export function explode(inst: string): void {
  sketchOp((s) => void explodeInstance(s, inst));
  setSession("selection", []);
}

export async function exportBlock(b: SkBlock): Promise<void> {
  try {
    await saveBlob(new TextEncoder().encode(blockToFile(unwrap(b))), `${b.name}.cadyblock`, "application/json", ".cadyblock");
  } catch {
    // cancelled
  }
}

export async function importBlockFile(file: File): Promise<void> {
  const b = blockFromFile(await file.text());
  if (!b) return message(t("sk.blk.e.file"));
  sketchOp((s) => void importBlock(s, b));
}
