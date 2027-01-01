'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import RoleStandaloneView from '@/components/RoleStandaloneView';
import AthleteRecordLinks from '@/components/AthleteRecordLinks';
import BehaviourPairShare from '@/components/BehaviourPairShare';
import BehaviourPatternReview from '@/components/BehaviourPatternReview';
import BehaviourReportsList from '@/components/BehaviourReportsList';
import ConfidenceEntries from '@/components/ConfidenceEntries';
import FrustrationResponses from '@/components/FrustrationResponses';
import ResetEntries from '@/components/ResetEntries';
import { GoalDetail, SessionDetail } from '@/components/RecordDetails';
import { PASSBOOK_PAGE } from '@/components/athleteRecordPages';
import { takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { apiBase } from '@/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';
import { OPEN_GAP_STATUSES } from '@/src/lib/routeChangeProposals';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';
import OpenBook, { BookPage } from './OpenBook';
import s from './OpenBook.module.css';

/*
 * ONE athlete's Passbook, for staff (work order N7-01).
 *
 * A coach picks an athlete from the athletes they may act on
 * (/api/pilot/coach/athletes, the same picker /coach/assessments uses) and
 * reads that one book from GET /api/pilot/passbook?athlete_id=. The endpoint
 * takes exactly one athlete and runs assertActorCanAccessAthlete on it; this
 * page never asks for more than one book, and there is no gym-wide view.
 *
 * What is shown is what the server returned, with two deliberate omissions:
 * account identifiers (coach_id, coach_account_id) and date of birth are not
 * rendered, because nothing on this page needs them. Gap wording is rendered
 * as sent: the server gives family readers the family wording
 * (getAthletePassbook), and this page is staff-only.
 *
 * A link that names an athlete (Passbook Gaps' "Open passbook") opens this
 * page on that athlete through the page-memory hand-off, never the address
 * (Overwatch ruling on #1474, Q2 = C; lane AS-11 Q3 = A). The athlete is
 * chosen only when the coach's own roster lists them; anything else opens the
 * page with nobody chosen, and nothing is fetched. The page no longer reads
 * ?athlete_id= from its address, so an old link that carries one opens the
 * picker.
 *
 * A session or goal row opens one record by its id (lane REC, REC-1; plan
 * #2394): sessions/get with that session's coach reviews, and goals/get. One
 * of each is open at a time; choosing another athlete closes them, and the
 * detail drops any answer that lands after it closed (RecordDetails.tsx).
 */

interface AuthorizedAthlete {
  athlete_id: string;
  full_name: string;
}

interface Passbook {
  athlete: { athlete_id: string; full_name: string; weight_class: string; gym_status: string };
  pages: {
    attendance: Array<{ attendance_id: string; attendance_date: string; status: string; stamp_code: string | null; notes?: string }>;
    sessions: Array<{ session_id: string; date: string; rpe: number | null; notes?: string; completed_flag: boolean }>;
    readiness: Array<{ readiness_id: string; score: number; category: string; measured_at: string }>;
    // An own-words goal (achievements.ts createPersonalGoal) has an empty metric
    // and may have no target date.
    goals: Array<{ goal_id: string; title: string; target_date: string | null; metric: string; status: string }>;
    corner: {
      guardians: Array<{ parent_id: string; full_name: string; relationship_to_athlete: string }>;
      observations: Array<{ note_id: string; note_type: string; note_text: string; created_at: string }>;
    };
    progression_gaps: Array<{
      gap_id: string;
      gap_type: string;
      gap_description: string;
      severity: string;
      status: string;
      created_at: string;
    }>;
  };
}

type BookState = 'idle' | 'loading' | 'loaded' | 'refused' | 'missing' | 'unavailable';

const humanize = (value: string) => value.replace(/_/g, ' ');
const day = (value: string) => formatGymDay(value) ?? value;

const SEVERITIES = ['critical', 'high', 'medium', 'low'];

/**
 * The gaps' tab in the new look (Look Overwatch on #3172): how many are open and the highest severity among those, as the
 * record words them: "2 open · high". A completed gap does not count. A severity this page has no order for is said
 * beside the highest, and a gap that is neither open nor completed is counted under its own word.
 */
function gapsAtAGlance(gaps: Passbook['pages']['progression_gaps']): string {
  const open = gaps.filter((gap) => OPEN_GAP_STATUSES.includes(gap.status)).map((gap) => gap.severity);
  const highest = SEVERITIES.find((one) => open.includes(one));
  const unknown = [...new Set(open.filter((one) => !SEVERITIES.includes(one)))];
  const others = gaps.map((gap) => gap.status).filter((status) => status !== 'completed' && !OPEN_GAP_STATUSES.includes(status));
  return [
    ...(open.length > 0 ? [`${open.length} open`, highest, ...unknown] : []),
    ...[...new Set(others)].map((status) => `${others.filter((one) => one === status).length} ${humanize(status)}`),
  ].filter(Boolean).join(' · ');
}

function Page({ title, empty, newLook, children }: { title: string; empty: boolean; newLook: boolean; children: React.ReactNode }) {
  return (
    <section className={newLook ? s.part : 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s3)]'}>
      <h2 className={newLook ? undefined : 't-eyebrow'}>{title}</h2>
      {empty ? <p className="t-body text-[color:var(--bone-300)]">Nothing recorded.</p> : children}
    </section>
  );
}

/** Opens or closes one record under its row; the row's words name it for a screen reader. */
function OpenToggle({ open, controls, what, onToggle }: { open: boolean; controls: string; what: string; onToggle: () => void }) {
  return (
    <button type="button" className="btn btn--ghost btn--tap" aria-expanded={open} aria-controls={controls} onClick={onToggle}>
      {open ? 'Close' : 'Open'}
      <span className="sr-only">{` ${what}`}</span>
    </button>
  );
}

export default function CoachPassbookPage() {
  // The new look (OpenBook.tsx) is the same page in other clothes.
  const newLook = useRoomLook('athleteBook') === 'new';
  const [athletes, setAthletes] = useState<AuthorizedAthlete[]>([]);
  const [rosterState, setRosterState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [athleteId, setAthleteId] = useState('');
  const [book, setBook] = useState<Passbook | null>(null);
  const [bookState, setBookState] = useState<BookState>('idle');
  // The one session and the one goal opened on this book, by id.
  const [openSession, setOpenSession] = useState<string | null>(null);
  const [openGoal, setOpenGoal] = useState<string | null>(null);

  // The latest selection. A response to any earlier one (a slow load for an
  // athlete the coach has since switched away from, or an older request for
  // the same athlete) is dropped, so one athlete's book never renders under
  // another's name and a late failure never hides a newer book.
  const latestRequest = useRef(0);

  // The athlete a link handed to this page: undefined until it is taken (once,
  // on the first mount), then the id or null until the roster answers.
  const arrivalAthleteRef = useRef<string | null | undefined>(undefined);

  const selectAthlete = useCallback(async (id: string) => {
    const request = ++latestRequest.current;
    const stale = () => latestRequest.current !== request;
    setAthleteId(id);
    setBook(null);
    setOpenSession(null);
    setOpenGoal(null);
    if (!id) {
      setBookState('idle');
      return;
    }
    setBookState('loading');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/passbook?athlete_id=${encodeURIComponent(id)}`, {
        method: 'GET',
        credentials: 'include',
      });
      if (stale()) return;
      if (response.status === 403) {
        setBookState('refused');
        return;
      }
      if (response.status === 404) {
        setBookState('missing');
        return;
      }
      if (!response.ok) throw new Error('passbook');
      const payload = (await response.json()) as { passbook?: Passbook };
      if (stale()) return;
      // A book for a different athlete than the one asked for is not shown.
      if (!payload.passbook?.pages || payload.passbook.athlete?.athlete_id !== id) throw new Error('passbook');
      setBook(payload.passbook);
      setBookState('loaded');
    } catch {
      if (stale()) return;
      setBookState('unavailable');
    }
  }, []);

  useEffect(() => {
    if (arrivalAthleteRef.current === undefined) arrivalAthleteRef.current = takeArrivalAthlete(PASSBOOK_PAGE);
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/athletes`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('roster');
        const items = ((await response.json()) as { items?: AuthorizedAthlete[] }).items ?? [];
        setAthletes(items);
        setRosterState('loaded');
        // The roster is the server's answer to whom this coach may read: an
        // athlete it does not list is not chosen, and nothing is fetched.
        const arriving = arrivalAthleteRef.current;
        arrivalAthleteRef.current = null;
        if (arriving && items.some((a) => a.athlete_id === arriving)) void selectAthlete(arriving);
      } catch (error) {
        if ((error as { name?: string }).name === 'AbortError') return;
        setAthletes([]);
        setRosterState('unavailable');
      }
    })();
    return () => controller.abort();
  }, [selectAthlete]);

  const pages = book?.pages;
  /* The behaviour reports' recurring patterns at a dated review point, read only and staff only
     (lane FPR-1, CAP-O-018; OD-2026-11-21-004 LL-Q2 A). In the new look they stand on the reports' own page. */
  const patterns = book
    ? <BehaviourPatternReview key={`patterns-${book.athlete.athlete_id}`} athleteId={book.athlete.athlete_id} />
    : null;

  return (
    <RoleStandaloneView
      roleLabel="Coach Workspace"
      routeLabel="/coach/passbook"
      allowedRoles={['coach', 'admin']}
      room="floor"
      showShellHeader={false}
    >
      <div className={newLook ? s.desk : 'space-y-[var(--s5)]'}>
        <header data-kept="" className={newLook ? s.top : 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)]'}>
          {newLook ? null : <p className="t-eyebrow">Records</p>}
          <h1 className={newLook ? s.title : 't-command mt-[var(--s3)] text-[length:var(--t-xl)]'}>Passbook</h1>
          <div className={newLook ? undefined : 'mt-[var(--s3)]'}><BackHome /></div>
          <p className={newLook ? 't-body' : 't-body mt-[var(--s3)] text-[color:var(--bone-300)]'}>
            One athlete&apos;s book: attendance, sessions, readiness, goals, their corner and progression gaps.
          </p>
        </header>

        <section {...(newLook
          ? { className: s.pick, 'data-paper': true }
          : { className: 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]' })}
        >
          <div className="field">
            <label htmlFor="passbookAthlete" className="t-label">Which athlete</label>
            <select
              id="passbookAthlete"
              value={athleteId}
              onChange={(event) => void selectAthlete(event.target.value)}
              disabled={rosterState !== 'loaded' || athletes.length === 0}
              className="select"
            >
              <option value="">{rosterState === 'loading' ? 'Loading your athletes...' : 'Choose an athlete'}</option>
              {athletes.map((item) => (
                <option key={item.athlete_id} value={item.athlete_id}>{item.full_name}</option>
              ))}
            </select>
          </div>
          {rosterState === 'unavailable' && (
            <p role="alert" className="t-body text-[color:var(--restricted-ink)]">
              Your athletes could not be loaded. This is not a statement that you have none — reload and try again.
            </p>
          )}
          {rosterState === 'loaded' && athletes.length === 0 && (
            <p className="t-body text-[color:var(--bone-300)]">No athletes are available to choose.</p>
          )}
          {bookState === 'loading' && <p className="t-body">Loading…</p>}
          {bookState === 'refused' && (
            <p role="alert" className="t-body text-[color:var(--restricted-ink)]">
              You do not have access to this athlete&apos;s passbook.
            </p>
          )}
          {bookState === 'missing' && (
            <p className="t-body text-[color:var(--bone-300)]">No passbook was found for this athlete.</p>
          )}
          {bookState === 'unavailable' && (
            <p role="alert" className="t-body text-[color:var(--restricted-ink)]">
              This passbook could not be loaded. Reload and try again.
            </p>
          )}
        </section>

        {book && pages && bookState === 'loaded' && (
          <>
            <OpenBook
              key={book.athlete.athlete_id}
              drawn={newLook}
              tabs={[
                { id: 'sessions', name: 'Sessions', empty: pages.sessions.length === 0 },
                { id: 'readiness', name: 'Readiness', empty: pages.readiness.length === 0 },
                { id: 'goals', name: 'Goals', empty: pages.goals.length === 0 },
                { id: 'corner', name: 'Corner', empty: pages.corner.guardians.length === 0 && pages.corner.observations.length === 0 },
                { id: 'gaps', name: 'Progression gaps', empty: pages.progression_gaps.length === 0, says: gapsAtAGlance(pages.progression_gaps) },
                // These read for themselves, and say for themselves what came back.
                { id: 'behaviour', name: 'Behaviour' },
                { id: 'head', name: 'Head' },
              ]}
              left={(
                <>
            <section data-kept="" className={newLook ? undefined : 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)]'}>
              <h2 id="passbook-athlete-name" className={newLook ? s.name : 't-command text-[length:var(--t-lg)]'}>{book.athlete.full_name}</h2>
              <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                {book.athlete.weight_class || 'No weight class recorded'} · {humanize(book.athlete.gym_status)}
              </p>
              {/* The rest of this athlete's record, each page opened on them
                  (lane AS-11, CF-15). The id is the book's own, which the
                  server returned for the athlete asked for. */}
              <AthleteRecordLinks athleteId={book.athlete.athlete_id} labelledBy="passbook-athlete-name" />
            </section>

            <Page newLook={newLook} title="Attendance" empty={pages.attendance.length === 0}>
              {newLook && pages.attendance.length > 8 ? <p className={s.hint}>{pages.attendance.length} on record. Scroll the list if some are out of sight.</p> : null}
              <ul className={newLook ? s.days : 'space-y-[var(--s1)]'} {...(newLook ? { tabIndex: 0, 'aria-label': 'Attendance' } : {})}>
                {pages.attendance.map((a) => (
                  <li key={a.attendance_id}>
                    {day(a.attendance_date)}: {newLook ? <b>{a.stamp_code ?? a.status}</b> : <span className="font-semibold">{a.stamp_code ?? a.status}</span>}
                    {a.notes ? <span className="text-[color:var(--bone-300)]"> — {a.notes}</span> : null}
                  </li>
                ))}
              </ul>
            </Page>
                </>
              )}
            >
            <BookPage tab="sessions">
            <Page newLook={newLook} title="Sessions" empty={pages.sessions.length === 0}>
              <ul className="space-y-[var(--s1)]">
                {pages.sessions.map((s) => (
                  <li key={s.session_id} className="space-y-[var(--s2)]">
                    <div className="flex flex-wrap items-center justify-between gap-[var(--s2)]">
                      <span>
                        {day(s.date)}: {s.completed_flag ? 'completed' : 'not completed'} ·{' '}
                        {s.rpe === null ? 'RPE not recorded' : `RPE ${s.rpe}`}
                        {s.notes ? <span className="text-[color:var(--bone-300)]"> — {s.notes}</span> : null}
                      </span>
                      <OpenToggle
                        open={openSession === s.session_id}
                        controls={`passbook-session-${s.session_id}`}
                        what={`session of ${day(s.date)}`}
                        onToggle={() => setOpenSession(openSession === s.session_id ? null : s.session_id)}
                      />
                    </div>
                    {openSession === s.session_id ? (
                      <div id={`passbook-session-${s.session_id}`} className="rounded-[var(--r-md)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                        <SessionDetail key={`${book.athlete.athlete_id}:${s.session_id}`} sessionId={s.session_id} athleteId={book.athlete.athlete_id} reader="staff" />
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Page>
            </BookPage>

            <BookPage tab="readiness">
            <Page newLook={newLook} title="Readiness" empty={pages.readiness.length === 0}>
              <ul className="space-y-[var(--s1)]">
                {pages.readiness.map((r) => (
                  <li key={r.readiness_id}>
                    {day(r.measured_at)}: <span className="font-semibold">{r.score}</span> {humanize(r.category)}
                  </li>
                ))}
              </ul>
            </Page>
            </BookPage>

            <BookPage tab="goals">
            <Page newLook={newLook} title="Goals" empty={pages.goals.length === 0}>
              <ul className="space-y-[var(--s1)]">
                {pages.goals.map((g) => (
                  <li key={g.goal_id} className="space-y-[var(--s2)]">
                    <div className="flex flex-wrap items-center justify-between gap-[var(--s2)]">
                      <span>
                        <span className="font-semibold">{g.title}</span>
                        {g.metric ? ` · ${g.metric}` : ''}
                        {g.target_date ? ` · by ${day(g.target_date)}` : ' · no target date'} · {humanize(g.status)}
                      </span>
                      <OpenToggle
                        open={openGoal === g.goal_id}
                        controls={`passbook-goal-${g.goal_id}`}
                        what={`goal ${g.title}`}
                        onToggle={() => setOpenGoal(openGoal === g.goal_id ? null : g.goal_id)}
                      />
                    </div>
                    {openGoal === g.goal_id ? (
                      <div id={`passbook-goal-${g.goal_id}`} className="rounded-[var(--r-md)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                        <GoalDetail key={`${book.athlete.athlete_id}:${g.goal_id}`} goalId={g.goal_id} athleteId={book.athlete.athlete_id} />
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Page>
            </BookPage>

            <BookPage tab="corner">
            <Page
              newLook={newLook}
              title="Corner"
              empty={pages.corner.guardians.length === 0 && pages.corner.observations.length === 0}
            >
              {pages.corner.guardians.length > 0 && (
                <ul className="space-y-[var(--s1)]">
                  {pages.corner.guardians.map((g) => (
                    <li key={g.parent_id}>{g.full_name} ({humanize(g.relationship_to_athlete)})</li>
                  ))}
                </ul>
              )}
              {pages.corner.observations.length > 0 && (
                <ul className="space-y-[var(--s2)]">
                  {pages.corner.observations.map((o) => (
                    <li key={o.note_id}>
                      <span className="t-label">{humanize(o.note_type)} · {day(o.created_at)}</span>
                      <span className="block">{o.note_text}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Page>
            </BookPage>

            <BookPage tab="gaps">
            <Page newLook={newLook} title="Progression gaps" empty={pages.progression_gaps.length === 0}>
              <ul className="space-y-[var(--s2)]">
                {pages.progression_gaps.map((g) => (
                  <li key={g.gap_id}>
                    <span className="font-semibold">{humanize(g.gap_type)}</span> — {g.gap_description}
                    <span className="block text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                      {g.severity} · {humanize(g.status)} · opened {day(g.created_at)}
                    </span>
                  </li>
                ))}
              </ul>
            </Page>
            </BookPage>

            {/* What coaches reported this athlete did, read only and staff only
                (lane REC, REC-2; OD-2026-10-17-022 ruling 2). One read per book. */}
            <BookPage tab="behaviour">
              <BehaviourReportsList key={book.athlete.athlete_id} athleteId={book.athlete.athlete_id} />
              {newLook ? patterns : null}
            </BookPage>

            <BookPage tab="head">

            {/* A coach's entries on how this athlete responded to frustration, staff only (FRUST-1c). */}
            <FrustrationResponses key={`frustration-${book.athlete.athlete_id}`} athleteId={book.athlete.athlete_id} />

            {/* A coach's entries on how this athlete reset after a setback, staff only (RESET-1c). */}
            <ResetEntries key={`reset-${book.athlete.athlete_id}`} athleteId={book.athlete.athlete_id} />

            {/* A coach's entries on how sure of themselves this athlete looked, staff only (CONF-1c). */}
            <ConfidenceEntries key={`confidence-${book.athlete.athlete_id}`} athleteId={book.athlete.athlete_id} />
            </BookPage>

            {newLook ? null : patterns}
            </OpenBook>

            {/* The signed-in coach's own pairs against the double-coding share, every athlete's sessions, staff only
                (ALGO-PAIR-SHARE-WARN, #3005). */}
            <BehaviourPairShare />
          </>
        )}
      </div>
    </RoleStandaloneView>
  );
}
