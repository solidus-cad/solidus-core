/**
 * Minimal MP4 muxer (ISO BMFF) for one H.264 video track: ftyp, moov (sample tables), mdat. The `moov` is written
 * before the data ("fast start"), the samples in one chunk. Input: the length-prefixed (AVCC) chunks of a WebCodecs
 * VideoEncoder and its `decoderConfig.description` (avcC record).
 */

export interface Mp4VideoTrack {
  width: number;
  height: number;
  /** Units per second of the sample times. */
  timescale: number;
  /** avcC record (AVCDecoderConfigurationRecord). */
  avcC: Uint8Array;
}

export interface Mp4Sample {
  /** Sample data (AVCC: NAL units prefixed by their length). */
  data: Uint8Array;
  key: boolean;
  /** Presentation time (timescale units). */
  pts: number;
  /** Duration (timescale units). */
  duration: number;
}

const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

class Bytes {
  private parts: number[] = [];
  u8(v: number) {
    this.parts.push(v & 0xff);
    return this;
  }
  u16(v: number) {
    return this.u8(v >>> 8).u8(v);
  }
  u32(v: number) {
    return this.u16(Math.floor(v / 0x10000) & 0xffff).u16(v & 0xffff);
  }
  i32(v: number) {
    return this.u32(v < 0 ? v + 0x100000000 : v);
  }
  str(s: string) {
    for (const c of ascii(s)) this.u8(c);
    return this;
  }
  zeros(n: number) {
    for (let i = 0; i < n; i++) this.u8(0);
    return this;
  }
  done(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function box(type: string, ...children: Uint8Array[]): Uint8Array {
  const body = concat(children);
  return concat([new Bytes().u32(body.length + 8).str(type).done(), body]);
}

function fullBox(type: string, version: number, flags: number, ...children: Uint8Array[]): Uint8Array {
  return box(type, new Bytes().u8(version).u8(flags >>> 16).u16(flags & 0xffff).done(), ...children);
}

/** Unity matrix of mvhd / tkhd. */
const MATRIX = (() => {
  const b = new Bytes();
  for (const v of [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]) b.u32(v);
  return b.done();
})();

const MOVIE_TIMESCALE = 1000;

function moov(track: Mp4VideoTrack, samples: Mp4Sample[], dataOffset: number): Uint8Array {
  const duration = samples.reduce((s, x) => s + x.duration, 0);
  const movieDuration = Math.round((duration * MOVIE_TIMESCALE) / track.timescale);

  const mvhd = fullBox(
    "mvhd",
    0,
    0,
    new Bytes().u32(0).u32(0).u32(MOVIE_TIMESCALE).u32(movieDuration).u32(0x10000).u16(0x100).zeros(10).done(),
    MATRIX,
    new Bytes().zeros(24).u32(2).done(),
  );
  const tkhd = fullBox(
    "tkhd",
    0,
    3,
    new Bytes().u32(0).u32(0).u32(1).u32(0).u32(movieDuration).zeros(8).u16(0).u16(0).u16(0).u16(0).done(),
    MATRIX,
    new Bytes().u32(track.width * 0x10000).u32(track.height * 0x10000).done(),
  );
  const mdhd = fullBox("mdhd", 0, 0, new Bytes().u32(0).u32(0).u32(track.timescale).u32(duration).u16(0x55c4).u16(0).done());
  const hdlr = fullBox("hdlr", 0, 0, new Bytes().u32(0).str("vide").zeros(12).str("VideoHandler").u8(0).done());
  const vmhd = fullBox("vmhd", 0, 1, new Bytes().zeros(8).done());
  const dinf = box("dinf", fullBox("dref", 0, 0, new Bytes().u32(1).done(), fullBox("url ", 0, 1)));

  const avc1 = box(
    "avc1",
    new Bytes()
      .zeros(6)
      .u16(1)
      .zeros(16)
      .u16(track.width)
      .u16(track.height)
      .u32(0x480000)
      .u32(0x480000)
      .u32(0)
      .u16(1)
      .zeros(32)
      .u16(0x18)
      .u16(0xffff)
      .done(),
    box("avcC", track.avcC),
  );
  const stsd = fullBox("stsd", 0, 0, new Bytes().u32(1).done(), avc1);

  // Decoding times: samples in decode order, one after the other.
  const sttsRuns: [number, number][] = [];
  for (const s of samples) {
    const last = sttsRuns[sttsRuns.length - 1];
    if (last && last[1] === s.duration) last[0]++;
    else sttsRuns.push([1, s.duration]);
  }
  const stts = new Bytes().u32(sttsRuns.length);
  for (const [n, d] of sttsRuns) stts.u32(n).u32(d);

  // Composition offsets when presentation and decoding orders differ (B-frames).
  let dts = 0;
  const offsets = samples.map((s) => {
    const o = s.pts - dts;
    dts += s.duration;
    return o;
  });
  const needCtts = offsets.some((o) => o !== 0);
  const tables: Uint8Array[] = [stsd, fullBox("stts", 0, 0, stts.done())];
  if (needCtts) {
    const runs: [number, number][] = [];
    for (const o of offsets) {
      const last = runs[runs.length - 1];
      if (last && last[1] === o) last[0]++;
      else runs.push([1, o]);
    }
    const b = new Bytes().u32(runs.length);
    for (const [n, o] of runs) b.u32(n).i32(o);
    tables.push(fullBox("ctts", 1, 0, b.done()));
  }
  if (!samples.every((s) => s.key)) {
    const keys = samples.flatMap((s, i) => (s.key ? [i + 1] : []));
    const b = new Bytes().u32(keys.length);
    for (const k of keys) b.u32(k);
    tables.push(fullBox("stss", 0, 0, b.done()));
  }
  tables.push(fullBox("stsc", 0, 0, new Bytes().u32(1).u32(1).u32(samples.length).u32(1).done()));
  const stsz = new Bytes().u32(0).u32(samples.length);
  for (const s of samples) stsz.u32(s.data.length);
  tables.push(fullBox("stsz", 0, 0, stsz.done()));
  tables.push(fullBox("stco", 0, 0, new Bytes().u32(1).u32(dataOffset).done()));

  const minf = box("minf", vmhd, dinf, box("stbl", ...tables));
  const mdia = box("mdia", mdhd, hdlr, minf);
  return box("moov", mvhd, box("trak", tkhd, mdia));
}

/** MP4 file of a video track. */
export function muxMp4(track: Mp4VideoTrack, samples: Mp4Sample[]): Uint8Array {
  const ftyp = box("ftyp", new Bytes().str("isom").u32(0x200).str("isom").str("iso2").str("avc1").str("mp41").done());
  const dataSize = samples.reduce((s, x) => s + x.data.length, 0);
  if (dataSize + 8 > 0xffffffff) throw new Error("video larger than 4 GB");
  // The sample table size does not depend on the offset: measured once, then written with the real offset.
  const moovSize = moov(track, samples, 0).length;
  const offset = ftyp.length + moovSize + 8;
  const head = new Bytes().u32(dataSize + 8).str("mdat").done();
  return concat([ftyp, moov(track, samples, offset), head, ...samples.map((s) => s.data)]);
}

/** Boxes of an MP4 buffer (type, start, size, children of container boxes): checks and tests. */
export interface Mp4Box {
  type: string;
  start: number;
  size: number;
  children?: Mp4Box[];
}

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "dinf", "stbl"]);

export function readBoxes(buf: Uint8Array, start = 0, end = buf.length): Mp4Box[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out: Mp4Box[] = [];
  let at = start;
  while (at + 8 <= end) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...buf.subarray(at + 4, at + 8));
    if (size < 8 || at + size > end) throw new Error(`bad box ${type} at ${at}`);
    const b: Mp4Box = { type, start: at, size };
    if (CONTAINERS.has(type)) b.children = readBoxes(buf, at + 8, at + size);
    out.push(b);
    at += size;
  }
  return out;
}

/** First box at a path ("moov/trak/mdia/minf/stbl/stsz"). */
export function findBox(boxes: Mp4Box[], path: string): Mp4Box | undefined {
  const [head, ...rest] = path.split("/");
  const b = boxes.find((x) => x.type === head);
  if (!b || rest.length === 0) return b;
  return b.children ? findBox(b.children, rest.join("/")) : undefined;
}
