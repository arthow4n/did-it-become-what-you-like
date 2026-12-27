import { useMemo, useState } from "react";
import type { Expense } from "../../domain/index.ts";
import type { ProjectCategoryState } from "../../domain/organization.ts";
import { CategoryChoices } from "../category-choices.tsx";
import {
  Check,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Settings2,
  Sparkles,
  X,
} from "lucide-react";
import type { CurrentActivityEntry } from "./current-activity.ts";
import {
  AdaptiveDialog,
  Button,
  ContentContainer,
  DateText,
  EmptyState,
  Heading,
  IconButton,
  InlineNotice,
  List,
  ListRow,
  MoneyText,
  receiptLineSummary,
  Stack,
  Text,
} from "../../design-system/index.ts";
import {
  type AiActivityStatus,
  useAiActivityStatus,
  useSyncStatus,
} from "../sync-ui/sync-status-context.tsx";
import { canSyncNow, syncStatusCopy } from "../sync-ui/sync-status.ts";
import "./mcp-ui.css";

function entryTitle(entry: CurrentActivityEntry) {
  return entry.merchant?.trim() || entry.description.trim() ||
    (entry.kind === "receipt" ? "Receipt" : "Expense");
}

function entryCategory(entry: CurrentActivityEntry) {
  if (entry.kind === "expense") return entry.categoryName;
  if (!entry.lineCount) return "Receipt";
  return entry.adjustmentCount === undefined
    ? `Receipt · ${entry.lineCount} ${entry.lineCount === 1 ? "line" : "lines"}`
    : `Receipt · ${receiptLineSummary(entry.lineCount, entry.adjustmentCount)}`;
}

type ReviewActions = {
  readonly onOpenReceipt: (receiptId: string) => void;
  readonly onOpenExpense: (expenseId: string) => void;
};

function openEntry(entry: CurrentActivityEntry, actions: ReviewActions) {
  if (entry.kind === "receipt") actions.onOpenReceipt(entry.recordId);
  else actions.onOpenExpense(entry.recordId);
}

export function AiActivityEntryRow(
  props: ReviewActions & {
    entry: CurrentActivityEntry;
    exists: boolean;
    showUnreadBadge?: boolean;
    onCategory?: () => void;
    savingCategory?: boolean;
    hideProject?: boolean;
    onReviewed?: (opId: string) => void;
  },
) {
  const { entry, exists, showUnreadBadge, onReviewed } = props;
  const title = entryTitle(entry);
  const subtitle = entry.merchant?.trim() && entry.description.trim();
  const meta = (
    <span className="mcp-ui-row__meta">
      {showUnreadBadge && !entry.read && <strong>New</strong>}
      <DateText value={entry.date} />
      {entry.time && (
        <>
          · <time dateTime={entry.time}>{entry.time.slice(0, 5)}</time>
        </>
      )}
      {!props.hideProject && <>{" · "}{entry.projectName}</>}
      {entry.categoryRedirected && <span>Category redirected</span>}
    </span>
  );
  return (
    <ListRow className="mcp-ui-row">
      <div className="mcp-ui-line">
        <div className="mcp-ui-main">
          <button
            type="button"
            className="mcp-ui-open"
            data-inbox-record={entry.recordId}
            disabled={!exists || props.savingCategory}
            onClick={() => openEntry(entry, props)}
          >
            <span className="mcp-ui-row__top">
              <strong>{title}</strong>
              {exists && (
                <MoneyText amount={entry.amount} currency={entry.currency} />
              )}
            </span>
            <span className="mcp-ui-sr">
              {exists
                ? entry.kind === "receipt" ? "Open receipt" : "Edit expense"
                : null}
            </span>
            {props.onCategory
              ? subtitle && (
                <span className="mcp-ui-row__details">{subtitle}</span>
              )
              : (
                <>
                  <span className="mcp-ui-row__details">
                    {!exists && (
                      <>
                        <strong>Deleted</strong> ·
                      </>
                    )}
                    {subtitle && <span>{subtitle} ·{" "}</span>}
                    {entryCategory(entry)}
                  </span>
                  {exists && entry.differentPrintedTotal && (
                    <span className="mcp-ui-row__details">
                      Printed{" "}
                      <MoneyText
                        amount={entry.differentPrintedTotal}
                        currency={entry.currency}
                      />
                    </span>
                  )}
                  {meta}
                </>
              )}
          </button>
          {props.onCategory && (
            <div className="mcp-ui-row__actions">
              <Button
                className="mcp-ui-category"
                variant="quiet"
                aria-label={`Category: ${entry.categoryName}. Change for ${title}`}
                isDisabled={props.savingCategory}
                onPress={props.onCategory}
              >
                <span>{entry.categoryName}</span>
                <ChevronDown size={15} aria-hidden="true" />
              </Button>
              {meta}
            </div>
          )}
        </div>
        {onReviewed && !entry.read
          ? (
            <IconButton
              aria-label={`Mark ${title} reviewed`}
              icon={<Check />}
              onPress={() => onReviewed(entry.opId)}
            />
          )
          : (exists && (
            <ChevronRight
              className="mcp-ui-chevron"
              aria-hidden="true"
              size={16}
            />
          ))}
      </div>
    </ListRow>
  );
}

type ActivityIds = {
  readonly existingExpenseIds: ReadonlySet<string>;
  readonly existingReceiptIds: ReadonlySet<string>;
};
function exists(entry: CurrentActivityEntry, ids: ActivityIds) {
  return (entry.kind === "receipt"
    ? ids.existingReceiptIds
    : ids.existingExpenseIds).has(entry.recordId);
}

export type AiActivityBannerProps = ReviewActions & ActivityIds & {
  readonly entries: readonly CurrentActivityEntry[];
  readonly currentProjectId?: string;
  readonly onReview: () => void;
  readonly onHidePreview: () => void;
  readonly onMarkReviewed: (opIds: readonly string[]) => void;
};

export function AiActivityBanner(props: AiActivityBannerProps) {
  const { entries, onReview, onMarkReviewed } = props;
  const latest = entries[0];
  if (!latest) return null;
  const live = exists(latest, props);
  const single = entries.length === 1 && live;
  const title = entries.length === 1
    ? "1 entry added by AI"
    : `${entries.length} entries added by AI`;
  return (
    <div className="mcp-ui-preview">
      <button
        className="mcp-ui-preview__button"
        type="button"
        onClick={() => single ? openEntry(latest, props) : onReview()}
      >
        <span className="mcp-ui-preview__title">
          <Sparkles size={15} aria-hidden="true" />
          {title}
          <ChevronRight aria-hidden="true" size={15} />
        </span>
        <span className="mcp-ui-row__top">
          <strong>
            {entries.length > 1 && (
              <span className="mcp-ui-latest">Latest ·{" "}</span>
            )}
            {entryTitle(latest)}
          </strong>
          {live
            ? <MoneyText amount={latest.amount} currency={latest.currency} />
            : <span>Deleted</span>}
        </span>
        {single && (
          <span className="mcp-ui-row__details">
            {entryCategory(latest)}
            {latest.projectId !== props.currentProjectId && (
              <>{" · "}{latest.projectName}</>
            )}
          </span>
        )}
        {entries.some((e) => e.categoryRedirected) && (
          <span className="mcp-ui-row__details">Category redirected</span>
        )}
      </button>
      {entries.length === 1
        ? (
          <IconButton
            aria-label={`Mark ${entryTitle(latest)} reviewed`}
            title="Mark reviewed"
            icon={<Check />}
            onPress={() => onMarkReviewed([latest.opId])}
          />
        )
        : (
          <IconButton
            aria-label="Hide preview"
            title="Hide preview and keep entries new in the AI inbox"
            icon={<X />}
            onPress={props.onHidePreview}
          />
        )}
    </div>
  );
}

function InboxToolbar(
  { activity, offline, onSettings }: {
    activity: AiActivityStatus | null;
    offline: boolean;
    onSettings: () => void;
  },
) {
  const sync = useSyncStatus();
  const view = sync?.view.mode === "configured" ? sync.view : undefined;
  const queued = view?.localChangesQueued ||
    (view?.pendingChangeCount ?? 0) > 0;
  const syncing = view?.sync === "syncing" || view?.sync === "recovering";
  const busy = activity?.checking || syncing;
  const disconnected = offline || view?.network === "offline";
  const needsAttention = view && !syncing && !disconnected &&
    (!canSyncNow(view) || view.sync === "conflict");
  // A device can lose its Drive session while the assistant key is still
  // active. Offer the same recovery as Expenses, even before onCheck exists.
  const reconnect = !disconnected && view?.sync === "authorization-error";
  const checkAccount = sync?.view.mode === "account-switch-confirmation";
  const connecting = sync?.view.mode === "connecting";
  const restoreDrive = sync?.view.mode === "disconnected" &&
    Boolean(activity?.entries.length);
  const push = Boolean(activity?.onSyncNow && queued);
  const retry = activity?.chatUpdate === "failed";
  const checkedAt = activity?.checkedAt?.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const label = disconnected
    ? queued ? "Offline · saved here" : "Offline · saved entries"
    : reconnect
    ? "Drive sign-in needed"
    : checkAccount
    ? "Check Drive account"
    : connecting
    ? "Connecting to Drive…"
    : restoreDrive
    ? "Drive disconnected"
    : needsAttention
    ? syncStatusCopy(view).label
    : syncing
    ? "Syncing with Drive…"
    : activity?.checking
    ? "Checking inbox…"
    : push
    ? "Saved here · Sync to update chat"
    : retry
    ? "ChatGPT may be out of date."
    : checkedAt
    ? activity?.chatUpdate === "published"
      ? `ChatGPT updated at ${checkedAt}`
      : `Checked at ${checkedAt}`
    : "ChatGPT and other assistants";
  const connected = activity?.onCheck && activity.configured !== false;
  const needsSetup = !connected && !needsAttention && !syncing && !connecting &&
    !checkAccount && !restoreDrive && !disconnected;
  const hasEntries = Boolean(activity?.entries.length);
  return (
    <>
      <header className="mcp-ui-toolbar mcp-ui-sync">
        <div>
          <Heading level={1}>AI inbox</Heading>
          {!needsSetup && (
            <div role="status">
              <Text tone="secondary" size="caption">{label}</Text>
            </div>
          )}
        </div>
        {reconnect
          ? (
            <Button
              aria-label="Reconnect Google Drive"
              onPress={sync?.onReconnect}
            >
              Reconnect
            </Button>
          )
          : !disconnected && (needsAttention || checkAccount || restoreDrive)
          ? (
            <Button variant="secondary" onPress={sync?.onOpenSync}>
              {restoreDrive ? "Connect Drive" : "Sync details"}
            </Button>
          )
          : connected && (push || retry
            ? (
              <Button
                isDisabled={disconnected || busy}
                pending={busy}
                onPress={push ? activity.onSyncNow : activity.onCheck}
              >
                {push ? "Sync now" : "Retry update"}
              </Button>
            )
            : (
              <IconButton
                aria-label="Check inbox"
                title="Check inbox"
                isDisabled={disconnected || busy}
                pending={busy}
                icon={<RefreshCw />}
                onPress={activity.onCheck}
              />
            ))}
        <IconButton
          aria-label="Inbox settings"
          icon={<Settings2 />}
          onPress={onSettings}
        />
      </header>
      {needsSetup && (
        <InlineNotice
          title={hasEntries
            ? "Connect an assistant"
            : "Record expenses from chat"}
          tone="info"
          action={
            <Button variant="secondary" onPress={onSettings}>
              AI assistant settings
            </Button>
          }
        >
          {hasEntries
            ? "Your saved purchases are here. Check the assistant connection to receive new ones."
            : "Connect ChatGPT or another assistant. Purchases you log there will appear here."}
        </InlineNotice>
      )}
    </>
  );
}

export function AiInboxScreen(
  props: ReviewActions & ActivityIds & {
    onSettings: () => void;
    ledger?: ProjectCategoryState;
    savingCategory?: boolean;
    onCategorize?: (expense: Expense, categoryId: string) => void;
    offline: boolean;
  },
) {
  const activity = useAiActivityStatus();
  const [selected, setSelected] = useState<Expense>();
  const ledger = props.ledger;
  const expenses = useMemo(
    () => new Map(ledger?.expenses.map((e) => [e.id, e])),
    [ledger?.expenses],
  );
  const canChoose = ledger?.categories.some((c) => !c.archived && !c.system) &&
    props.onCategorize;

  const entries = activity?.entries ?? [];
  const unread = activity?.unreadEntries ?? [];
  const canCheck = activity?.onCheck && activity.configured !== false;
  return (
    <ContentContainer size="readable">
      <Stack gap={3}>
        <InboxToolbar
          offline={props.offline}
          activity={activity}
          onSettings={props.onSettings}
        />
        {activity?.error && !props.offline && (
          <InlineNotice
            tone="danger"
            title={activity.chatUpdate === "failed"
              ? "Chat update failed"
              : "Inbox check failed"}
          >
            {activity.error}
          </InlineNotice>
        )}
        {entries.length > 0
          ? (
            <>
              <div className="mcp-ui-toolbar">
                <Text tone="secondary" size="label">
                  {unread.length ? `${unread.length} new` : "All reviewed"}
                </Text>
                {unread.length > 0 && (
                  <Button
                    variant="quiet"
                    onPress={() =>
                      activity?.onMarkReviewed(unread.map((e) => e.opId))}
                  >
                    Mark all reviewed
                  </Button>
                )}
              </div>
              <List label="Recent AI activity" className="mcp-ui-list">
                {entries.map((entry) => {
                  const expense = entry.kind === "expense"
                    ? expenses.get(entry.recordId)
                    : undefined;
                  const change = expense && canChoose &&
                    expense.source === "manual" &&
                    ledger?.projects.some((p) =>
                      p.id === expense.projectId && !p.archived
                    );
                  return (
                    <AiActivityEntryRow
                      hideProject={ledger?.projects.length === 1}
                      onCategory={change
                        ? () => setSelected(expense)
                        : undefined}
                      savingCategory={props.savingCategory}
                      key={entry.opId}
                      entry={entry}
                      exists={exists(entry, props)}
                      showUnreadBadge
                      onOpenExpense={props.onOpenExpense}
                      onOpenReceipt={props.onOpenReceipt}
                      onReviewed={(opId) => activity?.onMarkReviewed([opId])}
                    />
                  );
                })}
              </List>
              <AdaptiveDialog
                title="Change category"
                isOpen={Boolean(selected)}
                onOpenChange={(open) => {
                  if (!open) setSelected(undefined);
                }}
              >
                {selected && ledger && (
                  <CategoryChoices
                    categories={ledger.categories}
                    line={{
                      categoryId: selected.categoryId,
                      description:
                        [selected.merchant, selected.description].filter(
                          Boolean,
                        ).join(" · ") || "Expense",
                    }}
                    onChoose={(id) => {
                      if (id !== selected.categoryId) {
                        props.onCategorize?.(selected, id);
                      }
                      setSelected(undefined);
                    }}
                  />
                )}
              </AdaptiveDialog>
              <Text size="caption" tone="secondary">
                Up to 50 entries received on this device. Reviewing keeps them
                in Expenses.
              </Text>
            </>
          )
          : canCheck && !activity.checking && !activity.error
          ? (
            <EmptyState title="No AI entries yet">
              Purchases you log in ChatGPT or another connected assistant appear
              here after sync.
            </EmptyState>
          )
          : null}
      </Stack>
    </ContentContainer>
  );
}
