'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import type {
  AthleteDisciplineParticipationRow,
  DisciplineRow,
  GrapplingExposureRow,
} from '@/src/server/pilot/multidiscipline';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';

import s from './ChalkTalk.module.css';

// The arts the gym runs, and one athlete's grappling exposure history.
//
// READ ONLY. Recording an exposure is not done here: what a coach is prompted
// to enter at the moment a choke was completed on a child is a decision about
// safeguarding practice, and it belongs to the gym, not to a form inferred
// from a table. The route publishes no write verb either.
//
// BOXING AND GRAPPLING DO NOT SHARE A RISK MODEL. Striking exposure is counted
// in head contact; grappling exposure is counted in neck and joint. They are
// separate tables for that reason, and this page never totals them together.

type Discipline = DisciplineRow;
type Exposure = GrapplingExposureRow;
type Participation = AthleteDisciplineParticipationRow;
type AthleteChoice = { athlete_id: string; full_name: string };

// Exposures a coach should be able to pick out of a long list without reading
// every row. Everything else renders plainly rather than being colour-coded
// into a severity it was never assigned.
const ATTENTION_NECK = new Set(['choke_completed', 'unclear']);
const ATTENTION_JOINT = new Set(['joint_lock_completed', 'unclear']);

function needsAttention(row: Exposure): boolean {
  return ATTENTION_NECK.has(row.neck_exposure)
    || ATTENTION_JOINT.has(row.joint_exposure)
    || row.impact_to_head === 'repeated'
    || row.stopped_early
    || (row.athlete_presentation !== null && row.athlete_presentation !== 'normal');
}

function CoachDisciplines() {
  // The page's own drawing in the new look: the old trainer's wall, a framed board and a pennant for each style. One page,
  // two drawings: the reads and the words are the same lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('chalkTalk') === 'new';
  const hang = (old: string, wall: string, paper = false) =>
    newLook ? { className: wall, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const [disciplines, setDisciplines] = useState<Discipline[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [athleteId, setAthleteId] = useState('');
  const [athleteChoices, setAthleteChoices] = useState<AthleteChoice[]>([]);
  const [rosterFailed, setRosterFailed] = useState(false);
  const [rosterTry, setRosterTry] = useState(0);
  const [exposure, setExposure] = useState<Exposure[] | null>(null);
  const [participation, setParticipation] = useState<Participation[]>([]);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState('');

  const load = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/multidiscipline`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) throw new Error('The disciplines could not be loaded.');
      const payload = (await response.json()) as { disciplines?: Discipline[] };
      setDisciplines(payload.disciplines ?? []);
      setLoadError('');
    } catch (error) {
      setDisciplines([]);
      setLoadError(error instanceof Error ? error.message : 'The disciplines could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          method: 'GET', credentials: 'include', signal: controller.signal,
        });
        if (!response.ok) throw new Error('roster read failed');
        const payload = (await response.json()) as { items?: AthleteChoice[] };
        if (controller.signal.aborted) return;
        // An answer with no list is an unreadable read, not an empty roster.
        if (!Array.isArray(payload.items)) throw new Error('roster read unreadable');
        setAthleteChoices(payload.items);
      } catch {
        if (controller.signal.aborted) return;
        // A failed roster read says so and offers Retry; it must not look like
        // an empty gym. Typing an id below still works meanwhile.
        setRosterFailed(true);
      }
    })();
    return () => controller.abort();
  }, [rosterTry]);

  const lookUp = useCallback(async (id: string) => {
    const trimmed = id.trim();
    if (trimmed === '') return;

    setExposure(null);
    setParticipation([]);
    setLookupError('');
    setLookupLoading(true);
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/multidiscipline?athlete_id=${encodeURIComponent(trimmed)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) throw new Error('That athlete could not be looked up.');
      const payload = (await response.json()) as {
        exposure?: Exposure[];
        participation?: Participation[];
      };
      setExposure(payload.exposure ?? []);
      setParticipation(payload.participation ?? []);
    } catch (error) {
      setExposure(null);
      setParticipation([]);
      setLookupError(error instanceof Error ? error.message : 'That athlete could not be looked up.');
    } finally {
      setLookupLoading(false);
    }
  }, []);

  return (
    <main className="room room--office min-h-screen bg-[var(--hide-950)] px-[var(--s5)] py-[var(--s6)] text-[color:var(--bone-200)]">
      <div {...hang('mx-auto max-w-5xl', s.room)}>
        <header {...hang('border-b-[3px] border-[color:var(--brass-700)] pb-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Coach</p>
          <h1 {...hang('t-command mt-[var(--s3)] text-[length:var(--t-2xl)]', 't-command')}>Disciplines</h1>
          <div className="mt-[var(--s3)]"><BackHome /></div>
          <p {...hang('t-body mt-[var(--s3)] max-w-3xl text-[color:var(--bone-300)]', 't-body')}>
            Boxing and grappling are not scored the same way. Striking exposure is counted in head
            contact; grappling exposure is counted in neck and joint. Nothing on this page adds them
            together.
          </p>
          <Link href="/coach/cohorts" className="btn btn--ghost mt-[var(--s4)]">
            Back to cohorts
          </Link>
        </header>

        <section {...hang('mt-[var(--s6)]', s.part)}>
          <h2 {...hang('t-command text-[length:var(--t-lg)]', `t-command ${s.head}`)}>What the gym runs</h2>

          {loading && <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', `t-body ${s.slip}`, true)}>Loading...</p>}

          {!loading && loadError && (
            <div {...hang('mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]', `${s.failed} ${s.away}`, true)}>
              <p {...hang('text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]', s.stop)}>{loadError}</p>
              <p {...hang('t-body mt-[var(--s2)] text-[color:var(--bone-300)]', 't-body')}>
                This is a failure to load, not an empty list of disciplines.
              </p>
            </div>
          )}

          {!loading && !loadError && disciplines.length === 0 && (
            <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', `t-body ${s.slip}`, true)}>No disciplines defined yet.</p>
          )}

          <div {...hang('mt-[var(--s4)] grid gap-[var(--s4)] md:grid-cols-2', disciplines.length > 0 ? s.wall : '')}>
            {disciplines.map((discipline) => (
              <article key={discipline.discipline} {...hang('mat-leather--raised rounded-[var(--r-lg)] p-[var(--s4)]', s.board, true)}>
                <div {...hang('flex items-baseline justify-between gap-[var(--s3)]', s.over)}>
                  <h3 {...hang('t-command text-[length:var(--t-md)]', `t-command ${s.pennant}`)}>{discipline.display_name}</h3>
                  <span className="plaque">{discipline.exposure_model.replace(/_/g, ' ')}</span>
                </div>
                <p {...hang('t-label mt-[var(--s2)]', `t-label ${s.lane}`)}>{discipline.lane.replace(/_/g, ' ')}</p>
                {discipline.governing_body && (
                  <p {...hang('t-body mt-[var(--s2)] text-[length:var(--t-xs)] text-[color:var(--bone-300)]', `t-body ${s.fact}`)}>
                    Governed by {discipline.governing_body}
                  </p>
                )}
                <p {...hang('t-body mt-[var(--s3)] text-[length:var(--t-xs)] text-[color:var(--bone-300)]', `t-body ${s.who}`)}>
                  {discipline.youth_permitted ? 'Youth permitted' : 'Adults only'}
                  {discipline.mixed_age_permitted ? ' -- mixed-age sessions permitted' : ''}
                </p>
                {/* The age policy is shown with its source, never as a bare
                    permission: an age rule with no cited authority is the thing
                    the schema refuses elsewhere. */}
                {discipline.age_policy_source && (
                  <p {...hang('t-body mt-[var(--s2)] text-[length:var(--t-xs)] text-[color:var(--bone-300)]', `t-body ${s.fact}`)}>
                    Age policy: {discipline.age_policy_source}
                  </p>
                )}
                {discipline.evidence_note.trim() !== '' && (
                  <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', `t-body ${s.note}`)}>{discipline.evidence_note}</p>
                )}
              </article>
            ))}
          </div>
        </section>

        <section {...hang('mat-leather mt-[var(--s6)] rounded-[var(--r-lg)] p-[var(--s5)]', s.canvas, true)}>
          <h2 {...hang('t-command text-[length:var(--t-lg)]', `t-command ${s.head}`)}>Grappling exposure history</h2>
          <div {...hang('mt-[var(--s4)] flex flex-wrap items-end gap-[var(--s3)]', s.ask)}>
            <div className="field">
              <label htmlFor="athlete-id" className="t-label">Athlete id</label>
              <input
                id="athlete-id"
                list="discipline-athletes"
                value={athleteId}
                onChange={(event) => {
                  setAthleteId(event.target.value);
                  setExposure(null);
                  setParticipation([]);
                  setLookupError('');
                }}
                disabled={lookupLoading}
                className="input"
                placeholder="ath_..."
              />
              <datalist id="discipline-athletes">
                {athleteChoices.map((athlete) => (
                  <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
                ))}
              </datalist>
              {rosterFailed && (
                <div role="alert" {...hang('mt-[var(--s2)] flex flex-wrap items-center gap-[var(--s3)]', s.failed)}>
                  <p {...hang('text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]', s.stop)}>
                    Your roster could not be loaded.
                  </p>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => { setRosterFailed(false); setRosterTry((n) => n + 1); }}
                  >
                    Retry
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => void lookUp(athleteId)}
              disabled={lookupLoading || athleteId.trim() === ''}
              className="btn disabled:cursor-not-allowed disabled:opacity-60"
            >
              {lookupLoading ? 'Looking up...' : 'Look up'}
            </button>
          </div>

          {lookupError && (
            <p role="alert" {...hang('mt-[var(--s4)] rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]', s.failed)}>
              {lookupError}
            </p>
          )}

          {participation.length > 0 && (
            <ul {...hang('mt-[var(--s4)] flex flex-wrap gap-[var(--s2)]', s.levels)}>
              {participation.map((row) => (
                <li
                  key={row.participation_id}
                  {...hang('rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s2)] text-[length:var(--t-xs)] text-[color:var(--bone-300)]', s.level)}
                >
                  {row.discipline}: {row.participation_level.replace(/_/g, ' ')}
                </li>
              ))}
            </ul>
          )}

          {exposure !== null && exposure.length === 0 && (
            <p {...hang('t-body mt-[var(--s4)] text-[color:var(--bone-300)]', `t-body ${s.slip}`)}>
              No grappling exposure recorded for this athlete.
            </p>
          )}

          {exposure !== null && exposure.length > 0 && (
            <ul {...hang('mt-[var(--s4)] flex flex-col gap-[var(--s3)]', s.rounds)}>
              {exposure.map((row) => (
                <li
                  key={row.exposure_id}
                  {...hang(`rounded-[var(--r-md)] border-2 bg-[rgba(0,0,0,.28)] p-[var(--s4)] ${
                    needsAttention(row) ? 'border-[var(--restricted)]' : 'border-[color:rgb(var(--brass-400-rgb)_/_.22)]'
                  }`, `${s.round} ${needsAttention(row) ? s.look : ''}`)}
                >
                  <div {...hang('flex flex-wrap items-baseline gap-[var(--s3)]', '')}>
                    <span className="plaque">Segment {row.segment_number}</span>
                    <h3 {...hang('t-command text-[length:var(--t-sm)]', 't-command')}>{row.round_type.replace(/_/g, ' ')}</h3>
                    <span className="t-label">{row.duration_sec}s</span>
                    <span className="t-label">{row.coach_observed_intensity}</span>
                  </div>

                  <p {...hang('t-body mt-[var(--s2)] text-[length:var(--t-xs)] text-[color:var(--bone-300)]', 't-body')}>
                    Neck: {row.neck_exposure.replace(/_/g, ' ')} -- Joint: {row.joint_exposure.replace(/_/g, ' ')}
                    {' '}-- Head impact: {row.impact_to_head.replace(/_/g, ' ')}
                  </p>

                  {row.athlete_presentation !== null && row.athlete_presentation !== 'normal' && (
                    <p {...hang('t-body mt-[var(--s2)] text-[length:var(--t-xs)] text-[var(--restricted-ink)]', s.stop)}>
                      Athlete presented {row.athlete_presentation.replace(/_/g, ' ')}.
                    </p>
                  )}

                  {row.stopped_early && (
                    <p {...hang('t-body mt-[var(--s2)] text-[length:var(--t-xs)] text-[var(--restricted-ink)]', s.stop)}>
                      Stopped early{row.stop_reason ? `: ${row.stop_reason}` : '.'}
                    </p>
                  )}

                  {/* A completed choke always carries a coach note -- the module
                      refuses to record one without it -- so it is always shown,
                      never collapsed into the exposure label. */}
                  {row.coach_note.trim() !== '' && (
                    <p {...hang('t-body mt-[var(--s2)] text-[color:var(--bone-300)]', 't-body')}>{row.coach_note}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}

export default function CoachDisciplinesPage() {
  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <CoachDisciplines />
    </RoleSessionGate>
  );
}
