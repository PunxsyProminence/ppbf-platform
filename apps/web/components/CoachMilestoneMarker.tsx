'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { RosterAthlete } from './CoachRecognitionPad';
import { apiBase } from '@/lib/apiBase';
import {
  DEFAULT_PROGRAM,
  isProgram,
  pathProgress,
  type Program,
} from '@/src/shared/achievementPaths';

/**
 * MARKING SOMETHING A COACH WATCHED HAPPEN.
 *
 * Most of the non-fight catalogue is coach-marked: a first full round without
 * stopping, footwork that holds when somebody is tired, a kid taking a newer
 * one through the warm-up. An athlete can log their own mile and their own
 * plank, and should — but without this panel two thirds of the path would be
 * unreachable and the "complete progression" would be a promise the platform
 * could not keep.
 *
 * IT SHOWS ONLY WHAT IS AHEAD, and only for the tracks that athlete's programme
 * includes. A coach marking a fitness member is not shown a competition track,
 * for the same reason the athlete is not: it is absent, not greyed out.
 *
 * IT SHOWS WHAT IS ALREADY HELD, so a coach can see the shape of somebody's
 * progress. As a LIST OF NAMES, never a total held up against anybody else's —
 * there is no other athlete on this screen to compare against, and no read in
 * the API that could put one there.
 *
 * MARKING IS IDEMPOTENT AND CANNOT BE UNDONE. There is no unmark button and no
 * DELETE behind it. A thing that happened is not undone by a later opinion of
 * it, and a milestone that could be taken away is a milestone that can be used
 * as a threat.
 */

interface AwardRow {
  milestone_key: string;
  awarded_at: string;
}

export interface CoachMilestoneMarkerProps {
  roster: readonly RosterAthlete[];
}

// WRONGREC-1: a mark that failed after the coach picked another athlete. The
// ruled words, OD-2026-10-01-003 item 3 (A).
const PREVIOUS_ATHLETE_SEND_FAILED =
  'Something you submitted for the athlete you were on before did not go through. Go back to them and check.';

export default function CoachMilestoneMarker({ roster }: CoachMilestoneMarkerProps) {
  const [athleteId, setAthleteId] = useState('');
  // WRONGREC-1 (7D-F2): what was read is held with the athlete it was read
  // for. The tracks and the mark buttons are drawn only from a finished read
  // of the athlete now picked, and an answer for anyone else is dropped, so
  // one athlete's programme and awards never stand under another's name --
  // not while the next read is on its way and not after it fails.
  const [read, setRead] = useState<{
    athleteId: string;
    state: 'loading' | 'loaded' | 'failed';
    program: Program;
    completedSessions: number;
    awards: AwardRow[];
  } | null>(null);
  // The status line is about one athlete too.
  const [message, setMessage] = useState<{ athleteId: string; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState('');
  const currentAthlete = useRef('');

  const named = useMemo(
    () => [...roster].sort((a, b) => (a.full_name ?? '').localeCompare(b.full_name ?? '')),
    [roster],
  );

  const load = useCallback(async (id: string) => {
    if (!id) return;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/achievements/milestones?athlete_id=${encodeURIComponent(id)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) throw new Error('unavailable');
      const body = (await response.json()) as {
        program?: string;
        completed_sessions?: number;
        items?: AwardRow[];
      };
      if (currentAthlete.current !== id) return;
      setRead({
        athleteId: id,
        state: 'loaded',
        program: isProgram(body.program) ? body.program : DEFAULT_PROGRAM,
        completedSessions: Number(body.completed_sessions) || 0,
        awards: body.items ?? [],
      });
    } catch {
      if (currentAthlete.current !== id) return;
      setRead({ athleteId: id, state: 'failed', program: DEFAULT_PROGRAM, completedSessions: 0, awards: [] });
      setMessage({ athleteId: id, text: 'That did not load.' });
    }
  }, []);

  const choose = (id: string) => {
    currentAthlete.current = id;
    setAthleteId(id);
    setRead(id ? { athleteId: id, state: 'loading', program: DEFAULT_PROGRAM, completedSessions: 0, awards: [] } : null);
    setMessage(null);
  };

  useEffect(() => {
    // Deferred behind an await so no state is set while the effect body runs.
    void (async () => {
      await load(athleteId);
    })();
  }, [athleteId, load]);

  const shown = read && read.athleteId === athleteId && read.state === 'loaded' ? read : null;
  const shownMessage = message && message.athleteId === athleteId ? message.text : '';

  const tracks = useMemo(
    () => (shown
      ? pathProgress(shown.program, {
        completedSessions: shown.completedSessions,
        awardedKeys: shown.awards.map((award) => award.milestone_key),
      })
      : []),
    [shown],
  );

  const mark = useCallback(async (milestoneKey: string) => {
    if (!athleteId || busyKey) return;
    const markedFor = athleteId;
    setBusyKey(milestoneKey);
    setMessage(null);
    // An answer after the coach moved on: a success is not shown under the
    // next athlete; a failure says so in the ruled words.
    const say = (text: string) => {
      if (currentAthlete.current === markedFor) setMessage({ athleteId: markedFor, text });
    };
    const fail = (text: string) => {
      if (currentAthlete.current === markedFor) say(text);
      else setMessage({ athleteId: currentAthlete.current, text: PREVIOUS_ATHLETE_SEND_FAILED });
    };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/achievements/milestones`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ athlete_id: markedFor, milestone_key: milestoneKey }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        fail(payload.error || 'That did not save.');
        return;
      }
      say('Marked. It is on their record and it stays there.');
      await load(markedFor);
    } catch {
      fail('That did not save.');
    } finally {
      setBusyKey('');
    }
  }, [athleteId, busyKey, load]);

  return (
    <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)]" aria-label="Mark a milestone">
      <header>
        <h2 className="t-command text-[length:var(--t-lg)]">Something you watched happen</h2>
        <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
          The first full round, the footwork that held, the kid who took somebody new through the
          warm-up. Athletes log their own mile and their own plank; these are the ones that need
          somebody watching.
        </p>
      </header>

      <div className="field mt-[var(--s4)]">
        <label htmlFor="milestone-athlete" className="t-label">Who</label>
        <select
          id="milestone-athlete"
          value={athleteId}
          onChange={(event) => choose(event.target.value)}
          className="select input--kiosk"
        >
          <option value="">Pick somebody</option>
          {named.map((athlete) => (
            <option key={athlete.athlete_id} value={athlete.athlete_id}>
              {athlete.full_name || athlete.athlete_id}
            </option>
          ))}
        </select>
      </div>

      {shownMessage && (
        <p className="t-body mt-[var(--s3)] text-[color:var(--bone-200)]" role="status">{shownMessage}</p>
      )}

      {athleteId && tracks.map((track) => {
        // Count-derived milestones are not a coach's to mark -- they land when
        // the ledger says so, and a button beside one would imply otherwise.
        const markable = track.ahead.filter((milestone) => milestone.evidence !== 'session_count');
        if (markable.length === 0 && track.earned.length === 0) {
          return null;
        }

        return (
          <div key={track.track} className="mt-[var(--s5)]">
            <h3 className="t-label">{track.meta.label}</h3>

            {markable.length > 0 && (
              <div className="mt-[var(--s3)] grid gap-[var(--s2)] md:grid-cols-2">
                {markable.map((milestone) => (
                  <button
                    key={milestone.key}
                    type="button"
                    disabled={busyKey === milestone.key}
                    onClick={() => void mark(milestone.key)}
                    className="inline-flex min-h-[var(--tap)] items-center rounded-[var(--r-md)] border-2 border-[color:rgb(var(--brass-400-rgb)_/_.28)] bg-[rgba(0,0,0,.26)] px-[var(--s4)] py-[var(--s3)] text-left text-[length:var(--t-sm)] text-[color:var(--bone-200)] transition hover:border-[color:var(--brass-400)] focus-visible:outline-none focus-visible:shadow-[var(--focus)] disabled:opacity-60"
                  >
                    {milestone.label}
                  </button>
                ))}
              </div>
            )}

            {track.earned.length > 0 && (
              /* Named, not counted. A total per athlete is the one figure on
                 this screen that could be lined up against another athlete's. */
              <p className="tcard-sub mt-[var(--s3)]">
                Already has: {track.earned.map((milestone) => milestone.label).join(' · ')}
              </p>
            )}
          </div>
        );
      })}
    </section>
  );
}
