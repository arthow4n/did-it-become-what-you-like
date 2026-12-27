import { useEffect, useState } from "react";
import { readRecoveryLedger } from "../../adapters/local/recovery-ledger.ts";
import { DriveRecovery } from "../sync-runtime/drive-recovery.tsx";
import { RecoveryDownload } from "../sync-runtime/recovery-download.tsx";
import {
  ContentContainer,
  InlineNotice,
  Stack,
} from "../../design-system/index.ts";
import { ExpensesScreen } from "./expenses-screen.tsx";

export function RecoveryLedger() {
  const [copy, setCopy] = useState<
    Awaited<ReturnType<typeof readRecoveryLedger>>
  >();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void readRecoveryLedger(controller.signal).then((result) => {
      if (!controller.signal.aborted) setCopy(result);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, []);
  if (!copy) {
    return (
      <ContentContainer size="readable">
        <Stack gap={3}>
          <div role="status">
            {failed
              ? "Couldn’t open a separate copy of the saved records."
              : "Checking device storage for a local JSON export…"}
          </div>
          <DriveRecovery />
        </Stack>
      </ContentContainer>
    );
  }
  const { state, dataset } = copy;
  const lastDate = state.expenses.reduce(
    (date, item) =>
      item.projectId === state.selectedProjectId && item.date > date
        ? item.date
        : date,
    "",
  );
  return (
    <Stack gap={3}>
      <ContentContainer size="readable">
        <Stack gap={2}>
          <InlineNotice tone="info" title="Read-only copy">
            {state.expenses.length} saved{" "}
            {state.expenses.length === 1 ? "expense" : "expenses"} across{" "}
            {state.projects.length}{" "}
            {state.projects.length === 1 ? "project" : "projects"}. Editing and
            sync are paused. The download includes all projects, excluding
            drafts and sync history.
          </InlineNotice>
          <RecoveryDownload dataset={dataset} source="local" />
          <DriveRecovery />
        </Stack>
      </ContentContainer>
      {state.selectedProjectId && (
        <ExpensesScreen
          key={state.selectedProjectId}
          initialDate={lastDate}
          state={state}
          offline={false}
          expenseDayBoundary={dataset.settings.expenseDayBoundary}
          onProjectChange={(id) =>
            setCopy({ ...copy, state: { ...state, selectedProjectId: id } })}
        />
      )}
    </Stack>
  );
}
