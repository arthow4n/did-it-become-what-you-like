import type { ExpenseCommitOutput } from "../../actors/contracts/index.ts";
import {
  commitExpense,
  expenseFromValue,
  manualExpenseRecord,
  reservedExpenseId,
} from "../../actors/manual-expense/operations.ts";
import { canonicalManualExpenseDraft } from "../../actors/manual-expense/draft.ts";
import type { CommitManualExpenseInput } from "../../actors/manual-expense/types.ts";
import {
  identifyLocalDatabase,
  type PeerDatabaseIdentity,
} from "../../adapters/local/peer-connection.ts";
import type { LocalRepository } from "../../adapters/local/index.ts";
import { AdapterError, adapterError } from "../../adapters/ports/index.ts";
import type {
  ManualSaveReply,
  ManualSaveRequest,
} from "./manual-save.worker.ts";

/** A lazily opened peer preserves the byte-validated Automerge cache across
 * successive forms. IndexedDB remains the single writer arbiter across tabs. */
export function createManualExpenseCommitter(repository: LocalRepository) {
  const expenseIds = new WeakMap<CommitManualExpenseInput["draft"], string>();
  let worker: Worker | undefined;
  let disabled = false;
  let database: PeerDatabaseIdentity | undefined;
  let ready = false;
  let releaseAfterSave = false;
  let pending: {
    readonly input: CommitManualExpenseInput;
    readonly expenseId: string;
    resolve(output: ExpenseCommitOutput): void;
    reject(error: unknown): void;
  } | undefined;

  const release = () => {
    worker?.terminate();
    worker = undefined;
    database = undefined;
    ready = false;
    releaseAfterSave = false;
  };
  const fail = (error: unknown) => {
    const request = pending;
    pending = undefined;
    release();
    request?.reject(error);
  };
  const succeed = (output: ExpenseCommitOutput) => {
    const request = pending;
    pending = undefined;
    if (!request) return;
    repository.observePeerCommit?.();
    if (releaseAfterSave) release();
    request.resolve(output);
  };
  const recoverReply = async (error: unknown) => {
    const request = pending;
    // Closing the failed peer prevents any future transaction from this job.
    // The read queues behind an IndexedDB transaction already in progress.
    release();
    if (!request) return;
    try {
      const value = await repository.transaction(
        "readonly",
        (tx) => tx.get("records", request.expenseId),
      );
      const expense = expenseFromValue(value);
      const expected = manualExpenseRecord(
        request.expenseId,
        canonicalManualExpenseDraft(request.input.draft),
      );
      if (expense && JSON.stringify(expense) === JSON.stringify(expected)) {
        succeed({ expense, operation: "created" });
        return;
      }
    } catch {
      // Leave the reserved ID available to retry if storage cannot be read.
    }
    fail(error);
  };
  const send = () => {
    if (!worker || !ready || !pending) return;
    try {
      const request: ManualSaveRequest = {
        database,
        input: pending.input,
        expenseId: pending.expenseId,
      };
      worker.postMessage(request);
      database = undefined;
    } catch (error) {
      fail(error);
    }
  };
  const fallbackBeforeSending = () => {
    const request = pending;
    pending = undefined;
    release();
    disabled = true;
    if (request) {
      void commitExpense(
        { local: repository },
        request.input,
        request.expenseId,
      ).then(request.resolve, request.reject);
    }
  };
  const connect = async () => {
    database = await identifyLocalDatabase(
      repository,
      repository.databaseName,
      repository.deviceId,
    );
    let peer: Worker;
    try {
      peer = new Worker(new URL("./manual-save.worker.ts", import.meta.url), {
        type: "module",
      });
    } catch {
      fallbackBeforeSending();
      return;
    }
    worker = peer;
    peer.onmessage = (event: MessageEvent<ManualSaveReply>) => {
      if (worker !== peer) return;
      const reply = event.data;
      switch (reply.type) {
        case "ready":
          ready = true;
          send();
          break;
        case "failed":
          fail(new AdapterError(reply.error.code, reply.error));
          break;
        case "saved":
          succeed(reply.output);
          break;
      }
    };
    peer.onerror = (event) => {
      event.preventDefault();
      if (worker !== peer) return;
      if (!ready && pending) fallbackBeforeSending();
      else {void recoverReply(
          adapterError("unavailable", "manual-expense.worker"),
        );}
    };
    peer.onmessageerror = () => {
      if (worker !== peer) return;
      void recoverReply(
        adapterError("invalid-output", "manual-expense.worker"),
      );
    };
  };

  return {
    commit: (input: CommitManualExpenseInput): Promise<ExpenseCommitOutput> => {
      if (
        disabled || typeof Worker !== "function" ||
        typeof globalThis.crypto?.randomUUID !== "function" ||
        repository.observePeerCommit === undefined
      ) {
        return commitExpense(
          { local: repository },
          input,
        );
      }
      if (pending) {
        return Promise.reject(
          adapterError("conflict", "manual-expense.worker"),
        );
      }
      const expenseId = reservedExpenseId(input) ??
        expenseIds.get(input.draft) ??
        `expense-${crypto.randomUUID()}`;
      expenseIds.set(input.draft, expenseId);
      return new Promise((resolve, reject) => {
        pending = { input, expenseId, resolve, reject };
        if (worker) send();
        else void connect().catch(fail);
      });
    },
    dispose: () => {
      // Once accepted, the Save still needs its durable result, even if the
      // feature unmounts. Release the peer after the outcome is known.
      if (pending) releaseAfterSave = true;
      else release();
    },
  };
}
