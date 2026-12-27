import {
  Check,
  ChevronRight,
  RefreshCw,
  Settings2,
  Sparkles,
  X,
} from "lucide-react";
import type { McpActivityEntry } from "../../domain/mcp/index.ts";
import {
  Button,
  ContentContainer,
  DateText,
  EmptyState,
  IconButton,
  InlineNotice,
  List,
  ListRow,
  MoneyText,
  PageHeader,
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

function entryTitle(entry: McpActivityEntry) {
  return entry.merchant?.trim() || entry.description.trim() ||
    (entry.kind === "receipt" ? "Receipt" : "Expense");
}

function entryCategory(entry: McpActivityEntry) {
  if (entry.kind === "expense") return entry.categoryName;
  return entry.lineCount
    ? `Receipt · ${entry.lineCount} ${entry.lineCount === 1 ? "item" : "items"}`
    : "Receipt";
}

type ReviewActions = {
  readonly onOpenReceipt: (receiptId: string) => void;
  readonly onOpenExpense: (expenseId: string) => void;
};

function openEntry(entry: McpActivityEntry, actions: ReviewActions) {
  if (entry.kind === "receipt") actions.onOpenReceipt(entry.recordId);
  else actions.onOpenExpense(entry.recordId);
}

export function AiActivityEntryRow(
  props: ReviewActions & {
    entry: McpActivityEntry;
    exists: boolean;
    showUnreadBadge?: boolean;
    onReviewed?: (opId: string) => void;
  },
) {
  const { entry, exists, showUnreadBadge, onReviewed } = props;
  const title = entryTitle(entry);
  const subtitle = entry.merchant?.trim() && entry.description.trim();
  return (
    <ListRow className="mcp-ui-row">
      <div className="mcp-ui-line">
        <button
          type="button"
          className="mcp-ui-open"
          disabled={!exists}
          onClick={() => openEntry(entry, props)}
        >
          <span className="mcp-ui-row__top">
            <strong>{title}</strong>
            {exists && (
              <MoneyText amount={entry.amount} currency={entry.currency} />
            )}
          </span>
          <span className="mcp-ui-row__details">
            {exists
              ? (
                <span className="mcp-ui-sr">
                  {entry.kind === "receipt" ? "Open receipt" : "Edit expense"}
                </span>
              )
              : (
                <>
                  <strong>Deleted</strong> ·{" "}
                </>
              )}
            {subtitle && <span>{subtitle} ·{" "}</span>}
            {entryCategory(entry)}
          </span>
          <span className="mcp-ui-row__meta">
            {showUnreadBadge && !entry.read && <strong>New</strong>}
            <DateText value={entry.date} /> · {entry.projectName}
            {entry.categoryRedirected && <span>Category redirected</span>}
          </span>
        </button>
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
function exists(entry: McpActivityEntry, ids: ActivityIds) {
  return (entry.kind === "receipt"
    ? ids.existingReceiptIds
    : ids.existingExpenseIds).has(entry.recordId);
}

export type AiActivityBannerProps = ReviewActions & ActivityIds & {
  readonly entries: readonly McpActivityEntry[];
  readonly onReview: () => void;
  readonly onDismiss: (opIds: readonly string[]) => void;
};

export function AiActivityBanner(props: AiActivityBannerProps) {
  const { entries, onReview, onDismiss } = props;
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
              <span className="mcp-ui-latest">Latest ·</span>
            )}
            {entryTitle(latest)}
          </strong>
          {live
            ? <MoneyText amount={latest.amount} currency={latest.currency} />
            : <span>Deleted</span>}
        </span>
        {single && (
          <span className="mcp-ui-row__details">
            {entryCategory(latest)} · {latest.projectName}
          </span>
        )}
        {entries.some((e) => e.categoryRedirected) && (
          <span className="mcp-ui-row__details">Category redirected</span>
        )}
      </button>
      <IconButton
        aria-label="Dismiss"
        icon={<X />}
        onPress={() => onDismiss(entries.map((e) => e.opId))}
      />
    </div>
  );
}

function InboxToolbar(
  { activity, offline }: { activity: AiActivityStatus; offline: boolean },
) {
  const sync = useSyncStatus();
  const view = sync?.view.mode === "configured" ? sync.view : undefined;
  const queued = view?.localChangesQueued ||
    (view?.pendingChangeCount ?? 0) > 0;
  const syncing = view?.sync === "syncing" || view?.sync === "recovering";
  const busy = activity.checking || syncing;
  const disconnected = offline || view?.network === "offline";
  const needsAttention = view && !syncing && !disconnected &&
    (!canSyncNow(view) || view.sync === "conflict");
  const push = Boolean(activity.onSyncNow && queued);
  const retry = activity.chatUpdate === "failed";
  const checkedAt = activity.checkedAt?.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const label = disconnected
    ? queued ? "Offline · saved here" : "Offline · saved entries"
    : needsAttention
    ? syncStatusCopy(view).label
    : syncing
    ? "Syncing with Drive…"
    : activity.checking
    ? "Checking inbox…"
    : push
    ? "Saved here. Sync to update ChatGPT."
    : retry
    ? "ChatGPT may be out of date."
    : checkedAt
    ? activity.chatUpdate === "published"
      ? `ChatGPT updated at ${checkedAt}`
      : `Checked at ${checkedAt}`
    : "ChatGPT and other assistants";
  return (
    <div className="mcp-ui-toolbar mcp-ui-sync">
      <div role="status">
        <Text tone="secondary" size="label">{label}</Text>
      </div>
      <Button
        variant={push || retry ? "primary" : "secondary"}
        isDisabled={disconnected || busy}
        pending={busy}
        onPress={needsAttention
          ? sync?.onOpenSync
          : push
          ? activity.onSyncNow
          : activity.onCheck}
      >
        <RefreshCw aria-hidden="true" size={16} />
        {needsAttention
          ? "Sync details"
          : push
          ? "Sync now"
          : retry
          ? "Retry update"
          : "Check inbox"}
      </Button>
    </div>
  );
}

export function AiInboxScreen(
  props: ReviewActions & ActivityIds & {
    onSettings: () => void;
    offline: boolean;
  },
) {
  const activity = useAiActivityStatus();
  const entries = activity?.entries ?? [];
  const unread = activity?.unreadEntries ?? [];
  const needsSetup = !activity?.onCheck || activity.configured === false;
  return (
    <ContentContainer size="readable">
      <Stack gap={3}>
        <div className="local-ui-compact-header">
          <PageHeader
            title="AI inbox"
            headingLevel={1}
            actions={
              <IconButton
                aria-label="Inbox settings"
                icon={<Settings2 />}
                onPress={props.onSettings}
              />
            }
          />
        </div>
        {needsSetup
          ? (
            <InlineNotice
              title={entries.length
                ? "Inbox disconnected"
                : "Record expenses from chat"}
              tone="info"
              action={
                <Button variant="secondary" onPress={props.onSettings}>
                  AI assistant settings
                </Button>
              }
            >
              {entries.length
                ? "Your previous entries are still here. Reconnect to check for new ones."
                : "Connect ChatGPT or another assistant. Purchases you log there will appear here."}
            </InlineNotice>
          )
          : <InboxToolbar offline={props.offline} activity={activity} />}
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
                  {unread.length ? `${unread.length} new` : "Reviewed"}
                </Text>
                {unread.length > 0 && (
                  <Button
                    variant="quiet"
                    onPress={() =>
                      activity?.onDismiss(unread.map((e) => e.opId))}
                  >
                    Mark all reviewed
                  </Button>
                )}
              </div>
              <List label="Recent AI activity" className="mcp-ui-list">
                {entries.map((entry) => (
                  <AiActivityEntryRow
                    key={entry.opId}
                    entry={entry}
                    exists={exists(entry, props)}
                    showUnreadBadge
                    onOpenExpense={props.onOpenExpense}
                    onOpenReceipt={props.onOpenReceipt}
                    onReviewed={(opId) => activity?.onDismiss([opId])}
                  />
                ))}
              </List>
              <Text size="caption" tone="secondary">
                Up to 50 entries received on this device. Reviewing keeps them
                in Expenses.
              </Text>
            </>
          )
          : !needsSetup && !activity.checking && !activity.error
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
