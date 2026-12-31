import { expect, test } from "vitest";
import { ledgerFixture } from "../../../test-support/sync-ledger.ts";
import { MAX_TRANSFER_BYTES, mediaHash } from "./protocol.ts";
import { readPartial, verifiedHistory } from "./ranges.ts";
test("never treat a complete, oversize or truncated response as the requested range", async () => {
  const partial = (len: number, status = 206) =>
    readPartial(new Response("abc", { status }), len);
  expect(await partial(3, 200)).toBeUndefined();
  expect(await partial(4)).toBeUndefined();
  expect(await partial(2)).toBeUndefined();
  expect(await partial(MAX_TRANSFER_BYTES + 1)).toBeUndefined();
  expect(await partial(3)).toEqual(new Uint8Array([97, 98, 99]));
});
test("mixed media ranges are rejected before the causal decoder sees them", async () => {
  const { body } = ledgerFixture(100, 8);
  const bytes = new TextEncoder().encode(body);
  const previous = { body, etag: "1" };
  const metadata = {
    etag: "2",
    size: bytes.length,
    sha256Checksum: await mediaHash(bytes),
  };
  const read = async (start: number, end: number) => bytes.slice(start, end);
  expect(await verifiedHistory(previous, metadata, read)).toBe(body);
  expect(
    await verifiedHistory(previous, {
      ...metadata,
      sha256Checksum: "0".repeat(64),
    }, read),
  ).toBeUndefined();
  expect(
    await verifiedHistory(previous, metadata, async (start, end) => {
      const result = await read(start, end);
      if (end === bytes.length) result[result.length - 2] ^= 1;
      return result;
    }),
  ).toBeUndefined();
});
