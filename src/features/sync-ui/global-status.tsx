import {
  Button,
  Inline,
  Stack,
  StatusDot,
  Text,
} from "../../design-system/index.ts";
import { syncStatusCopy } from "./sync-status.ts";
import type { SyncConnectionViewModel } from "./types.ts";

export type GlobalStatusProps = {
  readonly view: SyncConnectionViewModel;
  readonly onOpenSync?: () => void;
};

/** Compact shell-facing connection summary. */
export function GlobalStatus({ view, onOpenSync }: GlobalStatusProps) {
  const copy = syncStatusCopy(view);
  const actionLabel = view.mode === "disconnected"
    ? "Open Google Drive synchronization"
    : "Open synchronization details";
  return (
    <Stack gap={1} className="sync-ui-global-status" role="status">
      <Inline gap={2} justify="space-between">
        <Inline gap={2}>
          <StatusDot tone={copy.tone}>{copy.label}</StatusDot>
          <Text tone="secondary" size="caption">{copy.detail}</Text>
        </Inline>
        {onOpenSync
          ? (
            <Button
              variant="quiet"
              onPress={() => onOpenSync()}
              aria-label={actionLabel}
            >
              Details
            </Button>
          )
          : null}
      </Inline>
    </Stack>
  );
}

export type SyncIndicatorCopy = {
  readonly label: string;
  readonly tone: ReturnType<typeof syncStatusCopy>["tone"];
  readonly action: "reconnect" | "details";
};

export function syncIndicatorCopy(
  view: SyncConnectionViewModel,
): SyncIndicatorCopy {
  if (view.mode === "configured" && view.network !== "online") {
    return { label: "Local only", tone: "warning", action: "details" };
  }
  if (view.mode === "disconnected") {
    return { label: "Local only", tone: "info", action: "reconnect" };
  }
  if (view.mode === "configured" && view.sync === "authorization-error") {
    return {
      label: "Reconnect",
      tone: "warning",
      action: "reconnect",
    };
  }
  const { label, tone } = syncStatusCopy(view);
  const shortLabel = view.mode === "account-switch-confirmation"
    ? "Check account"
    : view.mode === "configured" && view.sync === "conflict"
    ? "Conflicts"
    : view.mode === "configured" && view.sync === "retryable-error"
    ? "Check sync"
    : label;
  return { label: shortLabel, tone, action: "details" };
}

export function SyncStatusIndicator({
  view,
  onOpenSync,
  onReconnect,
}: {
  readonly view: SyncConnectionViewModel;
  readonly onOpenSync: () => void;
  readonly onReconnect: () => void;
}) {
  const copy = syncIndicatorCopy(view);
  const actionLabel = copy.action === "reconnect"
    ? view.mode === "disconnected"
      ? "Connect Google Drive"
      : "Reconnect Google Drive"
    : "Open synchronization details";
  return (
    <Button
      className="sync-ui-status-indicator"
      variant="quiet"
      onPress={copy.action === "reconnect" ? onReconnect : onOpenSync}
      aria-label={actionLabel}
      title={actionLabel}
      aria-description={copy.label}
    >
      <StatusDot tone={copy.tone}>{copy.label}</StatusDot>
    </Button>
  );
}
