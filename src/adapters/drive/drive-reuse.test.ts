import { expect, test } from "vitest";
import { createDriveAdapter, createServerIdentityProvider } from "./index.ts";
import { HISTORY_NAME } from "./transfer/protocol.ts";
import { readMcpSnapshotHash } from "../mcp/activity-store.ts";
import { publishMcpSnapshotIfChanged } from "../mcp/sync-bridge.ts";
import type { JsonObject } from "../ports/common.ts";
import {
  createDriveHistoryLayout,
  DRIVE_LAYOUT_KEY,
} from "../sync/drive-layout.ts";
import {
  compactCausalSnapshot,
  createDatasetChange,
  createDriveCausalSyncPort,
  expandCausalSnapshot,
  readLocalDataset,
  writeLocalDataset,
} from "../sync/causal.ts";
import { runCausalExchange } from "../sync/coordinator.ts";
import { parseMcpSnapshot } from "../../domain/mcp/index.ts";
import {
  createFakeClockPort,
  createFakeIdPort,
  createFakeLocalPort,
} from "../../test-support/fakes/ports.ts";
import { createSyncDrive } from "../../test-support/sync-drive.ts";
import { ledgerFixture } from "../../test-support/sync-ledger.ts";
const email = "alice@example.test";
const fixture = ledgerFixture(100, 8);
const now = () => "2026-12-27T12:00:00.000Z";
const makeDrive = () => createSyncDrive(fixture.body, email);
async function device(
  mock: ReturnType<typeof makeDrive>,
  deviceId = "alpha",
  local = createFakeLocalPort(),
  idSeed = deviceId,
) {
  const clock = createFakeClockPort(now()), ids = createFakeIdPort(idSeed);

  const transport = { fetch: mock.direct };
  const drive = createDriveAdapter({
    identity: createServerIdentityProvider({
      serverUrl: "https://mock.example.test",
      fetch: async (input) => {
        if (!String(input).endsWith("/api/google-drive-token")) {
          throw Error("Unexpected call");
        }
        return Response.json({ accessToken: "mock-access", expiresIn: 3600 });
      },
    }),
    clientId: "fixture",
    isOnline: () => true,
    fetch: (input, init) => transport.fetch(input, init),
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
test("lost acknowledgement is accepted only after reading back the exact committed body", async () => {
  const mock = makeDrive(), phone = await device(mock);
  await phone.exchange();
  await phone.edit("expense-1", "-1345.67");
  phone.transport.fetch = async (input, init) => {
    const result = await mock.direct(input, init);
    return init?.method === "PATCH"
      ? new Response(null, { status: 502 })
      : result;
  };
  expect((await phone.exchange()).pushedChangeIds).toHaveLength(1);
  expect((await phone.exchange()).pushedChangeIds).toHaveLength(0);
  expect(mock.files[0].version).toBe(2);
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
  await phone.edit("expense-3", "-12.39");
  await phone.exchange();
  const saved = mock.files[0].body;
  phone.transport.fetch = async (input, init) =>
    init?.method === "PATCH"
      ? new Response(null, { status: 412 })
      : mock.direct(input, init);
  await expect(phone.publish()).rejects.toMatchObject({ code: "conflict" });
  expect(await readMcpSnapshotHash(phone.local)).toBe(hash);
  expect(mock.files[1].body).toBe(before);
  const restarted = await device(mock, "alpha", phone.local);
  expect((await restarted.exchange()).pushedChangeIds).toEqual([]);
  expect((await restarted.publish()).published).toBe(true);
  expect(mock.files[0].body).toBe(saved);
  expect(
    parseMcpSnapshot(mock.files[1].body).expenses.find((e) =>
      e.id === "expense-3"
    )?.amount,
  ).toBe("-12.39");
  expect((await restarted.publish()).published).toBe(false);
});

test("same-field edits on separate phones retain both financial candidates and their ancestry", async () => {
  const mock = makeDrive(),
    phone = await device(mock),
    old = await device(mock, "other", createFakeLocalPort());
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

test("an offline edit cannot overwrite a replacement generation", async () => {
  const mock = makeDrive(), phone = await device(mock);
  await phone.exchange();
  await phone.publish();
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
  const second = await device(mock, "alpha", first.local, "restart");
  mock.transfers.length = 0;
  const result = await second.exchange();
  expect(result.pushedChangeIds).toHaveLength(1);
  expect(mock.transfers.some((t) => t.path === "get-history")).toBe(false);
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
