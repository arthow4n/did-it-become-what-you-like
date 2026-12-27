import type {
  ClockPort,
  IdPort,
  LocalPort,
} from "../../adapters/ports/index.ts";
import type {
  BarcodeObservation,
  BarcodeObservationDraft,
  Expense,
} from "../../domain/index.ts";
import type {
  OrganizationCommitOutput,
  ProjectCategoryService,
} from "../../domain/organization.ts";
import type {
  ContractFailure,
  ExpenseCommitOutput,
  ShellRoute,
} from "../contracts/index.ts";

export type ExpenseDirection = "spent" | "money-back";

export type ManualExpenseDraft = {
  readonly projectId: string;
  readonly categoryId: string;
  readonly date: string;
  readonly time?: string;
  /** Draft-only. A clock suggestion belongs to its original calendar date. */
  readonly timePrefilled?: true;
  /** The form always contains a positive magnitude; direction owns the sign. */
  readonly amount: string;
  readonly currency: string;
  readonly merchant?: string;
  readonly description: string;
  readonly barcodeObservations?: readonly BarcodeObservationDraft[];
  readonly direction: ExpenseDirection;
};

export type ManualExpenseField =
  | "amount"
  | "currency"
  | "categoryId"
  | "date"
  | "projectId"
  | "time"
  | "merchant"
  | "description"
  | "barcodeObservations";

export type ManualExpenseValidationErrors = Partial<
  Record<ManualExpenseField, string>
>;

export type ManualExpenseValidation = {
  readonly valid: boolean;
  readonly draft: ManualExpenseDraft;
  readonly errors: ManualExpenseValidationErrors;
};

export type ManualExpenseOpenRequest = {
  readonly expense?: Expense;
  readonly projectId?: string;
  readonly initialDraft?: ManualExpenseDraft;
  readonly continueFrom?: Pick<Expense, "projectId" | "date" | "currency">;
};

export type ManualExpenseEvent =
  | { readonly type: "expense.hydrate" }
  | {
    readonly type: "expense.checkpoint-failed";
    readonly revision: number;
    readonly error: unknown;
  }
  | {
    readonly type: "expense.open";
    readonly request?: ManualExpenseOpenRequest;
  }
  | {
    readonly type: "expense.observations-loaded";
    readonly expenseId: string;
    readonly observations: readonly BarcodeObservation[];
    readonly productLabels: Readonly<Record<string, string>>;
  }
  | { readonly type: "expense.check-calendar"; readonly today: string }
  | { readonly type: "expense.change"; readonly draft: ManualExpenseDraft }
  | { readonly type: "expense.submit" }
  | { readonly type: "expense.submit-and-add-another" }
  | { readonly type: "expense.finish-save" }
  | { readonly type: "expense.retry" }
  | { readonly type: "expense.retry-draft" }
  | { readonly type: "expense.back" }
  | { readonly type: "expense.cancel" }
  | { readonly type: "expense.discard" }
  | { readonly type: "expense.keep-editing" }
  | { readonly type: "expense.confirm-discard" }
  | { readonly type: "expense.retry-discard" }
  | { readonly type: "expense.delete" }
  | { readonly type: "expense.confirm-delete" }
  | { readonly type: "expense.cancel-delete" }
  | { readonly type: "expense.retry-delete" }
  | { readonly type: "expense.undo" }
  | { readonly type: "expense.retry-undo" }
  | { readonly type: "expense.undo-saved" }
  | { readonly type: "expense.finish-delete" };

export type ManualExpenseOutput =
  | { readonly status: "saved"; readonly result: ExpenseCommitOutput }
  | { readonly status: "discarded" }
  | { readonly status: "cancelled" }
  | { readonly status: "deleted"; readonly expense: Expense }
  | { readonly status: "undone"; readonly expense: Expense }
  | { readonly status: "saved-undone"; readonly expense: Expense };

export type ManualExpenseContext = {
  readonly persistenceKey: string;
  readonly restoreExisting: boolean;
  readonly restored: boolean;
  readonly draft: ManualExpenseDraft | null;
  readonly originalExpense: Expense | null;
  readonly originalObservations: readonly BarcodeObservation[];
  readonly barcodeProductLabels: Readonly<Record<string, string>>;
  readonly openRequest: ManualExpenseOpenRequest | null;
  readonly validation: ManualExpenseValidationErrors;
  readonly persistenceRevision: number;
  readonly result: ExpenseCommitOutput | null;
  readonly deletedExpense: Expense | null;
  readonly deletedObservations: readonly BarcodeObservation[];
  readonly error: ContractFailure | null;
};

export type ManualExpenseMachineInput = {
  readonly restoreExisting?: boolean;
  readonly persistenceKey?: string;
  readonly request?: ManualExpenseOpenRequest;
};

export type ManualExpenseDependencies = {
  readonly local: LocalPort;
  readonly organization: ProjectCategoryService;
  readonly clock?: Pick<ClockPort, "now">;
  readonly ids?: Pick<IdPort, "next">;
  readonly expenseDayBoundary?: string;
  readonly draftStorage?: "memory" | "device";
  readonly commitNewExpense?: (
    input: CommitManualExpenseInput,
  ) => Promise<ExpenseCommitOutput>;
};

export type PersistedManualExpense = {
  readonly version: 1;
  readonly kind: "manual-expense-draft";
  readonly revision: number;
  readonly draft: ManualExpenseDraft;
  readonly originalExpenseId?: string;
};

export type HydratedManualExpense = {
  readonly revision: number;
  readonly draft: ManualExpenseDraft;
  readonly originalExpense: Expense | null;
  readonly originalObservations?: readonly BarcodeObservation[];
  readonly barcodeProductLabels?: Readonly<Record<string, string>>;
};

export type PersistDraftInput = {
  readonly key: string;
  readonly revision: number;
  readonly draft: ManualExpenseDraft;
  readonly originalExpenseId?: string;
};

export type HydrateDraftInput = {
  readonly key: string;
  readonly request?: ManualExpenseOpenRequest;
};
export type ClearDraftInput = { readonly key: string };
export type CommitManualExpenseInput = {
  readonly key: string;
  readonly draft: ManualExpenseDraft;
  readonly originalExpenseId?: string;
};
export type DeleteManualExpenseInput = {
  readonly key: string;
  readonly expense: Expense;
};
export type RestoreManualExpenseInput = {
  readonly key: string;
  readonly expense: Expense;
  readonly observations?: readonly BarcodeObservation[];
};

export const DEFAULT_EXPENSE_DAY_BOUNDARY = "03:00";
export const RECOVERY_KEY_PREFIX = "workflow:manual-expense:draft:";
export const DEFAULT_PERSISTENCE_KEY = "workflow:manual-expense";

export type ManualExpenseCommitForShell = OrganizationCommitOutput;
export type ManualExpenseRoute = ShellRoute;
