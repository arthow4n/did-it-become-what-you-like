import { useEffect, useRef, useState } from "react";
import type { DriveAdapter } from "../../adapters/drive/index.ts";
import {
  CAUSAL_SYNC_FILE_NAME,
  readDriveRecoveryDataset,
} from "../../adapters/sync/causal.ts";
import {
  Button,
  InlineNotice,
  Stack,
  Text,
} from "../../design-system/index.ts";
import {
  createConfiguredDriveAdapter,
  syncServerForPreference,
} from "./drive-config.ts";
import { createBrowserFileShare } from "./runtime-helpers.ts";
import { RecoveryDownload } from "./recovery-download.tsx";

function recoveryConnection() {
  let url: string | null = null;
  try {
    url = globalThis.localStorage?.getItem("did_it_sync_server_url");
  } catch { /* use the app default */ }
  return createConfiguredDriveAdapter(
    undefined,
    "persisted",
    syncServerForPreference(url),
  );
}

// Also available before IndexedDB has opened. Only read the retirement
// marker and current sync file, never start an exchange or consume an inbox.
export function DriveRecovery({ drive }: { drive?: DriveAdapter }) {
  const [copy, setCopy] = useState<
    ReturnType<typeof readDriveRecoveryDataset>
  >();
  const [unreadable, setUnreadable] = useState<string>();
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, [drive]);
  const check = async () => {
    if (request.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setPending(true);
    setMessage("");
    setUnreadable(undefined);
    const timeout = setTimeout(() => {
      if (request.current !== controller) return;
      controller.abort();
      request.current = null;
      setPending(false);
      setMessage(
        "Drive took too long to respond. Check your connection and try again.",
      );
    }, 30000);
    try {
      const connection = drive ?? recoveryConnection();
      if (!connection) throw new Error();
      if (!drive && connection.status() !== "authorized") {
        try {
          await connection.authorize({ signal });
        } catch {
          if (!signal.aborted) {
            setMessage(
              "No active Drive session. Open a signed-in copy of Dibwyl to check Drive.",
            );
          }
          return;
        }
      }
      signal.throwIfAborted();
      const marker = await connection.readRetirementMarker({ signal });
      signal.throwIfAborted();
      if (marker !== undefined) {
        setMessage("This Drive dataset has been retired.");
        return;
      }
      const file = await connection.readAppData(CAUSAL_SYNC_FILE_NAME, {
        signal,
      });
      signal.throwIfAborted();
      if (!file) {
        setMessage(
          "No Dibwyl sync file found in this Drive account. Check which account is connected.",
        );
        return;
      }
      try {
        setCopy(readDriveRecoveryDataset(file.body));
      } catch {
        setUnreadable(file.body);
        setMessage(
          "The Drive file couldn’t be validated. Save the original for recovery. It may include deleted records and isn’t a JSON import.",
        );
      }
    } catch {
      if (!signal.aborted) {
        setMessage(
          "Couldn’t read Drive. Check the connection and your Google sign-in, then try again.",
        );
      }
    } finally {
      clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  };
  const saveOriginal = async () => {
    if (unreadable === undefined) return;
    try {
      await createBrowserFileShare().save({
        name: "dibwyl-original-sync-" + new Date().toISOString().slice(0, 10) +
          ".json",
        mimeType: "application/json",
        bytes: new TextEncoder().encode(unreadable),
      });
    } catch {
      setMessage(
        "Couldn’t download the file. Check available space and try again.",
      );
    }
  };
  if (copy) {
    const { dataset, generation } = copy;
    const latest = dataset.expenses.reduce(
      (date, item) => item.date > date ? item.date : date,
      "",
    );
    return (
      <Stack gap={2}>
        <InlineNotice
          title="Drive copy"
          tone={dataset.projects.length ? "info" : "warning"}
        >
          {dataset.projects.length}{" "}
          {dataset.projects.length === 1 ? "project" : "projects"} ·{" "}
          {dataset.expenses.length}{" "}
          {dataset.expenses.length === 1 ? "expense" : "expenses"}
          {latest && <>· Latest expense {latest}</>}
        </InlineNotice>
        <RecoveryDownload
          dataset={dataset}
          generation={generation}
          source="drive"
        />
        <Text size="caption" tone="secondary">
          Includes all saved projects and records in this copy. Excludes drafts
          and sync history.
        </Text>
      </Stack>
    );
  }
  return (
    <Stack gap={2}>
      <Button
        type="button"
        variant="secondary"
        onPress={() => void check()}
        pending={pending}
      >
        Check Drive copy
      </Button>
      <div role="status">
        {message || (pending
          ? "Reading the Drive file…"
          : (
            <Text tone="secondary" size="label">
              Preview and download your Drive backup even during sync. This
              won’t change your data.
            </Text>
          ))}
      </div>
      {unreadable !== undefined && (
        <Button onPress={() => void saveOriginal()}>
          Save original Drive file
        </Button>
      )}
    </Stack>
  );
}
