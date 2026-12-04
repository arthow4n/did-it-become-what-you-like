import { IndexedDbLocalRepository } from "../local/repository.ts";
import {
  AdapterError,
  adapterError,
  type CausalSyncPort,
  throwIfAborted,
} from "../ports/index.ts";
import { createDriveCausalSyncPort } from "./causal.ts";
import { causalExchangeStatus, runCausalExchange } from "./coordinator.ts";
import {
  type ExchangeTransportRequest,
  exchangeWorkerError,
  type ExchangeWorkerReply,
  type ExchangeWorkerRequest,
  SYNC_DATABASE_ID_KEY,
} from "./exchange-worker-protocol.ts";

const controller = new AbortController();
const send = (reply: ExchangeWorkerReply) => globalThis.postMessage(reply);
// The coordinator awaits each remote operation before issuing the next one.
let pendingTransport: {
  resolve(value: unknown): void;
  reject(error: unknown): void;
} | undefined;

function transport<T>(request: ExchangeTransportRequest): Promise<T> {
  throwIfAborted(controller.signal);
  return new Promise<T>((resolve, reject) => {
    pendingTransport = { resolve: (value) => resolve(value as T), reject };
    send({ type: "transport", request });
  });
}

async function run(
  input: Extract<ExchangeWorkerRequest, { type: "start" }>,
): Promise<void> {
  const repository = await IndexedDbLocalRepository.connect(
    input.databaseName,
    input.deviceId,
  );
  try {
    const databaseId = await repository.transaction(
      "readonly",
      (tx) => tx.get("settings", SYNC_DATABASE_ID_KEY),
      { signal: controller.signal },
    );
    if (databaseId !== input.databaseId) {
      throw adapterError("unavailable", "sync.worker.database-changed");
    }
    const remote: CausalSyncPort = input.transport === "drive"
      ? createDriveCausalSyncPort({
        drive: {
          readRetirementMarker: () => transport({ type: "drive-retirement" }),
          listAppData: () => transport({ type: "drive-list" }),
          readAppData: (name) => transport({ type: "drive-read", name }),
          writeAppData: (request) =>
            transport({ type: "drive-write", request }),
          deleteAppData: (name, etag) =>
            transport({ type: "drive-delete", name, etag }),
        },
      })
      : {
        read: () => transport({ type: "causal-read" }),
        applyPacket: (packet) => transport({ type: "causal-apply", packet }),
        exportPacket: async () => {
          const { generation, heads, changes } = await transport<
            Awaited<ReturnType<CausalSyncPort["read"]>>
          >({ type: "causal-read" });
          return { generation, heads, changes };
        },
      };
    const result = await runCausalExchange({
      local: repository,
      remote,
      deviceId: input.deviceId,
      ids: { next: (kind) => `${kind}-${crypto.randomUUID()}` },
      now: () => new Date().toISOString(),
      deviceRecords: input.devices === undefined
        ? undefined
        : () => input.devices!,
    }, { signal: controller.signal, retry: input.retry });
    throwIfAborted(controller.signal);
    send({ type: "finished", status: causalExchangeStatus(result) });
  } finally {
    repository.close();
  }
}

globalThis.addEventListener(
  "message",
  (event: MessageEvent<ExchangeWorkerRequest>) => {
    switch (event.data.type) {
      case "start":
        void run(event.data).catch((error) => {
          send({ type: "failed", error: exchangeWorkerError(error) });
        });
        break;
      case "abort":
        controller.abort();
        pendingTransport?.reject(new DOMException("Aborted", "AbortError"));
        pendingTransport = undefined;
        break;
      case "response":
        pendingTransport?.resolve(event.data.value);
        pendingTransport = undefined;
        break;
      case "transport-error":
        pendingTransport?.reject(
          new AdapterError(event.data.error.code, event.data.error),
        );
        pendingTransport = undefined;
        break;
    }
  },
);

// Module evaluation awaits Automerge WASM before the listener is installed.
send({ type: "ready" });
