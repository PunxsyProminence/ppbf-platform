'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import EarnedItemsCard, {
  EARNED_PAGE_NAME,
  EARNED_PAGE_SLUG,
  withItemOut,
  type EarnedItemsPayload,
  type LockerChoiceControls,
  type PinnableGoal,
} from '@/components/EarnedItemsCard';
import { EarnedReadError, readEarnedFor, wasRefused } from '@/components/earnedRead';
import b from '@/components/KitBench.module.css';
import NightTape from '@/components/look/NightTape';
import { useRoomLook } from '@/components/look/roomLook';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { apiBase } from '@/lib/apiBase';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';

/*
 * The athlete's own earned page (lane FLOORCARD, FC-1b; plan
 * docs/current/FLOORCARD_PLAN.md section 2). Read-only: what they have
 * earned here, each with what earned it.
 *
 * THEIR OWN RECORD. The page names no athlete of its own choosing: it asks the
 * session who is signed in and reads that athlete, and the route checks the
 * id against the session again (assertActorCanAccessAthlete: an athlete reads
 * only their own).
 *
 * A failed read never reads as "nothing earned yet": it says it could not be
 * read and offers a retry.
 *
 * The name is EARNED_PAGE_NAME ("Locker", Jason's) and the directory
 * EARNED_PAGE_SLUG (components/EarnedItemsCard.tsx). The Room Map's room
 * "The Locker" is a different thing and keeps its name. The <h1> stays a literal because the door
 * label test reads it (components/doorLabelsMatchTitles.test.ts); page.test.tsx
 * holds the h1, the door label, the constant and the directory equal.
 *
 * THE ATHLETE'S CHOICES (FC-2c): out or in the bag, the finish and the pin,
 * each sent as one PATCH of one field to /api/pilot/earned/choices (FC-2b),
 * one at a time and in order. A change shows at once; one that fails is
 * dropped, so its setting shows what the server holds, and the page says
 * which setting it was. The goals to pin are the athlete's own, from the
 * goals route they already read.
 */

type LoadState = 'loading' | 'loaded' | 'failed';
type Field = 'item' | 'finish' | 'pin';

/**
 * One change the athlete made: what it sets, for which athlete. `savedAt` is
 * when the server said yes, on the page's own clock; null while it waits.
 */
interface Change {
  readonly id: number;
  readonly athleteId: string;
  readonly field: Field;
  readonly apply: (earned: EarnedItemsPayload) => EarnedItemsPayload;
  readonly savedAt: number | null;
}

/** What a failed save names. PROPOSED wording. */
const FIELD_WORDS: Readonly<Record<Field, string>> = {
  item: 'what is out on your Locker',
  finish: 'the Locker finish',
  pin: 'the pinned goal',
};
/** The athlete's own-words goals, reached or not, from GET /api/pilot/goals/personal (which checks the reader). */
async function readPinnable(athleteId: string, signal: AbortSignal): Promise<PinnableGoal[]> {
  const response = await fetch(`${apiBase()}/api/pilot/goals/personal?athlete_id=${encodeURIComponent(athleteId)}`, {
    method: 'GET',
    credentials: 'include',
    signal,
  });
  const body = (await response.json()) as { items?: Array<{ goal_id: string; title: string; reached_at?: string | null }> };
  if (!response.ok || !Array.isArray(body.items)) throw new Error('goals');
  return body.items.map((goal) => ({ goal_id: goal.goal_id, title: goal.title, reached: Boolean(goal.reached_at) }));
}

async function readOwnEarned(signal?: AbortSignal): Promise<EarnedItemsPayload> {
  const sessionResponse = await fetch(`${apiBase()}/api/pilot/auth/session`, {
    method: 'POST',
    credentials: 'include',
    signal,
  });
  const session = (await sessionResponse.json()) as { authenticated?: boolean; athlete_id?: string };
  if (!sessionResponse.ok) throw new EarnedReadError(sessionResponse.status);
  if (!session.authenticated || !session.athlete_id) throw new EarnedReadError(401);

  // The one read and shape check the guardian's and coach's pages use too.
  return readEarnedFor(session.athlete_id, signal);
}

export default function AthleteEarnedPage() {
  // The page's own drawing in the new look: a bench with a kit bag on it. One page, two drawings: the reads, the choices
  // and the words are the same lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('lockers') === 'new';
  const hang = (old: string, bench: string, paper = false) =>
    newLook ? { className: bench, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  // The last read, and when it started on the page's clock (every read start and save moves it on).
  const [lastRead, setLastRead] = useState<{ earned: EarnedItemsPayload; at: number } | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  const [changes, setChanges] = useState<ReadonlyArray<Change>>([]);
  const [goals, setGoals] = useState<{ athleteId: string; items: PinnableGoal[] } | null>(null);
  const [saved, setSaved] = useState(false);
  const [unsaved, setUnsaved] = useState<ReadonlyArray<Field>>([]);
  const clock = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const waiting = useRef(0);
  const failed = useRef(new Set<Field>());
  const shownAthlete = useRef<string | undefined>(undefined);

  // What shows: the last read, with every change still waiting or saved after that read began, in
  // the order made. A failed change is dropped, so its field shows what the server holds.
  const earned = useMemo(() => lastRead && changes
    .filter((change) => change.athleteId === lastRead.earned.athlete_id && (change.savedAt === null || change.savedAt > lastRead.at))
    .reduce((shown, change) => change.apply(shown), lastRead.earned), [lastRead, changes]);

  /** A read that landed: it already holds every change saved before it began. */
  const landed = useCallback((next: EarnedItemsPayload, at: number) => {
    shownAthlete.current = next.athlete_id;
    setLastRead({ earned: next, at });
    setChanges((list) => list.filter((change) => change.savedAt === null || change.savedAt > at));
    setState('loaded');
  }, []);

  // The goals to pin, read again with every read of the page; held with the athlete they are for,
  // so another athlete's never show. A failed read leaves the pin out, rather than say there is none.
  const athleteId = earned?.athlete_id;
  const readAt = lastRead?.at;
  useEffect(() => {
    if (!athleteId) return;
    const controller = new AbortController();
    readPinnable(athleteId, controller.signal).then(
      (items) => {
        if (!controller.signal.aborted) setGoals({ athleteId, items });
      },
      () => {},
    );
    return () => controller.abort();
  }, [athleteId, readAt]);
  const pinnable = goals && goals.athleteId === athleteId ? goals.items : null;

  /** Shows the change at once, then sends it after every change before it. */
  function send(field: Field, body: object, apply: Change['apply']) {
    if (!athleteId) return;
    const change: Change = { id: (clock.current += 1), athleteId, field, apply, savedAt: null };
    setChanges((list) => [...list, change]);
    setSaved(false);
    setUnsaved([]);
    waiting.current += 1;
    queue.current = queue.current.then(async () => {
      // Another athlete now signed in on this screen: their Locker is not this change's to touch.
      if (shownAthlete.current !== athleteId) {
        setChanges((list) => list.filter((each) => each.id !== change.id));
      } else {
        const ok = await fetch(`${apiBase()}/api/pilot/earned/choices`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).then((response) => response.ok, () => false);
        if (!ok) failed.current.add(field);
        const savedAt = ok ? (clock.current += 1) : null;
        setChanges((list) => (ok
          ? list.map((each) => (each.id === change.id ? { ...each, savedAt } : each))
          : list.filter((each) => each.id !== change.id)));
      }
      waiting.current -= 1;
      if (waiting.current > 0) return;
      setUnsaved([...failed.current]);
      setSaved(failed.current.size === 0);
      failed.current.clear();
    });
  }

  const choices: LockerChoiceControls | undefined = earned
    ? {
      pinnable,
      onItem: (kind, key, out) => send('item', { item: { kind, key, out } }, (e) => withItemOut(e, kind, key, out)),
      onFinish: (finish) => send('finish', { finish }, (e) => ({ ...e, finish, finish_waiting: false })),
      onPin: (goalId) => {
        const goal = pinnable?.find((each) => each.goal_id === goalId) ?? null;
        send('pin', { pinned_goal_id: goalId }, (e) => ({ ...e, pinned_goal: goal }));
      },
    }
    : undefined;

  /** The retry: reads again and shows the result. */
  async function show() {
    try {
      const at = (clock.current += 1);
      landed(await readOwnEarned(), at);
    } catch {
      setState('failed');
    }
  }

  // Read on mount and again whenever the screen comes back into view (REREAD-4), so something a
  // coach marked meanwhile shows without a reload. A failed re-read keeps the card; the "could
  // not be read" line is only for a card never read.
  const read = useCallback(async (signal: AbortSignal) => {
    try {
      const at = (clock.current += 1);
      const next = await readOwnEarned(signal);
      if (signal.aborted) return;
      landed(next, at);
    } catch (error) {
      if (signal.aborted) return;
      // The card stays through a network error or a server fault; a refusal (signed out) drops it.
      setState((current) => (current === 'loaded' && !wasRefused(error) ? current : 'failed'));
    }
  }, [landed]);
  useRereadOnReturn(read);

  return (
    <RoleStandaloneView
      roleLabel={EARNED_PAGE_NAME}
      routeLabel={`/athlete/${EARNED_PAGE_SLUG}`}
      allowedRoles={['athlete']}
      showShellHeader={false}
    >
      <div {...hang('space-y-[var(--s5)]', `${b.page} ${b.athlete}`)}>
        <header {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', b.top)}>
          <p className="t-eyebrow">Athlete · Personal</p>
          <h1 {...hang('t-command mt-[var(--s3)] text-[length:var(--t-xl)]', 't-command')}>Locker</h1>
          <p {...hang('mt-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-300)]', b.about)}>
            {/* PROPOSED wording. No line about who else can see it: which coaches and
                guardians may (and until when) is the route's to decide, and a short line
                would say it wrongly for somebody. */}
            What you have earned here, and what earned it.
          </p>
        </header>

        {/* PROPOSED wording. */}
        {newLook && <NightTape name="Good nights" about="You beat your best, or your coach marked a milestone." />}

        <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', b.place)}>
          {/* Only the status lines are announced, not the whole card when it lands. PROPOSED wording. */}
          <div aria-live="polite" className={newLook ? b.lines : undefined}>
            {state === 'loading' && (
              <p {...hang('text-[length:var(--t-md)] text-[color:var(--bone-300)]', b.slip, true)}>Reading what you have earned…</p>
            )}
            {state === 'failed' && (
              <p {...hang('text-[length:var(--t-md)] text-[color:var(--bone-100)]', `${b.slip} ${b.failed}`, true)}>
                This page could not be read right now. Nothing you earned has gone anywhere.
              </p>
            )}
          </div>
          {state === 'failed' && (
            <div {...hang('mt-[var(--s3)]', b.again)}>
              <button
                type="button"
                className="btn btn--kiosk min-h-[var(--tap)] text-[length:var(--t-md)]"
                onClick={() => {
                  setState('loading');
                  void show();
                }}
              >
                Try again
              </button>
            </div>
          )}
          {state === 'loaded' && earned && (
            // A refused "Show older" (signed out, no longer allowed) drops the card, as a refused read does.
            <EarnedItemsCard earned={earned} audience="athlete" onRefused={() => setState('failed')} choices={choices} stall={newLook} />
          )}
          {/* Kept in view while the athlete scrolls the card, and always there, so a screen reader hears each
              new line. Words PROPOSED. */}
          <div {...hang('sticky bottom-0 text-[length:var(--t-md)]', b.sticky)}>
            <p role="status" {...(saved ? hang('mt-[var(--s3)] rounded-[var(--r-md)] bg-[rgba(0,0,0,.85)] p-[var(--s3)] text-[color:var(--bone-300)]', b.saved, true) : { className: '' })}>
              {saved ? 'Saved' : ''}
            </p>
            <div role="alert" {...(unsaved.length ? hang('mt-[var(--s3)] rounded-[var(--r-md)] bg-[rgba(0,0,0,.85)] p-[var(--s3)] text-[color:var(--bone-100)]', b.unsaved, true) : { className: '' })}>
              {unsaved.map((field) => <p key={field}>{`Could not save ${FIELD_WORDS[field]}, so it is back to what was saved.`}</p>)}
            </div>
          </div>
        </section>
      </div>
    </RoleStandaloneView>
  );
}
