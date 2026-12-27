// IndexedDB and synced snapshots enumerate records by key. Give each new
// line a sortable position as well as a unique suffix. Keep old IDs and
// references intact. Older receipts have no reliable source order.
export function receiptLinePrefix(position: number): string {
  return `receipt-line-n${String(position).padStart(6, "0")}`;
}

function positionOf(id: string): number {
  const match = /^receipt-line-n(\d{6})-/.exec(id);
  return match ? Number(match[1]) : -1;
}

export function nextReceiptLinePosition(lines: readonly { id: string }[]) {
  return lines.reduce(
    (next, line) => Math.max(next, positionOf(line.id) + 1),
    0,
  );
}

export function compareReceiptLines(
  left: { id: string },
  right: { id: string },
) {
  return positionOf(left.id) - positionOf(right.id);
}

export function receiptLineKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

export function newReceiptLineId(position: number, key = receiptLineKey()) {
  return `${receiptLinePrefix(position)}-${key}`;
}
