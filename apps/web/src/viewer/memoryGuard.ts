/**
 * Memory guard of the viewer mode: a phone (an iPhone above all, where a tab is killed well before the device's RAM is
 * full) can run out of memory on a large assembly. Before opening a package or a project, its size is estimated from
 * what is at hand without decompressing anything (central directories of the zips); past a threshold that depends on
 * the device, the user is warned and can open it anyway. A kernel or WebGL failure from lack of memory gets a clear
 * message instead of a generic error (`isOutOfMemory`).
 */

export interface DeviceInfo {
  /** iPhone / iPad (WebKit: about 1 to 1.5 GB per tab whatever the RAM). */
  ios: boolean;
  /** navigator.deviceMemory (GB, rounded by the browser; Chrome / Android only), undefined when unknown. */
  deviceMemory?: number;
}

export interface LoadSize {
  /** Estimated memory the documents need once loaded: display meshes + exact shapes, uncompressed (bytes). */
  bytes: number;
  /** Parts (distinct .vpart documents). */
  parts: number;
}

export interface MemoryLimits {
  bytes: number;
  parts: number;
}

const MB = 1024 * 1024;

/** Limits of the device, or null when nothing needs to be checked (desktop-class device). */
export function memoryLimits(d: DeviceInfo): MemoryLimits | null {
  if (d.ios) return { bytes: 150 * MB, parts: 400 };
  const m = d.deviceMemory;
  if (m !== undefined && m > 0 && m <= 2) return { bytes: 100 * MB, parts: 300 };
  if (m !== undefined && m > 0 && m <= 4) return { bytes: 250 * MB, parts: 800 };
  return null;
}

/** Why the load is risky on this device ("bytes" first), or null when it can be opened without a warning. */
export function memoryRisk(d: DeviceInfo, load: LoadSize): "bytes" | "parts" | null {
  const lim = memoryLimits(d);
  if (!lim) return null;
  if (load.bytes > lim.bytes) return "bytes";
  if (load.parts > lim.parts) return "parts";
  return null;
}

/** Device of the page: iPadOS reports itself as a Mac, told apart by its touch screen. */
export function currentDevice(nav: { userAgent: string; maxTouchPoints?: number; deviceMemory?: number } | undefined = globalThis.navigator as never): DeviceInfo {
  if (!nav) return { ios: false };
  const ua = nav.userAgent ?? "";
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1);
  return { ios, ...(typeof nav.deviceMemory === "number" ? { deviceMemory: nav.deviceMemory } : {}) };
}

// --- Zip central directories (no decompression) ----------------------------------------------------------------------

export interface ZipEntryInfo {
  name: string;
  /** Size once decompressed (0xFFFFFFFF for a Zip64 entry: counted as huge). */
  size: number;
  /** Size in the archive. */
  compressed: number;
  /** 0: stored, 8: deflate. */
  method: number;
  /** Offset of the local header. */
  offset: number;
}

const u16 = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const u32 = (b: Uint8Array, i: number) => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;

/** Entries of a zip, read from its central directory; null when the bytes are not a zip. */
export function zipEntries(zip: Uint8Array): ZipEntryInfo[] | null {
  const min = Math.max(0, zip.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = zip.length - 22; i >= min; i--)
    if (zip[i] === 0x50 && zip[i + 1] === 0x4b && zip[i + 2] === 0x05 && zip[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  if (eocd < 0) return null;
  const count = u16(zip, eocd + 10);
  let p = u32(zip, eocd + 16);
  const out: ZipEntryInfo[] = [];
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (p + 46 > zip.length || u32(zip, p) !== 0x02014b50) return out.length ? out : null;
    const nameLen = u16(zip, p + 28);
    const extra = u16(zip, p + 30);
    const comment = u16(zip, p + 32);
    out.push({
      name: dec.decode(zip.subarray(p + 46, p + 46 + nameLen)),
      method: u16(zip, p + 10),
      compressed: u32(zip, p + 20),
      size: u32(zip, p + 24),
      offset: u32(zip, p + 42),
    });
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

/** Data of a stored (uncompressed) entry, a view into `zip`; null when compressed or out of bounds. */
function storedData(zip: Uint8Array, e: ZipEntryInfo): Uint8Array | null {
  if (e.method !== 0 || e.offset + 30 > zip.length || u32(zip, e.offset) !== 0x04034b50) return null;
  const start = e.offset + 30 + u16(zip, e.offset + 26) + u16(zip, e.offset + 28);
  const end = start + e.compressed;
  return end <= zip.length ? zip.subarray(start, end) : null;
}

/** Files of a document that the viewer loads into memory: display mesh and exact shape. */
const HEAVY = /(^|\/)(mesh\.bin|shape\.brp)$/;

/**
 * Estimated load of a package (Pack & Export zip, its documents stored uncompressed): uncompressed size of the display
 * meshes and exact shapes inside each document, and number of parts. A document compressed in the package (other
 * tools) counts for its compressed size.
 */
export function packLoad(pack: Uint8Array): LoadSize {
  const entries = zipEntries(pack) ?? [];
  let bytes = 0;
  let parts = 0;
  for (const e of entries) {
    const lower = e.name.toLowerCase();
    if (!/\.(vpart|vasm)$/.test(lower)) continue;
    if (lower.endsWith(".vpart")) parts++;
    const inner = storedData(pack, e);
    const files = inner && zipEntries(inner);
    if (!files) {
      bytes += e.size;
      continue;
    }
    for (const f of files) if (HEAVY.test(f.name)) bytes += f.size;
  }
  return { bytes, parts };
}

// --- Out of memory ---------------------------------------------------------------------------------------------------

/** Error from lack of memory (WebAssembly kernel, typed arrays, emscripten abort). */
export function isOutOfMemory(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e ?? "");
  return /out of memory|Aborted\(OOM\)|Cannot enlarge memory|WebAssembly\.Memory(\.grow|\(\))?: could not|could not allocate memory|Array buffer allocation failed|RangeError: (Array buffer|Invalid typed array length)/i.test(msg);
}
