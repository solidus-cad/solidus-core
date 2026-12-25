import { createSignal, Show } from "solid-js";
import { t } from "../i18n.ts";
import { STEP_RECOGNITION_FEATURE, stepRecognizer } from "../host.ts";
import { explainLocked, hasFeature } from "../license.ts";

/**
 * Warning shown before a STEP file is imported (File › Import, or a file dropped on the window): the file becomes
 * one part, with all its bodies merged, and that part has no file of its own yet. When an assembly is active,
 * it also offers to insert the part into that assembly.
 * When a module provides the recognition (host.ts `registerStepRecognizer`), a switch rebuilds the parts as native
 * features (longer); it is locked without the right, and its last position is kept.
 * "Don't show again" remembers the button the user picked, separately with and without an active assembly.
 */

export type StepChoice = "open" | "insert";
/** Answer of the dialog: what to do with the parts, and whether to rebuild them as features. */
export interface StepAnswer {
  choice: StepChoice;
  recognize: boolean;
}

const KEY = "cad.stepImport";
type Remembered = { open?: true; asm?: StepChoice; recognize?: boolean };

function remembered(): Remembered {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return v && typeof v === "object" ? (v as Remembered) : {};
  } catch {
    return {};
  }
}

function store(r: Remembered): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(r));
  } catch {
    // storage unavailable: the warning shows again next time
  }
}

function remember(inAssembly: boolean, choice: StepChoice): void {
  const r = remembered();
  if (inAssembly) r.asm = choice;
  else r.open = true;
  store(r);
}

/** Recognition available here and allowed by the license. */
const recognitionOn = () => !!stepRecognizer() && hasFeature(STEP_RECOGNITION_FEATURE);
const answerOf = (choice: StepChoice, recognize: boolean): StepAnswer => ({ choice, recognize: recognize && recognitionOn() });

type Request = { count: number; inAssembly: boolean; resolve: (c: StepAnswer | null) => void };
const [request, setRequest] = createSignal<Request | null>(null);

/**
 * Asks what to do with `count` STEP files: "open" (one part tab per file), "insert" (also inserted into the
 * active assembly) or null (cancel), and whether to rebuild them as features. Resolves right away when the user has
 * ticked "Don't show again" (with the last position of the switch).
 */
export function askStepImport(count: number, inAssembly: boolean): Promise<StepAnswer | null> {
  const r = remembered();
  if (inAssembly && r.asm) return Promise.resolve(answerOf(r.asm, !!r.recognize));
  if (!inAssembly && r.open) return Promise.resolve(answerOf("open", !!r.recognize));
  request()?.resolve(null);
  return new Promise((resolve) => setRequest({ count, inAssembly, resolve }));
}

export function StepImportDialog() {
  const [hide, setHide] = createSignal(false);
  const [recognize, setRecognize] = createSignal(false);
  const answer = (choice: StepChoice | null) => {
    const r = request();
    if (!r) return;
    if (choice && hide()) remember(r.inAssembly, choice);
    if (choice) store({ ...remembered(), recognize: recognize() });
    setHide(false);
    setRequest(null);
    r.resolve(choice ? answerOf(choice, recognize()) : null);
  };
  const locked = () => !hasFeature(STEP_RECOGNITION_FEATURE);
  const toggle = (on: boolean, input: HTMLInputElement) => {
    if (on && locked()) {
      input.checked = false;
      void explainLocked(STEP_RECOGNITION_FEATURE, () => setRecognize(true));
      return;
    }
    setRecognize(on);
  };
  return (
    <Show when={request()}>
      {(r) => {
        setRecognize(!!remembered().recognize && recognitionOn());
        return (
        <div class="dialog-backdrop" onClick={() => answer(null)}>
          <div
            class="dialog step-import-dialog"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") answer(null);
            }}
          >
            <h2>{r().count > 1 ? t("stepImp.titleN").replace("{n}", String(r().count)) : t("stepImp.title")}</h2>
            <ul class="step-import-notes">
              <li>{t("stepImp.onePart")}</li>
              <li>{t("stepImp.copy")}</li>
              <li>{r().inAssembly ? t("stepImp.saveAsm") : t("stepImp.save")}</li>
            </ul>
            <Show when={stepRecognizer()}>
              <label class="step-import-recognize" classList={{ locked: locked() }} title={locked() ? t("tools.premium") : undefined}>
                <input type="checkbox" role="switch" checked={recognize()} onChange={(e) => toggle(e.currentTarget.checked, e.currentTarget)} />
                <span>
                  <strong>
                    {t("stepImp.recognize")}
                    <Show when={locked()}> 🔒</Show>
                  </strong>
                  <small>{t("stepImp.recognizeHint")}</small>
                </span>
              </label>
            </Show>
            <label class="check">
              <input type="checkbox" checked={hide()} onChange={(e) => setHide(e.currentTarget.checked)} />
              <span>{t("stepImp.dontShow")}</span>
            </label>
            <div class="dialog-actions">
              <button class="btn" onClick={() => answer(null)}>
                {t("ws.cancel")}
              </button>
              <Show
                when={r().inAssembly}
                fallback={
                  <button class="btn primary" ref={(el) => queueMicrotask(() => el.focus())} onClick={() => answer("open")}>
                    {t("stepImp.open")}
                  </button>
                }
              >
                <button class="btn" onClick={() => answer("open")}>
                  {t("stepImp.openOnly")}
                </button>
                <button class="btn primary" ref={(el) => queueMicrotask(() => el.focus())} onClick={() => answer("insert")}>
                  {t("stepImp.insert")}
                </button>
              </Show>
            </div>
          </div>
        </div>
        );
      }}
    </Show>
  );
}
