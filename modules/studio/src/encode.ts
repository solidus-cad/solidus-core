import { muxMp4, type Mp4Sample } from "./mp4.ts";
import { muxWebm, type WebmSample } from "./webm.ts";

/**
 * Video encoding of the films with WebCodecs: H.264 in MP4 (hand-written muxer) preferred, VP9 (or VP8) in WebM
 * otherwise. No dependency: the frames are 2D canvases of the output size, given in order.
 */

export type FilmContainer = "mp4" | "webm";

export interface CodecChoice {
  container: FilmContainer;
  /** WebCodecs codec string. */
  codec: string;
  bitrate: number;
}

export interface EncodedFilm {
  data: Uint8Array;
  mime: "video/mp4" | "video/webm";
  ext: ".mp4" | ".webm";
  codec: string;
  frames: number;
  /** Duration (s). */
  duration: number;
}

export interface EncoderOptions {
  width: number;
  height: number;
  fps: number;
  /** Bits per second (default: about 0.12 bit per pixel per frame, at least 4 Mb/s). */
  bitrate?: number;
  /** Seconds between key frames (default 2). */
  keyInterval?: number;
  /** Forces a container (tests, user choice). */
  prefer?: FilmContainer;
}

/** H.264 profiles tried in order: High 5.1 / 4.2 / 4.0, Main 4.0, Baseline 3.1. */
const AVC = ["avc1.640033", "avc1.64002A", "avc1.640028", "avc1.4D0028", "avc1.42E01F"];
const VP = ["vp09.00.41.08", "vp09.00.40.08", "vp8"];

export const canEncodeFilms = (): boolean => typeof VideoEncoder !== "undefined" && typeof VideoFrame !== "undefined";

export function defaultBitrate(width: number, height: number, fps: number): number {
  return Math.max(4_000_000, Math.round(width * height * fps * 0.12));
}

/** First configuration the browser can encode, or null. */
export async function pickCodec(o: EncoderOptions): Promise<CodecChoice | null> {
  if (!canEncodeFilms()) return null;
  const bitrate = o.bitrate ?? defaultBitrate(o.width, o.height, o.fps);
  const order: CodecChoice[] = [...AVC.map((codec) => ({ container: "mp4" as const, codec, bitrate })), ...VP.map((codec) => ({ container: "webm" as const, codec, bitrate }))];
  const list = o.prefer ? [...order.filter((c) => c.container === o.prefer), ...order.filter((c) => c.container !== o.prefer)] : order;
  for (const c of list) {
    try {
      const r = await VideoEncoder.isConfigSupported(config(c, o));
      if (r.supported) return c;
    } catch {
      /* invalid codec string for this browser */
    }
  }
  return null;
}

function config(c: CodecChoice, o: EncoderOptions): VideoEncoderConfig {
  return {
    codec: c.codec,
    width: o.width,
    height: o.height,
    bitrate: c.bitrate,
    framerate: o.fps,
    latencyMode: "quality",
    ...(c.container === "mp4" ? { avc: { format: "avc" } } : {}),
  } as VideoEncoderConfig;
}

interface Chunk {
  data: Uint8Array;
  key: boolean;
  timestamp: number;
}

/** Encoder of one film: `add` each frame in order, then `finish`. */
export class FilmEncoder {
  private chunks: Chunk[] = [];
  private description: Uint8Array | null = null;
  private error: Error | null = null;
  private count = 0;
  private readonly encoder: VideoEncoder;

  private constructor(
    readonly choice: CodecChoice,
    private readonly o: EncoderOptions,
  ) {
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        this.chunks.push({ data, key: chunk.type === "key", timestamp: chunk.timestamp });
        const d = meta?.decoderConfig?.description;
        if (d && !this.description) this.description = (ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d)).slice();
      },
      error: (e) => {
        this.error = e instanceof Error ? e : new Error(String(e));
      },
    });
    this.encoder.configure(config(choice, o));
  }

  /** Encoder for the options, or null when the browser cannot encode video. */
  static async create(o: EncoderOptions): Promise<FilmEncoder | null> {
    const c = await pickCodec(o);
    return c ? new FilmEncoder(c, o) : null;
  }

  get frames(): number {
    return this.count;
  }

  /** Encodes the next frame (the canvas is copied at once: it can be redrawn after the call). */
  async add(source: CanvasImageSource): Promise<void> {
    if (this.error) throw this.error;
    const us = 1_000_000 / this.o.fps;
    const frame = new VideoFrame(source, { timestamp: Math.round(this.count * us), duration: Math.round(us) });
    const keyEvery = Math.max(1, Math.round((this.o.keyInterval ?? 2) * this.o.fps));
    try {
      this.encoder.encode(frame, { keyFrame: this.count % keyEvery === 0 });
    } finally {
      frame.close();
    }
    this.count++;
    // Back-pressure: do not queue more than a few frames in the encoder.
    while (this.encoder.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 1));
  }

  async finish(): Promise<EncodedFilm> {
    await this.encoder.flush();
    this.encoder.close();
    if (this.error) throw this.error;
    const fps = this.o.fps;
    const duration = this.count / fps;
    if (this.choice.container === "mp4") {
      if (!this.description) throw new Error("the H.264 encoder gave no avcC description");
      // Timescale: 1000 units per frame keeps every frame time an integer.
      const timescale = fps * 1000;
      const samples: Mp4Sample[] = this.chunks.map((c) => ({ data: c.data, key: c.key, pts: Math.round((c.timestamp * timescale) / 1_000_000), duration: 1000 }));
      const data = muxMp4({ width: this.o.width, height: this.o.height, timescale, avcC: this.description }, samples);
      return { data, mime: "video/mp4", ext: ".mp4", codec: this.choice.codec, frames: this.count, duration };
    }
    const samples: WebmSample[] = this.chunks.map((c) => ({ data: c.data, key: c.key, timestamp: c.timestamp }));
    const data = muxWebm({ width: this.o.width, height: this.o.height, codecId: this.choice.codec === "vp8" ? "V_VP8" : "V_VP9", duration: duration * 1_000_000 }, samples);
    return { data, mime: "video/webm", ext: ".webm", codec: this.choice.codec, frames: this.count, duration };
  }

  cancel(): void {
    if (this.encoder.state !== "closed") this.encoder.close();
    this.chunks = [];
  }
}
