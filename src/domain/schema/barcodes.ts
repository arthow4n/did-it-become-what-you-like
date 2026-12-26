import { z } from "zod";

export const MAX_BARCODES = 100;

function canonicalBarcode(code: string): string {
  if (!/^(?:\d{8}|\d{12,14})$/.test(code)) return code;
  const checkDigit = Number(code.at(-1));
  let sum = 0;
  for (let i = code.length - 2; i >= 0; i--) {
    sum += Number(code[i]) * ((code.length - i) % 2 === 0 ? 3 : 1);
  }
  return (10 - sum % 10) % 10 === checkDigit ? code.padStart(14, "0") : code;
}

/** Preserve opaque identifiers; only checksum-valid GTINs share a numeric alias. */
export const BarcodeSchema = z.string().trim().min(1).max(128)
  .refine(
    (value) =>
      [...value].every((character) => {
        const codePoint = character.charCodeAt(0);
        return codePoint >= 32 && codePoint !== 127;
      }),
    "Use a single printable barcode.",
  )
  .transform(canonicalBarcode);

/** Stable order for review; duplicates do not imply multiple quantities. */
export const BarcodesSchema = z.array(BarcodeSchema).max(1000)
  .transform((codes) => [...new Set(codes)])
  .refine(
    (codes) => codes.length <= MAX_BARCODES,
    "Use at most 100 distinct barcodes.",
  );
