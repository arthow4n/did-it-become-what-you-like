export const SUPPORTED_SCOPES = [
  "bookkeeping:read",
  "bookkeeping:write",
] as const;
export type McpScope = typeof SUPPORTED_SCOPES[number];
export const DEFAULT_SCOPE = SUPPORTED_SCOPES.join(" ");

// Only request handlers may choose an omission default. Persisted grants
// and explicit parameters must always be valid in their entirety.
export function parseScope(
  raw: unknown,
  ceiling = DEFAULT_SCOPE,
): string | null {
  if (typeof raw !== "string") return null;
  const tokens = new Set(raw.split(" "));
  const selected = SUPPORTED_SCOPES.filter((s) =>
    tokens.has(s) && ceiling.split(" ").includes(s)
  );
  return selected.length === tokens.size ? selected.join(" ") : null;
}
