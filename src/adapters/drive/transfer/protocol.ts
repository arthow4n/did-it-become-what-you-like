// The Worker transports exact bytes. Only the PWA merges ledger data.
export const TRANSFER_PATH = "/api/drive-transfer";
export const HISTORY_NAME = "__did-it-become-what-you-like.sync.json";
export const PROJECTION_NAME =
  "__did-it-become-what-you-like.mcp-snapshot.json";
export const RETIREMENT_NAME = "__did-it-become-what-you-like.retirement.json";
export const MAX_MEDIA_BYTES = 5_000_000;
export const MAX_TRANSFER_BYTES = 192 * 1024;
export const MAX_PARTS = 512;
export type FileRevision = { id: string; version: string };
export type CopyPart = string | [offset: number, length: number];
export type Transfer = {
  protocol: 1;
  session: string;
  history: FileRevision;
  projection?: FileRevision;
  generation: number;
  targetHash: string;
  data: { kind: "delta"; baseHash: string; parts: CopyPart[] } | {
    kind: "gzip";
    base64: string;
  };
};
export async function mediaHash(bytes: Uint8Array<ArrayBuffer>) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
