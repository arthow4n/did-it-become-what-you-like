import type { ManualExpenseDependencies } from "../../actors/manual-expense/types.ts";
import type { ExpenseCommitOutput } from "../../actors/contracts/index.ts";
import { useActorRef, useSelector } from "@xstate/react";
import type { ActorRefFrom, SnapshotFrom } from "xstate";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Trash2, X } from "lucide-react";
import {
  createManualExpenseMachine,
  currentProject,
  DEFAULT_EXPENSE_DAY_BOUNDARY,
  isDraftModified,
  type ManualExpenseOpenRequest,
  type ManualExpenseValidationErrors,
  newManualExpenseDraft,
  newRecoveryKey,
} from "../../actors/manual-expense.ts";
import { loadExpenseObservations } from "../../actors/manual-expense/operations.ts";
import type { LocalPort } from "../../adapters/ports/local.ts";
import type { Expense } from "../../domain/index.ts";
import { expenseDateForLocalNow } from "../../domain/queries/calendar.ts";
import type {
  ProjectCategoryService,
  ProjectCategoryState,
} from "../../domain/organization.ts";
import {
  Button,
  ConfirmDialog,
  ContentContainer,
  DraftStatus,
  ErrorSummary,
  ExpenseForm,
  FormActions,
  IconButton,
  Inline,
  InlineNotice,
  MoneyText,
  PageHeader,
  Stack,
} from "../../design-system/index.ts";
import { useNotifyLocalMutation } from "../sync-ui/index.ts";
import {
  ExpenseBarcodeAction,
  ManualExpenseFields,
} from "./manual-expense-fields.tsx";
import { useCalendarToday } from "./local-calendar.ts";
import { LoadingScreen } from "./navigation.tsx";

export function ManualExpenseRecoveryScreen({
  message,
  onRetry,
  onClose,
  title = "New expense",
}: {
  message: string;
  onRetry: () => void;
  onClose: () => void;
  title?: string;
}) {
  return (
    <ContentContainer size="readable">
      <Stack gap={4}>
        <PageHeader headingLevel={1} title={title} />
        <InlineNotice
          tone="danger"
          title="The expense form could not be opened"
          action={
            <Inline>
              <Button variant="secondary" onPress={onRetry}>
                Retry opening expense
              </Button>
              <Button variant="quiet" onPress={onClose}>
                Back to expenses
              </Button>
            </Inline>
          }
        >
          {message}
        </InlineNotice>
      </Stack>
    </ContentContainer>
  );
}
export function SavedExpenseCompletionScreen({
  expense,
  isUndoing,
  error,
  onUndo,
  onRetry,
  onContinue,
}: {
  expense: Expense;
  isUndoing: boolean;
  error?: string;
  onUndo: () => void;
  onRetry: () => void;
  onContinue: () => void;
}) {
  return (
    <ContentContainer size="readable">
      <Stack gap={4}>
        <PageHeader headingLevel={1} title="Expense saved" />
        <InlineNotice
          tone="positive"
          title={expense.merchant ?? "Saved on this device"}
          action={
            <Inline justify="end">
              <Button
                variant="secondary"
                isDisabled={isUndoing}
                onPress={onUndo}
              >
                Undo saved expense
              </Button>
              <Button
                variant="quiet"
                isDisabled={isUndoing}
                onPress={onContinue}
              >
                Continue to expenses
              </Button>
            </Inline>
          }
        >
          You can undo this save until you leave this screen.
        </InlineNotice>
        {error
          ? (
            <InlineNotice
              tone="danger"
              title="Undo failed"
              action={
                <Button variant="secondary" onPress={onRetry}>
                  Retry undo
                </Button>
              }
            >
              {error}
            </InlineNotice>
          )
          : null}
      </Stack>
    </ContentContainer>
  );
}
export const ManualExpenseScreen = memo(function ManualExpenseScreen({
  repository,
  commitNewExpense,
  service,
  state,
  request,
  onSaved,
  onManualReceipt,
  onScan,
  onUsefulAction,
  onDirtyChange,
  onDiscardDisabledChange,
  resumeKey,
  onDraftKey,
  discardRequest,
  onClosed,
  expenseDayBoundary,
}: {
  repository: LocalPort;
  commitNewExpense?: ManualExpenseDependencies["commitNewExpense"];
  service: ProjectCategoryService;
  state: ProjectCategoryState;
  request: ManualExpenseOpenRequest;
  expenseDayBoundary?: string;
  onSaved: (
    expense: Expense,
    change?: ExpenseCommitOutput["recordsChange"],
  ) => void;
  onManualReceipt?: () => void;
  onScan?: () => void;
  onUsefulAction?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onDiscardDisabledChange?: (disabled: boolean) => void;
  resumeKey?: string;
  onDraftKey?: (key: string) => void;
  discardRequest?: number;
  onClosed: (status?: "deleted" | "saved") => void;
}) {
  const [session] = useState(() => ({
    persistenceKey: resumeKey ?? newRecoveryKey(),
    restoreExisting: Boolean(resumeKey),
  }));
  const synchronousInitialDraft = useMemo(() => {
    if (request.expense || request.initialDraft) return null;
    try {
      const project = currentProject(state, request.projectId);
      const boundary = expenseDayBoundary ?? DEFAULT_EXPENSE_DAY_BOUNDARY;
      const now = new Date();
      return newManualExpenseDraft(
        project,
        expenseDateForLocalNow(now, boundary),
        now,
      );
    } catch {
      return null;
    }
  }, [request, state, expenseDayBoundary]);
  const effectiveRequest = useMemo(() => {
    if (synchronousInitialDraft) {
      return { ...request, initialDraft: synchronousInitialDraft };
    }
    return request;
  }, [request, synchronousInitialDraft]);
  const machine = useMemo(
    () =>
      createManualExpenseMachine({
        local: repository,
        organization: service,
        expenseDayBoundary,
        draftStorage: "device",
        commitNewExpense: request.expense ? undefined : commitNewExpense,
      }),
    [
      repository,
      service,
      expenseDayBoundary,
      request.expense,
      commitNewExpense,
    ],
  );
  const actor = useActorRef(machine, {
    input: { ...session, request: effectiveRequest },
  });
  // Field values subscribe below. A keystroke must not rebuild the form host,
  // status panels, or shell; they only need workflow and feedback changes.
  const snapshot = useSelector(actor, (value) => value, sameFormStatus);
  useEffect(() => {
    onDraftKey?.(snapshot.context.persistenceKey);
  }, [snapshot.context.persistenceKey, onDraftKey]);
  const send = actor.send;
  const today = useCalendarToday();
  const editing = snapshot.matches("editing");
  useEffect(() => {
    if (editing) send({ type: "expense.check-calendar", today });
  }, [editing, send, today]);
  const completionHandled = useRef(false);
  const notifiedResultId = useRef<string | null>(null);
  const savedResultId = useRef<string | null>(null);
  const handledDiscardRequest = useRef(discardRequest ?? 0);
  const notifyLocalMutation = useNotifyLocalMutation();
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  const onManualReceiptRef = useRef(onManualReceipt);
  onManualReceiptRef.current = onManualReceipt;
  const onUsefulActionRef = useRef(onUsefulAction);
  onUsefulActionRef.current = onUsefulAction;
  const handleManualReceipt = useCallback(() => {
    onManualReceiptRef.current?.();
  }, []);
  useEffect(() => {
    if (snapshot.matches("idle") && !snapshot.context.draft) {
      send({ type: "expense.open", request: effectiveRequest });
    }
  }, [effectiveRequest, send, snapshot]);
  // Let the rest of the form open immediately, but never offer an empty
  // barcode editor while the existing codes are still on their way.
  const [lookup, setLookup] = useState<"loading" | "ready" | "failed">(
    request.expense && !session.restoreExisting ? "loading" : "ready",
  );
  useEffect(() => {
    const expenseId = effectiveRequest?.expense?.id;
    if (!expenseId || lookup !== "loading") return;
    let cancelled = false;
    void loadExpenseObservations(repository, expenseId).then(
      ({ observations, productLabels }) => {
        if (!cancelled) {
          send({
            type: "expense.observations-loaded",
            expenseId,
            observations,
            productLabels,
          });
          setLookup("ready");
        }
      },
      () => {
        if (!cancelled) setLookup("failed");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [repository, effectiveRequest?.expense?.id, send, lookup]);
  useEffect(() => {
    const savedExpense = snapshot.context.result?.expense;
    const completedSave = savedExpense !== undefined &&
      snapshot.matches("saved");
    if (savedExpense && notifiedResultId.current !== savedExpense.id) {
      notifiedResultId.current = savedExpense.id;
      notifyLocalMutation?.();
      onUsefulActionRef.current?.();
    }
    if (completedSave && savedResultId.current !== savedExpense.id) {
      savedResultId.current = savedExpense.id;
      onSavedRef.current(savedExpense, snapshot.context.result?.recordsChange);
      send({ type: "expense.finish-save" });
    }
    if (completionHandled.current) return;
    if (snapshot.matches("deleted")) {
      send({ type: "expense.finish-delete" });
      return;
    }
    if (
      snapshot.matches("discarded") || snapshot.matches("cancelled") ||
      snapshot.matches("deletedOutput") || snapshot.matches("savedOutput") ||
      snapshot.matches("savedUndone")
    ) {
      completionHandled.current = true;
      onClosedRef.current(
        snapshot.matches("deletedOutput")
          ? "deleted"
          : snapshot.matches("savedOutput")
          ? "saved"
          : undefined,
      );
    }
  }, [send, snapshot, notifyLocalMutation]);
  const dirty = useSelector(
    actor,
    (value) =>
      value.hasTag("saving") || value.hasTag("dirty") &&
        isDraftModified(
          value.context.draft,
          value.context.originalExpense,
          value.context.originalObservations,
          value.context.openRequest?.initialDraft,
        ),
  );
  const saving = snapshot.hasTag("saving");
  useEffect(() => {
    onDiscardDisabledChange?.(saving);
  }, [saving, onDiscardDisabledChange]);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  useEffect(() => {
    onDirtyChangeRef.current?.(dirty);
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    globalThis.addEventListener("beforeunload", onBeforeUnload);
    return () => globalThis.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);
  useEffect(() => {
    if (
      discardRequest === undefined ||
      discardRequest === handledDiscardRequest.current
    ) return;
    handledDiscardRequest.current = discardRequest;
    const current = actor.getSnapshot();
    if (
      current.matches("idle") ||
      current.matches("hydrateFailed") ||
      current.matches("openFailed") ||
      current.matches("saved") ||
      current.matches("savedUndoFailed")
    ) {
      onClosedRef.current();
      return;
    }
    if (
      current.matches("deleteConfirming") || current.matches("deleteFailed")
    ) {
      send({ type: "expense.cancel-delete" });
    }
    if (current.matches("discardFailed")) {
      send({ type: "expense.retry-discard" });
      return;
    }
    send({ type: "expense.discard" });
    if (actor.getSnapshot().matches("discardConfirming")) {
      send({ type: "expense.confirm-discard" });
    }
  }, [actor, discardRequest, send]);
  const draft = snapshot.context.draft;
  const savedExpense = snapshot.context.result?.expense;
  if (
    (snapshot.matches("saved") || snapshot.matches("undoingSaved") ||
      snapshot.matches("savedUndoFailed")) &&
    savedExpense
  ) {
    return (
      <SavedExpenseCompletionScreen
        expense={savedExpense}
        isUndoing={snapshot.matches("undoingSaved")}
        error={snapshot.context.error?.message}
        onUndo={() => send({ type: "expense.undo-saved" })}
        onRetry={() => send({ type: "expense.retry-undo" })}
        onContinue={() => send({ type: "expense.finish-save" })}
      />
    );
  }
  const retryOpening = () => {
    send({ type: "expense.retry-draft" });
  };
  if (snapshot.matches("openingAnotherFailed")) {
    return (
      <ManualExpenseRecoveryScreen
        message={snapshot.context.error?.message ??
          "The next expense form could not be opened."}
        title="Expense saved"
        onRetry={() => send({ type: "expense.retry" })}
        onClose={() => send({ type: "expense.finish-save" })}
      />
    );
  }
  if (
    (snapshot.matches("hydrateFailed") || snapshot.matches("openFailed") ||
      snapshot.matches("draftSaveFailed")) &&
    draft === null
  ) {
    return (
      <ManualExpenseRecoveryScreen
        message={snapshot.context.error?.message ??
          "Local draft data could not be restored."}
        title={request.expense ? "Edit expense" : "New expense"}
        onRetry={retryOpening}
        onClose={() => onClosedRef.current()}
      />
    );
  }
  if (draft === null) {
    return (
      <LoadingScreen title={request.expense ? "Edit expense" : "New expense"} />
    );
  }
  return (
    <ManualExpenseFormContent
      barcodeLookup={lookup}
      retryLookup={() => setLookup("loading")}
      snapshot={snapshot}
      send={send}
      state={state}
      actor={actor}
      onScan={onScan}
      onManualReceipt={onManualReceipt ? handleManualReceipt : undefined}
    />
  );
}, (prev, next) =>
  prev.repository === next.repository &&
  prev.resumeKey === next.resumeKey &&
  prev.service === next.service &&
  prev.state === next.state &&
  prev.request === next.request &&
  prev.expenseDayBoundary === next.expenseDayBoundary &&
  prev.discardRequest === next.discardRequest &&
  Boolean(prev.onScan) === Boolean(next.onScan) &&
  Boolean(prev.onManualReceipt) === Boolean(next.onManualReceipt));
type ManualExpenseSnapshot = SnapshotFrom<
  ReturnType<typeof createManualExpenseMachine>
>;
export type ManualExpenseActor = ActorRefFrom<
  ReturnType<typeof createManualExpenseMachine>
>;

function sameFormStatus(a: ManualExpenseSnapshot, b: ManualExpenseSnapshot) {
  return a.value === b.value &&
    a.context.originalExpense === b.context.originalExpense &&
    a.context.result === b.context.result &&
    a.context.error === b.context.error &&
    (a.context.draft === null) === (b.context.draft === null) &&
    a.context.validation === b.context.validation;
}

function ManualExpenseFormContent({
  barcodeLookup,
  retryLookup,
  snapshot,
  send,
  state,
  actor,
  onManualReceipt,
  onScan,
}: {
  barcodeLookup: "loading" | "ready" | "failed";
  retryLookup: () => void;
  snapshot: ManualExpenseSnapshot;
  send: ManualExpenseActor["send"];
  state: ProjectCategoryState;
  actor: ManualExpenseActor;
  onManualReceipt?: () => void;
  onScan?: () => void;
}) {
  const handleSubmit = useCallback(() => {
    send({ type: "expense.submit" });
  }, [send]);

  const handleNext = useCallback(
    () => send({ type: "expense.submit-and-add-another" }),
    [send],
  );
  const handleBack = useCallback(() => {
    send({ type: "expense.back" });
  }, [send]);

  const handleConfirmDiscard = useCallback(() => {
    send({ type: "expense.confirm-discard" });
  }, [send]);

  const handleKeepEditing = useCallback(() => {
    send({ type: "expense.keep-editing" });
  }, [send]);

  const handleRetrySave = useCallback(() => {
    send({ type: "expense.retry" });
  }, [send]);

  const handleDelete = useCallback(() => {
    send({ type: "expense.delete" });
  }, [send]);

  const handleConfirmDelete = useCallback(() => {
    send({ type: "expense.confirm-delete" });
  }, [send]);

  const validation = snapshot.context
    .validation as ManualExpenseValidationErrors;
  const busy = snapshot.hasTag("saving");
  const draftSaveFailed = snapshot.matches("draftSaveFailed");
  const saveFailed = snapshot.matches("saveFailed") ||
    snapshot.matches("saveAnotherFailed");
  const failed = draftSaveFailed || saveFailed;
  const deleteFailed = snapshot.matches("deleteFailed");
  const discardConfirming = snapshot.matches("discardConfirming");
  const formLocked = busy || deleteFailed ||
    snapshot.hasTag("confirming-delete") ||
    snapshot.hasTag("confirming-discard") || snapshot.matches("discardFailed");
  const errors = useMemo(
    () =>
      Object.entries(validation).map(([id, message]) => ({
        id,
        message,
      })),
    [validation],
  );
  const errorMessage = snapshot.context.error?.message;
  const statusNode = useMemo(() => {
    if (draftSaveFailed) {
      return (
        <InlineNotice
          tone="warning"
          title="Draft backup failed"
          action={
            <Button
              variant="secondary"
              onPress={() => send({ type: "expense.retry-draft" })}
            >
              Retry backup
            </Button>
          }
        >
          Keep this page open until you save the expense or retry the backup.
        </InlineNotice>
      );
    }
    if (failed) {
      return (
        <DraftStatus
          state="failed"
          detail={errorMessage}
          action={saveFailed
            ? (
              <Button
                variant="secondary"
                onPress={handleRetrySave}
              >
                Retry save
              </Button>
            )
            : undefined}
        />
      );
    }
    if (snapshot.context.restored) {
      return (
        <div className="local-ui-restored" role="status">
          Draft restored
          <Button isDisabled={formLocked} variant="quiet" onPress={handleBack}>
            Discard draft
          </Button>
        </div>
      );
    }
    return undefined;
  }, [
    snapshot.context.restored,
    handleBack,
    formLocked,
    draftSaveFailed,
    send,
    errorMessage,
    failed,
    handleRetrySave,
    saveFailed,
  ]);
  const original = snapshot.context.originalExpense;
  const isEditingExisting = original !== null;
  const previous = !isEditingExisting
    ? snapshot.context.result?.expense
    : undefined;
  const formRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!previous) return;
    formRef.current?.querySelector<HTMLInputElement>(
      ".local-ui-expense-amount input",
    )?.focus({ preventScroll: true });
    document.scrollingElement?.scrollTo?.(0, 0);
  }, [previous?.id]);
  useEffect(() => {
    const invalid = formRef.current?.querySelector<HTMLInputElement>(
      "input[aria-invalid=true]",
    );
    if (!invalid) return;
    invalid.focus({ preventScroll: true });
    invalid.scrollIntoView?.({ block: "center" });
  }, [validation]);
  const actionsNode = useMemo(
    () => (
      <>
        {!isEditingExisting && (
          <Button
            variant="secondary"
            pending={busy && snapshot.matches("savingForAnother")}
            isDisabled={formLocked}
            onPress={handleNext}
          >
            Save + next
          </Button>
        )}
        <Button
          pending={busy && !snapshot.matches("savingForAnother")}
          isDisabled={formLocked}
          onPress={handleSubmit}
        >
          Save expense
        </Button>
      </>
    ),
    [
      busy,
      formLocked,
      handleSubmit,
      handleNext,
      isEditingExisting,
      snapshot.value,
    ],
  );
  const headerNode = (
    <div className="local-ui-manual-expense__header">
      <PageHeader
        headingLevel={1}
        title={isEditingExisting ? "Edit expense" : "New expense"}
        leading={
          <IconButton
            icon={<X />}
            aria-label="Close"
            variant="quiet"
            isDisabled={formLocked}
            onPress={handleBack}
          />
        }
        actions={
          <>
            {!isEditingExisting && onScan && (
              <Button
                isDisabled={formLocked}
                onPress={onScan}
                variant="secondary"
                className="local-ui-scan-shortcut"
                aria-label="Scan receipt"
              >
                Scan
              </Button>
            )}
            <ExpenseBarcodeAction
              actor={actor}
              isDisabled={formLocked || barcodeLookup !== "ready"}
            />
          </>
        }
      />
    </div>
  );
  return (
    <ContentContainer size="form">
      <Stack gap={3} className="local-ui-manual-expense">
        {headerNode}
        {barcodeLookup === "failed" && (
          <InlineNotice
            title="Couldn’t load barcodes"
            tone="warning"
            action={
              <Button variant="secondary" onPress={retryLookup}>Retry</Button>
            }
          >
            Saving other changes keeps the existing codes.
          </InlineNotice>
        )}
        {previous && (
          <div role="status" className="local-ui-expense-saved">
            <Check aria-hidden="true" size={16} /> Saved{" "}
            <MoneyText amount={previous.amount} currency={previous.currency} />
          </div>
        )}
        <div ref={formRef} className="local-ui-manual-expense__form">
          <ExpenseForm
            stickyActions
            status={statusNode}
            actions={actionsNode}
          >
            {errors.length > 1 || validation.barcodeObservations
              ? <ErrorSummary errors={errors} />
              : null}
            <ManualExpenseFields
              actor={actor}
              state={state}
              autoFocus={!isEditingExisting && !snapshot.context.restored}
              onManualReceipt={isEditingExisting ? undefined : onManualReceipt}
              validation={validation}
              isDisabled={formLocked}
            />
            {snapshot.matches("discardFailed")
              ? (
                <InlineNotice tone="danger" title="Changes were not discarded">
                  <Button
                    variant="secondary"
                    onPress={() => send({ type: "expense.retry-discard" })}
                  >
                    Retry discard
                  </Button>
                </InlineNotice>
              )
              : null}
            {snapshot.context.originalExpense &&
                !snapshot.matches("deleteConfirming") &&
                !deleteFailed
              ? (
                <FormActions className="local-ui-delete-actions">
                  <Button
                    variant="quiet"
                    isDisabled={formLocked}
                    onPress={handleDelete}
                    className="local-ui-delete-trigger"
                  >
                    <Trash2 size={18} aria-hidden="true" /> Delete this expense
                  </Button>
                </FormActions>
              )
              : null}
            {deleteFailed
              ? (
                <InlineNotice tone="danger" title="Expense deletion failed">
                  {snapshot.context.error?.message ??
                    "The expense could not be deleted."}
                  <FormActions className="local-ui-delete-actions">
                    <Button
                      variant="secondary"
                      onPress={() => send({ type: "expense.retry-delete" })}
                    >
                      Retry deletion
                    </Button>
                    <Button
                      variant="quiet"
                      onPress={() => send({ type: "expense.cancel-delete" })}
                    >
                      Keep expense
                    </Button>
                  </FormActions>
                </InlineNotice>
              )
              : null}
          </ExpenseForm>
        </div>
        <ConfirmDialog
          title="Discard unsaved changes?"
          description={isEditingExisting
            ? "The saved expense will stay as it was."
            : "This draft will be removed from this device."}
          isOpen={discardConfirming}
          cancelLabel="Keep editing"
          onCancel={handleKeepEditing}
          confirmLabel="Discard changes"
          confirmVariant="danger"
          onConfirm={handleConfirmDiscard}
        />
        {original && (
          <ConfirmDialog
            title="Delete this expense?"
            description={
              <>
                {original.merchant || original.description || original.date} ·
                {" "}
                <MoneyText
                  amount={original.amount}
                  currency={original.currency}
                />
                <br />This cannot be undone.
              </>
            }
            isOpen={snapshot.matches("deleteConfirming")}
            cancelLabel="Keep expense"
            onCancel={() => send({ type: "expense.cancel-delete" })}
            confirmLabel="Delete expense"
            confirmVariant="danger"
            onConfirm={handleConfirmDelete}
          />
        )}
      </Stack>
    </ContentContainer>
  );
}
