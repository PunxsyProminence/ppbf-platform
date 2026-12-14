'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

import { apiBase } from '@/lib/apiBase';

// "Start an athlete on this plan" (lane W6-TRK, TRK-3). The coach picks an
// athlete and a first day; the server writes one DRAFT development block per
// block of the plan, dated back to back from that day (TRK-2,
// POST /api/pilot/coach/class-plans/start). Nothing is issued here, and the
// athlete and parent see nothing until the coach sets a block active on the
// Development blocks page (OD-2026-10-08-006, A-Q20).
//
// THE ROSTER is read only when the coach opens this control, never on page
// load, and it is the same read the Development blocks page uses (the athletes
// this coach may reach). A failed read says so; it is never an empty picker.
//
// THE TICK. A plan that carries load or taper percentages needs the coach's
// per-athlete tick for an athlete under 18 or with no date of birth. The screen
// never learns a date of birth: it asks the server, and shows the tick only when
// the server says it is needed (code TRACK_NEEDS_LOAD_TICK), then sends the
// request again with the tick. The tick is never stored.

interface AuthorizedAthlete {
  athlete_id: string;
  full_name: string;
}

interface StartedBlock {
  block_id: string;
  block_order: number;
  title: string;
  starts_on: string;
  ends_on: string;
}

interface BlockNeedingWeeks {
  track_block_id: string;
  block_order: number;
  title: string;
}

interface StartResult {
  /** The first day the start was sent with: the result is shown only beside that day (CLASSRUN-1). */
  startsOn: string;
  created: boolean;
  athleteName: string;
  blocks: StartedBlock[];
}

/** What a start answered, for the athlete it was sent for (CLASSRUN-1, B-F2). */
interface StartAnswer {
  readonly tickNeeded: boolean;
  readonly needingWeeks: BlockNeedingWeeks[];
  readonly error: string;
  readonly result: StartResult | null;
}
const NO_ANSWER: StartAnswer = { tickNeeded: false, needingWeeks: [], error: '', result: null };
const NOT_CONFIRMED =
  'The athlete could not be started on this plan. Nothing was confirmed; check the Development blocks page before trying again.';

/** Today as YYYY-MM-DD in the browser's own calendar, not UTC (a late evening must not read as tomorrow). */
export function todayLocal(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/** A failed roster read, said as a failure, with a way to read it again without reloading the page. */
export function RosterFailed({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div role="alert" className="mt-[var(--s2)] flex flex-col gap-[var(--s2)]">
      <p className="t-body font-semibold text-[color:var(--bone-100)]">
        Your athletes could not be loaded. This is a failure to load, not an empty roster.
      </p>
      <button type="button" className="btn btn--ghost self-start" onClick={onRetry}>Try again</button>
    </div>
  );
}

export default function StartOnPlan({ trackId }: { readonly trackId: string }) {
  const [open, setOpen] = useState(false);
  const [rosterState, setRosterState] = useState<'idle' | 'loaded' | 'unavailable'>('idle');
  const [athletes, setAthletes] = useState<AuthorizedAthlete[]>([]);
  const [athleteId, setAthleteId] = useState('');
  const [startsOn, setStartsOn] = useState(todayLocal);
  const [ticked, setTicked] = useState(false);
  const [weeksText, setWeeksText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // CLASSRUN-1 (R2 B-F2): what a start answered is kept with the athlete it was sent for, and shown
  // only while that athlete is chosen. The picker stays open during a slow start, so athlete A's
  // answer (a load tick asked for, weeks asked for, a refusal, the result) never paints under B, and
  // B's start never sends a tick that was asked for A.
  const [answers, setAnswers] = useState<Readonly<Record<string, StartAnswer>>>({});
  const { tickNeeded, needingWeeks, error, result: answered } = answers[athleteId] ?? NO_ANSWER;
  // A result is about the day it was sent with; another day chosen since does not show it.
  const result = answered && answered.startsOn === startsOn ? answered : null;
  const answerFor = (id: string, change: (answer: StartAnswer) => Partial<StartAnswer>) =>
    setAnswers((current) => {
      const answer = current[id] ?? NO_ANSWER;
      return { ...current, [id]: { ...answer, ...change(answer) } };
    });

  useEffect(() => {
    if (!open || rosterState !== 'idle') return;
    // 'idle' means not read yet; closing before the read ends aborts it and reopening reads again.
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/athletes`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('roster');
        const payload = (await response.json()) as { items?: AuthorizedAthlete[] };
        setAthletes(payload.items ?? []);
        setRosterState('loaded');
      } catch (caught) {
        if ((caught as { name?: string }).name === 'AbortError') return;
        setAthletes([]);
        setRosterState('unavailable');
      }
    })();
    return () => controller.abort();
  }, [open, rosterState]);

  async function start() {
    const askedFor = athleteId;
    const askedOn = startsOn;
    setBusy(true);
    answerFor(askedFor, () => ({ error: '', result: null }));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/class-plans/start`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          athlete_id: askedFor,
          track_id: trackId,
          starts_on: askedOn,
          load_tick: tickNeeded && ticked,
          ...(needingWeeks.length > 0
            ? { block_weeks: Object.fromEntries(needingWeeks.map((block) => [block.track_block_id, Number(weeksText[block.track_block_id])])) }
            : {}),
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        error?: string;
        code?: string;
        created?: boolean;
        blocks?: StartedBlock[];
        blocks_needing_weeks?: BlockNeedingWeeks[];
      } | null;
      // An answer that cannot be read, or a success that does not say whether it wrote, proves nothing:
      // it is said as not confirmed, never as written or not written (CLASSRUN-1, reviewer A on #2731).
      if (payload === null || (response.ok && typeof payload.created !== 'boolean')) {
        answerFor(askedFor, () => ({ error: NOT_CONFIRMED }));
        return;
      }
      if (!response.ok) {
        const weeks = payload.code === 'TRACK_BLOCK_WITHOUT_WEEKS' && Array.isArray(payload.blocks_needing_weeks)
          ? payload.blocks_needing_weeks
          : null;
        answerFor(askedFor, (answer) => ({
          tickNeeded: answer.tickNeeded || payload.code === 'TRACK_NEEDS_LOAD_TICK',
          needingWeeks: weeks ?? answer.needingWeeks,
          error: payload.error ?? 'The athlete could not be started on this plan. Nothing was written.',
        }));
        return;
      }
      const name = athletes.find((athlete) => athlete.athlete_id === askedFor)?.full_name ?? 'This athlete';
      answerFor(askedFor, () => ({
        result: { startsOn: askedOn, created: payload.created === true, athleteName: name, blocks: payload.blocks ?? [] },
      }));
    } catch {
      answerFor(askedFor, () => ({ error: NOT_CONFIRMED }));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <div className="mt-[var(--s4)]">
        <button type="button" className="btn" onClick={() => setOpen(true)}>
          Start an athlete on this plan
        </button>
      </div>
    );
  }

  const weeksReady = needingWeeks.every((block) => /^\d{1,2}$/.test(weeksText[block.track_block_id] ?? '') && Number(weeksText[block.track_block_id]) >= 1 && Number(weeksText[block.track_block_id]) <= 52);
  const canStart = athleteId !== '' && startsOn !== '' && !busy && (!tickNeeded || ticked) && weeksReady;

  return (
    <section className="mt-[var(--s4)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
      <h3 className="t-command text-[length:var(--t-md)]">Start an athlete on this plan</h3>
      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
        This writes one draft development block for each block of the plan, dated back to back from the day you
        choose. You review and edit them on the Development blocks page. The athlete and parent see nothing until
        you set a block active, and nothing is issued.
      </p>

      <div className="field mt-[var(--s3)]">
        <label htmlFor="startAthlete" className="t-label">Which athlete</label>
        <select
          id="startAthlete"
          value={athleteId}
          onChange={(event) => {
            setAthleteId(event.target.value);
            setWeeksText({});
            setTicked(false);
          }}
          disabled={rosterState !== 'loaded' || athletes.length === 0}
          className="select"
        >
          <option value="">{rosterState === 'idle' ? 'Loading your athletes...' : 'Choose an athlete'}</option>
          {athletes.map((athlete) => (
            <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
          ))}
        </select>
        {rosterState === 'unavailable' && <RosterFailed onRetry={() => setRosterState('idle')} />}
        {rosterState === 'loaded' && athletes.length === 0 && (
          <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">No athletes are listed for you yet.</p>
        )}
      </div>

      <div className="field mt-[var(--s3)]">
        <label htmlFor="startDay" className="t-label">First day of the first block</label>
        <input
          id="startDay"
          type="date"
          value={startsOn}
          onChange={(event) => setStartsOn(event.target.value)}
          disabled={busy}
          className="input"
        />
      </div>

      {needingWeeks.length > 0 && (
        <div className="mt-[var(--s3)]">
          <p className="t-body text-[color:var(--bone-300)]">
            Saved on this athlete&apos;s blocks only. The plan is not changed.
          </p>
          {needingWeeks.map((block) => (
            <div key={block.track_block_id} className="field mt-[var(--s2)]">
              <label htmlFor={`weeks-${block.track_block_id}`} className="t-label">Weeks for {block.title}</label>
              <input
                id={`weeks-${block.track_block_id}`}
                type="number"
                inputMode="numeric"
                min={1}
                max={52}
                step={1}
                value={weeksText[block.track_block_id] ?? ''}
                onChange={(event) => setWeeksText({ ...weeksText, [block.track_block_id]: event.target.value })}
                className="input"
              />
            </div>
          ))}
        </div>
      )}

      {tickNeeded && (
        <label className="mt-[var(--s3)] flex items-center gap-[var(--s2)] t-body text-[color:var(--bone-300)]">
          <input type="checkbox" checked={ticked} onChange={(event) => setTicked(event.target.checked)} />
          I have checked this plan&apos;s load and taper numbers for this athlete (under 18 or no date of birth on file).
        </label>
      )}

      {error && (
        <p role="alert" className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-sm)] font-semibold text-[color:var(--bone-100)]">
          {error}
        </p>
      )}

      <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
        <button
          type="button"
          className="btn disabled:cursor-not-allowed disabled:opacity-60"
          disabled={!canStart}
          onClick={() => void start()}
        >
          {busy ? 'Starting...' : 'Start on this plan'}
        </button>
        <button type="button" className="btn btn--ghost" onClick={() => setOpen(false)}>Close</button>
      </div>

      {result && (
        <div role="status" className="mt-[var(--s4)]">
          <p className="t-body font-semibold text-[color:var(--bone-100)]">
            {result.created
              ? `${result.athleteName} is started: ${result.blocks.length} draft ${result.blocks.length === 1 ? 'block' : 'blocks'} written.`
              : `${result.athleteName} was already started on this plan from this day. Nothing new was written.`}
          </p>
          <ol className="mt-[var(--s2)] list-decimal pl-[var(--s5)]">
            {result.blocks.map((block) => (
              <li key={block.block_id} className="t-body text-[color:var(--bone-300)]">
                {block.title}: {block.starts_on} to {block.ends_on}
              </li>
            ))}
          </ol>
          <Link href="/coach/development-blocks" className="btn btn--ghost mt-[var(--s3)]">
            Review them on Development blocks
          </Link>
        </div>
      )}
    </section>
  );
}
