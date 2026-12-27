import {
  PROJECT_ORGANIZATION_SETTINGS_KEY,
  readOnlyProjectState,
} from "../../domain/organization.ts";
import { groupRecordValuesIntoDataset } from "../../domain/index.ts";
import { adapterError } from "../ports/errors.ts";
import { datasetFromEntries } from "../sync/causal.ts";
import {
  idbDone,
  LOCAL_DATABASE_NAME,
  openDatabase,
  readRecordPages,
  RECORD_STORE,
  request,
  SETTINGS_STORE,
  type StoredEntry,
} from "./schema.ts";

/**
 * Independent of the binary document and of normal application startup.
 * Never initialize, repair, start sync or open a writable transaction here.
 */
export async function readRecoveryLedger(signal: AbortSignal) {
  const db = await openDatabase(
    indexedDB,
    LOCAL_DATABASE_NAME,
    undefined,
    false,
    { openSignal: signal },
  );
  try {
    const tx = db.transaction([RECORD_STORE, SETTINGS_STORE], "readonly");
    const abort = () => {
      try {
        tx.abort();
      } catch { /* already finished */ }
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const [entries, projectSettings] = await Promise.all([
        readRecordPages(
          tx.objectStore(RECORD_STORE),
          IDBKeyRange,
          (entry) => entry,
          signal,
        ),
        request(
          tx.objectStore(SETTINGS_STORE).get(PROJECT_ORGANIZATION_SETTINGS_KEY),
          "local.value.get",
        ) as Promise<StoredEntry | undefined>,
        idbDone(tx),
      ]);
      signal.throwIfAborted();
      // As in sync, an untouched ledger can lack portable settings or
      // Uncategorized. Check for unrecognized rows before offering an export.
      const { groups, settings } = groupRecordValuesIntoDataset(
        entries.map((entry) => entry.value),
      );
      const known = Object.values(groups).reduce(
        (sum, group) => sum + group.length,
        settings === undefined ? 0 : 1,
      );
      if (known !== entries.length) {
        throw adapterError("corrupt-data", "local.dataset.export");
      }
      const dataset = datasetFromEntries(entries);
      return {
        dataset,
        state: readOnlyProjectState(dataset, projectSettings?.value),
      };
    } finally {
      signal.removeEventListener("abort", abort);
    }
  } finally {
    db.close();
  }
}
