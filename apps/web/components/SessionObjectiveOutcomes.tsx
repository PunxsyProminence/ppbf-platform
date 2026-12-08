'use client';

import { useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';

/* What a delivered session did for an objective it addressed, in the coach's
   words (lane OUTCOME-1c, CAP-D-012; plan docs/current/OUTCOME1_PLAN.md).

   THE COACH STATES IT. The form opens with no outcome chosen and stays that
   way until a person picks one. Nothing here suggests, defaults, counts or
   summarizes an outcome: no "2 of 3 met", no tally, no bar. An outcome never
   moves the objective's status, which stays the coach's separate choice.

   "No outcome recorded" (nobody wrote one) and "Not judged" (the coach chose
   to say so) are different things and read differently.

   A changed mind is a new entry. The newest is shown as the outcome and the
   rest stay readable as earlier entries; nothing is edited or removed. */

export const OUTCOME_LABELS = {
  met: 'Met',
  partly_met: 'Partly met',
  not_met: 'Not met',
  not_judged: 'Not judged',
} as const;

export type OutcomeWord = keyof typeof OUTCOME_LABELS;
export type OutcomesState = 'loading' | 'loaded' | 'unavailable';

/** One entry as GET /api/pilot/coach/session-objective-outcomes returns it. */
export interface OutcomeEntry {
  outcome_id: string;
  run_id: string;
  objective_id: string;
  outcome: OutcomeWord;
  note: string;
  recorded_by_name: string;
  recorded_at: string;
  script_name: string;
  delivered_on: string;
}

const NOTE_MAX = 2000;
const day = (value: string) => formatGymDay(value) ?? value;

function Entry({ entry }: { entry: OutcomeEntry }) {
  return (
    <div className="space-y-[var(--s1)]">
      <p className="t-body m-0 font-semibold">{OUTCOME_LABELS[entry.outcome] ?? entry.outcome}</p>
      {entry.note ? <p className="t-body m-0 whitespace-pre-wrap">{entry.note}</p> : null}
      <p className="t-muted m-0">
        By {entry.recorded_by_name}, {day(entry.recorded_at)}
      </p>
    </div>
  );
}

/**
 * Under one objective a session is marked as addressing: the outcome the coach
 * recorded (or that none is), a form to record one, and earlier entries.
 * `entries` are this session's entries for this objective, newest first.
 */
export function SessionObjectiveOutcome({
  blockId,
  runId,
  objectiveId,
  entries,
  state,
  onRecorded,
}: {
  blockId: string;
  runId: string;
  objectiveId: string;
  entries: OutcomeEntry[];
  state: OutcomesState | undefined;
  onRecorded: () => Promise<void>;
}) {
  const [outcome, setOutcome] = useState<OutcomeWord | ''>('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const idBase = `outcome-${runId}-${objectiveId}`;

  async function record(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !outcome) return;
    setSaving(true);
    setError('');
    setDone(false);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/session-objective-outcomes`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ run_id: runId, objective_id: objectiveId, block_id: blockId, outcome, note }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        // The server's own words: a session no longer marked as addressing
        // this objective must say so.
        setError(payload.error ?? 'The outcome could not be recorded.');
        return;
      }
      setOutcome('');
      setNote('');
      setDone(true);
      // Read back rather than adding locally: what is on screen is what was stored.
      await onRecorded();
    } catch {
      setError('The outcome could not be recorded. Nothing was stored.');
    } finally {
      setSaving(false);
    }
  }

  if (state === 'loading' || state === undefined) {
    return <p className="t-muted m-0">Loading the outcome...</p>;
  }
  if (state === 'unavailable') {
    return (
      <p className="t-muted m-0 text-[var(--restricted-ink)]">
        The outcomes could not be read. This is not a statement that none is recorded.
      </p>
    );
  }

  const [current, ...earlier] = entries;
  return (
    <div className="space-y-[var(--s2)] pl-[var(--s3)]">
      <p className="t-label m-0">Outcome</p>
      {current ? <Entry entry={current} /> : <p className="t-muted m-0">No outcome recorded</p>}

      <form onSubmit={(event) => void record(event)} className="space-y-[var(--s2)]">
        <div className="field">
          <label htmlFor={`${idBase}-word`} className="t-label">
            {current ? 'Record a new outcome' : 'Record the outcome'}
          </label>
          <select
            id={`${idBase}-word`}
            value={outcome}
            onChange={(event) => setOutcome(event.target.value as OutcomeWord | '')}
            disabled={saving}
            className="select"
          >
            <option value="">Choose an outcome</option>
            {(Object.keys(OUTCOME_LABELS) as OutcomeWord[]).map((word) => (
              <option key={word} value={word}>{OUTCOME_LABELS[word]}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${idBase}-note`} className="t-label">
            What was achieved, and how the group responded (optional)
          </label>
          <textarea
            id={`${idBase}-note`}
            value={note}
            maxLength={NOTE_MAX}
            onChange={(event) => setNote(event.target.value)}
            disabled={saving}
            className="textarea"
            rows={2}
          />
        </div>
        {/* Disabled while a save is in flight (OVERWATCH GO on #2504), so a
            second click cannot record the same outcome twice. */}
        <button type="submit" className="btn" disabled={saving || !outcome}>
          {saving ? 'Recording...' : 'Record outcome'}
        </button>
        {error ? <p className="m-0 text-[var(--restricted-ink)]" role="alert">{error}</p> : null}
        {done && !error ? <p className="t-muted m-0" role="status">Outcome recorded.</p> : null}
      </form>

      {earlier.length > 0 && (
        <div className="space-y-[var(--s2)]">
          <p className="t-label m-0">Earlier entries</p>
          {earlier.map((entry) => <Entry key={entry.outcome_id} entry={entry} />)}
        </div>
      )}
    </div>
  );
}

/**
 * In the Objectives panel: every outcome recorded against one objective, by
 * session, newest session first. `entries` are this objective's entries in the
 * order the route returns them.
 */
export function ObjectiveOutcomeHistory({
  entries,
  state,
}: {
  entries: OutcomeEntry[];
  state: OutcomesState | undefined;
}) {
  if (state === 'unavailable') {
    return (
      <p className="t-muted m-0 text-[var(--restricted-ink)]">
        The session outcomes could not be read. This is not a statement that none is recorded.
      </p>
    );
  }
  if (state !== 'loaded') return null;
  if (entries.length === 0) {
    return <p className="t-muted m-0">No session outcome recorded.</p>;
  }
  return (
    <div className="space-y-[var(--s2)]">
      <p className="t-label m-0">Session outcomes</p>
      <ul className="list-none p-0 m-0 space-y-[var(--s2)]">
        {entries.map((entry, index) => (
          <li key={entry.outcome_id} className="space-y-[var(--s1)]">
            <p className="t-muted m-0">
              {day(entry.delivered_on)}, {entry.script_name}
              {index > 0 && entries[index - 1].run_id === entry.run_id ? ' (earlier entry)' : ''}
            </p>
            <Entry entry={entry} />
          </li>
        ))}
      </ul>
    </div>
  );
}
