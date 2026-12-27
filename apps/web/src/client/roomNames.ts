/**
 * THE GYM'S ROOM NAMES IN THE BROWSER (lane W4-9, RN-2; OW27-11, OW27-40 A).
 *
 * One GET /api/pilot/room-names per sign-in, and one on each return to the page
 * (18C-F9), shared by every screen that shows a renamable name. useRoomNames() answers a lookup that falls back to the
 * name the app ships with (ROOM_NAME_DEFAULTS) while the read is on its way,
 * when nobody is signed in, and when the read fails. A name is words, not a
 * figure, so the default standing in for a moment says nothing false; the
 * gym's own words replace it when the read answers (INFERRED: a renamed gym
 * sees the default for that moment).
 *
 * WHICH SIGN-IN. The browser's role session (roleSession.ts) is the only
 * signed-in identity it holds: the role (and a board seat) and when the session
 * ends. The names belong to a role session (sessionKey, below); a sign-out
 * drops them, and the next sign-in reads them again. The read itself
 * is answered for the session's own gym only (the route takes the
 * organization from the session).
 *
 * It starts on first use, so no header component has to mount it.
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react';

import type { Room } from '@/components/buildingMap';
import { apiBase } from '@/lib/apiBase';
import { getRoleSessionSnapshot, subscribeRoleSession, type RoleSession } from '@/components/roleSession';
import type { RoomPlace } from '@/components/roomPlaces';
import { DOOR_LABEL_KEY, isRoomNameKey, ROOM_NAME_DEFAULTS, type RoomNameKey } from '@/src/shared/roomNames';

type GymNames = Readonly<Partial<Record<RoomNameKey, string>>>;

export interface RoomNameLookup {
  /** The name a renamable key shows: the gym's, else the default. */
  readonly name: (key: RoomNameKey) => string;
  /** A Room Map room's shown name. */
  readonly place: (place: RoomPlace) => string;
  /** One of the 7 rooms' shown name. */
  readonly room: (room: Room) => string;
  /** A door's menu label: the gym's name when the door is a card (DOOR_LABEL_KEY), else its own label. */
  readonly door: (door: { readonly href: string; readonly label: string }) => string;
}

export function roomNameLookup(names: GymNames | null): RoomNameLookup {
  const name = (key: RoomNameKey) => names?.[key] ?? ROOM_NAME_DEFAULTS[key];
  return {
    name,
    place: (place) => name(`place:${place}`),
    room: (room) => name(`room:${room}`),
    door: (door) => {
      const key = DOOR_LABEL_KEY[door.href];
      return key ? name(key) : door.label;
    },
  };
}

/** The names as the app ships them: what every screen shows before the read answers. */
export const DEFAULT_ROOM_NAMES: RoomNameLookup = roomNameLookup(null);

/** Only the names the gym has changed, and only keys on the list; anything else in the answer is ignored. */
function gymNamesFrom(body: unknown): GymNames | null {
  const names = (body as { names?: unknown } | null)?.names;
  if (!names || typeof names !== 'object') return null;
  const out: Partial<Record<RoomNameKey, string>> = {};
  for (const [key, value] of Object.entries(names as Record<string, unknown>)) {
    const entry = value as { name?: unknown; is_default?: unknown } | null;
    if (isRoomNameKey(key) && entry && typeof entry.name === 'string' && entry.is_default === false) {
      out[key] = entry.name;
    }
  }
  return out;
}

interface State {
  /** The sign-in these names belong to; null when nobody is signed in. */
  readonly session: string | null;
  readonly names: GymNames | null;
  readonly started: boolean;
  /** When the last read failed (Date.now()), or null. */
  readonly failedAt: number | null;
}

/**
 * Overwatch's Q-J A on #2215: the defaults show while the read is on its way;
 * after a failed read, the next screen that mounts reads again, at most once
 * every 30 seconds, instead of keeping the defaults until the next sign-in.
 */
export const ROOM_NAMES_RETRY_AFTER_MS = 30_000;

const EMPTY: State = { session: null, names: null, started: false, failedAt: null };
let state: State = EMPTY;
const listeners = new Set<() => void>();

function publish(next: State): void {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Which sign-in the names belong to: the role (and board seat), NOT expiresAt.
 * RoleSessionGate re-verifies the session on every gated route and mints a
 * fresh expiresAt each time (persistAuthoritativeRoleSession), so keying on it
 * re-read the names and flickered them back to the defaults on every page
 * change (Codex P2 on #2215). A sign-out (no session) still drops the names,
 * and a different role signing in reads them again.
 */
function sessionKey(session: RoleSession | null): string | null {
  return session ? `${session.role}:${session.boardSeat ?? ''}` : null;
}

/** Reads are numbered as they are sent; `shownSeq` is the newest one answered, so an older answer never replaces a newer one. */
let readSeq = 0;
let shownSeq = 0;
let readStartedAt = { wall: NaN, steady: NaN };

/** The monotonic clock, as in useRereadOnReturn: not a number when the browser cannot give it, so a return then reads at once. */
function monotonicNow(): number {
  try {
    return performance.now();
  } catch {
    return NaN;
  }
}

/** A sign-out or another sign-in: reads still out are not this sign-in's, even in the same role. */
function dropReads(): void {
  shownSeq = readSeq;
}

/** One read for this sign-in. The names shown stay up while it runs and if it fails (OVERWATCH on #2634: they are words, not figures). */
function read(session: string): void {
  if (typeof fetch !== 'function') return;
  readSeq += 1;
  const seq = readSeq;
  readStartedAt = { wall: Date.now(), steady: monotonicNow() };
  const failed = () => {
    if (state.session === session && seq > shownSeq) publish({ ...state, failedAt: Date.now() });
  };
  // Inside the chain, so a fetch that throws as it is called is caught like one that fails.
  Promise.resolve()
    .then(() => fetch(`${apiBase()}/api/pilot/room-names`, { credentials: 'include', cache: 'no-store' }))
    .then((response) => (response?.ok ? response.json() : null))
    .then((body) => {
      // The person signed out or someone else signed in meanwhile, or a newer read answered first.
      if (state.session !== session || seq <= shownSeq) return;
      const names = gymNamesFrom(body);
      // A refused read, or an answer that is not names, is a failure too.
      if (names === null) {
        failed();
        return;
      }
      shownSeq = seq;
      publish({ ...state, names, failedAt: null });
    })
    .catch(() => {
      // What was shown stays; a screen mounting 30 s or more later reads again.
      failed();
    });
}

/** Reads the names for this sign-in unless they were already asked for; a second caller waits on the first. */
function ensureRead(session: string | null): void {
  if (state.session === session) {
    if (session === null) return;
    const retryDue = state.failedAt !== null && Date.now() - state.failedAt >= ROOM_NAMES_RETRY_AFTER_MS;
    if (state.started && !retryDue) return;
    publish({ ...state, started: true, failedAt: null });
  } else {
    dropReads();
    publish({ session, names: null, started: session !== null, failedAt: null });
  }
  if (session !== null) read(session);
}

/**
 * Reads the names again for the person signed in, if a screen has asked for them. Called on return to the
 * page; a rename screen calls it after it saves (none exists yet; OVERWATCH on #2634, 7633144117).
 */
export function refreshRoomNames(): void {
  const session = sessionKey(getRoleSessionSnapshot());
  if (session !== null && state.session === session && state.started) read(session);
}

/**
 * visibilitychange and focus usually arrive together: one read for the pair, when both clocks say so, as in
 * useRereadOnReturn. The wall clock can be set back; the other can stand still while a tablet sleeps.
 */
const insideGap = (gap: number) => gap >= 0 && gap < 1000;
function onReturn(): void {
  if (document.visibilityState === 'hidden') return;
  if (insideGap(Date.now() - readStartedAt.wall) && insideGap(monotonicNow() - readStartedAt.steady)) return;
  refreshRoomNames();
}

/**
 * A sign-out, and every sign-in (SignInPanel clears the old session first),
 * passes through having no session. The screens that show names are unmounted
 * by then, so their effects never see it: the module listens itself and drops
 * the names, so the next sign-in reads them again even in the same role on a
 * shared gym device (Codex P1 on #2215). Subscribed on first use, once.
 */
let listening = false;
function listenOnce(): void {
  if (listening) return;
  listening = true;
  subscribeRoleSession(() => {
    if (getRoleSessionSnapshot() === null && state.session !== null) {
      dropReads();
      publish(EMPTY);
    }
  });
  // On return to the page (18C-F9). No timer.
  document.addEventListener('visibilitychange', onReturn);
  window.addEventListener('focus', onReturn);
}

export function useRoomNames(): RoomNameLookup {
  const session = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null);
  const key = sessionKey(session);
  useEffect(() => {
    listenOnce();
    ensureRead(key);
  }, [key]);
  const names = useSyncExternalStore(
    subscribe,
    () => (state.session === key ? state.names : null),
    () => null,
  );
  return useMemo(() => (names ? roomNameLookup(names) : DEFAULT_ROOM_NAMES), [names]);
}

/** Tests only: forget every read, as a fresh page load would. */
export function resetRoomNamesForTests(): void {
  dropReads();
  readStartedAt = { wall: NaN, steady: NaN };
  state = EMPTY;
  listening = false;
}
