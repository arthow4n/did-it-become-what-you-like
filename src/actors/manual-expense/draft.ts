import {
  type BarcodeObservation,
  type BarcodeObservationDraft,
  BarcodeObservationDraftsSchema,
  CalendarDateSchema,
  canonicalDecimal,
  CurrencyCodeSchema,
  type Expense,
  type Project,
  StableIdSchema,
  TimeOfDaySchema,
  UNCATEGORIZED_CATEGORY_ID,
} from "../../domain/index.ts";
import {
  expenseDateForLocalNow,
  expenseTimeForLocalNow,
} from "../../domain/queries/calendar.ts";
import { moneyCompare, moneySubtract } from "../../domain/money/index.ts";
import type { ProjectCategoryState } from "../../domain/organization.ts";
import type {
  ManualExpenseDraft,
  ManualExpenseOpenRequest,
  ManualExpenseValidation,
  ManualExpenseValidationErrors,
} from "./types.ts";

export function normalizeManualExpenseDraft(
  draft: ManualExpenseDraft,
): ManualExpenseDraft {
  const amount = draft.amount.trim();
  const merchant = draft.merchant?.trim() || undefined;
  const time = draft.time?.trim() || undefined;
  return {
    ...draft,
    projectId: draft.projectId.trim(),
    categoryId: draft.categoryId.trim(),
    date: draft.date.trim(),
    amount,
    currency: draft.currency.trim().toUpperCase(),
    merchant,
    description: draft.description.trim(),
    time,
  };
}

export function draftForEditing(
  draft: ManualExpenseDraft,
  previous?: ManualExpenseDraft | null,
): ManualExpenseDraft {
  const normalized = normalizeManualExpenseDraft(draft);
  // Clearing or typing a time ends the suggestion. Existing records and
  // recovered drafts without a marker always keep their explicit times.
  const changedTime = previous && previous.time !== normalized.time;
  const clearClock = previous?.timePrefilled &&
    previous.date !== normalized.date && !changedTime;
  return {
    ...normalized,
    time: clearClock ? undefined : normalized.time,
    timePrefilled: changedTime || clearClock
      ? undefined
      : normalized.timePrefilled,
    // Keep editable fields lossless while they are controlled by the form.
    // Their normalized values are still used for validation and commit.
    amount: draft.amount.trim(),
    merchant: draft.merchant,
    description: draft.description,
  };
}

export function canonicalManualExpenseDraft(
  draft: ManualExpenseDraft,
): ManualExpenseDraft {
  const normalized = normalizeManualExpenseDraft(draft);
  try {
    return { ...normalized, amount: canonicalDecimal(normalized.amount) };
  } catch {
    // Keep invalid input visible so the field can explain and correct it.
    return normalized;
  }
}

export function basicValidation(
  draft: ManualExpenseDraft,
): ManualExpenseValidationErrors {
  const normalized = normalizeManualExpenseDraft(draft);
  const errors: ManualExpenseValidationErrors = {};
  if (!normalized.amount) errors.amount = "Amount is required.";
  else {
    try {
      const amount = canonicalDecimal(normalized.amount);
      if (amount.startsWith("-")) {
        errors.amount = "Enter a positive magnitude; choose the direction.";
      } else if (moneyCompare(amount, "0") <= 0) {
        errors.amount = "Amount must be greater than zero.";
      }
    } catch {
      errors.amount = "Enter a decimal amount such as 10.90.";
    }
  }
  if (!CurrencyCodeSchema.safeParse(normalized.currency).success) {
    errors.currency = "Choose a three-letter currency code.";
  }
  if (!StableIdSchema.safeParse(normalized.projectId).success) {
    errors.projectId = "Choose a project.";
  }
  if (!StableIdSchema.safeParse(normalized.categoryId).success) {
    errors.categoryId = "Choose a category.";
  }
  if (!CalendarDateSchema.safeParse(normalized.date).success) {
    errors.date = "Enter a valid calendar date.";
  }
  if (
    normalized.time !== undefined &&
    !TimeOfDaySchema.safeParse(normalized.time).success
  ) {
    errors.time = "Enter a valid local time.";
  }
  if ((normalized.merchant?.length ?? 0) > 500) {
    errors.merchant = "Merchant is too long.";
  }
  if (
    !BarcodeObservationDraftsSchema.optional().safeParse(
      normalized.barcodeObservations,
    ).success
  ) {
    errors.barcodeObservations = "Correct the invalid barcodes.";
  }
  if (normalized.description.length > 500) {
    errors.description = "Description is too long.";
  }
  if (
    normalized.direction !== "spent" && normalized.direction !== "money-back"
  ) {
    errors.amount = "Choose Spent or Money back.";
  }
  return errors;
}

export function stateValidation(
  draft: ManualExpenseDraft,
  state: ProjectCategoryState,
): ManualExpenseValidationErrors {
  const errors = basicValidation(draft);
  const project = state.projects.find((candidate) =>
    candidate.id === draft.projectId
  );
  if (!project || project.archived) {
    errors.projectId = "Choose an active project.";
  }
  const category = state.categories.find((candidate) =>
    candidate.id === draft.categoryId
  );
  if (!category) errors.categoryId = "Choose an existing category.";
  return errors;
}

export function validateManualExpenseDraft(
  draft: ManualExpenseDraft,
  state?: ProjectCategoryState,
): ManualExpenseValidation {
  const normalized = normalizeManualExpenseDraft(draft);
  const errors = state === undefined
    ? basicValidation(normalized)
    : stateValidation(normalized, state);
  return {
    valid: Object.keys(errors).length === 0,
    draft: canonicalManualExpenseDraft(normalized),
    errors,
  };
}

export function observationDraftsFromRecords(
  observations: readonly BarcodeObservation[],
): BarcodeObservationDraft[] {
  return observations.map((obs) => ({
    id: obs.id,
    rawValue: obs.rawValue,
    symbology: obs.symbology,
    captureOrigin: obs.captureOrigin,
    ...(obs.capturedAt === undefined ? {} : { capturedAt: obs.capturedAt }),
    ...(obs.productUrl === undefined ? {} : { productUrl: obs.productUrl }),
    ...(obs.fieldName === undefined ? {} : { fieldName: obs.fieldName }),
    ...(obs.externalReferences === undefined
      ? {}
      : { externalReferences: obs.externalReferences }),
    ...(obs.metadata === undefined ? {} : { metadata: obs.metadata }),
    ...(obs.note === undefined ? {} : { note: obs.note }),
  }));
}

export function draftFromExpense(
  expense: Expense,
  observations: readonly BarcodeObservation[] = [],
): ManualExpenseDraft {
  const spent = expense.amount.startsWith("-");
  const magnitude = spent ? moneySubtract("0", expense.amount) : expense.amount;
  const barcodeObservations = observationDraftsFromRecords(observations);
  return {
    projectId: expense.projectId,
    categoryId: expense.categoryId,
    date: expense.date,
    ...(expense.time === undefined ? {} : { time: expense.time }),
    amount: magnitude,
    currency: expense.currency,
    ...(expense.merchant === undefined ? {} : { merchant: expense.merchant }),
    description: expense.description,
    ...(barcodeObservations.length > 0 ? { barcodeObservations } : {}),
    direction: spent ? "spent" : "money-back",
  };
}

export function isDraftModified(
  draft: ManualExpenseDraft | null,
  original: Expense | null,
  originalObservations: readonly BarcodeObservation[] = [],
  initial?: ManualExpenseDraft,
): boolean {
  if (draft === null) return false;
  if (original === null) {
    return Boolean(
      draft.amount.trim() ||
        draft.merchant?.trim() ||
        draft.description?.trim() || draft.barcodeObservations?.length ||
        (initial && (
          draft.categoryId !== initial.categoryId ||
          draft.projectId !== initial.projectId ||
          draft.currency !== initial.currency ||
          draft.date !== initial.date ||
          draft.time !== initial.time ||
          draft.direction !== initial.direction
        )),
    );
  }
  const originalDraft = draftFromExpense(original, originalObservations);
  return (
    draft.amount !== originalDraft.amount ||
    (draft.merchant ?? "") !== (originalDraft.merchant ?? "") ||
    draft.description !== originalDraft.description ||
    JSON.stringify(draft.barcodeObservations ?? []) !==
      JSON.stringify(originalDraft.barcodeObservations ?? []) ||
    draft.categoryId !== originalDraft.categoryId ||
    draft.projectId !== originalDraft.projectId ||
    draft.date !== originalDraft.date ||
    draft.time !== originalDraft.time ||
    draft.direction !== originalDraft.direction ||
    draft.currency !== originalDraft.currency
  );
}

export function initialDraftFromRequest(
  request?: ManualExpenseOpenRequest,
): ManualExpenseDraft | null {
  // Project-only requests get the configured date boundary and currency
  // from openExpense. Never substitute a UTC date while that loads.
  return request?.initialDraft ??
    (request?.expense ? draftFromExpense(request.expense) : null);
}

export function newManualExpenseDraft(
  project: Pick<Project, "id" | "defaultCurrency">,
  date: string,
  now: Date,
): ManualExpenseDraft {
  return {
    projectId: project.id,
    categoryId: UNCATEGORIZED_CATEGORY_ID,
    date,
    ...(date === expenseDateForLocalNow(now, "00:00")
      ? { time: expenseTimeForLocalNow(now), timePrefilled: true as const }
      : {}),
    amount: "",
    currency: project.defaultCurrency,
    description: "",
    direction: "spent",
  };
}

export function storageDraft(draft: ManualExpenseDraft): ManualExpenseDraft {
  return {
    projectId: draft.projectId,
    categoryId: draft.categoryId,
    date: draft.date,
    ...(draft.time === undefined ? {} : { time: draft.time }),
    ...(draft.timePrefilled ? { timePrefilled: true as const } : {}),
    amount: draft.amount,
    currency: draft.currency,
    ...(draft.merchant === undefined ? {} : { merchant: draft.merchant }),
    description: draft.description,
    // An empty array records an intentional removal. An absent value means
    // the editor has not loaded the existing barcodes yet.
    ...(draft.barcodeObservations !== undefined
      ? { barcodeObservations: [...draft.barcodeObservations] }
      : {}),
    direction: draft.direction,
  };
}

export function signedAmount(draft: ManualExpenseDraft): string {
  const magnitude = canonicalDecimal(draft.amount);
  return draft.direction === "spent"
    ? moneySubtract("0", magnitude)
    : magnitude;
}
