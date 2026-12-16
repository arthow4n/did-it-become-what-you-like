import type { ChangeEvent } from "react";
import {
  Banner,
  Button,
  ErrorState,
  FileField,
  Heading,
  Inline,
  InlineNotice,
  Section,
  Stack,
  StatusMessage,
  WorkflowProgress,
} from "../../design-system/index.ts";
import { ImportModeChoice } from "./import-mode-choice.tsx";
import { ImportPreview } from "./import-preview.tsx";
import { SafetyExportStep } from "./safety-export-step.tsx";
import type { ImportPanelProps, ImportWorkflowPhase } from "./types.ts";

export type { ImportPanelProps };

function importProgressStep(phase: ImportWorkflowPhase): number {
  if (phase === "choosing") return 0;
  if (phase === "validating") return 1;
  if (phase === "preview") return 2;
  return 3;
}

export function ImportPanel({
  viewModel,
  onFileSelected,
  onModeChange,
  onSafetyExport,
  onSafetyExportRetry,
  onReplacementConfirmationChange,
  onCommit,
  onRetry,
  onReviewConflicts,
  onCancel,
}: ImportPanelProps) {
  const busy = viewModel.phase === "validating" ||
    viewModel.phase === "pre-syncing" || viewModel.phase === "saving";
  const replacing = viewModel.mode === "replace";
  const blockedByPreview = viewModel.preview?.errors.length !== 0;
  const blockedBySafety = replacing &&
    (viewModel.safetyExport !== "ready" ||
      viewModel.replacementConfirmation !== "confirmed");
  const blockedByPreSync = replacing && viewModel.drive === "configured" &&
    viewModel.connectivity === "offline";
  const commitDisabled = busy || !viewModel.mode || blockedByPreview ||
    blockedBySafety || blockedByPreSync || viewModel.phase !== "preview";

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) onFileSelected(file);
  };

  return (
    <Section className="conflict-import-import-panel">
      <Stack gap={5}>
        <Heading level={2}>Import</Heading>

        {viewModel.phase === "idle" || viewModel.phase === "choosing"
          ? (
            <FileField
              label="Choose JSON backup"
              accept="application/json,.json"
              onChange={handleFileChange}
            />
          )
          : null}

        {viewModel.fileName
          ? (
            <StatusMessage tone="info">
              Selected file: {viewModel.fileName}
            </StatusMessage>
          )
          : null}

        {busy
          ? (
            <WorkflowProgress
              steps={[
                "Choose JSON backup",
                "Check backup",
                "Preview",
                "Import",
              ]}
              current={importProgressStep(viewModel.phase)}
              status={viewModel.phase === "validating"
                ? "Validating JSON backup"
                : viewModel.phase === "pre-syncing"
                ? "Synchronizing before replacement"
                : "Saving import locally"}
              action={
                <Button variant="quiet" onPress={onCancel}>Cancel</Button>
              }
            />
          )
          : null}

        {viewModel.connectivity === "offline"
          ? (
            <Banner tone="warning" title="Offline">
              You can merge offline. If you use Drive, sync before replacing
              data.
            </Banner>
          )
          : viewModel.connectivity === "reconnecting"
          ? (
            <Banner tone="info" title="Reconnecting">
              Keep this screen open until Drive reconnects.
            </Banner>
          )
          : null}

        {viewModel.preview
          ? <ImportPreview preview={viewModel.preview} />
          : null}

        {viewModel.phase === "preview" && viewModel.preview
          ? (
            <>
              <ImportModeChoice
                value={viewModel.mode}
                disabled={busy || blockedByPreview}
                onChange={onModeChange}
              />
              {replacing
                ? (
                  <Stack gap={4} className="conflict-import-replace-warning">
                    <InlineNotice
                      tone="danger"
                      title="Replace all current data"
                    >
                      You’ll lose any changes missing from this backup.
                    </InlineNotice>
                    <SafetyExportStep
                      status={viewModel.safetyExport}
                      confirmation={viewModel.replacementConfirmation}
                      errorMessage={viewModel.safetyExportError}
                      onExport={onSafetyExport}
                      onRetry={onSafetyExportRetry}
                      onConfirmationChange={onReplacementConfirmationChange}
                    />
                    {blockedByPreSync
                      ? (
                        <InlineNotice
                          tone="warning"
                          title="Sync required"
                        >
                          Reconnect to Drive and sync before replacing data.
                        </InlineNotice>
                      )
                      : null}
                  </Stack>
                )
                : null}
              {viewModel.mode === null
                ? (
                  <InlineNotice tone="warning">
                    Choose how to import this backup.
                  </InlineNotice>
                )
                : null}
              <Inline justify="end" gap={3}>
                <Button variant="quiet" onPress={onCancel}>Cancel</Button>
                <Button
                  variant={replacing ? "danger" : "primary"}
                  pending={busy}
                  isDisabled={commitDisabled}
                  onPress={onCommit}
                >
                  {replacing
                    ? "Replace all current data"
                    : "Merge into current data"}
                </Button>
              </Inline>
            </>
          )
          : null}

        {viewModel.phase === "error"
          ? (
            <ErrorState
              title="Import could not continue"
              action={viewModel.error?.retryable
                ? (
                  <Button variant="secondary" onPress={onRetry}>
                    Retry validation
                  </Button>
                )
                : undefined}
            >
              {viewModel.error?.message ??
                "The selected backup could not be imported."}
            </ErrorState>
          )
          : null}

        {viewModel.phase === "conflict"
          ? (
            <InlineNotice
              tone="warning"
              title="Imported with conflicts"
            >
              {viewModel.conflictCount}{" "}
              {viewModel.conflictCount === 1 ? "conflict" : "conflicts"}.
              <Button variant="secondary" onPress={onReviewConflicts}>
                Review conflicts
              </Button>
            </InlineNotice>
          )
          : null}

        {viewModel.phase === "completed"
          ? (
            <StatusMessage tone="positive">
              Import completed.
            </StatusMessage>
          )
          : null}
      </Stack>
    </Section>
  );
}
