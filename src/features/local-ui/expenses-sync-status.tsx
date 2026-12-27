import { useMemo } from "react";
import type { Expense, ReceiptParent } from "../../domain/index.ts";
import { Banner, Button, Inline } from "../../design-system/index.ts";
import { AiActivityBanner } from "../mcp-ui/index.ts";
import {
  SyncStatusIndicator,
  useAiActivityStatus,
  useSyncStatus,
} from "../sync-ui/index.ts";

// Keep changing sync status out of the expense list's subscription boundary.
export function ExpensesSyncStatus() {
  const syncStatus = useSyncStatus();
  return syncStatus
    ? (
      <SyncStatusIndicator
        view={syncStatus.view}
        onOpenSync={syncStatus.onOpenSync}
        onReconnect={syncStatus.onReconnect}
      />
    )
    : null;
}

export function ExpensesAiActivityBanner({
  expenses,
  receipts,
  currentProjectId,
  onEdit,
  onViewReceipt,
  onReview,
}: {
  readonly expenses: readonly Expense[];
  readonly receipts: readonly ReceiptParent[];
  readonly currentProjectId?: string;
  readonly onEdit: (expense: Expense) => void;
  readonly onReview: () => void;
  readonly onViewReceipt: (receiptId: string, focusedLineId?: string) => void;
}) {
  const aiActivity = useAiActivityStatus();
  const existingExpenseIds = useMemo(
    () => new Set(expenses.map((expense) => expense.id)),
    [expenses],
  );
  const existingReceiptIds = useMemo(
    () => new Set(receipts.map((receipt) => receipt.id)),
    [receipts],
  );
  if (!aiActivity || aiActivity.previewHidden) return null;
  return (
    <AiActivityBanner
      entries={aiActivity.unreadEntries}
      currentProjectId={currentProjectId}
      onReview={onReview}
      existingExpenseIds={existingExpenseIds}
      existingReceiptIds={existingReceiptIds}
      onOpenReceipt={(receiptId) => onViewReceipt(receiptId)}
      onOpenExpense={(expenseId) => {
        const found = expenses.find((expense) => expense.id === expenseId);
        if (found) onEdit(found);
      }}
      onHidePreview={aiActivity.onHidePreview}
      onMarkReviewed={aiActivity.onMarkReviewed}
    />
  );
}

export function ExpensesOfflineNotice({ onCheckConnection }: {
  onCheckConnection?: () => void;
}) {
  const syncStatus = useSyncStatus();
  const checkConnection = onCheckConnection ?? syncStatus?.onCheckConnection;
  return (
    <Banner tone="warning" title="Offline">
      {syncStatus?.view.mode === "configured"
        ? "Scanning and Drive sync need an internet connection."
        : "Scanning needs an internet connection."}
      {checkConnection
        ? (
          <Inline>
            <Button variant="secondary" onPress={checkConnection}>
              Check connection
            </Button>
          </Inline>
        )
        : null}
    </Banner>
  );
}
