/*
 * SHADOW U3: the knowledge ladder on the knowledge page. The server supplies states only (knowledgeLadderReader.ts, staff
 * only, off by default); the words here are the product copy for them. Never diagnostic, no numbers, no names.
 * The records are typed against the reader, so tsc refuses a reason or level that has no words here.
 */
import { useId } from 'react';

import type { KnowledgeLadderReason, KnowledgeLadderState } from '@/src/server/pilot/knowledgeLadderReader';

export const LADDER_REASON_SENTENCES: Record<KnowledgeLadderReason, string> = {
  TIER_NOT_ESTABLISHED: 'The saved record is below the Established level.',
  SUPERSEDED: 'A later record has replaced this one.',
  NEWER_SNAPSHOT: 'There is a newer record of this behaviour.',
  PATTERN_BAR_NOT_IN_FORCE: 'The gym rule it was judged by is no longer in use.',
  CALIBRATION_BAR_NOT_IN_FORCE: 'The coach agreement rule it needs is missing or no longer in use.',
  NOT_IN_CONTEXT: 'It did not pass the final check, and no reason was found.',
  LESSON_BAR_HELD: 'Lessons are not counted yet, because the rule for judging them is not in place.',
};

export const LADDER_LEVEL_WORDS: Record<NonNullable<KnowledgeLadderState['tier']>, string> = {
  emerging: 'Emerging',
  pattern: 'Pattern',
  established: 'Established',
};

export const LADDER_COUNTED_SENTENCE = 'It is established: the latest saved record, under rules still in use.';
export const LADDER_UNKNOWN_SENTENCE = 'It is not counted, for a reason this page does not recognise.';

function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

export interface LadderSubject {
  key: string;
  athleteId: string;
  behaviourKey: string;
  pattern: KnowledgeLadderState | null;
  lesson: KnowledgeLadderState | null;
}

/** One entry per athlete and behaviour. The reader answers newest first, so the first record of each kind is the latest. */
export function ladderSubjects(items: readonly KnowledgeLadderState[]): LadderSubject[] {
  const subjects = new Map<string, LadderSubject>();
  for (const item of items) {
    const key = JSON.stringify([item.athlete_id, item.behaviour_key]);
    let subject = subjects.get(key);
    if (!subject) {
      subject = { key, athleteId: item.athlete_id, behaviourKey: item.behaviour_key, pattern: null, lesson: null };
      subjects.set(key, subject);
    }
    if (item.policy_kind === 'athlete_lesson') subject.lesson ??= item;
    else subject.pattern ??= item;
  }
  return [...subjects.values()];
}

function LadderStanding({ label, state }: Readonly<{ label: string; state: KnowledgeLadderState }>) {
  const counted = state.counted === true;
  const sentences = counted
    ? [LADDER_COUNTED_SENTENCE]
    : [...new Set(state.reasons.map((reason) => own(LADDER_REASON_SENTENCES, reason) ?? LADDER_UNKNOWN_SENTENCE))];
  if (sentences.length === 0) sentences.push(LADDER_UNKNOWN_SENTENCE);

  return (
    <div role="group" aria-label={label} className="mt-[var(--s3)]">
      <span className={counted ? 'badge badge--cleared' : 'badge badge--filed'}>
        <i>{counted ? '✓' : '◌'}</i>
        {label}: {counted ? 'Counted' : 'Not counted'}
      </span>
      {state.policy_kind === 'pattern_formation' ? (
        <p className="t-typed mt-[var(--s2)] text-[length:var(--t-sm)]">
          Level: {state.tier === null ? 'None' : (own(LADDER_LEVEL_WORDS, state.tier) ?? 'Unknown')}
        </p>
      ) : null}
      {sentences.map((sentence) => (
        <p key={sentence} className="t-typed mt-[var(--s2)] text-[length:var(--t-sm)]">
          {sentence}
        </p>
      ))}
    </div>
  );
}

export default function KnowledgeLadderCard({ subject }: Readonly<{ subject: LadderSubject }>) {
  // Named by behaviour and athlete record id, so two athletes' cards for one behaviour do not share a name.
  const titleId = useId();
  const athleteLineId = useId();
  return (
    <article aria-labelledby={`${titleId} ${athleteLineId}`} className="relative mat-paper rounded-[var(--r-sm)] p-[var(--s4)]">
      <span className="pin pin--brass" aria-hidden="true" />
      <p id={titleId} className="t-typed text-[length:var(--t-sm)] font-bold">{subject.behaviourKey.replaceAll('_', ' ')}</p>
      {subject.pattern ? <LadderStanding label="Pattern" state={subject.pattern} /> : null}
      {subject.lesson ? <LadderStanding label="Lesson" state={subject.lesson} /> : null}
      <p id={athleteLineId} className="t-data mt-[var(--s2)]">
        <span className="text-[color:var(--hide-800)]">athlete / {subject.athleteId}</span>
      </p>
    </article>
  );
}
