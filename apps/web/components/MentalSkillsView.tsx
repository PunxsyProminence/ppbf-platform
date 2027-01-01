import { CUE_KIND_LABELS, type SelfTalkCueKind } from '@/src/lib/mentalSkills/content';
import { formatGymDayShort } from '@/src/lib/gymTime';
import m from './HeadGameMirror.module.css';

/*
 * One athlete's mental skills, read-only: the coach's mental-domain goals,
 * the athlete's current self-talk cue, and their recent imagery sessions.
 * Rendered by /athlete/mental-skills now and by the guardian page next.
 *
 * NOTHING IS COMPUTED. No total minutes, no streak, no weekly figure and no
 * count of sessions: each row is shown as the athlete logged it. A total shown
 * to a child reads as a score, and no target was ever set (the unsourced
 * "45 minutes a week" figure was deliberately not shipped).
 *
 * A failed read never renders as "nothing logged": the four states are kept
 * apart, as on the development plan pages.
 */

export interface MentalGoal {
  objective_id: string;
  objective: string;
}

export interface MentalSkillsData {
  current_cue: { entry_id?: string; cue_text: string; cue_kind: SelfTalkCueKind; logged_on: string } | null;
  imagery_sessions: Array<{ entry_id: string; minutes: number; logged_on: string }>;
}

export type LoadState = 'loading' | 'loaded' | 'unavailable';

/** A Remove button next to an entry. Only the athlete's own page passes
 * onRemove (OD-2026-10-04-023: the athlete removes their own, nobody else);
 * without it the view stays read-only. */
function RemoveButton({ entryId, label, onRemove, disabled, mirror }: {
  readonly entryId: string | undefined;
  readonly label: string;
  readonly onRemove: ((entryId: string) => void) | undefined;
  readonly disabled: boolean;
  readonly mirror: boolean;
}) {
  if (!onRemove || !entryId) return null;
  return (
    <button type="button" onClick={() => onRemove(entryId)} disabled={disabled} aria-label={label} className={mirror ? 'btn btn--ghost' : 'btn btn--ghost ml-[var(--s3)] disabled:opacity-50'}>
      Remove
    </button>
  );
}

export default function MentalSkillsView({
  state,
  data,
  goals,
  goalsState,
  subjectLabel,
  onRemove,
  removing = false,
  mirror = false,
}: {
  readonly state: LoadState;
  readonly data: MentalSkillsData | null;
  readonly goals: readonly MentalGoal[];
  readonly goalsState: LoadState;
  readonly subjectLabel: string;
  readonly onRemove?: (entryId: string) => void;
  readonly removing?: boolean;
  /** Drawn on the glass of the shadow-boxing mirror (HeadGameMirror.module.css). The page chooses its look; the view says
   *  and does the same in both. */
  readonly mirror?: boolean;
}) {
  const hang = (old: string, glass: string, paper = false) =>
    mirror ? { className: glass, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  return (
    <div {...hang('space-y-[var(--s5)]', m.glass)}>
      <section aria-labelledby="mental-goals-heading" {...hang('space-y-[var(--s2)]', m.part)}>
        <h2 id="mental-goals-heading" {...hang('t-eyebrow', m.name)}>Mental goals from the coach</h2>
        {goalsState === 'loading' && <p {...hang('t-muted', m.slip, true)}>Loading…</p>}
        {goalsState === 'unavailable' && (
          <p {...hang('t-muted', `${m.slip} ${m.failed}`, true)} role="alert">The goals could not be read right now. Ask your coach.</p>
        )}
        {goalsState === 'loaded' && goals.length === 0 && (
          <p {...hang('t-muted', m.slip, true)}>No mental goals in {subjectLabel} development plan yet.</p>
        )}
        {goalsState === 'loaded' && goals.length > 0 && (
          <ul {...hang('space-y-[var(--s2)]', m.goals)}>
            {goals.map((goal) => (
              <li key={goal.objective_id} {...hang('t-data', m.goal, true)}>{goal.objective}</li>
            ))}
          </ul>
        )}
      </section>

      {state === 'loading' && <p {...hang('t-muted', m.slip, true)}>Loading…</p>}
      {state === 'unavailable' && (
        <p {...hang('t-muted', `${m.slip} ${m.failed}`, true)} role="alert">This could not be read right now. Ask your coach.</p>
      )}
      {state === 'loaded' && data && (
        <>
          <section aria-labelledby="current-cue-heading" {...hang('space-y-[var(--s2)]', m.part)}>
            <h2 id="current-cue-heading" {...hang('t-eyebrow', m.name)}>Self-talk cue</h2>
            {data.current_cue ? (
              <>
                <p {...hang('t-command m-0', m.cue, true)}>{data.current_cue.cue_text}</p>
                <p {...hang('t-label m-0', m.kind, true)}>
                  {CUE_KIND_LABELS[data.current_cue.cue_kind] ?? data.current_cue.cue_kind}
                  {formatGymDayShort(data.current_cue.logged_on) ? ` · set ${formatGymDayShort(data.current_cue.logged_on)}` : ''}
                  <RemoveButton entryId={data.current_cue.entry_id} label="Remove this cue" onRemove={onRemove} disabled={removing} mirror={mirror} />
                </p>
              </>
            ) : (
              <p {...hang('t-muted', m.slip, true)}>No cue chosen yet.</p>
            )}
          </section>

          <section aria-labelledby="imagery-log-heading" {...hang('space-y-[var(--s2)]', m.part)}>
            <h2 id="imagery-log-heading" {...hang('t-eyebrow', m.name)}>Imagery sessions</h2>
            {data.imagery_sessions.length === 0 ? (
              <p {...hang('t-muted', m.slip, true)}>No imagery sessions logged yet.</p>
            ) : (
              <ul {...hang('space-y-[var(--s1)]', m.strips)}>
                {data.imagery_sessions.map((session) => (
                  <li key={session.entry_id} {...hang('t-data', m.strip, true)}>
                    {formatGymDayShort(session.logged_on) ?? session.logged_on}: {session.minutes} min
                    <RemoveButton
                      entryId={session.entry_id}
                      label={`Remove the ${session.minutes} min session from ${formatGymDayShort(session.logged_on) ?? session.logged_on}`}
                      onRemove={onRemove}
                      disabled={removing}
                      mirror={mirror}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
