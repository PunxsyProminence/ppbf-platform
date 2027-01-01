import { type RefObject, useEffect, useRef } from 'react';

import { nothingHoldsFocus } from '@/src/lib/showOlderFocus';

/**
 * A row that was pressed keeps its place in its list until the list is asked for afresh (another filter, tab or order, or
 * Refresh). Once it is answered it may leave the list, or sort elsewhere, and the row after it would come up under a
 * finger that is already coming down again.
 */
export interface Held<T> { readonly row: T; /** The rows on screen as it was pressed, by id. */ readonly order: readonly string[] }
export interface Laid<T> { readonly id: string; readonly row: T; /** No longer in the list as it was last read. */ readonly gone: boolean }

/** The list as it stands on the page: as read, with every held row where it was pressed. A held row that is gone stays only while `stays` says there is something to say on it. */
export function inPlace<T>(rows: readonly T[], idOf: (row: T) => string, held: Record<string, Held<T>>, stays: (id: string) => boolean): Laid<T>[] {
  const laid = rows.map((row) => ({ id: idOf(row), row, gone: false }));
  const pressed = Object.entries(held)
    .filter(([id]) => stays(id) || laid.some((one) => one.id === id))
    .sort(([a, { order: one }], [b, { order: two }]) => one.indexOf(a) - two.indexOf(b));
  const out = laid.filter((one) => held[one.id] === undefined);
  for (const [id, { row, order }] of pressed) {
    const at = order.indexOf(id);
    const find = (near: string) => out.findIndex((one) => one.id === near);
    const before = order.slice(0, at).reverse().find((near) => find(near) >= 0);
    const after = order.slice(at + 1).find((near) => find(near) >= 0);
    const place = before !== undefined ? find(before) + 1 : after !== undefined ? find(after) : out.length;
    out.splice(place, 0, laid.find((one) => one.id === id) ?? { id, row, gone: true });
  }
  return out;
}

/** An answered row has no buttons. A keyboard that was on one of them is left on the row (`data-row-key`), not thrown to the top of the page. */
export function useKeyboardOnRow(list: RefObject<HTMLElement | null>, answered: readonly string[]): void {
  const now = answered.join('\n');
  const before = useRef('');
  useEffect(() => {
    const fresh = now.split('\n').filter((id) => id !== '' && !before.current.split('\n').includes(id));
    before.current = now;
    if (fresh.length === 0 || !nothingHoldsFocus()) return;
    [...(list.current?.querySelectorAll<HTMLElement>('[data-row-key]') ?? [])].find((row) => row.dataset.rowKey === fresh[0])?.focus({ preventScroll: true });
  }, [list, now]);
}
