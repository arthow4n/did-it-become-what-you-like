import { z } from "zod";
import { CanonicalDecimalSchema } from "../src/domain/schema/index.ts";

// Accept common printed and dictated decimals at the MCP boundary only.
// Ambiguous thousands separators and mixed punctuation need a second look.
export const EntryDecimal = z.string().trim().transform((raw) => {
  const value = raw.replace(/^−/, "-").replace(/^\+(?=\d)/, "");
  return /^-?(?:\d+,\d{1,2}|0,\d+)$/.test(value)
    ? value.replace(",", ".")
    : value;
}).pipe(CanonicalDecimalSchema);

export function normalize(text?: string) {
  return (text ?? "").normalize("NFKD").toLowerCase()
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
}
