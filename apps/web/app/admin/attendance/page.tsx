"use client";

import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import RoleSessionGate from '@/components/RoleSessionGate';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import { formatGymDateShort, formatGymDateTimeShort, formatGymDayShort, gymDayIso } from '@/src/lib/gymTime';
import BackHome from '@/components/BackHome';
import RoleLink from '@/components/RoleLink';

import s from './SignInSheet.module.css';

interface AttendanceAthleteSummary {
  athlete_id: string;
  full_name: string;
  present_count: number;
  absent_count: number;
  excused_count: number;
  total_marked: number;
  last_marked_at: string | null;
  attendance_rate: number | null;
}

interface WeeklyAttendanceTrendRow {
  week_start: string;
  present_count: number;
  absent_count: number;
  excused_count: number;
  total_marked: number;
  attendance_rate: number | null;
}

// The class report's rows and totals (RP-02), as GET
// /api/pilot/scheduler/attendance-summary?report=classes answers them.
interface ClassReportRow {
  class_id: string;
  title: string;
  start_at: string;
  status: 'open' | 'full' | 'cancelled';
  registered_count: number;
  present_count: number;
  absent_count: number;
  excused_count: number;
  unmarked_count: number;
  attendance_rate: number | null;
}

interface ClassReportTotals {
  classes: number;
  cancelled: number;
  registered_count: number;
  present_count: number;
  absent_count: number;
  excused_count: number;
  unmarked_count: number;
  attendance_rate: number | null;
}

const TREND_WEEKS = 8;

function formatWeekLabel(weekStart: string): string {
  return formatGymDayShort(weekStart) ?? weekStart;
}

function formatRate(rate: number | null): string {
  if (rate === null) return 'Unavailable';
  return `${Math.round(rate * 100)}%`;
}

function formatLastMarked(value: string | null): string {
  if (!value) return 'Never';
  return formatGymDateShort(value) ?? value;
}

// Sorts athletes with a real rate first (worst attendance first, so a coach
// or admin sees who needs attention without hunting for them), and pushes
// never-marked athletes to the bottom under their own heading rather than
// interleaving "0%" (a real, bad number) with "no data yet" (not a number at
// all) -- collapsing those two would be exactly the fabrication this
// dashboard exists to avoid.
function sortSummary(items: AttendanceAthleteSummary[]): AttendanceAthleteSummary[] {
  const withRate = items.filter((item) => item.attendance_rate !== null).sort((a, b) => (a.attendance_rate ?? 0) - (b.attendance_rate ?? 0));
  const withoutRate = items.filter((item) => item.attendance_rate === null).sort((a, b) => a.full_name.localeCompare(b.full_name));
  return [...withRate, ...withoutRate];
}

/** A calendar day moved by whole days, on the calendar (no time zone involved). */
function shiftDay(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, date! + days)).toISOString().slice(0, 10);
}

/** The last 30 gym days, ending today (RP-01 Q3 default A). */
function defaultReportPeriod(): { from: string; to: string } {
  const today = gymDayIso(Date.now()) ?? new Date().toISOString().slice(0, 10);
  return { from: shiftDay(today, -29), to: today };
}

/*
 * THE ATTENDANCE-BY-ATHLETE REPORT (RP-01). A dated CSV of the same counts this
 * page shows, for a period the coach or admin picks, counted by the day each
 * class was on in gym time. The download asks the server for the file; a
 * refused or failed one says so here and saves nothing.
 */
function AttendanceReportDownload({ book }: { book: boolean }) {
  const [period, setPeriod] = useState(defaultReportPeriod);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const busyRef = useRef(false);

  async function download() {
    if (busyRef.current) return;
    // Cleared first, so the same message said twice is announced twice.
    setFailure('');
    if (!period.from || !period.to || period.from > period.to) {
      setTimeout(() => setFailure('Choose a From date on or before the To date.'), 0);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setFailure('');
    try {
      const params = new URLSearchParams({ from: period.from, to: period.to, format: 'csv' });
      const response = await fetch(`${apiBase()}/api/pilot/scheduler/attendance-summary?${params}`, {
        credentials: 'include',
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'The report could not be made.');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `attendance-by-athlete_${period.from}_${period.to}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      // Released after the click has handed the file over; revoking in the same
      // tick can cancel the download in some browsers.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setFailure(error instanceof Error && error.message ? error.message : 'The report could not be made.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-label="Attendance report" className={book ? s.slip : 'mt-[var(--s5)] border border-[color:var(--hide-700)] bg-[var(--hide-900)] px-[var(--s4)] py-[var(--s4)]'} data-paper={book ? true : undefined}>
      <p className={book ? s.named : 't-eyebrow'}>Report by athlete</p>
      <p className="t-body mt-[var(--s2)]">
        Present, absent and excused counts for each athlete, by the day each class was on. The rate leaves out
        excused marks, and is blank when there is nothing to count.
      </p>
      <div className="mt-[var(--s3)] flex flex-wrap items-end gap-[var(--s3)]">
        <label className="field">
          <span className="t-label">From</span>
          <input
            type="date"
            value={period.from}
            onChange={(event) => setPeriod((current) => ({ ...current, from: event.target.value }))}
            className="input"
          />
        </label>
        <label className="field">
          <span className="t-label">To</span>
          <input
            type="date"
            value={period.to}
            onChange={(event) => setPeriod((current) => ({ ...current, to: event.target.value }))}
            className="input"
          />
        </label>
        <button type="button" onClick={() => void download()} disabled={busy} className="btn">
          {busy ? 'Preparing…' : 'Download CSV'}
        </button>
      </div>
      {failure ? (
        <p role="alert" className="alert alert--warning mt-[var(--s3)]">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <span className="alert-msg">{failure}</span>
        </p>
      ) : null}
    </section>
  );
}

/** The paper on its stand, in the new look: it slides sideways where the window is narrower than it is, and the stand does not. */
function Sheet({ book, children }: { book: boolean; children: ReactNode }) {
  return book ? <div className={s.paper} data-paper>{children}</div> : <>{children}</>;
}

function ratePercent(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 1000) / 10}%`;
}

/*
 * THE REPORT BY CLASS (RP-02). One row per class occurrence in the period, by
 * the day it was on in the gym: registered, present, absent, excused, and
 * unmarked -- a registration nobody took attendance for is not an absence. A
 * cancelled class keeps its row and is left out of every rate. Counts only;
 * names stay in each class's roster. Show reads it on screen; Download CSV
 * saves the same rows.
 */
function ClassAttendanceReport({ book }: { book: boolean }) {
  const [period, setPeriod] = useState(defaultReportPeriod);
  const [shown, setShown] = useState<{ period: { from: string; to: string }; classes: ClassReportRow[]; totals: ClassReportTotals } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const busyRef = useRef(false);
  // Each read is tied to the period it asked for: a period changed while one
  // is loading drops its answer.
  const requestSeq = useRef(0);

  function choose(next: { from: string; to: string }) {
    requestSeq.current += 1;
    setFailure('');
    setShown(null);
    setPeriod(next);
  }

  async function run(format: 'json' | 'csv') {
    if (busyRef.current) return;
    // Cleared first, so the same message said twice is announced twice.
    setFailure('');
    if (!period.from || !period.to || period.from > period.to) {
      setTimeout(() => setFailure('Choose a From date on or before the To date.'), 0);
      return;
    }
    const mine = ++requestSeq.current;
    const asked = period;
    busyRef.current = true;
    setBusy(true);
    try {
      const params = new URLSearchParams({ report: 'classes', from: asked.from, to: asked.to });
      if (format === 'csv') params.set('format', 'csv');
      const response = await fetch(`${apiBase()}/api/pilot/scheduler/attendance-summary?${params}`, {
        credentials: 'include',
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'The report could not be made.');
      }
      if (mine !== requestSeq.current) return;
      if (format === 'csv') {
        const blob = await response.blob();
        // Checked again after the body: a period changed while it was read drops it too.
        if (mine !== requestSeq.current) return;
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `attendance-by-class_${asked.from}_${asked.to}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        // Released after the click has handed the file over.
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return;
      }
      const payload = (await response.json().catch(() => ({}))) as { classes?: unknown; totals?: ClassReportTotals };
      if (mine !== requestSeq.current) return;
      if (!Array.isArray(payload.classes) || !payload.totals) {
        throw new Error('The report could not be made.');
      }
      setShown({ period: asked, classes: payload.classes as ClassReportRow[], totals: payload.totals });
    } catch (error) {
      if (mine !== requestSeq.current) return;
      setFailure(error instanceof Error && error.message ? error.message : 'The report could not be made.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-label="Class attendance report" className={book ? `${s.slip} ${s.long}` : 'mt-[var(--s5)] border border-[color:var(--hide-700)] bg-[var(--hide-900)] px-[var(--s4)] py-[var(--s4)]'} data-paper={book ? true : undefined}>
      <p className={book ? s.named : 't-eyebrow'}>Report by class</p>
      <p className="t-body mt-[var(--s2)]">
        Each class in the period, by the day it was on: registered athletes, and how many were marked present, absent,
        excused, or not marked at all. Not marked is not counted as absent, and the rate leaves out excused marks; a
        class still to come shows its
        registrations as not marked. A cancelled class is listed but left out of the total and every rate.
      </p>
      <div className="mt-[var(--s3)] flex flex-wrap items-end gap-[var(--s3)]">
        <label className="field">
          <span className="t-label">From</span>
          <input
            type="date"
            value={period.from}
            onChange={(event) => choose({ ...period, from: event.target.value })}
            className="input"
          />
        </label>
        <label className="field">
          <span className="t-label">To</span>
          <input
            type="date"
            value={period.to}
            onChange={(event) => choose({ ...period, to: event.target.value })}
            className="input"
          />
        </label>
        <button type="button" onClick={() => void run('json')} disabled={busy} className="btn">
          {busy ? 'Working…' : 'Show'}
        </button>
        <button type="button" onClick={() => void run('csv')} disabled={busy} className="btn btn--ghost">
          Download CSV
        </button>
      </div>
      {failure ? (
        <p role="alert" className="alert alert--warning mt-[var(--s3)]">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <span className="alert-msg">{failure}</span>
        </p>
      ) : null}
      {shown ? (
        shown.classes.length === 0 ? (
          <p className="t-muted mt-[var(--s3)]">No classes from {shown.period.from} to {shown.period.to}.</p>
        ) : (
          <div className={book ? s.scroll : 'mt-[var(--s3)] overflow-x-auto'}>
            <table className={book ? s.classes : 'w-full text-left'}>
              <caption className="t-label text-left">
                Classes from {shown.period.from} to {shown.period.to} (gym days)
              </caption>
              <thead>
                <tr className="t-eyebrow">
                  <th scope="col" className="py-[var(--s2)] pr-[var(--s3)]">Class</th>
                  <th scope="col" className="py-[var(--s2)] pr-[var(--s3)]">When</th>
                  <th scope="col" className="py-[var(--s2)] pr-[var(--s3)]">Registered</th>
                  <th scope="col" className="py-[var(--s2)] pr-[var(--s3)]">Present</th>
                  <th scope="col" className="py-[var(--s2)] pr-[var(--s3)]">Absent</th>
                  <th scope="col" className="py-[var(--s2)] pr-[var(--s3)]">Excused</th>
                  <th scope="col" className="py-[var(--s2)] pr-[var(--s3)]">Not marked</th>
                  <th scope="col" className="py-[var(--s2)]">Rate</th>
                </tr>
              </thead>
              <tbody>
                {shown.classes.map((row) => (
                  <tr key={row.class_id} className="t-body">
                    <th scope="row" className="py-[var(--s2)] pr-[var(--s3)] font-normal">
                      {row.title}
                      {row.status === 'cancelled' ? <span className="t-muted"> (cancelled)</span> : null}
                    </th>
                    <td className="py-[var(--s2)] pr-[var(--s3)]">{formatGymDateTimeShort(row.start_at) ?? row.start_at}</td>
                    <td className="py-[var(--s2)] pr-[var(--s3)]">{row.registered_count}</td>
                    <td className="py-[var(--s2)] pr-[var(--s3)]">{row.present_count}</td>
                    <td className="py-[var(--s2)] pr-[var(--s3)]">{row.absent_count}</td>
                    <td className="py-[var(--s2)] pr-[var(--s3)]">{row.excused_count}</td>
                    <td className="py-[var(--s2)] pr-[var(--s3)]">{row.unmarked_count}</td>
                    <td className="py-[var(--s2)]">{ratePercent(row.attendance_rate)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="t-body font-semibold">
                  <th scope="row" className="py-[var(--s2)] pr-[var(--s3)]">
                    Total, {shown.totals.classes} not cancelled
                    {shown.totals.cancelled ? ` (${shown.totals.cancelled} cancelled, not included)` : ''}
                  </th>
                  <td className="py-[var(--s2)] pr-[var(--s3)]" />
                  <td className="py-[var(--s2)] pr-[var(--s3)]">{shown.totals.registered_count}</td>
                  <td className="py-[var(--s2)] pr-[var(--s3)]">{shown.totals.present_count}</td>
                  <td className="py-[var(--s2)] pr-[var(--s3)]">{shown.totals.absent_count}</td>
                  <td className="py-[var(--s2)] pr-[var(--s3)]">{shown.totals.excused_count}</td>
                  <td className="py-[var(--s2)] pr-[var(--s3)]">{shown.totals.unmarked_count}</td>
                  <td className="py-[var(--s2)]">{ratePercent(shown.totals.attendance_rate)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )
      ) : null}
    </section>
  );
}

export default function AttendanceDashboardPage() {
  const book = useRoomLook('attendanceBook') === 'new';
  const [items, setItems] = useState<AttendanceAthleteSummary[] | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  // Best-effort and independent of the summary above: a trend that fails to
  // load must not take the athlete-level table down with it.
  const [trend, setTrend] = useState<WeeklyAttendanceTrendRow[] | null>(null);

  // Both reads run on mount and again whenever the screen comes back into view (REREAD-4), so a
  // class marked or an adult who came back shows without a reload. A failed re-read keeps the
  // table and the strip on screen; only a table never read says it could not be read.
  const haveSummary = useRef(false);
  const readTrend = useCallback(async (signal: AbortSignal) => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/scheduler/attendance-summary?trend=1&weeks=${TREND_WEEKS}`, {
        credentials: 'include',
        signal,
      });
      if (!response.ok) return;
      const payload = (await response.json().catch(() => null)) as { trend?: unknown } | null;
      if (signal.aborted) return;
      // An answer without a list is not a read: the strip on screen stays.
      if (!Array.isArray(payload?.trend)) return;
      setTrend(payload.trend as WeeklyAttendanceTrendRow[]);
    } catch {
      // No trend strip is a smaller loss than a broken dashboard.
    }
  }, []);
  useRereadOnReturn(readTrend);

  const readSummary = useCallback(async (signal: AbortSignal) => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/scheduler/attendance-summary`, {
        credentials: 'include',
        signal,
      });
      const payload = (await response.json().catch(() => ({}))) as {
        athletes?: AttendanceAthleteSummary[];
        error?: string;
      };
      if (!response.ok) {
        throw new Error(payload.error || 'Unable to load attendance summary.');
      }
      if (signal.aborted) return;
      haveSummary.current = true;
      setItems(payload.athletes ?? []);
      setErrorMessage('');
    } catch (error) {
      if (signal.aborted) return;
      // A table already read stays; only a first read that failed says so.
      if (haveSummary.current) return;
      setItems([]);
      setErrorMessage(error instanceof Error ? error.message : 'Unable to load attendance summary.');
    }
  }, []);
  useRereadOnReturn(readSummary);

  const sorted = useMemo(() => sortSummary(items ?? []), [items]);

  const kpis = useMemo(() => {
    const source = items ?? [];
    const withRate = source.filter((item) => item.attendance_rate !== null);
    const averageRate = withRate.length === 0
      ? null
      : withRate.reduce((sum, item) => sum + (item.attendance_rate ?? 0), 0) / withRate.length;
    return {
      totalAthletes: source.length,
      neverMarked: source.filter((item) => item.total_marked === 0).length,
      averageRate,
    };
  }, [items]);

  const isLoading = items === null;
  // A failed read leaves items as [], which would count as "0 tracked". The
  // tiles say nothing until there is a real answer.
  const kpisUnknown = isLoading || Boolean(errorMessage);

  return (
    <RoleSessionGate allowedRoles={['admin', 'coach']}>
      <main className="room room--office min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
        <div className={book ? s.room : 'mx-auto w-full max-w-6xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]'}>
          <header className={book ? s.top : 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]'}>
            <p className="t-eyebrow">Classes &amp; floor</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Attendance</h1>
            <p className="t-body mt-[var(--s3)] max-w-4xl">
              Every mark comes from a real check-in recorded on the <Link href="/schedule" className="underline">Schedule</Link> page.
              An athlete never marked for a class (present, absent or excused) has no rate, not a 0% attendance rate --
              those two facts are shown separately below.
            </p>
            {errorMessage ? (
              <p role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon">▲</span>
                <span className="alert-msg">{errorMessage}</span>
              </p>
            ) : null}
          </header>

          <section className={book ? s.counters : 'mt-[var(--s5)] grid gap-[var(--s4)] md:grid-cols-3'}>
            <article className={book ? s.counter : 'border border-[color:var(--hide-700)] bg-[var(--hide-900)] px-[var(--s4)] py-[var(--s4)]'}>
              <p className={book ? s.says : 't-eyebrow'}>Athletes tracked</p>
              <p className={book ? s.wheels : 'mt-[var(--s3)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-100)]'}>
                {kpisUnknown ? '—' : kpis.totalAthletes}
              </p>
            </article>
            <article className={book ? s.counter : 'border border-[color:var(--hide-700)] bg-[var(--hide-900)] px-[var(--s4)] py-[var(--s4)]'}>
              <p className={book ? s.says : 't-eyebrow'}>Never marked</p>
              <p className={book ? s.wheels : 'mt-[var(--s3)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-100)]'}>
                {kpisUnknown ? '—' : kpis.neverMarked}
              </p>
            </article>
            <article className={book ? s.counter : 'border border-[color:var(--hide-700)] bg-[var(--hide-900)] px-[var(--s4)] py-[var(--s4)]'}>
              <p className={book ? s.says : 't-eyebrow'}>Average rate (marked athletes)</p>
              <p className={book ? s.wheels : 'mt-[var(--s3)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-100)]'}>
                {kpisUnknown ? '—' : formatRate(kpis.averageRate)}
              </p>
            </article>
          </section>

          {/* The server sends every week of the window, empty ones included. */}
          {trend && trend.some((week) => week.total_marked > 0) ? (
            <section className={book ? s.graph : 'mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]'} data-paper={book ? true : undefined}>
              <p className={book ? s.named : 't-eyebrow'}>Weekly trend (last {TREND_WEEKS} weeks)</p>
              <div className={book ? s.bars : 'mt-[var(--s3)] flex items-end gap-[var(--s2)]'} style={book ? undefined : { height: '72px' }}>
                {trend.map((week) => {
                  const empty = week.total_marked === 0;
                  const heightPercent = week.attendance_rate === null ? 4 : Math.max(4, Math.round(week.attendance_rate * 100));
                  const label = empty
                    ? `Week of ${formatWeekLabel(week.week_start)}: 0 marked`
                    : `Week of ${formatWeekLabel(week.week_start)}: ${formatRate(week.attendance_rate)}`;
                  return (
                    <div key={week.week_start} className="flex flex-1 flex-col items-center justify-end gap-[var(--s1)]" style={{ height: '100%' }}>
                      <div
                        role="img"
                        aria-label={label}
                        title={label}
                        className={
                          empty
                            ? 'w-full rounded-t-[var(--r-sm)] border border-dashed border-[color:var(--bone-500)] bg-transparent opacity-40'
                            : book ? s.crayon : 'w-full rounded-t-[var(--r-sm)] bg-[var(--brass-500)]'
                        }
                        style={{ height: `${heightPercent}%`, minHeight: '4px' }}
                      />
                      <p className={book ? s.week : 't-data text-[length:var(--t-xs)] text-[color:var(--bone-400)]'}>{formatWeekLabel(week.week_start)}</p>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {isLoading ? (
            <div className={book ? 'empty' : 'empty mt-[var(--s5)]'}>
              <div className="empty-glyph" aria-hidden="true">◌</div>
              <div className="empty-title">Loading attendance…</div>
            </div>
          ) : errorMessage ? (
            // Same rule as the escalations page: a failed load is not an
            // empty roster, and must not read as one.
            <div className={book ? 'empty' : 'empty mt-[var(--s5)]'}>
              <div className="empty-glyph" aria-hidden="true">✕</div>
              <div className="empty-title">Attendance could not be loaded</div>
              <div className="empty-msg">The summary is unavailable, not empty. Reload to retry.</div>
            </div>
          ) : sorted.length === 0 ? (
            <div className={book ? 'empty' : 'empty mt-[var(--s5)]'}>
              <div className="empty-glyph" aria-hidden="true">◌</div>
              <div className="empty-title">No active athletes in scope yet</div>
              <div className="empty-msg">
                Coaches see athletes registered for their own classes; organization_admin/admin see the whole roster.
              </div>
            </div>
          ) : (
            /* A ruled sheet on the desk. .ledger is the office's own record
                furniture -- rules, head rule, and the mono voice Law 4 gives
                anything auditable -- so every hand-rolled px/py/border on the
                rows below is gone with it. */
            <section className={book ? s.stand : 'mat-paper mt-[var(--s5)] overflow-x-auto rounded-[var(--r-lg)] p-[var(--s5)]'}>
              <Sheet book={book}>
              <table className={book ? s.sheet : 'ledger'}>
                <caption className={book ? undefined : 'text-left'}>Attendance</caption>
                <thead>
                  <tr>
                    <th scope="col">Athlete</th>
                    <th scope="col">Present</th>
                    <th scope="col">Absent</th>
                    <th scope="col">Excused</th>
                    <th scope="col">Rate</th>
                    <th scope="col">Last marked</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((item) => (
                    <tr key={item.athlete_id}>
                      <td>{item.full_name}</td>
                      <td>{item.present_count}</td>
                      <td>{item.absent_count}</td>
                      <td>{item.excused_count}</td>
                      <td>
                        {item.attendance_rate === null ? (
                          // No rate: no mark is counted (cancelled or not live ones are left out), or every one is excused (U-18).
                          <span className="badge badge--monitor"><i>◉</i>{item.present_count + item.absent_count + item.excused_count === 0 ? 'No counted marks.' : 'No rate'}</span>
                        ) : (
                          formatRate(item.attendance_rate)
                        )}
                      </td>
                      <td>{formatLastMarked(item.last_marked_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </Sheet>
            </section>
          )}

          {/* The two report blocks sit below the summary and the ledger, not above them (lane AS-10, OFF-20). */}
          <AttendanceReportDownload book={book} />
          <ClassAttendanceReport book={book} />

          <div className={book ? s.links : 'mt-[var(--s6)] flex flex-wrap gap-[var(--s3)]'}>
            <Link href="/schedule" className="btn btn--ghost">
              Go to Schedule (mark attendance)
            </Link>
            {/* This page admits a coach as well as an admin: Athlete Records
                shows only to the roles that page admits, and back goes to the
                reader's own home (lane U2). */}
            <RoleLink href="/admin/athletes" roles={['admin', 'platform_owner']} className="btn btn--ghost">
              Athlete Records
            </RoleLink>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
