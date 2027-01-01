'use client';

import { type FocusEvent, useCallback, useEffect, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';

import s from './BannerPole.module.css';
import GymWearCard from './GymWearCard';

// Program phases (module 129): which block each program is in, declared
// by a human. Starting a new phase closes the current one -- the old
// phase stays on the record with its dates, so past sessions keep the
// context they actually happened in. A phase that starts later shows as
// upcoming, and the current one stays current until then. Nothing here
// decides anything about an athlete.

interface PhaseRow {
  phase_id: string;
  program_name: string;
  phase_name: string;
  focus: string;
  started_on: string;
  ended_on: string | null;
  notes: string;
  // Worked out by the server from the dates, on the gym's day.
  state: 'current' | 'upcoming' | 'closed';
}

// The gym's program list (pilot.programs): a phase names a program picked
// from here, as memberships do, so one program cannot split by spelling.
interface ProgramOption {
  program_id: string;
  program_name: string;
  status: string;
}

/** How a phase's banner hangs. The word for it is always on it as well. */
const HANGS: Record<PhaseRow['state'], string> = { current: s.up, upcoming: s.rolled, closed: s.down };

const EMPTY_FORM = { program_name: '', phase_name: '', focus: '', started_on: '', notes: '' };

// A save nobody answered, or a server error, may be in: it is not said to have failed.
const NEW_DAY_NOT_KNOWN = 'The phase is started, but it is not known whether its last day was saved. Load the page again and look at its last day before you set it.';
const END_NOT_KNOWN = 'It is not known whether that last day was saved. Load the page again and look at it before you send it again.';

export default function ProgramPhasesPage() {
  // The page's own drawing in the new look: canvas banners on a pole. One page, two drawings: the reads, the actions and
  // the words are the same lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('programPhases') === 'new';
  const hang = (old: string, banner: string, paper = false) =>
    newLook ? { className: banner, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  // A browser brings only the first part of a date box into sight, without the margin the sheet gives the whole box.
  const intoSight = newLook ? { onFocus: (event: FocusEvent<HTMLInputElement>) => event.currentTarget.scrollIntoView?.({ block: 'nearest' }) } : {};
  const small = newLook ? {} : { style: { fontSize: 'var(--t-sm)' } };
  const [items, setItems] = useState<PhaseRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [programs, setPrograms] = useState<ProgramOption[]>([]);
  const [programsLoad, setProgramsLoad] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [form, setForm] = useState(EMPTY_FORM);
  const [lastDay, setLastDay] = useState('');
  const [gymWears, setGymWears] = useState(false);
  const [endingPhase, setEndingPhase] = useState<string | null>(null);
  const [endDate, setEndDate] = useState('');
  const [cancellingPhase, setCancellingPhase] = useState<string | null>(null);
  // Where the press was that failed: 'start', a phase's id, or '' for the page itself (a list that could not be read
  // again after a press that WAS saved is not that press's failure). Only the new look says it there.
  const [refusedAt, setRefusedAt] = useState('');
  const [refusals, setRefusals] = useState(0);
  const failedRef = useRef<HTMLDivElement>(null);
  const refuse = (what: string, at: string) => {
    setErrorMessage(what);
    setRefusedAt(at);
    setRefusals((count) => count + 1);
  };
  useEffect(() => {
    if (newLook && refusals > 0) failedRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [newLook, refusals]);

  const reload = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(`${apiBase()}/api/pilot/admin/program-phases`, {
      credentials: 'include',
      signal,
    });
    if (!response.ok) throw new Error('Unable to load program phases.');
    const payload = (await response.json()) as { items?: PhaseRow[]; gym_wears?: boolean };
    setItems(payload.items ?? []);
    setGymWears(payload.gym_wears === true);
    return payload.items ?? [];
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        await reload(controller.signal);
        if (controller.signal.aborted) return;
        setErrorMessage(null);
        setLoading(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load program phases.');
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/admin/programs`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Unable to load programs.');
        const payload = (await response.json()) as { items?: unknown };
        if (!Array.isArray(payload.items)) throw new Error('Unable to load programs.');
        if (controller.signal.aborted) return;
        setPrograms(payload.items as ProgramOption[]);
        setProgramsLoad('loaded');
      } catch {
        // A list that could not be read is not "no programs".
        if (!controller.signal.aborted) setProgramsLoad('unavailable');
      }
    })();
    return () => controller.abort();
  }, []);

  /** Gives the phase that was just started its last day. The phase is in either way, so what comes back is said, not thrown. */
  const dateNewPhase = async (started: Response, ended_on: string): Promise<{ phaseId?: string; saved?: boolean; refused?: string }> => {
    let phaseId: string | undefined;
    try {
      phaseId = ((await started.json()) as { item: { phase_id: string } }).item.phase_id;
      const response = await fetch(`${apiBase()}/api/pilot/admin/program-phases`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phase_id: phaseId, ended_on, was_ended_on: null }),
      });
      if (response.ok) return { phaseId, saved: true };
      if (response.status >= 500) return { phaseId };
      const err = (await response.json().catch(() => ({}))) as { error?: string };
      return { phaseId, refused: err.error || `the answer was ${response.status}` };
    } catch {
      return { phaseId }; // It may be saved or not: the list says.
    }
  };

  const handleStart = async () => {
    if (!form.program_name.trim() || !form.phase_name.trim() || !form.started_on) {
      refuse('A phase needs a program, a name, and a start date.', 'start');
      return;
    }
    if (lastDay && lastDay <= form.started_on) {
      refuse('The last day comes after the first.', 'start');
      return;
    }
    setBusy(true);
    let saved = false;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/program-phases`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Start failed (${response.status})`);
      }
      saved = true;
      setForm(EMPTY_FORM);
      setLastDay('');
      const dated = lastDay ? await dateNewPhase(response, lastDay) : null;
      let undated = dated?.refused ? `The phase is started, but its last day was not saved: ${dated.refused}` : null;
      try {
        const made = (await reload()).find((phase) => phase.phase_id === dated?.phaseId);
        if (dated && !dated.saved && made?.ended_on !== lastDay) undated ??= NEW_DAY_NOT_KNOWN;
      } catch (error) {
        if (!dated) throw error;
        undated ??= dated.saved
          ? 'The phase is started, but the list could not be read again. Load the page again and look at its last day.'
          : NEW_DAY_NOT_KNOWN;
      }
      if (undated) refuse(undated, '');
      else setErrorMessage(null);
    } catch (error) {
      refuse(error instanceof Error ? error.message : 'Unable to start the phase.', saved ? '' : 'start');
    } finally {
      setBusy(false);
    }
  };

  const handleEnd = async (phaseId: string) => {
    if (!endDate) {
      refuse('Pick the last day of the phase.', phaseId);
      return;
    }
    const phase = items.find((one) => one.phase_id === phaseId);
    if (phase && endDate < phase.started_on) {
      refuse('The last day cannot be before the first.', phaseId);
      return;
    }
    setBusy(true);
    let saved = false;
    try {
      // The day it has already is not saved again, only read again: a day set by hand stays when the next phase is
      // cancelled, one that came from starting that phase does not.
      if (phase?.ended_on !== endDate) {
        const response = await fetch(`${apiBase()}/api/pilot/admin/program-phases`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phase_id: phaseId, ended_on: endDate, was_ended_on: phase?.ended_on ?? null }),
        }).catch(() => null);
        if (!response || response.status >= 500) {
          refuse(END_NOT_KNOWN, phaseId);
          return;
        }
        if (!response.ok) {
          const err = (await response.json().catch(() => ({}))) as { error?: string };
          if (response.status === 409) {
            // Somebody else's day: the ask is put away and the list read again, so the next one starts from it.
            setEndingPhase(null);
            setEndDate('');
            await reload().catch(() => {});
          }
          throw new Error(response.status === 404 ? 'This phase is over or was cancelled. Load the page again.' : err.error || `End failed (${response.status})`);
        }
      }
      saved = true;
      setEndingPhase(null);
      setEndDate('');
      await reload();
      setErrorMessage(null);
    } catch (error) {
      refuse(error instanceof Error ? error.message : 'Unable to end the phase.', saved ? '' : phaseId);
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async (phaseId: string) => {
    setBusy(true);
    let saved = false;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/program-phases`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phase_id: phaseId, cancel: true }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Cancel failed (${response.status})`);
      }
      saved = true;
      setCancellingPhase(null);
      await reload();
      setErrorMessage(null);
    } catch (error) {
      refuse(error instanceof Error ? error.message : 'Unable to cancel the phase.', saved ? '' : phaseId);
    } finally {
      setBusy(false);
    }
  };

  const saidAt = newLook && (refusedAt === 'start' || items.some((phase) => phase.phase_id === refusedAt)) ? refusedAt : '';
  const failed = errorMessage && (
    <div ref={failedRef} className={newLook ? `alert alert--warning ${s.failed}` : 'alert alert--warning'} role="alert">
      <span className="alert-icon" aria-hidden="true">▲</span>
      <div className="alert-body">
        <p className="alert-title">{errorMessage === NEW_DAY_NOT_KNOWN || errorMessage === END_NOT_KNOWN ? 'Not known' : 'Failed'}</p>
        <p className="alert-msg">{errorMessage}</p>
      </div>
    </div>
  );

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--office min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div {...hang('mx-auto w-full max-w-4xl', s.room)}>
          <header {...hang('mb-[var(--s5)]', s.top)}>
            <p className="t-eyebrow">Admin</p>
            <h1 className="t-command mt-[var(--s3)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>Program Phases</h1>
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              Which block each program is in, stated by a person — foundation, competition prep,
              off season. A new phase replaces the current one on the day it starts and keeps it
              on the record, so past work keeps the context it actually happened in. A phase decides nothing about
              any athlete.
            </p>
          </header>

          {saidAt ? null : failed}

          {newLook && gymWears ? <GymWearCard className={s.worn} phases={items} /> : null}

          <section {...hang('mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]', s.stretched, true)}>
            <h2 {...hang('t-label mb-[var(--s3)]', s.chalked)}>Start a phase</h2>
            <div {...hang('grid gap-[var(--s3)] md:grid-cols-2', s.asked)}>
              <div className="field">
                <label className="t-label" htmlFor="phase-program">Program</label>
                <select id="phase-program" className="select" value={form.program_name}
                  disabled={programsLoad !== 'loaded'}
                  onChange={(e) => setForm((f) => ({ ...f, program_name: e.target.value }))}>
                  <option value="">
                    {programsLoad === 'loading' ? 'Loading programs…' : 'Select a program…'}
                  </option>
                  {programs.map((program) => (
                    <option key={program.program_id} value={program.program_name}>
                      {program.program_name}{program.status === 'archived' ? ' (archived)' : ''}
                    </option>
                  ))}
                </select>
                {programsLoad === 'unavailable' ? (
                  <p className="t-body mt-[var(--s1)]" {...small}>
                    The program list could not be read. Reload the page to try again.
                  </p>
                ) : programsLoad === 'loaded' && programs.length === 0 ? (
                  <p className="t-body mt-[var(--s1)]" {...small}>
                    No programs yet. Add one on the Memberships page first.
                  </p>
                ) : null}
              </div>
              <div className="field">
                <label className="t-label" htmlFor="phase-name">Phase name</label>
                <input id="phase-name" className="input" value={form.phase_name}
                  onChange={(e) => setForm((f) => ({ ...f, phase_name: e.target.value }))} />
              </div>
              <div className="field">
                <label className="t-label" htmlFor="phase-start">Starts on</label>
                <input id="phase-start" type="date" className="input" value={form.started_on} {...intoSight}
                  onChange={(e) => setForm((f) => ({ ...f, started_on: e.target.value }))} />
              </div>
              <div className="field">
                <label className="t-label" htmlFor="phase-end">Last day (optional)</label>
                <input id="phase-end" type="date" className="input" value={lastDay} {...intoSight}
                  onChange={(e) => setLastDay(e.target.value)} />
              </div>
              <div className="field">
                <label className="t-label" htmlFor="phase-focus">Focus (optional)</label>
                <input id="phase-focus" className="input" value={form.focus}
                  onChange={(e) => setForm((f) => ({ ...f, focus: e.target.value }))} />
              </div>
              <div {...hang('field md:col-span-2', `field ${s.wide}`)}>
                <label className="t-label" htmlFor="phase-notes">Notes (optional)</label>
                <input id="phase-notes" className="input" value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
              </div>
            </div>
            <div className="mt-[var(--s4)]">
              <button type="button" className="btn" disabled={busy} onClick={() => void handleStart()}>
                {busy ? 'Starting…' : 'Start phase'}
              </button>
            </div>
            {saidAt === 'start' ? failed : null}
          </section>

          {loading ? (
            <div {...hang('flex justify-center py-[var(--s6)]', s.wait)}>
              <span className="working">Loading phases...</span>
            </div>
          ) : items.length === 0 && !errorMessage ? (
            <div {...hang('mat-leather rounded-[var(--r-lg)]', s.blank, true)}>
              <div className="empty">
                <div className="empty-title">No phases declared</div>
                <p className="empty-msg mx-auto">A program with no declared phase is an honest blank, not a default.</p>
              </div>
            </div>
          ) : (
            <ul {...hang('space-y-[var(--s2)]', s.pole)}>
              {items.map((phase) => (
                <li key={phase.phase_id} {...hang('mat-leather rounded-[var(--r-md)] p-[var(--s3)]', `${s.banner} ${HANGS[phase.state]}`, true)}>
                  <div {...hang('flex flex-wrap items-center gap-[var(--s3)]', s.painted)}>
                    {phase.state === 'current' ? (
                      <span className="badge badge--cleared"><i aria-hidden="true">●</i>current</span>
                    ) : phase.state === 'upcoming' ? (
                      <span className="badge badge--filed"><i aria-hidden="true">○</i>upcoming</span>
                    ) : (
                      <span className="badge badge--filed"><i aria-hidden="true">▣</i>closed</span>
                    )}
                    <span {...hang('t-body font-semibold text-[color:var(--bone-100)]', s.name)}>
                      {phase.program_name} — {phase.phase_name}
                    </span>
                    <span {...hang('t-data', s.days)} style={newLook ? undefined : { fontSize: 'var(--t-xs)' }}>
                      {formatCalendarDay(phase.started_on)} → {phase.ended_on === null ? 'open' : formatCalendarDay(phase.ended_on)}
                    </span>
                    {phase.state !== 'closed' && endingPhase !== phase.phase_id && (
                      <button type="button" className="btn btn--ghost" disabled={busy}
                        onClick={() => { setEndingPhase(phase.phase_id); setEndDate(phase.ended_on ?? ''); }}>
                        {phase.ended_on === null ? 'Set the last day' : 'Change the last day'}
                      </button>
                    )}
                    {phase.state === 'upcoming' && cancellingPhase !== phase.phase_id && (
                      <button type="button" className="btn btn--ghost" disabled={busy}
                        onClick={() => setCancellingPhase(phase.phase_id)}>
                        Cancel queued phase
                      </button>
                    )}
                  </div>
                  {phase.focus ? (
                    <p {...hang('t-body mt-[var(--s2)]', s.line)} {...small}>Focus: {phase.focus}</p>
                  ) : null}
                  {phase.notes ? (
                    <p {...hang('t-body mt-[var(--s1)] text-[color:var(--bone-300)]', s.line)} {...small}>{phase.notes}</p>
                  ) : null}

                  {cancellingPhase === phase.phase_id && (
                    <div {...hang('mt-[var(--s3)] flex flex-wrap items-center gap-[var(--s2)]', s.ask)}>
                      <p className="t-body" {...small}>
                        Remove this phase before it starts? Any phase it was going to replace carries on.
                      </p>
                      <button type="button" className="btn" disabled={busy}
                        onClick={() => void handleCancel(phase.phase_id)}>
                        Remove queued phase
                      </button>
                      <button type="button" className="btn btn--ghost" disabled={busy}
                        onClick={() => setCancellingPhase(null)}>
                        Keep it
                      </button>
                    </div>
                  )}

                  {endingPhase === phase.phase_id && (
                    <div {...hang('mt-[var(--s3)] flex flex-wrap items-end gap-[var(--s2)]', s.ask)}>
                      <div className="field">
                        <label className="t-label" htmlFor={`end-${phase.phase_id}`}>Last day</label>
                        <input id={`end-${phase.phase_id}`} type="date" className="input" value={endDate} {...intoSight}
                          onChange={(e) => setEndDate(e.target.value)} />
                      </div>
                      <button type="button" className="btn" disabled={busy}
                        onClick={() => void handleEnd(phase.phase_id)}>
                        Save the last day
                      </button>
                      <button type="button" className="btn btn--ghost" disabled={busy}
                        onClick={() => { setEndingPhase(null); setEndDate(''); }}>
                        Cancel
                      </button>
                    </div>
                  )}
                  {saidAt === phase.phase_id ? failed : null}
                </li>
              ))}
            </ul>
          )}

          <div {...hang('mt-[var(--s5)]', s.doors)}>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
