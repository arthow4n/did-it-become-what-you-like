import { MAX_TRANSFER_BYTES } from "./protocol.ts";
// Recognize only our compact serialization. The PWA still validates the
// complete source and computes the digest of the intended result.
const HEADS = ",\"heads\":[";
export const RECORDS = "],\"records\":[";
export const CHANGES = "],\"changes\":[";
const DATASET = "],\"dataset\":[";
export function historySections(body: string, generation: number) {
  const opening = [
    "{\"schemaVersion\":2,\"type\":\"causal-sync-envelope\"",
    "{\"type\":\"causal-sync-envelope\",\"schemaVersion\":2",
  ]
    .map((start) =>
      start + ",\"snapshot\":{\"generation\":" + generation + HEADS
    )
    .find((start) => body.startsWith(start));
  if (!opening || !body.endsWith("]}}")) return;
  const records = body.indexOf(RECORDS, opening.length);
  const changes = body.indexOf(CHANGES, records + RECORDS.length);
  const dataset = body.indexOf(DATASET, changes + CHANGES.length);
  if (
    records === -1 || changes === -1 || dataset === -1 ||
    body.lastIndexOf(CHANGES) !== changes ||
    body.lastIndexOf(DATASET) !== dataset
  ) return;
  return {
    heads: body.slice(opening.length, records),
    records: body.slice(records + RECORDS.length, changes),
    changes: body.slice(changes + CHANGES.length, dataset),
    dataset: body.slice(dataset + DATASET.length, -3),
  };
}
function additions(previous: string, current: string) {
  if (!previous) return current;
  if (previous === current) return "";
  if (!current.startsWith(previous) || current[previous.length] !== ",") {
    throw Error("History was rewritten");
  }
  const suffix = current.slice(previous.length + 1);
  if (!suffix.trim()) throw Error("Incomplete history");
  return suffix;
}
function list(contents: string): unknown[] {
  return JSON.parse("[" + contents + "]");
}
function indexes(values: unknown) {
  return Array.isArray(values) &&
    values.every((value) => Number.isSafeInteger(value) && value >= 0);
}
// Require byte-for-byte preservation of every historical record and change.
// Only parse the new portions on the Worker.
export function preservesHistory(
  base: string,
  target: string,
  generation: number,
) {
  const before = historySections(base, generation),
    after = historySections(target, generation);
  if (!before || !after) return false;
  try {
    const records = additions(before.records, after.records);
    const changes = additions(before.changes, after.changes);
    if (
      after.heads.length + after.dataset.length + records.length +
          changes.length > MAX_TRANSFER_BYTES
    ) return false;
    const heads = list(after.heads), appended = list(changes);
    return heads.length > 0 && heads.every((id) => typeof id === "string") &&
      indexes(list(after.dataset)) &&
      list(records).every((record) =>
        record !== null && typeof record === "object" && "id" in record &&
        typeof record.id === "string"
      ) && appended.length > 0 && appended.every((item) => {
        if (!item || typeof item !== "object") return false;
        const change = item as Record<string, unknown>;
        return typeof change.id === "string" &&
          typeof change.actorId === "string" &&
          typeof change.sequence === "number" &&
          Number.isSafeInteger(change.sequence) && change.sequence > 0 &&
          Array.isArray(change.parents) && change.parents.every((id) =>
            typeof id === "string"
          ) && indexes(change.records);
      });
  } catch {
    return false;
  }
}
