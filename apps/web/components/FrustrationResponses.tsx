'use client';

import { useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDay, gymDayIso } from '@/src/lib/gymTime';

/*
 * ONE ATHLETE'S FRUSTRATION RESPONSES, ON THE COACH PASSBOOK (CAP-J-004, CAP-G-010; lane FRUST-1c,
 * OVERWATCH: GO on #2505).
 *
 * A coach records, in the moment or after a session, what set an athlete's frustration off, one
 * plain word for how they responded, and in the coach's own words how, and what it took to get
 * back to work; the athlete's entries are listed over time, newest day first, for the coach to
 * read. Reads and writes /api/pilot/coach/frustration-responses, which is STAFF ONLY: athletes and
 * families never see these (OD-2026-10-10-003 ruling 3).
 *
 * Drawn as written, never evaluated: no count, trend, score, flag or label. The six words are the
 * route's own, shown as words with a ✓ on the chosen one, never colour alone; no medical-stop mark.
 * Only the author's own entries offer Remove. Save is held while a save is in flight, so a double
 * tap writes one entry (OVERWATCH addition 3). A failed read says so and is never "no entries".
 */

type Word = { word: string; shown: string };
type Entry = {
  entry_id: string;
  athlete_id: string;
  observed_on: string;
  set_off_by: string;
  response_word: string;
  response_note: string | null;
  back_to_work: string | null;
  author_name: string;
  own: boolean;
};
type Read =
  | { state: 'loading' }
  | { state: 'loaded'; words: Word[]; textMax: number; entries: Entry[]; more: boolean }
  | { state: 'not_shown' }
  | { state: 'unavailable' };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const isEntry = (value: unknown, athleteId: string): value is Entry =>
  isObject(value) && typeof value.entry_id === 'string' && value.athlete_id === athleteId
  && typeof value.observed_on === 'string' && typeof value.set_off_by === 'string' && typeof value.response_word === 'string';

const EMPTY_DRAFT = { observedOn: '', setOffBy: '', responseWord: '', responseNote: '', backToWork: '' };

export default function FrustrationResponses({ athleteId }: { athleteId: string }) {
  const base = `${apiBase()}/api/pilot/coach/frustration-responses`;
  // Held with the athlete it is about: another athlete's answer is never drawn.
  const [held, setHeld] = useState<{ athleteId: string; read: Read } | null>(null);
  const read: Read = held !== null && held.athleteId === athleteId ? held.read : { state: 'loading' };
  const [draft, setDraft] = useState(() => ({ ...EMPTY_DRAFT, observedOn: gymDayIso() ?? '' }));
  const [busy, setBusy] = useState<'save' | 'remove' | 'older' | null>(null);
  // The state above re-renders after a tap; this ref refuses a second tap landing before that.
  const inFlight = useRef(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function page(before?: string): Promise<Read> {
    const response = await fetch(`${base}?athleteId=${encodeURIComponent(athleteId)}${before ? `&before=${before}` : ''}`, { credentials: 'include' });
    // The route answers an athlete the caller may not reach exactly as one that does not exist.
    if (response.status === 403 || response.status === 404) return { state: 'not_shown' };
    if (!response.ok) return { state: 'unavailable' };
    const payload: unknown = await response.json();
    if (!isObject(payload) || !Array.isArray(payload.entries) || !Array.isArray(payload.words)) return { state: 'unavailable' };
    const entries: unknown[] = payload.entries;
    if (!entries.every((entry) => isEntry(entry, athleteId))) return { state: 'unavailable' };
    const words = (payload.words as unknown[]).filter((w): w is Word => isObject(w) && typeof w.word === 'string' && typeof w.shown === 'string');
    const textMax = typeof payload.text_max === 'number' ? payload.text_max : 500;
    return { state: 'loaded', words, textMax, entries: entries as Entry[], more: payload.more === true };
  }

  useEffect(() => {
    let live = true;
    page().then((next) => { if (live) setHeld({ athleteId, read: next }); }, () => { if (live) setHeld({ athleteId, read: { state: 'unavailable' } }); });
    return () => { live = false; };
    // page reads only athleteId and the fixed base.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [athleteId]);

  async function hold<T>(kind: 'save' | 'remove' | 'older', work: () => Promise<T>): Promise<T | undefined> {
    if (inFlight.current) return undefined;
    inFlight.current = true;
    setBusy(kind);
    setRefusal(null);
    try {
      return await work();
    } catch {
      setRefusal('That did not go through. Nothing was changed; try again.');
      return undefined;
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  const refusedWith = async (response: Response) => {
    const payload: unknown = await response.json().catch(() => null);
    setRefusal(isObject(payload) && typeof payload.error === 'string' && response.status === 400
      ? payload.error : 'That could not be done for this athlete. Nothing was changed.');
  };

  const save = () => hold('save', async () => {
    const response = await fetch(base, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ athleteId, ...draft }),
    });
    if (!response.ok) return refusedWith(response);
    const payload: unknown = await response.json();
    if (!isObject(payload) || !isEntry(payload.entry, athleteId)) throw new Error('answer');
    const entry = payload.entry;
    setHeld((now) => (now && now.athleteId === athleteId && now.read.state === 'loaded'
      ? { athleteId, read: { ...now.read, entries: [entry, ...now.read.entries].sort((a, b) => b.observed_on.localeCompare(a.observed_on)) } }
      : now));
    setDraft({ ...EMPTY_DRAFT, observedOn: gymDayIso() ?? '' });
  });

  const remove = (entryId: string) => hold('remove', async () => {
    const response = await fetch(`${base}?entryId=${entryId}`, { method: 'DELETE', credentials: 'include' });
    if (!response.ok) return refusedWith(response);
    setRemoving(null);
    setHeld((now) => (now && now.athleteId === athleteId && now.read.state === 'loaded'
      ? { athleteId, read: { ...now.read, entries: now.read.entries.filter((e) => e.entry_id !== entryId) } }
      : now));
  });

  const older = (last: string) => hold('older', async () => {
    const next = await page(last);
    if (next.state !== 'loaded') throw new Error('read');
    setHeld((now) => (now && now.athleteId === athleteId && now.read.state === 'loaded'
      ? { athleteId, read: { ...now.read, entries: [...now.read.entries, ...next.entries], more: next.more } }
      : now));
  });

  const shownWord = (words: Word[], word: string) => words.find((w) => w.word === word)?.shown ?? word.replace(/_/g, ' ');
  const field = (key: keyof typeof EMPTY_DRAFT) => ({
    value: draft[key],
    onChange: (event: { target: { value: string } }) => setDraft((now) => ({ ...now, [key]: event.target.value })),
  });

  let body: React.ReactNode;
  if (read.state === 'loading') body = <p className="t-body" role="status">Loading frustration responses…</p>;
  else if (read.state === 'not_shown') body = <p role="alert" className="t-body">Frustration responses could not be shown for this athlete.</p>;
  else if (read.state === 'unavailable') body = <p role="alert" className="t-body">Frustration responses could not be loaded. Unknown is not “none”; try again.</p>;
  else {
    const { words, textMax, entries, more } = read;
    const ready = draft.setOffBy.trim() !== '' && draft.responseWord !== '';
    body = (
      <>
        <div className="space-y-[var(--s3)]">
          <div className="field">
            <label className="t-label" htmlFor="frustration-day">Day</label>
            <input id="frustration-day" type="date" className="input min-h-[var(--tap)]" {...field('observedOn')} />
          </div>
          <div className="field">
            <label className="t-label" htmlFor="frustration-set-off">What set it off</label>
            <textarea id="frustration-set-off" className="input" rows={2} maxLength={textMax} {...field('setOffBy')} />
          </div>
          <fieldset>
            <legend className="t-label">How they responded</legend>
            <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
              {words.map((w) => {
                const chosen = draft.responseWord === w.word;
                return (
                  <button key={w.word} type="button" className={`btn min-h-[var(--tap)] ${chosen ? '' : 'btn--ghost'}`} aria-pressed={chosen}
                    onClick={() => setDraft((now) => ({ ...now, responseWord: w.word }))}>
                    {chosen ? <span aria-hidden="true">✓ </span> : null}{w.shown}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <div className="field">
            <label className="t-label" htmlFor="frustration-how">How (optional)</label>
            <textarea id="frustration-how" className="input" rows={2} maxLength={textMax} {...field('responseNote')} />
          </div>
          <div className="field">
            <label className="t-label" htmlFor="frustration-back">What it took to get back to work (optional)</label>
            <textarea id="frustration-back" className="input" rows={2} maxLength={textMax} {...field('backToWork')} />
          </div>
          <p className="t-body">Staff only: athletes and families do not see these entries.</p>
          <button type="button" className="btn min-h-[var(--tap)]" disabled={busy !== null || !ready} aria-busy={busy === 'save'} onClick={() => void save()}>
            {busy === 'save' ? 'Saving…' : 'Save entry'}
          </button>
        </div>

        {refusal ? <p role="alert" className="t-body font-semibold"><span aria-hidden="true">▲ </span>{refusal}</p> : null}

        {entries.length === 0 ? <p className="t-body">No frustration responses recorded yet.</p> : (
          <ul className="space-y-[var(--s3)]" aria-label="Frustration responses, newest day first">
            {entries.map((entry) => (
              <li key={entry.entry_id} className="space-y-[var(--s1)]">
                <p className="t-body">
                  <span className="font-semibold">{formatGymDay(entry.observed_on) ?? entry.observed_on}</span>
                  {' · '}<span className="font-semibold">{shownWord(words, entry.response_word)}</span>
                  {' · '}{entry.author_name}{entry.own ? ' (you)' : ''}
                </p>
                <p className="t-body" style={{ whiteSpace: 'pre-wrap' }}>Set off by: {entry.set_off_by}</p>
                {entry.response_note ? <p className="t-body" style={{ whiteSpace: 'pre-wrap' }}>How: {entry.response_note}</p> : null}
                {entry.back_to_work ? <p className="t-body" style={{ whiteSpace: 'pre-wrap' }}>Back to work: {entry.back_to_work}</p> : null}
                {entry.own ? (
                  <div className="flex flex-wrap gap-[var(--s3)]">
                    {removing === entry.entry_id ? (
                      <>
                        <button type="button" className="btn min-h-[var(--tap)]" disabled={busy !== null} aria-busy={busy === 'remove'} onClick={() => void remove(entry.entry_id)}>
                          {busy === 'remove' ? 'Removing…' : 'Yes, remove this entry'}
                        </button>
                        <button type="button" className="btn btn--ghost min-h-[var(--tap)]" disabled={busy !== null} onClick={() => setRemoving(null)}>Keep it</button>
                      </>
                    ) : (
                      <button type="button" className="btn btn--ghost min-h-[var(--tap)]" disabled={busy !== null}
                        aria-label={`Remove your entry from ${formatGymDay(entry.observed_on) ?? entry.observed_on}`}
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
        {more && entries.length > 0 ? (
          <button type="button" className="btn btn--ghost min-h-[var(--tap)]" disabled={busy !== null} onClick={() => void older(entries[entries.length - 1].entry_id)}>
            {busy === 'older' ? 'Loading…' : 'Show older entries'}
          </button>
        ) : null}
      </>
    );
  }

  return (
    <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s3)]" aria-labelledby="passbook-frustration-responses">
      <h2 id="passbook-frustration-responses" className="t-eyebrow">Frustration responses</h2>
      {body}
    </section>
  );
}
