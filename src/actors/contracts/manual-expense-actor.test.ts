import { expect, test } from "vitest";
import { createActor } from "xstate";
import { createExpenseCategoryMachine } from "../manual-expense/category.ts";
import {
  createManualExpenseMachine,
  isDraftModified,
  type ManualExpenseDraft,
} from "../manual-expense.ts";
import {
  createProjectCategoryService,
  type ProjectCategoryService,
} from "../../domain/organization.ts";
import { type Expense, UNCATEGORIZED_CATEGORY_ID } from "../../domain/index.ts";
import type { JsonValue } from "../../adapters/ports/index.ts";
import {
  createFakeLocalPort,
  type FakeLocalPort,
} from "../../test-support/fakes/ports.ts";
import { waitForActorState } from "../../test-support/index.ts";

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

import { settle } from "../../test-support/index.ts";

const project = {
  schemaVersion: 1 as const,
  type: "project" as const,
  id: "project-manual",
  name: "Manual project",
  defaultCurrency: "SEK" as const,
  archived: false,
};

type Harness = {
  readonly local: FakeLocalPort;
  readonly service: ProjectCategoryService;
  readonly now: Date;
};

async function createHarness(
  now = new Date(2026, 7, 24, 12, 0, 0),
): Promise<Harness> {
  const local = createFakeLocalPort();
  const service = createProjectCategoryService(local, {
    deviceId: "device-manual-tests",
    now: () => now.toISOString(),
  });
  await service.commitProject({ type: "create", project });
  return { local, service, now };
}

function createExpenseActor(
  harness: Harness,
  persistenceKey: string,
) {
  return createActor(
    createManualExpenseMachine({
      local: harness.local,
      organization: harness.service,
      clock: { now: () => harness.now.toISOString() },
      ids: { next: () => "expense-created" },
    }),
    { input: { persistenceKey } },
  ).start();
}

function expenseRecord(overrides: Partial<Expense> = {}): Expense {
  return {
    schemaVersion: 1,
    type: "expense",
    id: "expense-seeded",
    projectId: project.id,
    categoryId: UNCATEGORIZED_CATEGORY_ID,
    date: "2026-08-24",
    amount: "-3",
    currency: "SEK",
    description: "Seeded",
    source: "manual",
    ...overrides,
  };
}

function draftWith(
  draft: ManualExpenseDraft,
  overrides: Partial<ManualExpenseDraft>,
): ManualExpenseDraft {
  return { ...draft, ...overrides };
}

test("manual-expense: defaults, canonical signs, create, edit, and duplicate submit", async () => {
  const harness = await createHarness();
  const actor = createExpenseActor(harness, "workflow:create-edit");
  actor.send({ type: "expense.open" });
  await settle();
  assertEquals(actor.getSnapshot().value, "editing");
  const initial = actor.getSnapshot().context.draft;
  assert(initial !== null);
  assertEquals(initial.projectId, project.id);
  assertEquals(initial.categoryId, UNCATEGORIZED_CATEGORY_ID);
  assertEquals(initial.currency, "SEK");
  assertEquals(initial.direction, "spent");
  assertEquals(initial.date, "2026-08-24");
  assertEquals(initial.time, "12:00");

  actor.send({
    type: "expense.change",
    draft: draftWith(initial, {
      amount: "0010.90",
      merchant: " Shop ",
      description: " Coffee ",
      direction: "spent",
      time: "09:15",
    }),
  });
  await settle();
  actor.send({ type: "expense.submit" });
  actor.send({ type: "expense.submit" });
  await settle();

  assertEquals(actor.getSnapshot().value, "saved");
  const result = actor.getSnapshot().context.result;
  assert(result !== null);
  assertEquals(result.operation, "created");
  assertEquals(result.expense.amount, "-10.9");
  assertEquals(result.expense.merchant, "Shop");
  assertEquals(result.expense.time, "09:15");
  assertEquals(
    harness.local.operations.filter((operation) =>
      operation === "put:records:expense-created"
    ).length,
    1,
  );
  const created = result.expense;
  actor.stop();

  const editActor = createExpenseActor(harness, "workflow:edit");
  editActor.send({ type: "expense.open", request: { expense: created } });
  await settle();
  assertEquals(editActor.getSnapshot().value, "editing");
  const editDraft = editActor.getSnapshot().context.draft;
  assert(editDraft !== null);
  editActor.send({
    type: "expense.change",
    draft: draftWith(editDraft, { amount: "1.2500", direction: "money-back" }),
  });
  await settle();
  editActor.send({ type: "expense.submit" });
  await settle();
  assertEquals(editActor.getSnapshot().value, "saved");
  const editResult = editActor.getSnapshot().context.result;
  assert(editResult !== null);
  assertEquals(editResult.operation, "updated");
  assertEquals(editResult.expense.id, created.id);
  assertEquals(editResult.expense.amount, "1.25");
  editActor.stop();
});

test("manual-expense: required and invalid decimals stay editable at the 03:00 boundary", async () => {
  const beforeBoundary = await createHarness(new Date(2026, 7, 24, 2, 59, 59));
  const beforeActor = createExpenseActor(beforeBoundary, "workflow:before");
  beforeActor.send({ type: "expense.open" });
  await settle();
  assertEquals(beforeActor.getSnapshot().context.draft?.date, "2026-08-23");
  assertEquals(beforeActor.getSnapshot().context.draft?.time, undefined);
  beforeActor.stop();

  const atBoundary = await createHarness(new Date(2026, 7, 24, 3, 0, 0));
  const atActor = createExpenseActor(atBoundary, "workflow:at");
  atActor.send({ type: "expense.open" });
  await settle();
  assertEquals(atActor.getSnapshot().context.draft?.date, "2026-08-24");
  assertEquals(atActor.getSnapshot().context.draft?.time, "03:00");

  const draft = atActor.getSnapshot().context.draft;
  assert(draft !== null);
  atActor.send({
    type: "expense.change",
    draft: draftWith(draft, {
      amount: "1e2",
      projectId: "",
      categoryId: "",
      currency: "SE",
      date: "2026-02-30",
    }),
  });
  await settle();
  atActor.send({ type: "expense.submit" });
  assertEquals(atActor.getSnapshot().value, "editing");
  assertEquals(
    atActor.getSnapshot().context.validation.amount,
    "Enter a decimal amount such as 10.90.",
  );
  assertEquals(
    atActor.getSnapshot().context.validation.projectId,
    "Choose a project.",
  );
  assertEquals(
    atActor.getSnapshot().context.validation.categoryId,
    "Choose a category.",
  );
  assertEquals(
    atActor.getSnapshot().context.validation.currency,
    "Choose a three-letter currency code.",
  );
  assertEquals(
    atActor.getSnapshot().context.validation.date,
    "Enter a valid calendar date.",
  );

  atActor.send({
    type: "expense.change",
    draft: draftWith(atActor.getSnapshot().context.draft!, { amount: "" }),
  });
  await settle();
  atActor.send({ type: "expense.submit" });
  assertEquals(
    atActor.getSnapshot().context.validation.amount,
    "Amount is required.",
  );
  atActor.stop();
});

test("manual-expense: editing preserves trailing decimal zeros", async () => {
  const harness = await createHarness();
  const actor = createExpenseActor(harness, "workflow:decimal-editing");
  actor.send({ type: "expense.open" });
  await settle();
  const draft = actor.getSnapshot().context.draft;
  assert(draft !== null);

  for (const amount of ["1", "12", "120", "120.", "120.0"]) {
    actor.send({
      type: "expense.change",
      draft: draftWith(actor.getSnapshot().context.draft!, { amount }),
    });
    await settle();
    assertEquals(actor.getSnapshot().context.draft?.amount, amount);
  }

  actor.send({
    type: "expense.change",
    draft: draftWith(actor.getSnapshot().context.draft!, { amount: "120.01" }),
  });
  await settle();
  assertEquals(actor.getSnapshot().context.draft?.amount, "120.01");
  actor.stop();
});

test("manual-expense: typed save completion supports add-another and saved undo", async () => {
  const harness = await createHarness();
  const addAnother = createExpenseActor(harness, "workflow:add-another");
  addAnother.send({ type: "expense.open" });
  await settle();
  const draft = addAnother.getSnapshot().context.draft;
  assert(draft !== null);
  addAnother.send({
    type: "expense.change",
    draft: draftWith(draft, { amount: "8.25", merchant: "Cafe" }),
  });
  await settle();
  addAnother.send({ type: "expense.submit-and-add-another" });
  await settle();
  assertEquals(addAnother.getSnapshot().value, "editing");
  assertEquals(
    addAnother.getSnapshot().context.result?.expense.amount,
    "-8.25",
  );
  assertEquals(
    addAnother.getSnapshot().context.result?.expense.merchant,
    "Cafe",
  );
  assertEquals(addAnother.getSnapshot().context.originalExpense, null);
  assertEquals(addAnother.getSnapshot().context.draft?.amount, "");
  assertEquals(addAnother.getSnapshot().context.draft?.projectId, project.id);
  addAnother.stop();

  const saved = createExpenseActor(harness, "workflow:saved-undo");
  saved.send({ type: "expense.open" });
  await settle();
  const savedDraft = saved.getSnapshot().context.draft;
  assert(savedDraft !== null);
  saved.send({
    type: "expense.change",
    draft: draftWith(savedDraft, { amount: "2.50" }),
  });
  await settle();
  saved.send({ type: "expense.submit" });
  await settle();
  assertEquals(saved.getSnapshot().value, "saved");
  const savedExpense = saved.getSnapshot().context.result?.expense;
  assert(savedExpense !== undefined);
  saved.send({ type: "expense.undo-saved" });
  await settle();
  assertEquals(saved.getSnapshot().value, "savedUndone");
  assertEquals(
    await harness.local.query("records", {
      index: "id",
      equals: savedExpense.id,
    }),
    [],
  );
  saved.stop();

  const finish = createExpenseActor(harness, "workflow:finish-save");
  finish.send({ type: "expense.open" });
  await settle();
  const finishDraft = finish.getSnapshot().context.draft;
  assert(finishDraft !== null);
  finish.send({
    type: "expense.change",
    draft: draftWith(finishDraft, { amount: "1.00" }),
  });
  await settle();
  finish.send({ type: "expense.submit" });
  await settle();
  finish.send({ type: "expense.finish-save" });
  await settle();
  assertEquals(finish.getSnapshot().value, "savedOutput");
  assertEquals(finish.getSnapshot().status, "done");
  assertEquals(finish.getSnapshot().context.result?.expense.amount, "-1");
  finish.stop();
});

test("manual-expense: null-draft hydration and open failures retry safely", async () => {
  const harness = await createHarness();
  harness.local.setScenario({ offline: true });

  const hydrate = createExpenseActor(harness, "workflow:hydrate-failure");
  hydrate.send({ type: "expense.hydrate" });
  await settle();
  assertEquals(hydrate.getSnapshot().value, "hydrateFailed");
  assertEquals(hydrate.getSnapshot().context.draft, null);
  assertEquals(hydrate.getSnapshot().context.error?.code, "offline");
  harness.local.setScenario({ offline: false });
  hydrate.send({ type: "expense.retry-draft" });
  await settle();
  assertEquals(hydrate.getSnapshot().value, "idle");
  hydrate.stop();

  harness.local.setScenario({ offline: true });
  const open = createExpenseActor(harness, "workflow:open-failure");
  open.send({ type: "expense.open" });
  await settle();
  assertEquals(open.getSnapshot().value, "openFailed");
  assertEquals(open.getSnapshot().context.draft, null);
  assertEquals(open.getSnapshot().context.error?.code, "offline");
  harness.local.setScenario({ offline: false });
  open.send({ type: "expense.retry-draft" });
  await settle();
  assertEquals(open.getSnapshot().value, "editing");
  assert(open.getSnapshot().context.draft !== null);
  open.stop();
});

test("manual-expense: queued open starts after empty draft hydration", async () => {
  const harness = await createHarness();
  const actor = createExpenseActor(harness, "workflow:queued-open");
  actor.send({ type: "expense.hydrate" });
  actor.send({ type: "expense.open", request: { projectId: project.id } });
  await settle();
  assertEquals(actor.getSnapshot().value, "editing");
  assertEquals(actor.getSnapshot().context.draft?.projectId, project.id);
  actor.stop();
});

test("manual-expense: transient and failed edits retain delete and field changes", async () => {
  const harness = await createHarness();
  const expense = expenseRecord({ id: "expense-transient-actions" });
  await harness.local.transaction(
    "readwrite",
    (transaction) =>
      transaction.put("records", expense.id, asExpenseValue(expense)),
  );

  const editing = createExpenseActor(harness, "workflow:delete-editing");
  editing.send({ type: "expense.open", request: { expense } });
  await settle();
  editing.send({
    type: "expense.change",
    draft: draftWith(editing.getSnapshot().context.draft!, {
      description: "Changed while editing",
    }),
  });
  assertEquals(editing.getSnapshot().value, "editing");
  editing.send({ type: "expense.delete" });
  assertEquals(editing.getSnapshot().value, "deleteConfirming");
  editing.stop();

  const saveFailure = createExpenseActor(
    harness,
    "workflow:save-failure-actions",
  );
  saveFailure.send({ type: "expense.open", request: { expense } });
  await settle();
  harness.local.failNext("quota");
  saveFailure.send({ type: "expense.submit" });
  await settle();
  assertEquals(saveFailure.getSnapshot().value, "saveFailed");
  saveFailure.send({
    type: "expense.change",
    draft: draftWith(saveFailure.getSnapshot().context.draft!, {
      merchant: " Market ",
    }),
  });
  await settle();
  assertEquals(saveFailure.getSnapshot().value, "editing");
  assertEquals(saveFailure.getSnapshot().context.draft?.merchant, " Market ");
  saveFailure.send({
    type: "expense.change",
    draft: draftWith(saveFailure.getSnapshot().context.draft!, {
      merchant: undefined,
    }),
  });
  await settle();
  assertEquals(saveFailure.getSnapshot().context.draft?.merchant, undefined);
  harness.local.failNext("quota");
  saveFailure.send({ type: "expense.submit" });
  await settle();
  assertEquals(saveFailure.getSnapshot().value, "saveFailed");
  saveFailure.send({ type: "expense.delete" });
  assertEquals(saveFailure.getSnapshot().value, "deleteConfirming");
  saveFailure.stop();
});

test("manual-expense: failed save-and-add-another keeps the draft editable", async () => {
  const harness = await createHarness();
  const actor = createExpenseActor(harness, "workflow:save-another-failure");
  actor.send({ type: "expense.open" });
  await settle();
  actor.send({
    type: "expense.change",
    draft: draftWith(actor.getSnapshot().context.draft!, { amount: "9.25" }),
  });
  await settle();
  harness.local.failNext("quota");
  actor.send({ type: "expense.submit-and-add-another" });
  await settle();
  assertEquals(actor.getSnapshot().value, "saveAnotherFailed");
  assert(actor.getSnapshot().hasTag("dirty"));
  assertEquals(actor.getSnapshot().context.draft?.amount, "9.25");
  actor.send({
    type: "expense.change",
    draft: draftWith(actor.getSnapshot().context.draft!, {
      description: "Corrected after failed save",
    }),
  });
  await settle();
  assertEquals(actor.getSnapshot().value, "editing");
  assertEquals(actor.getSnapshot().context.draft?.amount, "9.25");
  assertEquals(
    actor.getSnapshot().context.draft?.description,
    "Corrected after failed save",
  );
  actor.stop();
});

test(
  "manual-expense: preserves spaces while editing and normalizes only on save",
  async () => {
    const harness = await createHarness();
    const first = createExpenseActor(harness, "workflow:spaces");
    first.send({ type: "expense.open" });
    await settle();
    const initial = first.getSnapshot().context.draft;
    assert(initial !== null);

    first.send({
      type: "expense.change",
      draft: draftWith(initial, {
        amount: "12.50",
        merchant: "Local",
        description: "Lunch",
      }),
    });
    await settle();
    first.send({
      type: "expense.change",
      draft: draftWith(first.getSnapshot().context.draft!, {
        merchant: "Local ",
        description: "Lunch ",
      }),
    });
    await settle();

    assertEquals(first.getSnapshot().context.draft?.merchant, "Local ");
    assertEquals(first.getSnapshot().context.draft?.description, "Lunch ");

    first.send({ type: "expense.submit" });
    await settle();
    assertEquals(first.getSnapshot().value, "saved");
    assertEquals(
      first.getSnapshot().context.result?.expense.merchant,
      "Local",
    );
    assertEquals(
      first.getSnapshot().context.result?.expense.description,
      "Lunch",
    );
    first.stop();
  },
);

test("manual-expense: in-memory draft discard confirmation clears it", async () => {
  const harness = await createHarness();
  const actor = createExpenseActor(harness, "workflow:discard");
  actor.send({ type: "expense.open" });
  await settle();
  const draft = actor.getSnapshot().context.draft;
  assert(draft !== null);
  actor.send({
    type: "expense.change",
    draft: draftWith(draft, { amount: "7.50", description: "In-memory" }),
  });
  await settle();
  actor.send({ type: "expense.back" });
  assertEquals(actor.getSnapshot().value, "discardConfirming");
  assert(actor.getSnapshot().hasTag("dirty"));
  actor.send({ type: "expense.keep-editing" });
  assertEquals(actor.getSnapshot().value, "editing");
  actor.send({ type: "expense.discard" });
  assert(actor.getSnapshot().hasTag("dirty"));
  actor.send({ type: "expense.confirm-discard" });
  await settle();
  assertEquals(actor.getSnapshot().value, "discarded");
  actor.stop();
});

test("manual-expense: repository failure retains input and retry saves", async () => {
  const harness = await createHarness();
  const actor = createExpenseActor(harness, "workflow:retry");
  actor.send({ type: "expense.open" });
  await settle();
  const draft = actor.getSnapshot().context.draft;
  assert(draft !== null);
  actor.send({
    type: "expense.change",
    draft: draftWith(draft, { amount: "4.00" }),
  });
  await settle();
  harness.local.setScenario({ offline: true });
  actor.send({ type: "expense.submit" });
  await settle();
  assertEquals(actor.getSnapshot().value, "saveFailed");
  assertEquals(actor.getSnapshot().context.error?.code, "offline");
  assertEquals(actor.getSnapshot().context.draft?.amount, "4.00");
  harness.local.setScenario({ offline: false });
  actor.send({ type: "expense.retry" });
  await settle();
  assertEquals(actor.getSnapshot().value, "saved");
  actor.stop();
});

test("manual-expense: delete and undo restore the local record", async () => {
  const harness = await createHarness();
  const expense = expenseRecord({ id: "expense-delete" });
  await harness.local.transaction(
    "readwrite",
    (transaction) =>
      transaction.put("records", expense.id, asExpenseValue(expense)),
  );
  const actor = createExpenseActor(harness, "workflow:delete");
  actor.send({ type: "expense.open", request: { expense } });
  await settle();
  actor.send({ type: "expense.delete" });
  assertEquals(actor.getSnapshot().value, "deleteConfirming");
  actor.send({ type: "expense.confirm-delete" });
  await settle();
  assertEquals(actor.getSnapshot().value, "deleted");
  assertEquals(
    await harness.local.query("records", { index: "id", equals: expense.id }),
    [],
  );
  actor.send({ type: "expense.undo" });
  await settle();
  assertEquals(actor.getSnapshot().value, "undone");
  assertEquals(
    (await harness.local.query<Expense>("records", {
      index: "id",
      equals: expense.id,
    }))[0]?.value.amount,
    "-3",
  );
  actor.stop();
});

test("manual-expense: auto-fills current time on new expense, preserves explicit time on edit, and detects time modification", async () => {
  const harness = await createHarness(new Date(2026, 7, 24, 15, 30, 0));
  const actor = createExpenseActor(harness, "workflow:time-defaults");
  actor.send({ type: "expense.open" });
  await settle();
  const initial = actor.getSnapshot().context.draft;
  assert(initial !== null);
  assertEquals(initial.time, "15:30");

  // Opening an existing expense without a time preserves undefined time
  const existingWithoutTime = expenseRecord({
    id: "expense-no-time",
    time: undefined,
  });
  const actorExisting = createExpenseActor(harness, "workflow:time-existing");
  actorExisting.send({
    type: "expense.open",
    request: { expense: existingWithoutTime },
  });
  await settle();
  const existingDraft = actorExisting.getSnapshot().context.draft;
  assert(existingDraft !== null);
  assertEquals(existingDraft.time, undefined);

  // isDraftModified detects time changes on an existing expense
  assert(!isDraftModified(existingDraft, existingWithoutTime));
  assert(
    isDraftModified({ ...existingDraft, time: "16:00" }, existingWithoutTime),
  );

  actor.stop();
  actorExisting.stop();
});

test("manual-expense: edit starts directly in editing and accepts change events without blocking or dropping input", async () => {
  const harness = await createHarness();
  const existing = expenseRecord({
    id: "expense-immediate-edit",
    amount: "-45.00",
    merchant: "Initial Merchant",
  });

  const actor = createActor(
    createManualExpenseMachine({
      local: harness.local,
      organization: harness.service,
    }),
    {
      input: {
        persistenceKey: "workflow:immediate-edit",
        request: { expense: existing },
      },
    },
  ).start();

  // The actor must start directly in editing without being blocked in opening
  assertEquals(actor.getSnapshot().value, "editing");
  assertEquals(actor.getSnapshot().context.draft?.merchant, "Initial Merchant");

  // Immediate input must be processed without being dropped
  actor.send({
    type: "expense.change",
    draft: draftWith(actor.getSnapshot().context.draft!, {
      merchant: "Updated Fluently",
    }),
  });

  assertEquals(actor.getSnapshot().value, "editing");
  assertEquals(actor.getSnapshot().context.draft?.merchant, "Updated Fluently");
  actor.stop();
});

test("manual-expense: input during opening state is not dropped and survives completion", async () => {
  const harness = await createHarness();
  const actor = createExpenseActor(harness, "workflow:opening-fluent");

  // Open a new expense (enters opening)
  actor.send({ type: "expense.open" });
  assertEquals(actor.getSnapshot().value, "opening");

  // Send input changes while opening is in flight
  actor.send({
    type: "expense.change",
    draft: draftWith(
      actor.getSnapshot().context.draft ?? {
        projectId: project.id,
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        date: "2026-08-24",
        amount: "99.00",
        currency: "SEK",
        description: "Typed while opening",
        direction: "spent",
      },
      {
        amount: "99.00",
        merchant: "Typed During Opening",
      },
    ),
  });

  await settle();
  assertEquals(actor.getSnapshot().value, "editing");
  assertEquals(actor.getSnapshot().context.draft?.amount, "99.00");
  assertEquals(
    actor.getSnapshot().context.draft?.merchant,
    "Typed During Opening",
  );
  actor.stop();
});

function asExpenseValue(expense: Expense): JsonValue {
  return expense as unknown as JsonValue;
}

test("manual-expense: offline barcode entry saves, reopens, edits, deletes, and undoes without enrichment (Scenario 24)", async () => {
  const harness = await createHarness();
  let seq = 0;
  const makeActor = (persistenceKey: string) =>
    createActor(
      createManualExpenseMachine({
        local: harness.local,
        organization: harness.service,
        clock: { now: () => harness.now.toISOString() },
        ids: { next: (kind) => `${kind}-${++seq}` },
      }),
      { input: { persistenceKey } },
    ).start();
  const actor = makeActor("workflow:offline-barcode");
  actor.send({ type: "expense.open", request: { projectId: project.id } });
  await settle();

  actor.send({
    type: "expense.change",
    draft: draftWith(actor.getSnapshot().context.draft!, {
      amount: "29.50",
      merchant: "Local Shop",
      description: "Soap",
      barcodeObservations: [{
        rawValue: "036000291452",
        symbology: "upc_a",
        captureOrigin: "manual",
      }],
    }),
  });
  actor.send({ type: "expense.submit" });
  await waitForActorState(actor, "saved");
  const savedExpense = actor.getSnapshot().context.result!.expense;
  actor.stop();

  // Reopen saved expense and verify observation was persisted and loads asynchronously into editing.
  const editActor = makeActor("workflow:offline-barcode-edit");
  editActor.send({
    type: "expense.open",
    request: { expense: savedExpense },
  });
  assertEquals(editActor.getSnapshot().value, "editing");
  const allRecords = await harness.local.query<JsonValue>("records", {});
  const persistedObs = allRecords.filter((entry) =>
    typeof entry.value === "object" &&
    entry.value !== null &&
    !Array.isArray(entry.value) &&
    (entry.value as Record<string, unknown>).type === "barcode-observation"
  );
  assertEquals(persistedObs.length, 1);

  editActor.send({ type: "expense.delete" });
  editActor.send({ type: "expense.confirm-delete" });
  await waitForActorState(editActor, "deleted");
  const afterDelete = await harness.local.query<JsonValue>("records", {});
  assertEquals(
    afterDelete.filter((entry) =>
      typeof entry.value === "object" &&
      entry.value !== null &&
      !Array.isArray(entry.value) &&
      (entry.value as Record<string, unknown>).type === "barcode-observation"
    ).length,
    0,
  );

  editActor.send({ type: "expense.undo" });
  await waitForActorState(editActor, "undone");
  const afterUndo = await harness.local.query<JsonValue>("records", {});
  assertEquals(
    afterUndo.filter((entry) =>
      typeof entry.value === "object" &&
      entry.value !== null &&
      !Array.isArray(entry.value) &&
      (entry.value as Record<string, unknown>).type === "barcode-observation"
    ).length,
    1,
  );
  editActor.stop();
});

test("an inbox category correction preserves the latest fields, ignores double taps and refuses stale categories", async () => {
  const { local, service } = await createHarness();
  const original = expenseRecord({ merchant: "Göteborg", time: "13:12" });
  const latest = { ...original, description: "咖啡", amount: "-39.5" };
  await service.commitCategory({
    type: "create",
    category: {
      schemaVersion: 1,
      type: "category",
      name: "Coffee",
      id: "cat-coffee",
      sortOrder: 1,
      archived: false,
      system: false,
    },
  });
  await local.transaction(
    "readwrite",
    (tx) => tx.put("records", latest.id, latest),
  );
  const saved: Expense[] = [];
  let errors = 0;
  const actor = createActor(
    createExpenseCategoryMachine(
      local,
      (expense) => saved.push(expense),
      () => errors++,
    ),
  ).start();
  const event = {
    type: "expense.categorize" as const,
    expense: original,
    categoryId: "cat-coffee",
  };
  actor.send(event);
  actor.send(event);
  await waitForActorState(actor, "ready");
  const expected = { ...latest, categoryId: "cat-coffee" };
  expect(saved).toEqual([expected]);
  assertEquals(errors, 0);
  actor.send({ ...event, categoryId: UNCATEGORIZED_CATEGORY_ID });
  await waitForActorState(actor, "ready");
  assertEquals(errors, 1);
  expect((await service.getState()).expenses).toEqual([expected]);
  actor.stop();
});
