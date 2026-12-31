import {
  type CopyPart,
  MAX_MEDIA_BYTES,
  MAX_PARTS,
  MAX_TRANSFER_BYTES,
} from "./protocol.ts";
export function encodeBase64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}
export function decodeBase64(text: string) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
// An index hit is only a hint. Compare every byte, including repeated text,
// before extending a match. Both complete files have separate SHA-256 checks.
const STRIDE = 64, WIDTH = 32;
function key(view: DataView, i: number) {
  return view.getUint32(i) ^ view.getUint32(i + 11) ^ view.getUint32(i + 27);
}
export function copyRecipe(
  base: Uint8Array,
  next: Uint8Array,
): CopyPart[] | undefined {
  if (base.length > MAX_MEDIA_BYTES || next.length > MAX_MEDIA_BYTES) return;
  const anchors = new Map<number, number>();
  const sourceView = new DataView(
    base.buffer,
    base.byteOffset,
    base.byteLength,
  );
  const nextView = new DataView(next.buffer, next.byteOffset, next.byteLength);
  for (let i = 0; i + WIDTH <= base.length; i += STRIDE) {
    anchors.set(key(sourceView, i), i);
  }
  const parts: CopyPart[] = [];
  let literal = 0, inserted = 0, i = 0;
  while (i + WIDTH <= next.length) {
    const source = anchors.get(key(nextView, i));
    let matched = 0;
    if (source !== undefined) {
      while (matched < WIDTH && base[source + matched] === next[i + matched]) {
        matched++;
      }
    }
    if (source === undefined || matched < WIDTH) {
      if (++i - literal + inserted > MAX_TRANSFER_BYTES) return;
      continue;
    }
    let from = source;
    while (i > literal && from > 0 && base[from - 1] === next[i - 1]) {
      from--;
      i--;
    }
    if (i > literal) {
      inserted += i - literal;
      parts.push(encodeBase64(next.subarray(literal, i)));
    }
    let size = source - from + WIDTH;
    while (
      i + size < next.length && from + size < base.length &&
      base[from + size] === next[i + size]
    ) size++;
    parts.push([from, size]);
    if (parts.length >= MAX_PARTS) return;
    i += size;
    literal = i;
  }
  if (literal < next.length) parts.push(encodeBase64(next.subarray(literal)));
  return parts;
}
// All offsets refer to the original UTF-8 bytes, never partially rebuilt
// output. Decode after joining since a character can straddle two parts.
export function applyRecipe(base: Uint8Array, parts: readonly CopyPart[]) {
  if (!parts.length || parts.length > MAX_PARTS) throw Error("Invalid recipe");
  let length = 0;
  const slices = parts.map((part) => {
    let bytes: Uint8Array;
    if (typeof part === "string") bytes = decodeBase64(part);
    else {
      const [start, count] = part;
      if (
        !Number.isSafeInteger(start) || !Number.isSafeInteger(count) ||
        start < 0 || count < 1 || start + count > base.length
      ) throw Error("Invalid copy");
      bytes = base.subarray(start, start + count);
    }
    length += bytes.length;
    if (length > MAX_MEDIA_BYTES) throw Error("Oversized result");
    return bytes;
  });
  const result = new Uint8Array(length);
  let offset = 0;
  for (const slice of slices) {
    result.set(slice, offset);
    offset += slice.length;
  }
  return result;
}
