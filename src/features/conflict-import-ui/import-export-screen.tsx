import { ArrowLeft } from "lucide-react";
import {
  ContentContainer,
  IconButton,
  PageHeader,
  Stack,
} from "../../design-system/index.ts";
import { ExportPanel } from "./export-panel.tsx";
import { ImportPanel } from "./import-panel.tsx";
import type { ImportExportScreenProps } from "./types.ts";

export type { ImportExportScreenProps };

export function ImportExportScreen({
  restoreOnly = false,
  onViewExpenses,
  exportModel,
  importModel,
  onBack,
  onExport,
  onRetryExport,
  onCancelExport,
  onFileSelected,
  onModeChange,
  onSafetyExport,
  onSafetyExportRetry,
  onReplacementConfirmationChange,
  onCommit,
  onRetryImport,
  onReviewConflicts,
  onCancelImport,
}: ImportExportScreenProps) {
  return (
    <ContentContainer size="readable" className="conflict-import-ui">
      <Stack gap={4}>
        <PageHeader
          title={restoreOnly ? "Restore a backup" : "Import & export"}
          headingLevel={1}
          leading={
            <IconButton
              aria-label="Back"
              icon={<ArrowLeft />}
              variant="quiet"
              onPress={onBack}
            />
          }
        />
        {!restoreOnly && !importModel.fileName && (
          <ExportPanel
            viewModel={exportModel}
            onExport={onExport}
            onRetry={onRetryExport}
            onCancel={onCancelExport}
          />
        )}
        <ImportPanel
          viewModel={importModel}
          restoreOnly={restoreOnly}
          onViewExpenses={onViewExpenses}
          onFileSelected={onFileSelected}
          onModeChange={onModeChange}
          onSafetyExport={onSafetyExport}
          onSafetyExportRetry={onSafetyExportRetry}
          onReplacementConfirmationChange={onReplacementConfirmationChange}
          onCommit={onCommit}
          onRetry={onRetryImport}
          onReviewConflicts={onReviewConflicts}
          onCancel={onCancelImport}
        />
      </Stack>
    </ContentContainer>
  );
}
