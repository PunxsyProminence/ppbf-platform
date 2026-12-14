'use client';

import { useCallback, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { useRereadOnReturn } from './useRereadOnReturn';
import { formatCalendarDay } from '@/lib/calendarDay';

/**
 * THE FIRST TIME THEY DID IT ON THEIR OWN, READ BACK (lane SKILL-1, PR
 * SKILL-1c, CAP-F-013; plan docs/current/SKILL1_PLAN.md section 3).
 *
 * The athlete's own record and a linked guardian's Progress tab show the drills
 * a coach marked as first done without the coach's cue or help: the drill, the
 * day, what the coach saw it in, the coach's note and the coach's name, oldest
 * first. READ-ONLY. The coach decides; nothing here asks for one, scores one or
 * says what is missing.
 *
 * The read is GET /api/pilot/achievements/independent behind
 * assertActorCanAccessAthlete, the same rule the milestones beside this panel
 * pass. The athlete and a parent receive the family shape, which carries no
 * account, mark, drill, session or attempt id.
 *
 * Nothing marked yet: the panel is absent, as the mentorship section is. A
 * read that failed says so in one line; it is never shown as an empty record.
 */

interface IndependentSkill {
  drill_name: string;
  performed_on: string;
  evidence_kind: string;
  note: string;
  marked_by_name: string | null;
}

type Audience = 'athlete' | 'family';
type LoadState = 'loading' | 'ready' | 'unavailable';

const SEEN_IN: Record<string, string> = {
  session: 'seen in a session',
  attempt: 'seen in a recorded attempt',
  note: 'from the coach’s note',
};

export default function IndependentSkills({ athleteId, audience = 'athlete' }: {
  athleteId: string | null;
  audience?: Audience;
}) {
  const [items, setItems] = useState<IndependentSkill[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const isFamily = audience === 'family';

  // Read on mount and again when the screen comes back into view, so a skill
  // awarded or withdrawn reaches an open screen (REREAD-1). A new athleteId
  // makes a new read; the hook drops the previous person's late answer.
  const load = useCallback(async (signal: AbortSignal) => {
    if (!athleteId) return;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/achievements/independent?athlete_id=${encodeURIComponent(athleteId)}`,
        { method: 'GET', credentials: 'include', signal },
      );
      if (!response.ok) throw new Error('unavailable');
      const body = (await response.json()) as { items?: unknown } | null;
      if (signal.aborted) return;
      if (!body || !Array.isArray(body.items)) throw new Error('unavailable');
      setItems(body.items as IndependentSkill[]);
      setState('ready');
    } catch {
      if (!signal.aborted) setState('unavailable');
    }
  }, [athleteId]);
  useRereadOnReturn(load);

  if (!athleteId || state === 'loading') return null;

  const heading = isFamily ? 'Does it without help' : 'On your own';
  const shell = isFamily ? 'mat-paper rounded-[var(--r-lg)] p-[var(--s5)]' : 'pap pap--card age-1 lift-1 tcard';

  // One quiet line, as the achievements panel gives its coaches' notes when they
  // cannot be read (AthleteAchievements.tsx): never shown as an empty record,
  // and not an alert over the rest of the page for a secondary read.
  if (state === 'unavailable') {
    return (
      <section className={shell} aria-label={heading}>
        <p className={isFamily ? 't-muted' : 'text-[length:var(--t-md)] text-[color:var(--card-ink-muted)]'}>
          {`${heading}: this could not be loaded just now.`}
        </p>
      </section>
    );
  }

  if (items.length === 0) return null;

  return (
    <section className={shell} aria-label={heading}>
      <h3 className={isFamily ? 't-label' : 'tcard-title'}>{heading}</h3>
      <p className="tcard-sub">
        {isFamily
          ? 'The first time they ran a drill without a cue or help, as their coach saw it.'
          : 'The first time you ran a drill without a cue or help, as your coach saw it.'}
      </p>
      <ul role="list" className="mt-[var(--s3)] space-y-[var(--s3)]">
        {items.map((item, index) => (
          <li key={`${index}:${item.drill_name}:${item.performed_on}`}>
            {/* Card ink on the athlete's card stock, body ink on the family's paper:
                the achievements panel's own pair (AthleteAchievements.tsx). */}
            <p className={isFamily ? 't-body' : 'text-[length:var(--t-md)] text-[color:var(--card-ink)]'}>
              <strong>{item.drill_name}</strong>
              {` · ${formatCalendarDay(item.performed_on)} · ${SEEN_IN[item.evidence_kind] ?? item.evidence_kind}`}
              {item.marked_by_name ? ` · ${item.marked_by_name}` : ''}
            </p>
            {item.note && (
              <p
                className={isFamily ? 't-body mt-[var(--s2)]' : 'mt-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--card-ink)]'}
                style={{ fontFamily: 'var(--font-hand)' }}
              >
                {`“${item.note}”`}
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
