import { ArrowLeft } from "lucide-react";
import {
  AdaptiveDialog,
  Badge,
  Button,
  Checkbox,
  ContentContainer,
  DefinitionList,
  FormActions,
  Heading,
  IconButton,
  Inline,
  InlineNotice,
  List,
  ListRow,
  PageHeader,
  Stack,
  Text,
  WorkflowProgress,
} from "../design-system/index.ts";
import { useEffect } from "react";
import type { DeleteEverywhereProgressPhase } from "../domain/destruction.ts";

export type DestructionDeviceView = {
  readonly stableKey: string;
  readonly label: string;
  readonly lastSeenAt: string;
  readonly current: boolean;
  readonly acknowledged: boolean;
};

export type LocalEraseView = {
  readonly phase:
    | "idle"
    | "reviewing"
    | "saving"
    | "erasing"
    | "removing-key"
    | "failed"
    | "partial"
    | "completed";
  readonly removeReceiptAiKeys: boolean;
  readonly error?: string;
};

export type DeleteEverywhereView = {
  readonly phase: "idle" | DeleteEverywhereProgressPhase;
  readonly safetyExported: boolean;
  readonly safetyDeclined: boolean;
  readonly declineConfirmed: boolean;
  readonly generation: number;
  readonly knownDeviceCount: number;
  readonly acknowledgedDeviceCount: number;
  readonly forcedDeviceCount: number;
  readonly error?: string;
  readonly cancelable: boolean;
  readonly revoking: boolean;
};

export type ReceiptKeyStatus = "Saved" | "Not saved" | "Unavailable";
export type ReceiptKeyStatuses = {
  gemini: ReceiptKeyStatus;
  openrouter: ReceiptKeyStatus;
};

export type DataPrivacyScreenProps = {
  readonly receiptKeys?: ReceiptKeyStatuses;
  readonly onBackup?: () => void;
  readonly connected: boolean;
  readonly localErase: LocalEraseView;
  readonly deleteEverywhere: DeleteEverywhereView;
  readonly devices: readonly DestructionDeviceView[];
  readonly onBack: () => void;
  readonly onDisconnect: () => void;
  readonly onOpenLocalErase: () => void;
  readonly onLocalEraseChoice: (removeReceiptAiKeys: boolean) => void;
  readonly onConfirmLocalErase: () => void;
  readonly onRetryLocalErase: () => void;
  readonly onCancelLocalErase: () => void;
  readonly onOpenDeleteEverywhere: () => void;
  readonly onSafetyExport: () => void;
  readonly onDeclineSafetyExport: () => void;
  readonly onConfirmDecline: () => void;
  readonly onConfirmDeleteEverywhere: () => void;
  readonly onForceFinalize: () => void;
  readonly onRetryDeleteEverywhere: () => void;
  readonly onRetryFinalization: () => void;
  readonly onCancelDeleteEverywhere: () => void;
};

const progressSteps = [
  "Publish retirement",
  "Delete Drive generation",
  "Erase this device",
  "Await device acknowledgements",
  "Finalize authorization",
];

function focusDialogFirstAction(label: string): boolean {
  const dialog = Array.from(
    document.querySelectorAll<HTMLElement>("[role=\"dialog\"]"),
  ).find((candidate) => candidate.getAttribute("aria-label") === label);
  const action = dialog?.querySelector<HTMLElement>(
    "button:not([disabled]), input:not([disabled]), [tabindex=\"0\"]",
  );
  if (!action) return false;
  action.focus();
  return true;
}

function useDialogFirstActionFocus(open: boolean, label: string): void {
  useEffect(() => {
    if (!open) return;
    if (focusDialogFirstAction(label)) return;
    let cancel: () => void;
    const focus = () => focusDialogFirstAction(label);
    if (typeof globalThis.requestAnimationFrame === "function") {
      const frame = globalThis.requestAnimationFrame(focus);
      cancel = () => globalThis.cancelAnimationFrame(frame);
    } else {
      const timer = globalThis.setTimeout(focus, 0);
      cancel = () => globalThis.clearTimeout(timer);
    }
    return cancel;
  }, [label, open]);
}

function progressIndex(phase: DeleteEverywhereView["phase"]): number {
  switch (phase) {
    case "publishing-retirement":
      return 0;
    case "deleting-drive":
      return 1;
    case "erasing-local":
      return 2;
    case "awaiting-devices":
    case "forced-finalization":
      return 3;
    case "completed":
      return 4;
    default:
      return 0;
  }
}

function DeviceAcknowledgements({
  devices,
}: {
  readonly devices: readonly DestructionDeviceView[];
}) {
  return (
    <List label="Delete Everywhere device acknowledgements">
      {devices.map((device) => (
        <ListRow key={device.stableKey}>
          <Inline justify="space-between">
            <Stack gap={1}>
              <strong>{device.label}</strong>
              <Text tone="secondary">
                {device.current ? "This device" : device.lastSeenAt}
              </Text>
            </Stack>
            <Badge tone={device.acknowledged ? "positive" : "warning"}>
              {device.acknowledged ? "Acknowledged" : "Waiting"}
            </Badge>
          </Inline>
        </ListRow>
      ))}
    </List>
  );
}

export function DataPrivacyScreen({
  connected,
  receiptKeys,
  onBackup,
  localErase,
  deleteEverywhere,
  devices,
  onBack,
  onDisconnect,
  onOpenLocalErase,
  onLocalEraseChoice,
  onConfirmLocalErase,
  onRetryLocalErase,
  onCancelLocalErase,
  onOpenDeleteEverywhere,
  onSafetyExport,
  onDeclineSafetyExport,
  onConfirmDecline,
  onConfirmDeleteEverywhere,
  onForceFinalize,
  onRetryDeleteEverywhere,
  onRetryFinalization,
  onCancelDeleteEverywhere,
}: DataPrivacyScreenProps) {
  const localEraseBusy = localErase.phase === "saving" ||
    localErase.phase === "erasing" || localErase.phase === "removing-key";
  const deleteBusy = [
    "exporting",
    "publishing-retirement",
    "deleting-drive",
    "erasing-local",
    "completed",
  ].includes(deleteEverywhere.phase);
  const deleteOpen = deleteEverywhere.phase !== "idle";
  const localOpen = localErase.phase !== "idle" &&
    localErase.phase !== "completed" && localErase.phase !== "partial";
  useDialogFirstActionFocus(localOpen, "Delete data in this browser?");
  useDialogFirstActionFocus(deleteOpen, "Delete everywhere?");

  return (
    <ContentContainer size="readable" className="destruction-ui-screen">
      <Stack gap={5}>
        <PageHeader
          title="Data and privacy"
          headingLevel={1}
          leading={
            <IconButton
              icon={<ArrowLeft />}
              aria-label="Back"
              variant="quiet"
              onPress={onBack}
              isDisabled={localErase.phase === "partial"}
            />
          }
        />
        <Stack gap={2}>
          <Heading level={2} size="sm">This browser</Heading>
          <Text tone="secondary">
            {connected
              ? "Disconnecting keeps your data here and on Drive."
              : "Expenses are stored here. Google Drive is disconnected."}
          </Text>
          {onBackup && (
            <Button variant="secondary" onPress={onBackup}>
              Back up or restore data
            </Button>
          )}
          {connected && (
            <Button variant="quiet" onPress={onDisconnect}>
              Disconnect this device
            </Button>
          )}
        </Stack>
        <Stack gap={2}>
          <Heading level={2} size="sm">Receipt scanning</Heading>
          <Text tone="secondary">
            Scans go to your selected AI provider. Dibwyl keeps keys in this
            browser and doesn’t store the images.
          </Text>
          <DefinitionList
            items={[
              {
                term: "Gemini API key",
                description: receiptKeys?.gemini ?? "Checking…",
              },
              {
                term: "OpenRouter API key",
                description: receiptKeys?.openrouter ?? "Checking…",
              },
            ]}
          />
        </Stack>
        <Stack gap={2}>
          <Heading level={2} size="sm">Remove data</Heading>
          <Text tone="secondary">
            Deleting this browser’s copy removes unsynced changes and drafts.
          </Text>
          <AdaptiveDialog
            trigger={
              <Button variant="secondary" onPress={onOpenLocalErase}>
                Delete data in this browser
              </Button>
            }
            title="Delete data in this browser?"
            isOpen={localOpen}
            isDismissable={!localEraseBusy}
            onOpenChange={(open) => {
              if (!open) onCancelLocalErase();
            }}
          >
            {(close) => (
              <Stack gap={4}>
                <InlineNotice tone="danger" title="This browser only">
                  You’ll lose unsynced changes and drafts. This disconnects
                  Drive and deletes local data. Drive and other devices keep
                  their copies.
                </InlineNotice>
                <Checkbox
                  isSelected={localErase.removeReceiptAiKeys}
                  onChange={onLocalEraseChoice}
                  isDisabled={localEraseBusy || localErase.phase === "failed"}
                >
                  Remove receipt-AI API keys from this device
                </Checkbox>
                {localErase.phase === "failed"
                  ? (
                    <InlineNotice tone="danger" title="Local erase failed">
                      {localErase.error ?? "Local data could not be erased."}
                    </InlineNotice>
                  )
                  : null}
                {localEraseBusy
                  ? (
                    <InlineNotice tone="info" title="Erasing local data">
                      Keep this window open until deletion finishes.
                    </InlineNotice>
                  )
                  : null}
                <FormActions>
                  <Button
                    variant="quiet"
                    onPress={() => {
                      onCancelLocalErase();
                      close();
                    }}
                  >
                    Cancel
                  </Button>
                  {localErase.phase === "failed"
                    ? (
                      <Button variant="secondary" onPress={onRetryLocalErase}>
                        Retry erase
                      </Button>
                    )
                    : (
                      <Button variant="danger" onPress={onConfirmLocalErase}>
                        Delete data in this browser
                      </Button>
                    )}
                </FormActions>
              </Stack>
            )}
          </AdaptiveDialog>
          {localErase.phase === "partial"
            ? (
              <InlineNotice tone="warning" title="Local data was erased">
                {localErase.error ??
                  "The receipt-AI API keys still need removal from this device."}
                <Button variant="secondary" onPress={onOpenLocalErase}>
                  Retry key removal
                </Button>
              </InlineNotice>
            )
            : null}
        </Stack>

        <Stack gap={3} className="destruction-ui-everywhere">
          <Heading level={2} size="sm">Delete everywhere</Heading>
          <Text tone="secondary">
            {connected
              ? "Deletes your data and history from Drive and clears this browser. Other devices keep their copies until they reconnect."
              : "Connect Google Drive to review deletion on all devices."}
          </Text>
          <AdaptiveDialog
            trigger={
              <Button
                variant="secondary"
                isDisabled={!connected && deleteEverywhere.phase === "idle"}
                onPress={onOpenDeleteEverywhere}
              >
                Review deletion
              </Button>
            }
            title="Delete everywhere?"
            isOpen={deleteOpen}
            isDismissable={!deleteBusy}
            onOpenChange={(open) => {
              if (!open) onCancelDeleteEverywhere();
            }}
          >
            {(close) => (
              <Stack gap={4}>
                <InlineNotice
                  tone="danger"
                  title="This can’t be undone"
                >
                  Other devices won’t be able to upload the deleted data again.
                </InlineNotice>
                <DefinitionList
                  items={[
                    {
                      term: "Generation",
                      description: deleteEverywhere.generation,
                    },
                    {
                      term: "Known devices",
                      description: deleteEverywhere.knownDeviceCount,
                    },
                    {
                      term: "Acknowledged",
                      description: deleteEverywhere.acknowledgedDeviceCount,
                    },
                  ]}
                />
                {deleteEverywhere.phase === "reviewing"
                  ? (
                    <Stack gap={3}>
                      <Text>
                        Save a JSON backup to recover your data later.
                      </Text>
                      <FormActions>
                        <Button
                          variant="quiet"
                          onPress={() => {
                            onCancelDeleteEverywhere();
                            close();
                          }}
                        >
                          Cancel
                        </Button>
                        <Button variant="quiet" onPress={onDeclineSafetyExport}>
                          Decline safety export
                        </Button>
                        <Button variant="secondary" onPress={onSafetyExport}>
                          Export complete safety copy
                        </Button>
                      </FormActions>
                    </Stack>
                  )
                  : null}
                {deleteEverywhere.phase === "confirming-decline"
                  ? (
                    <Stack gap={3}>
                      <InlineNotice
                        tone="warning"
                        title="No recovery copy will be created"
                      >
                        Continue without a backup?
                      </InlineNotice>
                      <FormActions>
                        <Button
                          variant="quiet"
                          onPress={onCancelDeleteEverywhere}
                        >
                          Cancel
                        </Button>
                        <Button variant="danger" onPress={onConfirmDecline}>
                          Delete permanently
                        </Button>
                      </FormActions>
                    </Stack>
                  )
                  : null}
                {deleteEverywhere.phase === "confirming"
                  ? (
                    <Stack gap={3}>
                      <Text>
                        {deleteEverywhere.safetyExported
                          ? "Backup created."
                          : "You skipped the backup."}
                      </Text>
                      <FormActions>
                        <Button
                          variant="quiet"
                          onPress={onCancelDeleteEverywhere}
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="danger"
                          onPress={onConfirmDeleteEverywhere}
                        >
                          Delete everywhere
                        </Button>
                      </FormActions>
                    </Stack>
                  )
                  : null}
                {[
                    "exporting",
                    "publishing-retirement",
                    "deleting-drive",
                    "erasing-local",
                    "awaiting-devices",
                    "forced-finalization",
                    "completed",
                  ].includes(deleteEverywhere.phase)
                  ? (
                    <WorkflowProgress
                      steps={progressSteps}
                      current={progressIndex(deleteEverywhere.phase)}
                      status={deleteEverywhere.revoking
                        ? "Revoking Google authorization"
                        : deleteEverywhere.phase === "awaiting-devices"
                        ? "Waiting for known devices"
                        : deleteEverywhere.phase === "forced-finalization"
                        ? "Finish without waiting?"
                        : "Delete Everywhere progress"}
                    />
                  )
                  : null}
                {deleteEverywhere.phase === "awaiting-devices"
                  ? (
                    <Stack gap={3}>
                      <InlineNotice
                        tone="warning"
                        title="Offline devices cannot be erased yet"
                      >
                        Offline devices will be erased next time they reconnect.
                      </InlineNotice>
                      <DeviceAcknowledgements devices={devices} />
                      <Button variant="danger" onPress={onForceFinalize}>
                        Finish without waiting for offline devices
                      </Button>
                    </Stack>
                  )
                  : null}
                {deleteEverywhere.phase === "forced-finalization"
                  ? (
                    <Stack gap={3}>
                      <InlineNotice
                        tone="danger"
                        title="Offline copies may remain"
                      >
                        Finishing now revokes Drive access. Devices that never
                        reconnect keep their local data.
                      </InlineNotice>
                      <FormActions>
                        <Button
                          variant="quiet"
                          onPress={onCancelDeleteEverywhere}
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="danger"
                          onPress={onConfirmDeleteEverywhere}
                        >
                          Revoke access and finish
                        </Button>
                      </FormActions>
                    </Stack>
                  )
                  : null}
                {deleteEverywhere.phase === "failed"
                  ? (
                    <InlineNotice
                      tone="danger"
                      title="Delete Everywhere needs attention"
                    >
                      {deleteEverywhere.error ??
                        "Deletion didn’t finish."}
                      <FormActions>
                        {deleteEverywhere.cancelable
                          ? (
                            <Button
                              variant="quiet"
                              onPress={onCancelDeleteEverywhere}
                            >
                              Cancel
                            </Button>
                          )
                          : null}
                        <Button
                          variant="secondary"
                          onPress={onRetryDeleteEverywhere}
                        >
                          Retry workflow
                        </Button>
                      </FormActions>
                    </InlineNotice>
                  )
                  : null}
                {deleteEverywhere.phase === "completed"
                  ? deleteEverywhere.error
                    ? (
                      <InlineNotice
                        tone="danger"
                        title="Authorization cleanup needs attention"
                      >
                        {deleteEverywhere.error}
                        <FormActions>
                          <Button
                            variant="secondary"
                            onPress={onRetryFinalization}
                          >
                            Retry authorization cleanup
                          </Button>
                        </FormActions>
                      </InlineNotice>
                    )
                    : (
                      <InlineNotice
                        tone="positive"
                        title={deleteEverywhere.revoking
                          ? "Revoking Drive access"
                          : "Deletion complete"}
                      >
                        {deleteEverywhere.revoking
                          ? "Keep this window open."
                          : "Data deleted from Drive and this browser."}
                      </InlineNotice>
                    )
                  : null}
              </Stack>
            )}
          </AdaptiveDialog>
        </Stack>
      </Stack>
    </ContentContainer>
  );
}
