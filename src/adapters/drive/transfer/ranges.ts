import { CHANGES, historySections, RECORDS } from "./history.ts";
import { MAX_MEDIA_BYTES, MAX_TRANSFER_BYTES, mediaHash } from "./protocol.ts";
export type RangeReader = (
  start: number,
  endExclusive: number,
) => Promise<Uint8Array | undefined>;
type Revision = { etag: string; size?: number; sha256Checksum?: string };
const encoder = new TextEncoder();
// A proxy can ignore Range. Never accept a whole file as a slice.
export async function readPartial(response: Response, length: number) {
  const reader = response.body?.getReader();
  if (!reader) return;
  try {
    if (response.status !== 206 || length > MAX_TRANSFER_BYTES) return;
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return offset === length ? bytes : undefined;
      if (offset + value.length > length) return;
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
function markerEnd(bytes: Uint8Array, marker: string) {
  const needle = encoder.encode(marker);
  for (
    let i = bytes.indexOf(needle[0]);
    i !== -1;
    i = bytes.indexOf(needle[0], i + 1)
  ) {
    if (needle.every((value, j) => bytes[i + j] === value)) {
      return i + needle.length;
    }
  }
  return 0;
}
/** Reuse the two immutable tables, fetching only the three gaps between
 * them. With P bytes of header, R old record bytes and C old change bytes,
 * the unknown middle and tail sum to size - P - R - C. Two ranges of that
 * length cover both gaps before we know the new split. Verify the entire
 * UTF-8 file against fresh Drive metadata before normal validation. */
export async function verifiedHistory(
  previous: { body: string; etag: string },
  metadata: Revision,
  read: RangeReader,
) {
  const { size, sha256Checksum, etag } = metadata;
  if (
    !sha256Checksum || !globalThis.crypto?.subtle ||
    previous.body.length > MAX_MEDIA_BYTES
  ) return;
  if (previous.etag === etag) {
    const bytes = encoder.encode(previous.body);
    if (
      bytes.length <= MAX_MEDIA_BYTES &&
      await mediaHash(bytes) === sha256Checksum
    ) return previous.body;
    return;
  }
  if (
    !size || size < 16384 || size > MAX_MEDIA_BYTES ||
    !/^[0-9]{1,24}$/.test(etag) || !/^[0-9]{1,24}$/.test(previous.etag) ||
    BigInt(previous.etag) >= BigInt(etag)
  ) return;
  const generation = Number(
    previous.body.slice(0, 160).match(/"snapshot":\{"generation":([0-9]+),/)
      ?.[1],
  );
  if (!Number.isSafeInteger(generation) || generation < 1) return;
  const base = historySections(previous.body, generation);
  if (!base?.records || !base.changes) return;
  const records = encoder.encode(base.records),
    changes = encoder.encode(base.changes);
  const gaps = size - records.length - changes.length;
  const header = 512;
  if (gaps <= 0 || header + 2 * gaps > Math.min(size / 4, MAX_TRANSFER_BYTES)) {
    return;
  }
  const head = await read(0, header);
  if (!head) return;
  const prefix = markerEnd(head, RECORDS);
  if (
    !prefix || prefix >= gaps ||
    !new TextDecoder().decode(head.subarray(0, prefix)).includes(
      "\"snapshot\":{\"generation\":" + generation + ",",
    )
  ) return;
  const [middle, tail] = await Promise.all([
    read(prefix + records.length, size - changes.length),
    read(prefix + records.length + changes.length, size),
  ]);
  if (!middle || !tail) return;
  const split = markerEnd(middle, CHANGES);
  if (!split || split >= tail.length) return;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (
    const part of [
      head.subarray(0, prefix),
      records,
      middle.subarray(0, split),
      changes,
      tail.subarray(split),
    ]
  ) {
    bytes.set(part, offset);
    offset += part.length;
  }
  if (offset !== size || await mediaHash(bytes) !== sha256Checksum) return;
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    bytes,
  );
}
// Only the export timestamp is excluded by the publication fingerprint.
// Never trust this prefix alone.
const stamp =
  /^(\{"schemaVersion":1,"type":"mcp-read-snapshot","generation":[0-9]+,"exportedAt":")([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z)",/;
export async function equivalentProjection(
  body: string,
  metadata: Revision,
  read: RangeReader,
) {
  if (
    !metadata.sha256Checksum || !metadata.size || metadata.size < 16384 ||
    metadata.size > MAX_MEDIA_BYTES || !globalThis.crypto?.subtle ||
    !stamp.test(body)
  ) return;
  if (encoder.encode(body).length !== metadata.size) return;
  const prefix = await read(0, 160);
  if (!prefix) return;
  const time = stamp.exec(new TextDecoder().decode(prefix))?.[2];
  if (
    !time || !Number.isFinite(Date.parse(time)) ||
    new Date(time).toISOString() !== time
  ) return;
  const candidate = body.replace(stamp, (_, start) => start + time + "\",");
  if (await mediaHash(encoder.encode(candidate)) === metadata.sha256Checksum) {
    return candidate;
  }
}
