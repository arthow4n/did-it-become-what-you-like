import type { DriveFile, DriveWriteRequest } from "../../ports/drive.ts";
import { adapterError } from "../../ports/errors.ts";
import { preservesHistory } from "./history.ts";
import { copyRecipe, encodeBase64 } from "./delta.ts";
import {
  HISTORY_NAME,
  MAX_MEDIA_BYTES,
  MAX_TRANSFER_BYTES,
  mediaHash,
  PROJECTION_NAME,
  type Transfer,
  TRANSFER_PATH,
} from "./protocol.ts";
export type TransferServer = { server: string; fetcher: typeof fetch };
export function transferServer(
  raw: string,
  fetcher: typeof fetch,
): TransferServer | undefined {
  try {
    const url = new URL(raw);
    const loopback = url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (!loopback && url.protocol !== "https:") || url.username ||
      url.password || url.search || url.hash
    ) return;
    return { server: url.href.replace(/\/+$/, ""), fetcher };
  } catch {
    return;
  }
}
async function compressedProjection(bytes: Uint8Array<ArrayBuffer>) {
  if (typeof CompressionStream !== "function") return;
  const compressed = new Uint8Array(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer(),
  );
  if (compressed.length * 4 / 3 >= MAX_TRANSFER_BYTES) return;
  return { kind: "gzip" as const, base64: encodeBase64(compressed) };
}
type Revision = Pick<DriveFile, "id" | "etag">;
const revision = (file: Revision) => ({ id: file.id, version: file.etag });
export async function planTransfer(
  request: DriveWriteRequest,
  destination: Revision,
  cached: ReadonlyMap<string, DriveFile>,
  session: string,
) {
  const history = cached.get(HISTORY_NAME);
  const projection = request.name === PROJECTION_NAME;
  const generation = request.transferGeneration;
  if (
    !history || !generation || (!projection && request.name !== HISTORY_NAME) ||
    request.body.length < 16384 || request.body.length > MAX_MEDIA_BYTES ||
    !globalThis.crypto?.subtle
  ) return;
  if (projection) {
    // Bind the derived copy to this account's observed history.
    const envelope = JSON.parse(history.body);
    if (envelope?.snapshot?.generation !== generation) {
      throw adapterError("conflict", "drive.transfer");
    }
  }
  if (
    !projection && !preservesHistory(history.body, request.body, generation)
  ) return;
  const encoder = new TextEncoder(), target = encoder.encode(request.body);
  if (target.length > MAX_MEDIA_BYTES) return;
  const base = cached.get(request.name);
  let data: Transfer["data"] | undefined;
  if (
    base?.id === destination.id && base.etag === destination.etag &&
    base.body.length <= MAX_MEDIA_BYTES
  ) {
    const bytes = encoder.encode(base.body);
    const parts = bytes.length <= MAX_MEDIA_BYTES
      ? copyRecipe(bytes, target)
      : undefined;
    if (parts) {
      data = { kind: "delta", baseHash: await mediaHash(bytes), parts };
    }
  }
  // A cold projection has only a fingerprint. Avoid downloading an entire
  // remote copy to the phone in order to build an upload.
  if (!data && projection) data = await compressedProjection(target);
  if (!data) return;
  const value: Transfer = {
    protocol: 1,
    session,
    history: revision(history),
    ...(projection ? { projection: revision(destination) } : {}),
    generation,
    targetHash: await mediaHash(target),
    data,
  };
  const body = JSON.stringify(value), size = encoder.encode(body).length;
  if (size > MAX_TRANSFER_BYTES || size >= target.length / 2) return;
  return { body, targetHash: value.targetHash };
}
export async function sendTransfer(
  server: TransferServer,
  plan: NonNullable<Awaited<ReturnType<typeof planTransfer>>>,
  signal?: AbortSignal,
) {
  const { fetcher } = server;
  const response = await fetcher(server.server + TRANSFER_PATH, {
    method: "POST",
    credentials: "include",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: plan.body,
    signal,
  });
  if (response.status === 410) throw adapterError("retired", "drive.transfer");
  if (!response.ok) throw { status: response.status };
  const result = await response.json<{ sha256Checksum?: string }>();
  if (result?.sha256Checksum !== plan.targetHash) {
    throw adapterError("invalid-output", "drive.transfer");
  }
  return result;
}
