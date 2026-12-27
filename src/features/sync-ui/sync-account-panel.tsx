import { PwaUpdateNotice } from "../settings-pwa/pwa-runtime.tsx";
import { AlertTriangle, ArrowLeft, Cloud } from "lucide-react";
import {
  Button,
  Card,
  ConfirmDialog,
  ContentContainer,
  DefinitionList,
  ErrorState,
  Heading,
  Icon,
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
import { canSyncNow, syncStatusCopy } from "./sync-status.ts";
import type { SyncAccountPanelProps } from "./types.ts";

function LastSync({ value }: { readonly value: string | null }) {
  return value === null ? "Not synchronized yet" : value;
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

  return (
    <Section className="sync-ui-account-panel">
      <Stack gap={4}>
        <Inline gap={3}>
          <Icon>
            <Cloud />
          </Icon>
          <Stack gap={1}>
            <Heading level={2} size="sm">Connect Google Drive</Heading>
          </Stack>
        </Inline>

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

        {mode === "persisted"
          ? (
            <Stack gap={3}>
              <Text tone="secondary">
                The sync server keeps you signed in across sessions.
              </Text>
              <TextField
                label="Sync Server URL"
                value={props.syncServerUrl ?? ""}
                onChange={(val) => props.onSyncServerUrlChange?.(val)}
                placeholder="https://did-it-become-what-you-like.arthow4n.workers.dev"
              />
              <Inline>
                <Button onPress={() => props.onConnect("persisted")}>
                  Connect Google Drive
                </Button>
              </Inline>
            </Stack>
          )
          : (
            <Stack gap={3}>
              <Text tone="secondary">
                Sign in again after closing or reloading the app.
              </Text>
              <Inline>
                <Button onPress={() => props.onConnect("direct")}>
                  Connect Google Drive
                </Button>
              </Inline>
            </Stack>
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
      <Stack gap={5}>
        <StatusPanel
          title="Google account"
          detail={view.accountEmail}
          tone={copy.tone}
          action={<StatusDot tone={copy.tone}>{copy.label}</StatusDot>}
        />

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
        {props.recovery}
        <DefinitionList
          items={[
            ...(props.connectionMode !== undefined
              ? [{
                term: "Connection type",
                description: props.connectionMode === "persisted"
                  ? "Via server"
                  : "Direct",
              }]
              : []),
            {
              term: "Last successful sync",
              description: <LastSync value={view.lastSyncedAt} />,
            },
            {
              term: "Pending local changes",
              description: view.pendingChangeCount,
            },
            { term: "Known devices", description: props.knownDeviceCount },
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

        <Stack gap={2} className="sync-ui-account-panel__primary-action">
          <Button
            onPress={() => props.onSyncNow?.()}
            isDisabled={!syncNowAllowed || !props.onSyncNow}
            pending={view.sync === "syncing"}
          >
            Sync now
          </Button>
        </Stack>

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
          <Inline>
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
          </Inline>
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
          title="Google Drive and synchronization"
          headingLevel={1}
          leading={onBack
            ? (
              <Button
                variant="quiet"
                onPress={() => onBack()}
                aria-label="Back to settings"
              >
                <Icon>
                  <ArrowLeft />
                </Icon>
                <span>Settings</span>
              </Button>
            )
            : null}
        />
        <PwaUpdateNotice />
        <SyncAccountPanel {...props} />
      </Stack>
    </ContentContainer>
  );
}
