import type { DriveAdapter } from "../drive/index.ts";
import {
  AdapterError,
  adapterError,
  type CausalSyncPort,
  type OperationOptions,
  throwIfAborted,
} from "../ports/index.ts";
import {
  type CausalExchangeOptions,
  type CausalExchangeStatus,
  causalExchangeStatus,
  runCausalExchange,
} from "./coordinator.ts";
import {
  type ExchangeTransportRequest,
  exchangeWorkerError,
  type ExchangeWorkerReply,
  type ExchangeWorkerRequest,
  SYNC_DATABASE_ID_KEY,
} from "./exchange-worker-protocol.ts";

function handleTransport(
  request: ExchangeTransportRequest,
  remote: CausalSyncPort,
  drive: DriveAdapter | undefined,
  options: OperationOptions,
): Promise<unknown> {
  switch (request.type) {
    case "causal-read":
      return remote.read(options);
    case "causal-apply":
      return remote.applyPacket(request.packet, options);
  }
  if (drive === undefined) {
    throw adapterError("invalid-request", "sync.worker.drive");
  }
  switch (request.type) {
    case "drive-retirement":
      return drive.readRetirementMarker(options);
    case "drive-list":
      return drive.listAppData(options);
    case "drive-read":
      return drive.readAppData(request.name, options);
    case "drive-write":
      return drive.writeAppData(request.request, options);
    case "drive-delete":
      return drive.deleteAppData(request.name, request.etag, options);
  }
}

/** The worker owns the database connection and transactions. Authorization and
 * the Drive HTTP transport remain on this side of the browser boundary. */
export async function runBrowserCausalExchange(
  input: CausalExchangeOptions,
  databaseName: string,
  drive?: DriveAdapter,
  options?: OperationOptions,
): Promise<CausalExchangeStatus> {
  const signal = options?.signal;
  throwIfAborted(signal);
  if (
    typeof Worker !== "function" ||
    typeof globalThis.crypto?.randomUUID !== "function"
  ) {
    return causalExchangeStatus(await runCausalExchange(input, options));
  }

  // The original connection establishes the identity. If the database was
  // deleted and recreated while a worker was starting, the new database must
  // not receive an exchange belonging to the old one.
  const databaseId = await input.local.transaction("readwrite", async (tx) => {
    const current = await tx.get("settings", SYNC_DATABASE_ID_KEY);
    if (typeof current === "string") return current;
    const id = crypto.randomUUID();
    await tx.put("settings", SYNC_DATABASE_ID_KEY, id);
    return id;
  }, options);
  throwIfAborted(signal);

  let worker: Worker;
  try {
    worker = new Worker(new URL("./exchange.worker.ts", import.meta.url), {
      type: "module",
    });
  } catch {
    // A synchronous constructor failure means no work has been submitted.
    return causalExchangeStatus(await runCausalExchange(input, options));
  }

  return new Promise((resolve, reject) => {
    let closed = false;
    let started = false;
    const controller = new AbortController();
    const post = (request: ExchangeWorkerRequest) => {
      if (!closed) worker.postMessage(request);
    };
    const cleanup = () => {
      closed = true;
      controller.abort();
      signal?.removeEventListener("abort", abort);
      worker.terminate();
    };
    const fail = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const abort = () => {
      if (!started) {
        fail(adapterError("aborted", "sync.worker"));
        return;
      }
      controller.abort();
      post({ type: "abort" });
    };
    const respond = async (request: ExchangeTransportRequest) => {
      try {
        throwIfAborted(controller.signal);
        const value = await handleTransport(request, input.remote, drive, {
          signal: controller.signal,
          retry: options?.retry,
          origin: "sync",
        });
        if (!controller.signal.aborted) post({ type: "response", value });
      } catch (error) {
        if (!controller.signal.aborted) {
          post({ type: "transport-error", error: exchangeWorkerError(error) });
        }
      }
    };

    worker.onmessage = (event: MessageEvent<ExchangeWorkerReply>) => {
      const message = event.data;
      switch (message.type) {
        case "ready":
          try {
            throwIfAborted(signal);
            post({
              type: "start",
              databaseName,
              databaseId,
              deviceId: input.deviceId,
              devices: input.deviceRecords?.(),
              transport: drive === undefined ? "causal" : "drive",
              retry: options?.retry,
            });
            started = true;
          } catch (error) {
            fail(error);
          }
          break;
        case "transport":
          void respond(message.request).catch(fail);
          break;
        case "finished":
          cleanup();
          if (signal?.aborted) reject(adapterError("aborted", "sync.worker"));
          else resolve(message.status);
          break;
        case "failed":
          fail(new AdapterError(message.error.code, message.error));
          break;
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      fail(adapterError("unavailable", "sync.worker"));
    };
    worker.onmessageerror = () => {
      fail(adapterError("invalid-output", "sync.worker"));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}
