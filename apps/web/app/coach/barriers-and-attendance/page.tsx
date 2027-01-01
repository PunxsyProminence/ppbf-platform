'use client';

import { useEffect, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import RefusalStamp from '@/components/RefusalStamp';
import BackHome from '@/components/BackHome';
import ClusterNav from '@/components/ClusterNav';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { gymDayIso } from '@/src/lib/gymTime';

import s from './BusTimetable.module.css';

// BARRIERS AND ATTENDANCE -- the page over `/api/pilot/coach/barrier-attendance`
// (lane BARRIER-1b, CAP-AD-006; OVERWATCH: GO on #2518).
//
// For the whole gym, one complete past quarter at a time: for each barrier a
// family can report, the attendance of athletes whose family reported it that
// quarter beside athletes whose family did not. Grouped figures only: what is
// counted and held back is the server's (barrierAttendance.ts). A barrier whose
// groups are not both 5 or more reads "Fewer than 5 athletes" and shows no
// figure. The page names no one, links to no athlete, and says the figures went
// together, not that one caused the other. Nothing here writes.

const KIND_WORDS: Record<string, string> = {
  // The coach workspace's words for the two kinds (CoachWorkspace.tsx).
  home_barrier: 'Something at home',
  transportation_barrier: 'Getting to the gym',
};

const QUARTERS_OFFERED = 8;

interface GroupFigures {
  athletes: number;
  days_present_per_athlete: number;
  present_share: number;
}

interface KindFigures {
  kind: string;
  status: 'available' | 'unavailable' | 'insufficient_data';
  reported: GroupFigures | null;
  not_reported: GroupFigures | null;
}

interface BarrierAttendance {
  quarter: string;
  from: string;
  to: string;
  minimum_group_size: number;
  kinds: KindFigures[];
}

/** The last complete calendar quarters before `today`, newest first, as YYYY-Qn. */
function completePastQuarters(today: string, count: number): string[] {
  const year = Number(today.slice(0, 4));
  const current = Math.floor((Number(today.slice(5, 7)) - 1) / 3);
  const quarters: string[] = [];
  for (let back = 1; back <= count; back += 1) {
    const index = year * 4 + current - back;
    quarters.push(`${Math.floor(index / 4)}-Q${(index % 4) + 1}`);
  }
  return quarters;
}

// The minimum group (boardSummary.ts BOARD_MINIMUM_COHORT_SIZE). The page holds it too, so a
// server regression or a crafted answer cannot put a number for a smaller group on screen.
const MINIMUM_GROUP = 5;

function isGroup(value: unknown, minimum: number): value is GroupFigures {
  const group = value as Partial<GroupFigures> | null;
  return typeof group === 'object' && group !== null && typeof group.athletes === 'number'
    && Number.isInteger(group.athletes) && group.athletes >= minimum
    && typeof group.days_present_per_athlete === 'number' && typeof group.present_share === 'number';
}

/**
 * The answer has the shape the route sends, or the page says it could not read it: the gym-wide
 * scope, a minimum group of at least 5, each of the two known kinds once, and figures only for a
 * kind whose two groups are both at or above the minimum.
 */
function isBarrierAttendance(value: unknown): value is BarrierAttendance {
  const answer = value as Partial<BarrierAttendance> & { scope?: unknown } | null;
  if (typeof answer !== 'object' || answer === null || answer.scope !== 'organization_aggregate'
    || typeof answer.quarter !== 'string' || typeof answer.minimum_group_size !== 'number'
    || answer.minimum_group_size < MINIMUM_GROUP || !Array.isArray(answer.kinds)) return false;
  const minimum = answer.minimum_group_size;
  const kinds = answer.kinds.map((kind: Partial<KindFigures>) => kind.kind);
  return kinds.length === Object.keys(KIND_WORDS).length
    && Object.keys(KIND_WORDS).every((known) => kinds.filter((kind) => kind === known).length === 1)
    && answer.kinds.every((kind: Partial<KindFigures>) => (kind.status === 'available'
      ? isGroup(kind.reported, minimum) && isGroup(kind.not_reported, minimum)
      : (kind.status === 'unavailable' || kind.status === 'insufficient_data')
        && kind.reported === null && kind.not_reported === null));
}

/** One page, two drawings: the reads, the figures and the words are the same lines, and only what they are drawn on is chosen. */
const drawnFor = (newLook: boolean) => (old: string, timetable: string) => ({ className: newLook ? timetable : old });

function GroupColumn({ title, group, newLook }: { title: string; group: GroupFigures; newLook: boolean }) {
  const draw = drawnFor(newLook);
  return (
    <div {...(newLook ? { className: s.group } : {})}>
      <h3 {...draw('t-eyebrow', s.who)}>{title}</h3>
      <dl {...draw('mt-[var(--s3)] space-y-[var(--s3)]', s.line)}>
        <div>
          <dt {...draw('t-body text-[length:var(--t-md)] text-[color:var(--bone-300)]', s.what)}>Athletes</dt>
          <dd {...draw('t-data t-data--lg', s.figure)}>{group.athletes}</dd>
        </div>
        <div>
          <dt {...draw('t-body text-[length:var(--t-md)] text-[color:var(--bone-300)]', s.what)}>Days present per athlete</dt>
          <dd {...draw('t-data t-data--lg', s.figure)}>{group.days_present_per_athlete.toFixed(1)}</dd>
        </div>
        <div>
          <dt {...draw('t-body text-[length:var(--t-md)] text-[color:var(--bone-300)]', s.what)}>Present on marked days</dt>
          <dd {...draw('t-data t-data--lg', s.figure)}>{Math.round(group.present_share * 100)}%</dd>
        </div>
      </dl>
    </div>
  );
}

function KindCard({ figures, minimum, newLook }: { figures: KindFigures; minimum: number; newLook: boolean }) {
  const name = KIND_WORDS[figures.kind];
  const draw = drawnFor(newLook);
  return (
    <li {...draw('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', s.route)}>
      <h2 {...draw('font-semibold text-[length:var(--t-lg)] text-[color:var(--bone-100)]', s.blind)}>{newLook ? <span>{name}</span> : name}</h2>
      {figures.status === 'available' && figures.reported && figures.not_reported ? (
        <div {...draw('mt-[var(--s4)] grid gap-[var(--s5)] sm:grid-cols-2', s.groups)}>
          <GroupColumn title="Family reported it" group={figures.reported} newLook={newLook} />
          <GroupColumn title="Did not report it" group={figures.not_reported} newLook={newLook} />
        </div>
      ) : (
        <p {...draw('t-body mt-[var(--s4)] text-[length:var(--t-md)]', s.pasted)}>
          {figures.status === 'unavailable'
            ? 'No athlete has a present or absent day in this quarter.'
            : `Fewer than ${minimum} athletes in a group, so no figures are shown for this barrier.`}
        </p>
      )}
    </li>
  );
}

export default function BarriersAndAttendancePage() {
  // In the new look this is the timetable from the bus stop, in its steel case, with the road map behind it.
  const newLook = useRoomLook('gettingHere') === 'new';
  const draw = drawnFor(newLook);
  // Read once, when the page opens: the gym's day decides which quarters are complete.
  const [quarters] = useState(() => completePastQuarters(gymDayIso() ?? new Date().toISOString().slice(0, 10), QUARTERS_OFFERED));
  const [quarter, setQuarter] = useState(quarters[0]);
  const [answer, setAnswer] = useState<BarrierAttendance | null>(null);
  const [refused, setRefused] = useState<'signed_out' | 'wrong_door' | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/coach/barrier-attendance?quarter=${encodeURIComponent(quarter)}`,
          { credentials: 'include', signal: controller.signal },
        );
        if (response.status === 401 || response.status === 403) {
          setRefused(response.status === 401 ? 'signed_out' : 'wrong_door');
          return;
        }
        if (!response.ok) throw new Error('read failed');
        const payload: unknown = await response.json();
        if (controller.signal.aborted) return;
        if (!isBarrierAttendance(payload) || payload.quarter !== quarter) throw new Error('unexpected answer');
        setAnswer(payload);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    })();
    return () => controller.abort();
  }, [quarter]);

  const timetable = (
    <>
      <label {...draw('t-body block text-[length:var(--t-md)]', s.when)} htmlFor="barrier-quarter">Quarter</label>
      <select
        id="barrier-quarter"
        {...draw('select input--kiosk mt-[var(--s2)] mb-[var(--s5)] min-h-[var(--tap)] text-[length:var(--t-md)]', `select input--kiosk ${s.pick}`)}
        value={quarter}
        onChange={(event) => {
          setAnswer(null);
          setFailed(false);
          setQuarter(event.target.value);
        }}
      >
        {quarters.map((option) => <option key={option} value={option}>{option.replace('-', ' ')}</option>)}
      </select>

      {refused ? (
        <RefusalStamp
          kind={refused}
          detail={refused === 'signed_out'
            ? 'sign in again to read barriers and attendance'
            : 'barriers and attendance are read by a coach or the gym admin of this gym'}
          className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)]"
        />
      ) : failed ? (
        <div className="alert alert--warning" role="alert">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <div className="alert-body">
            <p className="alert-title">Failed</p>
            <p className="alert-msg">Could not read barriers and attendance, so no figures are shown.</p>
          </div>
        </div>
      ) : !answer || answer.quarter !== quarter ? (
        <div className="flex justify-center py-[var(--s7)]">
          <span className="working">Reading the attendance record...</span>
        </div>
      ) : (
        <>
          <p {...draw('t-body mb-[var(--s4)] text-[length:var(--t-md)]', s.valid)}>
            Calendar quarter: {formatCalendarDay(answer.from)} to {formatCalendarDay(answer.to)}.
          </p>
          <ul {...draw('space-y-[var(--s4)]', s.routes)}>
            {answer.kinds.map((figures) => (
              <KindCard key={figures.kind} figures={figures} minimum={answer.minimum_group_size} newLook={newLook} />
            ))}
          </ul>
        </>
      )}

      <p {...draw('t-body mt-[var(--s5)] text-[length:var(--t-md)] text-[color:var(--bone-300)]', s.small)}>
        This shows what went together, not what caused what. It names no one and changes no plan.
        Counted: athletes with at least one present or absent day in the quarter in the gym&rsquo;s
        attendance record; excused days are left out, and open-gym &ldquo;here&rdquo; taps are not counted
        here (they count as coming on Stopped Coming only). &ldquo;Present on marked days&rdquo; is the group&rsquo;s present days over all its present and
        absent days together. A family&rsquo;s report counts in the quarter it was sent; a barrier note staff
        wrote is left out, though an older one saved before the app recorded who wrote a note cannot be told
        apart and counts. An athlete whose family reported a
        barrier but who has no present or absent day in the quarter is in neither group.
      </p>
    </>
  );

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div {...draw('mx-auto w-full max-w-4xl', s.room)}>
          <header {...draw('mb-[var(--s5)]', s.top)}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 className="t-command mt-[var(--s3)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>Barriers and attendance</h1>
            <ClusterNav cluster="who-needs-me" />
            <p {...draw('t-body mt-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-300)]', s.says)}>
              For the whole gym, one quarter at a time: attendance of athletes whose family reported a barrier
              that quarter, beside athletes whose family did not.
            </p>
          </header>

          {newLook ? <div className={s.stand} data-paper>{timetable}</div> : timetable}

          <div className={newLook ? undefined : 'mt-[var(--s5)]'}>
            <BackHome className="btn btn--ghost min-h-[var(--tap)] text-[length:var(--t-md)]" />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
