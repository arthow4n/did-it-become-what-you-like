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
