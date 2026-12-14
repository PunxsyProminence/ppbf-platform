/**
 * @jest-environment jsdom
 */

/* SHOWOLDER-1: what the nine "Show older" buttons share. */

import { act, render } from '@testing-library/react';

import { beginOlderRead, endOlderRead, findAddedRow, nothingHoldsFocus, useFocusAfterOlder, type OlderGuard } from '@/src/lib/showOlderFocus';

describe('the read guard', () => {
  it('refuses a second read for the same scope and starts a read for another', () => {
    const guard: OlderGuard = { current: null };
    const first = beginOlderRead(guard, 'A');
    expect(first).not.toBeNull();
    expect(beginOlderRead(guard, 'A')).toBeNull();
    const other = beginOlderRead(guard, 'B');
    expect(other).not.toBeNull();
    // The old read ending clears only its own: B's stays.
    endOlderRead(guard, first!);
    expect(guard.current).toBe(other);
    expect(beginOlderRead(guard, 'B')).toBeNull();
    endOlderRead(guard, other!);
    expect(guard.current).toBeNull();
    expect(beginOlderRead(guard, 'B')).not.toBeNull();
  });
});

describe('focus', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('is free only when the body or nothing holds it', () => {
    expect(nothingHoldsFocus()).toBe(true);
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    expect(nothingHoldsFocus()).toBe(false);
  });

  it('finds an added row by its key among the list children only', () => {
    const ul = document.createElement('ul');
    ul.innerHTML = '<li data-row-key="a"></li><li data-row-key="b"><span data-row-key="c"></span></li>';
    expect(findAddedRow(ul, 'b')).toBe(ul.children[1]);
    expect(findAddedRow(ul, 'c')).toBeNull();
    expect(findAddedRow(ul, null)).toBeNull();
    expect(findAddedRow(null, 'a')).toBeNull();
  });

  it('focuses the found element without scrolling, once, and not when a field holds focus', () => {
    let ask!: (find: () => HTMLElement | null) => void;
    function Probe() { ask = useFocusAfterOlder(); return null; }
    render(<Probe />);
    const target = document.createElement('li');
    target.tabIndex = -1;
    const spy = jest.spyOn(target, 'focus');
    document.body.appendChild(target);
    act(() => ask(() => target));
    expect(spy).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement).toBe(target);

    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    const other = document.createElement('li');
    other.tabIndex = -1;
    document.body.appendChild(other);
    act(() => ask(() => other));
    expect(document.activeElement).toBe(field);
  });
});
