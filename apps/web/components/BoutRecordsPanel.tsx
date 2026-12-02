'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { formatCalendarDay } from '@/lib/calendarDay';
import { apiBase } from '@/src/lib/apiBase';

// Bout records, the staff record (Backbone P8; lane BB-2), under Bout History
// for the athlete the coach picked, remounted (a key) for another athlete.
// BB2-9a: the list and the reading; recording is BB2-9b.
//
// A LINKED bout reads its competition entry's result and is dated the
// competition's day under its sanctioning body (plan Q5 A); the result is
// recorded on the entry, never here. An unlinked bout carries its own.
// Unknown is never shown as none: a missing result, glove weight, headgear or
// post-bout presentation reads "not recorded".
//
// THE THIRD-KNOCKOUT READING is the server's (every USA Boxing figure with its
// source, none picked). It is shown, never enforced: nothing here refuses or
// holds anything. It reimplements no authorization: the route decides standing
// and every rule; this shows what the server answered.

const NO_ACCESS = 'You don’t have access to this athlete’s bout records. They are shown to the coaches and organization admins of the athlete’s own gym.';
const NOT_READ = 'The bout records could not be loaded. This does not mean there are none.';

export const BOUT_TYPE_WORDS: ReadonlyArray<readonly [string, string]> = [['competitive', 'Competitive'], ['developmental', 'Developmental']];
export const METHOD_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['wp_unanimous', 'Points, unanimous (WP)'], ['wp_split', 'Points, split (WP)'], ['rsc', 'Referee stopped contest (RSC)'],
  ['rsc_i', 'Referee stopped contest, injury (RSC-I)'], ['ko', 'Knockout (KO)'], ['abd', 'Abandoned (ABD)'],
  ['dq', 'Disqualification (DQ)'], ['wo', 'Walkover (WO)'], ['no_show', 'No show'], ['dev_bout', 'Dev Bout'],
  ['other_non_usab', 'Other / non-USA Boxing'],
];
export const RESULT_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['won', 'Won'], ['lost', 'Lost'], ['draw', 'Draw'], ['no_decision', 'No decision'], ['no_contest', 'No contest'],
];
export const PRESENTATION_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['normal', 'Normal'], ['slowed', 'Slowed'], ['unsteady', 'Unsteady'], ['withdrawn', 'Withdrawn'], ['other_concern', 'Other concern'],
];
const ANSWER_WORDS: Readonly<Record<string, string>> = { yes: 'yes', no: 'no', unknown: 'not known' };

const words = (pairs: ReadonlyArray<readonly [string, string]>, value: string | null) =>
  pairs.find(([key]) => key === value)?.[1] ?? value ?? 'Not recorded';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

interface ThirdKnockout {
  status: 'third' | 'not_known';
  ko_losses: number;
  ko_result_not_recorded: number;
  from: string;
  to: string;
  figures: { text: string; source: string }[];
  counted_from: string;
}

export interface StaffBout {
  bout_id: string;
  entry_id: string | null;
  competition_name: string | null;
  bout_date: string;
  sanctioning_body: string;
  bout_type: string;
  scheduled_rounds: number | null;
  round_length_sec: number | null;
  rounds_completed: number;
  method: string;
  result: string | null;
  lesson_note: string;
  headgear: string;
  glove_oz: number | null;
  post_bout_presentation: string | null;
  coach_note: string;
  restriction_issued: string | null;
  restriction_id: string | null;
  voided_at: string | null;
  void_reason: string | null;
  third_knockout: ThirdKnockout | null;
}

const isThirdKnockout = (value: unknown): value is ThirdKnockout => {
  const t = value as Partial<ThirdKnockout> | null;
  return !!t && (t.status === 'third' || t.status === 'not_known') && Number.isInteger(t.ko_losses)
    && Number.isInteger(t.ko_result_not_recorded) && typeof t.from === 'string' && typeof t.to === 'string'
    && typeof t.counted_from === 'string' && Array.isArray(t.figures)
    && t.figures.every((f) => !!f && typeof f.text === 'string' && typeof f.source === 'string');
};

/** A row this screen cannot draw whole is counted, never drawn half. */
function isBout(value: unknown): value is StaffBout {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  const text = (key: string) => typeof row[key] === 'string';
  const textOrNull = (key: string) => row[key] === null || typeof row[key] === 'string';
  const intOrNull = (key: string) => row[key] === null || Number.isInteger(row[key]);
  return ['bout_id', 'bout_date', 'sanctioning_body', 'bout_type', 'method', 'lesson_note', 'headgear', 'coach_note'].every(text)
    && ['entry_id', 'competition_name', 'result', 'post_bout_presentation', 'restriction_issued', 'restriction_id', 'voided_at', 'void_reason']
      .every(textOrNull)
    && ['scheduled_rounds', 'round_length_sec', 'glove_oz'].every(intOrNull) && Number.isInteger(row.rounds_completed)
    && (row.third_knockout === null || isThirdKnockout(row.third_knockout));
}

/** The facts of one bout, in words. Not recorded is never none. */
export function boutFacts(bout: StaffBout): string[] {
  const rounds = bout.scheduled_rounds === null
    ? `${plural(bout.rounds_completed, 'round')} completed (rounds scheduled not recorded)`
    : `${bout.rounds_completed} of ${plural(bout.scheduled_rounds, 'round')} completed`;
  const length = bout.round_length_sec === null ? 'round length not recorded' : `${bout.round_length_sec}-second rounds`;
  const headgear = bout.headgear === 'yes' ? 'headgear' : bout.headgear === 'no' ? 'no headgear' : 'headgear not recorded';
  const gloves = bout.glove_oz === null ? 'glove weight not recorded' : `${bout.glove_oz} oz gloves`;
  return [
    `${words(BOUT_TYPE_WORDS, bout.bout_type)} · ${words(METHOD_WORDS, bout.method)} · ${rounds}, ${length}`,
    `${headgear[0].toUpperCase()}${headgear.slice(1)}, ${gloves}. After the bout: ${
      bout.post_bout_presentation === null ? 'not recorded' : words(PRESENTATION_WORDS, bout.post_bout_presentation).toLowerCase()}.`,
  ];
}

export function resultWords(bout: StaffBout): string {
  if (bout.result) return `${words(RESULT_WORDS, bout.result)}${bout.entry_id ? ' (from the competition entry)' : ''}`;
  return bout.entry_id ? 'Result not recorded on the competition entry yet' : 'Result not recorded';
}

export default function BoutRecordsPanel({ athleteId, athleteName }: { athleteId: string; athleteName: string }) {
  const [bouts, setBouts] = useState<StaffBout[] | null>(null);
  const [hidden, setHidden] = useState(0);
  const [readError, setReadError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  const readSeq = useRef(0);

  const read = useCallback(async () => {
    const seq = ++readSeq.current;
    const current = () => live.current && seq === readSeq.current;
    let answer: { status: number; ok: boolean; payload: { error?: string; bouts?: unknown } };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/bout-records?athlete_id=${encodeURIComponent(athleteId)}`,
        { method: 'GET', credentials: 'include' });
      const payload = ((await response.json().catch(() => null)) ?? {}) as { error?: string; bouts?: unknown };
      answer = { status: response.status, ok: response.ok, payload };
    } catch {
      if (current()) setReadError(NOT_READ);
      return;
    }
    if (!current()) return;
    const { status, ok, payload } = answer;
    if (status === 403) {
      setReadError(NO_ACCESS);
      return;
    }
    if (!ok || !Array.isArray(payload.bouts)) {
      setReadError(NOT_READ);
      return;
    }
    const shown = payload.bouts.filter(isBout);
    setReadError(null);
    setHidden(payload.bouts.length - shown.length);
    setBouts(shown);
  }, [athleteId]);

  // The read is the outside system this effect keeps in step with; its state lands after the fetch.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void read(); }, [read]);

  const retry = () => {
    setReadError(null);
    setBouts(null);
    void read();
  };

  return (
    <section className="md:col-span-2 mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]"
      aria-label={`Bout records: ${athleteName}`} data-testid="bout-records">
      <h3 className="t-eyebrow">Bout Records: {athleteName}</h3>

      {readError ? (
        <div className="space-y-[var(--s2)]">
          <p className="t-body" role="alert">{readError}</p>
          {readError === NOT_READ && (
            <button type="button" className="btn btn--ghost" onClick={retry} aria-label="Try loading the bout records again">Try again</button>
          )}
        </div>
      ) : bouts === null ? (
        <p className="t-muted">Loading the bout records...</p>
      ) : (
        <>
          {hidden > 0 && (
            <p className="t-body" data-testid="bout-records-hidden">
              {plural(hidden, 'bout record')} could not be shown, so this list is not complete.
            </p>
          )}
          {bouts.length === 0 && hidden === 0 && <p className="t-body">No bout recorded for this athlete.</p>}
          <ul className="space-y-[var(--s3)]">
            {bouts.map((bout) => {
              const tk = bout.voided_at ? null : bout.third_knockout;
              const restriction = [
                bout.restriction_issued && `Restriction issued: ${ANSWER_WORDS[bout.restriction_issued] ?? bout.restriction_issued}.`,
                bout.restriction_id && 'A medical restriction is linked to this bout; Medical restrictions shows its current state.',
              ].filter(Boolean).join(' ');
              return (
                <li key={bout.bout_id} data-testid="bout-record"
                  className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s3)] space-y-[var(--s2)]">
                  <p className="t-body font-semibold">
                    {formatCalendarDay(bout.bout_date)} · {bout.competition_name ?? 'Not linked to a competition'} · {bout.sanctioning_body}
                  </p>
                  {bout.voided_at ? (
                    <p className="t-body">Marked entered in error{bout.void_reason ? `: ${bout.void_reason}` : ''}. What was entered is kept below.</p>
                  ) : (
                    <p className="t-body">{resultWords(bout)}</p>
                  )}
                  {boutFacts(bout).map((line) => <p key={line} className="t-body">{line}</p>)}
                  {restriction && <p className="t-body">{restriction}</p>}
                  {bout.lesson_note && <p className="t-body whitespace-pre-wrap">Lesson: {bout.lesson_note}</p>}
                  {bout.coach_note && <p className="t-body whitespace-pre-wrap text-[color:var(--bone-300)]">{bout.coach_note}</p>}
                  {tk && (
                    <div className="mat-paper rounded-[var(--r-md)] p-[var(--s3)] space-y-[var(--s2)]" data-testid="bout-third-knockout">
                      <p className="t-label">
                        {tk.status === 'third'
                          ? 'Three or more knockout losses in the 365 days ending on this bout'
                          : 'Knockout losses in the 365 days ending on this bout: not every result is known'}
                      </p>
                      <p className="t-body">
                        From {formatCalendarDay(tk.from)} to {formatCalendarDay(tk.to)}: {plural(tk.ko_losses, 'KO loss', 'KO losses')}
                        {tk.ko_result_not_recorded > 0
                          ? `, and ${plural(tk.ko_result_not_recorded, 'KO bout')} whose record does not say who was knocked out (result not recorded, draw, no decision or no contest)`
                          : ''}.
                        USA Boxing&apos;s documents give different periods, listed below; none is picked here.
                      </p>
                      <ul className="space-y-[var(--s1)]">
                        {tk.figures.map((figure) => (
                          <li key={figure.source} className="t-body">{figure.text} Source: {figure.source}.</li>
                        ))}
                      </ul>
                      <p className="t-body text-[color:var(--bone-300)]">{tk.counted_from}</p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
