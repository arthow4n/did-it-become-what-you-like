import { beforeEach, expect, test, vi } from "vitest";
import {
  createDriveAdapter,
  createServerIdentityProvider,
} from "../src/adapters/drive/index.ts";
import { copyRecipe } from "../src/adapters/drive/transfer/delta.ts";
import {
  HISTORY_NAME,
  MAX_MEDIA_BYTES,
  MAX_TRANSFER_BYTES,
  mediaHash,
  PROJECTION_NAME,
  RETIREMENT_NAME,
  type Transfer,
  TRANSFER_PATH,
} from "../src/adapters/drive/transfer/protocol.ts";
import { readMcpSnapshotHash } from "../src/adapters/mcp/activity-store.ts";
import { publishMcpSnapshotIfChanged } from "../src/adapters/mcp/sync-bridge.ts";
import type { JsonObject } from "../src/adapters/ports/common.ts";
import {
  createDriveHistoryLayout,
  DRIVE_LAYOUT_KEY,
} from "../src/adapters/sync/drive-layout.ts";
import {
  compactCausalSnapshot,
  createDatasetChange,
  createDriveCausalSyncPort,
  expandCausalSnapshot,
  readDriveRecoveryDataset,
  readLocalDataset,
  writeLocalDataset,
} from "../src/adapters/sync/causal.ts";
import { runCausalExchange } from "../src/adapters/sync/coordinator.ts";
import { buildMcpSnapshot, parseMcpSnapshot } from "../src/domain/mcp/index.ts";
import {
  createFakeClockPort,
  createFakeIdPort,
  createFakeLocalPort,
} from "../src/test-support/fakes/ports.ts";
import { createSyncDrive } from "../src/test-support/sync-drive.ts";
import { ledgerFixture } from "../src/test-support/sync-ledger.ts";
import {
  readDriveMedia,
  readTransfer,
  rebuildTransfer,
} from "./drive-transfer-body.ts";
import {
  db,
  env,
  frontendOrigin,
  req,
  seedSession,
} from "./mcp-test-support.ts";
import { SessionStore } from "./store.ts";

const email = "alice@example.test";
const fixture = ledgerFixture(100, 8);
const now = () => "2026-12-27T12:00:00.000Z";
const digest = (body: string) => mediaHash(new TextEncoder().encode(body));
const makeDrive = () => createSyncDrive(fixture.body, email);
beforeEach(async () => {
  await db.prepare("DELETE FROM drive_transfer_leases").run();
});
function call(
  path: string,
  cookie: string,
  init?: RequestInit,
  google?: typeof fetch,
) {
  return req(path, {
    ...init,
    headers: {
      Origin: frontendOrigin,
      Cookie: cookie,
      "Content-Type": "application/json",
      ...init?.headers,
    },
  }, google);
}
async function device(
  mock: ReturnType<typeof makeDrive>,
  deviceId = "alpha",
  local = createFakeLocalPort(),
  oldServer = false,
  idSeed = deviceId,
) {
  const clock = createFakeClockPort(now()), ids = createFakeIdPort(idSeed);
  const transport = {
    google: mock.google,
    cookie: await seedSession(email, "fixture-refresh"),
    reply: async (response: Response) => response,
    sent: [] as Transfer[],
  };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== env.SERVER_ORIGIN) throw Error("Unexpected origin");
    const path = url.pathname;
    if (oldServer && path === "/api/google-drive-token") {
      return Response.json({ accessToken: "mock-access", expiresIn: 3600 });
    }
    const result = await call(path, transport.cookie, init, transport.google);
    if (path !== TRANSFER_PATH) return result;
    transport.sent.push(JSON.parse(String(init?.body)));
    return transport.reply(result);
  };
  const drive = createDriveAdapter({
    identity: createServerIdentityProvider({
      serverUrl: env.SERVER_ORIGIN,
      fetch: fetcher,
    }),
    clientId: "fixture",
    isOnline: () => true,
    fetch: mock.direct,
    transferSettings: local,
    historyLayout: createDriveHistoryLayout(local),
    clock,
  });
  await drive.authorize();
  const remote = createDriveCausalSyncPort({ drive });
  const exchange = () =>
    runCausalExchange({ local, remote, deviceId, ids, now });
  const publish = () => publishMcpSnapshotIfChanged(local, drive, { now });
  const edit = async (id: string, amount: string) => {
    const dataset = await readLocalDataset(local);
    dataset.expenses.find((record) => record.id === id)!.amount = amount;
    await writeLocalDataset(local, dataset);
  };
  return { drive, local, remote, exchange, edit, publish, transport };
}
test("opt-in publishes ordinary v2 history and v1 projection, including edits that sort before their parent", async () => {
  const mock = makeDrive(), phone = await device(mock);
  const { drive, exchange, publish, edit, transport, local } = phone;
  expect(await drive.smallerUploads!()?.enabled()).toBe(false);
  await exchange();
  await publish();
  expect(transport.sent).toHaveLength(0);
  await drive.smallerUploads!()!.setEnabled(true);
  await edit("expense-1", "-45.50");
  const { snapshot, pushedChangeIds } = await exchange();
  expect(pushedChangeIds).toHaveLength(1);
  expect(pushedChangeIds[0] < fixture.snapshot.changes[0].id).toBe(true);
  await publish();
  expect(transport.sent.map((entry) => entry.data.kind)).toEqual([
    "delta",
    "delta",
  ]);
  const { body } = mock.files[0], wire = JSON.parse(body);
  expect(wire.schemaVersion).toBe(2);
  const saved = expandCausalSnapshot(wire.snapshot);
  expect(saved.changes.slice(0, 8)).toEqual(fixture.snapshot.changes);
  expect(saved.changes.at(-1)?.id).toBe(pushedChangeIds[0]);
  expect(saved.dataset).toEqual(snapshot.dataset);
  expect(readDriveRecoveryDataset(body)).toEqual({
    dataset: saved.dataset,
    generation: 1,
  });
  expect(parseMcpSnapshot(mock.files[1].body)).toEqual(
    buildMcpSnapshot(await readLocalDataset(local), 1, now()),
  );
  expect((await exchange()).pushedChangeIds).toEqual([]);
  expect((await publish()).published).toBe(false);
  expect(transport.sent).toHaveLength(2);
  await drive.smallerUploads!()!.setEnabled(false);
  await edit("expense-1", "-50.06");
  await exchange();
  await publish();
  expect(transport.sent).toHaveLength(2);
  expect(
    mock.transfers.filter((t) => t.path.startsWith("patch")).map((t) => t.path),
  ).toEqual(["patch-history", "patch-projection"]);
});

test("a stale delta cannot erase an offline peer's write and both devices converge with tombstones", async () => {
  const mock = makeDrive(),
    phone = await device(mock),
    other = await device(mock, "other", createFakeLocalPort(), true);
  expect(other.drive.smallerUploads!()).toBeUndefined();
  await phone.drive.smallerUploads!()!.setEnabled(true);
  await phone.exchange();
  await other.exchange();
  const dataset = await readLocalDataset(phone.local);
  dataset.expenses = dataset.expenses.filter((e) => e.id !== "expense-1");
  dataset.tombstones.push({
    schemaVersion: 1,
    type: "tombstone",
    id: "tombstone-one",
    targetType: "expense",
    targetId: "expense-1",
    deletedAt: now(),
    deletedBy: "alpha",
    generation: 1,
  });
  await writeLocalDataset(phone.local, dataset);
  await other.edit("expense-2", "-51.25");
  let interrupted = false;
  phone.transport.google = async (input, init) => {
    const result = await mock.google(input, init);
    if (!interrupted && String(input).includes("alt=media")) {
      interrupted = true;
      await other.exchange();
    }
    return result;
  };
  await expect(phone.exchange()).rejects.toMatchObject({ code: "conflict" });
  expect(mock.workerTransfers.some((t) => t.path === "put-history")).toBe(
    false,
  );
  const merged = (await phone.exchange()).snapshot;
  expect(merged.dataset.expenses.some((e) => e.id === "expense-1")).toBe(false);
  expect(merged.dataset.expenses.find((e) => e.id === "expense-2")?.amount)
    .toBe("-51.25");
  expect(merged.dataset.tombstones).toHaveLength(2);
  expect((await other.exchange()).snapshot.dataset).toEqual(merged.dataset);
  const ids = expandCausalSnapshot(JSON.parse(mock.files[0].body).snapshot)
    .changes.map((c) => c.id);
  expect(new Set(ids).size).toBe(10);
  expect(ids).toHaveLength(10);
});

test("lost acknowledgement is accepted only after reading back the exact committed body", async () => {
  const mock = makeDrive(), phone = await device(mock);
  await phone.drive.smallerUploads!()!.setEnabled(true);
  await phone.exchange();
  await phone.edit("expense-1", "-1345.67");
  phone.transport.reply = async () => new Response(null, { status: 502 });
  expect((await phone.exchange()).pushedChangeIds).toHaveLength(1);
  expect((await phone.exchange()).pushedChangeIds).toHaveLength(0);
  expect(mock.files[0].version).toBe(2);
  expect(phone.transport.sent).toHaveLength(1);
  expect(mock.transfers.filter((t) => t.path === "get-history")).toHaveLength(
    2,
  );
  expect(JSON.parse(mock.files[0].body).snapshot.changes).toHaveLength(9);
});

test("a restart after history commit repairs only a failed projection using the cold path", async () => {
  const mock = makeDrive(), phone = await device(mock);
  await phone.exchange();
  const { hash } = await phone.publish();
  const before = mock.files[1].body;
  await phone.drive.smallerUploads!()!.setEnabled(true);
  await phone.edit("expense-3", "-12.39");
  await phone.exchange();
  const saved = mock.files[0].body;
  phone.transport.google = async (input, init) =>
    init?.method === "PUT"
      ? new Response(null, { status: 412 })
      : mock.google(input, init);
  await expect(phone.publish()).rejects.toMatchObject({ code: "conflict" });
  expect(await readMcpSnapshotHash(phone.local)).toBe(hash);
  expect(mock.files[1].body).toBe(before);
  const restarted = await device(mock, "alpha", phone.local);
  expect(await restarted.drive.smallerUploads!()!.enabled()).toBe(true);
  expect((await restarted.exchange()).pushedChangeIds).toEqual([]);
  expect((await restarted.publish()).published).toBe(true);
  expect(restarted.transport.sent.map((entry) => entry.data.kind)).toEqual([
    "gzip",
  ]);
  expect(mock.files[0].body).toBe(saved);
  expect(
    parseMcpSnapshot(mock.files[1].body).expenses.find((e) =>
      e.id === "expense-3"
    )?.amount,
  ).toBe("-12.39");
  expect((await restarted.publish()).published).toBe(false);
});

async function requestFixture() {
  const mock = makeDrive(),
    cookie = await seedSession(email, "fixture-refresh");
  const token = await call("/api/google-drive-token", cookie, {}, mock.google);
  const { driveTransferV1 } = await token.json<{ driveTransferV1: string }>();
  expect(driveTransferV1).toMatch(/^[a-f0-9]{64}$/);
  const dataset = structuredClone(fixture.snapshot.dataset);
  dataset.expenses[1].amount = "-84.35";
  const revision = createDatasetChange({
    actorId: "test",
    sequence: 1,
    id: "test-next",
    parents: fixture.snapshot.heads,
    dataset,
  });
  const target = JSON.stringify({
    schemaVersion: 2,
    type: "causal-sync-envelope",
    snapshot: compactCausalSnapshot({
      ...fixture.snapshot,
      dataset,
      heads: [revision.id],
      changes: [...fixture.snapshot.changes, revision],
    }),
  });
  const input: Transfer = {
    protocol: 1,
    session: driveTransferV1,
    history: { id: "history", version: "1" },
    generation: 1,
    targetHash: await digest(target),
    data: {
      kind: "delta",
      baseHash: await digest(fixture.body),
      parts: copyRecipe(Buffer.from(fixture.body), Buffer.from(target))!,
    },
  };
  const submit = (
    value: Transfer = input,
    google: typeof fetch = mock.google,
    auth = cookie,
  ) =>
    call(
      TRANSFER_PATH,
      auth,
      { method: "POST", body: JSON.stringify(value) },
      google,
    );
  return { mock, cookie, input, submit, target };
}
test("only the original allowed web session can submit an upload, and stale duplicates do not write", async () => {
  const { mock, cookie, input, submit } = await requestFixture();
  const post = { method: "POST", body: JSON.stringify(input) };
  const requests = mock.workerTransfers.length;
  expect(
    (await call(TRANSFER_PATH, cookie, {
      ...post,
      headers: { Origin: "https://other.invalid" },
    })).status,
  ).toBe(403);
  expect((await call(TRANSFER_PATH, cookie, { method: "GET" })).status).toBe(
    405,
  );
  expect(
    (await call(TRANSFER_PATH, "", {
      ...post,
      headers: { Authorization: "Bearer mock-key" },
    })).status,
  ).toBe(401);
  for (const account of ["bob@example.test", email, "third@example.test"]) {
    expect(
      (await submit(
        input,
        mock.google,
        await seedSession(account, "other-cookie"),
      )).status,
    ).toBe(401);
  }
  expect(mock.workerTransfers).toHaveLength(requests);
  const options = await call(TRANSFER_PATH, "", { method: "OPTIONS" });
  expect(options.headers.get("Access-Control-Allow-Origin")).toBe(
    frontendOrigin,
  );
  expect(options.headers.get("Access-Control-Allow-Methods")).toBe("POST");
  expect(options.headers.get("Access-Control-Allow-Credentials")).toBe("true");
  expect((await submit()).status).toBe(200);
  expect((await submit()).status).toBe(409);
  expect(mock.files[0].version).toBe(2);
});

test("malformed, oversize or truncated plans cannot produce a partial write", async () => {
  const { mock, cookie, input, submit } = await requestFixture();
  const transfer = (value: unknown) =>
    call(
      TRANSFER_PATH,
      cookie,
      { method: "POST", body: JSON.stringify(value) },
      mock.google,
    );
  for (
    const invalid of [
      { ...input, protocol: 2 },
      { ...input, url: "https://not-google.invalid/" },
      { ...input, history: { id: "../forbidden", version: "1" } },
      { ...input, data: { kind: "gzip", base64: "AAAA" } },
      { ...input, data: { ...input.data, parts: [[0, -1]] } },
      { ...input, data: { ...input.data, parts: Array(513).fill("a") } },
      {
        ...input,
        data: { ...input.data, parts: ["x".repeat(MAX_TRANSFER_BYTES)] },
      },
    ]
  ) expect((await transfer(invalid)).status).toBe(400);
  const recipe = {
    kind: "delta" as const,
    baseHash: await digest(fixture.body),
    parts: [[0, 100]] as [number, number][],
  };
  for (
    const invalid of [
      { ...input, generation: 2 },
      { ...input, targetHash: "a".repeat(64) },
      { ...input, data: { ...recipe, baseHash: "a".repeat(64) } },
      {
        ...input,
        data: {
          ...recipe,
          parts: [[0, Buffer.byteLength(fixture.body) + 1]] as [
            number,
            number,
          ][],
        },
      },
    ]
  ) expect((await submit(invalid)).status).toBe(422);
  await expect(
    rebuildTransfer({
      ...input,
      projection: { id: "projection", version: "1" },
      data: { kind: "gzip", base64: "H4sIAAAA" },
    }),
  ).rejects.toThrow();
  await expect(
    readTransfer(
      new Request("https://server.invalid", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: new Uint8Array([0xc3, 0x28]),
      }),
    ),
  ).rejects.toThrow();
  await expect(
    readDriveMedia(new Response(new Uint8Array(MAX_MEDIA_BYTES + 1))),
  ).rejects.toThrow();
  expect(mock.files[0].body).toBe(fixture.body);
});
test("replaced ID, ambiguous list, retirement and a second writer fail closed", async () => {
  const { mock, input, submit } = await requestFixture();
  expect(
    (await submit({ ...input, history: { ...input.history, id: "different" } }))
      .status,
  ).toBe(409);
  for (
    const [condition, status] of [
      ["partial", 502],
      ["next", 502],
      ["duplicate", 409],
      ["retired", 410],
      ["missing", 409],
    ] as const
  ) {
    const google: typeof fetch = async (url, init) => {
      const response = await mock.google(url, init);
      if (!String(url).includes("spaces=")) return response;
      const list = await response.json<
        {
          items: Record<string, unknown>[];
          incompleteSearch?: boolean;
          nextPageToken?: string;
        }
      >();
      if (condition === "partial") list.incompleteSearch = true;
      if (condition === "next") list.nextPageToken = "more";
      if (condition === "duplicate") {
        list.items.push({ ...list.items[0], id: "second" });
      }
      if (condition === "retired") list.items.push({ title: RETIREMENT_NAME });
      if (condition === "missing") list.items = [];
      return Response.json(list);
    };
    expect((await submit(input, google)).status).toBe(status);
  }
  expect(mock.files[0].version).toBe(1);
  const results = await Promise.all([submit(), submit()]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(mock.files[0].version).toBe(2);
  expect(mock.workerTransfers.filter((t) => t.path === "put-history"))
    .toHaveLength(1);
});

test("postflight verifies committed bytes when Drive omits checksums and detects a competing write", async () => {
  for (const interference of [false, true]) {
    const { mock, input, submit, target } = await requestFixture();
    const google: typeof fetch = async (url, init) => {
      const response = await mock.google(url, init);
      if (init?.method === "PUT" && interference) {
        mock.files[0].version++;
        mock.files[0].body = "peer update";
      }
      if (!String(url).includes("spaces=")) return response;
      const list = await response.json<
        { items: { sha256Checksum?: string }[] }
      >();
      for (const file of list.items) delete file.sha256Checksum;
      return Response.json(list);
    };
    expect((await submit(input, google)).status).toBe(interference ? 409 : 200);
    expect(mock.files[0].body).toBe(interference ? "peer update" : target);
    if (!interference) {
      expect(mock.workerTransfers.filter((t) => t.path === "get-history"))
        .toHaveLength(2);
    }
  }
});

test("uncertain PUT holds an account lease until expiry and stale holders cannot release newer claims", async () => {
  const { mock, input, submit } = await requestFixture();
  const timeout: typeof fetch = async (url, init) =>
    init?.method === "PUT"
      ? new Response(null, { status: 503 })
      : mock.google(url, init);
  expect((await submit(input, timeout)).status).toBe(502);
  expect((await submit()).status).toBe(409);
  const lease = await db.prepare(
    "SELECT account_hash,holder,expires_at FROM drive_transfer_leases",
  )
    .first<{ account_hash: string; holder: string; expires_at: number }>();
  expect(lease).toBeTruthy();
  const store = new SessionStore(db);
  expect(await store.takeDriveLease("other", "other-holder", 1, 200)).toBe(
    true,
  );
  expect(
    await store.takeDriveLease(
      lease!.account_hash,
      "later",
      lease!.expires_at + 1,
      lease!.expires_at + 101,
    ),
  ).toBe(true);
  await store.releaseDriveLease(lease!.account_hash, lease!.holder);
  expect(
    await store.takeDriveLease(
      lease!.account_hash,
      "third",
      lease!.expires_at + 2,
      lease!.expires_at + 102,
    ),
  ).toBe(false);
  await store.releaseDriveLease(lease!.account_hash, "later");
  expect((await submit()).status).toBe(200);
});

test("ordinary tokens work before the optional lease migration, but no unlocked upload is accepted", async () => {
  const { mock, cookie, submit } = await requestFixture();
  await db.prepare(
    "ALTER TABLE drive_transfer_leases RENAME TO inactive_leases",
  ).run();
  try {
    const token = await call(
      "/api/google-drive-token",
      cookie,
      {},
      mock.google,
    );
    expect(token.status).toBe(200);
    expect((await submit()).status).toBe(503);
    expect(await token.json()).toEqual({
      email,
      accessToken: "mock-access",
      expiresIn: 3600,
    });
  } finally {
    await db.prepare(
      "ALTER TABLE inactive_leases RENAME TO drive_transfer_leases",
    ).run();
  }
});
test("a last-instant peer write must defeat If-Match, with no unconditional retry", async () => {
  const { mock, input, submit } = await requestFixture();
  const missing: typeof fetch = async (url, init) => {
    const response = await mock.google(url, init);
    if (!String(url).includes("spaces=")) return response;
    const list = await response.json<{ items: { etag?: string }[] }>();
    for (const file of list.items) delete file.etag;
    return Response.json(list);
  };
  expect((await submit(input, missing)).status).toBe(409);
  expect(mock.files[0].version).toBe(1);
  let conditional: string | null = null;
  const peer: typeof fetch = async (url, init) => {
    if (init?.method === "PUT") {
      conditional = new Headers(init.headers).get("If-Match");
      mock.files[0].version++;
      mock.files[0].body = "intervening peer";
    }
    return mock.google(url, init);
  };
  expect((await submit(input, peer)).status).toBe(412);
  expect(conditional).toBe("\"fixture-history-1\"");
  expect(mock.files[0].body).toBe("intervening peer");
  expect(mock.files[0].version).toBe(2);
});

test("the server never follows redirects with Drive credentials or writes after logout", async () => {
  const { mock, input, cookie, submit } = await requestFixture();
  let redirect: RequestRedirect | undefined;
  const redirected: typeof fetch = async (url, init) => {
    if (String(url).includes("spaces=")) {
      redirect = init?.redirect;
      return Response.redirect("https://third-party.invalid/", 307);
    }
    return mock.google(url, init);
  };
  expect((await submit(input, redirected)).status).toBe(502);
  expect(redirect).toBe("manual");
  const signOut: typeof fetch = async (url, init) => {
    const response = await mock.google(url, init);
    if (String(url).includes("alt=media")) {
      await call("/auth/google-drive/logout", cookie, { method: "POST" });
    }
    return response;
  };
  expect((await submit(input, signOut)).status).toBe(401);
  expect(mock.files[0].version).toBe(1);
});

test("expired lease cleanup cannot remove a live writer", async () => {
  const store = new SessionStore(db);
  await store.takeDriveLease("first", "expired", 1, 100);
  await store.takeDriveLease("second", "active", 1, 200);
  await store.removeExpired(150);
  const rows = await db.prepare("SELECT holder FROM drive_transfer_leases")
    .all();
  expect(rows.results).toEqual([{ holder: "active" }]);
});

test("same-field edits through a mixed pair retain both financial candidates and their ancestry", async () => {
  const mock = makeDrive(),
    phone = await device(mock),
    old = await device(mock, "other", createFakeLocalPort(), true);
  await phone.drive.smallerUploads!()!.setEnabled(true);
  await phone.exchange();
  await old.exchange();
  await old.edit("expense-1", "-62.19");
  await old.exchange();
  await phone.edit("expense-1", "-15.24");
  const result = await phone.exchange();
  const conflict = result.conflicts.find((value) =>
    value.recordId === "expense-1"
  );
  expect(conflict?.relatedChangeIds).toEqual(
    expect.arrayContaining(["alpha-change-0001", "other-change-0001"]),
  );
  expect(phone.transport.sent.map((entry) => entry.data.kind)).toEqual([
    "delta",
  ]);
  const saved = expandCausalSnapshot(JSON.parse(mock.files[0].body).snapshot);
  const changed = saved.changes.slice(fixture.snapshot.changes.length);
  expect(changed).toHaveLength(2);
  expect(changed.map((entry) => entry.parents)).toEqual([
    fixture.snapshot.heads,
    fixture.snapshot.heads,
  ]);
  const values = changed.map((entry) => {
    const payload = entry.payload as {
      dataset: { expenses: { id: string; amount: string }[] };
    };
    return payload.dataset.expenses.find((item) => item.id === "expense-1")
      ?.amount;
  });
  expect(values.sort()).toEqual(["-15.24", "-62.19"]);
});

test("an offline edit cannot overwrite a replacement generation or publish from a stale revision", async () => {
  const mock = makeDrive(), phone = await device(mock);
  await phone.exchange();
  await phone.publish();
  await phone.drive.smallerUploads!()!.setEnabled(true);
  await phone.edit("expense-1", "-13.37");
  const next = structuredClone(fixture.snapshot.dataset);
  next.expenses.find((item) => item.id === "expense-1")!.amount = "-29.01";
  const change = createDatasetChange({
    actorId: "replacement",
    sequence: 1,
    id: "replace-one",
    parents: [],
    dataset: next,
  });
  const replacement = JSON.stringify({
    schemaVersion: 2,
    type: "causal-sync-envelope",
    snapshot: compactCausalSnapshot({
      generation: 2,
      heads: [change.id],
      changes: [change],
      dataset: next,
    }),
  });
  mock.files[0].body = replacement;
  mock.files[0].version++;
  const projection = mock.files[1].body;
  await expect(phone.publish()).rejects.toMatchObject({ code: "conflict" });
  const result = await phone.exchange();
  expect(result.pushedChangeIds).toEqual([]);
  expect(result.pulledChangeIds).toEqual(["replace-one"]);
  expect(result.snapshot.generation).toBe(2);
  expect(
    result.snapshot.dataset.expenses.find((e) => e.id === "expense-1")?.amount,
  ).toBe("-29.01");
  expect(mock.files[0].body).toBe(replacement);
  expect(mock.files[1].body).toBe(projection);
  expect(mock.workerTransfers.some((t) => t.path.startsWith("put-"))).toBe(
    false,
  );
});

test("valid digests cannot authorize rewriting a prior record", async () => {
  const { mock, input, target, submit } = await requestFixture();
  const original = mock.files[0].body;
  const forged = target.replace("Ångström", "Öngström");
  expect(forged).not.toBe(target);
  const modified: Transfer = {
    ...input,
    targetHash: await digest(forged),
    data: {
      kind: "delta",
      baseHash: await digest(original),
      parts: copyRecipe(Buffer.from(original), Buffer.from(forged))!,
    },
  };
  expect((await submit(modified)).status).toBe(422);
  expect(mock.files[0].body).toBe(original);
});

test("an opted-out device never transmits an in-progress plan", async () => {
  const mock = makeDrive(), phone = await device(mock);
  await phone.exchange();
  await phone.edit("expense-1", "-71.32");
  const preference = phone.drive.smallerUploads!()!;
  await preference.setEnabled(true);
  vi.spyOn(preference, "enabled").mockImplementationOnce(async () => {
    await preference.setEnabled(false);
    return true;
  });
  await expect(phone.exchange()).rejects.toMatchObject({ code: "aborted" });
  expect(phone.transport.sent).toHaveLength(0);
  expect(mock.transfers.some((t) => t.up > 0)).toBe(false);
  expect(mock.files[0].body).toBe(fixture.body);
  expect((await phone.exchange()).pushedChangeIds).toHaveLength(1);
  expect(mock.transfers.some((t) => t.path === "patch-history")).toBe(true);
});

test("revoked consent never converts an ambiguous transfer into a plain upload", async () => {
  const mock = makeDrive(), phone = await device(mock);
  await phone.exchange();
  await phone.edit("expense-2", "-43.34");
  const setting = phone.drive.smallerUploads!()!;
  await setting.setEnabled(true);
  phone.transport.google = async (url, init) => {
    if (String(url).includes("spaces=")) {
      await setting.setEnabled(false);
      return new Response(null, { status: 503 });
    }
    return mock.google(url, init);
  };
  await expect(phone.exchange()).rejects.toMatchObject({ code: "aborted" });
  expect(mock.files[0].version).toBe(1);
  expect(mock.transfers.some((t) => t.path === "patch-history")).toBe(false);
  expect(phone.transport.sent).toHaveLength(1);
  expect((await phone.exchange()).pushedChangeIds).toHaveLength(1);
  expect(mock.transfers.filter((t) => t.path === "patch-history")).toHaveLength(
    1,
  );
  expect(phone.transport.sent).toHaveLength(1);
});

test("bad server receipts cannot trigger destructive recovery or discard the only assistant copy", async () => {
  const mock = makeDrive(), phone = await device(mock);
  await phone.exchange();
  const { hash } = await phone.publish();
  await phone.drive.smallerUploads!()!.setEnabled(true);
  await phone.edit("expense-2", "-71.99");
  await phone.exchange();
  phone.transport.reply = async (response) => {
    const receipt = await response.json<Record<string, unknown>>();
    return Response.json({ sha256Checksum: receipt.sha256Checksum });
  };
  await expect(phone.publish()).rejects.toMatchObject({
    code: "invalid-output",
    operation: "drive.transport.transfer_failed",
  });
  expect(await readMcpSnapshotHash(phone.local)).toBe(hash);
  expect(mock.files[1].name).toBe(PROJECTION_NAME);
  expect(
    parseMcpSnapshot(mock.files[1].body).expenses.find((e) =>
      e.id === "expense-2"
    )?.amount,
  ).toBe("-71.99");
});
test("a reopened device reuses its exact history including a pending offline edit without server processing", async () => {
  const mock = makeDrive(), first = await device(mock);
  await first.exchange();
  await first.edit("expense-2", "-33.41");
  await first.exchange();
  const previous = mock.files[0].body;
  const layout = await first.local.transaction(
    "readonly",
    (tx) => tx.get("sync-metadata", DRIVE_LAYOUT_KEY),
  );
  expect(JSON.stringify(layout)).not.toContain("Ångström");
  expect(JSON.stringify(layout)).not.toContain("-33.41");
  await first.edit("expense-1", "-11.75");
  // A new app instance must not issue an ID that was already used.
  const second = await device(mock, "alpha", first.local, false, "restart");
  mock.transfers.length = 0;
  const result = await second.exchange();
  expect(result.pushedChangeIds).toHaveLength(1);
  expect(mock.transfers.some((t) => t.path === "get-history")).toBe(false);
  expect(second.transport.sent).toHaveLength(0);
  expect(mock.files[0].body).not.toBe(previous);
  expect(
    result.snapshot.dataset.expenses.find((e) => e.id === "expense-1")?.amount,
  ).toBe("-11.75");
});

test("a damaged or foreign hint cannot suppress an actual media download", async () => {
  const mock = makeDrive(), first = await device(mock);
  await first.exchange();
  await first.edit("expense-2", "-33.41");
  await first.exchange();
  const layout = await first.local.transaction(
    "readonly",
    (tx) => tx.get("sync-metadata", DRIVE_LAYOUT_KEY),
  ) as JsonObject;
  const mutations: JsonObject[] = [
    { accountId: "unrelated" },
    { fileId: "another" },
    { revision: "99" },
    { order: ["missing"] },
    { dataset: [-1] },
  ];
  for (const change of mutations) {
    await first.local.transaction(
      "readwrite",
      (tx) =>
        tx.put("sync-metadata", DRIVE_LAYOUT_KEY, { ...layout, ...change }),
    );
    mock.transfers.length = 0;
    const second = await device(mock, "second", first.local);
    await second.exchange();
    expect(mock.transfers.filter((item) => item.path === "get-history"))
      .toHaveLength(1);
  }
  mock.transfers.length = 0;
  mock.files[0].body = " " + mock.files[0].body;
  const second = await device(mock, "second", first.local);
  await second.exchange();
  expect(mock.transfers.filter((item) => item.path === "get-history"))
    .toHaveLength(1);
  expect(mock.files[0].body.startsWith(" ")).toBe(true);
});

test("warm and reopened phones fetch only three small ranges and recognize a peer's published projection", async () => {
  const mock = makeDrive(),
    writer = await device(mock, "writer"),
    reader = await device(mock, "reader");
  await writer.exchange();
  await writer.publish();
  await reader.exchange();
  await reader.publish();
  for (
    const [cold, amount] of [[false, "-672.42"], [true, "-83.09"]] as const
  ) {
    await writer.edit("expense-1", amount);
    await writer.exchange();
    await writer.publish();
    const before = structuredClone(mock.files);
    const phone = cold ? await device(mock, "reader", reader.local) : reader;
    mock.transfers.length = 0;
    const { snapshot, pushedChangeIds } = await phone.exchange();
    expect(pushedChangeIds).toEqual([]);
    expect(
      snapshot.dataset.expenses.find((item) => item.id === "expense-1")?.amount,
    ).toBe(amount);
    await publishMcpSnapshotIfChanged(phone.local, phone.drive, {
      now: () => "2026-12-27T13:02:46.073Z",
    });
    expect(mock.files).toEqual(before);
    const downloads = mock.transfers.filter((t) => t.path === "range-history");
    expect(downloads).toHaveLength(3);
    expect(downloads.reduce((sum, t) => sum + t.down, 0)).toBeLessThan(
      before[0].body.length / 4,
    );
    expect(mock.transfers.filter((t) => t.path === "range-projection")).toEqual(
      [{ path: "range-projection", up: 0, down: 160 }],
    );
    expect(mock.transfers.some((t) => t.path.startsWith("get-") || t.up)).toBe(
      false,
    );
    expect((await phone.publish()).published).toBe(false);
  }
  await publishMcpSnapshotIfChanged(reader.local, reader.drive, {
    force: true,
    now,
  });
  expect(mock.transfers.some((t) => t.path === "patch-projection")).toBe(true);
});

test("a stale projection of exactly the right length is repaired, never accepted from its timestamp alone", async () => {
  const mock = makeDrive(), writer = await device(mock);
  await writer.exchange();
  await writer.edit("expense-1", "-71.03");
  await writer.exchange();
  await writer.publish();
  const old = mock.files[1].body;
  mock.files[1].body = old.replace("-71.03", "-71.02");
  mock.files[1].version++;
  const reader = await device(mock, "reader");
  await reader.exchange();
  mock.transfers.length = 0;
  await reader.publish();
  expect(mock.transfers.map((t) => t.path)).toContain("range-projection");
  expect(mock.transfers.map((t) => t.path)).toContain("patch-projection");
  expect(mock.files[1].body).toBe(old);
});

test("ordinary creation cannot turn into an update when a peer has just created history", async () => {
  const mock = makeDrive(), phone = await device(mock);
  await expect(
    phone.drive.writeAppData({
      name: HISTORY_NAME,
      body: "{}",
      createOnly: true,
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    phone.drive.writeAppData({
      name: HISTORY_NAME,
      body: "{}",
      expectedId: "replaced",
      expectedEtag: "1",
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(mock.files[0].body).toBe(fixture.body);
});
