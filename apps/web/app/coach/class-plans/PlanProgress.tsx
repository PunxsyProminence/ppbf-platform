'use client';

import { useEffect, useRef, useState } from 'react';

import AppNotesList, { type NotesAnswer, readNotesAnswer } from '@/components/AppNotesList';
import { apiBase } from '@/lib/apiBase';
import type { PlanBlock, PlanSession, StartedPlan } from '@/src/server/pilot/athletePlanProgress';
import { RosterFailed, todayLocal } from './StartOnPlan';

// "Where an athlete is on this plan" (lane W6-TRK, TRK-7): the coach's view of
// one athlete's started plan, with the marks and the two block clicks.
//
// FACTS ONLY (Jason, 2026-11-28, "A: Facts only"). It shows each session done,
// skipped or next, the day it was marked, and each block's target days. It shows
// no count, no percent, no "behind" and no colour for lateness, and nothing here
// is added up. The server (TRK-6a) sends nothing to add up.
//
// EVERY WRITE IS A CLICK. Mark done, Skip and Undo are the coach's statement
// (TRK-5); "Complete this block and open the next" and "Re-date the rest from
// today" are the coach's act (TRK-6b). Nothing is marked because a workout was
// issued: Issue this session uses the existing issue route, and the issued
// workout is only named on the next Mark done as a reference.
//
// ONE BLOCK AT A TIME. A plan can list hundreds of sessions, so the sessions of
// the one block chosen are shown, starting with the block that holds the next
// session. The roster is read only when the coach opens this control.

interface AuthorizedAthlete {
  athlete_id: string;
  full_name: string;
}

interface AthleteOnPlan extends AuthorizedAthlete {
  last_marked_on: string | null;
}

const STATE_TEXT = { done: 'Done', skipped: 'Skipped' } as const;

interface Payload {
  error?: string;
  code?: string;
  issue_id?: string;
  already_issued?: boolean;
  hold_warning?: unknown;
  app_notes?: unknown;
}

async function send(url: string, method: 'POST' | 'DELETE', body: unknown) {
  const response = await fetch(`${apiBase()}${url}`, {
    method,
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const parsed: unknown = await response.json().catch(() => null);
  const readable = parsed !== null && typeof parsed === 'object';
  return { ok: response.ok, status: response.status, readable, payload: (readable ? parsed : {}) as Payload };
}

type Sent = Awaited<ReturnType<typeof send>>;

// The issue screen's own sentences (app/coach/workout-templates/page.tsx) for
// an issue whose outcome this screen cannot know: the write may have landed,
// so it never says "did not go through" and never says "reload" (a reload
// loses the request key that makes a retry safe).
const ISSUE_NO_ANSWER =
  'No answer came back, so this session may or may not have been issued. '
  + "Check the athlete's Coach Cards before trying again.";
const ISSUE_UNKNOWN =
  'This screen could not tell whether the session was issued. '
  + "Check the athlete's Coach Cards before trying again.";
const ISSUE_UNREAD =
  "Issued, but the details could not be read here. Check the athlete's Coach Cards rather than issuing it again.";
const WRITE_FAILED = 'That did not go through. Nothing was confirmed; reload before trying again.';

/** A new request key, or null where the browser cannot make a random id (then none is sent, as on the issue screen). */
function newRequestKey(): string | null {
  return typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : null;
}

// The training hold an issue answer carries (OD-2026-11-29-001: warn, never
// block), read exactly as app/coach/workout-templates/page.tsx reads it
// (holdNoteFrom): absent is "not held"; anything present that cannot be read
// as a hold is unknown, never "not held". A Next page cannot export it, so it
// is copied here; keep the two the same.
const HOLD_SCOPE_LABEL: Record<string, string> = {
  all_training: 'ALL TRAINING',
  contact_only: 'CONTACT WORK',
  conditioning_only: 'CONDITIONING',
};

type HoldNote = { scopeLabel: string } | 'unreadable' | null;

function holdNoteFrom(value: unknown): HoldNote {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object') return 'unreadable';
  const scope = (value as Record<string, unknown>).scope;
  if (typeof scope !== 'string' || !Object.prototype.hasOwnProperty.call(HOLD_SCOPE_LABEL, scope)) return 'unreadable';
  return { scopeLabel: HOLD_SCOPE_LABEL[scope] };
}

function SessionRow(props: {
  readonly session: PlanSession;
  readonly isNext: boolean;
  readonly issued: string | undefined;
  readonly busy: boolean;
  readonly onMark: (state: 'done' | 'skipped') => void;
  readonly onUndo: () => void;
  readonly onIssue: () => void;
}) {
  const { session } = props;
  return (
    <li className="border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] py-[var(--s3)]">
      <p className="t-body text-[color:var(--bone-100)]">
        {`Week ${session.week}, ${session.day}: ${session.template?.name ?? 'no workout template named'}`}
        {props.isNext && <strong className="ml-[var(--s2)]">Next</strong>}
      </p>
      <p className="t-body text-[color:var(--bone-300)]">
        {session.state
          ? (session.marked_on ? `${STATE_TEXT[session.state]} on ${session.marked_on}` : `${STATE_TEXT[session.state]} (block completed)`)
          : 'Not marked'}
        {props.issued && ' · Issued from here'}
      </p>
      <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
        <button type="button" className="btn" disabled={props.busy} onClick={() => props.onMark('done')}>Mark done</button>
        <button type="button" className="btn btn--ghost" disabled={props.busy} onClick={() => props.onMark('skipped')}>Skip</button>
        {session.state && session.marked_on && (
          <button type="button" className="btn btn--ghost" disabled={props.busy} onClick={props.onUndo}>Undo</button>
        )}
        {session.template && !session.template.withdrawn && (
          <button type="button" className="btn btn--ghost" disabled={props.busy} onClick={props.onIssue}>Issue this session</button>
        )}
      </div>
      {session.template?.withdrawn && (
        <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">This workout template has been withdrawn, so it cannot be issued.</p>
      )}
    </li>
  );
}

export default function PlanProgress({ trackId }: { readonly trackId: string }) {
  const [open, setOpen] = useState(false);
  const [rosterState, setRosterState] = useState<'idle' | 'loaded' | 'unavailable'>('idle');
  const [athletes, setAthletes] = useState<AuthorizedAthlete[]>([]);
  const [athleteId, setAthleteId] = useState('');
  const [onPlan, setOnPlan] = useState<AthleteOnPlan[] | 'unavailable' | null>(null);
  const [plans, setPlans] = useState<StartedPlan[] | null>(null);
  const [shown, setShown] = useState<Record<string, string>>({});
  const [markedOn, setMarkedOn] = useState(todayLocal);
  const [issued, setIssued] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [hold, setHold] = useState<HoldNote>(null);
  // P14 notes on a sparring-level workout issue (lane BB2-FU, FU-7; plan PR
  // #2379 Q2 A): information after the issue, never a hold; cleared with it.
  const [notes, setNotes] = useState<NotesAnswer | null>(null);
  // Request keys of issues with no settled answer yet, by athlete and session,
  // kept across athlete switches: coming back to an athlete sends the same key.
  const issueKeys = useRef<Record<string, string | null>>({});
  const busyNow = useRef(false);
  const planRead = useRef(0);
  const [onPlanReads, setOnPlanReads] = useState(0);
  // The athlete chosen NOW. A write's answer can arrive after the coach moved
  // on; what it reloads and what it shows belongs to whoever is chosen then.
  const chosen = useRef('');

  useEffect(() => {
    if (!open || rosterState !== 'idle') return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/athletes`, { credentials: 'include', signal: controller.signal });
        if (!response.ok) throw new Error('roster');
        const payload = (await response.json()) as { items?: AuthorizedAthlete[] };
        setAthletes(payload.items ?? []);
        setRosterState('loaded');
      } catch (caught) {
        if ((caught as { name?: string }).name === 'AbortError') return;
        setRosterState('unavailable');
      }
    })();
    return () => controller.abort();
  }, [open, rosterState]);

  useEffect(() => {
    if (!open) return;
    // Read when opened, and again after each mark (onPlanReads); closing, or a
    // newer read, aborts this one, and reopening reads again.
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/class-plans/athletes?track_id=${encodeURIComponent(trackId)}`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('athletes');
        const payload = (await response.json()) as { athletes?: AthleteOnPlan[] };
        setOnPlan(payload.athletes ?? []);
      } catch (caught) {
        if ((caught as { name?: string }).name === 'AbortError') return;
        setOnPlan('unavailable');
      }
    })();
    return () => controller.abort();
  }, [open, trackId, onPlanReads]);

  async function load(id: string) {
    planRead.current += 1;
    const thisRead = planRead.current;
    setPlans(null);
    if (!id) return;
    try {
      // The server keeps only this plan's starts, whichever version of the plan each was started on.
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/class-plans/progress?athlete_id=${encodeURIComponent(id)}&track_id=${encodeURIComponent(trackId)}`,
        { credentials: 'include' },
      );
      if (!response.ok) throw new Error('progress');
      const payload = (await response.json()) as { plans?: StartedPlan[] };
      // An answer for an athlete the coach has since moved off must not show under the new one.
      if (planRead.current === thisRead && chosen.current === id) setPlans(payload.plans ?? []);
    } catch {
      if (planRead.current === thisRead && chosen.current === id) {
        setMessage('Where this athlete is on the plan could not be loaded. This is a failure to load, not an empty plan.');
      }
    }
  }

  /** Choosing an athlete starts clean: what was issued, shown or keyed for the last one belongs to them, not this one. */
  function chooseAthlete(id: string) {
    // No other athlete while a write runs: its answer, a refusal or a hold
    // warning included, is shown under the athlete it was made for.
    if (busyNow.current) return;
    chosen.current = id;
    setAthleteId(id);
    setMessage('');
    setHold(null);
    setNotes(null);
    setShown({});
    setIssued({});
    void load(id);
  }

  /**
   * One write, for the athlete chosen when it was pressed. The athlete picker
   * and the athletes-on-plan buttons are disabled until it answers (as on the
   * workout-template issue screen), so what the answer says is shown under the
   * athlete it was made for.
   */
  async function act(
    run: () => Promise<Sent>,
    done: string,
    options: { after?: (payload: Payload, readable: boolean) => void; failed?: (result: Sent | null) => string; unread?: string } = {},
  ) {
    busyNow.current = true;
    setBusy(true);
    setMessage('');
    setHold(null);
    setNotes(null);
    try {
      let result: Sent;
      try {
        result = await run();
      } catch {
        setMessage(options.failed?.(null) ?? WRITE_FAILED);
        return;
      }
      if (!result.ok) {
        setMessage(options.failed?.(result) ?? result.payload.error ?? WRITE_FAILED);
        return;
      }
      // Done, whatever else is true; an answer whose body cannot be read loses the details, never the fact.
      setMessage(!result.readable && options.unread ? options.unread : done);
      options.after?.(result.payload, result.readable);
      await load(chosen.current);
    } finally {
      busyNow.current = false;
      setBusy(false);
    }
  }

  /** A mark changes the day each athlete was last marked, so the list above is read again. */
  const markDone = () => setOnPlanReads((count) => count + 1);

  const mark = (block: PlanBlock, session: PlanSession, state: 'done' | 'skipped') =>
    act(
      () => send('/api/pilot/coach/class-plans/progress', 'POST', {
        block_id: block.block_id,
        block_session_id: session.block_session_id,
        state,
        marked_on: markedOn,
        issue_id: state === 'done' ? issued[session.block_session_id] ?? '' : '',
      }),
      state === 'done' ? 'Marked done.' : 'Marked skipped.',
      { after: markDone },
    );

  const undo = (block: PlanBlock, session: PlanSession) =>
    act(
      () => send('/api/pilot/coach/class-plans/progress', 'DELETE', { block_id: block.block_id, block_session_id: session.block_session_id }),
      'Mark taken back.',
      { after: markDone },
    );

  const issue = (session: PlanSession) => {
    const keyOf = JSON.stringify([chosen.current, session.block_session_id]);
    return act(async () => {
      // One key per issue, kept through every answer that does not say what
      // became of it, so a retry after a 5xx or a lost answer cannot issue
      // twice. Settled, as the workout-template issue screen reads it: issued
      // (201), already issued (200), or the key refused as another workout's.
      if (!(keyOf in issueKeys.current)) issueKeys.current[keyOf] = newRequestKey();
      const key = issueKeys.current[keyOf];
      const result = await send('/api/pilot/workout-templates/issue', 'POST', {
        template_id: session.template?.template_id,
        athlete_id: chosen.current,
        ...(key ? { request_key: key } : {}),
      });
      const settled = result.status === 201
        || (result.status === 200 && result.payload.already_issued === true)
        || (result.status === 409 && result.payload.code === 'WORKOUT_ISSUE_REQUEST_KEY_REUSED');
      if (settled) delete issueKeys.current[keyOf];
      return result;
    }, 'Issued. It is not marked: mark it yourself when it is done.', {
      unread: ISSUE_UNREAD,
      after: (payload, readable) => {
        if (payload.issue_id) setIssued((current) => ({ ...current, [session.block_session_id]: payload.issue_id as string }));
        setHold(holdNoteFrom(payload.hold_warning));
        // Absent below sparring (nothing to show); null, or an answer that could
        // not be read, says the notes could not be checked: unknown is never none.
        if (!readable) setNotes('not_checked');
        else if ('app_notes' in payload) setNotes(readNotesAnswer(payload.app_notes));
      },
      // A 5xx's own text is not repeated, and an unknown outcome is not "nothing happened".
      failed: (result) => {
        if (result === null) return ISSUE_NO_ANSWER;
        if (result.status >= 400 && result.status < 500) return result.payload.error ?? ISSUE_UNKNOWN;
        return ISSUE_UNKNOWN;
      },
    });
  };

  if (!open) {
    return (
      <div className="mt-[var(--s3)]">
        <button type="button" className="btn btn--ghost" onClick={() => setOpen(true)}>See where an athlete is on this plan</button>
      </div>
    );
  }

  return (
    <section className="mt-[var(--s3)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
      <h3 className="t-command text-[length:var(--t-md)]">Where an athlete is on this plan</h3>
      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
        You mark each session done or skipped, and the athlete&apos;s next session is the first one with no mark. The days on a block are targets, not locks.
      </p>

      <div className="mt-[var(--s3)]">
        <h4 className="t-label">Athletes on this plan</h4>
        {onPlan === 'unavailable' && (
          <p role="alert" className="t-body font-semibold text-[color:var(--bone-100)]">
            The athletes on this plan could not be loaded. This is a failure to load, not an empty list.
          </p>
        )}
        {Array.isArray(onPlan) && onPlan.length === 0 && (
          <p className="t-body text-[color:var(--bone-300)]">No athlete has been started on this plan yet.</p>
        )}
        {Array.isArray(onPlan) && onPlan.length > 0 && (
          <ul className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
            {onPlan.map((entry) => (
              <li key={entry.athlete_id}>
                <button
                  type="button"
                  className="btn btn--ghost"
                  aria-pressed={entry.athlete_id === athleteId}
                  disabled={busy}
                  onClick={() => chooseAthlete(entry.athlete_id)}
                >
                  {`${entry.full_name} · ${entry.last_marked_on ? `last marked ${entry.last_marked_on}` : 'nothing marked yet'}`}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="field mt-[var(--s3)]">
        <label htmlFor="planAthlete" className="t-label">Which athlete</label>
        <select
          id="planAthlete"
          className="select"
          value={athleteId}
          disabled={rosterState !== 'loaded' || athletes.length === 0 || busy}
          onChange={(event) => chooseAthlete(event.target.value)}
        >
          <option value="">{rosterState === 'idle' ? 'Loading your athletes...' : 'Choose an athlete'}</option>
          {athletes.map((athlete) => (
            <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
          ))}
        </select>
        {rosterState === 'unavailable' && <RosterFailed onRetry={() => setRosterState('idle')} />}
      </div>

      {message && <p role="status" className="t-body mt-[var(--s3)] font-semibold text-[color:var(--bone-100)]">{message}</p>}
      {hold !== null && hold !== 'unreadable' && (
        <p className="t-body mt-[var(--s2)] font-semibold text-[color:var(--bone-100)]">
          {`This athlete has an active training hold (${hold.scopeLabel}). Issuing was NOT blocked; confirm the hold's scope covers these drills.`}
        </p>
      )}
      {hold === 'unreadable' && (
        <p className="t-body mt-[var(--s2)] font-semibold text-[color:var(--bone-100)]">
          Whether this athlete is under a training hold could not be read; check the training holds record.
        </p>
      )}
      {notes && (
        <div className="mt-[var(--s3)]" data-testid="plan-issue-app-notes">
          <AppNotesList answer={notes} />
        </div>
      )}
      {plans !== null && plans.length === 0 && (
        <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">This athlete has not been started on this plan.</p>
      )}

      {plans?.map((plan, index) => {
        // A plan re-imported as a new version can leave starts on both versions, each numbered from 1, so key and label by position.
        const planKey = `${plan.track_id}-${plan.start_number}`;
        const pick = shown[planKey] ?? plan.next?.block_id ?? plan.blocks[0]?.block_id;
        const block = plan.blocks.find((candidate) => candidate.block_id === pick);
        return (
          <div key={planKey} className="mt-[var(--s4)]">
            {plans.length > 1 && <h4 className="t-label">{`Start ${index + 1}`}</h4>}
            <p className="t-body text-[color:var(--bone-100)]">
              {plan.next
                ? `Next session: week ${plan.next.week}, ${plan.next.day}${plan.next.template ? `, ${plan.next.template.name}${plan.next.template.withdrawn ? " (withdrawn)" : ""}` : ''}`
                : 'No session without a mark is left in this plan.'}
            </p>
            <p className="t-body text-[color:var(--bone-300)]">
              {plan.last_marked_on ? `Last marked on ${plan.last_marked_on}` : 'Nothing has been marked yet.'}
            </p>

            <div className="field mt-[var(--s3)]">
              <label htmlFor={`block-${planKey}`} className="t-label">Show block</label>
              <select
                id={`block-${planKey}`}
                className="select"
                value={pick}
                onChange={(event) => setShown((current) => ({ ...current, [planKey]: event.target.value }))}
              >
                {plan.blocks.map((candidate) => (
                  <option key={candidate.block_id} value={candidate.block_id}>{`${candidate.title} (${candidate.status})`}</option>
                ))}
              </select>
            </div>
            <div className="field mt-[var(--s3)]">
              <label htmlFor="markedOn" className="t-label">Marked on</label>
              <input id="markedOn" type="date" className="input" value={markedOn} onChange={(event) => setMarkedOn(event.target.value)} />
            </div>

            {block && (
              <>
                <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
                  {`Target: ${block.starts_on} to ${block.ends_on}. `}
                  {block.sessions.length === 0 && 'This block lists no sessions.'}
                </p>
                <ul>
                  {block.sessions.map((session) => (
                    <SessionRow
                      key={session.block_session_id}
                      session={session}
                      isNext={plan.next?.block_session_id === session.block_session_id}
                      issued={issued[session.block_session_id] ?? session.issue_id ?? undefined}
                      busy={busy}
                      onMark={(state) => void mark(block, session, state)}
                      onUndo={() => void undo(block, session)}
                      onIssue={() => void issue(session)}
                    />
                  ))}
                </ul>
                <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
                  {(block.status === 'active' || block.status === 'draft') && (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => void act(() => send('/api/pilot/coach/class-plans/advance', 'POST', { block_id: block.block_id }), 'Block completed, and the next block opened if it was a draft.')}
                    >
                      Complete this block and open the next
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn--ghost"
                    disabled={busy}
                    onClick={() => void act(() => send('/api/pilot/coach/class-plans/redate', 'POST', { block_id: block.block_id }), 'The remaining blocks now start from today.')}
                  >
                    Re-date the rest from today
                  </button>
                </div>
              </>
            )}
          </div>
        );
      })}

      <div className="mt-[var(--s4)]">
        <button type="button" className="btn btn--ghost" onClick={() => setOpen(false)}>Close</button>
      </div>
    </section>
  );
}
