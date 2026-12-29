import {
  canonicalizeDataset,
  type PortableDataset,
  type StableId,
} from "../../domain/index.ts";
import type { CausalSnapshot, IdPort } from "../ports/index.ts";
import { createDatasetChange, datasetFingerprint } from "./causal.ts";

/** Backup and exchange must agree on when an offline edit needs a new revision. */
export function appendLocalChange(
  snapshot: CausalSnapshot,
  dataset: PortableDataset,
  { deviceId, ids }: {
    readonly deviceId: StableId;
    readonly ids: Pick<IdPort, "next">;
  },
): CausalSnapshot {
  // IndexedDB and Drive can return different record orders. Most values have
  // already been normalized by the same schemas. Retain the canonical export
  // comparison for differences such as reordered keys in an extension field.
  if (
    JSON.stringify(canonicalizeDataset(snapshot.dataset)) ===
      JSON.stringify(canonicalizeDataset(dataset)) ||
    datasetFingerprint(snapshot.dataset) === datasetFingerprint(dataset)
  ) return snapshot;
  const sequence = snapshot.changes.reduce(
    (maximum, change) =>
      change.actorId === deviceId
        ? Math.max(maximum, change.sequence)
        : maximum,
    0,
  ) + 1;
  const change = createDatasetChange({
    id: ids.next("change"),
    actorId: deviceId,
    sequence,
    parents: snapshot.heads,
    dataset,
  });
  return {
    generation: snapshot.generation,
    heads: [change.id],
    // Match merge order immediately, so pulling a known history won't
    // rewrite the metadata solely to move the new change into place.
    changes: [...snapshot.changes, change].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    ),
    dataset: structuredClone(dataset),
  };
}
