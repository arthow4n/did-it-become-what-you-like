import type { ChangeEvent } from "react";
import {
  Banner,
  Button,
  ErrorState,
  FileField,
  Heading,
  InlineNotice,
  Section,
  Stack,
  StatusMessage,
  Text,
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
  restoreOnly,
  onViewExpenses,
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
      <Stack gap={3}>
        {viewModel.phase === "idle" && (
          <StatusMessage>Preparing import…</StatusMessage>
        )}
        {!viewModel.fileName && viewModel.phase === "choosing"
          ? (
            <>
              {!restoreOnly && <Heading level={2}>Import</Heading>}
              <Text tone="secondary">
                Choose JSON or compressed JSON (.gz) to review before saving.
              </Text>
              <FileField
                label="Choose JSON backup"
                accept="application/json,.json,application/gzip,application/x-gzip,.gz"
                onChange={handleFileChange}
              />
            </>
          )
          : null}
        {viewModel.fileName &&
          (
            <div className="conflict-import-file">
              <Text size="label">{viewModel.fileName}</Text>
            </div>
          )}
        {viewModel.fileName && viewModel.phase === "choosing" &&
          <StatusMessage>Reading file…</StatusMessage>}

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
              action={viewModel.phase === "saving"
                ? undefined
                : <Button variant="quiet" onPress={onCancel}>Cancel</Button>}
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

        {viewModel.preview && viewModel.phase === "preview"
          ? <ImportPreview preview={viewModel.preview} />
          : null}

        {viewModel.phase === "preview" && viewModel.preview
          ? (
            <>
              {!restoreOnly && (
                <ImportModeChoice
                  value={viewModel.mode}
                  disabled={busy || blockedByPreview}
                  onChange={onModeChange}
                />
              )}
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
              {!restoreOnly && !replacing && (
                <Text tone="secondary">
                  Merge keeps your existing data. You can review any conflicts.
                </Text>
              )}
              <Stack gap={2}>
                <Button
                  variant={replacing ? "danger" : "primary"}
                  pending={busy}
                  isDisabled={commitDisabled}
                  onPress={onCommit}
                >
                  {restoreOnly
                    ? "Restore backup"
                    : replacing
                    ? "Replace all current data"
                    : "Merge into current data"}
                </Button>
                <Button variant="quiet" onPress={onCancel}>
                  Choose another file
                </Button>
              </Stack>
            </>
          )
          : null}

        {viewModel.phase === "error"
          ? (
            <ErrorState
              title="Import could not continue"
              action={
                <Stack gap={2}>
                  <Button variant="secondary" onPress={onCancel}>
                    Choose another file
                  </Button>
                  {viewModel.error?.retryable && (
                    <Button variant="quiet" onPress={onRetry}>
                      Retry validation
                    </Button>
                  )}
                </Stack>
              }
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
            <>
              <StatusMessage tone="positive">
                Import completed.
              </StatusMessage>
              {viewModel.preview && (
                <Text tone="secondary">
                  Backup contained {viewModel.preview.projectCount}{" "}
                  {viewModel.preview.projectCount === 1
                    ? "project"
                    : "projects"}, {viewModel.preview.expenseCount}{" "}
                  {viewModel.preview.expenseCount === 1
                    ? "expense"
                    : "expenses"} and {viewModel.preview.receiptCount}{" "}
                  {viewModel.preview.receiptCount === 1
                    ? "receipt"
                    : "receipts"}.
                </Text>
              )}
              {onViewExpenses && (viewModel.preview?.projectCount ?? 0) > 0 &&
                <Button onPress={onViewExpenses}>View expenses</Button>}
              <Button variant="quiet" onPress={onCancel}>
                Choose another file
              </Button>
            </>
          )
          : null}
      </Stack>
    </Section>
  );
}
