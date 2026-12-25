'use client';

// The coach-recorded start day on a gap's card: the first day the athlete did the work (SHADOW U5
// design, docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md 7.3; the send, re-send and re-read rules are
// section 3's). Staff only. It shows the stored day and nothing about how the work went.
//
// Correctness is the server's: it settles every send, so a late one is stopped or reads as pending.
// Here a change only holds its gap's control until it has a definite answer and a read made after it.
// A change still open when the page is reloaded is not resumed; the next read says pending, or the stored day.

import { useCallback, useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';

const ROUTE = '/api/pilot/progression/gaps/start-day';
const ANSWER_WAIT_MS = 15_000;
/** Waits before each re-send. Together longer than the 60 seconds after which the server lets go of an open send. */
export const RESEND_WAITS_MS = [2_000, 4_000, 8_000, 16_000, 32_000];
/** Waits before each try at the read that follows a definite answer. */
const READ_BACK_WAITS_MS = [0, 2_000, 4_000];
/** While any gap has a change pending: read again after 3 seconds, doubling to 30. */
const PENDING_READ_MS = { first: 3_000, most: 30_000 };

/** What the route answers when it applied nothing, its two 409s apart. Any other status is no answer. */
const REFUSALS = [400, 401, 403, 404];

const UNSETTLED = 'Couldn’t confirm the change. Reload to check.';
const ACCOUNT_CHANGED = 'The signed-in account changed. Reload to check the start day.';
const CANNOT_SAVE = 'This page could not check who is signed in, so it cannot save a start day. Reload to try again.';
const CONFLICT = 'The start day was changed since this page read it. Check it and save again.';

interface GapStartDay {
  gap_id: string;
  evaluation_day: string;
  start_day: string | null;
  start_day_version: number;
  start_day_changed: boolean;
  change_pending: boolean;
}

/**
 * sending: no definite answer yet. held: the control stays off until a reload. done: `message` is about the
 * stored `version`, and is said during that `visit` to the athlete. Either is left open (undefined, null) when
 * the answer came with no settled read after it, and the next such read fills it in.
 */
interface SaveState { phase: 'sending' | 'held' | 'done'; message: string; version?: number; visit?: number | null }

type Answer = { status: number; body: Record<string, unknown> } | null;

/** One request. Null is no answer: a timeout, a dropped connection, or a success this page cannot read. */
async function ask(path: string, init?: RequestInit, signal?: AbortSignal): Promise<Answer> {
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

/** Who is signed in now, or null when that has no answer. Held in memory only; never shown or stored. */
async function signedInAccount(signal?: AbortSignal): Promise<string | null> {
  const id = (await ask('/api/pilot/auth/session', { method: 'POST' }, signal))?.body.account_id;
  return typeof id === 'string' && id !== '' ? id : null;
}

/** The gaps that can take a start day; 'refused' when asking again will not help; 'unread' otherwise. */
function readItems(answer: Answer): GapStartDay[] | 'refused' | 'unread' {
  if (answer && [401, 403, 404].includes(answer.status)) return 'refused';
  if (answer?.status !== 200 || !Array.isArray(answer.body.items)) return 'unread';
  return (answer.body.items as Array<GapStartDay & { can_record_start_day?: unknown }>)
    .filter((item) => item?.can_record_start_day === true);
}

function refusalWords({ status, body }: { status: number; body: Record<string, unknown> }): string {
  if (typeof body.code === 'string' && body.code.startsWith('START_DAY_') && typeof body.error === 'string') return body.error;
  if (status === 401) return 'Your sign-in has ended. Nothing changed. Sign in again, then reload.';
  if (status === 404) return 'This gap could not be found for this athlete, or your access to their work has ended. Nothing changed. Reload to check.';
  return 'The request was refused. Nothing changed. Reload to check.';
}

/**
 * The start days of the athlete on screen. `gaps` is that athlete's list as last read: a new list (another
 * athlete, a gap just confirmed) reads the start days again; an empty one reads nothing.
 */
export function useGapStartDays(athleteId: string, gaps: readonly unknown[]) {
  const [read, setRead] = useState<{ athleteId: string; account: string | null; items: GapStartDay[] | null; visit: number } | null>(null);
  const [saves, setSaves] = useState<Record<string, SaveState>>({});
  const mounted = useRef(true);
  const selected = useRef('');
  const visit = useRef(0);
  const account = useRef<{ athleteId: string; id: string | null }>({ athleteId: '', id: null });
  const newest = useRef<{ controller: AbortController; done: Promise<GapStartDay[] | null> } | null>(null);
  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /** Reads now, in place of any read still out. Resolves when the newest read lands: what it read, or null. */
  const readNow = useCallback((wait = PENDING_READ_MS.first): Promise<GapStartDay[] | null> => {
    const forAthlete = selected.current;
    clearTimeout(timer.current);
    newest.current?.controller.abort();
    const controller = new AbortController();
    const run = async (): Promise<GapStartDay[] | null> => {
      // The account is the one signed in when the athlete was loaded, not asked afresh at save time:
      // after a sign-in in another tab the server refuses the save instead of storing it as that person's.
      // Asked only when there is a day to record.
      const items = readItems(await ask(`${ROUTE}?athlete_id=${encodeURIComponent(forAthlete)}`, undefined, controller.signal));
      let id = account.current.athleteId === forAthlete ? account.current.id : null;
      if (Array.isArray(items) && items.length > 0 && id === null) id = await signedInAccount(controller.signal);
      if (!mounted.current) return null;
      if (newest.current?.controller !== controller) return newest.current?.done ?? null;
      if (controller.signal.aborted) return null;
      account.current = { athleteId: forAthlete, id };
      setRead({ athleteId: forAthlete, account: id, items: Array.isArray(items) ? items : null, visit: visit.current });
      const visitNow = visit.current;
      if (Array.isArray(items)) {
        setSaves((all) => Object.fromEntries(Object.entries(all).map(([gapId, state]) => {
          const item = items.find((entry) => entry.gap_id === gapId);
          return [gapId, state.phase !== 'done' || !item ? state : {
            ...state,
            visit: state.visit ?? visitNow,
            version: state.version ?? (item.change_pending ? undefined : item.start_day_version),
          }];
        })));
      }
      // A failed read says nothing about a pending change, so it is asked again; a refusal ends the asking.
      if (Array.isArray(items)) pending.current = items.some((item) => item.change_pending);
      else if (items === 'refused') pending.current = false;
      if (pending.current && document.visibilityState !== 'hidden') {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => void readNowRef.current(Math.min(wait * 2, PENDING_READ_MS.most)), wait);
      }
      return Array.isArray(items) ? items : null;
    };
    const entry = { controller, done: Promise.resolve<GapStartDay[] | null>(null) };
    newest.current = entry;
    entry.done = run();
    return entry.done;
  }, []);
  const readNowRef = useRef(readNow);

  useEffect(() => {
    mounted.current = true;
    const onVisibility = () => {
      clearTimeout(timer.current);
      if (pending.current && document.visibilityState !== 'hidden') {
        timer.current = setTimeout(() => void readNowRef.current(), PENDING_READ_MS.first);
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
      pending.current = false;
      visit.current += 1;
    }
    selected.current = athleteId;
    if (athleteId && gaps.length > 0) void readNow();
    return () => {
      clearTimeout(timer.current);
      newest.current?.controller.abort();
    };
  }, [athleteId, gaps, readNow]);

  // What was read of an athlete is not kept for the coach's return: it may be from before a save's answer.
  useEffect(() => () => setRead(null), [athleteId]);

  /** Sends one change until it has a definite answer, then reads again. True when it was applied. */
  const save = async (item: GapStartDay, day: string | null): Promise<boolean> => {
    const madeBy = read?.account;
    if (!madeBy) return false;
    const set = (state: SaveState) => {
      if (mounted.current) setSaves((current) => ({ ...current, [item.gap_id]: state }));
    };
    const settle = async (message: string, applied?: number) => {
      // Only a read begun after the answer puts the day back.
      const away = () => selected.current !== athleteId;
      let readBack: GapStartDay[] | null = null;
      for (const wait of READ_BACK_WAITS_MS) {
        if (wait > 0) await new Promise((resolve) => { setTimeout(resolve, wait); });
        if (!mounted.current || away()) break;
        readBack = await readNow();
        if (readBack) break;
      }
      // Without an applied change, the words are about whatever day the read brought back.
      const now = readBack?.find((entry) => entry.gap_id === item.gap_id);
      const version = applied ?? (now && !now.change_pending ? now.start_day_version : undefined);
      set(readBack || away()
        ? { phase: 'done', message, version, visit: away() ? null : visit.current }
        : { phase: 'held', message: UNSETTLED });
    };

    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        athlete_id: athleteId,
        gap_id: item.gap_id,
        day,
        request_id: newRequestId(),
        expected_start_day_version: item.start_day_version,
        made_by_account_id: madeBy,
      }),
    };
    set({ phase: 'sending', message: '' });
    let sends = 0;
    for (const wait of [0, ...RESEND_WAITS_MS]) {
      if (wait > 0) {
        await new Promise((resolve) => { setTimeout(resolve, wait); });
        if (!mounted.current) return false;
        const now = await signedInAccount();
        if (now === null) continue;
        if (now !== madeBy) {
          set({ phase: 'held', message: ACCOUNT_CHANGED });
          return false;
        }
      }
      sends += 1;
      const answer = await ask(ROUTE, init);
      if (!mounted.current) return false;
      if (answer?.status === 200 && (answer.body.status === 'applied' || answer.body.status === 'already_applied')) {
        await settle(day === null ? 'Start day removed.' : '', Number(answer.body.start_day_version));
        return true;
      }
      if (answer?.body.code === 'START_DAY_VERSION_CONFLICT') {
        await settle(CONFLICT);
        return false;
      }
      if (answer?.body.code === 'SAVE_MADE_BY_ANOTHER_ACCOUNT') {
        set({ phase: 'held', message: ACCOUNT_CHANGED });
        return false;
      }
      // Any other refusal settles only the first send: after a re-send, an earlier one may still land.
      if (answer && REFUSALS.includes(answer.status) && sends === 1) {
        // The same cause would refuse the read too, so these words stand and nothing is read.
        if ([401, 403, 404].includes(answer.status)) set({ phase: 'held', message: refusalWords(answer) });
        else await settle(refusalWords(answer));
        return false;
      }
    }
    set({ phase: 'held', message: UNSETTLED });
    return false;
  };

  const current = read?.athleteId === athleteId && gaps.length > 0 ? read : null;
  return { items: current?.items ?? null, visit: current?.visit ?? null, unreadable: current?.items === null, canSave: Boolean(current?.account), saves, save };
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
  const off = !item || unsettled || item.change_pending || !startDays.canSave;

  // A save turns off (or removes) the button that had the focus; the date field takes it once the control is back.
  useEffect(() => {
    if (off || !refocus.current) return;
    refocus.current = false;
    if (document.activeElement === document.body) dayField.current?.focus({ preventScroll: true });
  }, [off]);

  if (!item) {
    return state?.phase === 'held'
      ? <p role="status" className="t-body mt-[var(--s2)] text-[color:var(--bone-200)]">{state.message}</p>
      : null;
  }

  const shown = unsettled || item.change_pending ? null : item.start_day;
  const value = draft ?? shown ?? '';
  const stored = shown ? `Start day: ${formatGymDay(shown)}${item.start_day_changed ? ' (changed)' : ''}.` : '';
  const said = state?.phase === 'done' && (state.version ?? item.start_day_version) === item.start_day_version
    && state.visit === startDays.visit ? state.message : '';
  const line = state?.phase === 'sending' ? 'Reading...'
    : state?.phase === 'held' ? state.message
      : item.change_pending ? 'A start-day change is pending confirmation.'
        : [said, stored, startDays.canSave ? '' : CANNOT_SAVE].filter(Boolean).join(' ');
  const send = async (day: string | null) => {
    refocus.current = true;
    if (await startDays.save(item, day)) setDraft(null);
  };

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
          min={item.evaluation_day}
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
          onClick={() => void send(value)}
        >
          Save start day
        </button>
        {shown ? (
          <button
            type="button"
            className="btn btn--ghost"
            aria-label={`Remove start day: ${gapName}`}
            disabled={off}
            onClick={() => void send(null)}
          >
            Remove start day
          </button>
        ) : null}
      </div>
      <p role="status" className="t-body mt-[var(--s2)] text-[color:var(--bone-200)]">{line}</p>
    </div>
  );
}
