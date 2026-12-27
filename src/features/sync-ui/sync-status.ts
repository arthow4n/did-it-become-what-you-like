import type { Tone } from "../../design-system/index.ts";
import type { SyncConnectionViewModel } from "./types.ts";

export type SyncStatusCopy = {
  readonly label: string;
  readonly tone: Tone;
  readonly detail: string;
};

export function syncTimeLabel(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: date.getFullYear() === new Date().getFullYear()
      ? undefined
      : "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

function configuredCopy(
  view: Extract<SyncConnectionViewModel, { mode: "configured" }>,
): SyncStatusCopy {
  if (view.sync === "retired") {
    return {
      label: "Dataset retired",
      tone: "danger",
      detail: view.message ??
        "Uploads are blocked for this deleted data.",
    };
  }
  if (view.sync === "authorization-error") {
    return {
      label: "Authorization needed",
      tone: "danger",
      detail: view.message ??
        "Reconnect Google Drive to resume sync.",
    };
  }
  if (view.sync === "conflict") {
    return {
      label: "Conflicts need review",
      tone: "warning",
      detail: `${view.unresolvedConflictCount} unresolved conflict${
        view.unresolvedConflictCount === 1 ? "" : "s"
      }.`,
    };
  }
  if (view.sync === "retryable-error") {
    return {
      label: "Sync needs attention",
      tone: "danger",
      detail: view.message ?? "Retry sync.",
    };
  }
  if (view.sync === "error") {
    return {
      label: "Sync error",
      tone: "danger",
      detail: view.message ?? "Sync failed.",
    };
  }
  if (view.network === "offline") {
    return {
      label: "Offline",
      tone: "warning",
      detail: "Changes stay on this device until you sync.",
    };
  }
  if (view.network === "reconnecting") {
    return {
      label: "Reconnecting",
      tone: "warning",
      detail: "Sync is paused.",
    };
  }
  if (view.sync === "syncing") {
    return {
      label: "Syncing",
      tone: "info",
      detail: "Updating Google Drive and this device.",
    };
  }
  if (view.sync === "recovering") {
    return {
      label: "Repairing sync",
      tone: "warning",
      detail:
        "Removing the damaged Drive sync file. Local data stays on this device.",
    };
  }
  if (view.localChangesQueued || view.pendingChangeCount > 0) {
    return {
      label: "Sync pending",
      tone: "warning",
      detail: view.localChangesQueued
        ? "Changes saved on this device are waiting to sync."
        : `${view.pendingChangeCount} unsynced change${
          view.pendingChangeCount === 1 ? "" : "s"
        }.`,
    };
  }
  if (!view.lastSyncedAt) {
    return {
      label: "Connected",
      tone: "info",
      detail: "No sync yet this session.",
    };
  }
  return {
    label: "Synced",
    tone: "positive",
    detail: `Last sync · ${syncTimeLabel(view.lastSyncedAt)}`,
  };
}

export function syncStatusCopy(view: SyncConnectionViewModel): SyncStatusCopy {
  if (view.mode === "disconnected") {
    return {
      label: "Not connected",
      tone: "info",
      detail: "Connect Google Drive to sync expenses.",
    };
  }
  if (view.mode === "connecting") {
    return {
      label: "Connecting",
      tone: "info",
      detail: "Finish signing in with Google.",
    };
  }
  if (view.mode === "account-switch-confirmation") {
    return {
      label: "Account switch needs confirmation",
      tone: "warning",
      detail:
        `Switch from ${view.currentAccountEmail} to ${view.requestedAccountEmail}?`,
    };
  }
  return configuredCopy(view);
}

export function canSyncNow(
  view: Extract<SyncConnectionViewModel, { mode: "configured" }>,
): boolean {
  return view.network === "online" &&
    view.sync !== "syncing" &&
    view.sync !== "recovering" &&
    view.sync !== "authorization-error" &&
    view.sync !== "retryable-error" &&
    view.sync !== "error" &&
    view.sync !== "retired";
}

/**
 * Determines whether the global sync status banner should be displayed in the shell.
 *
 * In steady-state local use (disconnected) or fresh healthy sync (synced < 24h with 0 pending changes),
 * the top banner stays quietly hidden to maximize screen real estate and avoid noise.
 *
 * It appears only when user action or awareness is required:
 * - connecting / account switch confirmation
 * - non-synced states: authorization-error, conflict, error, retryable-error, retired, syncing, recovering
 * - network offline / reconnecting (when configured)
 * - stale sync: configured with pending changes or > 24 hours since last sync
 */
export function isGlobalStatusActionable(
  view: SyncConnectionViewModel,
): boolean {
  if (view.mode === "disconnected") {
    return false;
  }
  if (
    view.mode === "connecting" ||
    view.mode === "account-switch-confirmation"
  ) {
    return true;
  }
  if (view.network !== "online") {
    return true;
  }
  if (view.sync !== "synced") {
    return true;
  }
  if (view.localChangesQueued || view.pendingChangeCount > 0) {
    return true;
  }
  if (view.lastSyncedAt) {
    const elapsedMs = Date.now() - Date.parse(view.lastSyncedAt);
    const ONE_DAY_MS = 24 * 60 * 60 * 1000;
    if (elapsedMs > ONE_DAY_MS) {
      return true;
    }
  }
  return false;
}
