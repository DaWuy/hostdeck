// my-edition: pure ordering helpers for the snippet rail (no React, unit-testable).

/** Items with a saved position first (in that order), new ones appended in their original order. */
export function applyOrder<T extends { id: string }>(items: T[], order: string[]): T[] {
  const pos = new Map(order.map((id, i) => [id, i] as const));
  const known = items.filter((it) => pos.has(it.id));
  known.sort((a, b) => (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0));
  return [...known, ...items.filter((it) => !pos.has(it.id))];
}

/** Moves `id` so it lands at insertion slot `target` (0..ids.length, counted before removal). */
export function moveId(ids: string[], id: string, target: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return ids;
  const next = ids.filter((x) => x !== id);
  const to = Math.max(0, Math.min(next.length, target > from ? target - 1 : target));
  next.splice(to, 0, id);
  return next;
}
