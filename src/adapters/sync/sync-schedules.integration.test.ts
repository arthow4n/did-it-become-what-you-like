import { test } from "vitest";
import { adapterError, type CausalSyncPort } from "../ports/index.ts";
import type { PortableDataset } from "../../domain/index.ts";
import { assertRejects, createTestClock } from "../../test-support/index.ts";
import {
  createFakeDrivePorts,
  createFakeIdPort,
  createFakeLocalPort,
} from "../../test-support/fakes/ports.ts";
import {
  createDatasetChange,
  createDriveCausalSyncPort,
  createInMemoryCausalSyncPort,
  emptyPortableDataset,
  initialCausalSnapshot,
  mergeCausalSnapshots,
  readLocalDataset,
  writeLocalDataset,
} from "./index.ts";
import {
  rebuildPersistedCausalState,
  runCausalExchange,
} from "./coordinator.ts";
import { CAUSAL_STATE_KEY } from "./causal.ts";

function assert(
  condition: unknown,
  message = "Expected condition",
): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function datasetWithProject(
  id: string,
  name = id,
): PortableDataset {
  const dataset = emptyPortableDataset();
  return {
    ...dataset,
    projects: [{
      schemaVersion: 1,
      type: "project",
      id,
      name,
      defaultCurrency: "USD",
      archived: false,
    }],
  };
}

function datasetWithExpense(
  dataset: PortableDataset,
  id: string,
  projectId: string,
  amount: string,
): PortableDataset {
  return {
    ...dataset,
    expenses: [{
      schemaVersion: 1,
      type: "expense",
      id,
      projectId,
      categoryId: "category-uncategorized",
      date: "2026-08-24",
      amount,
      currency: "USD",
      description: "sync fixture",
      source: "manual",
    }],
  };
}

type Client = {
  readonly local: ReturnType<typeof createFakeLocalPort>;
  readonly clock: ReturnType<typeof createTestClock>;
  readonly ids: ReturnType<typeof createFakeIdPort>;
  readonly deviceId: string;
};

async function client(
  deviceId: string,
  dataset: PortableDataset,
): Promise<Client> {
  const local = createFakeLocalPort();
  await writeLocalDataset(local, dataset);
  return {
    local,
    clock: createTestClock("2026-08-24T10:00:00.000Z"),
    ids: createFakeIdPort(deviceId),
    deviceId,
  };
}

async function exchange(
  current: Client,
  remote: CausalSyncPort,
): Promise<Awaited<ReturnType<typeof runCausalExchange>>> {
  return await runCausalExchange({
    local: current.local,
    remote,
    deviceId: current.deviceId,
    ids: current.ids,
    now: current.clock.nowIso,
  });
}

test("sync-schedules: a dirty edit persists its ID once, even when it sorts before the base", async () => {
  const remote = createInMemoryCausalSyncPort({
    initialSnapshot: initialCausalSnapshot(),
  });
  const first = await client("z-phone", datasetWithProject("p"));
  await exchange(first, remote);
  await writeLocalDataset(first.local, datasetWithProject("p", "Edited"));
  const start = first.local.operations.length;
  const result = await exchange(
    { ...first, ids: createFakeIdPort("a") },
    remote,
  );
  assertEquals(result.pushedChangeIds, ["a-change-0001"]);
  assertEquals(result.snapshot.changes.map((change) => change.id), [
    "a-change-0001",
    "z-phone-change-0001",
  ]);
  assertEquals(
    first.local.operations.slice(start).filter((entry) =>
      entry === `put:sync-metadata:${CAUSAL_STATE_KEY}`
    ).length,
    1,
  );
});

test("sync-schedules: two and three devices converge across local-first schedules", async () => {
  const remote = createInMemoryCausalSyncPort({
    initialSnapshot: initialCausalSnapshot(),
  });
  const alpha = await client(
    "device-alpha",
    datasetWithProject("project-alpha"),
  );
  const beta = await client("device-beta", emptyPortableDataset());
  const gamma = await client("device-gamma", emptyPortableDataset());

  await exchange(alpha, remote);
  await exchange(beta, remote);
  const betaDataset = datasetWithExpense(
    await readLocalDataset(beta.local),
    "expense-beta",
    "project-alpha",
    "-7.5",
  );
  await writeLocalDataset(beta.local, betaDataset);
  await exchange(beta, remote);
  await exchange(alpha, remote);
  await exchange(gamma, remote);

  const expected = await readLocalDataset(alpha.local);
  assertEquals(await readLocalDataset(beta.local), expected);
  assertEquals(await readLocalDataset(gamma.local), expected);
  assert(expected.projects.some((project) => project.id === "project-alpha"));
  assert(expected.expenses.some((expense) => expense.id === "expense-beta"));
});

test(
  "sync-schedules: higher-generation replacement adopts without re-uploading stale local records",
  async () => {
    const replacement = createDatasetChange({
      id: "change-replacement",
      actorId: "device-owner",
      sequence: 1,
      parents: [],
      dataset: datasetWithProject("project-replacement"),
    });
    const remote = createInMemoryCausalSyncPort({
      initialSnapshot: {
        generation: 2,
        heads: [replacement.id],
        changes: [replacement],
        dataset: datasetWithProject("project-replacement"),
      },
    });
    const stale = await client(
      "device-stale",
      datasetWithProject("project-sensitive"),
    );

    const result = await exchange(stale, remote);
    const local = await readLocalDataset(stale.local);
    const remoteSnapshot = await remote.read();

    assertEquals(local.projects.map((project) => project.id), [
      "project-replacement",
    ]);
    assertEquals(remoteSnapshot.dataset.projects.map((project) => project.id), [
      "project-replacement",
    ]);
    assertEquals(result.snapshot.generation, 2);
    assertEquals(result.pushedChangeIds, []);
  },
);

test(
  "sync-schedules: higher-generation packets adopt their replacement payload in memory and Drive",
  async () => {
    const oldDataset = datasetWithExpense(
      datasetWithProject("project-old"),
      "expense-main",
      "project-old",
      "-10",
    );
    const oldChange = createDatasetChange({
      id: "change-old",
      actorId: "device-old",
      sequence: 1,
      parents: [],
      dataset: oldDataset,
    });
    const replacement = createDatasetChange({
      id: "change-replacement",
      actorId: "device-replacement",
      sequence: 1,
      parents: [],
      dataset: emptyPortableDataset(),
    });
    const packet = {
      generation: 2,
      heads: [replacement.id],
      changes: [replacement],
    };
    const initialSnapshot = {
      generation: 1,
      heads: [oldChange.id],
      changes: [oldChange],
      dataset: oldDataset,
    };

    const inMemory = createInMemoryCausalSyncPort({ initialSnapshot });
    const inMemoryResult = await inMemory.applyPacket(packet);
    assertEquals(inMemoryResult.snapshot.dataset.expenses, []);
    assertEquals(
      (await inMemory.exportPacket()).changes.map((change) => change.id),
      [replacement.id],
    );

    const fakeDrive = createFakeDrivePorts();
    await fakeDrive.authorize();
    const drive = createDriveCausalSyncPort({
      drive: {
        ...fakeDrive,
        readRetirementMarker: () => Promise.resolve(undefined),
      },
      initialSnapshot,
    });
    const driveResult = await drive.applyPacket(packet);
    assertEquals(driveResult.snapshot.dataset.expenses, []);
    assertEquals(
      (await drive.exportPacket()).changes.map((change) => change.id),
      [replacement.id],
    );
  },
);

test(
  "sync-schedules: drive causal port reuses snapshot from preceding read without duplicate download in applyPacket",
  async () => {
    const fakeDrive = createFakeDrivePorts();
    await fakeDrive.authorize();
    const drive = createDriveCausalSyncPort({
      drive: {
        ...fakeDrive,
        readRetirementMarker: () => Promise.resolve(undefined),
      },
    });
    // 1. Initial read:
    await drive.read();
    const readsAfterFirstRead = fakeDrive.requests.filter(
      (r) => r.operation === "read",
    ).length;
    assertEquals(readsAfterFirstRead, 1);

    // 2. Apply packet immediately after read:
    const change = createDatasetChange({
      id: "change-1",
      actorId: "device-1",
      sequence: 1,
      parents: [],
      dataset: emptyPortableDataset(),
    });
    await drive.applyPacket({
      generation: 1,
      heads: [change.id],
      changes: [change],
    });

    // Expect no additional remote read was issued by applyPacket
    const readsAfterApply = fakeDrive.requests.filter(
      (r) => r.operation === "read",
    ).length;
    assertEquals(readsAfterApply, 1);
  },
);

test(
  "sync-schedules: coordinator reports same-record same-field conflicts with record identity",
  async () => {
    const baseline = datasetWithExpense(
      datasetWithProject("project-shared"),
      "expense-shared",
      "project-shared",
      "-5",
    );
    const remote = createInMemoryCausalSyncPort({
      initialSnapshot: initialCausalSnapshot(),
    });
    const alpha = await client("device-alpha", baseline);
    const beta = await client("device-beta", emptyPortableDataset());
    await exchange(alpha, remote);
    await exchange(beta, remote);

    const alphaDataset = await readLocalDataset(alpha.local);
    await writeLocalDataset(alpha.local, {
      ...alphaDataset,
      expenses: alphaDataset.expenses.map((expense) => ({
        ...expense,
        description: "alpha description",
      })),
    });
    await exchange(alpha, remote);

    const betaDataset = await readLocalDataset(beta.local);
    await writeLocalDataset(beta.local, {
      ...betaDataset,
      expenses: betaDataset.expenses.map((expense) => ({
        ...expense,
        description: "beta description",
      })),
    });
    const result = await exchange(beta, remote);
    const conflict = result.conflicts.find((entry) =>
      entry.recordId === "expense-shared"
    );

    assert(conflict !== undefined, "same-field conflict is reported");
    assertEquals(conflict.recordType, "expense");
    assert(conflict.id.includes("expense-shared-description"));
    assert(conflict.relatedChangeIds.includes("device-alpha-change-0002"));
    assert(conflict.relatedChangeIds.includes("device-beta-change-0001"));
  },
);

test("sync-schedules: duplicate and out-of-order causal changes are deterministic", () => {
  const base = initialCausalSnapshot();
  const first = createDatasetChange({
    id: "change-first",
    actorId: "device-first",
    sequence: 1,
    parents: [],
    dataset: datasetWithProject("project-first"),
  });
  const second = createDatasetChange({
    id: "change-second",
    actorId: "device-second",
    sequence: 1,
    parents: [],
    dataset: datasetWithProject("project-second"),
  });
  const incoming = {
    generation: 1,
    heads: ["change-second", "change-first"],
    changes: [second, first],
    dataset: base.dataset,
  };
  const merged = mergeCausalSnapshots(base, incoming);
  const repeated = mergeCausalSnapshots(merged.snapshot, incoming);
  assertEquals(merged.appliedChangeIds, ["change-first", "change-second"]);
  assertEquals(repeated.appliedChangeIds, []);
  assertEquals(repeated.snapshot.dataset, merged.snapshot.dataset);
  assertEquals(merged.snapshot.heads, ["change-first", "change-second"]);
  assert(
    merged.snapshot.dataset.projects.some((project) =>
      project.id === "project-first"
    ),
  );
  assert(
    merged.snapshot.dataset.projects.some((project) =>
      project.id === "project-second"
    ),
  );
});

test("sync-schedules: a failed upload after pull keeps local merged data dirty for retry", async () => {
  let failUploads = 0;
  const remote = createInMemoryCausalSyncPort({
    initialSnapshot: initialCausalSnapshot(),
    beforeOperation: (operation) => {
      if (operation === "apply" && failUploads > 0) {
        failUploads -= 1;
        throw adapterError("quota", "sync.test-upload");
      }
      return Promise.resolve();
    },
  });
  const alpha = await client(
    "device-alpha",
    datasetWithProject("project-alpha"),
  );
  const beta = await client("device-beta", emptyPortableDataset());
  await exchange(alpha, remote);
  failUploads = 1;

  await assertRejects(() => exchange(beta, remote), "quota");
  assert(
    (await readLocalDataset(beta.local)).projects.some((project) =>
      project.id === "project-alpha"
    ),
  );
  await exchange(beta, remote);
  assertEquals(
    (await readLocalDataset(beta.local)).projects.map((project) => project.id),
    ["project-alpha"],
  );
});

test("sync-schedules: local commit during pending pull is retained", async () => {
  const local = createFakeLocalPort();
  await writeLocalDataset(local, datasetWithProject("project-alpha"));
  let committed = false;
  const remote = createInMemoryCausalSyncPort({
    initialSnapshot: initialCausalSnapshot(),
    beforeOperation: async (operation) => {
      if (operation === "read" && !committed) {
        committed = true;
        await writeLocalDataset(
          local,
          datasetWithExpense(
            datasetWithProject("project-alpha"),
            "expense-during-sync",
            "project-alpha",
            "-3",
          ),
        );
      }
    },
  });
  const current: Client = {
    local,
    clock: createTestClock("2026-08-24T10:00:00.000Z"),
    ids: createFakeIdPort("device-alpha"),
    deviceId: "device-alpha",
  };
  await exchange(current, remote);
  assert(
    (await readLocalDataset(local)).expenses.some((expense) =>
      expense.id === "expense-during-sync"
    ),
  );
});

test(
  "sync-schedules: malformed remote envelope can be explicitly reset and resynced",
  async () => {
    const baseDrive = createFakeDrivePorts();
    await baseDrive.authorize();
    const drive = {
      ...baseDrive,
      readRetirementMarker: () => Promise.resolve(undefined),
    };
    await drive.writeAppData({
      name: "__did-it-become-what-you-like.sync.json",
      body: "not a causal envelope",
    });
    const causal = createDriveCausalSyncPort({ drive });
    const current = await client(
      "device-recovery",
      datasetWithProject("project-recovery"),
    );
    const before = await readLocalDataset(current.local);

    await assertRejects(() => causal.read(), "corrupt-data");
    await causal.resetRemoteSyncFile();
    await exchange(current, causal);

    assertEquals(await readLocalDataset(current.local), before);
    const repaired = await baseDrive.readAppData(
      "__did-it-become-what-you-like.sync.json",
    );
    assert(repaired !== undefined);
    assert(repaired.body.includes("\"type\":\"causal-sync-envelope\""));
  },
);

test(
  "sync-schedules: corrupt local causal metadata can be rebuilt without losing records",
  async () => {
    const current = await client(
      "device-local-recovery",
      datasetWithExpense(
        datasetWithProject("project-local-recovery"),
        "expense-local-recovery",
        "project-local-recovery",
        "12.50",
      ),
    );
    const remote = createInMemoryCausalSyncPort({
      initialSnapshot: initialCausalSnapshot(),
    });
    await current.local.transaction(
      "readwrite",
      (transaction) =>
        transaction.put("sync-metadata", CAUSAL_STATE_KEY, {
          type: "s402-causal-state",
          version: 1,
          snapshot: "not-a-snapshot",
        }),
    );

    await rebuildPersistedCausalState({ local: current.local });
    await exchange(current, remote);

    const dataset = await readLocalDataset(current.local);
    assertEquals(dataset.projects.map((project) => project.id), [
      "project-local-recovery",
    ]);
    assertEquals(dataset.expenses.map((expense) => expense.id), [
      "expense-local-recovery",
    ]);
  },
);

test(
  "sync-schedules: explicit recovery deletes every duplicate remote sync file",
  async () => {
    const syncName = "__did-it-become-what-you-like.sync.json";
    const files = [
      {
        id: "sync-copy-1",
        name: syncName,
        body: "first malformed copy",
        etag: "etag-copy-1",
        updatedAt: "2026-08-24T10:00:00.000Z",
      },
      {
        id: "sync-copy-2",
        name: syncName,
        body: "second malformed copy",
        etag: "etag-copy-2",
        updatedAt: "2026-08-24T10:01:00.000Z",
      },
      {
        id: "unrelated-file",
        name: "unrelated.json",
        body: "{\"keep\":true}",
        etag: "etag-unrelated",
        updatedAt: "2026-08-24T10:02:00.000Z",
      },
    ];
    const drive = {
      readRetirementMarker: () => Promise.resolve(undefined),
      listAppData: () => Promise.resolve(files.map((file) => ({ ...file }))),
      readAppData: () =>
        Promise.reject(adapterError("corrupt-data", "drive.read")),
      writeAppData: () =>
        Promise.reject(adapterError("unsupported", "drive.write")),
      deleteAppData: (
        name: string,
        expectedEtag?: string,
      ): Promise<void> => {
        const index = files.findIndex((file) =>
          file.name === name && file.etag === expectedEtag
        );
        if (index < 0) {
          return Promise.reject(adapterError("conflict", "drive.delete"));
        }
        files.splice(index, 1);
        return Promise.resolve();
      },
    };
    const causal = createDriveCausalSyncPort({ drive });

    await causal.resetRemoteSyncFile();

    assertEquals(files.map((file) => file.name), ["unrelated.json"]);
  },
);

test(
  "sync-schedules: remote reset rejects a stale ETag without deleting the newer file",
  async () => {
    const baseDrive = createFakeDrivePorts();
    await baseDrive.authorize();
    let mutateOnRead = false;
    const drive = {
      ...baseDrive,
      readRetirementMarker: () => Promise.resolve(undefined),
      listAppData: async (
        options?: Parameters<
          typeof baseDrive.listAppData
        >[0],
      ) => {
        const files = await baseDrive.listAppData(options);
        const file = files.find((candidate) =>
          candidate.name === "__did-it-become-what-you-like.sync.json"
        );
        if (mutateOnRead && file !== undefined) {
          mutateOnRead = false;
          await baseDrive.writeAppData({
            name: file.name,
            body: "newer remote contents",
          });
        }
        return files;
      },
    };
    await baseDrive.writeAppData({
      name: "__did-it-become-what-you-like.sync.json",
      body: "stale envelope",
    });
    const causal = createDriveCausalSyncPort({ drive });
    mutateOnRead = true;

    await assertRejects(() => causal.resetRemoteSyncFile(), "conflict");
    assertEquals(
      (await baseDrive.readAppData(
        "__did-it-become-what-you-like.sync.json",
      ))?.body,
      "newer remote contents",
    );
  },
);

test("sync-schedules: offline, authorization, retirement, and registry restart are explicit", async () => {
  const offline: CausalSyncPort = {
    read: () => Promise.reject(adapterError("offline", "sync.offline")),
    exportPacket: () => Promise.reject(adapterError("offline", "sync.offline")),
    applyPacket: () => Promise.reject(adapterError("offline", "sync.offline")),
  };
  const current = await client("device-alpha", emptyPortableDataset());
  await assertRejects(() => exchange(current, offline), "offline");

  const retired = createInMemoryCausalSyncPort({
    initialSnapshot: initialCausalSnapshot(),
  });
  retired.retire();
  await assertRejects(() => exchange(current, retired), "retired");
});

test("sync-schedules: unchanged exchanges write neither Drive nor local records", async () => {
  const fakeDrive = createFakeDrivePorts();
  await fakeDrive.authorize();
  const remote = createDriveCausalSyncPort({
    drive: {
      ...fakeDrive,
      readRetirementMarker: () => Promise.resolve(undefined),
    },
  });
  const current = await client(
    "device-noop",
    datasetWithProject("project-noop"),
  );
  await exchange(current, remote);
  const writesBefore =
    fakeDrive.requests.filter((entry) => entry.operation === "write").length;
  const operationsBefore = current.local.operations.length;
  await exchange(current, remote);
  assertEquals(
    fakeDrive.requests.filter((entry) => entry.operation === "write").length,
    writesBefore,
  );
  assertEquals(
    current.local.operations.slice(operationsBefore).filter((entry) =>
      /^(put|delete):/.test(entry)
    ),
    [],
  );
});

test("sync-schedules: compact history retains ancestry and shares unchanged record versions", async () => {
  const { compactCausalSnapshot, expandCausalSnapshot } = await import(
    "./causal.ts"
  );
  const baseline = datasetWithProject("project-0");
  const projects = Array.from({ length: 100 }, (_, index) => ({
    ...baseline.projects[0],
    id: `project-${index}`,
    name: `Project ${index}`,
  }));
  let snapshot = initialCausalSnapshot({ ...baseline, projects });
  for (let index = 0; index < 20; index += 1) {
    const dataset = {
      ...snapshot.dataset,
      projects: snapshot.dataset.projects.map((project, recordIndex) =>
        recordIndex === 0 ? { ...project, name: `Edit ${index}` } : project
      ),
    };
    const change = createDatasetChange({
      id: `change-${index}`,
      actorId: "device-compact",
      sequence: index + 1,
      parents: snapshot.heads,
      dataset,
    });
    snapshot = {
      ...snapshot,
      dataset,
      heads: [change.id],
      changes: [...snapshot.changes, change],
    };
  }
  const packed = compactCausalSnapshot(snapshot);
  assertEquals(expandCausalSnapshot(packed), snapshot);
  const compactBytes = JSON.stringify(packed).length;
  const previousBytes = JSON.stringify(snapshot).length;
  assert(
    compactBytes < previousBytes / 5,
    `Expected >80% size reduction; ${compactBytes}/${previousBytes}`,
  );
  await assertRejects(
    () =>
      Promise.resolve(
        expandCausalSnapshot({ ...packed as object, dataset: [-1] }),
      ),
    "corrupt-data",
  );
});

test("sync-schedules: local v1 ancestry survives an offline first attempt and restart", async () => {
  const dataset = datasetWithProject("legacy");
  const change = createDatasetChange({
    id: "original-change",
    actorId: "previous-phone",
    sequence: 1,
    parents: [],
    dataset,
  });
  const snapshot = {
    generation: 1,
    heads: [change.id],
    changes: [change],
    dataset,
  };
  const current = await client("phone", dataset);
  await current.local.transaction("readwrite", (tx) =>
    tx.put(
      "sync-metadata",
      CAUSAL_STATE_KEY,
      JSON.parse(JSON.stringify({
        type: "s402-causal-state",
        version: 1,
        snapshot,
      })),
    ));
  const offline = createInMemoryCausalSyncPort({
    beforeOperation: async () => {
      throw adapterError("offline", "sync.offline");
    },
  });
  await assertRejects(() => exchange(current, offline), "offline");
  const state = await current.local.transaction(
    "readonly",
    (tx) => tx.get<{ version: number }>("sync-metadata", CAUSAL_STATE_KEY),
  );
  assertEquals(state?.version, 2);
  const remote = createInMemoryCausalSyncPort({ initialSnapshot: snapshot });
  const restarted = await exchange({
    ...current,
    ids: createFakeIdPort("restart"),
  }, remote);
  assertEquals(restarted.pushedChangeIds, []);
  assertEquals(restarted.snapshot.heads, [change.id]);
  assertEquals(restarted.snapshot.changes.map((entry) => entry.id), [
    change.id,
  ]);
  assertEquals(restarted.snapshot.dataset.projects, dataset.projects);
});

test("sync-schedules: legacy Drive state migrates on edit and survives a new client", async () => {
  const fakeDrive = createFakeDrivePorts();
  await fakeDrive.authorize();
  const dataset = datasetWithProject("project-legacy");
  const change = createDatasetChange({
    id: "change-legacy",
    actorId: "device-legacy",
    sequence: 1,
    parents: [],
    dataset,
  });
  const legacy = {
    generation: 1,
    heads: [change.id],
    changes: [{
      ...change,
      payload: {
        ...change.payload as object,
        fingerprint: JSON.stringify(dataset),
      },
    }],
    dataset,
  };
  await fakeDrive.writeAppData({
    name: "__did-it-become-what-you-like.sync.json",
    body: JSON.stringify({
      schemaVersion: 1,
      type: "causal-sync-envelope",
      snapshot: legacy,
    }),
  });
  const drive = {
    ...fakeDrive,
    readRetirementMarker: () => Promise.resolve(undefined),
  };
  const current = await client("device-migrate", emptyPortableDataset());
  await exchange(current, createDriveCausalSyncPort({ drive }));
  await writeLocalDataset(
    current.local,
    datasetWithProject("project-legacy", "Renamed"),
  );
  await exchange(current, createDriveCausalSyncPort({ drive }));
  const file = await fakeDrive.readAppData(
    "__did-it-become-what-you-like.sync.json",
  );
  assertEquals(JSON.parse(file!.body).schemaVersion, 2);
  assert(!file!.body.includes("fingerprint"));
  const restarted = await client("device-fresh", emptyPortableDataset());
  await exchange(restarted, createDriveCausalSyncPort({ drive }));
  assertEquals(
    (await readLocalDataset(restarted.local)).projects[0].name,
    "Renamed",
  );
});

test("sync-schedules: local edit during upload stays pending for the next exchange", async () => {
  const current = await client(
    "device-upload",
    datasetWithProject("project-upload"),
  );
  let edited = false;
  const remote = createInMemoryCausalSyncPort({
    beforeOperation: async (operation) => {
      if (operation === "apply" && !edited) {
        edited = true;
        await writeLocalDataset(
          current.local,
          datasetWithProject("project-upload", "Edited during upload"),
        );
      }
    },
  });
  const first = await exchange(current, remote);
  assert(first.pendingChangeCount > 0);
  assertEquals(
    (await readLocalDataset(current.local)).projects[0].name,
    "Edited during upload",
  );
  await exchange(current, remote);
  assertEquals(
    (await remote.read()).dataset.projects[0].name,
    "Edited during upload",
  );
});
