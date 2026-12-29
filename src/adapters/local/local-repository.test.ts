import { deepStrictEqual } from "node:assert/strict";
import { test } from "vitest";
import {
  createProjectCategoryService,
  PROJECT_ORGANIZATION_SETTINGS_KEY,
} from "../../domain/organization.ts";
import { createFakeIdPort } from "../../test-support/fakes/ports.ts";
import { runCausalExchange } from "../sync/coordinator.ts";
import {
  CAUSAL_STATE_KEY,
  compactCausalSnapshot,
  createDatasetChange,
  createInMemoryCausalSyncPort,
  initialCausalSnapshot,
  readLocalDataset,
  writeLocalDataset,
} from "../sync/causal.ts";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import {
  deleteLocalRepositoryDatabase,
  LOCAL_DATABASE_VERSION,
  openLocalRepository,
} from "./index.ts";
import { createStores, PROJECTION_STORE, projectionId } from "./schema.ts";
import { type AdapterError, isAdapterError } from "../ports/errors.ts";
import {
  CURRENT_SCHEMA_VERSION,
  DATASET_FORMAT,
  UNCATEGORIZED_CATEGORY_ID,
} from "../../domain/index.ts";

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

async function rejectsWithCode(
  operation: Promise<unknown>,
  code: string,
): Promise<AdapterError> {
  try {
    await operation;
  } catch (error) {
    assert(isAdapterError(error));
    assertEquals(error.code, code);
    return error;
  }
  throw new Error(`Expected adapter error ${code}`);
}

let testNumber = 0;

function databaseName(): string {
  testNumber += 1;
  return `did-it-become-what-you-like-l201-${testNumber}`;
}

async function withRepository<T>(
  run: (
    repository: Awaited<ReturnType<typeof openLocalRepository>>,
    name: string,
  ) => Promise<T>,
  beforeRequest?: (operation: string) => void,
): Promise<T> {
  const name = databaseName();
  await deleteLocalRepositoryDatabase(name, indexedDB).catch(() => undefined);
  const repository = await openLocalRepository({
    databaseName: name,
    deviceId: "0123456789abcdef0123456789abcdef",
    indexedDB,
    keyRange: IDBKeyRange,
    now: () => "2026-08-24T02:40:00.000Z",
    beforeRequest,
  });
  try {
    return await run(repository, name);
  } finally {
    repository.close();
    await deleteLocalRepositoryDatabase(name, indexedDB);
  }
}

function expense(id: string, projectId = "project-1") {
  return {
    schemaVersion: 1 as const,
    type: "expense" as const,
    id,
    projectId,
    categoryId: UNCATEGORIZED_CATEGORY_ID,
    date: "2026-08-24",
    amount: "-10.9",
    currency: "SEK",
    description: "",
    source: "manual" as const,
  };
}

function datasetFixture() {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    format: DATASET_FORMAT,
    projects: [{
      schemaVersion: 1 as const,
      type: "project" as const,
      id: "project-1",
      name: "Local",
      defaultCurrency: "SEK",
      archived: false,
    }],
    categories: [{
      schemaVersion: 1 as const,
      type: "category" as const,
      id: UNCATEGORIZED_CATEGORY_ID,
      name: "Uncategorized",
      sortOrder: 0,
      archived: false,
      system: true,
    }],
    expenses: [expense("expense-1")],
    receipts: [],
    receiptPurchaseLines: [],
    receiptAdjustments: [],
    barcodeObservations: [],
    barcodeAssociations: [],
    productIdentifiers: [],
    products: [],
    devices: [],
    tombstones: [],
    retirementMarkers: [],
    revisions: [],
    settings: {
      schemaVersion: 1 as const,
      type: "portable-settings" as const,
      id: "settings-portable",
      expenseDayBoundary: "03:00",
    },
  };
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function corruptDocument(name: string): Promise<void> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, LOCAL_DATABASE_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const transaction = database.transaction("repository-documents", "readwrite");
  await requestResult(
    transaction.objectStore("repository-documents").put({
      key: "current",
      schemaVersion: 1,
      savedAt: "2026-08-24T02:41:00.000Z",
      bytes: new Uint8Array([1, 2, 3, 4]),
    }),
  );
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
  database.close();
}

async function clearProjectionStore(name: string): Promise<void> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, LOCAL_DATABASE_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const transaction = database.transaction(
    "repository-projections",
    "readwrite",
  );
  await requestResult(
    transaction.objectStore("repository-projections").clear(),
  );
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
  database.close();
}

test("local-repository: fresh open, indexed query, Automerge load, and restart", async () => {
  await withRepository(async (repository, name) => {
    assertEquals(repository.databaseName, name);
    assertEquals((await repository.query("records")).length, 0);
    await repository.transaction("readwrite", async (transaction) => {
      await transaction.put("records", "expense-1", expense("expense-1"));
    });
    const indexed = await repository.query("records", {
      index: "projectId",
      equals: "project-1",
    });
    assertEquals(indexed.map((entry) => entry.key), ["expense-1"]);
    const document = await repository.loadDocument();
    assert(document.records["[\"records\",\"expense-1\"]"] !== undefined);
    repository.close();
    const restarted = await openLocalRepository({
      databaseName: name,
      deviceId: "0123456789abcdef0123456789abcdef",
      indexedDB,
      keyRange: IDBKeyRange,
    });
    try {
      assertEquals((await restarted.query("records")).length, 1);
      assert(
        (await restarted.loadDocument())
          .records["[\"records\",\"expense-1\"]"] !==
          undefined,
        "restart must hydrate the Automerge document",
      );
    } finally {
      restarted.close();
    }
  });
});

test("local-repository: multi-record transactions roll back without leaking errors", async () => {
  await withRepository(async (repository) => {
    const secret = "receipt-api-key-should-not-escape";
    await rejectsWithCode(
      repository.transaction("readwrite", async (transaction) => {
        await transaction.put(
          "records",
          "expense-rollback",
          expense("expense-rollback"),
        );
        throw new Error(secret);
      }),
      "unknown",
    );
    assertEquals((await repository.query("records")).length, 0);
    try {
      await repository.transaction("readwrite", () => {
        throw new Error(secret);
      });
    } catch (error) {
      assert(
        !String(error).includes(secret),
        "adapter failures must redact messages",
      );
    }
  });
});

test("local-repository: concurrent offline commits converge locally", async () => {
  await withRepository(async (repository) => {
    await Promise.all([
      repository.transaction("readwrite", async (transaction) => {
        await transaction.put("records", "expense-a", expense("expense-a"));
      }),
      repository.transaction("readwrite", async (transaction) => {
        await transaction.put("records", "expense-b", expense("expense-b"));
      }),
    ]);
    assertEquals(
      (await repository.query("records")).map((entry) => entry.key),
      ["expense-a", "expense-b"],
    );
    assertEquals(
      Object.keys((await repository.loadDocument()).records).length,
      2,
    );
  });
});

test("local-repository: every supported dataset migration fixture is atomic", async () => {
  await withRepository(async (repository) => {
    const current = datasetFixture();
    const legacy = { ...current, schemaVersion: 0, format: undefined };
    await repository.importDataset(JSON.stringify(legacy), "replace");
    const migrated = JSON.parse(await repository.exportDataset()) as {
      schemaVersion: number;
      settings: { expenseDayBoundary: string };
    };
    assertEquals(migrated.schemaVersion, 1);
    assertEquals(migrated.settings.expenseDayBoundary, "03:00");

    await repository.importDataset(JSON.stringify(current), "merge");
    await rejectsWithCode(
      repository.importDataset(
        JSON.stringify({ ...current, schemaVersion: 99 }),
        "replace",
      ),
      "invalid-request",
    );
    assertEquals(JSON.parse(await repository.exportDataset()).schemaVersion, 1);
  });
});

test("local-repository: corruption restores the latest valid backup and projections", async () => {
  const name = databaseName();
  await deleteLocalRepositoryDatabase(name, indexedDB).catch(() => undefined);
  const repository = await openLocalRepository({
    databaseName: name,
    deviceId: "0123456789abcdef0123456789abcdef",
    indexedDB,
    keyRange: IDBKeyRange,
  });
  await repository.transaction("readwrite", async (transaction) => {
    await transaction.put("records", "expense-old", expense("expense-old"));
  });
  await repository.transaction("readwrite", async (transaction) => {
    await transaction.put("records", "expense-new", expense("expense-new"));
  });
  repository.close();
  await corruptDocument(name);
  const recovered = await openLocalRepository({
    databaseName: name,
    deviceId: "0123456789abcdef0123456789abcdef",
    indexedDB,
    keyRange: IDBKeyRange,
  });
  try {
    assertEquals(recovered.recovery, { recovered: true, source: "backup" });
    assertEquals((await recovered.query("records")).map((entry) => entry.key), [
      "expense-old",
    ]);
    assertEquals(
      (await recovered.query("records", {
        index: "projectId",
        equals: "project-1",
      })).map((entry) => entry.key),
      ["expense-old"],
    );
  } finally {
    recovered.close();
    await deleteLocalRepositoryDatabase(name, indexedDB);
  }
});

test("local-repository: quota/failure injection leaves prior records intact", async () => {
  const name = databaseName();
  await deleteLocalRepositoryDatabase(name, indexedDB).catch(() => undefined);
  let fail = false;
  const repository = await openLocalRepository({
    databaseName: name,
    deviceId: "0123456789abcdef0123456789abcdef",
    indexedDB,
    keyRange: IDBKeyRange,
    beforeRequest: (operation) => {
      if (fail && operation === "local.value.put") {
        throw new Error("quota receipt secret");
      }
    },
  });
  try {
    await repository.transaction("readwrite", async (transaction) => {
      await transaction.put("records", "stable", expense("stable"));
    });
    fail = true;
    await rejectsWithCode(
      repository.transaction("readwrite", async (transaction) => {
        await transaction.put("records", "failed", expense("failed"));
      }),
      "unknown",
    );
    fail = false;
    assertEquals(
      (await repository.query("records")).map((entry) => entry.key),
      ["stable"],
    );
  } finally {
    repository.close();
    await deleteLocalRepositoryDatabase(name, indexedDB);
  }
});

test("local-repository: native quota errors expose a bounded diagnostic", async () => {
  const name = databaseName();
  await deleteLocalRepositoryDatabase(name, indexedDB).catch(() => undefined);
  const repository = await openLocalRepository({
    databaseName: name,
    deviceId: "0123456789abcdef0123456789abcdef",
    indexedDB,
    keyRange: IDBKeyRange,
    beforeRequest: (operation) => {
      if (operation === "local.value.put") {
        throw new DOMException("storage quota", "QuotaExceededError");
      }
    },
  });
  try {
    const error = await rejectsWithCode(
      repository.transaction("readwrite", async (transaction) => {
        await transaction.put("records", "quota", expense("quota"));
      }),
      "quota",
    );
    assertEquals(error.operation, "local.quota_exceeded");
  } finally {
    repository.close();
    await deleteLocalRepositoryDatabase(name, indexedDB);
  }
});

test("local-repository: revisions and tombstones survive restart", async () => {
  await withRepository(async (repository) => {
    await repository.transaction("readwrite", async (transaction) => {
      await transaction.put("records", "deletable", expense("deletable"));
      await transaction.delete("records", "deletable");
    });
    assertEquals((await repository.query("records")).length, 0);
    const tombstones = await repository.query("sync-metadata", {
      index: "type",
      equals: "local-tombstone",
    });
    assertEquals(tombstones.map((entry) => entry.key), [
      "tombstone:records:deletable",
    ]);
    const document = await repository.loadDocument();
    assert(document.tombstones["[\"records\",\"deletable\"]"] !== undefined);
  });
});

test("local-repository: projection rebuild is deterministic", async () => {
  await withRepository(async (repository, name) => {
    await repository.transaction("readwrite", async (transaction) => {
      await transaction.put("records", "expense-b", expense("expense-b"));
      await transaction.put("records", "expense-a", expense("expense-a"));
    });
    await clearProjectionStore(name);
    assertEquals(
      (await repository.query("records", {
        index: "projectId",
        equals: "project-1",
      })).length,
      0,
    );
    await repository.rebuildProjections();
    assertEquals(
      (await repository.query("records", {
        index: "projectId",
        equals: "project-1",
      })).map((entry) => entry.key),
      ["expense-a", "expense-b"],
    );
  });
});

test("local repository notifies record commits only after success and excludes sync writes", async () => {
  await withRepository(async (repository) => {
    let commits = 0;
    const unsubscribe = repository.subscribeRecords!(() => {
      commits += 1;
    });
    await repository.transaction("readwrite", async (transaction) => {
      await transaction.put(
        "records",
        "expense-commit",
        expense("expense-commit"),
      );
      assertEquals(commits, 0);
    });
    assertEquals(commits, 1);
    await repository.transaction(
      "readwrite",
      (transaction) => transaction.put("sync-metadata", "metadata", {}),
    );
    await repository.transaction(
      "readwrite",
      (transaction) =>
        transaction.put("records", "expense-sync", expense("expense-sync")),
      { origin: "sync" },
    );
    try {
      await repository.transaction("readwrite", async (transaction) => {
        await transaction.put(
          "records",
          "expense-abort",
          expense("expense-abort"),
        );
        throw new Error("rollback");
      });
    } catch { /* Expected rollback. */ }
    assertEquals(commits, 1);
    unsubscribe();
    await repository.transaction(
      "readwrite",
      (transaction) => transaction.delete("records", "expense-commit"),
    );
    assertEquals(commits, 1);
  });
});

test("local repository serializes the document once per record transaction and skips metadata reads", async () => {
  const operations: string[] = [];
  await withRepository(async (repository) => {
    operations.length = 0;
    await repository.transaction("readwrite", async (transaction) => {
      await transaction.put(
        "records",
        "expense-first",
        expense("expense-first"),
      );
      await transaction.put(
        "records",
        "expense-second",
        expense("expense-second"),
      );
    });
    assertEquals(
      operations.filter((operation) => operation === "local.document.put")
        .length,
      1,
    );
    assertEquals(
      operations.filter((operation) => operation === "local.document.get")
        .length,
      1,
    );
    operations.length = 0;
    await repository.transaction(
      "readonly",
      (transaction) => transaction.get("sync-metadata", "missing"),
    );
    assert(!operations.includes("local.document.get"));
    assert(!operations.includes("local.document.put"));
    operations.length = 0;
    await repository.transaction("readwrite", async (transaction) => {
      await transaction.put("workflow-snapshots", "draft-1", {
        step: "review",
      });
      await transaction.delete("workflow-snapshots", "draft-1");
    });
    assert(!operations.includes("local.document.backup-read"));
    assert(!operations.includes("local.document.get"));
    assert(!operations.includes("local.document.put"));
    assert(!operations.includes("local.projection.list"));
    operations.length = 0;
    await repository.transaction("readwrite", async (transaction) => {
      await transaction.put(
        "records",
        "expense-third",
        expense("expense-third"),
      );
      await transaction.put("records", "expense-first", {
        ...expense("expense-first"),
        description: "Updated",
      });
    });
    assert(!operations.includes("local.projection.list"));
    const document = await repository.loadDocument();
    assertEquals(Object.keys(document.records).length, 3);
  }, (operation) => {
    operations.push(operation);
  });
});

test("local-repository: abort rolls back an obsolete draft before discard", async () => {
  const operations: string[] = [];
  let controller: AbortController | undefined;
  await withRepository(async (repository) => {
    operations.length = 0;
    controller = new AbortController();
    await rejectsWithCode(
      repository.transaction("readwrite", async (tx) => {
        await tx.put("workflow-snapshots", "cancelled-draft", { revision: 1 });
      }, { signal: controller.signal }),
      "aborted",
    );
    controller = undefined;
    assertEquals(await repository.query("workflow-snapshots"), []);
    await repository.transaction(
      "readwrite",
      (tx) => tx.delete("workflow-snapshots", "cancelled-draft"),
    );
    assert(!operations.includes("local.document.get"));
    assert(!operations.includes("local.document.put"));
  }, (operation) => {
    operations.push(operation);
    if (operation === "local.value.put") controller?.abort();
  });
});

test("local-repository: indexed matches are queued together with stable order and isolated values", async () => {
  let reads = 0;
  let firstBatchReads: number | undefined;
  await withRepository(async (repository) => {
    await repository.transaction("readwrite", async (tx) => {
      for (const id of ["z-last", "a-first", "m-middle"]) {
        await tx.put("records", id, expense(id));
      }
    });
    reads = 0;
    const matches = await repository.query("records", {
      index: "projectId",
      equals: "project-1",
      limit: 2,
    });
    assertEquals(firstBatchReads, 3);
    assertEquals(matches.map((entry) => entry.key), ["a-first", "m-middle"]);
    (matches[0].value as { description: string }).description =
      "Mutated result";
    const fresh = await repository.query("records", {
      index: "projectId",
      equals: "project-1",
    });
    assertEquals((fresh[0].value as { description: string }).description, "");
    assertEquals(
      (await repository.query("records", {
        index: "projectId",
        equals: "missing",
      })).length,
      0,
    );
  }, (operation) => {
    if (operation !== "local.value.query") return;
    reads += 1;
    if (reads === 1) queueMicrotask(() => firstBatchReads = reads);
  });
});

test("local-repository: editing a record replaces only its projections and rolls back atomically", async () => {
  let fail = false;
  const operations: string[] = [];
  await withRepository(async (repository) => {
    await repository.transaction("readwrite", async (tx) => {
      await tx.put("records", "expense-a", expense("expense-a"));
      await tx.put("records", "expense-b", expense("expense-b"));
    });
    const byProject = (projectId: string) =>
      repository.query("records", { index: "projectId", equals: projectId });
    const move = (projectId: string) =>
      repository.transaction(
        "readwrite",
        (tx) => tx.put("records", "expense-a", expense("expense-a", projectId)),
      );

    operations.length = 0;
    await move("project-2");
    assert(operations.includes("local.projection.keys"));
    assert(!operations.includes("local.projection.list"));
    assertEquals((await byProject("project-1")).map((entry) => entry.key), [
      "expense-b",
    ]);
    assertEquals((await byProject("project-2")).map((entry) => entry.key), [
      "expense-a",
    ]);

    const metadata = await repository.query("sync-metadata");
    assert(
      metadata.some((entry) =>
        entry.key === "revision:records:expense-a" &&
        (entry.value as { revision?: number }).revision === 2
      ),
    );
    fail = true;
    await rejectsWithCode(move("project-3"), "unknown");
    assertEquals(await byProject("project-3"), []);
    assertEquals((await byProject("project-2")).map((entry) => entry.key), [
      "expense-a",
    ]);
    assertEquals(await repository.query("sync-metadata"), metadata);
  }, (operation) => {
    operations.push(operation);
    if (fail && operation === "local.document.put") {
      throw new Error(
        "injected failure after projections and revisions changed",
      );
    }
  });
});

test("local-repository: a committed document can be reused after rollback and concurrent writes", async () => {
  let fail = false;
  await withRepository(async (first, name) => {
    // Both connections deliberately use the same clock. The stored bytes
    // must identify the document even if the modification times match.
    const second = await openLocalRepository({
      databaseName: name,
      indexedDB,
      keyRange: IDBKeyRange,
      now: () => "2026-08-24T02:40:00.000Z",
    });
    const save = (
      repository: typeof first,
      id: string,
      projectId = "project-1",
    ) =>
      repository.transaction(
        "readwrite",
        (tx) => tx.put("records", id, expense(id, projectId)),
      );
    try {
      await save(first, "expense-a");
      fail = true;
      await rejectsWithCode(
        save(first, "expense-a", "failed-project"),
        "unknown",
      );
      fail = false;
      await save(first, "expense-b");

      await Promise.all([
        save(second, "expense-c"),
        save(first, "expense-d"),
      ]);
      const reopened = await openLocalRepository({
        databaseName: name,
        indexedDB,
      });
      try {
        const stored = (await reopened.query("records")).map(({ key, value }) =>
          [JSON.stringify(["records", key]), value] as const
        );
        const document = await reopened.loadDocument();
        assertEquals(
          Object.keys(document.records).sort(),
          stored.map(([key]) => key),
        );
        for (const [key, value] of stored) {
          deepStrictEqual(document.records[key], value);
        }
        assertEquals(stored.map(([, value]) => value), [
          expense("expense-a"),
          expense("expense-b"),
          expense("expense-c"),
          expense("expense-d"),
        ]);
      } finally {
        reopened.close();
      }
    } finally {
      second.close();
    }
  }, (operation) => {
    if (fail && operation === "local.document.put") throw new Error("rollback");
  });
});

test("local-repository: v2 records and projections survive adding the record index", async () => {
  const name = databaseName();
  const stored = expense("expense-upgrade");
  const open = indexedDB.open(name, 2);
  open.onupgradeneeded = () => {
    const tx = open.transaction!;
    createStores(open.result, tx, 0);
    const projections = tx.objectStore(PROJECTION_STORE);
    projections.deleteIndex("by-record");
    tx.objectStore("records").put({ key: stored.id, value: stored });
    projections.put({
      id: projectionId("records", "projectId", stored.projectId, stored.id),
      collection: "records",
      index: "projectId",
      value: stored.projectId,
      key: stored.id,
    });
  };
  (await requestResult(open)).close();
  const repo = await openLocalRepository({
    databaseName: name,
    indexedDB,
    keyRange: IDBKeyRange,
  });
  try {
    const byProject = (projectId: string) =>
      repo.query("records", { index: "projectId", equals: projectId });
    assertEquals(
      (await byProject(stored.projectId)).map(({ value }) => value),
      [stored],
    );
    await repo.transaction(
      "readwrite",
      (tx) =>
        tx.put("records", stored.id, {
          ...stored,
          projectId: "project-upgraded",
        }),
    );
    assertEquals(await byProject(stored.projectId), []);
    assertEquals((await byProject("project-upgraded")).map(({ key }) => key), [
      stored.id,
    ]);
  } finally {
    repo.close();
    await deleteLocalRepositoryDatabase(name, indexedDB);
  }
});

test("local-repository: batched refresh validates one snapshot across a queued external write", async () => {
  let scheduleWrite: (() => void) | undefined;
  let pageCount = 0;
  await withRepository(async (repository, name) => {
    const service = createProjectCategoryService(repository);
    await service.getState();
    const records = Array.from(
      { length: 125 },
      (_, i) => expense(`expense-batch-${i}`),
    );
    await repository.transaction("readwrite", async (tx) => {
      for (const record of records) await tx.put("records", record.id, record);
    });
    const baseline = await createProjectCategoryService(repository).getState();
    const last = records.at(-1)!;
    const other = await openLocalRepository({
      databaseName: name,
      indexedDB,
      keyRange: IDBKeyRange,
    });
    try {
      let write: Promise<unknown> | undefined;
      scheduleWrite = () => {
        write = other.transaction(
          "readwrite",
          (tx) => tx.put("records", last.id, { ...last, amount: "-41" }),
        );
      };
      const first = await service.getState({ batchRecords: true });
      assert(pageCount > 1);
      assertEquals(first.expenses, baseline.expenses);
      assert(write);
      await write;
      const latest = await service.getState({ batchRecords: true });
      assertEquals(
        latest.expenses.find(({ id }) => id === last.id)?.amount,
        "-41",
      );

      await other.transaction(
        "readwrite",
        (tx) => tx.put("records", last.id, { ...last, amount: "invalid" }),
      );
      let rejected = false;
      try {
        await service.getState({ batchRecords: true });
      } catch {
        rejected = true;
      }
      assert(rejected, "an invalid later record must reject the whole refresh");
    } finally {
      other.close();
    }
  }, (operation) => {
    if (operation !== "local.records.batch") return;
    pageCount += 1;
    const start = scheduleWrite;
    scheduleWrite = undefined;
    start?.();
  });
});

test("local-repository: an unchanged record snapshot still observes another tab's project selection", async () => {
  let batches = 0;
  await withRepository(async (repository, name) => {
    const dataset = datasetFixture();
    const projects = [
      ...dataset.projects,
      { ...dataset.projects[0], id: "project-second", name: "Second" },
    ];
    await writeLocalDataset(repository, { ...dataset, projects });
    const service = createProjectCategoryService(repository);
    const initial = await service.getState({
      batchRecords: true,
      reuseView: true,
    });
    assert(batches > 0);

    batches = 0;
    const otherTab = await openLocalRepository({
      databaseName: name,
      indexedDB,
      keyRange: IDBKeyRange,
    });
    try {
      await otherTab.transaction(
        "readwrite",
        (tx) =>
          tx.put("settings", PROJECT_ORGANIZATION_SETTINGS_KEY, {
            orderedProjectIds: projects.map(({ id }) => id),
            lastSelectedProjectId: "project-second",
          }),
      );
      const next = await service.getState({
        batchRecords: true,
        reuseView: true,
      });
      assertEquals(next.selectedProjectId, "project-second");
      assertEquals(next.expenses, initial.expenses);
      assert(next !== initial);
      assertEquals(batches, 0);
      const repeated = await service.getState({
        batchRecords: true,
        reuseView: true,
      });
      assert(repeated === next, "an unchanged view must not rebuild UI state");
    } finally {
      otherTab.close();
    }
  }, (operation) => {
    if (operation === "local.records.batch") batches += 1;
  });
});

test("local-repository: a committed expense advances only the matching snapshot", async () => {
  let batches = 0;
  let fail = false;
  await withRepository(async (repository, name) => {
    const service = createProjectCategoryService(repository);
    await service.getState();
    const save = (record: ReturnType<typeof expense>) =>
      repository.transaction("readwrite", async (tx) => {
        const before = await tx.recordsVersion?.();
        await tx.put("records", record.id, record);
        const after = await tx.recordsVersion?.();
        assert(before && after && before !== after);
        return { before, after };
      });
    const first = expense("expense-a");
    service.acceptCommittedExpense?.(first, await save(first));
    assertEquals((await service.getState({ batchRecords: true })).expenses, [
      first,
    ]);
    assertEquals(batches, 0);
    assertEquals((await service.getState({ batchRecords: true })).expenses, [
      first,
    ]);
    assertEquals(batches, 0);

    fail = true;
    await rejectsWithCode(save(expense("expense-aborted")), "unknown");
    fail = false;
    assertEquals((await service.getState({ batchRecords: true })).expenses, [
      first,
    ]);
    assertEquals(batches, 0);
    batches = 0;

    const other = await openLocalRepository({
      databaseName: name,
      indexedDB,
      keyRange: IDBKeyRange,
    });
    try {
      const external = { ...first, amount: "-42" };
      await other.transaction(
        "readwrite",
        (tx) => tx.put("records", first.id, external),
      );
      const next = expense("expense-b");
      service.acceptCommittedExpense?.(next, await save(next));
      assertEquals(
        (await service.getState({ batchRecords: true })).expenses,
        [external, next],
      );
      assert(batches > 0);

      batches = 0;
      const third = expense("expense-c");
      service.acceptCommittedExpense?.(third, await save(third));
      const late = { ...external, amount: "-43" };
      await other.transaction(
        "readwrite",
        (tx) => tx.put("records", late.id, late),
      );
      assertEquals(
        (await service.getState({ batchRecords: true })).expenses,
        [late, next, third],
      );
      assert(batches > 0, "a write after our commit must also invalidate it");
    } finally {
      other.close();
    }
  }, (operation) => {
    if (operation === "local.records.batch") batches += 1;
    if (fail && operation === "local.document.put") throw new Error("rollback");
  });
});

test("sync scans records once unless a peer commits during download or upload", async () => {
  const calls: string[] = [];
  await withRepository(async (repository, name) => {
    await writeLocalDataset(repository, datasetFixture());
    const writer = await openLocalRepository({
      databaseName: name,
      indexedDB,
      keyRange: IDBKeyRange,
    });
    try {
      let edit = false;
      const remote = createInMemoryCausalSyncPort({
        beforeOperation: async (operation) => {
          if (!edit) return;
          const item = {
            ...expense("expense-1"),
            description: operation === "read" ? "During pull" : "During upload",
          };
          await writer.transaction(
            "readwrite",
            (tx) => tx.put("records", item.id, item),
          );
        },
      });
      const exchange = {
        local: repository,
        remote,
        deviceId: repository.deviceId,
        ids: createFakeIdPort(repository.deviceId),
        now: () => "2026-08-24T02:40:00.000Z",
      };
      await runCausalExchange(exchange);
      calls.length = 0;
      const clean = await runCausalExchange(exchange);
      assertEquals(clean.pushedChangeIds, []);
      assertEquals(calls.filter((op) => op === "local.value.query").length, 1);
      assertEquals(calls.filter((op) => op === "local.value.get").length, 1);
      assert(!calls.includes("local.value.put"));

      edit = true;
      calls.length = 0;
      const changed = await runCausalExchange(exchange);
      edit = false;
      assertEquals(calls.filter((op) => op === "local.value.query").length, 3);
      assertEquals(changed.pendingChangeCount, 1);
      assertEquals(
        changed.snapshot.dataset.expenses[0].description,
        "During upload",
      );
      assertEquals(
        (await remote.read()).dataset.expenses[0].description,
        "During pull",
      );
      const next = await runCausalExchange(exchange);
      assertEquals(next.pendingChangeCount, 0);
      assertEquals(next.pushedChangeIds, changed.snapshot.heads);
      assertEquals(
        (await remote.read()).dataset.expenses[0].description,
        "During upload",
      );
    } finally {
      writer.close();
    }
  }, (op) => calls.push(op));
});

test("a second tab that already synced the edit during download owns its sole change ID", async () => {
  await withRepository(async (repository, name) => {
    await writeLocalDataset(repository, datasetFixture());
    const writer = await openLocalRepository({
      databaseName: name,
      indexedDB,
      keyRange: IDBKeyRange,
    });
    try {
      const remote = createInMemoryCausalSyncPort();
      const request = {
        local: repository,
        remote,
        deviceId: repository.deviceId,
        ids: createFakeIdPort("first"),
        now: () => "2026-08-24T02:40:00.000Z",
      };
      await runCausalExchange(request);
      const result = await runCausalExchange({
        ...request,
        remote: {
          ...remote,
          read: async (options) => {
            const item = { ...expense("expense-1"), amount: "-16" };
            await writer.transaction(
              "readwrite",
              (tx) => tx.put("records", item.id, item),
            );
            await runCausalExchange({
              ...request,
              local: writer,
              ids: createFakeIdPort("second"),
            });
            return remote.read(options);
          },
        },
      });
      assertEquals(result.pushedChangeIds, []);
      assertEquals(result.snapshot.changes.map((change) => change.id), [
        "first-change-0001",
        "second-change-0001",
      ]);
      assertEquals(result.snapshot.heads, ["second-change-0001"]);
      assertEquals(result.snapshot.dataset.expenses[0].amount, "-16");
      assertEquals(result.pendingChangeCount, 0);
    } finally {
      writer.close();
    }
  });
});

test("a replacement committed during download invalidates the old exchange before upload", async () => {
  await withRepository(async (repository) => {
    await writeLocalDataset(repository, datasetFixture());
    const replacement = datasetFixture();
    replacement.expenses[0].amount = "-90";
    const snapshot = { ...initialCausalSnapshot(replacement), generation: 2 };
    let uploads = 0;
    const remote = createInMemoryCausalSyncPort({
      beforeOperation: async (operation) => {
        if (operation === "apply") {
          uploads++;
          return;
        }
        await repository.transaction("readwrite", async (tx) => {
          await tx.put(
            "records",
            replacement.expenses[0].id,
            replacement.expenses[0],
          );
          await tx.put("sync-metadata", CAUSAL_STATE_KEY, {
            type: "s402-causal-state",
            version: 2,
            snapshot: compactCausalSnapshot(snapshot),
          });
        });
      },
    });
    const request = {
      local: repository,
      remote,
      deviceId: repository.deviceId,
      ids: createFakeIdPort("first"),
      now: () => "2026-08-24T02:40:00.000Z",
    };
    await rejectsWithCode(runCausalExchange(request), "unavailable");
    assertEquals(uploads, 0);
    assertEquals(
      (await readLocalDataset(repository)).expenses[0].amount,
      "-90",
    );
    const retried = await runCausalExchange({
      ...request,
      remote: createInMemoryCausalSyncPort({ initialSnapshot: snapshot }),
    });
    assertEquals(retried.snapshot.generation, 2);
    assertEquals(retried.pushedChangeIds, []);
    assertEquals(retried.snapshot.dataset.expenses[0].amount, "-90");
  });
});

test("records and metadata returned from IndexedDB stay isolated from callers", async () => {
  await withRepository(async (repository) => {
    const item = expense("expense-1");
    await repository.transaction("readwrite", async (tx) => {
      await tx.put("records", item.id, item);
      await tx.put("sync-metadata", "test-array", { refs: [1, 2, 3] });
    });
    await repository.transaction("readonly", async (tx) => {
      const first = await tx.get<{ refs: number[] }>(
        "sync-metadata",
        "test-array",
      );
      first!.refs.pop();
      assertEquals(await tx.get("sync-metadata", "test-array"), {
        refs: [1, 2, 3],
      });
      for (const query of [{}, { index: "type", equals: "expense" }]) {
        const [copy] = await tx.query<typeof item>("records", query);
        copy.value.description = "edited by caller";
        assertEquals(await tx.get("records", item.id), item);
      }
    });
  });
});

test("sync reconciliation rolls back records and causal metadata together", async () => {
  let rejectCommit = false;
  await withRepository(async (repository) => {
    await writeLocalDataset(repository, datasetFixture());
    const baseline = await readLocalDataset(repository);
    const incoming = expense("expense-remote");
    const dataset = { ...baseline, expenses: [...baseline.expenses, incoming] };
    const base = initialCausalSnapshot(dataset);
    const change = createDatasetChange({
      id: "change-remote",
      actorId: "device-remote",
      sequence: 1,
      parents: [],
      dataset,
    });
    const transport = createInMemoryCausalSyncPort({
      initialSnapshot: { ...base, heads: [change.id], changes: [change] },
    });
    const readMetadata = () =>
      repository.transaction(
        "readonly",
        (tx) => tx.get("sync-metadata", CAUSAL_STATE_KEY),
      );
    let beforePull: Awaited<ReturnType<typeof readMetadata>>;
    const exchange = {
      local: repository,
      remote: {
        ...transport,
        read: async () => {
          beforePull = await readMetadata();
          rejectCommit = true;
          return transport.read();
        },
      },
      deviceId: repository.deviceId,
      ids: createFakeIdPort(repository.deviceId),
      now: () => "2026-08-24T02:40:00.000Z",
    };
    await rejectsWithCode(runCausalExchange(exchange), "unknown");
    assertEquals(await readLocalDataset(repository), baseline);
    assertEquals(await readMetadata(), beforePull);
    rejectCommit = false;
    await runCausalExchange({ ...exchange, remote: transport });
    const after = await readLocalDataset(repository);
    assertEquals(after.expenses.filter(({ id }) => id === incoming.id), [
      incoming,
    ]);
    assert(after.expenses.length === baseline.expenses.length + 1);
  }, (operation) => {
    if (rejectCommit && operation === "local.document.put") {
      throw new Error("rollback sync");
    }
  });
});

test("a batch shares one backup, preserves non-indexed queries and rolls back together", async () => {
  let backups = 0;
  let projections = 0;
  let fail = false;
  await withRepository(async (repository) => {
    const writeBatch = (project: string) =>
      repository.transaction("readwrite", async (tx) => {
        await Promise.all(
          Array.from({ length: 32 }, (_, i) =>
            tx.put("records", "e-" + i, {
              ...expense("e-" + i, project),
              description: i === 5 ? "Smör 田" : "Food",
            })),
        );
      });
    await writeBatch("project-1");
    assertEquals(backups, 1);
    assert(
      projections < 32 * 8,
      "Restoring expenses should not index every scalar",
    );
    assertEquals(
      (await repository.query("records", {
        index: "description",
        equals: "Smör 田",
      })).map((row) => row.key),
      ["e-5"],
    );
    assertEquals(
      (await repository.query("records", {
        index: "projectId",
        equals: "project-1",
      })).length,
      32,
    );
    fail = true;
    await rejectsWithCode(writeBatch("project-2"), "unknown");
    assertEquals(
      (await repository.query("records", {
        index: "projectId",
        equals: "project-1",
      })).length,
      32,
    );
    assertEquals(
      await repository.query("records", {
        index: "projectId",
        equals: "project-2",
      }),
      [],
    );
  }, (operation) => {
    if (operation === "local.backup.write") backups++;
    if (operation === "local.projection.put") projections++;
    if (fail && operation === "local.document.put") {
      throw new Error("storage failure");
    }
  });
});
