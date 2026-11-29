import { createSignal } from "solid-js";
import { saveBlob } from "./files.ts";
import { getViewer, setMessage } from "./store.ts";
import { t } from "./i18n.ts";

/**
 * Screen recording from the status bar: the window (or screen) chosen by the user through
 * getDisplayMedia, otherwise the 3D view canvas alone (webviews without screen capture).
 * MP4 (H.264) when the engine can encode it, WebM otherwise.
 */

const MIMES = ["video/mp4;codecs=avc1.640028", "video/mp4;codecs=avc1.42E01E", "video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"];

export const canRecord = typeof window !== "undefined" && typeof MediaRecorder !== "undefined";

const [recording, setRecording] = createSignal(false);
const [elapsed, setElapsed] = createSignal(0);
export { recording, elapsed };

let recorder: MediaRecorder | undefined;
let stream: MediaStream | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let pump: ReturnType<typeof setInterval> | undefined;

async function captureStream(): Promise<MediaStream> {
  const md = navigator.mediaDevices as MediaDevices | undefined;
  if (md?.getDisplayMedia) {
    try {
      return await md.getDisplayMedia({
        video: { frameRate: 30 },
        audio: false,
        // Chromium: propose this tab/window first.
        preferCurrentTab: true,
        selfBrowserSurface: "include",
      } as DisplayMediaStreamOptions);
    } catch (e) {
      // Cancelled by the user: nothing to record.
      if ((e as DOMException).name === "NotAllowedError" || (e as DOMException).name === "AbortError") throw e;
    }
  }
  // Fallback: the 3D view alone, copied at 30 fps into a 2D canvas (even size, required by H.264).
  const viewer = getViewer();
  const gl = document.querySelector<HTMLCanvasElement>(".split-cell.active .canvas-host canvas");
  const out = document.createElement("canvas");
  if (!viewer || !gl || !out.captureStream) throw new Error("no capture");
  out.width = Math.max(2, gl.width & ~1);
  out.height = Math.max(2, gl.height & ~1);
  const ctx = out.getContext("2d")!;
  // The WebGL canvas is transparent: the background gradient of the view is CSS.
  const draw = () => {
    const css = getComputedStyle(document.documentElement);
    const grad = ctx.createLinearGradient(0, 0, 0, out.height);
    grad.addColorStop(0, css.getPropertyValue("--viewport-top").trim() || "#fff");
    grad.addColorStop(1, css.getPropertyValue("--viewport-bottom").trim() || "#fff");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, out.width, out.height);
    viewer.drawTo(ctx);
  };
  draw();
  pump = setInterval(draw, 1000 / 30);
  return out.captureStream(30);
}

export async function startRecording(): Promise<void> {
  if (recording() || !canRecord) return;
  try {
    stream = await captureStream();
  } catch (e) {
    const name = (e as DOMException).name;
    if (name !== "NotAllowedError" && name !== "AbortError") setMessage(t("rec.fail"));
    return;
  }
  const mime = MIMES.find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
  const chunks: Blob[] = [];
  recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 8_000_000 });
  recorder.ondataavailable = (ev) => ev.data.size > 0 && chunks.push(ev.data);
  recorder.onstop = () => void finish(chunks, recorder?.mimeType || mime || "video/webm");
  // The user stops the share from the browser / system banner.
  stream.getVideoTracks()[0]?.addEventListener("ended", stopRecording);
  recorder.start(1000);
  const t0 = Date.now();
  setElapsed(0);
  timer = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 500);
  setRecording(true);
}

export function stopRecording(): void {
  if (!recording()) return;
  clearInterval(timer);
  clearInterval(pump);
  if (recorder?.state !== "inactive") recorder?.stop();
  stream?.getTracks().forEach((tr) => tr.stop());
  stream = undefined;
  setRecording(false);
}

export const toggleRecording = () => (recording() ? stopRecording() : void startRecording());

async function finish(chunks: Blob[], mime: string): Promise<void> {
  recorder = undefined;
  if (chunks.length === 0) return setMessage(t("rec.fail"));
  const mp4 = mime.startsWith("video/mp4");
  const type = mp4 ? "video/mp4" : "video/webm";
  const ext = mp4 ? ".mp4" : ".webm";
  const blob = new Blob(chunks, { type });
  const d = new Date();
  const p = (v: number) => String(v).padStart(2, "0");
  const name = `solidus-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${ext}`;
  try {
    await saveBlob(new Uint8Array(await blob.arrayBuffer()), name, type, ext);
    setMessage(t("rec.saved").replace("{name}", name));
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") setMessage(t("rec.fail"));
  }
}

export const fmtElapsed = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
