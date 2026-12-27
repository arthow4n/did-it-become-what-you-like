import { useEffect, useState } from "react";
import { FilePenLine } from "lucide-react";
import { isObject, RECOVERY_KEY_PREFIX } from "../../actors/manual-expense.ts";
import type { LocalPort } from "../../adapters/ports/local.ts";
import { Button, InlineNotice } from "../../design-system/index.ts";

type Draft = {
  key: string;
  expenseId?: string;
  projectId: string;
  label: string;
};

export function ExpenseDrafts({ repository, projectId, onResume }: {
  repository: LocalPort;
  projectId?: string;
  onResume: (key: string, expenseId?: string) => void;
}) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void repository.query("workflow-snapshots").then((entries) => {
      if (!active) return;
      setFailed(false);
      setDrafts(entries.flatMap(({ key, value }) => {
        if (
          !key.startsWith(RECOVERY_KEY_PREFIX) || !isObject(value) ||
          value.kind !== "manual-expense-draft" || !isObject(value.draft)
        ) return [];
        const { projectId, merchant, description, date } = value.draft;
        if (typeof projectId !== "string") return [];
        const label =
          [merchant, description, date].find((text): text is string =>
            typeof text === "string" && Boolean(text.trim())
          ) ?? "";
        return [{
          key,
          projectId,
          label,
          expenseId: typeof value.originalExpenseId === "string"
            ? value.originalExpenseId
            : undefined,
        }];
      }));
    }, () => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [repository, attempt]);
  if (failed) {
    return (
      <InlineNotice
        tone="warning"
        title="Could not check unfinished expenses"
        action={
          <Button
            variant="secondary"
            onPress={() => setAttempt(attempt + 1)}
          >
            Retry
          </Button>
        }
      >
        Your saved expenses are still available.
      </InlineNotice>
    );
  }
  return drafts.filter((draft) => draft.projectId === projectId).map((
    draft,
  ) => (
    <Button
      key={draft.key}
      variant="secondary"
      className="local-ui-resume"
      onPress={() => onResume(draft.key, draft.expenseId)}
    >
      <FilePenLine size={18} aria-hidden="true" />
      <span className="local-ui-resume__label">
        {draft.expenseId ? "Resume edit draft" : "Resume expense draft"} ·{" "}
        {draft.label}
      </span>
    </Button>
  ));
}
