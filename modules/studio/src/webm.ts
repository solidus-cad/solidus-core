/**
 * Minimal WebM muxer (Matroska subset) for one VP9 / VP8 video track: EBML header, Segment with Info, Tracks and
 * Clusters of SimpleBlocks (a new cluster at each key frame). Used when the browser cannot encode H.264.
 */

export interface WebmSample {
  data: Uint8Array;
  key: boolean;
  /** Presentation time (µs). */
  timestamp: number;
}

export interface WebmTrack {
  width: number;
  height: number;
  /** "V_VP9" or "V_VP8". */
  codecId: string;
  /** Total duration (µs). */
  duration: number;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Element id bytes (ids carry their own length marker). */
function idBytes(id: number): Uint8Array {
  const out: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v & 0xff);
  return Uint8Array.from(out);
}

/** Size as an 8-byte EBML variable integer. */
function sizeBytes(n: number): Uint8Array {
  const out = new Uint8Array(8);
  out[0] = 0x01;
  let v = n;
  for (let i = 7; i >= 1; i--) {
    out[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  return out;
}

export function el(id: number, ...body: Uint8Array[]): Uint8Array {
  const b = concat(body);
  return concat([idBytes(id), sizeBytes(b.length), b]);
}

function uint(id: number, v: number): Uint8Array {
  const bytes: number[] = [];
  let x = v;
  do {
    bytes.unshift(x & 0xff);
    x = Math.floor(x / 256);
  } while (x > 0);
  return el(id, Uint8Array.from(bytes));
}

const str = (id: number, s: string): Uint8Array => el(id, new TextEncoder().encode(s));

function float(id: number, v: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v);
  return el(id, b);
}

function simpleBlock(s: WebmSample, rel: number): Uint8Array {
  const head = new Uint8Array(4);
  head[0] = 0x81; // track 1
  new DataView(head.buffer).setInt16(1, rel);
  head[3] = s.key ? 0x80 : 0;
  return el(0xa3, head, s.data);
}

export function muxWebm(track: WebmTrack, samples: WebmSample[]): Uint8Array {
  const header = el(0x1a45dfa3, uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8), str(0x4282, "webm"), uint(0x4287, 4), uint(0x4285, 2));
  const info = el(0x1549a966, uint(0x2ad7b1, 1_000_000), str(0x4d80, "cadycam"), str(0x5741, "cadycam"), float(0x4489, track.duration / 1000));
  const video = el(0xe0, uint(0xb0, track.width), uint(0xba, track.height));
  const tracks = el(0x1654ae6b, el(0xae, uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 1), uint(0x9c, 0), str(0x86, track.codecId), video));
  const clusters: Uint8Array[] = [];
  let blocks: Uint8Array[] = [];
  let base = 0;
  const flush = () => {
    if (blocks.length) clusters.push(el(0x1f43b675, uint(0xe7, base), ...blocks));
    blocks = [];
  };
  for (const s of samples) {
    const ms = Math.round(s.timestamp / 1000);
    if (blocks.length === 0 || s.key || ms - base > 32000) {
      flush();
      base = ms;
    }
    blocks.push(simpleBlock(s, ms - base));
  }
  flush();
  return concat([header, el(0x18538067, info, tracks, ...clusters)]);
}
