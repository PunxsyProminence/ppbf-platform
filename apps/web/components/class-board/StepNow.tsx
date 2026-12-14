import type { ReactNode } from 'react';
import { formatGymTimeOfDay } from '@/lib/gymTime';
import { contactLabel, W } from './words';

/**
 * The step running now, big on the slate: where the class is, the contact
 * chip, how the class stands against the plan, the name, who to check first,
 * the coach cue, one "look for" line, and what comes next. `check` takes a
 * CheckBeforeContact. `pace` is words the caller has worked out from what it
 * read ("2 min behind"); a sparring step passes none.
 *
 * Contact level, the coach cue and the look-for line are optional (ruling 7):
 * without them the part draws nothing in their place. `lastRead` is set when
 * the read behind this step failed or is old: the step stays, with the time of
 * the last good read and Try again (PACKAGE.md, failed-read table).
 */
export function StepNow({
  index,
  total,
  name,
  level = 2,
  contact,
  pace,
  lastRead,
  check,
  cue,
  lookFor,
  next,
  onFullDrill,
}: {
  index: number;
  total: number;
  name: string;
  /** The step name's heading level: one below the board's title (default 2). */
  level?: 2 | 3 | 4;
  contact?: string;
  pace?: string;
  lastRead?: { at: Date | string; onRetry?: () => void };
  check?: ReactNode;
  cue?: string;
  lookFor?: string;
  next: { name: string; minutes: number | null } | null;
  onFullDrill?: () => void;
}) {
  const Name = `h${level}` as const;
  const c = contact ? contactLabel(contact) : null;
  const at = lastRead ? formatGymTimeOfDay(lastRead.at) : null;
  return (
    <div className="cb-now">
      <div>
        <div className="cb-now__k">
          <span>{W.stepOf(index + 1, total)}</span>
          {c ? <span className={`cb-chip cb-chip--${c.tone}`}>{c.label}</span> : null}
          {pace ? <span className="cb-now__pace">{pace}</span> : null}
        </div>
        {lastRead ? (
          <p className="cb-now__stale">
            {at ? W.lastRead(at) : W.lastReadUnknownTime}
            {lastRead.onRetry ? (
              <button type="button" className="cb-chalk-btn" onClick={lastRead.onRetry}>
                {W.tryAgain}
              </button>
            ) : null}
          </p>
        ) : null}
        <Name className={`cb-now__name${name.length > 44 ? ' cb-now__name--long' : ''}`}>{name}</Name>
      </div>
      {check}
      {cue ? <p className="cb-now__cue">{cue}</p> : null}
      {lookFor ? (
        <p className="cb-now__look">
          <b>{W.lookFor}</b>
          {lookFor}
        </p>
      ) : null}
      <div className="cb-now__nx">
        <p>
          {next ? (
            <>
              {`${W.next} `}
              <b>{next.name}</b>
              {`, ${next.minutes == null ? W.youSetTimeLower : W.minutes(next.minutes)}`}
            </>
          ) : (
            W.lastStep
          )}
        </p>
        {onFullDrill ? (
          <button type="button" className="cb-chalk-btn" onClick={onFullDrill}>
            {W.fullDrill}
          </button>
        ) : null}
      </div>
    </div>
  );
}
