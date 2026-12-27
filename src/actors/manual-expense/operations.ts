import {
  adapterError,
  type ClockPort,
  type IdPort,
  type JsonValue,
  type LocalPort,
  type LocalTransaction,
} from "../../adapters/ports/index.ts";
import {
  type BarcodeObservation,
  BarcodeObservationSchema,
  buildProductIdentifier,
  CategorySchema,
  CURRENT_SCHEMA_VERSION,
  type Expense,
  ExpenseSchema,
  normalizeProductUrl,
  PortableSettingsSchema,
  ProductIdentifierSchema,
  ProductSchema,
  ProjectSchema,
  type StableId,
  StableIdSchema,
  UNCATEGORIZED_CATEGORY_ID,
} from "../../domain/index.ts";
import {
  expenseDateForLocalNow,
  expenseTimeForLocalNow,
} from "../../domain/queries/calendar.ts";
import type { ProjectCategoryState } from "../../domain/organization.ts";
import type { ExpenseCommitOutput } from "../contracts/index.ts";
import type {
  ClearDraftInput,
  CommitManualExpenseInput,
  DeleteManualExpenseInput,
  HydratedManualExpense,
  HydrateDraftInput,
  ManualExpenseDependencies,
  ManualExpenseDraft,
  ManualExpenseOpenRequest,
  PersistDraftInput,
  PersistedManualExpense,
  RestoreManualExpenseInput,
} from "./types.ts";
import { DEFAULT_EXPENSE_DAY_BOUNDARY, RECOVERY_KEY_PREFIX } from "./types.ts";
import {
  draftForEditing,
  draftFromExpense,
  observationDraftsFromRecords,
  signedAmount,
  storageDraft,
  validateManualExpenseDraft,
} from "./draft.ts";

export function asJsonValue(value: unknown): JsonValue {
  return value as JsonValue;
}

export function defaultClock(): Pick<ClockPort, "now"> {
  return { now: () => new Date().toISOString() };
}

export function defaultIds(): Pick<IdPort, "next"> {
  let sequence = 0;
  return {
    next: (kind) => {
      sequence += 1;
      const random = globalThis.crypto?.randomUUID?.() ?? String(sequence);
      const prefix = kind === "barcode-observation" ? "bobs" : kind;
      return StableIdSchema.parse(`${prefix}-${random}`);
    },
  };
}

// The same unfinished purchase can be opened in more than one tab. Reserve
// its record ID up front to share the worker's existing retry protection.
export function newRecoveryKey(): string {
  const suffix = globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return RECOVERY_KEY_PREFIX + "expense-" + suffix;
}

export function reservedExpenseId(
  input: CommitManualExpenseInput,
): StableId | undefined {
  if (
    input.originalExpenseId !== undefined ||
    !input.key.startsWith(RECOVERY_KEY_PREFIX)
  ) return;
  const id = input.key.slice(RECOVERY_KEY_PREFIX.length);
  if (!id.startsWith("expense-")) return;
  return StableIdSchema.parse(id);
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function expenseFromValue(value: unknown): Expense | null {
  const parsed = ExpenseSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

async function readExpenseObservationsAndLabels(
  tx: LocalTransaction,
  expenseId: string,
): Promise<{
  readonly observations: readonly BarcodeObservation[];
  readonly productLabels: Readonly<Record<string, string>>;
}> {
  const entries = await tx.query<JsonValue>("records", {});
  const observations: BarcodeObservation[] = [];
  const identifiers = new Map<
    string,
    ReturnType<typeof ProductIdentifierSchema.parse>
  >();
  const products = new Map<string, ReturnType<typeof ProductSchema.parse>>();
  for (const entry of entries) {
    if (!isObject(entry.value) || typeof entry.value.type !== "string") {
      continue;
    }
    if (
      entry.value.type === "barcode-observation" &&
      entry.value.ownerType === "expense" &&
      entry.value.ownerId === expenseId
    ) {
      const parsed = BarcodeObservationSchema.safeParse(entry.value);
      if (parsed.success) observations.push(parsed.data);
    } else if (entry.value.type === "product-identifier") {
      const parsed = ProductIdentifierSchema.safeParse(entry.value);
      if (parsed.success) identifiers.set(parsed.data.id, parsed.data);
    } else if (entry.value.type === "product") {
      const parsed = ProductSchema.safeParse(entry.value);
      if (parsed.success) products.set(parsed.data.id, parsed.data);
    }
  }
  const productLabels: Record<string, string> = {};
  for (const obs of observations) {
    const identifier = identifiers.get(obs.identifierId);
    const product = identifier?.productId
      ? products.get(identifier.productId)
      : undefined;
    if (!product) continue;
    const label = [product.brand, product.standardizedName ?? product.name]
      .filter(Boolean).join(" · ");
    if (label) productLabels[obs.id] = label;
  }
  return { observations, productLabels };
}

export async function loadExpenseObservations(
  local: LocalPort,
  expenseId: string,
): Promise<{
  readonly observations: readonly BarcodeObservation[];
  readonly productLabels: Readonly<Record<string, string>>;
}> {
  return local.transaction(
    "readonly",
    (tx) => readExpenseObservationsAndLabels(tx, expenseId),
  );
}

export async function expenseDayBoundary(local: LocalPort): Promise<string> {
  const value = await local.transaction(
    "readonly",
    (transaction) => transaction.get<JsonValue>("records", "settings-portable"),
  );
  if (value === undefined) return DEFAULT_EXPENSE_DAY_BOUNDARY;
  const parsed = PortableSettingsSchema.safeParse(value);
  if (!parsed.success) {
    throw adapterError("corrupt-data", "manual-expense.settings");
  }
  return parsed.data.expenseDayBoundary;
}

export function currentProject(
  state: ProjectCategoryState,
  requested?: string,
) {
  const projectId = requested ?? state.selectedProjectId ??
    state.firstProjectId;
  const project = state.projects.find((candidate) =>
    candidate.id === projectId
  );
  if (!project || project.archived) {
    throw adapterError("invalid-request", "manual-expense.open");
  }
  return project;
}

export async function openExpense(
  dependencies: ManualExpenseDependencies,
  request: ManualExpenseOpenRequest,
): Promise<{
  readonly draft: ManualExpenseDraft;
  readonly originalExpense: Expense | null;
  readonly originalObservations: readonly BarcodeObservation[];
  readonly barcodeProductLabels: Readonly<Record<string, string>>;
}> {
  if (request.initialDraft !== undefined) {
    return {
      draft: request.initialDraft,
      originalExpense: null,
      originalObservations: [],
      barcodeProductLabels: {},
    };
  }
  if (request.expense !== undefined) {
    const expense = ExpenseSchema.parse(request.expense);
    const { observations, productLabels } = await dependencies.local
      .transaction(
        "readonly",
        (tx) => readExpenseObservationsAndLabels(tx, expense.id),
      );
    return {
      draft: draftFromExpense(expense, observations),
      originalExpense: expense,
      originalObservations: observations,
      barcodeProductLabels: productLabels,
    };
  }
  const clock = dependencies.clock ?? defaultClock();
  const now = new Date(clock.now());
  // A continuation follows a completed save. Reuse its known context without
  // fetching and sorting the entire ledger again to open an empty form.
  const previous = request.continueFrom;
  const project = previous
    ? { id: previous.projectId, defaultCurrency: previous.currency }
    : currentProject(
      await dependencies.organization.getState(),
      request.projectId,
    );
  const date = previous?.date ?? expenseDateForLocalNow(
    now,
    dependencies.expenseDayBoundary ??
      await expenseDayBoundary(dependencies.local),
  );
  const time = expenseTimeForLocalNow(now);
  return {
    draft: {
      projectId: project.id,
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      date,
      time,
      amount: "",
      currency: project.defaultCurrency,
      description: "",
      direction: "spent",
    },
    originalExpense: null,
    originalObservations: [],
    barcodeProductLabels: {},
  };
}

export async function hydrateExpense(
  dependencies: ManualExpenseDependencies,
  input: HydrateDraftInput,
): Promise<HydratedManualExpense | null> {
  const stored = await dependencies.local.transaction(
    "readonly",
    async (tx) => {
      const snapshot = await tx.get<JsonValue>("workflow-snapshots", input.key);
      if (snapshot === undefined) return null;
      if (!isObject(snapshot) || snapshot.kind !== "manual-expense-draft") {
        throw adapterError("corrupt-data", "manual-expense.hydrate");
      }
      const draft = snapshot.draft;
      if (!isObject(draft)) {
        throw adapterError(
          "corrupt-data",
          "manual-expense.hydrate",
        );
      }
      const candidate = draft as unknown as ManualExpenseDraft;
      const validation = validateManualExpenseDraft(candidate);
      if (
        !isObject(snapshot) || snapshot.version !== 1 ||
        typeof snapshot.revision !== "number" ||
        !Number.isInteger(snapshot.revision) ||
        !validation.draft.projectId || !validation.draft.categoryId
      ) {
        throw adapterError("corrupt-data", "manual-expense.hydrate");
      }
      const originalExpenseId = typeof snapshot.originalExpenseId === "string"
        ? snapshot.originalExpenseId
        : undefined;
      if (input.request && input.request.expense?.id !== originalExpenseId) {
        throw adapterError("conflict", "manual-expense.hydrate");
      }
      const originalValue = originalExpenseId === undefined
        ? undefined
        : await tx.get<JsonValue>("records", originalExpenseId);
      const originalExpense = originalValue === undefined
        ? null
        : expenseFromValue(originalValue);
      if (originalExpenseId !== undefined && originalExpense === null) {
        throw adapterError("corrupt-data", "manual-expense.hydrate");
      }
      const obsData = originalExpense === null
        ? {
          observations: [] as readonly BarcodeObservation[],
          productLabels: {},
        }
        : await readExpenseObservationsAndLabels(tx, originalExpense.id);
      return {
        revision: snapshot.revision,
        // Keep text fields exactly as entered while the form is editable. The
        // other draft values retain their existing normalization behavior.
        draft: draftForEditing({
          ...candidate,
          ...(candidate.barcodeObservations === undefined &&
              obsData.observations.length
            ? {
              barcodeObservations: observationDraftsFromRecords(
                obsData.observations,
              ),
            }
            : {}),
        }),
        originalExpense,
        originalObservations: obsData.observations,
        barcodeProductLabels: obsData.productLabels,
      } satisfies HydratedManualExpense;
    },
  );
  return stored;
}

export async function persistDraft(
  local: LocalPort,
  input: PersistDraftInput,
): Promise<void> {
  const value: PersistedManualExpense = {
    version: 1,
    kind: "manual-expense-draft",
    revision: input.revision,
    draft: storageDraft(input.draft),
    ...(input.originalExpenseId === undefined
      ? {}
      : { originalExpenseId: input.originalExpenseId }),
  };
  if (local.checkpointDraft && input.key.startsWith(RECOVERY_KEY_PREFIX)) {
    return local.checkpointDraft(input.key, asJsonValue(value));
  }
  await local.transaction(
    "readwrite",
    (tx) => tx.put("workflow-snapshots", input.key, asJsonValue(value)),
  );
}

export function manualExpenseRecord(
  id: StableId,
  draft: ManualExpenseDraft,
): Expense {
  return ExpenseSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "expense",
    id,
    projectId: draft.projectId,
    categoryId: draft.categoryId,
    date: draft.date,
    ...(draft.time === undefined ? {} : { time: draft.time }),
    amount: signedAmount(draft),
    currency: draft.currency,
    ...(draft.merchant === undefined ? {} : { merchant: draft.merchant }),
    description: draft.description,
    source: "manual",
  });
}

export async function commitExpense(
  dependencies: Pick<
    ManualExpenseDependencies,
    "local" | "ids" | "draftStorage" | "clock"
  >,
  input: CommitManualExpenseInput,
  newExpenseId: StableId | undefined = reservedExpenseId(input),
): Promise<ExpenseCommitOutput> {
  const validation = validateManualExpenseDraft(input.draft);
  if (!validation.valid) {
    throw adapterError("invalid-request", "manual-expense.commit");
  }
  const draft = validation.draft;
  const ids = dependencies.ids ?? defaultIds();
  const clock = dependencies.clock ?? defaultClock();
  let committed: Expense | null = null;
  let recordsChange: ExpenseCommitOutput["recordsChange"];
  await dependencies.local.transaction("readwrite", async (tx) => {
    const project = ProjectSchema.safeParse(
      await tx.get<JsonValue>("records", draft.projectId),
    );
    const category = CategorySchema.safeParse(
      await tx.get<JsonValue>("records", draft.categoryId),
    );
    if (
      !project.success || project.data.id !== draft.projectId ||
      project.data.archived ||
      !category.success || category.data.id !== draft.categoryId
    ) {
      throw adapterError("invalid-request", "manual-expense.commit");
    }
    const existingValue = input.originalExpenseId === undefined
      ? undefined
      : await tx.get<JsonValue>("records", input.originalExpenseId);
    const existing = existingValue === undefined
      ? null
      : expenseFromValue(existingValue);
    if (input.originalExpenseId !== undefined && existing === null) {
      throw adapterError("not-found", "manual-expense.commit");
    }
    const id = existing?.id ?? newExpenseId ?? ids.next("expense");
    const expense = manualExpenseRecord(id, draft);
    const before = input.originalExpenseId === undefined && tx.recordsVersion
      ? await tx.recordsVersion()
      : undefined;
    const previous = before !== undefined || newExpenseId !== undefined
      ? await tx.get("records", expense.id)
      : undefined;
    // Retry a peer Save with the same ID if the transaction committed but its
    // reply was lost. An intervening edit must never be overwritten.
    if (newExpenseId !== undefined && previous !== undefined) {
      const saved = expenseFromValue(previous);
      if (!saved || JSON.stringify(saved) !== JSON.stringify(expense)) {
        throw adapterError("conflict", "manual-expense.commit");
      }
      if (dependencies.draftStorage !== "memory") {
        await tx.delete("workflow-snapshots", input.key);
      }
      committed = saved;
      return;
    }
    const insertOnly = before !== undefined && previous === undefined;
    await tx.put("records", expense.id, asJsonValue(expense));

    // Reconcile expense-owned barcode observations when editing an existing
    // expense or when the new expense has captured observations.
    const shouldReconcileObs =
      (existing !== null && draft.barcodeObservations !== undefined) ||
      (draft.barcodeObservations?.length ?? 0) > 0;
    if (shouldReconcileObs) {
      const existingEntries = await tx.query<JsonValue>("records", {});
      const existingObsById = new Map<string, BarcodeObservation>();
      const knownIdentifierIds = new Set<string>();
      for (const entry of existingEntries) {
        if (!isObject(entry.value) || typeof entry.value.type !== "string") {
          continue;
        }
        if (
          entry.value.type === "barcode-observation" &&
          entry.value.ownerType === "expense" &&
          entry.value.ownerId === expense.id
        ) {
          const parsed = BarcodeObservationSchema.safeParse(entry.value);
          if (parsed.success) existingObsById.set(parsed.data.id, parsed.data);
        } else if (entry.value.type === "product-identifier") {
          const parsed = ProductIdentifierSchema.safeParse(entry.value);
          if (parsed.success) knownIdentifierIds.add(parsed.data.id);
        }
      }
      const timestamp = clock.now();
      const keptIds = new Set<string>();
      for (const draftObs of draft.barcodeObservations ?? []) {
        const {
          id: _draftId,
          kind,
          scope,
          productUrl: draftProductUrl,
          fieldName,
          externalReferences,
          metadata,
          note,
          capturedAt,
          rawValue,
          symbology,
          captureOrigin,
          ...extraDraftFields
        } = draftObs;
        const autoProductUrl = draftProductUrl ??
          (normalizeProductUrl(rawValue) !== null ? rawValue : undefined);
        const prior = draftObs.id
          ? existingObsById.get(draftObs.id)
          : undefined;
        if (prior) {
          keptIds.add(prior.id);
          const rawChanged = prior.rawValue !== rawValue ||
            prior.symbology !== symbology ||
            kind !== undefined ||
            scope !== undefined;
          const identifier = rawChanged
            ? buildProductIdentifier({
              rawValue,
              symbology,
              kind,
              scope,
              merchant: expense.merchant,
              ...(fieldName === undefined ? {} : { fieldName }),
              ...(metadata === undefined ? {} : { metadata }),
            })
            : undefined;
          if (identifier && !knownIdentifierIds.has(identifier.id)) {
            knownIdentifierIds.add(identifier.id);
            await tx.put("records", identifier.id, asJsonValue(identifier));
          }
          const noteChanged = (prior.note ?? undefined) !== (note ?? undefined);
          const urlChanged = (prior.productUrl ?? undefined) !==
            (autoProductUrl ?? undefined);
          const fieldNameChanged = (prior.fieldName ?? undefined) !==
            (fieldName ?? undefined);
          const refsChanged = JSON.stringify(prior.externalReferences ?? []) !==
            JSON.stringify(externalReferences ?? []);
          const metaChanged = JSON.stringify(prior.metadata ?? {}) !==
            JSON.stringify(metadata ?? {});
          const projectChanged = prior.projectId !== expense.projectId;
          if (
            rawChanged || noteChanged || urlChanged || fieldNameChanged ||
            refsChanged || metaChanged || projectChanged
          ) {
            const nextObs: Record<string, unknown> = {
              ...prior,
              ...extraDraftFields,
              projectId: expense.projectId,
              rawValue,
              symbology,
              identifierId: identifier?.id ?? prior.identifierId,
            };
            if (autoProductUrl === undefined) delete nextObs.productUrl;
            else nextObs.productUrl = autoProductUrl;
            if (fieldName === undefined) delete nextObs.fieldName;
            else nextObs.fieldName = fieldName;
            if (externalReferences === undefined) {
              delete nextObs.externalReferences;
            } else nextObs.externalReferences = externalReferences;
            if (metadata === undefined) delete nextObs.metadata;
            else nextObs.metadata = metadata;
            if (note === undefined) delete nextObs.note;
            else nextObs.note = note;
            const updated = BarcodeObservationSchema.parse(nextObs);
            await tx.put("records", updated.id, asJsonValue(updated));
          }
          continue;
        }
        const obsId = draftObs.id ?? ids.next("barcode-observation");
        keptIds.add(obsId);
        const identifier = buildProductIdentifier({
          rawValue,
          symbology,
          kind,
          scope,
          merchant: expense.merchant,
          ...(fieldName === undefined ? {} : { fieldName }),
          ...(metadata === undefined ? {} : { metadata }),
        });
        if (!knownIdentifierIds.has(identifier.id)) {
          knownIdentifierIds.add(identifier.id);
          await tx.put("records", identifier.id, asJsonValue(identifier));
        }
        const observation = BarcodeObservationSchema.parse({
          ...extraDraftFields,
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "barcode-observation",
          id: obsId,
          projectId: expense.projectId,
          ownerType: "expense",
          ownerId: expense.id,
          rawValue,
          symbology,
          identifierId: identifier.id,
          captureOrigin,
          capturedAt: capturedAt ?? timestamp,
          ...(autoProductUrl === undefined
            ? {}
            : { productUrl: autoProductUrl }),
          ...(fieldName === undefined ? {} : { fieldName }),
          ...(externalReferences === undefined ? {} : { externalReferences }),
          ...(metadata === undefined ? {} : { metadata }),
          ...(note === undefined ? {} : { note }),
        });
        await tx.put("records", observation.id, asJsonValue(observation));
      }
      for (const prior of existingObsById.values()) {
        if (!keptIds.has(prior.id)) {
          await tx.delete("records", prior.id);
        }
      }
    }

    if (insertOnly && before !== undefined) {
      const after = await tx.recordsVersion?.();
      if (after !== undefined) recordsChange = { before, after };
    }
    if (dependencies.draftStorage !== "memory") {
      await tx.delete("workflow-snapshots", input.key);
    }
    committed = expense;
  });
  if (committed === null) {
    throw adapterError("unknown", "manual-expense.commit");
  }
  return {
    expense: committed,
    ...(recordsChange ? { recordsChange } : {}),
    operation: input.originalExpenseId === undefined ? "created" : "updated",
  };
}

export async function clearDraft(
  local: LocalPort,
  input: ClearDraftInput,
): Promise<void> {
  if (local.checkpointDraft && input.key.startsWith(RECOVERY_KEY_PREFIX)) {
    return local.checkpointDraft(input.key);
  }
  await local.transaction(
    "readwrite",
    (tx) => tx.delete("workflow-snapshots", input.key),
  );
}

export async function deleteExpense(
  local: LocalPort,
  input: DeleteManualExpenseInput,
): Promise<readonly BarcodeObservation[]> {
  return await local.transaction("readwrite", async (tx) => {
    const existing = await tx.get<JsonValue>("records", input.expense.id);
    if (expenseFromValue(existing) === null) {
      throw adapterError("not-found", "manual-expense.delete");
    }
    const { observations } = await readExpenseObservationsAndLabels(
      tx,
      input.expense.id,
    );
    await tx.delete("records", input.expense.id);
    for (const obs of observations) {
      await tx.delete("records", obs.id);
    }
    await tx.delete("workflow-snapshots", input.key);
    return observations;
  });
}

export async function restoreExpense(
  local: LocalPort,
  input: RestoreManualExpenseInput,
): Promise<void> {
  await local.transaction("readwrite", async (tx) => {
    await tx.put("records", input.expense.id, asJsonValue(input.expense));
    for (const obs of input.observations ?? []) {
      await tx.put("records", obs.id, asJsonValue(obs));
    }
    await tx.delete("workflow-snapshots", input.key);
  });
}
