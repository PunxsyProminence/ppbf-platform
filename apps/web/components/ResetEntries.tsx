'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { findAddedRow, useFocusAfterOlder } from '@/src/lib/showOlderFocus';
import { useRereadOnReturn } from './useRereadOnReturn';

import { apiBase } from '@/lib/apiBase';
import { formatGymDay, gymDayIso } from '@/src/lib/gymTime';

/*
 * ONE ATHLETE'S RESET ENTRIES, ON THE COACH PASSBOOK (CAP-J-005; lane RESET-1c, OVERWATCH: GO on
 * #2511, plan docs/current/RESET1_PLAN.md section 6).
 *
 * A coach records how an athlete reset after something went wrong (a mistake, a bad exchange, a
 * lost round): one plain word for what happened, one for how they reset, optionally one for how
 * quickly they were back on task, and the coach's own words; the athlete's entries are listed over
 * time, newest day first, for the coach to read. Reads and writes /api/pilot/coach/reset-entries,
 * which is STAFF ONLY: athletes and families never see these (OD-2026-10-10-003 ruling 3).
 *
 * Drawn as written, never evaluated: no count, trend, score, flag, trait or label. The words are the
 * route's own, shown as words with a ✓ on the chosen one, never colour alone. Only the author's own
 * entries offer Remove. Save is held while a save is in flight, so a double tap writes one entry.
 * A failed read says so and is never "no entries". A save whose answer is lost may have been
 * written, so it never says "nothing was saved": it reads the list again. Older pages follow the
 * server's own cursor, never a row this panel added. FrustrationResponses.tsx's pattern, copied.
 */

type Word = { word: string; shown: string };
type Words = { setback: Word[]; reset_how: Word[]; back_on_task: Word[] };
type Entry = {
  entry_id: string;
  athlete_id: string;
  observed_on: string;
  setback: string;
  what_happened: string | null;
  reset_how: string;
  reset_note: string | null;
  back_on_task: string | null;
  author_name: string;
  own: boolean;
};
type Read =
  | { state: 'loading' }
  | { state: 'loaded'; words: Words; textMax: number; entries: Entry[]; more: boolean; cursor: Entry | null }
  | { state: 'not_shown' }
  | { state: 'unavailable' };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const isEntry = (value: unknown, athleteId: string): value is Entry =>
  isObject(value) && typeof value.entry_id === 'string' && value.athlete_id === athleteId
  && typeof value.observed_on === 'string' && typeof value.setback === 'string' && typeof value.reset_how === 'string';

const wordList = (value: unknown): Word[] | null => (Array.isArray(value)
  ? value.filter((w): w is Word => isObject(w) && typeof w.word === 'string' && typeof w.shown === 'string') : null);

const EMPTY_DRAFT = { observedOn: '', setback: '', whatHappened: '', resetHow: '', resetNote: '', backOnTask: '' };
type DraftKey = keyof typeof EMPTY_DRAFT;

export default function ResetEntries({ athleteId }: { athleteId: string }) {
  const base = `${apiBase()}/api/pilot/coach/reset-entries`;
  // Held with the athlete it is about: another athlete's answer is never drawn.
  const [held, setHeld] = useState<{ athleteId: string; read: Read } | null>(null);
  const read: Read = held !== null && held.athleteId === athleteId ? held.read : { state: 'loading' };
  const [draft, setDraft] = useState(() => ({ ...EMPTY_DRAFT, observedOn: gymDayIso() ?? '' }));
  const [busy, setBusy] = useState<'save' | 'remove' | 'older' | null>(null);
  // The state above re-renders after a tap; this ref refuses a second tap landing before that.
  const inFlight = useRef(false);
  // Bumped when a write or an older page starts and again when it ends: a re-read that began before one
  // holds a snapshot from before it, and is dropped (it could bring back a removed entry or lose a saved one).
  const writes = useRef(0);
  // Counts the times the athlete changed: a page read for a list that has since been left (even if the
  // coach came back to it) never moves focus.
  const athleteEpoch = useRef(0);
  useEffect(() => {
    athleteEpoch.current += 1;
  }, [athleteId]);
  const listRef = useRef<HTMLUListElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusAfterOlder = useFocusAfterOlder();
  const [removing, setRemoving] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function page(before?: string): Promise<Read> {
    const response = await fetch(`${base}?athleteId=${encodeURIComponent(athleteId)}${before ? `&before=${encodeURIComponent(before)}` : ''}`, { credentials: 'include' });
    // The route answers an athlete the caller may not reach exactly as one that does not exist.
    if (response.status === 403 || response.status === 404) return { state: 'not_shown' };
    if (!response.ok) return { state: 'unavailable' };
    const payload: unknown = await response.json();
    if (!isObject(payload) || !Array.isArray(payload.entries) || !isObject(payload.words)) return { state: 'unavailable' };
    const setback = wordList(payload.words.setback);
    const resetHow = wordList(payload.words.reset_how);
    const backOnTask = wordList(payload.words.back_on_task);
    if (!setback || !resetHow || !backOnTask) return { state: 'unavailable' };
    const entries: unknown[] = payload.entries;
    if (!entries.every((entry) => isEntry(entry, athleteId))) return { state: 'unavailable' };
    const textMax = typeof payload.text_max === 'number' ? payload.text_max : 500;
    const listed = entries as Entry[];
    return { state: 'loaded', words: { setback, reset_how: resetHow, back_on_task: backOnTask }, textMax, entries: listed, more: payload.more === true, cursor: listed[listed.length - 1] ?? null };
  }

  // The first read, and the read again when the coach comes back to this screen (REREAD pattern: on
  // visible or focus, at most once per return, no timer). It uses this panel's own route, so the server
  // pays only when a person returns. A write or an older page in flight owns the list (its own answer
  // refreshes it); a failed read never replaces what is shown ("unavailable" is not "none"); an answer
  // for an athlete the coach has left is dropped (the hook aborts it); a refusal (403/404) does replace
  // it, so access that was taken away does not stay on screen.
  // Returning replaces the list with the first page again: older pages read since stay behind "Show older".
  const reread = useCallback(async (signal: AbortSignal) => {
    const stamp = writes.current;
    let next: Read;
    try {
      next = await page();
    } catch {
      next = { state: 'unavailable' };
    }
    if (signal.aborted || inFlight.current || writes.current !== stamp) return;
    setHeld((now) => (now && now.athleteId === athleteId && now.read.state === 'loaded' && next.state === 'unavailable'
      ? now
      : { athleteId, read: next }));
    // page reads only athleteId and the fixed base.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [athleteId]);
  useRereadOnReturn(reread);

  async function hold<T>(kind: 'save' | 'remove' | 'older', work: () => Promise<T>): Promise<T | undefined> {
    if (inFlight.current) return undefined;
    inFlight.current = true;
    writes.current += 1;
    setBusy(kind);
    setRefusal(null);
    try {
      return await work();
    } catch {
      setRefusal('That did not go through. Nothing was changed; try again.');
      return undefined;
    } finally {
      inFlight.current = false;
      writes.current += 1;
      setBusy(null);
    }
  }

  const refusedWith = async (response: Response) => {
    const payload: unknown = await response.json().catch(() => null);
    setRefusal(isObject(payload) && typeof payload.error === 'string' && response.status === 400
      ? payload.error : 'That could not be done for this athlete. Nothing was changed.');
  };

  const save = () => hold('save', async () => {
    let entry: Entry;
    try {
      const response = await fetch(base, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ athleteId, ...draft }),
      });
      // A refusal (400, 403, 404) is answered before anything is written; a 5xx may come after.
      if (!response.ok && response.status < 500) return refusedWith(response);
      const payload: unknown = response.ok ? await response.json() : null;
      if (!isObject(payload) || !isEntry(payload.entry, athleteId)) throw new Error('answer');
      entry = payload.entry;
    } catch {
      setRefusal('It is not known whether that was saved. Check the list before saving again.');
      const next = await page().catch((): Read => ({ state: 'unavailable' }));
      if (next.state === 'loaded') setHeld((now) => (now && now.athleteId === athleteId ? { athleteId, read: next } : now));
      return;
    }
    // While older pages are unread, an entry dated before the last one loaded waits for its page.
    setHeld((now) => (now && now.athleteId === athleteId && now.read.state === 'loaded'
      && (!now.read.more || now.read.cursor === null || entry.observed_on >= now.read.cursor.observed_on)
      ? { athleteId, read: { ...now.read, entries: [entry, ...now.read.entries].sort((a, b) => b.observed_on.localeCompare(a.observed_on)) } }
      : now));
    setDraft({ ...EMPTY_DRAFT, observedOn: gymDayIso() ?? '' });
  });

  const remove = (entryId: string) => hold('remove', async () => {
    const response = await fetch(`${base}?entryId=${encodeURIComponent(entryId)}`, { method: 'DELETE', credentials: 'include' })
      .catch(() => null);
    // A refusal (400, 403, 404) is answered before anything is changed; a lost answer or a 5xx may
    // come after the entry was hidden, so it never says "nothing was changed": it reads the list again.
    if (response && !response.ok && response.status < 500) return refusedWith(response);
    setRemoving(null);
    if (!response || !response.ok) {
      setRefusal('It is not known whether that was removed. Check the list before removing again.');
      const next = await page().catch((): Read => ({ state: 'unavailable' }));
      if (next.state === 'loaded') setHeld((now) => (now && now.athleteId === athleteId ? { athleteId, read: next } : now));
      return;
    }
    setHeld((now) => (now && now.athleteId === athleteId && now.read.state === 'loaded'
      ? { athleteId, read: { ...now.read, entries: now.read.entries.filter((e) => e.entry_id !== entryId) } }
      : now));
  });

  const older = (cursor: string) => hold('older', async () => {
    const epoch = athleteEpoch.current;
    const next = await page(cursor);
    if (next.state !== 'loaded') throw new Error('read');
    const shownBefore = new Set((read.state === 'loaded' ? read.entries : []).map((e) => e.entry_id));
    const firstAdded = next.entries.find((e) => !shownBefore.has(e.entry_id))?.entry_id ?? null;
    setHeld((now) => {
      if (!now || now.athleteId !== athleteId || now.read.state !== 'loaded') return now;
      const shown = new Set(now.read.entries.map((e) => e.entry_id));
      const entries = [...now.read.entries, ...next.entries.filter((e) => !shown.has(e.entry_id))];
      return { athleteId, read: { ...now.read, entries, more: next.more, cursor: next.cursor ?? now.read.cursor } };
    });
    // The last page takes the button away: focus goes to the first entry added, else the heading.
    if (!next.more && athleteEpoch.current === epoch) focusAfterOlder(() => findAddedRow(listRef.current, firstAdded) ?? headingRef.current);
  });

  const shownWord = (words: Word[], word: string) => words.find((w) => w.word === word)?.shown ?? word.replace(/_/g, ' ');
  const field = (key: DraftKey) => ({
    value: draft[key],
    onChange: (event: { target: { value: string } }) => setDraft((now) => ({ ...now, [key]: event.target.value })),
    disabled: busy === 'save',
  });
  // One word button group. An optional group's chosen word, tapped again, is cleared.
  const choose = (legend: string, key: 'setback' | 'resetHow' | 'backOnTask', words: Word[], optional: boolean) => (
    <fieldset>
      <legend className="t-label">{legend}{optional ? ' (optional; tap again to clear)' : ''}</legend>
      <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
        {words.map((w) => {
          const chosen = draft[key] === w.word;
          return (
            <button key={w.word} type="button" className={`btn min-h-[var(--tap)] ${chosen ? '' : 'btn--ghost'}`} aria-pressed={chosen} disabled={busy === 'save'}
              onClick={() => setDraft((now) => ({ ...now, [key]: optional && now[key] === w.word ? '' : w.word }))}>
              {chosen ? <span aria-hidden="true">✓ </span> : null}{w.shown}
            </button>
          );
        })}
      </div>
    </fieldset>
  );

  let body: React.ReactNode;
  if (read.state === 'loading') body = <p className="t-body" role="status">Loading reset entries…</p>;
  else if (read.state === 'not_shown') body = <p role="alert" className="t-body text-[color:var(--restricted-ink)]">Reset entries could not be shown for this athlete.</p>;
  else if (read.state === 'unavailable') body = <p role="alert" className="t-body text-[color:var(--restricted-ink)]">Reset entries could not be loaded. Unknown is not “none”; try again.</p>;
  else {
    const { words, textMax, entries, more, cursor } = read;
    const ready = draft.setback !== '' && draft.resetHow !== '';
    body = (
      <>
        <div className="space-y-[var(--s3)]">
          <div className="field">
            <label className="t-label" htmlFor="reset-day">Day of the setback</label>
            <input id="reset-day" type="date" className="input input--kiosk" {...field('observedOn')} />
          </div>
          {choose('What happened', 'setback', words.setback, false)}
          <div className="field">
            <label className="t-label" htmlFor="reset-what">What happened, in your words (optional)</label>
            <textarea id="reset-what" className="textarea input--kiosk" rows={2} maxLength={textMax} {...field('whatHappened')} />
          </div>
          {choose('How they reset', 'resetHow', words.reset_how, false)}
          <div className="field">
            <label className="t-label" htmlFor="reset-how">How, in your words (optional)</label>
            <textarea id="reset-how" className="textarea input--kiosk" rows={2} maxLength={textMax} {...field('resetNote')} />
          </div>
          {choose('Back on task', 'backOnTask', words.back_on_task, true)}
          <p className="t-body">Staff only: athletes and families do not see these entries.</p>
          <button type="button" className="btn min-h-[var(--tap)]" disabled={busy !== null || !ready} aria-busy={busy === 'save'} onClick={() => void save()}>
            {busy === 'save' ? 'Saving…' : 'Save reset entry'}
          </button>
        </div>

        {refusal ? <p role="alert" className="t-body font-semibold text-[color:var(--restricted-ink)]"><span aria-hidden="true">▲ </span>{refusal}</p> : null}

        {/* Empty with older entries unread is never "none": "Show older" below reaches them. */}
        {entries.length === 0 ? (more ? null : <p className="t-body">No reset entries recorded yet.</p>) : (
          <ul ref={listRef} className="space-y-[var(--s3)]" aria-label="Reset entries, newest day first">
            {entries.map((entry) => (
              <li key={entry.entry_id} data-row-key={entry.entry_id} tabIndex={-1} className="space-y-[var(--s1)]">
                <p className="t-body">
                  <span className="font-semibold">{formatGymDay(entry.observed_on) ?? entry.observed_on}</span>
                  {' · '}{entry.author_name}{entry.own ? ' (you)' : ''}
                </p>
                <p className="t-body">
                  What happened: <span className="font-semibold">{shownWord(words.setback, entry.setback)}</span>
                  {' · '}Reset: <span className="font-semibold">{shownWord(words.reset_how, entry.reset_how)}</span>
                  {entry.back_on_task ? <>{' · '}Back on task: <span className="font-semibold">{shownWord(words.back_on_task, entry.back_on_task)}</span></> : null}
                </p>
                {entry.what_happened ? <p className="t-body" style={{ whiteSpace: 'pre-wrap' }}>What happened, in the coach’s words: {entry.what_happened}</p> : null}
                {entry.reset_note ? <p className="t-body" style={{ whiteSpace: 'pre-wrap' }}>How they reset, in the coach’s words: {entry.reset_note}</p> : null}
                {entry.own ? (
                  <div className="flex flex-wrap gap-[var(--s3)]">
                    {removing === entry.entry_id ? (
                      <>
                        <button type="button" className="btn min-h-[var(--tap)]" disabled={busy !== null} aria-busy={busy === 'remove'} onClick={() => void remove(entry.entry_id)}>
                          {busy === 'remove' ? 'Removing…' : 'Yes, remove this reset entry'}
                        </button>
                        <button type="button" className="btn btn--ghost min-h-[var(--tap)]" disabled={busy !== null} onClick={() => setRemoving(null)}>Keep it</button>
                      </>
                    ) : (
                      <button type="button" className="btn btn--ghost min-h-[var(--tap)]" disabled={busy !== null}
                        aria-label={`Remove your reset entry from ${formatGymDay(entry.observed_on) ?? entry.observed_on}`}
                        onClick={() => { setRefusal(null); setRemoving(entry.entry_id); }}>
                        Remove
                      </button>
                    )}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {more && cursor !== null ? (
          <button type="button" className="btn btn--ghost min-h-[var(--tap)]" aria-disabled={busy !== null} onClick={() => void older(cursor.entry_id)}>
            {busy === 'older' ? 'Loading…' : 'Show older reset entries'}
          </button>
        ) : null}
      </>
    );
  }

  return (
    <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s3)]" aria-labelledby="passbook-reset-entries">
      <h2 id="passbook-reset-entries" ref={headingRef} tabIndex={-1} className="t-eyebrow">Reset entries</h2>
      {body}
    </section>
  );
}
