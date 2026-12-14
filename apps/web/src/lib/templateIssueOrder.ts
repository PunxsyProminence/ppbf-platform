// The order a workout template's steps are issued in, and the step each sits inside. Pure, and safe
// to import from a client component: issuing (workoutTemplates.ts issueWorkoutTemplate), a plan made
// from a template (sessionScriptAuthoring.ts blocksFromTemplateSteps) and the template page's step
// list (app/coach/workout-templates/page.tsx) all read this one rule, so the coach reviews the steps
// in the order they will be issued (lane STEPWORDS-1, 3A-F6). Moved word for word from
// workoutTemplates.ts, which still re-exports both.

/**
 * The order a template's steps are issued in (lane W4-8, TL-ORD; App Overwatch
 * on #2201, comment 7170675682).
 *
 * An owner's item placed INSIDE another step carries that step's item id in
 * `details.within_item_id` (e.g. D-PK73-3's fresh technical check "at the end
 * of the warm-up", ordinal 5 inside ordinal 1). Its ordinal says nothing about
 * where it runs, so ordinal order alone would issue it after the cool-down.
 *
 *   - A nested step is issued straight after the step it sits inside, after
 *     that step's own nested steps, several under one step in ordinal order.
 *   - Every other step keeps its ordinal place.
 *   - A `within_item_id` that names no step of this template, the step itself,
 *     or a loop of steps inside each other is not followed: the step keeps its
 *     own ordinal place. No step is ever dropped or issued twice.
 *
 * Pure: the same items in, the same order out; the items are not changed.
 */
export function issueOrder<T extends { item_id: string; ordinal: number; details?: Record<string, unknown> | null }>(
  items: readonly T[],
): T[] {
  const byOrdinal = [...items].sort((a, b) => a.ordinal - b.ordinal);
  const parents = issueParents(byOrdinal);
  const inside = new Map<string, T[]>();
  const top: T[] = [];
  for (const item of byOrdinal) {
    const parent = parents.get(item.item_id) ?? null;
    if (parent === null) top.push(item);
    else inside.set(parent, [...(inside.get(parent) ?? []), item]);
  }
  const ordered: T[] = [];
  const place = (item: T) => {
    ordered.push(item);
    for (const child of inside.get(item.item_id) ?? []) place(child);
  };
  top.forEach(place);
  return ordered;
}

/**
 * The step each item sits inside, as issueOrder follows it: its
 * `details.within_item_id`, or null for a step that sits inside nothing and for
 * a link issueOrder does not follow (one naming no step of these items, the
 * step itself, or a loop). A session plan made from the template times its
 * nested steps by it (sessionScriptAuthoring.ts blocksFromTemplateSteps; lane
 * W4-8, TL-ORD-2), so the plan and the issue path read one rule.
 *
 * Pure: keyed by item_id; the items are not changed.
 */
export function issueParents<T extends { item_id: string; details?: Record<string, unknown> | null }>(
  items: readonly T[],
): Map<string, string | null> {
  const ids = new Set(items.map((item) => item.item_id));
  const named = (item: T): string | null => {
    const parent = item.details?.within_item_id;
    return typeof parent === 'string' && parent !== item.item_id && ids.has(parent) ? parent : null;
  };
  const parentById = new Map(items.map((item) => [item.item_id, named(item)]));
  // A parent is followed only when its chain of parents reaches a step that
  // sits inside nothing; a chain that comes back on itself is a loop.
  const followed = (itemId: string): string | null => {
    const parent = parentById.get(itemId) ?? null;
    const seen = new Set([itemId]);
    for (let at = parent; at !== null; at = parentById.get(at) ?? null) {
      if (seen.has(at)) return null;
      seen.add(at);
    }
    return parent;
  };
  return new Map(items.map((item) => [item.item_id, followed(item.item_id)]));
}
