'use client';

import { useSyncExternalStore } from 'react';

import {
  checkedOnPage,
  dismissFailedSaves,
  emptySaveQueueState,
  readSaveQueue,
  subscribeSaveQueue,
} from '@/src/lib/saveQueue';

/*
 * What a page that keeps saves says about them (W4 item 7; src/lib/saveQueue.ts):
 *   - the saves still waiting to go through (a polite live region, mounted always so the first
 *     line is announced);
 *   - the saves the server refused, with the screen's own words for why (an alert), and apart from
 *     them, under their own heading, the saves whose resend was refused when whether an earlier send
 *     landed could not be checked: never said to be not saved (Overwatch condition 2 on #2158);
 *   - after the queue dropped saves, how many were never sent and, apart, how many were sent with
 *     no answer (they may have been saved), with no names, and only to the person who made them
 *     (the queue decides that);
 *   - while the page checks again who is signed in, only how many saves it holds, with no names.
 * Nothing of a dropped save is shown to the next person on a shared tablet. A refused save is a
 * save failure, not a safety or governance refusal, so OK clears it. No colour carries the state;
 * the words do. Words PROPOSED (UI not tied down, OD-2026-10-02-004). Floor sizes (design-system
 * README, rule 5): --t-md text on the lines; the OK button is .btn--kiosk, --tap tall, with --t-md
 * text on a kiosk surface (the coach floor pages are one) and 19px off one, the sheet's own
 * 0.1px gap (ppbf-foundation.css, the .btn--kiosk note).
 */

const LINE =
  'rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]';

export const WAITING_WORDS = 'Not saved yet. This page keeps sending these while it stays open:';
export const WAITING_COST = 'Closing this page, or signing out, loses them.';
export const FAILED_WORDS = 'Not saved:';
export const UNKNOWN_WORDS = 'Not known whether these were saved. Check before doing them again:';
// Saves that went through after the screen that made them had gone, with something still to check
// (onSaved's words): never under "Not saved".
export const SAVED_CHECK_WORDS = 'Saved, with something to check:';
// The count holds saves still waiting and every failed one, those whose outcome is not known too: it
// never says "Not saved" (condition 2).
export function checkingWords(count: number): string {
  return count === 1
    ? '1 save on this page shows again once the page has checked who is signed in.'
    : `${count} saves on this page show again once the page has checked who is signed in.`;
}
export function notSentWords(count: number): string {
  return count === 1
    ? '1 save on this page was not sent. Check it before saving again.'
    : `${count} saves on this page were not sent. Check them before saving again.`;
}

export function maybeSavedWords(count: number): string {
  return count === 1
    ? '1 save on this page may have been saved: it was sent and no answer came back. Check it before saving again.'
    : `${count} saves on this page may have been saved: they were sent and no answer came back. Check them before saving again.`;
}

export default function SaveQueueNotice() {
  const state = useSyncExternalStore(subscribeSaveQueue, readSaveQueue, emptySaveQueueState);
  const failedLine = state.failed.length > 0 || state.notSent > 0 || state.maybeSaved > 0;
  const refused = state.failed.filter((item) => item.known && !item.saved);
  const unknown = state.failed.filter((item) => !item.known && !item.saved);
  const savedToCheck = state.failed.filter((item) => item.saved);
  const statusLine = state.waiting.length > 0 || state.checking > 0;
  // A note is taken away only by its own button: OK is offered only when it clears something.
  const okClears = state.notSent > 0 || state.maybeSaved > 0 || state.failed.some((item) => !item.note);
  return (
    <div className={statusLine || failedLine ? 'mt-[var(--s3)] grid gap-[var(--s2)]' : undefined}>
      <div role="status" className={statusLine ? LINE : 'sr-only'}>
        {state.checking > 0 ? <p>{checkingWords(state.checking)}</p> : null}
        {state.waiting.length > 0 ? (
          <>
            <p>{WAITING_WORDS}</p>
            <ul className="mt-[var(--s1)] list-disc pl-[var(--s4)]">
              {state.waiting.map((label, index) => (
                <li key={`${index}-${label}`}>{label}</li>
              ))}
            </ul>
            <p className="mt-[var(--s1)]">{WAITING_COST}</p>
          </>
        ) : null}
      </div>
      {failedLine ? (
        <div role="alert" className={LINE}>
          {state.notSent > 0 ? <p>{notSentWords(state.notSent)}</p> : null}
          {state.maybeSaved > 0 ? <p>{maybeSavedWords(state.maybeSaved)}</p> : null}
          {refused.length > 0 ? (
            <>
              <p>{FAILED_WORDS}</p>
              <ul className="mt-[var(--s1)] list-disc pl-[var(--s4)]">
                {refused.map((item, index) => (
                  <li key={`${index}-${item.label}`}>
                    {item.label}: {item.words}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {unknown.length > 0 ? (
            <>
              <p>{UNKNOWN_WORDS}</p>
              <ul className="mt-[var(--s1)] list-disc pl-[var(--s4)]">
                {unknown.map((item, index) => (
                  <li key={`${index}-${item.label}`}>
                    {item.label}: {item.words}
                    {item.note && <div className="mt-[var(--s1)]"><button type="button" className="btn btn--kiosk btn--ghost" onClick={() => checkedOnPage(item)}>I&apos;ve checked it</button></div>}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {savedToCheck.length > 0 ? (
            <>
              <p>{SAVED_CHECK_WORDS}</p>
              <ul className="mt-[var(--s1)] list-disc pl-[var(--s4)]">
                {savedToCheck.map((item, index) => (
                  <li key={`${index}-${item.label}`}>
                    {item.label}: {item.words}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {/* .btn--kiosk carries the floor sizes in the sheet itself: Tailwind utilities on a .btn
              lose to the unlayered sheet (ppbf-leather-brass.css). */}
          {okClears && <button type="button" className="btn btn--kiosk mt-[var(--s2)]" onClick={dismissFailedSaves}>OK</button>}
        </div>
      ) : null}
    </div>
  );
}
