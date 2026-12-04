import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { createActor } from "xstate";
import { createManualExpenseMachine } from "../../actors/manual-expense.ts";
import { UNCATEGORIZED_CATEGORY_ID } from "../../domain/index.ts";
import {
  createProjectCategoryService,
  type ProjectCategoryService,
} from "../../domain/organization.ts";
import { deleteLocalRepositoryDatabase, openLocalRepository } from "./index.ts";

declare const Deno: {
  test(name: string, fn: () => void | Promise<void>): void;
};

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

import { waitForActorState } from "../../test-support/index.ts";

let sequence = 0;

function databaseName(): string {
  sequence += 1;
  return `did-it-become-what-you-like-l204-manual-${sequence}`;
}

const project = {
  schemaVersion: 1 as const,
  type: "project" as const,
  id: "project-integration-manual",
  name: "Integration manual",
  defaultCurrency: "SEK" as const,
  archived: false,
};

async function withRepository<T>(
  run: (
    repository: Awaited<ReturnType<typeof openLocalRepository>>,
    service: ProjectCategoryService,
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
    now: () => "2026-08-24T12:00:00.000Z",
    ...(beforeRequest === undefined ? {} : { beforeRequest }),
  });
  const service = createProjectCategoryService(repository, {
    deviceId: "device-manual-integration",
    now: () => "2026-08-24T12:00:00.000Z",
  });
  try {
    return await run(repository, service);
  } finally {
    repository.close();
    await deleteLocalRepositoryDatabase(name, indexedDB);
  }
}

function createActorFor(
  repository: Awaited<ReturnType<typeof openLocalRepository>>,
  service: ProjectCategoryService,
  key: string,
) {
  return createActor(
    createManualExpenseMachine({
      local: repository,
      organization: service,
      clock: { now: () => "2026-08-24T12:00:00.000Z" },
      ids: { next: () => "expense-integration" },
    }),
    { input: { persistenceKey: key } },
  ).start();
}

Deno.test("manual-save integration: local commit is atomic and clears durable draft", async () => {
  const operations: string[] = [];
  await withRepository(async (repository, service) => {
    await service.commitProject({ type: "create", project });
    const actor = createActorFor(
      repository,
      service,
      "workflow:integration-save",
    );
    actor.send({ type: "expense.open" });
    await waitForActorState(actor, "editing");
    const draft = actor.getSnapshot().context.draft;
    assert(draft !== null);
    actor.send({
      type: "expense.change",
      draft: {
        ...draft,
        amount: "0008.40",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        merchant: "Integration shop",
      },
    });
    await waitForActorState(actor, "editing");
    operations.length = 0;
    actor.send({ type: "expense.submit" });
    await waitForActorState(actor, "saved");
    assertEquals(actor.getSnapshot().value, "saved");
    const result = actor.getSnapshot().context.result;
    assert(result !== null);
    assertEquals(result.expense.amount, "-8.4");
    assertEquals(result.expense.merchant, "Integration shop");
    assert(
      !operations.includes("local.value.query"),
      "saving should validate references by key",
    );
    const state = await service.getState();
    assertEquals(state.expenses.length, 1);
    assertEquals(state.expenses[0]?.id, "expense-integration");
    assertEquals(
      await repository.query("workflow-snapshots"),
      [],
    );
    actor.stop();
  }, (operation) => operations.push(operation));
});

Deno.test("manual-save integration: repository failure retains draft and retry commits", async () => {
  let failWrites = false;
  await withRepository(async (repository, service) => {
    await service.commitProject({ type: "create", project });
    const actor = createActorFor(
      repository,
      service,
      "workflow:integration-retry",
    );
    actor.send({ type: "expense.open" });
    await waitForActorState(actor, "editing");
    const draft = actor.getSnapshot().context.draft;
    assert(draft !== null);
    actor.send({ type: "expense.change", draft: { ...draft, amount: "2.00" } });
    await waitForActorState(actor, "editing");
    failWrites = true;
    actor.send({ type: "expense.submit" });
    await waitForActorState(actor, "saveFailed");
    assertEquals(actor.getSnapshot().value, "saveFailed");
    assert(actor.getSnapshot().context.draft !== null);
    failWrites = false;
    actor.send({ type: "expense.retry" });
    await waitForActorState(actor, "saved");
    assertEquals(actor.getSnapshot().value, "saved");
    assertEquals((await service.getState()).expenses[0]?.amount, "-2");
    actor.stop();
  }, (operation) => {
    if (failWrites && operation === "local.value.put") {
      throw new Error("injected manual save failure");
    }
  });
});

Deno.test("manual-save integration: a project archived after opening blocks the commit", async () => {
  await withRepository(async (repository, service) => {
    await service.commitProject({ type: "create", project });
    const key = "workflow:integration-archive";
    const actor = createActorFor(repository, service, key);
    actor.send({ type: "expense.open" });
    await waitForActorState(actor, "editing");
    const draft = actor.getSnapshot().context.draft;
    assert(draft !== null);
    actor.send({ type: "expense.change", draft: { ...draft, amount: "2.00" } });
    await waitForActorState(actor, "editing");

    await repository.transaction(
      "readwrite",
      (tx) => tx.put("records", project.id, { ...project, archived: true }),
    );
    actor.send({ type: "expense.submit" });
    await waitForActorState(actor, "saveFailed");
    assertEquals(actor.getSnapshot().context.draft?.amount, "2.00");
    assertEquals((await service.getState()).expenses, []);
    actor.stop();
  });
});

Deno.test("manual-save integration: a new in-memory form leaves a legacy draft untouched", async () => {
  await withRepository(async (repository, service) => {
    await service.commitProject({ type: "create", project });
    const key = "workflow:manual-expense";
    const legacy = {
      version: 1,
      kind: "manual-expense-draft",
      revision: 3,
      draft: {
        projectId: project.id,
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        date: "2026-08-24",
        amount: "10",
        currency: "SEK",
        description: "Existing draft",
        direction: "spent",
      },
    };
    await repository.transaction(
      "readwrite",
      (tx) => tx.put("workflow-snapshots", key, legacy),
    );
    const machine = createManualExpenseMachine({
      local: repository,
      organization: service,
      draftStorage: "memory",
    });
    const discard = createActor(machine, {
      input: {
        initialDraft: { ...legacy.draft, amount: "2", direction: "spent" },
      },
    }).start();
    discard.send({ type: "expense.discard" });
    discard.send({ type: "expense.confirm-discard" });
    await waitForActorState(discard, "discarded");
    discard.stop();

    const save = createActor(machine, {
      input: {
        initialDraft: { ...legacy.draft, amount: "3", direction: "spent" },
      },
    }).start();
    save.send({ type: "expense.submit" });
    await waitForActorState(save, "saved");
    const entry = await repository.transaction(
      "readonly",
      (tx) => tx.get("workflow-snapshots", key),
    );
    assertEquals(entry, legacy);
    assertEquals((await service.getState()).expenses[0]?.amount, "-3");
    save.stop();
  });
});
