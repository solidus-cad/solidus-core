import { describe, expect, it } from "vitest";
import { findBox, muxMp4, readBoxes } from "../src/mp4.ts";
import { muxWebm } from "../src/webm.ts";

const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset).getUint32(at);
const avcC = Uint8Array.from([1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x28, 1, 0, 4, 0x68, 0xee, 0x3c, 0x80]);

function samples(n: number, keyEvery = 3) {
  return Array.from({ length: n }, (_, i) => ({ data: Uint8Array.from({ length: 10 + i }, (_, k) => (i * 7 + k) & 0xff), key: i % keyEvery === 0, pts: i * 1000, duration: 1000 }));
}

describe("MP4 muxer", () => {
  const ss = samples(7);
  const mp4 = muxMp4({ width: 1920, height: 1080, timescale: 30000, avcC }, ss);
  const boxes = readBoxes(mp4);

  it("writes ftyp, moov and mdat, moov first", () => {
    expect(boxes.map((b) => b.type)).toEqual(["ftyp", "moov", "mdat"]);
    expect(boxes.reduce((s, b) => s + b.size, 0)).toBe(mp4.length);
    expect(String.fromCharCode(...mp4.subarray(8, 12))).toBe("isom");
  });

  it("has the video track and its sample tables", () => {
    for (const p of ["moov/mvhd", "moov/trak/tkhd", "moov/trak/mdia/mdhd", "moov/trak/mdia/hdlr", "moov/trak/mdia/minf/vmhd", "moov/trak/mdia/minf/dinf/dref", "moov/trak/mdia/minf/stbl/stsd", "moov/trak/mdia/minf/stbl/stts", "moov/trak/mdia/minf/stbl/stss", "moov/trak/mdia/minf/stbl/stsc", "moov/trak/mdia/minf/stbl/stsz", "moov/trak/mdia/minf/stbl/stco"])
      expect(findBox(boxes, p), p).toBeDefined();
    expect(findBox(boxes, "moov/trak/mdia/minf/stbl/ctts")).toBeUndefined();
    const stsd = findBox(boxes, "moov/trak/mdia/minf/stbl/stsd")!;
    // stsd: header 8 + version/flags 4 + count 4, then the avc1 entry.
    const avc1 = stsd.start + 16;
    expect(String.fromCharCode(...mp4.subarray(avc1 + 4, avc1 + 8))).toBe("avc1");
    expect(new DataView(mp4.buffer).getUint16(avc1 + 8 + 24)).toBe(1920);
    expect(new DataView(mp4.buffer).getUint16(avc1 + 8 + 26)).toBe(1080);
    const avcCAt = avc1 + 8 + 78;
    expect(String.fromCharCode(...mp4.subarray(avcCAt + 4, avcCAt + 8))).toBe("avcC");
    expect([...mp4.subarray(avcCAt + 8, avcCAt + 8 + avcC.length)]).toEqual([...avcC]);
    const tkhd = findBox(boxes, "moov/trak/tkhd")!;
    expect(u32(mp4, tkhd.start + tkhd.size - 8) / 65536).toBe(1920);
    const mdhd = findBox(boxes, "moov/trak/mdia/mdhd")!;
    expect(u32(mp4, mdhd.start + 20)).toBe(30000);
    expect(u32(mp4, mdhd.start + 24)).toBe(7000);
  });

  it("indexes the samples into mdat", () => {
    const stbl = "moov/trak/mdia/minf/stbl/";
    const stsz = findBox(boxes, stbl + "stsz")!;
    expect(u32(mp4, stsz.start + 16)).toBe(7);
    const sizes = Array.from({ length: 7 }, (_, i) => u32(mp4, stsz.start + 20 + 4 * i));
    expect(sizes).toEqual(ss.map((s) => s.data.length));
    const stco = findBox(boxes, stbl + "stco")!;
    const offset = u32(mp4, stco.start + 16);
    const mdat = findBox(boxes, "mdat")!;
    expect(offset).toBe(mdat.start + 8);
    let at = offset;
    for (const s of ss) {
      expect([...mp4.subarray(at, at + s.data.length)]).toEqual([...s.data]);
      at += s.data.length;
    }
    const stss = findBox(boxes, stbl + "stss")!;
    expect(u32(mp4, stss.start + 12)).toBe(3);
    expect([u32(mp4, stss.start + 16), u32(mp4, stss.start + 20), u32(mp4, stss.start + 24)]).toEqual([1, 4, 7]);
    const stts = findBox(boxes, stbl + "stts")!;
    expect([u32(mp4, stts.start + 12), u32(mp4, stts.start + 16), u32(mp4, stts.start + 20)]).toEqual([1, 7, 1000]);
  });

  it("writes composition offsets when frames are reordered", () => {
    const re = samples(3, 1).map((s, i) => ({ ...s, pts: [0, 2000, 1000][i]! }));
    const b = readBoxes(muxMp4({ width: 64, height: 64, timescale: 1000, avcC }, re));
    expect(findBox(b, "moov/trak/mdia/minf/stbl/ctts")).toBeDefined();
    expect(findBox(b, "moov/trak/mdia/minf/stbl/stss")).toBeUndefined();
  });
});

describe("WebM muxer", () => {
  it("writes the EBML header, segment and clusters", () => {
    const ss = Array.from({ length: 5 }, (_, i) => ({ data: Uint8Array.of(i, i, i), key: i % 2 === 0, timestamp: i * 33333 }));
    const w = muxWebm({ width: 640, height: 360, codecId: "V_VP9", duration: 166665 }, ss);
    expect([...w.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    const text = new TextDecoder("latin1").decode(w);
    expect(text).toContain("webm");
    expect(text).toContain("V_VP9");
    // Three clusters (one per key frame), five SimpleBlocks.
    let clusters = 0;
    for (let i = 0; i + 4 <= w.length; i++) if (w[i] === 0x1f && w[i + 1] === 0x43 && w[i + 2] === 0xb6 && w[i + 3] === 0x75) clusters++;
    expect(clusters).toBe(3);
  });
});
