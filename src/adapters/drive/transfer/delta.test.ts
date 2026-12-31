import { expect, test } from "vitest";
import { createFakeLocalPort } from "../../../test-support/fakes/ports.ts";
import { transferServer } from "./client.ts";
import { applyRecipe, copyRecipe, encodeBase64 } from "./delta.ts";
import { transferPreference } from "./preference.ts";
import { MAX_MEDIA_BYTES, MAX_PARTS, MAX_TRANSFER_BYTES } from "./protocol.ts";
const bytes = (text: string) => new TextEncoder().encode(text);
test("copy and literal spans preserve exact UTF-8 bytes and decimal strings", () => {
  const items = Array.from(
    { length: 360 },
    (_, i) => ({
      id: String(i),
      name: "Ångström 很好 🍲",
      amount: "-1.000000000000000000001",
    }),
  );
  const base = bytes(JSON.stringify(items));
  items[13].name = "🙂";
  items[225].amount = "-19.23000000000000000000001";
  const target = bytes(JSON.stringify(items));
  const plan = copyRecipe(base, target)!;
  expect(JSON.stringify(plan).length).toBeLessThan(target.length / 4);
  expect(new TextDecoder().decode(applyRecipe(base, plan))).toBe(
    JSON.stringify(items),
  );
  const glyph = bytes("🍲");
  expect(
    applyRecipe(glyph, [[0, 1], encodeBase64(glyph.subarray(1, 3)), [3, 1]]),
  ).toEqual(glyph);
});
test("reject malformed spans and bound recipe and target growth", () => {
  const base = bytes("abcd");
  for (
    const [offset, length] of [[-1, 2], [0, 0], [1, 4], [1.5, 2], [
      Number.MAX_SAFE_INTEGER,
      1,
    ]]
  ) {
    expect(() => applyRecipe(base, [[offset, length]])).toThrow();
  }
  expect(() => applyRecipe(base, [])).toThrow();
  expect(() => applyRecipe(base, Array(MAX_PARTS + 1).fill([0, 1]))).toThrow();
  const big = new Uint8Array(MAX_MEDIA_BYTES);
  expect(() => applyRecipe(big, [[0, big.length], [0, 1]])).toThrow();
  expect(copyRecipe(base, new Uint8Array(MAX_TRANSFER_BYTES + 100)))
    .toBeUndefined();
  expect(copyRecipe(new Uint8Array(MAX_MEDIA_BYTES + 1), base)).toBeUndefined();
});
test("consent is local to the account, device and exact trusted server", async () => {
  const store = createFakeLocalPort(), server = "https://drive.example.test";
  const first = transferPreference(store, "A", server),
    other = transferPreference(store, "B", server);
  expect(await first.enabled()).toBe(false);
  await first.setEnabled(true);
  expect(await other.enabled()).toBe(false);
  expect(await transferPreference(store, "A", server + "/another").enabled())
    .toBe(false);
  expect(await transferPreference(createFakeLocalPort(), "A", server).enabled())
    .toBe(false);
  await other.setEnabled(false);
  expect(await first.enabled()).toBe(true);
  await other.setEnabled(true);
  expect(await first.enabled()).toBe(false);
  expect(await other.enabled()).toBe(true);
  for (
    const invalid of [
      "http://example.test",
      "https://u:p@example.test",
      "https://example.test/?q",
      "https://example.test/#q",
      "bad",
    ]
  ) expect(transferServer(invalid, fetch)).toBeUndefined();
  expect(transferServer(server + "/", fetch)?.server).toBe(server);
});
