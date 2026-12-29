/**
 * Isolate coordinator CPU and repeated serialization from browser and network
 * time. Run separately from the end-to-end benchmark. Instrument only this
 * process and never write any account or record contents to output.
 */
import assert from "node:assert/strict";
import { ledgerFixture } from "../src/test-support/sync-ledger.ts";
import {
  CAUSAL_STATE_KEY,
  CAUSAL_SYNC_FILE_NAME,
  createDriveCausalSyncPort,
  runCausalExchange,
  writeLocalDataset,
} from "../src/adapters/sync/index.ts";
import type { CausalExchangeOptions } from "../src/adapters/sync/coordinator.ts";
import {
  createFakeDrivePorts,
  createFakeIdPort,
  createFakeLocalPort,
} from "../src/test-support/fakes/ports.ts";

const now = () => "2026-12-27T12:00:00.000Z";
const profiles = [[500, 8], [500, 50], [2000, 50]];
for (const [expenses, history] of profiles) {
  const { body, snapshot, records } = ledgerFixture(expenses, history);
  const drive = createFakeDrivePorts();
  await drive.authorize();
  await drive.writeAppData({ name: CAUSAL_SYNC_FILE_NAME, body });
  async function phone(deviceId: string) {
    const local = createFakeLocalPort();
    await writeLocalDataset(local, snapshot.dataset);
    await local.transaction(
      "readwrite",
      (tx) =>
        tx.put("sync-metadata", CAUSAL_STATE_KEY, {
          type: "s402-causal-state",
          version: 2,
          snapshot: JSON.parse(body).snapshot,
        }),
    );
    return { local, deviceId, ids: createFakeIdPort(deviceId), now };
  }
  const main = await phone("main");
  const other = await phone("other");
  const original = snapshot.dataset.expenses[1]!;
  const put = (phone: typeof main, record: typeof original) =>
    phone.local.transaction(
      "readwrite",
      (tx) => tx.put("records", record.id, record),
    );

  async function profile(
    label: string,
    phone: typeof main,
    remote: CausalExchangeOptions["remote"] = createDriveCausalSyncPort({
      drive,
    }),
  ) {
    const phases: Record<string, number> = {};
    let stage = "start";
    let cloneMs = 0;
    let stringifyMs = 0;
    let strings = 0;
    let characters = 0;
    const stringify = JSON.stringify;
    const clone = globalThis.structuredClone;
    JSON.stringify = new Proxy(stringify, {
      apply(target, receiver, args) {
        const begin = performance.now();
        const text = Reflect.apply(target, receiver, args) as
          | string
          | undefined;
        stringifyMs += performance.now() - begin;
        strings++;
        characters += text?.length ?? 0;
        return text;
      },
    });
    globalThis.structuredClone = new Proxy(clone, {
      apply(target, receiver, args) {
        const begin = performance.now();
        const value = Reflect.apply(target, receiver, args);
        cloneMs += performance.now() - begin;
        return value;
      },
    });
    const cpu = process.cpuUsage();
    const start = performance.now();
    let last = start;
    const step = (next: string) => {
      const current = performance.now();
      phases[stage] = (phases[stage] ?? 0) + Math.round(current - last);
      stage = next;
      last = current;
    };
    try {
      return await runCausalExchange({
        ...phone,
        remote,
        onProgress: (progress) => step(progress.step),
      });
    } finally {
      step("end");
      const used = process.cpuUsage(cpu);
      globalThis.structuredClone = clone;
      JSON.stringify = stringify;
      console.log(JSON.stringify({
        expenses,
        history,
        records,
        label,
        ms: Math.round(last - start),
        cpuMs: Math.round((used.user + used.system) / 1000),
        phases,
        strings,
        characters,
        stringifyMs: Math.round(stringifyMs),
        cloneMs: Math.round(cloneMs),
      }));
    }
  }

  await profile("unchanged", main);
  await put(main, { ...original, amount: "-33" });
  await put(other, { ...original, description: "Offline note" });
  await profile("one-edit", main);
  const merged = await profile("concurrent-fields", other);
  const combined = merged.snapshot.dataset.expenses.find((item) =>
    item.id === original.id
  )!;
  assert.equal(merged.conflicts.length, 0);
  assert.equal(combined.amount, "-33");
  assert.equal(combined.description, "Offline note");
  const removed = snapshot.dataset.expenses[2]!;
  await other.local.transaction("readwrite", async (tx) => {
    await tx.delete("records", removed.id);
    await tx.put("records", "tombstone-deleted", {
      schemaVersion: 1,
      type: "tombstone",
      id: "tombstone-deleted",
      targetType: "expense",
      targetId: removed.id,
      deletedAt: now(),
      deletedBy: other.deviceId,
    });
  });
  const interrupted = createDriveCausalSyncPort({
    drive: {
      ...drive,
      writeAppData: async () => {
        throw Error("synthetic outage");
      },
    },
  });
  await assert.rejects(
    profile("failed-upload", other, interrupted),
    /synthetic outage/,
  );
  const retry = await profile("retry", other);
  assert.equal(retry.pushedChangeIds.length, 1);
  const replay = await profile("reconnect", main);
  assert(!replay.snapshot.dataset.expenses.some((e) => e.id === removed.id));
  assert(
    replay.snapshot.dataset.tombstones.some((t) => t.targetId === removed.id),
  );
  await put(main, { ...combined, amount: "-34" });
  await put(other, { ...combined, amount: "-35" });
  await profile("another-edit", main);
  const conflict = await profile("concurrent-amounts", other);
  assert.equal(conflict.conflicts.length, 1);
  assert.equal(conflict.conflicts[0].recordId, original.id);
}
