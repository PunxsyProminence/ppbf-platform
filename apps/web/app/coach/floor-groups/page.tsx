'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { gymDayIso } from '@/src/lib/gymTime';
import WorkAxis from '@/components/WorkAxis';
import BackHome from '@/components/BackHome';
import ClusterNav from '@/components/ClusterNav';
import { useRoomLook } from '@/components/look/roomLook';
import { playGymSound } from '@/components/useGymSound';

import s from './MagnetBoard.module.css';

// Today's floor (modules 121 + 123): the room split for the people who
// actually showed up. Groups may carry a station (a circuit) or not (small
// groups) -- the page labels the day from what is there, never assuming
// one shape. A placement is a fact about this session only: it carries no
// level, no rank, and nothing follows an athlete to tomorrow.

interface PlanRow {
  plan_id: string;
  plan_on: string;
  title: string;
  rotation_minutes: number | null;
  notes: string;
}

interface GroupRow {
  group_id: string;
  group_name: string;
  station_name: string | null;
  focus: string;
  rotation_order: number | null;
  members: Array<{ athlete_id: string; athlete_name: string }>;
}

interface AthleteOption {
  athlete_id: string;
  full_name: string;
}

const today = () => gymDayIso(new Date()) ?? new Date().toISOString().slice(0, 10);

/** The chosen day: who is where. In the new look all of it hangs on the board. */
const OnTheBoard = ({ on, children }: { readonly on: boolean; readonly children: ReactNode }) =>
  on ? <div className={s.steel} data-paper>{children}</div> : <>{children}</>;

export default function FloorGroupsPage() {
  // THE MAGNET BOARD (MagnetBoard.module.css) or the page from before it: one
  // drawing, dressed twice, so no word, control or refusal can differ.
  const newLook = useRoomLook('coachGroups') === 'new';
  const hang = (old: string, board: string, paper = false) =>
    newLook ? { className: board, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const size = (name: string) => (newLook ? undefined : { fontSize: `var(--${name})` });

  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [athletes, setAthletes] = useState<AthleteOption[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [planForm, setPlanForm] = useState({ plan_on: today(), title: '', rotation_minutes: '' });
  const [groupForm, setGroupForm] = useState({ group_name: '', station_name: '', focus: '' });
  const [placeAthleteId, setPlaceAthleteId] = useState('');
  /* Whether the chosen day's groups could not be read. An empty list after a
     failed read must not say "No groups yet", and the add-group form is held
     back too: its rotation order counts the groups this page can see. */
  const [groupsUnreadable, setGroupsUnreadable] = useState(false);
  /* Whether the athlete list for the placement picker could not be read. An
     empty picker after a failed read says so, offers a retry, and Place says
     why nobody can be placed. Kept apart from errorMessage on purpose. */
  const [athletesUnreadable, setAthletesUnreadable] = useState(false);
  // WRONGREC-1 (13F-F1): the plan picked now, read when an answer lands. An
  // answer for another plan is dropped, success or failure, so one day's
  // groups never show, or get acted on, under another day.
  const pickedPlan = useRef<string | null>(null);
  // Which groups answer is the newest: a read started earlier for the same
  // plan never replaces a later read or a write's own answer.
  const groupsAnswer = useRef(0);
  const pickPlan = (planId: string | null) => {
    pickedPlan.current = planId;
    groupsAnswer.current += 1;
    setSelectedPlanId(planId);
    setGroups([]);
    setGroupsUnreadable(false);
    setGroupForm({ group_name: '', station_name: '', focus: '' });
    setPlaceAthleteId('');
  };

  const reloadPlans = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(`${apiBase()}/api/pilot/coach/floor-groups`, {
      credentials: 'include',
      signal,
    });
    if (!response.ok) throw new Error('Unable to load floor plans.');
    const payload = (await response.json()) as { plans?: PlanRow[] };
    setPlans(payload.plans ?? []);
  }, []);

  const reloadGroups = useCallback(async (planId: string) => {
    groupsAnswer.current += 1;
    const ticket = groupsAnswer.current;
    const current = () => pickedPlan.current === planId && groupsAnswer.current === ticket;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/floor-groups?plan_id=${encodeURIComponent(planId)}`, {
        credentials: 'include',
      });
      if (!response.ok) throw new Error('Unable to load groups.');
      const payload = (await response.json()) as { groups?: GroupRow[] };
      if (!current()) return;
      setGroups(payload.groups ?? []);
      setGroupsUnreadable(false);
    } catch {
      if (!current()) return;
      setGroups([]);
      setGroupsUnreadable(true);
    }
  }, []);

  // The roster for the placement picker, read on mount and again by "Try
  // again". A refused answer or a failed read marks it unreadable; a read that
  // succeeds clears the mark. Who is listed is what the server answers.
  const athletesTicket = useRef(0);
  const loadAthletes = useCallback(async (signal?: AbortSignal) => {
    // An answer that is not the newest read is dropped.
    const ticket = ++athletesTicket.current;
    const stale = () => signal?.aborted || ticket !== athletesTicket.current;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, { credentials: 'include', signal });
      if (!response.ok) throw new Error('athletes refused');
      const payload = (await response.json()) as { items?: AthleteOption[] };
      if (stale()) return;
      setAthletes(payload.items ?? []);
      setAthletesUnreadable(false);
    } catch {
      if (!stale()) setAthletesUnreadable(true);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        await Promise.all([reloadPlans(controller.signal), loadAthletes(controller.signal)]);
        if (controller.signal.aborted) return;
        setLoading(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load floor plans.');
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [reloadPlans, loadAthletes]);

  const post = async (body: Record<string, unknown>, failure: string) => {
    setBusy(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/floor-groups`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `${failure} (${response.status})`);
      }
      setErrorMessage(null);
      return (await response.json()) as { item?: { plan_id?: string }; groups?: GroupRow[] };
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : failure);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePlan = async () => {
    const rotation = planForm.rotation_minutes.trim();
    // Text that is not a whole number is refused here, not sent as null: the
    // server reads null as "no rotation" and the plan would be made without
    // one and without a word. The 1 to 120 range stays the server's rule.
    if (rotation !== '' && !/^\d+$/.test(rotation)) {
      setErrorMessage('Rotation minutes must be a whole number, or left blank.');
      return;
    }
    const result = await post({
      action: 'create_plan',
      plan_on: planForm.plan_on,
      title: planForm.title,
      rotation_minutes: rotation === '' ? undefined : Number(rotation),
    }, 'Unable to start the floor plan.');
    if (!result?.item?.plan_id) return;
    playGymSound('chalk');
    setPlanForm({ plan_on: today(), title: '', rotation_minutes: '' });
    // The coach may pick another day while the list re-reads; the new plan
    // is chosen only if they have not (WRONGREC-1).
    const pickedBefore = pickedPlan.current;
    try {
      await reloadPlans();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to load floor plans.');
      return;
    }
    if (pickedPlan.current === pickedBefore) pickPlan(result.item.plan_id);
  };

  const handleAddGroup = async () => {
    if (!selectedPlanId || !groupForm.group_name.trim()) {
      setErrorMessage('A group needs a name.');
      return;
    }
    const result = await post({
      action: 'add_group',
      plan_id: selectedPlanId,
      group_name: groupForm.group_name,
      station_name: groupForm.station_name.trim() === '' ? undefined : groupForm.station_name,
      focus: groupForm.focus,
      rotation_order: groupForm.station_name.trim() === '' ? undefined : groups.length + 1,
    }, 'Unable to add the group.');
    if (!result) return;
    playGymSound('chalk');
    setGroupForm({ group_name: '', station_name: '', focus: '' });
    await reloadGroups(selectedPlanId);
  };

  const handlePlace = async (groupId: string) => {
    if (!selectedPlanId || !placeAthleteId) {
      setErrorMessage('Pick an athlete to place.');
      return;
    }
    const placedOn = selectedPlanId;
    const result = await post({
      action: 'place', plan_id: placedOn, group_id: groupId, athlete_id: placeAthleteId,
    }, 'Unable to place the athlete.');
    if (result?.groups && pickedPlan.current === placedOn) {
      groupsAnswer.current += 1;
      setGroups(result.groups);
      playGymSound('chalk');
    }
    setPlaceAthleteId('');
  };

  const handleRemove = async (athleteId: string, groupId: string) => {
    if (!selectedPlanId) return;
    const removedFrom = selectedPlanId;
    // The group the athlete was shown in: the server removes them only from
    // that group of this plan (WRONGREC-1, 13F-F1).
    const result = await post({
      action: 'remove', plan_id: removedFrom, group_id: groupId, athlete_id: athleteId,
    }, 'Unable to remove the athlete.');
    if (pickedPlan.current !== removedFrom) return;
    if (result?.groups) {
      groupsAnswer.current += 1;
      setGroups(result.groups);
      playGymSound('chalk');
    } else if (!result) {
      // Refused (for example the athlete was moved on another screen): the
      // error stays and the list is read again, so it shows where they are.
      void reloadGroups(removedFrom);
    }
  };

  const isCircuit = groups.some((group) => (group.station_name ?? '').trim() !== '');
  const placed = new Set(groups.flatMap((group) => group.members.map((member) => member.athlete_id)));

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      {/* data-surface="kiosk" -- Law 5, same one-attribute device as
          app/athlete/layout.tsx. This one is genuinely mat-side: the room is
          split for whoever showed up, while they are standing there waiting to
          be told where to go. It is not desk work and it is not planned the
          night before. */}
      <main data-surface="kiosk" className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div {...hang('mx-auto w-full max-w-4xl', s.room)}>
          <header {...hang('mb-[var(--s5)]', s.top)}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 className="t-command mt-[var(--s3)]" style={size('t-xl')}>Today&rsquo;s Floor</h1>
            <ClusterNav cluster="planning" />
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              The room split for whoever showed up. Add groups with stations for a circuit, or
              without for small groups — both are real days. A placement is about this session
              only: it carries no level or rank, and nothing here follows an athlete to tomorrow.
            </p>
          </header>

          {errorMessage && (
            <div className="alert alert--warning" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Attention</p>
                <p className="alert-msg">{errorMessage}</p>
              </div>
            </div>
          )}

          <section {...hang('mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]', s.slip, true)}>
            <h2 {...hang('t-label mb-[var(--s3)]', s.name)}>Start a floor plan</h2>
            <div {...hang('grid gap-[var(--s3)] md:grid-cols-3', s.fields)}>
              <div className="field">
                <label className="t-label" htmlFor="plan-date">Day</label>
                <input id="plan-date" type="date" className="input" value={planForm.plan_on}
                  onChange={(e) => setPlanForm((f) => ({ ...f, plan_on: e.target.value }))} />
              </div>
              <div className="field">
                <label className="t-label" htmlFor="plan-title">Title (optional)</label>
                <input id="plan-title" className="input" value={planForm.title}
                  onChange={(e) => setPlanForm((f) => ({ ...f, title: e.target.value }))} />
              </div>
              <div className="field">
                <label className="t-label" htmlFor="plan-rotation">Rotation minutes (circuits only)</label>
                <input id="plan-rotation" className="input" inputMode="numeric" value={planForm.rotation_minutes}
                  onChange={(e) => setPlanForm((f) => ({ ...f, rotation_minutes: e.target.value }))} />
              </div>
            </div>
            <div className="mt-[var(--s4)]">
              <button type="button" className="btn" disabled={busy} onClick={() => void handleCreatePlan()}>
                {busy ? 'Starting…' : 'Start plan'}
              </button>
            </div>
          </section>

          <OnTheBoard on={newLook}>
          {loading ? (
            <div {...hang('flex justify-center py-[var(--s6)]', s.wait)}>
              <span className="working">Loading floor plans...</span>
            </div>
          ) : (
            <>
              <div {...hang('field mb-[var(--s4)] md:max-w-sm', `field ${s.day}`)}>
                <label className="t-label" htmlFor="plan-picker">Floor plan</label>
                {/* Held while a write is out, so its answer lands under its own plan (WRONGREC-1). */}
                <select id="plan-picker" className="select" value={selectedPlanId ?? ''} disabled={busy}
                  onChange={(e) => {
                    const value = e.target.value;
                    pickPlan(value || null);
                    if (value) void reloadGroups(value);
                  }}>
                  <option value="">Select a day…</option>
                  {plans.map((plan) => (
                    <option key={plan.plan_id} value={plan.plan_id}>
                      {formatCalendarDay(plan.plan_on.slice(0, 10))}{plan.title ? ` — ${plan.title}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {selectedPlanId && groupsUnreadable && (
                <p {...hang('t-body mb-[var(--s3)]', `${s.word} ${s.unread}`)} role="alert" data-testid="groups-unreadable">
                  The groups for this day could not be read, so this page cannot show who is where.
                  Pick the day again to retry.
                </p>
              )}

              {selectedPlanId && !groupsUnreadable && (
                <>
                  <p {...hang('t-data mb-[var(--s3)]', s.word)} style={size('t-xs')}>
                    {groups.length === 0
                      ? 'No groups yet — add one with a station for a circuit, or without for small groups.'
                      : isCircuit ? 'Circuit day (stations set)' : 'Small-group day (no stations)'}
                  </p>

                  <section {...hang('mat-leather mb-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s4)]', s.add)}>
                    <div {...hang('grid gap-[var(--s3)] md:grid-cols-3', s.fields)}>
                      <div className="field">
                        <label className="t-label" htmlFor="group-name">Group name</label>
                        <input id="group-name" className="input" value={groupForm.group_name}
                          onChange={(e) => setGroupForm((f) => ({ ...f, group_name: e.target.value }))} />
                      </div>
                      <div className="field">
                        <label className="t-label" htmlFor="group-station">Station (leave blank for a small group)</label>
                        <input id="group-station" className="input" value={groupForm.station_name}
                          onChange={(e) => setGroupForm((f) => ({ ...f, station_name: e.target.value }))} />
                      </div>
                      <div className="field">
                        <label className="t-label" htmlFor="group-focus">Focus (optional)</label>
                        <input id="group-focus" className="input" value={groupForm.focus}
                          onChange={(e) => setGroupForm((f) => ({ ...f, focus: e.target.value }))} />
                      </div>
                    </div>
                    <div className="mt-[var(--s3)]">
                      <button type="button" className="btn" disabled={busy} onClick={() => void handleAddGroup()}>
                        Add group
                      </button>
                    </div>
                  </section>

                  {groups.length > 0 && athletesUnreadable && (
                    <p {...hang('t-body mb-[var(--s3)]', `${s.word} ${s.unread}`)} role="status">
                      The athlete list could not be read.{' '}
                      <button type="button" className="btn btn--ghost" onClick={() => void loadAthletes()}>
                        Try again
                      </button>
                    </p>
                  )}

                  {groups.length > 0 && (
                    <div {...hang('field mb-[var(--s3)] md:max-w-sm', `field ${s.hand}`)}>
                      <label className="t-label" htmlFor="place-athlete">Athlete to place</label>
                      <select id="place-athlete" className="select" value={placeAthleteId}
                        onChange={(e) => setPlaceAthleteId(e.target.value)}>
                        <option value="">Choose an athlete</option>
                        {athletes.map((athlete) => (
                          <option key={athlete.athlete_id} value={athlete.athlete_id}>
                            {athlete.full_name}{placed.has(athlete.athlete_id) ? ' (placed)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <ul {...hang('space-y-[var(--s2)]', s.lanes)}>
                    {groups.map((group) => (
                      <li key={group.group_id} {...hang('mat-leather rounded-[var(--r-md)] p-[var(--s3)]', s.lane)}>
                        <div {...hang('flex flex-wrap items-center gap-[var(--s3)]', s.head)}>
                          <span {...hang('t-body font-semibold text-[color:var(--bone-100)]', s.strip)}>{group.group_name}</span>
                          {group.station_name ? (
                            <span className="badge badge--monitor">
                              <i aria-hidden="true">◉</i>
                              {group.rotation_order ? `${group.rotation_order}. ` : ''}{group.station_name}
                            </span>
                          ) : (
                            <span className="badge badge--filed"><i aria-hidden="true">▣</i>small group</span>
                          )}
                          {group.focus ? (
                            <span {...hang('t-data', s.focus)} style={size('t-xs')}>{group.focus}</span>
                          ) : null}
                          <button type="button" className={newLook ? `btn ${s.put}` : 'btn btn--ghost'} disabled={busy || !placeAthleteId}
                            onClick={() => void handlePlace(group.group_id)}>
                            Place here
                          </button>
                        </div>
                        <ul {...hang('mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]', s.tags)}>
                          {group.members.length === 0 ? (
                            <li {...hang('t-body', s.nobody)} style={size('t-sm')}>Nobody placed yet.</li>
                          ) : group.members.map((member) => (
                            <li key={member.athlete_id} {...hang('t-body', s.nameplate)} style={size('t-sm')}>
                              {member.athlete_name}
                              <button type="button" className="btn btn--ghost" disabled={busy}
                                onClick={() => void handleRemove(member.athlete_id, group.group_id)}>
                                remove
                              </button>
                            </li>
                          ))}
                        </ul>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
          </OnTheBoard>

          <div {...hang('mt-[var(--s5)]', s.doors)}>
            <BackHome />
          </div>

        {/* The four words, at the foot of the page — the same foot the
            approved boards put under every full screen. See WorkAxis. */}
        <WorkAxis />
        </div>
      </main>
    </RoleSessionGate>
  );
}
