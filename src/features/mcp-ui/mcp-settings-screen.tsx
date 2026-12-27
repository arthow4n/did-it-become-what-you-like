import { useState } from "react";
import { ArrowLeft, Copy, RefreshCw } from "lucide-react";
import type {
  McpActivityEntry,
  McpGeneratedKey,
  McpKeyStatus,
} from "../../domain/mcp/index.ts";
import {
  Button,
  ConfirmDialog,
  ContentContainer,
  DefinitionList,
  Disclosure,
  EmptyState,
  Heading,
  Icon,
  IconButton,
  InlineNotice,
  List,
  PageHeader,
  Progress,
  Section,
  Stack,
  StatusDot,
  StatusPanel,
  Text,
  TextField,
} from "../../design-system/index.ts";
import { useSyncStatus } from "../sync-ui/sync-status-context.tsx";
import { AiActivityEntryRow } from "./ai-activity-banner.tsx";
import "./mcp-ui.css";

function formatTimestamp(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "Never";
  return new Date(ms).toLocaleString();
}

export type McpSettingsScreenProps = {
  readonly persistedDriveReady: boolean;
  readonly mcpEndpoint: string;
  readonly keyStatus: McpKeyStatus | null;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly generatedKey: McpGeneratedKey | null;
  readonly activityEntries: readonly McpActivityEntry[];
  readonly existingExpenseIds: ReadonlySet<string>;
  readonly existingReceiptIds: ReadonlySet<string>;
  readonly onBack: () => void;
  readonly onOpenSyncSettings: () => void;
  readonly onRetryLoad: () => void;
  readonly onGenerateKey: () => void;
  readonly onRevokeKey: () => void;
  readonly onSyncNow: () => void;
  readonly onOpenReceipt: (receiptId: string) => void;
  readonly onOpenExpense: (expenseId: string) => void;
  readonly onMarkAllRead: () => void;
  readonly onNotice: (message: string) => void;
};

export function McpSettingsScreen({
  persistedDriveReady,
  mcpEndpoint,
  keyStatus,
  loading,
  busy,
  error,
  generatedKey,
  activityEntries,
  existingExpenseIds,
  existingReceiptIds,
  onBack,
  onOpenSyncSettings,
  onRetryLoad,
  onGenerateKey,
  onRevokeKey,
  onSyncNow,
  onOpenReceipt,
  onOpenExpense,
  onMarkAllRead,
  onNotice,
}: McpSettingsScreenProps) {
  const sync = useSyncStatus();
  const reconnect = sync?.view.mode === "configured" &&
    sync.view.sync === "authorization-error" && sync.view.network === "online";
  const [rotateOpen, setRotateOpen] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);

  const unreadCount = activityEntries.filter((entry) => !entry.read).length;

  const copyText = (value: string, label: string) => {
    const clipboard = globalThis.navigator?.clipboard;
    if (!clipboard?.writeText) {
      onNotice(
        `Copy is unavailable in this browser. Select the ${label} manually.`,
      );
      return;
    }
    void clipboard.writeText(value).then(
      () => onNotice(`${label} copied.`),
      () => onNotice(`Could not copy ${label}. Select it manually.`),
    );
  };

  return (
    <ContentContainer size="readable">
      <Stack gap={5}>
        <PageHeader
          title="AI assistant (MCP)"
          headingLevel={1}
          leading={
            <IconButton
              aria-label="Back"
              icon={<ArrowLeft />}
              onPress={onBack}
            />
          }
        />

        <Section>
          <Stack gap={4}>
            {!persistedDriveReady
              ? (
                <Stack gap={3}>
                  <InlineNotice
                    tone="info"
                    title="Connect Google Drive via server first"
                  >
                    Remote AI assistants (Gemini, ChatGPT, and CLI tools) need
                    Google Drive connected in <strong>Via server</strong>{" "}
                    mode so the backend can securely read your Drive snapshot.
                  </InlineNotice>
                  <div className="mcp-ui-key-actions">
                    <Button onPress={onOpenSyncSettings}>
                      Open Google Drive sync
                    </Button>
                  </div>
                </Stack>
              )
              : (
                <Stack gap={4}>
                  {keyStatus?.configured
                    ? (
                      <div className="mcp-ui-toolbar">
                        <StatusDot tone="positive">Key active</StatusDot>
                        <Text tone="secondary" size="caption">
                          Last used {formatTimestamp(keyStatus.lastUsedAt)}
                        </Text>
                      </div>
                    )
                    : !loading && (
                      <StatusPanel
                        title="Connect an assistant"
                        detail="Generate a personal key to connect ChatGPT, Gemini or another MCP client."
                        tone="info"
                      />
                    )}
                  {loading
                    ? <Progress label="Loading MCP settings" indeterminate />
                    : null}

                  {error
                    ? (
                      <InlineNotice tone="danger" title="MCP error">
                        <Stack gap={2}>
                          <Text>{error}</Text>
                          <div className="mcp-ui-key-actions">
                            <Button
                              variant="secondary"
                              onPress={onRetryLoad}
                              isDisabled={loading || busy}
                            >
                              Retry
                            </Button>
                          </div>
                        </Stack>
                      </InlineNotice>
                    )
                    : null}

                  {generatedKey
                    ? (
                      <InlineNotice
                        tone="warning"
                        title="Save this key now"
                      >
                        <Stack gap={3}>
                          <Text>
                            This is the only time your full MCP API key will be
                            shown. Paste it when your AI app asks to connect.
                          </Text>
                          <div className="mcp-ui-copy-row">
                            <TextField
                              label="New MCP API key"
                              value={generatedKey.apiKey}
                              isReadOnly
                            />
                            <Button
                              variant="secondary"
                              onPress={() =>
                                copyText(generatedKey.apiKey, "MCP API key")}
                            >
                              <Icon>
                                <Copy />
                              </Icon>{" "}
                              Copy key
                            </Button>
                          </div>
                        </Stack>
                      </InlineNotice>
                    )
                    : null}

                  {reconnect && (
                    <Button onPress={sync.onReconnect}>
                      Reconnect Google Drive
                    </Button>
                  )}
                  {!reconnect && keyStatus && keyStatus.pendingInboxCount > 0
                    ? (
                      <div className="mcp-ui-toolbar">
                        <Text>{keyStatus.pendingInboxCount} pending</Text>
                        <Button
                          onPress={onSyncNow}
                          isDisabled={busy || loading}
                        >
                          <Icon>
                            <RefreshCw />
                          </Icon>{" "}
                          Sync now
                        </Button>
                      </div>
                    )
                    : null}
                  <Disclosure
                    key={keyStatus?.configured ? "active" : "setup"}
                    title={keyStatus?.configured
                      ? "Connection and key"
                      : "Server URL and key"}
                    defaultExpanded={!keyStatus?.configured}
                  >
                    <Stack gap={3}>
                      <div className="mcp-ui-copy-row">
                        <TextField
                          label="MCP server URL"
                          value={keyStatus?.mcpEndpoint ?? mcpEndpoint}
                          isReadOnly
                        />
                        <Button
                          variant="secondary"
                          onPress={() =>
                            copyText(
                              keyStatus?.mcpEndpoint ?? mcpEndpoint,
                              "MCP server URL",
                            )}
                        >
                          <Icon>
                            <Copy />
                          </Icon>{" "}
                          Copy URL
                        </Button>
                      </div>

                      {keyStatus?.configured
                        ? (
                          <DefinitionList
                            items={[
                              {
                                term: "Key prefix",
                                description: `${
                                  keyStatus.keyPrefix ?? "mcpk_"
                                }…`,
                              },
                              {
                                term: "Created",
                                description: formatTimestamp(
                                  keyStatus.createdAt,
                                ),
                              },
                              {
                                term: "Pending inbox entries",
                                description: String(
                                  keyStatus.pendingInboxCount,
                                ),
                              },
                            ]}
                          />
                        )
                        : null}

                      <div className="mcp-ui-key-actions">
                        {!keyStatus?.configured
                          ? (
                            <Button
                              onPress={onGenerateKey}
                              isPending={busy}
                              isDisabled={loading}
                            >
                              Generate MCP key
                            </Button>
                          )
                          : (
                            <>
                              <ConfirmDialog
                                isOpen={rotateOpen}
                                onOpenChange={setRotateOpen}
                                title="Rotate MCP API key?"
                                description="Generating a new key immediately disconnects any AI apps using the current key. You will need to reconnect them with the new key."
                                confirmLabel="Rotate key"
                                cancelLabel="Cancel"
                                onConfirm={onGenerateKey}
                                trigger={
                                  <Button
                                    variant="secondary"
                                    isPending={busy}
                                    isDisabled={loading}
                                    onPress={() => setRotateOpen(true)}
                                  >
                                    Rotate key
                                  </Button>
                                }
                              />
                              <ConfirmDialog
                                isOpen={revokeOpen}
                                onOpenChange={setRevokeOpen}
                                title="Revoke MCP API key?"
                                description="This immediately disconnects Gemini, ChatGPT, and any other AI client using your key. Your expenses and Google Drive data are not deleted."
                                confirmLabel="Revoke key"
                                confirmVariant="danger"
                                cancelLabel="Cancel"
                                onConfirm={onRevokeKey}
                                trigger={
                                  <Button
                                    variant="danger"
                                    isPending={busy}
                                    isDisabled={loading}
                                    onPress={() => setRevokeOpen(true)}
                                  >
                                    Revoke key
                                  </Button>
                                }
                              />
                            </>
                          )}
                      </div>
                    </Stack>
                  </Disclosure>{" "}
                  <Disclosure title="How to connect">
                    <Text tone="secondary" size="label">
                      In a bookkeeping chat, send a receipt photo or a short
                      purchase like “coffee 35”. Review and correct purchases in
                      AI inbox after sync.
                    </Text>
                    <ol className="mcp-ui-guide-list">
                      <li>
                        <strong>Gemini web/mobile:</strong>{" "}
                        Add the MCP server URL under Settings → Connected Apps →
                        Add a custom app (OAuth), then paste your key when
                        prompted.
                      </li>
                      <li>
                        <strong>ChatGPT:</strong>{" "}
                        Add a custom MCP server with the MCP server URL and
                        OAuth authentication, then paste your key on the
                        approval screen.
                      </li>
                      <li>
                        <strong>CLI or IDE agents:</strong>{" "}
                        Point to the MCP server URL with{" "}
                        <code>Authorization: Bearer &lt;your-key&gt;</code>.
                      </li>
                    </ol>
                  </Disclosure>
                </Stack>
              )}
          </Stack>
        </Section>

        <Section>
          <Stack gap={4}>
            <div className="mcp-ui-entry__header">
              <div className="mcp-ui-entry__main">
                <Heading level={2} size="sm">Recent AI activity</Heading>
                <Text size="caption" tone="secondary">
                  Last 50 entries synced from your AI assistant on this device.
                </Text>
              </div>
              {unreadCount > 0
                ? (
                  <Button variant="secondary" onPress={onMarkAllRead}>
                    Mark all reviewed
                  </Button>
                )
                : null}
            </div>
            {activityEntries.length === 0
              ? (
                <EmptyState title="No AI entries yet">
                  Expenses and receipts added by your AI assistant will appear
                  here after sync.
                </EmptyState>
              )
              : (
                <List className="mcp-ui-list" label="Recent AI activity">
                  {activityEntries.map((entry) => {
                    const exists = entry.kind === "receipt"
                      ? existingReceiptIds.has(entry.recordId)
                      : existingExpenseIds.has(entry.recordId);
                    return (
                      <AiActivityEntryRow
                        key={entry.opId}
                        entry={entry}
                        exists={exists}
                        showUnreadBadge
                        onOpenReceipt={onOpenReceipt}
                        onOpenExpense={onOpenExpense}
                      />
                    );
                  })}
                </List>
              )}
          </Stack>
        </Section>
      </Stack>
    </ContentContainer>
  );
}
