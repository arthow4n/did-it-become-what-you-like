import { expect, test } from "vitest";
import { ledgerFixture } from "../../test-support/sync-ledger.ts";
import { type PortableDataset } from "../../domain/index.ts";
import {
  type CausalDatasetPayload,
  compactCausalSnapshot,
  createDatasetChange,
  expandCausalSnapshot,
  initialCausalSnapshot,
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
  // Another file can use the same record slots and change IDs for
  // different values. No validated value may cross that decode boundary.
  const row = packed.records.find((record) => record.id === "expense-1")!;
  Object.assign(row, { amount: "-800" });
  const other = read()[0];
  expect(other.expenses[0]).not.toBe(first.expenses[0]);
  expect(other.expenses[1].amount).toBe("-800");
  expect(first.expenses[1].amount).toBe("-11.25");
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

function newPhone(id = "device-phone") {
  const snapshot = initialCausalSnapshot();
  const stamp = "2026-12-01T10:00:00Z";
  snapshot.dataset.devices.push({
    type: "device",
    schemaVersion: 1,
    id,
    label: "Phone",
    createdAt: stamp,
    lastSeenAt: stamp,
  });
  const change = createDatasetChange({
    id: "phone-change",
    actorId: id,
    sequence: 1,
    parents: [],
    dataset: snapshot.dataset,
  });
  return { ...snapshot, heads: [change.id], changes: [change] };
}

test("initial pull of a validated chain agrees with full replay, including deletions, settings and a new phone", () => {
  const { snapshot } = fixture();
  snapshot.changes.reverse();
  const tip =
    (snapshot.changes[0].payload as unknown as CausalDatasetPayload).dataset;
  tip.settings.expenseDayBoundary = "05:00";
  tip.expenses = tip.expenses.filter((e) => e.id !== "expense-1");
  // The untrusted envelope may disagree with the actual change history.
  const incoming = expandCausalSnapshot(compactCausalSnapshot(snapshot));
  for (const phone of [initialCausalSnapshot(), newPhone()]) {
    const replay = mergeCausalSnapshots(phone, structuredClone(incoming));
    const result = mergeCausalSnapshots(phone, incoming);
    expect(result).toEqual(replay);
    expect(result.snapshot.dataset.settings.expenseDayBoundary).toBe("05:00");
    expect(result.snapshot.dataset.devices).toEqual(phone.dataset.devices);
    expect(result.snapshot.dataset.expenses.some((e) => e.id === "expense-1"))
      .toBe(false);
    expect(result.appliedChangeIds).toHaveLength(3);
    expect(result.conflicts).toEqual([]);
  }
});

test("initial pull replays a shared device row deleted before the tip", () => {
  const phone = newPhone();
  const { snapshot } = fixture();
  const first =
    (snapshot.changes[0].payload as unknown as CausalDatasetPayload).dataset;
  first.devices.push({ ...phone.dataset.devices[0] });
  const incoming = expandCausalSnapshot(compactCausalSnapshot(snapshot));
  const result = mergeCausalSnapshots(phone, incoming);
  expect(result).toEqual(
    mergeCausalSnapshots(phone, structuredClone(incoming)),
  );
  expect(result.snapshot.dataset.devices).toEqual([]);
});

test("an early global ID collision cannot be concealed by a later deletion", () => {
  const phone = newPhone("expense-1");
  const { snapshot } = fixture();
  for (const change of snapshot.changes.slice(1)) {
    const { dataset } = change.payload as unknown as CausalDatasetPayload;
    dataset.expenses = dataset.expenses.filter((e) => e.id !== "expense-1");
  }
  const incoming = expandCausalSnapshot(compactCausalSnapshot(snapshot));
  expect(() => mergeCausalSnapshots(phone, incoming)).toThrow(
    expect.objectContaining({ code: "corrupt-data" }),
  );
});

test("independent roots, forks and unresolved parents take normal merge paths at first load", () => {
  for (const parents of [[], ["change-seed-000001"], ["not-in-this-packet"]]) {
    const { packed } = fixture();
    Object.assign(packed.changes[2], { parents });
    const incoming = expandCausalSnapshot(packed);
    const phone = newPhone();
    expect(mergeCausalSnapshots(phone, incoming)).toEqual(
      mergeCausalSnapshots(phone, structuredClone(incoming)),
    );
  }
});

test.each(
  [
    [false, "b"],
    [true, "a"],
  ] as const,
)(
  "concurrent additions retain the original Automerge map winner with an earlier edit = %s",
  (earlierEdit, expected) => {
    const { snapshot } = ledgerFixture(3, 2);
    const add = (actor: string) => {
      const dataset = structuredClone(snapshot.dataset);
      if (actor === "a" && earlierEdit) {
        dataset.categories[1].description =
          "a much longer description in another row";
      }
      dataset.expenses.push({
        ...dataset.expenses[1],
        id: "same-id",
        description: actor,
      });
      const change = createDatasetChange({
        id: actor,
        actorId: actor,
        sequence: 1,
        parents: snapshot.heads,
        dataset,
      });
      return {
        ...snapshot,
        heads: [actor],
        changes: [...snapshot.changes, change],
        dataset,
      };
    };
    const result = mergeCausalSnapshots(add("a"), add("b"));
    const value = result.snapshot.dataset.expenses.find((e) =>
      e.id === "same-id"
    );
    expect(value?.description).toBe(expected);
    expect(result.conflicts).toEqual([]);
  },
);
