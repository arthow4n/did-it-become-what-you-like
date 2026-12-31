import { z } from "zod";
import type { DriveFile, LocalPort, OperationOptions } from "../ports/index.ts";
import {
  MAX_MEDIA_BYTES,
  MAX_TRANSFER_BYTES,
} from "../drive/transfer/protocol.ts";
import { CAUSAL_STATE_KEY } from "./causal.ts";
export const DRIVE_LAYOUT_KEY = "drive:history-layout";
const ID = z.string().min(1).max(200);
const layoutSchema = z.object({
  version: z.literal(1),
  accountId: z.string().min(1).max(320),
  fileId: ID,
  revision: z.string().min(1).max(32),
  generation: z.number().int().positive(),
  heads: z.array(ID),
  order: z.array(ID),
  dataset: z.array(z.number().int().nonnegative()),
});
type Layout = z.infer<typeof layoutSchema>;
// Pending offline changes may have renumbered every local table index.
// The hint stores only the wire order and indexes. Rebuild using existing
// local payloads, then let the adapter verify the entire file against Drive.
function candidate(layout: Layout, stored: unknown) {
  const prior = stored as {
    type: string;
    version: number;
    snapshot: {
      generation: number;
      records: unknown[];
      changes: {
        id: string;
        actorId: string;
        sequence: number;
        parents: string[];
        records: number[];
      }[];
    };
  };
  if (
    prior?.type !== "s402-causal-state" || prior.version !== 2 ||
    prior.snapshot?.generation !== layout.generation ||
    !Array.isArray(prior.snapshot.records) ||
    !Array.isArray(prior.snapshot.changes)
  ) return;
  if (new Set(layout.order).size !== layout.order.length) return;
  const byId = new Map(
    prior.snapshot.changes.map((change) => [change.id, change]),
  );
  const records: unknown[] = [];
  const indexes = new Map<number, number>();
  let references = 0;
  const changes = layout.order.map((id) => {
    const change = byId.get(id);
    if (!change || !Array.isArray(change.records)) {
      throw Error("Missing change");
    }
    references += change.records.length;
    if (references > MAX_MEDIA_BYTES / 2) throw Error("Oversized history");
    return {
      id,
      actorId: change.actorId,
      sequence: change.sequence,
      parents: change.parents,
      records: change.records.map((index) => {
        const cached = indexes.get(index);
        if (cached !== undefined) return cached;
        if (
          !Number.isSafeInteger(index) || index < 0 ||
          index >= prior.snapshot.records.length
        ) throw Error("Missing record");
        const next = records.length;
        records.push(prior.snapshot.records[index]);
        indexes.set(index, next);
        return next;
      }),
    };
  });
  return JSON.stringify({
    schemaVersion: 2,
    type: "causal-sync-envelope",
    snapshot: {
      generation: layout.generation,
      heads: layout.heads,
      records,
      changes,
      dataset: layout.dataset,
    },
  });
}
export function createDriveHistoryLayout(local: LocalPort) {
  return {
    async remember(
      accountId: string,
      file: DriveFile,
      options: OperationOptions,
    ) {
      if (file.body.length > MAX_MEDIA_BYTES || !globalThis.crypto?.subtle) {
        return;
      }
      const parsed = JSON.parse(file.body);
      if (
        parsed?.schemaVersion !== 2 || parsed.type !== "causal-sync-envelope"
      ) return;
      const { generation, heads, changes, dataset } = parsed.snapshot;
      const layout = layoutSchema.parse({
        version: 1,
        accountId,
        fileId: file.id,
        revision: file.etag,
        generation,
        heads,
        order: changes.map((item: { id: string }) => item.id),
        dataset,
      });
      if (JSON.stringify(layout).length > MAX_TRANSFER_BYTES) return;
      await local.transaction(
        "readwrite",
        (tx) => tx.put("sync-metadata", DRIVE_LAYOUT_KEY, layout, options),
        options,
      );
    },
    async base(accountId: string, fileId: string, options: OperationOptions) {
      const value = await local.transaction("readonly", async (tx) => {
        const raw = await tx.get("sync-metadata", DRIVE_LAYOUT_KEY, options);
        if (!raw) return;
        const layout = layoutSchema.parse(raw);
        if (layout.accountId !== accountId || layout.fileId !== fileId) return;
        return {
          layout,
          stored: await tx.get("sync-metadata", CAUSAL_STATE_KEY, options),
        };
      }, options);
      if (!value) return;
      const body = candidate(value.layout, value.stored);
      if (!body || body.length > MAX_MEDIA_BYTES) return;
      return { body, etag: value.layout.revision };
    },
  };
}
export type DriveHistoryLayout = ReturnType<typeof createDriveHistoryLayout>;
