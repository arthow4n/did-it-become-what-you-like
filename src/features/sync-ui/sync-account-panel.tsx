import { ADAPTER_DIAGNOSTIC_OPERATIONS } from "../../adapters/ports/errors.ts";
import { PwaUpdateNotice } from "../settings-pwa/pwa-runtime.tsx";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import {
  Button,
  Card,
  ConfirmDialog,
  ContentContainer,
  DefinitionList,
  Disclosure,
  ErrorState,
  Heading,
  Icon,
  IconButton,
  Inline,
  InlineNotice,
  PageHeader,
  Progress,
  Section,
  SegmentedControl,
  Stack,
  StatusDot,
  StatusPanel,
  Text,
  TextField,
} from "../../design-system/index.ts";
import { canSyncNow, syncStatusCopy, syncTimeLabel } from "./sync-status.ts";
import type { SyncAccountPanelProps } from "./types.ts";

function LastSync({ value }: { readonly value: string | null }) {
  return value === null ? "None this session" : syncTimeLabel(value);
}

function DisconnectedPanel(
  props: Pick<
    SyncAccountPanelProps,
    | "onConnect"
    | "connectionMode"
    | "syncServerUrl"
    | "syncError"
    | "onConnectionModeChange"
    | "onSyncServerUrlChange"
  >,
) {
  const mode = props.connectionMode ?? "persisted";
  const server = props.syncServerUrl?.trim();
  const host = server && URL.canParse(server)
    ? new URL(server).host
    : undefined;

  return (
    <Section className="sync-ui-account-panel">
      <Stack gap={4}>
        <Heading level={2} size="sm">Connect Google Drive</Heading>
        <Text tone="secondary">
          Bring your expenses to this device and keep your other devices up to
          date.
        </Text>
        {props.syncError
          ? (
            <InlineNotice
              title={props.syncError.startsWith("Access Denied")
                ? "Access Denied"
                : "Connection error"}
              tone="danger"
            >
              {props.syncError}
            </InlineNotice>
          )
          : null}

        <SegmentedControl
          fullWidth
          label="Connection type"
          value={mode}
          onChange={(val) =>
            props.onConnectionModeChange?.(val as "persisted" | "direct")}
          options={[
            { id: "persisted", label: "Via server" },
            { id: "direct", label: "Direct" },
          ]}
        />

        <Text tone="secondary" size="label">
          {mode === "persisted"
            ? "Stay signed in and receive purchases from ChatGPT and other AI assistants."
            : "Sign in again after closing or reloading the app. AI inbox sync requires Via server."}
        </Text>
        <Button onPress={() => props.onConnect(mode)}>
          Connect Google Drive
        </Button>
        {mode === "persisted" && (
          <Disclosure
            title="Sync server"
            defaultExpanded={!host || Boolean(props.syncError)}
          >
            <TextField
              label="Sync Server URL"
              type="url"
              autoCapitalize="none"
              spellCheck={false}
              value={props.syncServerUrl ?? ""}
              onChange={(val) => props.onSyncServerUrlChange?.(val)}
              placeholder="https://did-it-become-what-you-like.arthow4n.workers.dev"
            />
          </Disclosure>
        )}
        {mode === "persisted" && host && (
          <Text tone="secondary" size="caption">{host}</Text>
        )}
      </Stack>
    </Section>
  );
}

function ConnectingPanel(props: { readonly syncError?: string | null }) {
  return (
    <Section className="sync-ui-account-panel">
      <Stack gap={4}>
        <StatusPanel
          title="Connecting to Google Drive"
          detail="Finish signing in with Google."
          tone="info"
        />
        {props.syncError
          ? (
            <InlineNotice title="Connection error" tone="danger">
              {props.syncError}
            </InlineNotice>
          )
          : null}
        <Progress label="Connecting to Google Drive" indeterminate />
      </Stack>
    </Section>
  );
}

function AccountSwitchPanel({
  view,
  onConfirmAccountSwitch,
  onCancelAccountSwitch,
}: Pick<
  SyncAccountPanelProps,
  "view" | "onConfirmAccountSwitch" | "onCancelAccountSwitch"
>) {
  if (view.mode !== "account-switch-confirmation") return null;
  return (
    <Section className="sync-ui-account-panel">
      <InlineNotice title="Switch Google account?" tone="warning">
        <Stack gap={3}>
          <Text>
            Switch from <strong>{view.currentAccountEmail}</strong> to{"  "}
            <strong>{view.requestedAccountEmail}</strong>? The accounts stay
            separate.
          </Text>
          <Inline>
            <Button
              onPress={() => onConfirmAccountSwitch?.()}
              isDisabled={!onConfirmAccountSwitch}
            >
              Switch account
            </Button>
            <Button
              variant="secondary"
              onPress={() => onCancelAccountSwitch?.()}
              isDisabled={!onCancelAccountSwitch}
            >
              Cancel
            </Button>
          </Inline>
        </Stack>
      </InlineNotice>
    </Section>
  );
}

const syncStageLabels = {
  preparing: "Checking this device",
  downloading: "Reading Google Drive",
  checking: "Checking the Drive file",
  merging: "Comparing records",
  committing: "Finishing the local save",
  uploading: "Updating Google Drive",
  finishing: "Checking the saved changes",
};

function ConfiguredPanel(props: SyncAccountPanelProps) {
  const { view } = props;
  if (view.mode !== "configured") return null;
  const copy = syncStatusCopy(view);
  const syncNowAllowed = canSyncNow(view);

  const hasConflicts = view.unresolvedConflictCount > 0 ||
    view.sync === "conflict";

  return (
    <Section className="sync-ui-account-panel">
      <Stack gap={3}>
        <div className="sync-ui-account-header">
          <strong>Google account</strong>
          <StatusDot tone={copy.tone}>{copy.label}</StatusDot>
        </div>
        <Text tone="secondary">{view.accountEmail}</Text>
        {props.syncError
          ? (
            <InlineNotice title="Sync notice" tone="warning">
              {props.syncError}
            </InlineNotice>
          )
          : null}

        {view.sync === "syncing" && (view.progress?.step === "saving"
          ? (
            <Progress
              label={`Saving records · ${view.progress.completed} of ${view.progress.total}`}
              value={view.progress.completed}
              maxValue={view.progress.total}
            />
          )
          : (
            <Progress
              label={view.progress
                ? syncStageLabels[view.progress.step]
                : "Synchronization in progress"}
              indeterminate
            />
          ))}
        <DefinitionList
          items={[
            {
              term: "Last successful sync",
              description: <LastSync value={view.lastSyncedAt} />,
            },
            {
              term: "Pending local changes",
              description: view.localChangesQueued
                ? "Waiting to sync"
                : view.pendingChangeCount,
            },
          ]}
        />

        {view.sync === "recovering"
          ? (
            <Stack gap={2}>
              <Progress
                label="Repairing malformed Google Drive sync data"
                indeterminate
              />
              <Text tone="secondary">
                {copy.detail}
              </Text>
            </Stack>
          )
          : null}

        {view.network !== "online"
          ? (
            <InlineNotice tone="warning">
              Sync needs an internet connection.
              {props.onCheckConnection
                ? (
                  <Inline>
                    <Button
                      variant="secondary"
                      onPress={() => props.onCheckConnection?.()}
                    >
                      Check connection
                    </Button>
                  </Inline>
                )
                : null}
            </InlineNotice>
          )
          : null}

        {view.sync === "authorization-error"
          ? (
            <ErrorState
              title="Google Drive authorization failed"
              action={
                <Inline gap={2}>
                  <Button
                    onPress={() => props.onReconnect?.()}
                    isDisabled={!props.onReconnect}
                  >
                    Reconnect Google Drive
                  </Button>
                  {props.onCheckConnection
                    ? (
                      <Button
                        variant="secondary"
                        onPress={() => props.onCheckConnection?.()}
                      >
                        Check connection
                      </Button>
                    )
                    : null}
                </Inline>
              }
            >
              {view.message ??
                "Reconnect Google Drive to resume sync."}
            </ErrorState>
          )
          : null}
        {view.sync === "retryable-error" || view.sync === "error"
          ? (
            <ErrorState
              title={view.sync === "retryable-error"
                ? "Synchronization needs a retry"
                : "Synchronization failed"}
              action={
                <Stack gap={2}>
                  <Button
                    onPress={() => props.onRetry?.()}
                    isDisabled={!props.onRetry}
                  >
                    Retry synchronization
                  </Button>
                  {view.sync === "error" &&
                      view.errorCode === "corrupt-data" &&
                      view.recoveryAvailable && props.onRecoverCorruptData
                    ? (
                      <ConfirmDialog
                        trigger={
                          <Button variant="danger">
                            Reset hidden Drive sync file
                          </Button>
                        }
                        title="Reset hidden Google Drive sync file?"
                        description={
                          <>
                            This deletes the corrupt cloud sync file only. Local
                            data on this device will not be deleted. Unsynced
                            changes on other devices may be lost.
                          </>
                        }
                        confirmLabel="Delete remote sync file"
                        confirmVariant="danger"
                        onConfirm={() => props.onRecoverCorruptData?.()}
                      />
                    )
                    : null}
                </Stack>
              }
            >
              {view.message ??
                "Your changes are still on this device."}
              {view.diagnosticOperation ===
                  ADAPTER_DIAGNOSTIC_OPERATIONS.driveTransferFailed && (
                <>
                  <br />Retry sync to check the latest Drive copy. If the
                  problem continues, turn off Smaller uploads below and retry.
                </>
              )}
              {view.diagnosticOperation
                ? (
                  <>
                    <br />
                    Diagnostic code: {view.diagnosticOperation}
                  </>
                )
                : null}
            </ErrorState>
          )
          : null}
        {view.sync === "retired"
          ? (
            <ErrorState title="This dataset is retired">
              {view.message ??
                "Disconnect this device or finish deleting your data."}
            </ErrorState>
          )
          : null}

        {(view.sync === "synced" || view.sync === "conflict") &&
          (
            <Button
              onPress={() => props.onSyncNow?.()}
              isDisabled={!syncNowAllowed || !props.onSyncNow}
            >
              Sync now
            </Button>
          )}
        {props.recovery}

        {hasConflicts
          ? (
            <Card className="sync-ui-conflict-summary">
              <Stack gap={3}>
                <Inline gap={2}>
                  <Icon>
                    <AlertTriangle />
                  </Icon>
                  <Heading level={2} size="sm">Conflicts need review</Heading>
                </Inline>
                <Text>
                  {view.unresolvedConflictCount}{" "}
                  unresolved conflict{view.unresolvedConflictCount === 1
                    ? ""
                    : "s"}. Other changes can still sync.
                </Text>
                <Button
                  variant="secondary"
                  onPress={() => props.onOpenConflicts?.()}
                  isDisabled={!props.onOpenConflicts}
                >
                  Review conflicts
                </Button>
              </Stack>
            </Card>
          )
          : null}

        <Stack gap={3}>
          <Button
            variant="secondary"
            onPress={() => props.onManageDevices?.()}
            isDisabled={!props.onManageDevices}
          >
            Manage devices ({props.knownDeviceCount})
          </Button>
          {props.smallerUploads}
          <Disclosure title="Connection and account">
            <Stack gap={2}>
              {props.connectionMode && (
                <Text tone="secondary" size="label">
                  {props.connectionMode === "direct"
                    ? "Direct connection"
                    : "Connected via server"}
                </Text>
              )}
              {props.connectionMode === "direct"
                ? (
                  <Button
                    variant="quiet"
                    onPress={() => props.onConnect("persisted")}
                  >
                    Switch to server sync
                  </Button>
                )
                : props.connectionMode === "persisted"
                ? (
                  <Button
                    variant="quiet"
                    onPress={() => {
                      props.onConnectionModeChange?.("direct");
                      props.onConnect("direct");
                    }}
                  >
                    Switch to direct sync
                  </Button>
                )
                : null}
              <Button
                variant="quiet"
                onPress={() => props.onSwitchAccount?.()}
                isDisabled={!props.onSwitchAccount}
              >
                Switch Google account
              </Button>
              <Button
                variant="quiet"
                onPress={() => props.onDisconnect?.()}
                isDisabled={!props.onDisconnect}
              >
                Disconnect this device
              </Button>
            </Stack>
          </Disclosure>
        </Stack>
      </Stack>
    </Section>
  );
}

export function SyncAccountPanel(props: SyncAccountPanelProps) {
  if (props.view.mode === "disconnected") {
    return <DisconnectedPanel {...props} />;
  }
  if (props.view.mode === "connecting") {
    return <ConnectingPanel syncError={props.syncError} />;
  }
  if (props.view.mode === "account-switch-confirmation") {
    return <AccountSwitchPanel {...props} />;
  }
  return <ConfiguredPanel {...props} />;
}

export type GoogleDriveSyncScreenProps = SyncAccountPanelProps & {
  readonly onBack?: () => void;
};

export function GoogleDriveSyncScreen(
  { onBack, ...props }: GoogleDriveSyncScreenProps,
) {
  return (
    <ContentContainer size="readable" className="sync-ui-screen">
      <Stack gap={5}>
        <PageHeader
          title="Google Drive sync"
          headingLevel={1}
          leading={onBack
            ? (
              <IconButton
                variant="quiet"
                onPress={onBack}
                aria-label="Back"
                icon={<ArrowLeft />}
              />
            )
            : null}
        />
        <PwaUpdateNotice />
        <SyncAccountPanel {...props} />
      </Stack>
    </ContentContainer>
  );
}
