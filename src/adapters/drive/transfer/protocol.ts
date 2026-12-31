export const HISTORY_NAME = "__did-it-become-what-you-like.sync.json";
export const PROJECTION_NAME =
  "__did-it-become-what-you-like.mcp-snapshot.json";
export const RETIREMENT_NAME = "__did-it-become-what-you-like.retirement.json";
export const MAX_MEDIA_BYTES = 5_000_000;
export const MAX_TRANSFER_BYTES = 192 * 1024;
export async function mediaHash(bytes: Uint8Array<ArrayBuffer>) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
