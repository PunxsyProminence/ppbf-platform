'use client';

import type { EndedSessionLog, SessionLogAnswers } from './useEndedSessionLogs';
import { RECOVERY_SEEN_BY_CARD_LINE } from '@/src/shared/recoverySeenByLines';
import {
  FIRST_SLIP_QUESTION,
  NEXT_TIME_QUESTION,
  SESSION_LOG_TEXT_MAX,
  SESSION_QUALITY_LEVELS,
  SESSION_QUALITY_QUESTION,
} from '@/src/shared/sessionLogScale';

/*
 * One ended session's after-training notes (NUTRI-1 PR 5b; docs/current/NUTRI1_PR5B_PLAN.md point 4). A PURE VIEW:
 * the words, the status and the timers live in useEndedSessionLogs, so a remount of this card (a tab switch, a
 * parent key change) shows the entry as it stands and sends nothing. Shown only after the check-out has saved.
 * Nothing here scores, judges, colours or warns about an answer. Words are PROPOSED copy (Jason's to change).
 */
export default function AfterTrainingLog({
  entry,
  onEdit,
  onSend,
  onClose,
  showSeenByLine = false,
}: {
  readonly entry: EndedSessionLog;
  readonly onEdit: (sessionId: string, change: Partial<SessionLogAnswers>) => void;
  readonly onSend: (sessionId: string) => void;
  readonly onClose: (sessionId: string) => void;
  /** The "who can see this" line (NUTRI-1 PR 11a): shown for an athlete not known to be an adult. */
  readonly showSeenByLine?: boolean;
}) {
  const sending = entry.status === 'sending';
  const saved = entry.status === 'saved';
  const editable = !sending && !saved && (entry.status === 'unknown' || entry.retryable);
  const id = entry.sessionId;
  return (
    <section
      aria-label="Your after-training notes"
      data-after-training-log={id}
      className="space-y-[var(--s3)]"
      aria-busy={sending}
    >
      <p className="t-label">Your after-training notes</p>
      {showSeenByLine ? <p className="t-data" data-seen-by-line="after_training">{RECOVERY_SEEN_BY_CARD_LINE}</p> : null}
      {sending ? <p role="status">Saving your notes...</p> : null}
      {saved ? <p role="status">Saved.</p> : null}
      {!sending && !saved ? (
        <p role="alert" data-after-training-line>
          {entry.line}
        </p>
      ) : null}

      {!saved ? (
        <>
          <fieldset className="space-y-[var(--s2)]" disabled={!editable}>
            <legend className="t-label mb-[var(--s2)]">{SESSION_QUALITY_QUESTION}</legend>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-[var(--s2)]">
              {SESSION_QUALITY_LEVELS.map((level) => {
                const selected = entry.quality === level.value;
                return (
                  <button
                    key={level.value}
                    type="button"
                    aria-label={`${SESSION_QUALITY_QUESTION} ${level.value}, ${level.label}`}
                    aria-pressed={selected}
                    disabled={!editable}
                    onClick={() => onEdit(id, { quality: selected ? null : level.value })}
                    className={`btn btn--kiosk ${selected ? '' : 'btn--ghost'}`}
                  >
                    <span className="t-data">{level.value}</span> {level.label}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <label className="field block">
            <span className="t-label">{FIRST_SLIP_QUESTION}</span>
            <textarea
              className="input"
              value={entry.firstSlip}
              maxLength={SESSION_LOG_TEXT_MAX}
              disabled={!editable}
              onChange={(event) => onEdit(id, { firstSlip: event.target.value })}
            />
            <span className="t-data">{Array.from(entry.firstSlip).length} of {SESSION_LOG_TEXT_MAX}</span>
          </label>
          <label className="field block">
            <span className="t-label">{NEXT_TIME_QUESTION}</span>
            <textarea
              className="input"
              value={entry.nextTime}
              maxLength={SESSION_LOG_TEXT_MAX}
              disabled={!editable}
              onChange={(event) => onEdit(id, { nextTime: event.target.value })}
            />
            <span className="t-data">{Array.from(entry.nextTime).length} of {SESSION_LOG_TEXT_MAX}</span>
          </label>
          <div className="flex flex-wrap gap-[var(--s3)]">
            {entry.retryable && !sending ? (
              <button type="button" className="btn" onClick={() => onSend(id)}>
                Try again
              </button>
            ) : null}
            {!sending ? (
              <button type="button" className="btn btn--ghost" onClick={() => onClose(id)}>
                {entry.status === 'unknown' ? 'Leave without sending (it is not known whether they saved)' : 'Close'}
              </button>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
