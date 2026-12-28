'use client';

// The coach-recorded start day on a gap's card: the first day the athlete did the work (SHADOW U5
// design, docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md 7.3; the send, re-send and re-read rules are
// section 3's). Staff only. It shows the stored day and nothing about how the work went.
//
// Correctness is the server's: it settles every send, so a late one is stopped or reads as pending.
// Here a change holds only its gap's control, and that gap's result on the card, until it has a definite answer and
// a read made after it. One still open when the page is reloaded, or left and opened again, is sent again (src/lib/gapStartDayRecords.ts).

import { useEffect, useEffectEvent, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import {
  accountTag, dropStartDayRecord, dropStartDayRecords, keepStartDayRecord, type StartDayRecord, startDayRecordsFor,
} from '@/src/lib/gapStartDayRecords';
import type { GapOutcomeItem } from '@/src/server/pilot/gapOutcomeResults';
import { formatGymDay } from '@/src/lib/gymTime';

/** The one read behind the card and the control; the write is its own route. */
const READ_ROUTE = '/api/pilot/progression/gap-outcomes';
const ROUTE = '/api/pilot/progression/gaps/start-day';
const ANSWER_WAIT_MS = 15_000;
/** Waits before each re-send. Together longer than the 60 seconds after which the server lets go of an open send. */
export const RESEND_WAITS_MS = [2_000, 4_000, 8_000, 16_000, 32_000];
/** Waits before each try at the read that follows a definite answer. */
export const READ_BACK_WAITS_MS = [0, 2_000, 4_000];
/** While any gap has a change pending, or after a failed read: again after 3 seconds, doubling to 30. */
const READ_AGAIN_MS = { first: 3_000, most: 30_000 };

/** What the route answers when it applied nothing, its two 409s apart. Any other status is no answer. */
const REFUSALS = [400, 401, 403, 404];

const READ_FAILED = 'The before and after readings could not be read.';
const UNSETTLED = 'Couldn’t confirm the change. Reload to check.';
const ACCOUNT_CHANGED = 'The signed-in account changed. Reload to check the start day.';
export const PENDING = 'A start-day change is pending confirmation.';
const SIGN_IN_ENDED = 'Your sign-in has ended. Sign in again, then reload to check the start day.';
const ACCESS_ENDED = 'Your account cannot open these start days. Reload to check.';
const EARLIER_NOT_SAVED = 'An earlier change to this start day was not saved, because the day was changed after it. Check it and save again.';
const RESUMING = 'An earlier change to this start day was not confirmed. Sending it again...';
const NO_REQUEST_ID = 'This browser cannot save a start day. Use a newer one.';
const CANNOT_SAVE = 'This page could not check who is signed in, so it cannot save a start day. Reload to try again.';
const CONFLICT = 'The start day was changed since this page read it. Check it and save again.';

type GapStartDay = Pick<GapOutcomeItem,
'gap_id' | 'evaluation_day' | 'start_day' | 'start_day_version' | 'start_day_changed' | 'change_pending'>;

/**
 * sending: no definite answer yet. held: no answer came, and the control stays off; `change` is what can be sent
 * again, only ever as `reader`, who made it, and `check` offers the stored day instead. done: `message` is about the stored `version`, and is said
 * during that `visit` to the athlete. Either is left open (undefined, null) when the answer came with no settled
 * read after it, and the next such read fills it in.
 */
interface SaveState {
  phase: 'sending' | 'held' | 'done';
  message: string;
  change?: StartDayRecord;
  reader?: Reader;
  check?: boolean;
  version?: number;
  visit?: number | null;
}

/** Whose read is on screen. The tag names the account in storage; null where the browser cannot make one. */
interface Reader { id: string; tag: string | null }

type Answer = { status: number; body: Record<string, unknown> } | null;

/** One request. Null is no answer: a timeout, a dropped connection, or a success this page cannot read. */
export async function ask(path: string, init?: RequestInit, signal?: AbortSignal): Promise<Answer> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, ANSWER_WAIT_MS);
  signal?.addEventListener('abort', stop);
  try {
    const response = await fetch(`${apiBase()}${path}`, { credentials: 'include', cache: 'no-store', ...init, signal: controller.signal });
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.ok && !body) return null;
    return { status: response.ok ? 200 : response.status, body: body ?? {} };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

/** A random (version 4) UUID, also where the browser has no crypto.randomUUID. */
function newRequestId(): string {
  if (typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const canMakeRequestId = () => typeof globalThis.crypto?.randomUUID === 'function' || typeof globalThis.crypto?.getRandomValues === 'function';

/** Who is signed in now: an account id, 'nobody', or null when that has no answer. Never shown or stored. */
async function signedInAccount(): Promise<string | null> {
  const answer = await ask('/api/pilot/auth/session', { method: 'POST' });
  if (answer?.status === 200 && answer.body.authenticated === false) return 'nobody';
  const id = answer?.body.account_id;
  return typeof id === 'string' && id !== '' ? id : null;
}

/** Every item of the read; 'refused' when asking again will not help; 'unread' otherwise. */
function readItems(answer: Answer): GapOutcomeItem[] | 'refused' | 'unread' {
  if (answer && [401, 403, 404].includes(answer.status)) return 'refused';
  if (answer?.status !== 200 || !Array.isArray(answer.body.items)) return 'unread';
  return answer.body.items as GapOutcomeItem[];
}

const startable = (items: GapOutcomeItem[]) => items.filter((item) => item?.can_record_start_day === true);

function refusalWords({ status, body }: { status: number; body: Record<string, unknown> }): string {
  if (typeof body.code === 'string' && body.code.startsWith('START_DAY_') && typeof body.error === 'string') return body.error;
  if (status === 404) return 'This gap could not be found for this athlete, or your access to their work has ended. Nothing changed. Reload to check.';
  return 'The request was refused. Nothing changed. Reload to check.';
}

/**
 * The gap read of the athlete on screen, and the start-day changes made from it. `gaps` is that athlete's list
 * as last read: a new list (another athlete, a gap just confirmed) reads again; an empty one reads nothing.
 * The control and GapResults.tsx are drawn from the same read, so they cannot disagree.
 */
export function useGapStartDays(athleteId: string, gaps: readonly unknown[]) {
  // `unread`: the last read did not come back. `items` are then the earlier read's, kept for the control only, or null.
  const [read, setRead] = useState<{ athleteId: string; reader: Reader | null; items: GapOutcomeItem[] | null; unread: boolean; visit: number } | null>(null);
  const [saves, setSaves] = useState<Record<string, SaveState>>({});
  // Set once the session or the access behind the page is known to be gone: nothing is shown, read or sent after it.
  const [ended, setEnded] = useState<string | null>(null);
  const over = useRef(false);
  const mounted = useRef(true);
  const selected = useRef('');
  const visit = useRef(0);
  const resumedVisit = useRef(0);
  const readerId = useRef<string | null>(null);
  const running = useRef(new Set<string>());
  // Checks that found the server still holding a change open: the first read that knows the day finishes them.
  const checks = useRef(new Map<string, () => void>());
  // The visit in which a gap's stored day was last checked: for the rest of it, only the coach sends that change again.
  const looking = useRef(new Map<string, number>());
  // The visit in which a read of the page's own is still out, or was when a check took its place.
  const owed = useRef(0);
  const newest = useRef<{ controller: AbortController; done: Promise<GapStartDay[] | null> } | null>(null);
  /** The read still owed (a change is pending, or the last one failed): how it is to be made. */
  const due = useRef<{ check?: 'done' } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Bounded series of reads under way (readStored). Their own tries are not interleaved with the owed read. */
  const series = useRef(0);

  const end = (message: string) => {
    if (!mounted.current || over.current) return;
    over.current = true;
    due.current = null;
    clearTimeout(timer.current);
    newest.current?.controller.abort();
    if (message === ACCOUNT_CHANGED) dropStartDayRecords();
    setRead(null);
    setSaves({});
    setEnded(message);
  };
  const gone = () => over.current || !mounted.current;

  /**
   * Reads now, in place of any read still out. Resolves when the newest read lands: what it read, or null. The
   * visit's first successful read sends its kept changes again, unless it is a check's own (`check: 'reading'`).
   * After a check (`check: 'done'`), a read that fails leaves the days the check read on screen, and only them.
   * A pending change or a failed read is read again, except after a refusal.
   */
  const readNow = (wait = READ_AGAIN_MS.first, check?: 'reading' | 'done'): Promise<GapStartDay[] | null> => {
    if (over.current) return Promise.resolve(null);
    const forAthlete = selected.current;
    clearTimeout(timer.current);
    newest.current?.controller.abort();
    const controller = new AbortController();
    if (check !== 'reading') owed.current = visit.current;
    const run = async (): Promise<GapStartDay[] | null> => {
      const answer = await ask(`${READ_ROUTE}?athlete_id=${encodeURIComponent(forAthlete)}`, undefined, controller.signal);
      const items = readItems(answer);
      // The account that read this day and version is the one a save is made as: one answer carries both.
      const id = answer?.body.read_by_account_id;
      const reader = typeof id === 'string' && id !== '' ? { id, tag: await accountTag(id) } : null;
      if (gone()) return null;
      if (newest.current?.controller !== controller) return newest.current?.done ?? null;
      if (controller.signal.aborted) return null;
      if (check !== 'reading') owed.current = 0;
      if (answer?.status === 401 || answer?.status === 403) {
        end(answer.status === 401 ? SIGN_IN_ENDED : ACCESS_ENDED);
        return null;
      }
      if (reader) {
        // Someone else is signed in now: nothing the last person typed or left unanswered here is sent as theirs.
        if (readerId.current !== null && readerId.current !== reader.id) {
          end(ACCOUNT_CHANGED);
          return null;
        }
        readerId.current = reader.id;
        if (reader.tag) dropStartDayRecords(reader.tag);
      }
      const all = Array.isArray(items) ? items : null;
      const days = all ? startable(all) : null;
      setRead((shown) => (check === 'done' && items === 'unread' && shown?.athleteId === forAthlete
        ? { ...shown, unread: true }
        : { athleteId: forAthlete, reader, items: all, unread: all === null, visit: visit.current }));
      const visitNow = visit.current;
      if (days) {
        const finished = days.filter((item) => !item.change_pending && checks.current.has(item.gap_id)).map((item) => item.gap_id);
        for (const gapId of finished) {
          checks.current.get(gapId)?.();
          checks.current.delete(gapId);
        }
        setSaves((all) => Object.fromEntries(Object.entries(all).map(([gapId, held]) => {
          const state: SaveState = finished.includes(gapId) ? { phase: 'done', message: '' } : held;
          const item = days.find((entry) => entry.gap_id === gapId);
          return [gapId, state.phase !== 'done' || !item || item.change_pending ? state : {
            ...state,
            visit: state.visit ?? visitNow,
            version: state.version ?? item.start_day_version,
          }];
        })));
        if (check !== 'reading' && reader?.tag && resumedVisit.current !== visitNow) {
          resumedVisit.current = visitNow;
          for (const record of startDayRecordsFor(reader.tag, forAthlete)) {
            if (running.current.has(record.gap_id) || checks.current.has(record.gap_id)
              || looking.current.get(record.gap_id) === visitNow) continue;
            // A gap the server no longer lists cannot take the change.
            if (days.some((item) => item.gap_id === record.gap_id)) void send(forAthlete, reader, record, true);
            else dropStartDayRecord(reader.tag, forAthlete, record);
          }
        }
      }
      // A refusal ends the asking. A pending change on any gap, one with no control too, is asked about again.
      const owedRead = items === 'unread' || (all?.some((item) => item.change_pending) ?? false);
      // A read that kept the days keeps them again if the next one fails too.
      due.current = !owedRead ? null : { check: check === 'done' && items === 'unread' ? 'done' : undefined };
      if (series.current === 0) schedule(wait);
      return days;
    };
    const entry = { controller, done: Promise.resolve<GapStartDay[] | null>(null) };
    newest.current = entry;
    entry.done = run();
    return entry.done;
  };

  /** Arms the owed read, unless there is none or the page is hidden. */
  const schedule = (wait: number) => {
    if (gone() || !due.current || document.visibilityState === 'hidden') return;
    const { check } = due.current;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void readNow(Math.min(wait * 2, READ_AGAIN_MS.most), check), wait);
  };

  const setSave = (gapId: string, state: SaveState) => {
    if (!gone()) setSaves((current) => ({ ...current, [gapId]: state }));
  };
  /**
   * Reads the athlete's days, trying again if a read fails. Null when none could be read, or the coach left. A
   * check names its visit: its reads only look, and stop when that visit ends, also if the coach has come back.
   */
  const readStored = async (forAthlete: string, checkVisit?: number): Promise<GapStartDay[] | null> => {
    series.current += 1;
    try {
      for (const wait of READ_BACK_WAITS_MS) {
        if (wait > 0) await new Promise((resolve) => { setTimeout(resolve, wait); });
        if (gone() || selected.current !== forAthlete) return null;
        if (checkVisit !== undefined && visit.current !== checkVisit) return null;
        const items = await readNow(undefined, checkVisit === undefined ? undefined : 'reading');
        if (items) return items;
      }
      return null;
    } finally {
      series.current -= 1;
      if (series.current === 0) schedule(READ_AGAIN_MS.first);
    }
  };

  /** After a definite answer: reads the day back, and says `message` about it. `applied` is the version it made. */
  const settle = async (forAthlete: string, gapId: string, message: string, applied?: number) => {
    // Only a read begun after the answer puts the day back.
    const away = () => selected.current !== forAthlete;
    const readBack = await readStored(forAthlete);
    // Without an applied change, the words are about whatever day the read brought back.
    const now = readBack?.find((entry) => entry.gap_id === gapId);
    const version = applied ?? (now && !now.change_pending ? now.start_day_version : undefined);
    // Only now, after that read: until the save leaves 'sending', the card shows no result for this gap.
    setSave(gapId, readBack || away()
      ? { phase: 'done', message, version, visit: away() ? null : visit.current }
      : { phase: 'held', message: UNSETTLED, check: true });
  };

  /**
   * Sends one change until it has a definite answer, then reads again. True when it was applied. `again`: it was
   * sent before (by this page or by one since reloaded). It is then sent once, as a re-send, and with no answer
   * the coach chooses what next.
   */
  const send = async (forAthlete: string, reader: Reader, change: StartDayRecord, again: boolean): Promise<boolean> => {
    const gapId = change.gap_id;
    const answered = () => { if (reader.tag) dropStartDayRecord(reader.tag, forAthlete, change); };
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        athlete_id: forAthlete,
        gap_id: gapId,
        day: change.day,
        request_id: change.request_id,
        expected_start_day_version: change.expected_start_day_version,
        made_by_account_id: reader.id,
      }),
    };
    running.current.add(gapId);
    checks.current.delete(gapId);
    setSave(gapId, { phase: 'sending', message: again ? RESUMING : '' });
    if (reader.tag) keepStartDayRecord(reader.tag, forAthlete, change);
    try {
      let sends = again ? 1 : 0;
      for (const wait of again ? [0] : [0, ...RESEND_WAITS_MS]) {
        if (wait > 0) await new Promise((resolve) => { setTimeout(resolve, wait); });
        if (gone()) return false;
        if (sends > 0) {
          const now = await signedInAccount();
          if (gone()) return false;
          if (now === null) continue;
          if (now !== reader.id) {
            // A sign-in that only ended keeps the record: the same account's next visit sends it again.
            end(now === 'nobody' ? SIGN_IN_ENDED : ACCOUNT_CHANGED);
            return false;
          }
        }
        sends += 1;
        const answer = await ask(ROUTE, init);
        // Kept only while there is no definite answer, whether or not this page is still here to say so.
        const status = answer?.status;
        const applied = status === 200 && (answer?.body.status === 'applied' || answer?.body.status === 'already_applied');
        const conflict = answer?.body.code === 'START_DAY_VERSION_CONFLICT';
        const otherAccount = answer?.body.code === 'SAVE_MADE_BY_ANOTHER_ACCOUNT';
        // Any other refusal settles only the first send: after a re-send, an earlier one may still land.
        const refused = !conflict && !otherAccount && status !== undefined && REFUSALS.includes(status) && sends === 1;
        if (applied || conflict || otherAccount || refused) answered();
        if (gone()) return false;
        if (otherAccount || status === 401 || status === 403) {
          end(otherAccount ? ACCOUNT_CHANGED : status === 401 ? SIGN_IN_ENDED : ACCESS_ENDED);
          return false;
        }
        if (applied) {
          await settle(forAthlete, gapId, change.day === null ? 'Start day removed.' : '', Number(answer?.body.start_day_version));
          return true;
        }
        if (conflict) {
          await settle(forAthlete, gapId, again ? EARLIER_NOT_SAVED : CONFLICT);
          return false;
        }
        if (refused && answer) {
          if (status === 404) {
            // These words stand. The read after them says whether it was this gap or the whole athlete.
            setSave(gapId, { phase: 'held', message: refusalWords(answer) });
            if (selected.current === forAthlete) void readNow();
          } else await settle(forAthlete, gapId, refusalWords(answer));
          return false;
        }
      }
      setSave(gapId, { phase: 'held', message: UNSETTLED, change, reader, check: true });
      return false;
    } finally {
      running.current.delete(gapId);
    }
  };

  const current = read?.athleteId === athleteId && gaps.length > 0 ? read : null;
  const reader = current?.reader ?? null;

  const items = current?.items ? startable(current.items) : null;

  const save = async (item: GapStartDay, day: string | null): Promise<boolean> => (
    reader !== null && send(athleteId, reader, {
      request_id: newRequestId(),
      gap_id: item.gap_id,
      expected_start_day_version: item.start_day_version,
      day,
      sent_at: new Date().toISOString(),
    }, false)
  );
  /** Both take the held state: after a failed read there is no reader on screen, and the change is its maker's anyway. */
  const sendAgain = async ({ change, reader: maker }: SaveState): Promise<boolean> => (
    change !== undefined && maker !== undefined && send(athleteId, maker, change, true)
  );
  /**
   * The coach asks for the day the server holds, letting go of an unconfirmed change. The change is kept, and both
   * offers stay, until that day has been read: not after failed reads, and not while the server still has a change open.
   */
  const checkStored = async (gapId: string, { change, reader: maker }: SaveState) => {
    const checking: SaveState = { phase: 'sending', message: '' };
    const startedVisit = visit.current;
    const letGo = () => { if (maker?.tag && change) dropStartDayRecord(maker.tag, athleteId, change); };
    checks.current.delete(gapId);
    looking.current.set(gapId, startedVisit);
    setSave(gapId, checking);
    const items = await readStored(athleteId, startedVisit);
    if (gone()) return;
    const now = items?.find((entry) => entry.gap_id === gapId);
    const known = items !== null && !now?.change_pending && visit.current === startedVisit;
    // Only on the visit it began in: after a return the change may have been sent again since.
    const waits = !known && Boolean(now?.change_pending) && visit.current === startedVisit && !running.current.has(gapId);
    if (known) letGo();
    if (waits) checks.current.set(gapId, letGo);
    const next: SaveState = known
      ? { phase: 'done', message: '', version: now?.start_day_version, visit: visit.current }
      : { phase: 'held', message: waits ? PENDING : UNSETTLED, change, reader: maker, check: true };
    // Left and come back meanwhile: the kept change may be on its way again, and that send's own state stands.
    setSaves((current) => (current[gapId] === checking ? { ...current, [gapId]: next } : current));
    // The visit's own read, if this check took its place before it landed, is made again: it sends the kept changes.
    if (visit.current === startedVisit && owed.current === startedVisit && resumedVisit.current !== startedVisit) void readNow(undefined, 'done');
  };

  const readAgain = useEffectEvent(() => void readNow());
  const readDue = useEffectEvent(() => void readNow(undefined, due.current?.check));
  useEffect(() => {
    mounted.current = true;
    const onVisibility = () => {
      clearTimeout(timer.current);
      if (due.current && document.visibilityState !== 'hidden') {
        timer.current = setTimeout(readDue, READ_AGAIN_MS.first);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    if (selected.current !== athleteId) {
      due.current = null;
      visit.current += 1;
    }
    selected.current = athleteId;
    if (athleteId && gaps.length > 0) readAgain();
    else due.current = null; // With no gap there is nothing to read, also after a return to the tab.
    return () => {
      clearTimeout(timer.current);
      newest.current?.controller.abort();
    };
  }, [athleteId, gaps]);

  // What was read of an athlete is not kept for the coach's return: it may be from before a save's answer.
  useEffect(() => () => setRead(null), [athleteId]);

  return {
    /** The gaps that can take a start day, or null when they are not read. */
    items,
    visit: current?.visit ?? null,
    /** The read on screen, every item of it: GapResults.tsx draws the card from it. */
    read: current,
    /** One line for the whole section, or null. */
    notice: ended ?? (current?.unread ? READ_FAILED : null),
    cannotSave: !canMakeRequestId() ? NO_REQUEST_ID : reader === null ? CANNOT_SAVE : null,
    saves,
    save,
    sendAgain,
    checkStored,
  };
}

export function GapStartDayControl({ gapId, gapName, startDays }: Readonly<{
  gapId: string;
  gapName: string;
  startDays: ReturnType<typeof useGapStartDays>;
}>) {
  const [draft, setDraft] = useState<string | null>(null);
  const dayField = useRef<HTMLInputElement | null>(null);
  const refocus = useRef(false);
  const item = startDays.items?.find((entry) => entry.gap_id === gapId);
  const state = startDays.saves[gapId];
  const unsettled = state?.phase === 'sending' || state?.phase === 'held';
  const off = !item || unsettled || item.change_pending || startDays.cannotSave !== null;

  // A save turns off (or removes) the button that had the focus; the date field takes it once the control is back.
  useEffect(() => {
    if (off || !refocus.current) return;
    refocus.current = false;
    if (document.activeElement === document.body) dayField.current?.focus({ preventScroll: true });
  }, [off]);

  const finish = async (applied: Promise<boolean>) => {
    refocus.current = true;
    if (await applied) setDraft(null);
  };
  const offers = state?.phase === 'held' ? (
    <>
      {state.change ? (
        <button type="button" className="btn btn--ghost" aria-label={`Send it again: ${gapName}`} onClick={() => void finish(startDays.sendAgain(state))}>
          Send it again
        </button>
      ) : null}
      {state.check ? (
        <button
          type="button"
          className="btn btn--ghost"
          aria-label={`Check the stored day: ${gapName}`}
          onClick={() => { refocus.current = true; void startDays.checkStored(gapId, state); }}
        >
          Check the stored day
        </button>
      ) : null}
    </>
  ) : null;

  // The days could not be read (the section says so), but an unconfirmed change here can still be acted on.
  if (!item) {
    return state?.phase === 'held' || (state?.phase === 'sending' && startDays.items === null) ? (
      <div data-surface="kiosk" className="mt-[var(--s3)]">
        <div className="flex flex-wrap gap-[var(--s3)]">{offers}</div>
        <p role="status" className="t-body mt-[var(--s2)] text-[color:var(--bone-200)]">{state.message || 'Reading...'}</p>
      </div>
    ) : null;
  }

  const shown = unsettled || item.change_pending ? null : item.start_day;
  // What was typed is kept, but not shown while it may or may not be the stored day.
  const value = unsettled || item.change_pending ? '' : draft ?? shown ?? '';
  const stored = shown ? `Start day: ${formatGymDay(shown)}${item.start_day_changed ? ' (changed)' : ''}.` : '';
  const said = state?.phase === 'done' && (state.version ?? item.start_day_version) === item.start_day_version
    && state.visit === startDays.visit ? state.message : '';
  const line = state?.phase === 'sending' ? state.message || 'Reading...'
    : state?.phase === 'held' ? state.message
      : item.change_pending ? PENDING
        : [said, stored, startDays.cannotSave].filter(Boolean).join(' ');
  return (
    <div data-surface="kiosk" className="mt-[var(--s3)]" data-testid={`gap-start-day-${gapId}`}>
      <div className="field">
        <label htmlFor={`start-day-${gapId}`} className="t-label" style={{ color: 'var(--bone-200)' }}>First day the work was done</label>
        <input
          id={`start-day-${gapId}`}
          ref={dayField}
          type="date"
          className="input"
          style={{ minHeight: 'var(--tap)', colorScheme: 'dark' }}
          aria-label={`First day the work was done: ${gapName}`}
          aria-describedby={`start-day-help-${gapId}`}
          min={item.evaluation_day ?? undefined}
          value={value}
          disabled={off}
          onChange={(event) => setDraft(event.target.value)}
        />
        <p id={`start-day-help-${gapId}`} className="t-body text-[color:var(--bone-300)]">
          The day the athlete first did this work, not the day it was assigned.
        </p>
      </div>
      <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
        <button
          type="button"
          className="btn btn--ghost"
          aria-label={`Save start day: ${gapName}`}
          disabled={off || value === '' || value === shown}
          onClick={() => void finish(startDays.save(item, value))}
        >
          Save start day
        </button>
        {offers}
        {shown ? (
          <button
            type="button"
            className="btn btn--ghost"
            aria-label={`Remove start day: ${gapName}`}
            disabled={off}
            onClick={() => void finish(startDays.save(item, null))}
          >
            Remove start day
          </button>
        ) : null}
      </div>
      <p role="status" className="t-body mt-[var(--s2)] text-[color:var(--bone-200)]">{line}</p>
    </div>
  );
}
