/** Run the actual dry-run bundle inside workerd. All outbound requests
 * go to synthetic fixtures, including token refresh and Drive media. */
import { Response as LocalResponse } from "miniflare";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { createTestDatabase } from "../server/test-database.ts";
import type { DriveFile } from "../src/adapters/ports/index.ts";
import type { PortableDataset } from "../src/domain/index.ts";
import {
  encryptToken,
  hashSessionToken,
  randomToken,
} from "../server/crypto.ts";
import { createSyncDrive } from "../src/test-support/sync-drive.ts";
import { ledgerFixture } from "../src/test-support/sync-ledger.ts";
import {
  compactCausalSnapshot,
  createDatasetChange,
} from "../src/adapters/sync/causal.ts";
import { buildMcpSnapshot } from "../src/domain/mcp/index.ts";
import { planTransfer } from "../src/adapters/drive/transfer/client.ts";
import { TRANSFER_PATH } from "../src/adapters/drive/transfer/protocol.ts";

const fixture = ledgerFixture(2000, 50);
const env = {
  DRIVE_TRANSFER_V1: "enabled",
  FRONTEND_URL: "https://app.example.test/",
  SERVER_ORIGIN: "https://synthetic.example.test",
  GOOGLE_CLIENT_ID: "fixture-client",
  GOOGLE_CLIENT_SECRET: "fixture-secret",
  ALLOWED_GOOGLE_EMAILS: "alice@example.test",
  ENCRYPTION_SECRET: "synthetic-fixture-only".repeat(3),
};
const mock = createSyncDrive(fixture.body, env.ALLOWED_GOOGLE_EMAILS);
const [history, projection] = mock.files;
const date = "2026-12-27T00:00:00.000Z";
const makeProjection = (dataset: PortableDataset) =>
  JSON.stringify(buildMcpSnapshot(dataset, 1, date));
projection.version = 1;
projection.body = makeProjection(fixture.snapshot.dataset);
const { runtime, store, dispose } = await createTestDatabase({
  config: {
    name: "synthetic-sync-worker",
    compatibilityDate: "2026-11-17",
    manifest: {
      mainModule: "main.js",
      modules: {
        "main.js": {
          type: "esm",
          contents: await readFile("dist-worker/main.js", "utf8"),
        },
      },
    },
    env: {
      DB: { type: "d1", id: "local-only-test" },
      ...Object.fromEntries(
        Object.entries(env).map((
          [k, value],
        ) => [k, { type: "text" as const, value }]),
      ),
    },
  },
  dev: {
    outboundService: {
      type: "fetcher",
      handler: async (req) => {
        const response = await mock.google(req.url, {
          method: req.method,
          headers: Object.fromEntries(req.headers),
          body: req.method === "GET" ? undefined : await req.text(),
        });
        return new LocalResponse(await response.arrayBuffer(), {
          status: response.status,
          headers: Object.fromEntries(response.headers),
        });
      },
    },
  },
});
try {
  const cookie = randomToken(), now = Date.now();
  await store.saveHandoff("ticket", "challenge", {
    ...await encryptToken("fixture-refresh", env.ENCRYPTION_SECRET),
    email: env.ALLOWED_GOOGLE_EMAILS,
  }, now + 60000);
  await store.establishSession(
    "ticket",
    "challenge",
    await hashSessionToken(cookie),
    now,
    now + 3600000,
  );
  const call = (path: string, body?: string) =>
    runtime.dispatchFetch(env.SERVER_ORIGIN + path, {
      method: body ? "POST" : "GET",
      body,
      headers: {
        Origin: new URL(env.FRONTEND_URL).origin,
        Cookie: "__Host-drive_session=" + cookie,
        "Content-Type": "application/json",
      },
    });
  const identity = await call("/api/google-drive-token");
  assert.equal(identity.status, 200);
  const { driveTransferV1 } = await identity.json() as {
    driveTransferV1: string;
  };
  const dataset = structuredClone(fixture.snapshot.dataset);
  dataset.expenses[1].amount = "-84.35";
  const change = createDatasetChange({
    actorId: "phone",
    sequence: 1,
    id: "new-change",
    parents: fixture.snapshot.heads,
    dataset,
  });
  const target = JSON.stringify({
    schemaVersion: 2,
    type: "causal-sync-envelope",
    snapshot: compactCausalSnapshot({
      ...fixture.snapshot,
      dataset,
      heads: [change.id],
      changes: [...fixture.snapshot.changes, change],
    }),
  });
  const version = (file: typeof history): DriveFile => ({
    ...file,
    etag: String(file.version),
    updatedAt: date,
  });
  const check = async (
    file: typeof history,
    body: string,
    kind: "delta" | "gzip",
  ) => {
    const cached = new Map(mock.files.map((f) => [f.name, version(f)]));
    if (kind === "gzip") cached.delete(projection.name);
    const plan = await planTransfer(
      { name: file.name, body, transferGeneration: 1 },
      version(file),
      cached,
      driveTransferV1,
    );
    assert(plan);
    assert.equal(JSON.parse(plan.body).data.kind, kind);
    const response = await call(TRANSFER_PATH, plan.body);
    console.log(
      file.id,
      kind,
      "input bytes",
      Buffer.byteLength(plan.body),
      "response",
      response.status,
    );
    assert.equal(response.status, 200);
    assert.equal(
      (await response.json() as { sha256Checksum: string }).sha256Checksum,
      plan.targetHash,
    );
    assert(
      file.body === body,
      "Committed bytes differ from the browser's upload",
    );
  };
  await check(history, target, "delta");
  await check(projection, makeProjection(dataset), "delta");
  await check(
    projection,
    JSON.stringify(buildMcpSnapshot(dataset, 1, "2026-12-27T12:01:00.000Z")),
    "gzip",
  );
  console.log(
    "Packaged Worker passed with isolated D1 and mocked outbound calls.",
  );
} finally {
  await dispose();
}
