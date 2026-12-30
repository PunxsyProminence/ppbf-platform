'use client';

import { useCallback, useEffect, useReducer, useRef } from 'react';

import { bringIntoSight } from '../capture/useWordInSight';

/**
 * WHERE A PRESS WAS MADE ON THE MARKING BENCH, so that what the server says about it can stand there. The page is long:
 * the clip, what was seen, the points of a moment, the form and the sealing each fill a screen, and a refusal at the head
 * of the page is out of sight of every one of them.
 *
 * `top` is the study and the clip being opened; `clip` a press on the picture; `pass` this reading as a whole; `event:` and
 * `points:` one event, by its id; `row:` one body point, by its moment and its code; `moment:` the rest of that moment;
 * `form:` the event being written, by which form it is; `seal` the submitting.
 */
export type Place = 'top' | 'clip' | 'pass' | 'form' | 'seal' | `${'event' | 'points' | 'moment' | 'row' | 'form'}:${string}`;
/** `notKnown`: no answer came to what was asked, so it was neither done nor refused as far as anybody can tell. */
export interface Word { readonly text: string; readonly at: Place; readonly notKnown?: boolean }

const NOTHING: Word = { text: '', at: 'top' };

/**
 * The page's one refusal and one notice, as they always were, each with the place it is about. A press says where it is
 * made (`from`) before it asks for anything. A word keeps the place it was said for: a notice from before does not walk
 * over to the next press, and an answer that comes after another clip was picked stands at the head of the page.
 */
export function useSaid() {
  const pressed = useRef<Place>('top');
  const moved = useRef(false);
  const [refusal, sayRefusal] = useReducer((_: Word, next: Word) => next, NOTHING);
  const [notice, sayNotice] = useReducer((_: Word, next: Word) => next, NOTHING);
  const setRefusal = useCallback((text: string) => sayRefusal({ text, at: pressed.current }), []);
  const sayNotKnown = useCallback((text: string) => sayRefusal({ text, at: pressed.current, notKnown: true }), []);
  const setNotice = useCallback((text: string) => sayNotice({ text, at: pressed.current }), []);
  const from = useCallback((place: Place) => { pressed.current = place; moved.current = false; }, []);
  /** Whether the person is still where they pressed: no wheel, finger, key or press since. */
  const stayed = useCallback(() => !moved.current, []);
  useEffect(() => {
    const on = () => { moved.current = true; };
    const signs = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    for (const sign of signs) window.addEventListener(sign, on, { capture: true, passive: true });
    return () => { for (const sign of signs) window.removeEventListener(sign, on, { capture: true }); };
  }, []);
  return { refusal, setRefusal, sayNotKnown, notice, setNotice, from, stayed };
}

/** The words themselves: the same two notices the page has always drawn. */
export function Said({ refusal, notKnown = false, notice, stayed, className }: { readonly refusal: string; readonly notKnown?: boolean; readonly notice: string; readonly stayed: () => boolean; readonly className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if ((refusal || notice) && stayed()) bringIntoSight(box.current);
  }, [refusal, notice, stayed]);
  if (!refusal && !notice) return null;
  return (
    <div ref={box} className={className}>
      {refusal ? (
        <div className="alert alert--warning" role="alert">
          <div className="alert-body">
            <p className="alert-title">{notKnown ? 'Attention' : 'Refused'}</p>
            <p className="t-body">{refusal}</p>
          </div>
        </div>
      ) : null}
      {notice ? (
        <div className="alert alert--info" role="status">
          <div className="alert-body">
            <p className="t-body">{notice}</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
