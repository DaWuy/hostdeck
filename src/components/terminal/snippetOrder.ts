// my-edition: pure ordering helpers for the snippet rail (no React, unit-testable).

/** Items with a saved position first (in that order), new ones appended in their original order. */
export function applyOrder<T extends { id: string }>(items: T[], order: string[]): T[] {
  const pos = new Map(order.map((id, i) => [id, i] as const));
  const known = items.filter((it) => pos.has(it.id));
  known.sort((a, b) => (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0));
  return [...known, ...items.filter((it) => !pos.has(it.id))];
}

/** Moves the element at `from` to index `to` (both positions in the final list). */
export function arrayMove<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length) return list;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, item);
  return next;
}

/** Index a dragged row would land on after moving `dy` px, rows `step` px apart. */
export function dragTargetIndex(from: number, dy: number, step: number, count: number): number {
  if (step <= 0 || count <= 0) return from;
  return Math.max(0, Math.min(count - 1, from + Math.round(dy / step)));
}

/** Vertical shift for a non-dragged row while the dragged one hovers over `target`. */
export function shiftFor(index: number, from: number, target: number, step: number): number {
  if (index > from && index <= target) return -step;
  if (index < from && index >= target) return step;
  return 0;
}
