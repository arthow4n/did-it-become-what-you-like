// Limit only the new transport. Older plain JSON files retain their existing path.
const maxJsonBytes = 128 * 1024 * 1024;
const maxFileBytes = maxJsonBytes + 1024 * 1024;

export class BackupFileError extends Error {}

export async function compressBackup(bytes: Uint8Array, signal?: AbortSignal) {
  if (bytes.length > maxJsonBytes) {
    throw new BackupFileError(
      "Backup exceeds 128 MiB. Export complete backup as plain JSON instead.",
    );
  }
  const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(
    new CompressionStream("gzip"),
    { signal },
  );
  const result = new Uint8Array(await new Response(stream).arrayBuffer());
  if (result.length > maxFileBytes) {
    throw new BackupFileError(
      "Compressed backup is too large. Export plain JSON instead.",
    );
  }
  return result;
}

export async function readBackupFile(file: File): Promise<string> {
  const magic = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (magic[0] !== 0x1f || magic[1] !== 0x8b) return file.text();
  if (file.size > maxFileBytes) {
    throw new BackupFileError(
      "Compressed file exceeds 129 MiB. Decompress it locally and choose the JSON file.",
    );
  }
  if (typeof DecompressionStream !== "function") {
    throw new BackupFileError(
      "This browser cannot open gzip. Decompress it locally and choose the JSON file.",
    );
  }
  try {
    return await decodeBackup(file, maxJsonBytes);
  } catch (error) {
    if (error instanceof BackupFileError) throw error;
    throw new BackupFileError(
      "Could not read the compressed backup. Check for damage or choose another copy.",
    );
  }
}

export async function decodeBackup(file: Blob, limit: number): Promise<string> {
  // Bound each input chunk too. A single highly compressible chunk can
  // otherwise expand substantially before the reader gets to check its size.
  let offset = 0;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      if (offset >= file.size) return controller.close();
      const chunk = await file.slice(offset, offset + 8192).arrayBuffer();
      offset += chunk.byteLength;
      controller.enqueue(new Uint8Array(chunk));
    },
  });
  const reader = source.pipeThrough(new DecompressionStream("gzip"))
    .getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parts: string[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        throw new BackupFileError(
          "Expanded backup exceeds 128 MiB. Decompress it locally and choose the JSON file.",
        );
      }
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
    return parts.join("");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
