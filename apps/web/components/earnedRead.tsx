'use client';

import { useCallback, useRef, useState } from 'react';

import EarnedItemsCard, { type EarnedAudience, type EarnedItemsPayload } from './EarnedItemsCard';
import { apiBase } from '@/lib/apiBase';
import { useRereadOnReturn } from './useRereadOnReturn';
import b from './KitBench.module.css';

/*
 * READING ONE ATHLETE'S EARNED ITEMS, FOR THE PAGES THAT SHOW THEM (lane
 * FLOORCARD: FC-1b's athlete page, FC-1c's guardian and coach pages).
 *
 * One read, FC-1a's route, which checks the reader against the athlete on
 * every call (assertActorCanAccessAthlete). A 200 without the five lists is a
 * failed read, never "nothing earned"; a failed read says so and offers a
 * retry.
 */

/** A read the server refused (signed out, no longer allowed to read this athlete) says so: a return read drops the card for it and keeps it only for a network error or a server fault. */
export class EarnedReadError extends Error {
  constructor(readonly status: number) {
    super('earned');
  }

  get refused(): boolean {
    return this.status === 401 || this.status === 403 || this.status === 404;
  }
}

export function wasRefused(error: unknown): boolean {
  return error instanceof EarnedReadError && error.refused;
}

export async function readEarnedFor(athleteId: string, signal?: AbortSignal): Promise<EarnedItemsPayload> {
  const response = await fetch(
    `${apiBase()}/api/pilot/earned/athlete?athlete_id=${encodeURIComponent(athleteId)}`,
    { method: 'GET', credentials: 'include', signal },
  );
  if (!response.ok) throw new EarnedReadError(response.status);
  const payload = (await response.json()) as Partial<EarnedItemsPayload> | null;
  if (
    !payload
    || !Array.isArray(payload.session_seals)
    || !Array.isArray(payload.milestones)
    || !Array.isArray(payload.recognitions)
    || !Array.isArray(payload.goals_reached)
    || !Array.isArray(payload.one_percent_club)
  ) {
    throw new Error('shape');
  }
  return payload as EarnedItemsPayload;
}

export type EarnedReading =
  | { readonly state: 'idle' }
  | { readonly state: 'loading'; readonly athleteId: string }
  | { readonly state: 'failed'; readonly athleteId: string }
  | {
    readonly state: 'loaded';
    readonly athleteId: string;
    readonly earned: EarnedItemsPayload;
    /** What the card calls when its "Show older" is refused: this athlete's reading becomes `failed`. */
    readonly refuse?: () => void;
  };

/**
 * The reading for the athlete picked last, on a page where a person picks one
 * athlete at a time. Each read is numbered and only the newest is kept, so a
 * slower answer for the athlete picked before cannot land under the one picked
 * after: the card names nobody, so nothing on screen would disagree (the guard
 * SentRecognitions and the guardian's plan page carry for the same reason).
 */
export function useEarnedReading(): { reading: EarnedReading; read: (athleteId: string) => void } {
  const [reading, setReading] = useState<EarnedReading>({ state: 'idle' });
  const newest = useRef(0);
  // The athlete last picked: the one a return re-reads (REREAD-4).
  const picked = useRef('');

  // A refused "Show older" on the card is a refused read of the page: the card is dropped, as it is
  // for a refused re-read below (a guardian whose link was removed must not keep the child's card).
  const refuseFor = useCallback((athleteId: string) => () => {
    setReading((current) => (current.state === 'loaded' && current.athleteId === athleteId
      ? { state: 'failed', athleteId }
      : current));
  }, []);

  const read = useCallback((athleteId: string) => {
    const mine = ++newest.current;
    picked.current = athleteId;
    if (!athleteId) {
      setReading({ state: 'idle' });
      return;
    }
    setReading({ state: 'loading', athleteId });
    readEarnedFor(athleteId).then(
      (earned) => {
        if (newest.current === mine) setReading({ state: 'loaded', athleteId, earned, refuse: refuseFor(athleteId) });
      },
      () => {
        if (newest.current === mine) setReading({ state: 'failed', athleteId });
      },
    );
  }, [refuseFor]);

  // When the screen comes back into view the athlete on screen is read again, quietly: no
  // "Reading..." flash, a failed re-read keeps the card, and it shares the picker's numbering so
  // an older answer never replaces a newer one or another athlete's.
  const rereadPicked = useCallback(async (signal: AbortSignal) => {
    const athleteId = picked.current;
    if (!athleteId) return;
    const mine = ++newest.current;
    try {
      const earned = await readEarnedFor(athleteId, signal);
      if (signal.aborted || newest.current !== mine) return;
      setReading({ state: 'loaded', athleteId, earned, refuse: refuseFor(athleteId) });
    } catch (error) {
      if (signal.aborted || newest.current !== mine) return;
      // The card already read stays through a network error or a server fault, never through a
      // refusal: a guardian whose link was removed meanwhile must not keep the child's card.
      setReading((current) => (current.state === 'loaded' && current.athleteId === athleteId && !wasRefused(error)
        ? current
        : { state: 'failed', athleteId }));
    }
  }, [refuseFor]);
  useRereadOnReturn(rereadPicked);

  return { reading, read };
}

/**
 * What a picked athlete's reading looks like: whose record it is (the card
 * itself names nobody), the status lines (only these are announced, not the
 * whole card when it lands), a 55px retry when the read failed, and the card.
 * Nothing while nobody is picked.
 */
export function EarnedReadingView({
  reading,
  audience,
  subject,
  onRetry,
  stall = false,
}: {
  readonly reading: EarnedReading;
  readonly audience: EarnedAudience;
  /** The picked athlete's or child's name, as the page's own picker shows it. */
  readonly subject: string;
  readonly onRetry: () => void;
  /** Drawn as the Locker pages' changing-room stall, the name on tape over it (KitBench.module.css). */
  readonly stall?: boolean;
}) {
  if (reading.state === 'idle') return null;
  /** One part, in the look the page chose; `paper` is a sheet of the room's own. */
  const hang = (old: string, bench: string, paper = false) =>
    stall ? { className: bench, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  return (
    <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', b.place)}>
      {/* PROPOSED wording, as the guardian's plan page heads its panel ("Blocks for <name>"). */}
      <h2 {...hang('t-command text-[length:var(--t-lg)]', b.tape, true)}>For {subject}</h2>
      <div aria-live="polite" {...hang('mt-[var(--s3)]', b.lines)}>
        {reading.state === 'loading' && (
          <p {...hang('text-[length:var(--t-md)] text-[color:var(--bone-300)]', b.slip, true)}>Reading what they have earned…</p>
        )}
        {reading.state === 'failed' && (
          <p {...hang('text-[length:var(--t-md)] text-[color:var(--bone-100)]', `${b.slip} ${b.failed}`, true)}>
            This could not be read right now. This is not a statement that nothing has been earned.
          </p>
        )}
      </div>
      {reading.state === 'failed' && (
        <div {...hang('mt-[var(--s3)]', b.again)}>
          <button
            type="button"
            className="btn btn--kiosk min-h-[var(--tap)] text-[length:var(--t-md)]"
            onClick={onRetry}
          >
            Try again
          </button>
        </div>
      )}
      {reading.state === 'loaded' && <EarnedItemsCard earned={reading.earned} audience={audience} onRefused={reading.refuse} stall={stall} />}
    </section>
  );
}
