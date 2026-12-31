import type { TransferPreference } from "../../ports/drive.ts";
import type { LocalPort } from "../../ports/local.ts";
import type { JsonValue } from "../../ports/common.ts";
const KEY = "drive:smaller-uploads";
// No export or synchronization. Re-read so another tab can revoke consent.
export function transferPreference(
  local: LocalPort,
  accountId: string,
  server: string,
): TransferPreference {
  const matches = (value: JsonValue | undefined) =>
    value !== null && typeof value === "object" && !Array.isArray(value) &&
    value.version === 1 && value.accountId === accountId &&
    value.server === server;
  return {
    server,
    accountId,
    enabled: () =>
      local.transaction(
        "readonly",
        async (tx) => matches(await tx.get("settings", KEY)),
      ),
    setEnabled: (enabled) =>
      local.transaction("readwrite", async (tx) => {
        if (enabled) {
          await tx.put("settings", KEY, { version: 1, accountId, server });
        } else if (matches(await tx.get("settings", KEY))) {
          await tx.delete("settings", KEY);
        }
      }),
  };
}
