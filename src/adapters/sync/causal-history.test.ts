import { expect, test } from "vitest";
import { ledgerFixture } from "../../test-support/sync-ledger.ts";
import { type PortableDataset } from "../../domain/index.ts";
import {
  type CausalDatasetPayload,
  compactCausalSnapshot,
  createDatasetChange,
  expandCausalSnapshot,
  mergeCausalSnapshots,
  readDriveRecoveryDataset,
} from "./causal.ts";

function fixture() {
  const { body, snapshot } = ledgerFixture(20, 3);
  const packed = JSON.parse(body).snapshot as {
    records: { id: string; type: string }[];
    dataset: number[];
    changes: { records: number[] }[];
  };
  return { packed, snapshot };
}

test("all historical datasets retain record identity, ancestry, and nested barcode metadata", () => {
  const { packed, snapshot } = fixture();
  const expanded = expandCausalSnapshot(packed);
  expect(expanded).toEqual(snapshot);
  expect(compactCausalSnapshot(expanded)).toEqual(packed);
  // Editing the current value cannot affect any earlier change.
  expanded.dataset.products[0].attributes!.size = 200;
  expanded.dataset.expenses[0].amount = "-123";
  expect(expanded.changes).toEqual(snapshot.changes);
  expect(packed).toEqual(fixture().packed);
});

test("sharing is confined to immutable records in one decoded history", () => {
  const { packed } = fixture();
  const read = () =>
    expandCausalSnapshot(packed).changes.map((change) =>
      (change.payload as unknown as CausalDatasetPayload).dataset
    );
  const [first, next] = read();
  expect(first.expenses[0]).toBe(next.expenses[0]);
  expect(Object.isFrozen(first)).toBe(true);
  expect(Object.isFrozen(first.products)).toBe(true);
  expect(Object.isFrozen(first.products[0].attributes)).toBe(true);
  expect(Object.isFrozen(packed.records[0])).toBe(false);
  expect(read()[0].expenses[0]).not.toBe(first.expenses[0]);
  const copy = structuredClone(first);
  copy.products[0].attributes!.size = 400;
  expect(next.products[0].attributes!.size).toBe(100);
});

test("unknown record types, repeated settings, and malformed indexes cannot be hidden in history", () => {
  const { packed } = fixture();
  const refs = packed.changes[0].records;
  const settings = refs.find((index) =>
    packed.records[index].type === "portable-settings"
  )!;
  const invalid = packed.records.push({ type: "unknown", id: "unused" }) - 1;
  for (const index of [settings, invalid, 0.1, -1, NaN, invalid + 1]) {
    refs.push(index);
    expect(() => expandCausalSnapshot(packed)).toThrow(
      expect.objectContaining({ code: "corrupt-data" }),
    );
    refs.pop();
  }
});

test.each([
  "project-market",
  "receipt-0",
  "observation-0",
  "category-uncategorized",
  "settings-portable",
])(
  "missing %s invalidates even a historical-only reference, but leaves recovery available",
  (id) => {
    const { packed, snapshot } = fixture();
    const first = packed.changes[0];
    first.records = first.records.filter((index) =>
      packed.records[index].id !== id
    );
    expect(() => expandCausalSnapshot(packed)).toThrow(
      expect.objectContaining({ code: "corrupt-data" }),
    );
    const recovered = readDriveRecoveryDataset(JSON.stringify({
      schemaVersion: 2,
      type: "causal-sync-envelope",
      snapshot: packed,
    }));
    expect(recovered.dataset).toEqual(snapshot.dataset);
  },
);

test("an invalid historical record or duplicate is rejected before syncing", () => {
  const { packed } = fixture();
  const refs = packed.changes[0].records;
  const expense = refs.findIndex((index) =>
    packed.records[index].id === "expense-1"
  );
  const original = refs[expense];
  refs[expense] = packed.records.length;
  packed.records.push(
    Object.assign({}, packed.records[original], { amount: "NaN" }),
  );
  expect(() => expandCausalSnapshot(packed)).toThrow(
    expect.objectContaining({ code: "corrupt-data" }),
  );
  refs[expense] = original;
  refs.push(original);
  expect(() => expandCausalSnapshot(packed)).toThrow(
    expect.objectContaining({ code: "corrupt-data" }),
  );
});

test("repacking validates mutable change data even if it has the same ID as a known revision", () => {
  const { packed } = fixture();
  const clone = structuredClone(expandCausalSnapshot(packed));
  const history = clone.changes[0].payload as unknown as CausalDatasetPayload;
  history.dataset.expenses[0].amount = "not-money";
  expect(() => compactCausalSnapshot(clone)).toThrow(
    expect.objectContaining({ code: "corrupt-data" }),
  );
});

test("independent changes and multiple disputed fields keep the same candidates in either direction", () => {
  const { packed } = fixture();
  const base = expandCausalSnapshot(packed);
  function branch(id: string, edit: (dataset: PortableDataset) => void) {
    const dataset = structuredClone(base.dataset);
    edit(dataset);
    const change = createDatasetChange({
      id,
      actorId: id,
      sequence: 1,
      parents: base.heads,
      dataset,
    });
    return {
      ...base,
      heads: [id],
      changes: [...base.changes, change],
      dataset,
    };
  }
  const a = branch("a", (dataset) => {
    dataset.expenses[1].amount = "-5";
    dataset.expenses[2].description = "Local label";
    dataset.products[0].name = "First";
    dataset.barcodeObservations[0].note = "Shop A";
  });
  const b = branch("b", (dataset) => {
    dataset.expenses[1].amount = "-10";
    dataset.expenses[2].amount = "-25";
    dataset.products[0].name = "Second";
    dataset.barcodeObservations[0].note = "Shop B";
  });
  for (const [current, incoming] of [[a, b], [b, a]]) {
    const { snapshot, conflicts } = mergeCausalSnapshots(current, incoming);
    expect(snapshot.dataset.expenses.find((e) => e.id === "expense-2"))
      .toMatchObject({
        description: "Local label",
        amount: "-25",
      });
    expect(
      conflicts.map((
        c,
      ) => [c.recordId, [c.local, c.remote].sort(), c.relatedChangeIds]),
    ).toEqual([
      ["expense-1", ["-10", "-5"], ["a", "b"]],
      ["observation-0", ["Shop A", "Shop B"], ["a", "b"]],
      ["product-soap", ["First", "Second"], ["a", "b"]],
    ]);
    expect(snapshot.heads).toEqual(["a", "b"]);
    expect(mergeCausalSnapshots(snapshot, incoming).appliedChangeIds).toEqual(
      [],
    );
  }
});
