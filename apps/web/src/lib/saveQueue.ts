import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { apiBase } from '@/src/lib/apiBase';
import { SIGNED_OUT_KEY, readGymTabletSignedOutAt } from '@/src/lib/gymTabletMark';
import { subscribeSessionChange } from '@/src/lib/sessionChanged';

/*
 * THE KEPT-SAVE QUEUE (W4 item 7; OD-2026-11-21-006: OW27-34 A, "In the open page; dropped at
 * sign-out", "Retried until it goes through or the page closes; tied to the account that made it";
 * OW27-35 A, the live floor saves). App Overwatch on #2158: one shared module that lives as long as
 * the tab, not a screen's state, and no "Leave this page?" prompt.
 *
 * IN MEMORY ONLY. Nothing here is written to localStorage, sessionStorage, IndexedDB or a cookie:
 * offline storage on the device stays parked (OD-2026-09-28-008). A save not sent when the tab
 * closes is lost, which is the ruling's stated cost.
 *
 * ONE AT A TIME, IN ORDER. Every save a screen hands here waits behind the ones before it, so an
 * older save never lands after a newer one from this page (a quick correction stays a correction).
 * The server makes each resend safe: a request key, or a save that sets a state (#2165).
 *
 * TIED TO THE ACCOUNT THAT MADE IT. A save is kept only once this page knows who is signed in (POST
 * /api/pilot/auth/session); before that it is not kept, and the screen says what it says today. The
 * account is asked again before every resend, before the first send of a save that waited, and in
 * the background whenever the role session is written again. Until that background ask confirms the
 * account (asked again every 15 seconds), the page shows only how many saves it holds, with no
 * names, since another person may have signed in by a path that writes no device mark (a Microsoft
 * sign-in, /login?logout=true); a new save waits for its answer and is checked again before it is
 * sent. The same ask is made when the tab comes back into view. Everything kept, waiting or failed,
 * is dropped the moment that account is gone or another is signed in: the role session is cleared
 * (every sign-out in the page does that), the device's sign-out / sign-in mark changes (this tab or
 * another), a 401, the server saying the save was made by another account, or a check that answers
 * with another account or nobody. The words a waiting or failed save showed go with it: the next
 * person sees nothing of the last person's saves. Only the person whose saves were dropped, once
 * the page has confirmed it is still them signed in with no sign-out or sign-in on the device
 * since, is told how many were not sent, with no names (AGENT_KERNEL floor: an unknown value never
 * looks complete). Saves made while the account was being checked again may be the next person's
 * (tied to the last account until the check answers): their count is told to whoever is confirmed
 * next. The count, too, is forgotten at a sign-out or sign-in mark.
 *
 * RESENT every 15 seconds and when the browser says it is online again (the tablet sign-out's
 * pattern, TabletIdleSignOut.tsx), until the server says yes, refuses it, or it is dropped. A
 * refusal of a RESEND is checked with the server before any failed words, when the screen can
 * check; when it cannot, the screen is told the outcome is not known: a save that went through
 * must never read as failed (Overwatch condition 2 on #2158). A screen callback that throws, or has
 * not returned after ANSWER_WAIT_MS, never stops the queue.
 *
 * Known limit, accepted by App Overwatch (#2165, comments 7151658028 and 7152137181): order holds
 * within one page, not across two devices of the same coach. A late save from one device can undo
 * a newer change made on the other: a run action, or a here tap or take-back, which on a session
 * tied to a class also writes or removes that class's register mark. Step moves no longer (App
 * Overwatch, 2026-12-14, WEEKONE-1 PR c on #2763): a move carries the step it was tapped from
 * (src/lib/sessionRunMove.ts), and the server refuses it if the class has left that step, so a late
 * Next never moves a class back. Pause, resume, the TV switch and here taps keep the limit. What
 * still holds: a register change made after a tap wins (condition 1), and each screen reads back
 * what the server holds.
 * One exception, in the direction of "here wins": an Absent the run's own no-shows tap wrote,
 * untouched since, is flipped by a here tap of that run that lands after it, even one tapped before
 * it on the coach's other device (schedulerDb.ts writeSessionRegisterPresent; #2178 round 13).
 *
 * Known limit, within one page: a send given up on after ANSWER_WAIT_MS is aborted, which stops it
 * on the network, but not work the server had already started on it. If the server took a request
 * and is still working on it after 30 seconds, it may write it after a newer save from this page.
 * Only saves without a request key (here taps, run actions) can be put out of order by that.
 */

export const RESEND_MS = 15_000;
/** The here-tap route's limit for tapped_ms_ago. */
const MS_SINCE_MADE_MAX = 24 * 60 * 60 * 1000;
/** How far the two clocks may differ on how long ago a save was made and still be believed. */
export const CLOCKS_AGREE_MS = 5_000;
/** A save that waited this long behind others has its account checked before its first send. */
const WAITED_MS = 1_000;
/** A send or an account check with no answer by then counts as unknown, so the queue moves on. */
export const ANSWER_WAIT_MS = 30_000;
/**
 * How long a new save waits for an account check that is already out before it is kept anyway
 * (tied to the account last confirmed, and checked again before it is sent). Shown as a count meanwhile.
 */
export const KEEP_WAIT_MS = 5_000;

export type SaveAnswer = 'saved' | 'refused' | 'unknown';

export interface SendContext {
  /** Aborted when the queue gives up on this send (ANSWER_WAIT_MS): pass it to fetch, so a send given up on never lands later. */
  signal: AbortSignal;
  /**
   * One random id for this save, the same on every send of it: the request key a route takes
   * (request_key), so the server writes the save once however often it is sent.
   */
  requestKey: string;
  /**
   * The account that made this save. Sent as made_by_account_id in the JSON body where the route
   * takes it, never in a URL or a header: an account id can be an email address.
   */
  madeByAccountId: string;
  /** Whole milliseconds since the save was made, for tapped_ms_ago. */
  msSinceMade: number;
  /** The same, or null when it cannot be vouched for (msSinceIfSure). */
  msSinceMadeIfSure: number | null;
  /**
   * One random id for this page (this tab's load), the same for every save it keeps, for page_id. In
   * memory only. The server can then tell two saves of one page, which this queue sends in the order
   * they were made, from saves of the coach's other tab or device (#2182 round 12, reviewer A).
   */
  pageId: string;
  /** True for the first send, false for a resend. */
  first: boolean;
}

export interface KeptSave {
  /** What the waiting and failed words call this save. In memory only, dropped with the save. */
  label: string;
  /** Sends the save once. Every call sends the same save: the same request key or target state. */
  send: (context: SendContext) => Promise<Response>;
  /**
   * What an answer proves. Default: 2xx saved; 408 and 429 unknown; any other 4xx refused (the
   * server answered and wrote nothing); anything else unknown. A throw counts as unknown.
   */
  answerOf?: (response: Response) => SaveAnswer | Promise<SaveAnswer>;
  /**
   * After a refusal of a resend: did an earlier send land after all? true, false, or null (could not
   * tell). The signal is aborted when the queue stops waiting for it (pass it to fetch).
   */
  checkLanded?: (signal: AbortSignal) => Promise<boolean | null>;
  /**
   * The save went through: the server's answer, or null when the check found it had landed. May
   * return words for the page's list, when the screen that made the save has gone or is going and
   * the coach still has something to check; they are listed as saved, never as not saved.
   */
  onSaved?: (response: Response | null) => string | void | Promise<string | void>;
  /**
   * Refused. `landed` is false when the first send was refused or the check found nothing, and null
   * when a resend was refused and it is not known whether an earlier send landed. Returns the
   * failed words, or nothing for none.
   */
  onRefused?: (response: Response, landed: false | null) => string | void;
}

export interface FailedSave {
  label: string;
  words: string;
  /** false when a resend was refused and whether an earlier send landed is not known (condition 2). */
  known: boolean;
  /** true: the save went through, and these words say what the coach should still check (onSaved). */
  saved?: boolean;
  /** true: a "Drill and day" note whose console has gone. Only its own "I've checked it" takes it away, never OK (the save
   *  model, 8258238934, 2; 8287751562). */
  note?: boolean;
}

export interface SaveQueueState {
  /** Labels of the saves still waiting, oldest first. */
  waiting: readonly string[];
  failed: readonly FailedSave[];
  /** How many waiting saves were dropped before any send was made; shown only to the account that made them. */
  notSent: number;
  /**
   * How many saves were dropped after a send was made and no answer came back: the server may have
   * saved them. Never counted as not sent. Shown only to the account that made them.
   */
  maybeSaved: number;
  /**
   * While the page checks again who is signed in: how many saves, waiting or failed, it holds. Their
   * names are not shown until the check confirms the account (waiting and failed are empty then).
   */
  checking: number;
}

interface Entry {
  save: KeptSave;
  requestKey: string;
  accountId: string;
  madeAtPerf: number;
  madeAtWall: number;
  sends: number;
  /** A send was started (set just before it, so one still on its way counts): the server may have it. */
  attempted: boolean;
  /** Made while the account was being checked again: it may be the next person's, tied to the last account. */
  unsure: boolean;
}

const EMPTY: SaveQueueState = { waiting: [], failed: [], notSent: 0, maybeSaved: 0, checking: 0 };

let entries: Entry[] = [];
let failed: FailedSave[] = [];
/**
 * The account this page last confirmed; null before the first answer and after a drop. Everything
 * the page holds is that account's: a drop empties it all before another account is confirmed.
 */
let accountId: string | null = null;
/**
 * Whether this page holds anything for an account (since its first confirmation after the last
 * drop), and the device's sign-out / sign-in mark as it read then. Any other mark seen later means a
 * sign-out or sign-in on this device since. Compared by value; the one clock in it: the mark module
 * deletes a mark dated in the future (the device clock set back), which reads as a change, so the
 * saves are dropped, never kept.
 */
let holding = false;
let markAtHold: number | null = null;
let learning: Promise<string | null> | null = null;
/** Each ask of who is signed in gets a number; only the newest one's answer is used. */
let learnSeq = 0;
/** The role session was written again and no answer has confirmed the account since. */
let rechecking = false;
/** A notice said the sign-in may be changing, and no answer has confirmed the account since. */
let doubted = false;
/** How many re-checks have begun: an answer to an ask made before the latest one began never ends it. */
let rechecks = 0;
let recheckTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * Saves dropped unsent: how many, whose (null: made while the account was being checked again, so
 * told to whoever is confirmed next), and the device mark when they were dropped.
 */
let notSent: Array<{ count: number; accountId: string | null; mark: number | null; attempted: boolean }> = [];
/** Waits released when everything is dropped: a send given up on never holds the next person's saves. */
const dropWaiters = new Set<() => void>();
/** Saves handed over and waiting, at most KEEP_WAIT_MS, for an account check before they are kept. */
let pendingKeeps = 0;
/** Sends a drop left running, with the account they went under (see withinWait). */
let leftRunning: Array<{ owner: string; done: Promise<void> }> = [];
let generation = 0;
let busy = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let installed = false;
let snapshot: SaveQueueState = EMPTY;
const listeners = new Set<() => void>();

function notify(): void {
  const held = entries.length + failed.length;
  // Every record left after a confirmation is that account's (confirmAccount filters them).
  const shown = accountId === null ? [] : notSent;
  const dropped = shown.filter((record) => !record.attempted).reduce((sum, record) => sum + record.count, 0);
  const maybe = shown.filter((record) => record.attempted).reduce((sum, record) => sum + record.count, 0);
  if (held === 0 && dropped === 0 && maybe === 0 && pendingKeeps === 0) snapshot = EMPTY;
  // While the account is not confirmed, the person at the screen may be someone else: a count.
  else if (rechecking || accountId === null) snapshot = { waiting: [], failed: [], notSent: 0, maybeSaved: 0, checking: held + pendingKeeps };
  else snapshot = { waiting: entries.map((entry) => entry.save.label), failed: [...failed], notSent: dropped, maybeSaved: maybe, checking: 0 };
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A listener's own failure never stops the queue.
    }
  }
}

function clearTimer(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
}

function later(): void {
  clearTimer();
  timer = setTimeout(() => {
    timer = undefined;
    void pump();
  }, RESEND_MS);
}

function stopRechecking(): void {
  rechecking = false;
  doubted = false;
  if (recheckTimer !== undefined) clearTimeout(recheckTimer);
  recheckTimer = undefined;
}

/** While the account is being checked again and the check could not answer: ask again in 15 seconds. */
function recheckLater(): void {
  if (recheckTimer !== undefined) clearTimeout(recheckTimer);
  recheckTimer = setTimeout(() => {
    recheckTimer = undefined;
    if (rechecking) void learnAccount(true);
  }, RESEND_MS);
}

/**
 * Asks again who is signed in, showing only a count until the answer: a role-session rewrite, or
 * this tab coming back into view (another tab may have signed someone in by a path that writes no
 * device mark, and this one would otherwise send its next save at once under the last account).
 */
function recheck(): void {
  rechecking = true;
  rechecks += 1;
  notify();
  void learnAccount(true);
}

/** Everything kept, waiting or failed, goes: the account it was tied to is gone or has changed. */
function dropAll(): void {
  const mark = readGymTabletSignedOutAt();
  // Counts not yet shown are kept while the mark is the same; any other mark forgets them.
  notSent = notSent.filter((record) => record.mark === mark);
  if (entries.length > 0) {
    // Sent and never answered is kept apart from never sent: the first may have been saved.
    for (const attempted of [false, true]) {
      const group = entries.filter((entry) => entry.attempted === attempted);
      const unsure = group.filter((entry) => entry.unsure).length;
      if (group.length > unsure) notSent.push({ count: group.length - unsure, accountId: group.find((entry) => !entry.unsure)!.accountId, mark, attempted });
      if (unsure > 0) notSent.push({ count: unsure, accountId: null, mark, attempted });
    }
  }
  generation += 1;
  for (const release of [...dropWaiters]) release();
  entries = [];
  failed = [];
  accountId = null;
  holding = false;
  markAtHold = null;
  learning = null;
  stopRechecking();
  clearTimer();
  notify();
}

/**
 * A request and the read of its answer, given up on after ANSWER_WAIT_MS: it is ABORTED then, and
 * the queue goes on only once it has settled. fetch settles at once when aborted, so a send given up
 * on cannot reach the server after a newer one; a send that ignored the signal would hold the queue,
 * its save still shown as waiting, never let a newer save overtake it. A give-up throws.
 * A drop ends the wait at once but leaves the request to finish: it was sent under its own account's
 * session (a coach who taps, then signs out, keeps that tap) and cannot overtake the next person's saves.
 * A send's request so left running is remembered with its account (`owner`): if that same account is
 * confirmed again, its next send waits for it first (until its give-up), so order holds for that coach.
 */
async function withinWait<T>(start: (signal: AbortSignal) => Promise<T>, owner?: string): Promise<T> {
  // Measured on performance.now(), which a device clock set back cannot stretch.
  const startedAt = performance.now();
  const controller = new AbortController();
  // Through a promise, so a start that throws at once is a rejection here, not a stray timer.
  const run = Promise.resolve().then(() => start(controller.signal));
  const settled = run.then(() => 'settled' as const, () => 'settled' as const);
  let wait: ReturnType<typeof setTimeout> | undefined;
  const givenUp = new Promise<'given up'>((resolve) => {
    wait = setTimeout(() => resolve('given up'), ANSWER_WAIT_MS);
  });
  let release: () => void = () => {};
  const dropped = new Promise<'dropped'>((resolve) => {
    release = () => resolve('dropped');
    dropWaiters.add(release);
  });
  try {
    const first = await Promise.race([settled, givenUp, dropped]);
    if (first === 'dropped') {
      if (owner !== undefined) leftRunningFor(owner, settled, controller, ANSWER_WAIT_MS - (performance.now() - startedAt));
      throw new Error('dropped');
    }
    if (first === 'given up') {
      controller.abort();
      await Promise.race([settled, dropped]);
      throw new Error('no answer');
    }
    return await run;
  } finally {
    clearTimeout(wait);
    dropWaiters.delete(release);
  }
}

/** A request a drop left running: settled, or aborted when its give-up time comes. */
function leftRunningFor(owner: string, settled: Promise<unknown>, controller: AbortController, remainingMs: number): void {
  let wait: ReturnType<typeof setTimeout> | undefined;
  const givenUp = new Promise<'given up'>((resolve) => {
    wait = setTimeout(() => resolve('given up'), Math.max(0, remainingMs));
  });
  const record: { owner: string; done: Promise<void> } = { owner, done: Promise.resolve() };
  record.done = Promise.race([settled, givenUp])
    .then((result) => {
      if (result === 'given up') controller.abort();
    })
    .finally(() => {
      clearTimeout(wait);
      leftRunning = leftRunning.filter((other) => other !== record);
    });
  leftRunning.push(record);
}

/**
 * A screen's callback, never allowed to stop the queue: a throw, no answer by ANSWER_WAIT_MS, or a
 * drop meanwhile gives the fallback, and aborts the signal the callback was given.
 */
async function safely<T>(callback: (signal: AbortSignal) => T | Promise<T>, fallback: T): Promise<T> {
  const controller = new AbortController();
  let wait: ReturnType<typeof setTimeout> | undefined;
  let release: () => void = () => {};
  const givenUp = new Promise<T>((resolve) => {
    wait = setTimeout(() => resolve(fallback), ANSWER_WAIT_MS);
    release = () => resolve(fallback);
    dropWaiters.add(release);
  });
  const answered = Promise.resolve().then(() => callback(controller.signal)).catch(() => fallback);
  try {
    const result = await Promise.race([answered.then((value) => ({ value })), givenUp.then((value) => ({ value, givenUp: true }))]);
    if ('givenUp' in result) controller.abort();
    return result.value;
  } finally {
    clearTimeout(wait);
    dropWaiters.delete(release);
  }
}

/** Who is signed in now: an account id, null for nobody, or 'unreachable'. */
async function signedInAccount(): Promise<string | null | 'unreachable'> {
  try {
    const body = await withinWait(async (signal) => {
      const response = await fetch(`${apiBase()}/api/pilot/auth/session`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        signal,
      });
      if (!response.ok) return null;
      return (await response.json().catch(() => null)) as { authenticated?: unknown; account_id?: unknown } | null;
    });
    if (body === null) return 'unreachable';
    if (body.authenticated === false) return null;
    return typeof body?.account_id === 'string' && body.account_id !== '' ? body.account_id : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

/** A sign-out or sign-in mark on this device written since this page began to hold (any tab). */
function boundaryNewer(): boolean {
  return holding && readGymTabletSignedOutAt() !== markAtHold;
}

/** The account signed in now. Saves and words held for another account go first. */
function confirmAccount(answer: string): void {
  if (accountId !== null && accountId !== answer) dropAll();
  accountId = answer;
  stopRechecking();
  if (!holding) {
    holding = true;
    markAtHold = readGymTabletSignedOutAt();
  }
  // Saves made while checking were this account's after all.
  for (const entry of entries) entry.unsure = false;
  // Told only to the same account (an unsure count: to whoever is confirmed), and only with no
  // sign-out or sign-in on the device since.
  const mark = readGymTabletSignedOutAt();
  notSent = notSent
    .filter((record) => record.mark === mark && (record.accountId === null || record.accountId === answer))
    .map((record) => ({ ...record, accountId: answer }));
  notify();
}

/**
 * Who is signed in: the account confirmed already, or ask (always, when `again`). While the role
 * session's background ask is out, its answer; if it cannot answer, the account last confirmed
 * (a save made then is checked again before it is sent).
 */
function learnAccount(again = false): Promise<string | null> {
  if (boundaryNewer()) dropAll();
  if (accountId && !again && !rechecking) return Promise.resolve(accountId);
  if (!learning || again) {
    const seen = generation;
    const seq = ++learnSeq;
    const markAtAsk = readGymTabletSignedOutAt();
    learning = signedInAccount().then((answer) => {
      // Only the newest ask counts: an older answer arriving late is never used.
      if (seen !== generation || seq !== learnSeq) return seq === learnSeq ? null : accountId;
      learning = null;
      // A sign-out or sign-in on the device while asking: the answer may be about the last person.
      if (readGymTabletSignedOutAt() !== markAtAsk) {
        if (holding) dropAll();
        else if (rechecking) recheckLater();
        return null;
      }
      if (answer === null) {
        dropAll();
        notSent = [];
        notify();
        return null;
      }
      if (answer === 'unreachable') {
        if (rechecking) {
          recheckLater();
        }
        return accountId;
      }
      confirmAccount(answer);
      return answer;
    });
  }
  return learning;
}

function install(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  subscribeRoleSession(() => {
    // Signed out, or a sign-in or sign-out mark on this device since this page began to hold:
    // everything goes, at once.
    if (!getRoleSessionSnapshot() || boundaryNewer()) {
      dropAll();
      return;
    }
    // No mark since: a page read its session again, or someone signed in by a path that writes no
    // mark. Only a count shows until the account is confirmed; another account or nobody drops
    // everything; an ask that cannot answer is asked again every 15 seconds. No doubt by itself: the page's
    // gate writes the session again each time the server has named the same person, and the app's own sign-ins
    // clear it, leave a mark or send the notice below.
    recheck();
  });
  // Somebody said that who is signed in may be changing (this tab or another): that is a doubt until the
  // account is confirmed, however many checks fail first.
  subscribeSessionChange(() => {
    doubted = true;
    recheck();
  });
  // Back in view (a tab switch), or back in focus (two windows side by side are both visible): with
  // an account known, a new ask every time. An ask already out may predate someone else signing in;
  // only the newest answer is used (when both events fire, one extra ask).
  const backInView = () => {
    if (document.visibilityState !== 'visible' || accountId === null) return;
    if (boundaryNewer()) dropAll();
    else recheck();
  };
  document.addEventListener('visibilitychange', backInView);
  window.addEventListener('focus', backInView);
  window.addEventListener('storage', (event) => {
    if (boundaryNewer()) dropAll();
    // Before any account is confirmed there is nothing to drop, but the first answer may be someone else's.
    else if (!holding && event.key === SIGNED_OUT_KEY) recheck();
  });
  window.addEventListener('online', () => {
    if (rechecking) void learnAccount(true);
    clearTimer();
    void pump();
  });
}

/** Called by a screen that keeps saves, when it opens: learns who is signed in. */
export function prepareSaveQueue(): void {
  install();
  void learnAccount();
}

function msSinceMade(entry: Entry): number {
  // The larger of two counts: performance.now() may stop while a tablet sleeps, and Date.now() can
  // be set back. Too large (the clock set forward while a save waited) makes a late here tap lose to a
  // register change more often. A time that is stored as when something happened uses msSinceIfSure.
  const elapsed = Math.max(performance.now() - entry.madeAtPerf, Date.now() - entry.madeAtWall);
  return Math.min(MS_SINCE_MADE_MAX, Math.max(0, Math.round(elapsed)));
}

/**
 * Whole milliseconds since a moment read on both clocks (performance.now(), Date.now()), or null when
 * it cannot be vouched for: the two disagree by more than CLOCKS_AGREE_MS (the device clock was
 * changed, or performance.now() stopped while the tablet slept; the two look the same from here), or
 * it is a day old or more.
 */
export function msSinceIfSure(atPerf: number, atWall: number): number | null {
  const steady = performance.now() - atPerf;
  const wall = Date.now() - atWall;
  const elapsed = Math.round(Math.max(steady, wall));
  return Math.abs(wall - steady) <= CLOCKS_AGREE_MS && elapsed < MS_SINCE_MADE_MAX ? Math.max(0, elapsed) : null;
}

async function codeOf(response: Response): Promise<unknown> {
  try {
    // clone() throws on a body a screen's send already read: then there is no code to read.
    const body = (await response.clone().json()) as { code?: unknown; error?: unknown } | null;
    return body?.code ?? body?.error;
  } catch {
    return undefined;
  }
}

function defaultAnswer(response: Response): SaveAnswer {
  if (response.ok) return 'saved';
  if (response.status === 408 || response.status === 429) return 'unknown';
  return response.status >= 400 && response.status < 500 ? 'refused' : 'unknown';
}


async function pump(): Promise<void> {
  const head = entries[0];
  if (busy || !head) return;
  busy = true;
  clearTimer();
  const seen = generation;
  let next = false;
  try {
    if (boundaryNewer()) {
      dropAll();
      return;
    }
    // This account's own earlier request, left running by a drop, lands first (or is given up on).
    // A drop ends the wait, and after it the account is checked again before the send.
    const earlier = leftRunning.filter((record) => record.owner === head.accountId).map((record) => record.done);
    if (earlier.length > 0) {
      let release: () => void = () => {};
      const dropped = new Promise<void>((resolve) => {
        release = resolve;
        dropWaiters.add(resolve);
      });
      try {
        await Promise.race([Promise.all(earlier), dropped]);
      } finally {
        dropWaiters.delete(release);
      }
      if (seen !== generation) return;
    }
    if (earlier.length > 0 || head.sends > 0 || rechecking || head.accountId !== accountId || msSinceMade(head) > WAITED_MS) {
      const askedAt = rechecks;
      const now = await signedInAccount();
      if (seen !== generation) return;
      if (boundaryNewer()) {
        dropAll();
        return;
      }
      if (now === 'unreachable') {
        later();
        return;
      }
      if (now !== head.accountId) {
        dropAll();
        // Another account signed in: confirmed now, so a count of saves made while checking reaches them.
        if (now !== null) confirmAccount(now);
        return;
      }
      // Asked before a re-check that is still out (someone may have signed in since): this answer may be
      // about the last person, so it confirms nothing. Asked again at once; a newer answer decides.
      if (rechecking && rechecks !== askedAt) {
        next = true;
        return;
      }
      confirmAccount(now);
    }
    let response: Response | null = null;
    let accountGone = false;
    try {
      head.attempted = true;
      // The answer's code is read under the same limit: a body that stalls is aborted with the send.
      ({ response, accountGone } = await withinWait(async (signal) => {
        const answered = await head.save.send({
          signal,
          requestKey: head.requestKey,
          madeByAccountId: head.accountId,
          msSinceMade: msSinceMade(head),
          msSinceMadeIfSure: msSinceIfSure(head.madeAtPerf, head.madeAtWall),
          pageId: pageId(head.accountId),
          first: head.sends === 0,
        });
        const gone = answered.status === 401 || (await codeOf(answered)) === 'SAVE_MADE_BY_ANOTHER_ACCOUNT';
        return { response: answered, accountGone: gone };
      }, head.accountId));
    } catch {
      response = null;
    }
    head.sends += 1;
    // A dropped save's answer is never used (a sign-out, another account, while it was on its way).
    if (seen !== generation) return;
    if (accountGone) {
      // The server answered and refused it (401, or made by another account): it wrote nothing. Only
      // for the first send: an earlier send of a resend may have landed before the account went.
      if (head.sends === 1) head.attempted = false;
      dropAll();
      return;
    }
    const answered = response;
    const answer: SaveAnswer = answered === null
      ? 'unknown'
      : await safely(() => (head.save.answerOf ?? defaultAnswer)(answered), 'unknown' as SaveAnswer);
    if (seen !== generation) return;
    if (answered === null || answer === 'unknown') {
      later();
      return;
    }
    if (answer === 'saved') {
      entries.shift();
      notify();
      const words = await safely(() => head.save.onSaved?.(answered), undefined);
      if (seen !== generation) return;
      if (typeof words === 'string' && words !== '') {
        addSavedCheck(head.save.label, words);
        notify();
      }
    } else {
      // A refused RESEND may be refusing a save an earlier send already made (a finish, a removal).
      // Without a check, whether it landed is not known.
      const landed: boolean | null = head.sends === 1
        ? false
        : head.save.checkLanded ? await safely((signal) => head.save.checkLanded!(signal), null) : null;
      if (seen !== generation) return;
      entries.shift();
      if (landed === true) {
        notify();
        const words = await safely(() => head.save.onSaved?.(null), undefined);
        if (seen !== generation) return;
        if (typeof words === 'string' && words !== '') {
          addSavedCheck(head.save.label, words);
          notify();
        }
      } else {
        const words = await safely(() => head.save.onRefused?.(answered, landed), undefined);
        if (seen !== generation) return;
        if (typeof words === 'string' && words !== '') failed.push({ label: head.save.label, words, known: landed === false });
        notify();
      }
    }
    next = true;
  } finally {
    busy = false;
    // Never left without a way forward: the next save now, or a resend in 15 seconds. A save handed
    // over while this one was on its way, or kept after a drop, is sent at once.
    if (entries.length > 0 && timer === undefined) {
      if (next || seen !== generation) void pump();
      else later();
    }
  }
}

/**
 * A saved save's "saved, with something to check" line. The same words under the same label already in the
 * list are not shown twice: the same athlete tapped present again while a finish waits says the same hold
 * or restriction once (32A-F2, OVERWATCH 7681020369 on #2709: "must not stack up").
 */
function addSavedCheck(label: string, words: string): void {
  if (failed.some((entry) => entry.saved === true && entry.label === label && entry.words === words)) return;
  failed.push({ label, words, known: true, saved: true });
}

let thisPage: { id: string; account: string } | null = null;
/**
 * This page's id for the account a save belongs to: made with that account's first send, kept across a
 * drop while the same account comes back (its order on this page still holds), and new for another
 * account, so two people's saves on one tablet are never tied together (#2182 round 13, reviewer B).
 */
function pageId(account: string): string {
  if (thisPage?.account !== account) thisPage = { id: newRequestKey() ?? 'page', account };
  return thisPage.id;
}

/** A random request key, or null where the browser cannot make one (then the save is not kept). */
function newRequestKey(): string | null {
  const cryptoApi = typeof globalThis.crypto === 'undefined' ? undefined : globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  if (typeof cryptoApi?.getRandomValues === 'function') {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  return null;
}

/**
 * Hands a save to the queue. 'kept': it is sent now, or after the saves before it, and resent until
 * it goes through. 'not_kept': this page does not know who is signed in, so the save cannot be tied
 * to an account; nothing was sent, and the screen says what it said before this queue. Also
 * 'not_kept' when `stillTheirs` says the screen has passed to someone else while the account was asked:
 * what one person picked is never kept as the next one's.
 */
export async function keepSave(save: KeptSave, stillTheirs?: () => boolean): Promise<'kept' | 'not_kept'> {
  install();
  const madeAtPerf = performance.now();
  const madeAtWall = Date.now();
  const requestKey = newRequestKey();
  if (!requestKey) return 'not_kept';
  // A sign-out or sign-in mark since: everything goes first, so the save is not counted for the last account.
  if (boundaryNewer()) dropAll();
  // Re-checking an account already confirmed: shown in the count while the answer is waited on (at
  // most KEEP_WAIT_MS), since it will show again either way. With no account confirmed yet it may not
  // be kept at all, so the count would promise too much: the screen's own words stand meanwhile.
  const waits = rechecking && accountId !== null;
  if (waits) {
    pendingKeeps += 1;
    notify();
  }
  let account: string | null;
  let keepWait: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<'late'>((resolve) => {
      keepWait = setTimeout(() => resolve('late'), KEEP_WAIT_MS);
    });
    const answer = await Promise.race([learnAccount(), late]);
    // No answer yet: kept for the account last confirmed while it is being checked again (and checked
    // again before it is sent); not kept when no account was ever confirmed.
    account = answer === 'late' ? (rechecking ? accountId : null) : answer;
  } finally {
    clearTimeout(keepWait);
    if (waits) pendingKeeps = Math.max(0, pendingKeeps - 1);
  }
  if (!account || account !== accountId || stillTheirs?.() === false) {
    notify();
    return 'not_kept';
  }
  entries.push({ save, requestKey, accountId: account, madeAtPerf, madeAtWall, sends: 0, attempted: false, unsure: rechecking });
  notify();
  // While a save waits for its resend, a new one waits behind it: the queue tries again on its
  // 15 seconds or when the browser says it is online, not on every new tap.
  if (timer === undefined) void pump();
  return 'kept';
}

/**
 * Changes at every drop (a sign-out, another account, a 401, nobody signed in). A screen that holds
 * words of a kept save for the person who made it (a refused note's text) forgets them then.
 */
export function saveQueueGeneration(): number {
  return generation;
}

/**
 * True only while the account signed in is confirmed and not being checked again (each change is told
 * to subscribers). Until then the person at the screen may be someone else: a screen shows only a
 * count of what it holds for the last account, never names or words, as the page's list does.
 */
export function saveQueueAccountConfirmed(): boolean {
  return accountId !== null && !rechecking;
}

/** True once an account was confirmed and not dropped since, even while it is being checked again. */
export function saveQueueHoldsAccount(): boolean {
  return accountId !== null;
}

/** True while the account is being checked again after a notice that it may have changed: a screen then
 * hides what it holds for the last account and takes no new save. A check that could not answer is no such
 * sign: with no connection nobody else can sign in here, and a save made then is checked before it is sent. */
export function saveQueueAccountInDoubt(): boolean {
  return rechecking && doubted;
}

/** The account last confirmed, or null: only for made_by_account_id in a body, and to tell whose a record is. */
export function saveQueueAccountId(): string | null {
  return accountId;
}

/** Clears the failed words and the not-sent count once the person has read them. A note stays (see FailedSave). */
export function dismissFailedSaves(): void {
  if (failed.every((one) => one.note) && notSent.length === 0) return;
  failed = failed.filter((one) => one.note);
  notSent = [];
  notify();
}

/** Words of a save made on a screen that has gone, for the page's list; none once a drop has come since it was sent. */
export function sayOnPage(line: FailedSave, sentIn: number): void {
  if (sentIn !== generation || accountId === null) return;
  failed.push(line);
  notify();
}

/** A note's own "I've checked it": that note goes, and nothing else. */
export function checkedOnPage(line: FailedSave): void {
  if (!failed.includes(line)) return;
  failed = failed.filter((one) => one !== line);
  notify();
}

export function subscribeSaveQueue(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readSaveQueue(): SaveQueueState {
  return snapshot;
}

export function emptySaveQueueState(): SaveQueueState {
  return EMPTY;
}

/** Tests only: a fresh page. */
export function resetSaveQueueForTests(): void {
  dropAll();
  thisPage = null;
  notSent = [];
  pendingKeeps = 0;
  leftRunning = [];
  busy = false;
  listeners.clear();
  notify();
}
