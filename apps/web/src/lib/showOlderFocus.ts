'use client';

/*
 * What the "Show older" buttons share (SHOWOLDER-1).
 *
 * A button that is `disabled` while its read runs loses focus in a browser, and the reader is
 * thrown to the top of the page. So the button stays enabled and says `aria-disabled`, and the
 * handler itself refuses a second press while a read is out. The refusal is a ref, not state:
 * two quick presses arrive before React renders.
 */
import { useCallback, useEffect, useState } from 'react';

/** One read that is out, and what it is for (a filter, an athlete). */
export interface OlderRead {
  readonly scope: string;
}
export interface OlderGuard {
  current: OlderRead | null;
}

/**
 * Starts a read for `scope`. Returns null, and sends nothing, when a read for the same scope is
 * already out. A read for another scope (the filter changed, another athlete was picked) starts
 * at once and takes the place of the old one.
 */
export function beginOlderRead(guard: OlderGuard, scope: string): OlderRead | null {
  if (guard.current && guard.current.scope === scope) return null;
  const read: OlderRead = { scope };
  guard.current = read;
  return read;
}

/** Ends a read. Only the read that is still the guard's own is cleared; a newer one is left out. */
export function endOlderRead(guard: OlderGuard, read: OlderRead): void {
  if (guard.current === read) guard.current = null;
}

/** True when nothing holds focus: the page body, or nothing. A field someone is typing in does. */
export function nothingHoldsFocus(): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  return active === null || active === document.body;
}

/** The direct child of `list` marked `data-row-key={key}`, or null. */
export function findAddedRow(list: Element | null | undefined, key: string | null | undefined): HTMLElement | null {
  if (!list || key === null || key === undefined) return null;
  const row = Array.from(list.children).find((child) => child.getAttribute('data-row-key') === key);
  return row instanceof HTMLElement ? row : null;
}

/**
 * Returns `ask(find)`. Call it in the same batch as the state that adds the last rows, only when
 * the person's own read said there is nothing older. After that render `find()` is asked for the
 * element to focus (the first row added, else the list's heading); it is focused without scrolling,
 * and only if nothing else holds focus. A re-read, or a page that was dropped, never calls it.
 */
export function useFocusAfterOlder(): (find: () => HTMLElement | null) => void {
  const [wanted, setWanted] = useState<{ find: () => HTMLElement | null } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const element = wanted.find();
    if (element && nothingHoldsFocus()) element.focus({ preventScroll: true });
  }, [wanted]);
  return useCallback((find) => setWanted({ find }), []);
}
