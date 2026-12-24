/*
 * "Who is signed in on this browser may be changing." It says nothing about
 * anybody: no name, no account id. A change sends a start and an end; while
 * one is running, sessionChanging() is true and the name stays down. A window
 * that was not loaded when the start went out does not know of it.
 */
const CHANNEL = 'ppbf-session-changed';
// Written only where there is no BroadcastChannel. Deliberately not the gym
// tablet's sign-out mark (gymTabletMark.ts): that one makes marked tabs leave.
const FALLBACK_KEY = 'ppbf.sessionChangedAt';
// A change whose end never arrives stops holding after this long.
const HOLD_MS = 15 * 1000;
// Microsoft sign-in leaves the page and returns on another one, so both ends
// share this id, and the callback route marks the return with this cookie. It
// says only that a sign-in happened.
const REDIRECT_ID = 'microsoft';
export const SIGNED_IN_COOKIE = 'ppbf_session_changed';

type Listener = () => void;
const listeners = new Set<Listener>();
// Changes started and not yet ended, each with the timer that gives up on it.
const running = new Map<string, ReturnType<typeof setTimeout>>();
let channel: BroadcastChannel | null = null;
let storageHeard = false;
// No way to hear other tabs: the name then stays down.
let deaf = false;

const tell = () => listeners.forEach((listener) => listener());

/** A notice is "changed", "start:<id>" or "end:<id>". The id is random. */
function receive(notice: unknown): void {
  const [phase, id] = String(notice).split(':');
  if (id && (phase === 'start' || phase === 'end')) {
    clearTimeout(running.get(id));
    running.delete(id);
    if (phase === 'start') {
      running.set(id, setTimeout(() => {
        running.delete(id);
        tell();
      }, HOLD_MS));
    }
  }
  tell();
}

function onStorage(event: StorageEvent): void {
  // "<notice> <time>": the time makes each write a change.
  if (event.key === FALLBACK_KEY) receive(event.newValue?.split(' ')[0]);
}

/** BroadcastChannel, else storage events; `deaf` when neither can be set up. */
function listen(): void {
  if (channel || storageHeard) return;
  try {
    if (typeof BroadcastChannel === 'function') {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = (event: MessageEvent) => receive(event.data);
    }
  } catch {
    channel = null;
  }
  if (channel) {
    deaf = false;
    return;
  }
  try {
    // Throws where storage is blocked, and no event would ever come.
    window.localStorage.getItem(FALLBACK_KEY);
    window.addEventListener('storage', onStorage);
    storageHeard = true;
    deaf = false;
  } catch {
    deaf = true;
  }
}

function send(notice: string): void {
  if (typeof window === 'undefined') return;
  receive(notice);
  listen();
  // Both ways, whatever this tab listens on: another tab may have only one.
  try {
    channel?.postMessage(notice);
  } catch {
    // The storage write below still goes.
  }
  try {
    window.localStorage.setItem(FALLBACK_KEY, `${notice} ${Date.now()}`);
  } catch {
    // Other tabs ask again when they next gain focus.
  }
}

/** Tells this tab and every other tab that the session changed. */
export function announceSessionChange(): void {
  send('changed');
}

/**
 * Wraps a request that may change who is signed in: says it has started as it
 * goes out, and that it has ended however it ends, since a failed answer does
 * not prove nothing changed (a gateway can fail after the server acted).
 */
export async function changingSession<T>(request: Promise<T>): Promise<T> {
  const id = Math.random().toString(36).slice(2);
  send(`start:${id}`);
  try {
    return await request;
  } finally {
    send(`end:${id}`);
  }
}

/** Said as the page leaves for Microsoft sign-in. */
export function announceRedirectSignInStart(): void {
  send(`start:${REDIRECT_ID}`);
}

/** Said by the page the callback lands on: once, and only if it left the mark. */
export function announceRedirectSignInEnd(): void {
  if (!document.cookie.split('; ').includes(`${SIGNED_IN_COOKIE}=1`)) return;
  document.cookie = `${SIGNED_IN_COOKIE}=; Max-Age=0; Path=/`;
  send(`end:${REDIRECT_ID}`);
}

/**
 * True while a change this window has heard of is still running, and always
 * where it cannot hear one.
 */
export function sessionChanging(): boolean {
  return deaf || running.size > 0;
}

export function subscribeSessionChange(listener: Listener): () => void {
  listen();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A test starts as a freshly loaded page does. */
export function resetSessionChangedForTests(): void {
  channel?.close();
  channel = null;
  if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  storageHeard = false;
  deaf = false;
  running.forEach((timer) => clearTimeout(timer));
  running.clear();
  listeners.clear();
}
