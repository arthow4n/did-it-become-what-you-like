import { useEffect, useState } from "react";
import { readRecoveryLedger } from "../../adapters/local/recovery-ledger.ts";
import {
  createCanonicalExport,
  serializeCanonicalExport,
} from "../../domain/import-export/index.ts";
import {
  Button,
  ContentContainer,
  InlineNotice,
  Stack,
} from "../../design-system/index.ts";
import { createBrowserFileShare } from "../sync-runtime/runtime-helpers.ts";
import { ExpensesScreen } from "./expenses-screen.tsx";

export function RecoveryLedger() {
  const [copy, setCopy] = useState<
    Awaited<ReturnType<typeof readRecoveryLedger>>
  >();
  const [failed, setFailed] = useState(false);
  const [download, setDownload] = useState<"idle" | "saving" | "error">("idle");
  useEffect(() => {
    const controller = new AbortController();
    void readRecoveryLedger(controller.signal).then((result) => {
      if (!controller.signal.aborted) setCopy(result);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, []);
  const save = async () => {
    if (!copy || download === "saving") return;
    setDownload("saving");
    try {
      const exportedAt = new Date().toISOString();
      const json = serializeCanonicalExport(
        createCanonicalExport({ dataset: copy.dataset, exportedAt }),
      );
      await createBrowserFileShare().save({
        name: "dibwyl-recovery-" + exportedAt.slice(0, 10) + ".json",
        mimeType: "application/json",
        bytes: new TextEncoder().encode(json),
      });
      setDownload("idle");
    } catch {
      setDownload("error");
    }
  };
  if (!copy) {
    return (
      <ContentContainer size="readable">
        <div role="status">
          {failed
            ? "Couldn’t open a separate copy of the saved records."
            : "Opening saved records separately…"}
        </div>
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
          <Button onPress={() => void save()} disabled={download === "saving"}>
            Download recovery JSON
          </Button>
          {download === "error" && (
            <div role="alert">
              Couldn’t download the file. Check available space and try again.
            </div>
          )}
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
