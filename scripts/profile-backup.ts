import { gzipSync } from "node:zlib";
import { ledgerFixture } from "../src/test-support/sync-ledger.ts";
import { expandCausalSnapshot } from "../src/adapters/sync/causal.ts";
import {
  createSerializedCanonicalExport,
  parseCanonicalExport,
} from "../src/domain/import-export/index.ts";

for (
  const [purchases, revisions] of [[100, 8], [500, 24], [500, 250], [2000, 50]]
) {
  const { body } = ledgerFixture(purchases, revisions);
  const snapshot = expandCausalSnapshot(JSON.parse(body).snapshot);
  const start = performance.now();
  const { json, document } = createSerializedCanonicalExport({
    ...snapshot,
    changes: snapshot.changes.map((change) => ({
      ...change,
      payload: change.payload as Record<string, unknown>,
    })),
  });
  const bytes = Buffer.from(json);
  const encoded = performance.now();
  const compressed = gzipSync(bytes);
  const zipped = performance.now();
  const parseStart = performance.now();
  parseCanonicalExport(bytes.toString());
  const end = performance.now();
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  console.log({
    purchases,
    revisions,
    current: size(document.dataset),
    history: document.changes.reduce(
      (sum, c) => sum + size(c.payload.dataset),
      0,
    ),
    plain: bytes.length,
    gzip: compressed.length,
    indexed: Buffer.byteLength(body),
    indexedGzip: gzipSync(body).length,
    encodeMs: Math.round(encoded - start),
    gzipMs: Math.round(zipped - encoded),
    parseMs: Math.round(end - parseStart),
  });
}
