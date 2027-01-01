/**
 * A picture as a page may carry it: what it says it is, and nothing in it but
 * the picture. A photo holds where and when it was taken; none of that goes in
 * a page somebody may publish. The editor cleans what it puts in a page, and
 * the pod cleans again what it is sent.
 *
 * Each reader walks the file's own parts once, keeps the ones that draw it
 * and stops at its end: a part it does not know, and anything after the end,
 * is left out. PURE: no canvas, no library.
 */

import { isPicture } from "./model.js";

const text = (b: Uint8Array, at: number, n: number): string =>
  String.fromCharCode(...b.subarray(at, at + n));

function joined(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The colour profile, Adobe's colour note and what draws; not Exif, XMP, IPTC nor a comment. */
const keepsSegment = (marker: number): boolean =>
  marker === 0xe0 || marker === 0xe2 || marker === 0xee
    ? true
    : marker < 0xe0 && marker !== 0xd8;

function jpeg(b: Uint8Array): Uint8Array | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const parts = [b.subarray(0, 2)];
  let at = 2;
  let drew = false;
  while (at + 1 < b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd9) {
      parts.push(b.subarray(at, at + 2));
      return drew ? joined(parts) : null;
    }
    const size = (b[at + 2]! << 8) | b[at + 3]!;
    let end = at + 2 + size;
    if (!(size >= 2) || end > b.length) return null;
    if (marker === 0xda) {
      drew = true;
      // The picture itself, up to the next marker that is not part of it.
      while (
        end + 1 < b.length &&
        !(
          b[end] === 0xff &&
          b[end + 1] !== 0 &&
          !(b[end + 1]! >= 0xd0 && b[end + 1]! <= 0xd7)
        )
      )
        end += 1;
    }
    if (keepsSegment(marker)) parts.push(b.subarray(at, end));
    at = end;
  }
  return null;
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_KEPT = new Set(
  "IHDR PLTE IDAT IEND tRNS gAMA cHRM sRGB iCCP sBIT bKGD pHYs acTL fcTL fdAT".split(
    " "
  )
);
function png(b: Uint8Array): Uint8Array | null {
  if (PNG.some((v, i) => b[i] !== v)) return null;
  const parts = [b.subarray(0, 8)];
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let drew = false;
  for (let at = 8; at + 12 <= b.length;) {
    const end = at + 12 + view.getUint32(at);
    if (end > b.length) return null;
    const name = text(b, at + 4, 4);
    if (at === 8 && name !== "IHDR") return null;
    if (PNG_KEPT.has(name)) parts.push(b.subarray(at, end));
    if (name === "IDAT") drew = true;
    if (name === "IEND") return drew ? joined(parts) : null;
    at = end;
  }
  return null;
}

const WEBP_KEPT = new Set([
  "VP8 ",
  "VP8L",
  "VP8X",
  "ALPH",
  "ANIM",
  "ANMF",
  "ICCP",
]);
function webp(b: Uint8Array): Uint8Array | null {
  if (b.length < 20 || text(b, 0, 4) !== "RIFF" || text(b, 8, 4) !== "WEBP")
    return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const stop = Math.min(b.length, 8 + view.getUint32(4, true));
  const parts = [b.slice(0, 12)];
  let drew = false;
  for (let at = 12; at + 8 <= stop;) {
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size + (size % 2);
    if (at + 8 + size > stop) return null;
    const name = text(b, at, 4);
    if (WEBP_KEPT.has(name)) {
      const part = b.slice(at, Math.min(end, stop));
      // Its header says there is Exif and XMP: there is none any more.
      if (name === "VP8X") part[8] = part[8]! & ~0x0c;
      parts.push(part);
    }
    if (name === "VP8 " || name === "VP8L" || name === "ANMF") drew = true;
    at = end;
  }
  if (!drew) return null;
  const out = joined(parts);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

const READERS = { png, jpeg, webp } as const;

function written(b: Uint8Array): string {
  let said = "";
  // In pieces: a call takes only so many arguments.
  for (let at = 0; at < b.length; at += 0x8000)
    said += String.fromCharCode(...b.subarray(at, at + 0x8000));
  return btoa(said);
}

/** The same picture with nothing in it but the picture; null when it is not what it says it is. */
export function cleanPicture(src: string): string | null {
  if (!isPicture(src)) return null;
  const comma = src.indexOf(",");
  const type = src.slice("data:image/".length, src.indexOf(";"));
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(src.slice(comma + 1)), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  const kept = READERS[type as keyof typeof READERS](bytes);
  return kept && `data:image/${type};base64,${written(kept)}`;
}
