import type { Device, StableId } from "../../domain/index.ts";
import {
  type AdapterErrorJson,
  type CausalSyncPacket,
  type DriveWriteRequest,
  mapAdapterError,
  type OperationOptions,
} from "../ports/index.ts";
import type { CausalExchangeStatus } from "./coordinator.ts";

export const SYNC_DATABASE_ID_KEY = "sync-worker-database-id";

export type ExchangeTransportRequest =
  | { readonly type: "causal-read" }
  | { readonly type: "causal-apply"; readonly packet: CausalSyncPacket }
  | { readonly type: "drive-retirement" }
  | { readonly type: "drive-list" }
  | { readonly type: "drive-read"; readonly name: string }
  | { readonly type: "drive-write"; readonly request: DriveWriteRequest }
  | {
    readonly type: "drive-delete";
    readonly name: string;
    readonly etag?: string;
  };

export type ExchangeWorkerRequest =
  | {
    readonly type: "start";
    readonly databaseName: string;
    readonly databaseId: string;
    readonly deviceId: StableId;
    readonly devices?: readonly Device[];
    readonly transport: "drive" | "causal";
    readonly retry?: OperationOptions["retry"];
  }
  | { readonly type: "abort" }
  | { readonly type: "response"; readonly value: unknown }
  | { readonly type: "transport-error"; readonly error: AdapterErrorJson };

export type ExchangeWorkerReply =
  | { readonly type: "ready" }
  | { readonly type: "transport"; readonly request: ExchangeTransportRequest }
  | { readonly type: "finished"; readonly status: CausalExchangeStatus }
  | { readonly type: "failed"; readonly error: AdapterErrorJson };

export function exchangeWorkerError(error: unknown): AdapterErrorJson {
  return mapAdapterError(error, "sync.worker").toJSON();
}
