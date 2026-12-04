import type { ExpenseCommitOutput } from "../../actors/contracts/index.ts";
import { commitExpense } from "../../actors/manual-expense/operations.ts";
import type { CommitManualExpenseInput } from "../../actors/manual-expense/types.ts";
import {
  openVerifiedLocalPeer,
  type PeerDatabaseIdentity,
} from "../../adapters/local/peer-connection.ts";
import type { IndexedDbLocalRepository } from "../../adapters/local/repository.ts";
import {
  type AdapterErrorJson,
  mapAdapterError,
} from "../../adapters/ports/index.ts";

export type ManualSaveRequest = {
  readonly expenseId: string;
  readonly database?: PeerDatabaseIdentity;
  readonly input: CommitManualExpenseInput;
};

export type ManualSaveReply =
  | { readonly type: "ready" }
  | { readonly type: "saved"; readonly output: ExpenseCommitOutput }
  | { readonly type: "failed"; readonly error: AdapterErrorJson };

let local: IndexedDbLocalRepository | undefined;
const send = (reply: ManualSaveReply) => globalThis.postMessage(reply);

async function persist(
  { database, input, expenseId }: ManualSaveRequest,
): Promise<void> {
  try {
    if (!local && database) local = await openVerifiedLocalPeer(database);
    if (!local) throw new Error("Missing peer connection");
    const output = await commitExpense(
      { local, draftStorage: "memory" },
      input,
      expenseId,
    );
    send({ type: "saved", output });
  } catch (error) {
    send({
      type: "failed",
      error: mapAdapterError(error, "manual-expense.worker").toJSON(),
    });
  }
}

globalThis.addEventListener(
  "message",
  (event: MessageEvent<ManualSaveRequest>) => {
    void persist(event.data);
  },
);

// The module waits for Automerge WASM before it can receive requests.
send({ type: "ready" });
