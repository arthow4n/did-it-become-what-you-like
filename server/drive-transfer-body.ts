import { z } from "zod";
import { preservesHistory } from "../src/adapters/drive/transfer/history.ts";
import {
  applyRecipe,
  decodeBase64,
} from "../src/adapters/drive/transfer/delta.ts";
import {
  MAX_MEDIA_BYTES,
  MAX_PARTS,
  MAX_TRANSFER_BYTES,
  mediaHash,
  type Transfer,
} from "../src/adapters/drive/transfer/protocol.ts";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
  version: z.string().regex(/^[0-9]{1,24}$/),
}).strict();
const transfer = z.object({
  protocol: z.literal(1),
  session: digest,
  history: revision,
  projection: revision.optional(),
  generation: z.number().int().positive(),
  targetHash: digest,
  data: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("delta"),
      baseHash: digest,
      parts: z.array(
        z.union([
          z.string(),
          z.tuple([
            z.number().int().nonnegative(),
            z.number().int().positive(),
          ]),
        ]),
      ).min(1).max(MAX_PARTS),
    }).strict(),
    z.object({ kind: z.literal("gzip"), base64: z.string().min(1) }).strict(),
  ]),
}).strict();
async function readBytes(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
) {
  if (!stream) throw Error("Missing stream");
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes || chunks.length >= 8192) throw Error("Too large");
      chunks.push(value);
    }
    if (chunks.length === 1 && chunks[0].buffer instanceof ArrayBuffer) {
      return new Uint8Array(chunks[0].buffer, chunks[0].byteOffset, size);
    }
    const result = new Uint8Array(size);
    let offset = 0;
    for (const bytes of chunks) {
      result.set(bytes, offset);
      offset += bytes.length;
    }
    return result;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
const utf8 = (bytes: Uint8Array) =>
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
export function readDriveMedia(response: Response) {
  return readBytes(response.body, MAX_MEDIA_BYTES);
}
export async function readTransfer(req: Request): Promise<Transfer> {
  const size = Number(req.headers.get("content-length"));
  if (
    req.headers.get("content-type")?.split(";")[0].trim() !==
      "application/json" || size > MAX_TRANSFER_BYTES
  ) throw Error("Invalid request");
  const value = JSON.parse(utf8(await readBytes(req.body, MAX_TRANSFER_BYTES)));
  // Bound work before schema validation can expand large arrays into issues.
  if (
    value?.data?.kind === "delta" &&
    (!Array.isArray(value.data.parts) || value.data.parts.length > MAX_PARTS)
  ) throw Error("Invalid recipe");
  const parsed = transfer.parse(value);
  if (!parsed.projection && parsed.data.kind !== "delta") {
    throw Error("Invalid history");
  }
  return parsed;
}
async function inflate(base64: string) {
  const bytes = decodeBase64(base64);
  let offset = 0;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(offset, offset + 4096));
      offset += 4096;
    },
  });
  return readBytes(
    source.pipeThrough(new DecompressionStream("gzip")),
    MAX_MEDIA_BYTES,
  );
}
// The browser has already constructed its authoritative upload. Never serve
// a partial reconstruction or write on a mismatch.
export async function rebuildTransfer(
  input: Transfer,
  base?: Uint8Array<ArrayBuffer>,
) {
  const data = input.data;
  let bytes: Uint8Array<ArrayBuffer>;
  if (data.kind === "delta") {
    if (base === undefined || await mediaHash(base) !== data.baseHash) {
      throw Error("Base mismatch");
    }
    bytes = applyRecipe(base, data.parts);
  } else bytes = await inflate(data.base64);
  if (
    bytes.length > MAX_MEDIA_BYTES ||
    await mediaHash(bytes) !== input.targetHash
  ) throw Error("Output mismatch");
  if (input.projection) {
    const target = JSON.parse(utf8(bytes));
    if (
      target.type !== "mcp-read-snapshot" || target.schemaVersion !== 1 ||
      target.generation !== input.generation || !Array.isArray(target.expenses)
    ) throw Error("Invalid projection");
  } else if (
    base === undefined ||
    !preservesHistory(utf8(base), utf8(bytes), input.generation)
  ) throw Error("Invalid history");
  return bytes;
}
