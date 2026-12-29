import { gunzipSync, gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { ledgerFixture } from "../../test-support/sync-ledger.ts";
import {
  createSerializedCanonicalExport,
  previewCanonicalImport,
} from "../../domain/import-export/index.ts";
import { compressBackup, decodeBackup, readBackupFile } from "./gzip.ts";

test("gzip preserves canonical bytes, fork metadata and complete historical records", async () => {
  const { snapshot } = ledgerFixture(100, 8);
  const changes = snapshot.changes.map((c) => ({
    ...c,
    payload: c.payload as Record<string, unknown>,
  }));
  const fork = {
    ...changes.at(-1)!,
    id: "other-head",
    actorId: "other-device",
    sequence: 1,
  };
  const { document, json } = createSerializedCanonicalExport({
    ...snapshot,
    generation: 7,
    heads: [...snapshot.heads, fork.id],
    changes: [...changes, fork],
    exportedAt: "2026-12-29T10:00:00.000Z",
  });
  const bytes = new TextEncoder().encode(json);
  const compressed = await compressBackup(bytes);
  expect(compressed.length).toBeLessThan(bytes.length);
  expect(gunzipSync(compressed).toString()).toBe(json);
  for (
    const file of [
      new File([compressed], "renamed.json"),
      new File([json], "backup.json"),
    ]
  ) {
    const text = await readBackupFile(file);
    expect(text).toBe(json);
    expect(previewCanonicalImport(text).document).toEqual(document);
  }
});

test("reject damaged, truncated, non-UTF8 and oversized gzip before preview", async () => {
  const gzip = gzipSync("x".repeat(65536));
  const damaged = Buffer.from(gzip);
  damaged[damaged.length - 8] ^= 1;
  for (
    const data of [damaged, gzip.subarray(0, -1), gzipSync(Buffer.from([255]))]
  ) {
    await expect(readBackupFile(new File([data], "test.gz"))).rejects.toThrow(
      /Could not read/,
    );
  }
  const blob = new Blob([gzip]);
  await expect(decodeBackup(blob, 65535)).rejects.toThrow(/exceeds/);
  expect((await decodeBackup(blob, 65536)).length).toBe(65536);
  class OversizedFile extends File {
    override get size() {
      return 130 * 1024 * 1024;
    }
  }
  await expect(readBackupFile(new OversizedFile([gzip], "large.gz"))).rejects
    .toThrow(/Compressed file exceeds/);
});
