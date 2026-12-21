import { useState } from "react";
import type { McpActivityEntry } from "../../domain/mcp/index.ts";
import {
  AdaptiveDialog,
  Badge,
  Banner,
  Button,
  DateText,
  FormActions,
  List,
  ListRow,
  MoneyText,
  Stack,
  Text,
} from "../../design-system/index.ts";
import "./mcp-ui.css";

function entryTitle(entry: McpActivityEntry): string {
  const merchant = entry.merchant?.trim();
  const description = entry.description.trim();
  if (merchant) return merchant;
  if (description) return description;
  return entry.kind === "receipt" ? "Receipt" : "Expense";
}

function summarizeEntries(entries: readonly McpActivityEntry[]): string {
  const receiptCount = entries.filter((e) => e.kind === "receipt").length;
  const expenseCount = entries.length - receiptCount;
  const parts: string[] = [];
  if (receiptCount > 0) {
    parts.push(
      `${receiptCount} ${receiptCount === 1 ? "receipt" : "receipts"}`,
    );
  }
  if (expenseCount > 0) {
    parts.push(
      `${expenseCount} ${expenseCount === 1 ? "expense" : "expenses"}`,
    );
  }
  return parts.join(", ");
}

export function AiActivityEntryRow({
  entry,
  exists,
  showUnreadBadge = false,
  onOpenReceipt,
  onOpenExpense,
}: {
  readonly entry: McpActivityEntry;
  readonly exists: boolean;
  readonly showUnreadBadge?: boolean;
  readonly onOpenReceipt: (receiptId: string) => void;
  readonly onOpenExpense: (expenseId: string) => void;
}) {
  const title = entryTitle(entry);
  const subtitle = entry.merchant?.trim() && entry.description.trim()
    ? entry.description.trim()
    : undefined;
  return (
    <ListRow>
      <div className="mcp-ui-entry">
        <div className="mcp-ui-entry__header">
          <div className="mcp-ui-entry__main">
            <Stack gap={1}>
              <strong>{title}</strong>
              {subtitle
                ? <Text size="caption" tone="secondary">{subtitle}</Text>
                : null}
              <div className="mcp-ui-entry__meta">
                <Badge tone="info">
                  {entry.kind === "receipt"
                    ? `Receipt${
                      entry.lineCount !== undefined
                        ? ` · ${entry.lineCount} ${
                          entry.lineCount === 1 ? "item" : "items"
                        }`
                        : ""
                    }`
                    : "Expense"}
                </Badge>
                {showUnreadBadge && !entry.read
                  ? <Badge tone="warning">New</Badge>
                  : null}
                <DateText value={entry.date} />
                <Text size="caption" tone="secondary">
                  {entry.projectName} · {entry.categoryName}
                </Text>
                {entry.categoryRedirected
                  ? <Badge tone="warning">Category redirected</Badge>
                  : null}
              </div>
            </Stack>
          </div>
          <div className="mcp-ui-entry__trailing">
            <MoneyText amount={entry.amount} currency={entry.currency} />
          </div>
        </div>
        <div className="mcp-ui-entry__actions">
          {exists
            ? (
              <Button
                variant="secondary"
                onPress={() =>
                  entry.kind === "receipt"
                    ? onOpenReceipt(entry.recordId)
                    : onOpenExpense(entry.recordId)}
              >
                {entry.kind === "receipt" ? "Open receipt" : "Edit expense"}
              </Button>
            )
            : <Badge tone="neutral">Deleted</Badge>}
        </div>
      </div>
    </ListRow>
  );
}

export type AiActivityBannerProps = {
  readonly entries: readonly McpActivityEntry[];
  readonly existingExpenseIds: ReadonlySet<string>;
  readonly existingReceiptIds: ReadonlySet<string>;
  readonly onOpenReceipt: (receiptId: string) => void;
  readonly onOpenExpense: (expenseId: string) => void;
  readonly onDismiss: (opIds: readonly string[]) => void;
};

export function AiActivityBanner({
  entries,
  existingExpenseIds,
  existingReceiptIds,
  onOpenReceipt,
  onOpenExpense,
  onDismiss,
}: AiActivityBannerProps) {
  const [dialogOpen, setDialogOpen] = useState(false);

  if (entries.length === 0) return null;

  const opIds = entries.map((entry) => entry.opId);
  const title = entries.length === 1
    ? "1 entry added by AI"
    : `${entries.length} entries added by AI`;
  const summary = summarizeEntries(entries);
  const hasRedirect = entries.some((entry) => entry.categoryRedirected);

  return (
    <Banner
      tone="info"
      title={title}
      action={
        <div className="mcp-ui-banner__actions">
          <AdaptiveDialog
            isOpen={dialogOpen}
            onOpenChange={setDialogOpen}
            title="Added by AI"
            trigger={
              <Button
                variant="secondary"
                onPress={() => setDialogOpen(true)}
              >
                Review changes
              </Button>
            }
          >
            {(close) => (
              <Stack gap={4}>
                <Text tone="secondary">
                  Review entries synced from your AI assistant. Open any item to
                  edit or delete it right away.
                </Text>
                <List label="Entries added by AI">
                  {entries.map((entry) => {
                    const exists = entry.kind === "receipt"
                      ? existingReceiptIds.has(entry.recordId)
                      : existingExpenseIds.has(entry.recordId);
                    return (
                      <AiActivityEntryRow
                        key={entry.opId}
                        entry={entry}
                        exists={exists}
                        onOpenReceipt={(receiptId) => {
                          close();
                          onOpenReceipt(receiptId);
                        }}
                        onOpenExpense={(expenseId) => {
                          close();
                          onOpenExpense(expenseId);
                        }}
                      />
                    );
                  })}
                </List>
                <FormActions>
                  <Button variant="secondary" onPress={close}>
                    Close
                  </Button>
                  <Button
                    onPress={() => {
                      onDismiss(opIds);
                      close();
                    }}
                  >
                    Mark all reviewed
                  </Button>
                </FormActions>
              </Stack>
            )}
          </AdaptiveDialog>
          <Button variant="quiet" onPress={() => onDismiss(opIds)}>
            Dismiss
          </Button>
        </div>
      }
    >
      {hasRedirect
        ? `${summary}. Some deleted categories were redirected.`
        : `${summary}. Open any item to edit or delete it.`}
    </Banner>
  );
}
