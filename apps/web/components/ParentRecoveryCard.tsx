'use client';

import { useEffect, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDayShort } from '@/src/lib/gymTime';
import { FATIGUE_ANCHORS } from '@/src/shared/fatigueAnchors';
import { RECOVERY_PARENT_CARD_LINE } from '@/src/shared/recoverySeenByLines';
import { FIRST_SLIP_QUESTION, NEXT_TIME_QUESTION, SESSION_QUALITY_LEVELS } from '@/src/shared/sessionLogScale';

/*
 * A linked parent's read-only view of a youth's recovery log (NUTRI-1 PR 11b; OD-2026-12-16-005 ruling 2;
 * GET /api/pilot/parent/athlete-recovery). It shows what the child saved, as stored and in their own words:
 * the two morning answers a parent may read (hours set aside for sleep, and tiredness with the athlete's own
 * word for the number) and the after-training notes. Nothing is calculated, summed, coloured or judged, and
 * there is no control that writes. The read is keyed by the child: a slow answer for another child is never
 * drawn (the fetch is aborted and the answer carries the child it was for). "No data" and "an adult child"
 * draw NO card, so a failed read (which draws a plain line) is told apart from nothing to show.
 */

interface RecoveryCheckIn {
  day: string;
  sleep_opportunity_hours: number | null;
  fatigue: number | null;
}

interface RecoveryLog {
  session_date: string;
  session_quality: number | null;
  first_technical_failure: string | null;
  next_training_adjustment: string | null;
}

interface Answer {
  athleteId: string;
  state: 'read' | 'failed' | 'no_date_of_birth';
  checkIns: RecoveryCheckIn[];
  logs: RecoveryLog[];
}

const NOT_REPORTED = 'Not reported';

/** Words for a child the gym has no date of birth on file for: the read fails closed on age, so nothing of their log is shown. */
export const NO_DATE_OF_BIRTH_LINE = 'If your child has saved sleep or recovery answers, they are not shown, because the gym has no date of birth on file for them. Please ask the gym to add it.';

function dayText(day: string): string {
  return formatGymDayShort(day) ?? day;
}

function fatigueText(value: number | null): string {
  if (value === null) return NOT_REPORTED;
  const word = FATIGUE_ANCHORS[value - 1];
  return word ? `${value} of 5, ${word}` : NOT_REPORTED;
}

function qualityText(value: number | null): string {
  if (value === null) return NOT_REPORTED;
  const level = SESSION_QUALITY_LEVELS.find((candidate) => candidate.value === value);
  return level ? `${value} of 5, ${level.label}` : NOT_REPORTED;
}

function hoursText(value: number | null): string {
  return value === null ? NOT_REPORTED : `${value} hours set aside`;
}

function asCheckIns(value: unknown): RecoveryCheckIn[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (item === null || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    if (typeof row.day !== 'string') return [];
    return [{
      day: row.day,
      sleep_opportunity_hours: typeof row.sleep_opportunity_hours === 'number' ? row.sleep_opportunity_hours : null,
      fatigue: typeof row.fatigue === 'number' ? row.fatigue : null,
    }];
  });
}

function asLogs(value: unknown): RecoveryLog[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (item === null || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    if (typeof row.session_date !== 'string') return [];
    return [{
      session_date: row.session_date,
      session_quality: typeof row.session_quality === 'number' ? row.session_quality : null,
      first_technical_failure: typeof row.first_technical_failure === 'string' ? row.first_technical_failure : null,
      next_training_adjustment: typeof row.next_training_adjustment === 'string' ? row.next_training_adjustment : null,
    }];
  });
}

export default function ParentRecoveryCard({ athleteId }: { readonly athleteId: string }) {
  const [answer, setAnswer] = useState<Answer | null>(null);

  useEffect(() => {
    if (!athleteId) return undefined;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/parent/athlete-recovery?athlete_id=${encodeURIComponent(athleteId)}`,
          { method: 'GET', credentials: 'include', signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          // Not this parent's to read (an adult child, a link that ended): the same as nothing to show, as for body mass.
          setAnswer({ athleteId, state: 'read', checkIns: [], logs: [] });
          return;
        }
        if (!response.ok) {
          setAnswer({ athleteId, state: 'failed', checkIns: [], logs: [] });
          return;
        }
        const payload = (await response.json().catch(() => null)) as { recovery?: unknown; withheld?: unknown } | null;
        if (controller.signal.aborted) return;
        const recovery = payload?.recovery;
        if ((recovery === null || recovery === undefined) && payload?.withheld === 'no_date_of_birth') {
          // The read fails closed on age: the gym has no date of birth on file for this child, so nothing is read (App Overwatch, 2026-12-20).
          setAnswer({ athleteId, state: 'no_date_of_birth', checkIns: [], logs: [] });
          return;
        }
        if (recovery === null || recovery === undefined) {
          // An adult child, or nothing the parent may read yet: nothing is drawn. A body that is not the
          // route's own shape is a failed read, not "nothing".
          setAnswer(payload && 'recovery' in payload
            ? { athleteId, state: 'read', checkIns: [], logs: [] }
            : { athleteId, state: 'failed', checkIns: [], logs: [] });
          return;
        }
        const body = recovery as Record<string, unknown>;
        setAnswer({ athleteId, state: 'read', checkIns: asCheckIns(body.check_ins), logs: asLogs(body.session_logs) });
      } catch {
        if (!controller.signal.aborted) setAnswer({ athleteId, state: 'failed', checkIns: [], logs: [] });
      }
    })();
    return () => controller.abort();
  }, [athleteId]);

  // A late answer for another child is never drawn.
  const shown = answer && answer.athleteId === athleteId ? answer : null;
  if (!shown) return null;

  if (shown.state === 'failed') {
    return (
      <div data-kept="" className="mat-paper rounded-[var(--r-md)] p-[var(--s4)]" data-testid="parent-recovery">
        <p className="t-body" role="status">Your child&apos;s sleep and recovery notes could not be read just now.</p>
      </div>
    );
  }
  if (shown.state === 'no_date_of_birth') {
    return (
      <div className="mat-paper rounded-[var(--r-md)] p-[var(--s4)]" data-testid="parent-recovery">
        <p className="t-body" role="status">{NO_DATE_OF_BIRTH_LINE}</p>
      </div>
    );
  }
  if (shown.checkIns.length === 0 && shown.logs.length === 0) return null;

  return (
    <div data-kept="" className="mat-paper rounded-[var(--r-md)] p-[var(--s4)]" data-testid="parent-recovery">
      <p className="t-label">Sleep and recovery</p>
      <p className="t-data mt-[var(--s2)]" data-parent-recovery-line>{RECOVERY_PARENT_CARD_LINE}</p>
      {shown.checkIns.length > 0 && (
        <ul className="mt-[var(--s3)] space-y-[var(--s2)]" aria-label="Morning check-ins" data-parent-recovery-check-ins>
          {shown.checkIns.map((row) => (
            <li key={row.day} className="t-body">
              <span className="font-semibold">{dayText(row.day)}</span>
              {': '}
              {hoursText(row.sleep_opportunity_hours)}; tiredness {fatigueText(row.fatigue)}.
            </li>
          ))}
        </ul>
      )}
      {shown.logs.length > 0 && (
        <ul className="mt-[var(--s3)] space-y-[var(--s3)]" aria-label="After-training notes" data-parent-recovery-logs>
          {shown.logs.map((log, index) => (
            <li key={`${log.session_date}-${index}`} className="t-body space-y-[var(--s1)]">
              <p className="font-semibold">{dayText(log.session_date)}: technique {qualityText(log.session_quality)}.</p>
              <p>{FIRST_SLIP_QUESTION.replace(' (optional)', '')} {log.first_technical_failure ?? NOT_REPORTED}</p>
              <p>{NEXT_TIME_QUESTION.replace(' (optional)', '')} {log.next_training_adjustment ?? NOT_REPORTED}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
