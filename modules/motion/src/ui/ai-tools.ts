import { unwrap } from "solid-js/store";
import { createMotionStudy, newId, type Mate, type MotionEase, type MotionKey, type MotionStudy, type MotionTrack } from "@solidus-cad/sdk";
import type { AiToolOutcome, AiToolSpec } from "@app/host.ts";
import { asmLeaves, assemblyDoc, commitAsm, interferencesOf, occurrenceLabel, redrawAssembly, solvableAsm, ws } from "@app/workspace.ts";
import { getViewer } from "@app/store.ts";
import { bake, cameraAt, frameAt, frameCount, frameTime, isRelative, posed, restValue, trackKindsFor, type MotionFrame } from "./engine.ts";
import { mateLabel, showFrame } from "./session.ts";

/**
 * Motion tools for the AI assistants (chat of the AI tab, MCP server local or online): studies, tracks driving the
 * assembly constraints, simulation (frames solved one after the other) with collisions and captures.
 * Every change goes through the assembly history, as in the Motion workbench.
 */

type Args = Record<string, unknown>;
type Tool = { spec: AiToolSpec; run: (a: Args) => Promise<AiToolOutcome> };

class MotionToolError extends Error {}

const text = (v: unknown): AiToolOutcome => ({ content: [{ type: "text", text: JSON.stringify(v) }] });
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(unwrap(v))) as T;
const str = (description: string) => ({ type: "string", description });
const num = (description: string) => ({ type: "number", description });
const STUDY = str("Id ou nom de l'étude (défaut : la première)");

function requireAssembly() {
  if (!ws.asm) throw new MotionToolError("le document actif n'est pas un assemblage : utiliser open_document");
  return ws.asm;
}

/** Study designated by id or name (default: the displayed one, otherwise the first). */
function findStudy(key: unknown, create = false): MotionStudy {
  const a = requireAssembly();
  const list = a.motion ?? [];
  const k = typeof key === "string" ? key.trim() : "";
  const s = k ? list.find((x) => x.id === k || x.name === k) : (list.find((x) => x.id === ws.motion?.studyId) ?? list[0]);
  if (s) return s;
  if (k && !create) throw new MotionToolError(`étude introuvable : « ${k} » (voir motion_state)`);
  if (!create) throw new MotionToolError("aucune étude de mouvement : set_motion_study la crée");
  const created = createMotionStudy(k || `Étude ${list.length + 1}`);
  commitAsm((d) => void (d.motion = [...(d.motion ?? []), created]));
  return ws.asm!.motion!.find((x) => x.id === created.id)!;
}

function mutate(studyId: string, fn: (s: MotionStudy) => void): void {
  commitAsm((a) => {
    const s = a.motion?.find((x) => x.id === studyId);
    if (s) fn(s);
  });
}

const studyOf = (id: string) => ws.asm?.motion?.find((x) => x.id === id);

function trackSummary(tr: MotionTrack) {
  const m = ws.asm?.mates.find((x) => x.id === tr.mate);
  return {
    id: tr.id,
    mate: tr.mate,
    ...(m ? { mateLabel: mateLabel(m) } : { error: "contrainte supprimée" }),
    kind: tr.kind,
    unit: tr.kind === "rotary" ? "°" : "mm",
    keys: [...tr.keys].sort((a, b) => a.t - b.t),
    ...(tr.min !== undefined ? { min: tr.min } : {}),
    ...(tr.max !== undefined ? { max: tr.max } : {}),
    ...(tr.reverse ? { reverse: true } : {}),
    ...(tr.muted ? { muted: true } : {}),
  };
}

function studySummary(s: MotionStudy) {
  return {
    id: s.id,
    name: s.name,
    duration: s.duration,
    fps: s.fps,
    loop: s.loop,
    frames: frameCount(s),
    tracks: s.tracks.map(trackSummary),
    ...(s.camera?.length ? { cameraKeys: s.camera.length } : {}),
    ...(s.collisions?.enabled ? { collisions: s.collisions } : {}),
  };
}

function mateInfo(m: Mate) {
  const kinds = trackKindsFor(m);
  return {
    id: m.id,
    label: mateLabel(m),
    type: m.type,
    kinds,
    ...(isRelative(m) ? { relative: "valeur comptée depuis la position de départ (0 = position actuelle)" } : { rest: restValue(m) }),
  };
}

// --- Tools ---------------------------------------------------------------------------------------

const motionState: Tool = {
  spec: {
    name: "motion_state",
    description:
      "État du mouvement de l'assemblage actif : études (durée, cadence, pistes et clés) et contraintes pilotables (id, type, genres de piste " +
      "linear / rotary, valeur de départ). Pilotables : distance (linear, valeur en mm), angle (rotary, °), concentric ou axes coïncidents " +
      "(rotary : rotation de B autour de l'axe ; linear : glissement le long de l'axe ; valeurs relatives à la position de départ), parallel (linear).",
    input_schema: { type: "object", properties: { study: STUDY } },
  },
  async run(a) {
    const asm = requireAssembly();
    const studies = asm.motion ?? [];
    const k = typeof a.study === "string" ? a.study.trim() : "";
    return text({
      studies: studies.map((s) => (k ? s.id === k || s.name === k : true) ? studySummary(s) : { id: s.id, name: s.name }),
      drivableMates: asm.mates.filter((m) => !m.suppressed && !m.unresolved && trackKindsFor(m).length).map(mateInfo),
      ...(asm.mates.length === 0 ? { note: "aucune contrainte : poser d'abord des contraintes (add_mate), puis piloter l'une d'elles" } : {}),
    });
  },
};

const setMotionStudy: Tool = {
  spec: {
    name: "set_motion_study",
    description:
      "Crée ou modifie une étude de mouvement de l'assemblage actif : nom, durée (s), images par seconde, boucle, détection de collisions " +
      "(une image sur `collisionStep`). Sans étude existante (ou avec create = true), une nouvelle étude est créée.",
    input_schema: {
      type: "object",
      properties: {
        study: STUDY,
        create: { type: "boolean", description: "Nouvelle étude (nom = study ou name)" },
        name: str("Nouveau nom"),
        duration: num("Durée (s)"),
        fps: num("Images par seconde (1 à 120, défaut 30)"),
        loop: { type: "boolean" },
        collisions: { type: "boolean", description: "Détection de collisions pendant la simulation" },
        collisionStep: num("Une image vérifiée toutes les n (défaut 5)"),
      },
    },
  },
  async run(a) {
    requireAssembly();
    let s: MotionStudy;
    if (a.create === true) {
      const name = String(a.name ?? a.study ?? "").trim() || `Étude ${(ws.asm!.motion?.length ?? 0) + 1}`;
      const created = createMotionStudy(name);
      commitAsm((d) => void (d.motion = [...(d.motion ?? []), created]));
      s = studyOf(created.id)!;
    } else s = findStudy(a.study, true);
    if (a.duration !== undefined && !(typeof a.duration === "number" && a.duration > 0)) throw new MotionToolError("duration : nombre > 0");
    if (a.fps !== undefined && !(typeof a.fps === "number" && a.fps >= 1 && a.fps <= 120)) throw new MotionToolError("fps : 1 à 120");
    const id = s.id;
    if (a.name !== undefined || a.duration !== undefined || a.fps !== undefined || a.loop !== undefined || a.collisions !== undefined || a.collisionStep !== undefined)
      mutate(id, (x) => {
        if (typeof a.name === "string" && a.name.trim() && a.create !== true) x.name = a.name.trim();
        if (typeof a.duration === "number") {
          const k = a.duration / x.duration;
          // The keys keep their place relative to the duration when it changes.
          if (a.duration !== x.duration) for (const tr of x.tracks) for (const key of tr.keys) key.t = r3(Math.min(a.duration, key.t * (key.t >= x.duration - 1e-9 ? k : 1)));
          x.duration = a.duration;
        }
        if (typeof a.fps === "number") x.fps = Math.round(a.fps);
        if (typeof a.loop === "boolean") x.loop = a.loop;
        if (typeof a.collisions === "boolean" || typeof a.collisionStep === "number")
          x.collisions = { enabled: typeof a.collisions === "boolean" ? a.collisions : (x.collisions?.enabled ?? false), step: typeof a.collisionStep === "number" ? Math.max(1, Math.round(a.collisionStep)) : (x.collisions?.step ?? 5) };
      });
    return text({ study: studySummary(studyOf(id)!) });
  },
};

const EASES: MotionEase[] = ["linear", "ease", "step"];

function parseKeys(v: unknown, duration: number): MotionKey[] {
  if (!Array.isArray(v) || v.length === 0) throw new MotionToolError("keys : liste [{t, value, ease?}] d'au moins une clé");
  const keys = (v as Args[]).map((k, i) => {
    const t = Number(k.t);
    const value = Number(k.value);
    if (!Number.isFinite(t) || t < 0 || t > duration + 1e-9) throw new MotionToolError(`keys[${i}].t : temps entre 0 et ${duration} s`);
    if (!Number.isFinite(value)) throw new MotionToolError(`keys[${i}].value : nombre attendu`);
    const ease = k.ease === undefined ? undefined : String(k.ease);
    if (ease !== undefined && !EASES.includes(ease as MotionEase)) throw new MotionToolError(`keys[${i}].ease : ${EASES.join(", ")}`);
    return { t, value, ...(ease && ease !== "linear" ? { ease: ease as MotionEase } : {}) };
  });
  const sorted = keys.sort((a, b) => a.t - b.t);
  for (let i = 1; i < sorted.length; i++) if (sorted[i]!.t - sorted[i - 1]!.t < 1e-6) throw new MotionToolError(`deux clés au même instant (${sorted[i]!.t} s)`);
  return sorted;
}

const setMotionTrack: Tool = {
  spec: {
    name: "set_motion_track",
    description:
      "Pose (ou remplace) un moteur dans une étude : la contrainte `mate` (id de motion_state ou get_state) est pilotée par des clés temps (s) → valeur " +
      "(mm pour linear, ° pour rotary ; interpolation linear, ease ou step jusqu'à la clé suivante). Ex. rotation continue d'un tour en 4 s : " +
      "kind rotary, keys [{t:0, value:0}, {t:4, value:360}]. Butées min / max facultatives, reverse inverse le sens. " +
      "Une piste par contrainte et par genre ; l'étude est créée si besoin.",
    input_schema: {
      type: "object",
      properties: {
        study: STUDY,
        mate: str("Id de la contrainte pilotée"),
        kind: { type: "string", enum: ["linear", "rotary"], description: "Défaut : le premier genre accepté par la contrainte" },
        keys: {
          type: "array",
          description: "Clés {t (s), value (mm ou °), ease: linear | ease | step}",
          items: { type: "object", properties: { t: { type: "number" }, value: { type: "number" }, ease: { type: "string", enum: EASES } }, required: ["t", "value"] },
        },
        min: num("Butée basse"),
        max: num("Butée haute"),
        reverse: { type: "boolean" },
        muted: { type: "boolean", description: "Piste désactivée" },
      },
      required: ["mate", "keys"],
    },
  },
  async run(a) {
    const asm = requireAssembly();
    const m = asm.mates.find((x) => x.id === String(a.mate ?? "").trim());
    if (!m) throw new MotionToolError(`contrainte introuvable : « ${String(a.mate)} » (voir motion_state)`);
    const kinds = trackKindsFor(m);
    if (!kinds.length) throw new MotionToolError(`la contrainte ${m.type} n'est pas pilotable (distance, angle, concentric, axes coïncidents ou parallel)`);
    if (m.suppressed || m.unresolved) throw new MotionToolError("contrainte supprimée ou non résolue");
    const kind = (a.kind === undefined ? kinds[0] : String(a.kind)) as "linear" | "rotary";
    if (!kinds.includes(kind)) throw new MotionToolError(`${m.type} accepte : ${kinds.join(", ")}`);
    const s = findStudy(a.study, true);
    const keys = parseKeys(a.keys, s.duration);
    for (const k of ["min", "max"] as const) if (a[k] !== undefined && !Number.isFinite(a[k])) throw new MotionToolError(`${k} : nombre attendu`);
    const existing = s.tracks.find((x) => x.mate === m.id && x.kind === kind);
    const tr: MotionTrack = {
      id: existing?.id ?? newId(),
      mate: m.id,
      kind,
      keys,
      ...(typeof a.min === "number" ? { min: a.min } : {}),
      ...(typeof a.max === "number" ? { max: a.max } : {}),
      ...(a.reverse === true ? { reverse: true } : {}),
      ...(a.muted === true ? { muted: true } : {}),
    };
    mutate(s.id, (x) => {
      const i = x.tracks.findIndex((y) => y.id === tr.id);
      if (i >= 0) x.tracks[i] = tr;
      else x.tracks.push(tr);
    });
    const note = keys[keys.length - 1]!.t < s.duration - 1e-9 ? `la dernière clé est à ${keys[keys.length - 1]!.t} s : la valeur reste fixe jusqu'à la fin (${s.duration} s)` : undefined;
    return text({ study: s.id, track: trackSummary(tr), ...(note ? { note } : {}) });
  },
};

const deleteMotionTrack: Tool = {
  spec: {
    name: "delete_motion_track",
    description: "Retire une piste (moteur) d'une étude de mouvement.",
    input_schema: { type: "object", properties: { study: STUDY, track: str("Id de la piste") }, required: ["track"] },
  },
  async run(a) {
    const s = findStudy(a.study);
    const id = String(a.track ?? "").trim();
    if (!s.tracks.some((x) => x.id === id)) throw new MotionToolError(`piste introuvable : « ${id} »`);
    mutate(s.id, (x) => void (x.tracks = x.tracks.filter((y) => y.id !== id)));
    return text({ deleted: id, study: studySummary(studyOf(s.id)!) });
  },
};

/** Consecutive frame ranges (times, s) where `test` is true. */
function ranges(s: MotionStudy, frames: MotionFrame[], test: (f: MotionFrame, i: number) => boolean): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  frames.forEach((f, i) => {
    const on = test(f, i);
    if (on && start < 0) start = i;
    if ((!on || i === frames.length - 1) && start >= 0) {
      out.push([r3(frameTime(s, start)), r3(frameTime(s, on ? i : i - 1))]);
      start = -1;
    }
  });
  return out;
}

/** Position and rotation (Euler X then Y then Z, degrees, absolute) of a rigid matrix: same convention as insert_component. */
function decompose(m: number[]): { position: number[]; rotation: number[] } {
  const at = (r: number, c: number) => m[c * 4 + r]!;
  const ry = Math.asin(Math.max(-1, Math.min(1, -at(2, 0))));
  const big = Math.abs(Math.cos(ry)) > 1e-6;
  const rx = big ? Math.atan2(at(2, 1), at(2, 2)) : Math.atan2(-at(1, 2), at(1, 1));
  const rz = big ? Math.atan2(at(1, 0), at(0, 0)) : 0;
  return { position: [m[12]!, m[13]!, m[14]!].map(r3), rotation: [rx, ry, rz].map((v) => r3((v * 180) / Math.PI) + 0) };
}

const simulateMotion: Tool = {
  spec: {
    name: "simulate_motion",
    description:
      "Calcule une étude de mouvement image par image (les contraintes sont résolues à chaque image, les pièces non pilotées suivent) : " +
      "renvoie les intervalles de temps où une contrainte n'est pas satisfaite (mécanisme bloqué), où une butée est atteinte, les collisions " +
      "entre pièces (si demandé), et la position des occurrences à quelques instants (`samples`). `captureTimes` renvoie aussi des images de la vue à ces instants.",
    input_schema: {
      type: "object",
      properties: {
        study: STUDY,
        samples: num("Nombre d'instants régulièrement répartis où donner la position des pièces (0 à 20, défaut 5)"),
        collisions: { type: "boolean", description: "Vérifier les collisions (une image sur collisionStep de l'étude, défaut 5) ; plus long" },
        captureTimes: { type: "array", items: { type: "number" }, description: "Instants (s) à capturer en image (au plus 6)" },
        view: { type: "string", enum: ["iso", "front", "back", "top", "bottom", "left", "right"], description: "Vue des captures (défaut : vue actuelle)" },
      },
    },
  },
  async run(a) {
    requireAssembly();
    const s = clone(findStudy(a.study));
    if (!s.tracks.some((tr) => !tr.muted)) throw new MotionToolError("l'étude n'a aucune piste active : set_motion_track d'abord");
    const asm = solvableAsm()!;
    const frames = await bake(asm, s, { getAsm: assemblyDoc });
    if (!frames) throw new MotionToolError("calcul interrompu");
    const mateName = (id: string) => {
      const m = asm.mates.find((x) => x.id === id);
      return m ? `${id} (${mateLabel(m)})` : id;
    };
    const failingMates = [...new Set(frames.flatMap((f) => f.failing))];
    const out: Record<string, unknown> = {
      study: s.id,
      frames: frames.length,
      ok: frames.every((f) => f.failing.length === 0),
      ...(failingMates.length ? { blocked: ranges(s, frames, (f) => f.failing.length > 0), failingMates: failingMates.map(mateName) } : {}),
    };
    const limited = ranges(s, frames, (f) => f.overLimit.length > 0);
    if (limited.length) out.atLimit = limited;
    const n = typeof a.samples === "number" ? Math.max(0, Math.min(20, Math.round(a.samples))) : 5;
    if (n > 0) {
      const times = n === 1 ? [0] : Array.from({ length: n }, (_, i) => (s.duration * i) / (n - 1));
      out.samples = times.map((t) => {
        const f = frames[frameAt(s, t)]!;
        return {
          t: r3(t),
          ...(f.failing.length ? { failing: f.failing } : {}),
          components: asm.components.filter((c) => !c.fixed).map((c) => ({ name: c.name, ...decompose(f.pose[c.id]?.matrix ?? c.matrix) })),
        };
      });
    }
    if (a.collisions === true) {
      const step = Math.max(1, Math.round(s.collisions?.step ?? 5));
      const hits: { t: number; pairs: string[] }[] = [];
      for (let i = 0; i < frames.length; i += step) {
        const r = await interferencesOf(posed(asm, frames[i]!.pose));
        if (r.length) hits.push({ t: r3(frameTime(s, i)), pairs: r.map((x) => `${occurrenceLabel(x.a)} ↔ ${occurrenceLabel(x.b)}`) });
      }
      out.collisions = hits.length ? hits : "aucune";
    }
    const content: AiToolOutcome["content"] = [{ type: "text", text: JSON.stringify(out) }];
    const captures = Array.isArray(a.captureTimes) ? (a.captureTimes as unknown[]).filter((t): t is number => typeof t === "number" && Number.isFinite(t)).slice(0, 6) : [];
    const v = getViewer();
    if (captures.length && v) {
      if (a.view) v.setView(a.view as Parameters<typeof v.setView>[0], false);
      else v.fit();
      for (const t of captures) {
        const f = frames[frameAt(s, Math.max(0, Math.min(s.duration, t)))]!;
        v.setAssemblyMatrices(Object.fromEntries(asmLeaves(posed(asm, f.pose)).map((l) => [l.key, l.matrix])));
        const cam = cameraAt(s, t);
        if (cam && !a.view) v.setCameraState(cam);
        const url = v.snapshot(1024);
        content.push({ type: "text", text: `t = ${r3(t)} s` }, { type: "image", data: url.slice(url.indexOf(",") + 1), mimeType: "image/jpeg" });
      }
      // Back to what the user was looking at.
      if (ws.motion) showFrame();
      else redrawAssembly();
    }
    return { content, isError: !out.ok };
  },
};

export const motionAiTools: Tool[] = [motionState, setMotionStudy, setMotionTrack, deleteMotionTrack, simulateMotion];

/** Wraps a tool: its errors become a result readable by the model. */
export function safeRun(tool: Tool) {
  return async (a: Args): Promise<AiToolOutcome> => {
    try {
      return await tool.run(a ?? {});
    } catch (e) {
      return { content: [{ type: "text", text: `Erreur : ${(e as Error).message}` }], isError: true };
    }
  };
}
