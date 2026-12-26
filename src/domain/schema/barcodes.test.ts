import { describe, expect, it } from "vitest";
import { BarcodesSchema } from "./barcodes.ts";

describe("portable barcode identifiers", () => {
  it("deduplicates equivalent GTINs without discarding opaque leading zeroes", () => {
    expect(BarcodesSchema.parse([
      " 036000291452 ",
      "0036000291452",
      "00036000291452",
      "0000123",
      "SKU-A",
      "sku-a",
      "0000123",
    ])).toEqual(["00036000291452", "0000123", "SKU-A", "sku-a"]);
  });

  it("rejects empty or multiline values and oversized distinct lists", () => {
    expect(BarcodesSchema.safeParse(["\t"]).success).toBe(false);
    expect(BarcodesSchema.safeParse(["A\nB"]).success).toBe(false);
    expect(
      BarcodesSchema.safeParse(
        Array.from({ length: 101 }, (_, index) => "SKU-" + index),
      ).success,
    ).toBe(false);
    expect(BarcodesSchema.parse(Array(101).fill("same"))).toEqual(["same"]);
  });
});
