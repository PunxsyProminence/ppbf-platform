/*
 * "Who is signed in on this browser may be changing." It says nothing about
 * anybody: no name, no account id. Notices are hints: they take a name down
 * and say when to ask again, and only the server's answer ever puts one up.
 * A change sends a start and an end. After a start, sessionChanging() stays
 * true until its end arrives or this window is focused or shown again; time
 * passing releases nothing. A window that was not loaded when the start went
 * out does not know of it.
 */
const CHANNEL = 'ppbf-session-changed';
// Every notice is written here too, for windows without a channel. Deliberately not the gym
// tablet's sign-out mark (gymTabletMark.ts): that one makes marked tabs leave.
const FALLBACK_KEY = 'ppbf.sessionChangedAt';
// Microsoft sign-in leaves the page and returns on another one, so both ends
// share this id, and the callback route marks the return with this cookie. It
// says only that a sign-in happened.
const REDIRECT_ID = 'microsoft';
export const SIGNED_IN_COOKIE = 'ppbf_session_changed';

// `own` is true when this tab itself made the change, not another one.
type Listener = (own: boolean) => void;
const listeners = new Set<Listener>();
// Changes started and not yet ended.
const running = new Set<string>();
// The highest number heard from each sender: each sending comes once over each
// transport, and a sender numbers its own in order.
const heard = new Map<string, number>();
// This page load, as a sender, and how many it has sent.
let sender = '';
let sent = 0;
let channel: BroadcastChannel | null = null;
let storageHeard = false;
// The last notice this page has heard or found in storage.
let lastSeen: string | null = null;
// No way to hear other tabs: the name then stays down.
let deaf = false;

// Notices taken in since the page was loaded.
let notices = 0;

function tell(own: boolean): void {
  notices += 1;
  listeners.forEach((listener) => listener(own));
}

/*
 * A message is "<notice> <sender>:<number>": the notice is "changed",
 * "start:<id>" or "end:<id>"; the sender is a random id, the number its count.
 */
function receive(message: unknown, own = false): void {
  lastSeen = String(message);
  const [notice, stamp = ''] = String(message).split(' ');
  const [from, number] = stamp.split(':');
  if (number) {
    if (Number(number) <= (heard.get(from) ?? 0)) return;
    heard.set(from, Number(number));
  }
  const [phase, id] = notice.split(':');
  if (id && phase === 'start') running.add(id);
  if (id && phase === 'end') running.delete(id);
  tell(own);
}

function onStorage(event: StorageEvent): void {
  if (event.key === FALLBACK_KEY) receive(event.newValue ?? 'changed');
}

// The person is back at this window: whatever is running, ask the server.
function release(): void {
  running.clear();
}
// Back from the back/forward cache: a frozen page hears nothing, so the last
// notice left in storage is read instead.
function onPageShow(event: PageTransitionEvent): void {
  if (!event.persisted) return;
  try {
    const stored = window.localStorage.getItem(FALLBACK_KEY);
    if (stored && stored !== lastSeen) receive(stored);
  } catch {
    // Storage is blocked: whoever listens still asks on its own return.
  }
}
function onVisibility(): void {
  if (document.visibilityState === 'visible') release();
}

/** Both transports, whichever can be set up; `deaf` when neither can. */
function listen(): void {
  try {
    // Added before any subscriber's own, so these run first.
    window.addEventListener('focus', release);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
  } catch {
    // Then only an end releases a hold.
  }
  if (channel || storageHeard) return;
  try {
    if (typeof BroadcastChannel === 'function') {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = (event: MessageEvent) => receive(event.data);
    }
  } catch {
    channel = null;
  }
  try {
    // Throws where storage is blocked, and no event would ever come.
    lastSeen = window.localStorage.getItem(FALLBACK_KEY);
    window.addEventListener('storage', onStorage);
    storageHeard = true;
  } catch {
    // The channel alone, if there is one.
  }
  deaf = !channel && !storageHeard;
}

function send(notice: string): void {
  if (typeof window === 'undefined') return;
  // randomUUID is missing outside a secure context.
  sender ||= globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  sent += 1;
  const message = `${notice} ${sender}:${sent}`;
  listen();
  receive(message, true);
  // Both ways, whatever this tab listens on: another tab may have only one.
  try {
    channel?.postMessage(message);
  } catch {
    // The storage write below still goes.
  }
  try {
    window.localStorage.setItem(FALLBACK_KEY, message);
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
 * True after a start this window has heard, until its end or this window's
 * return, and always where it cannot hear one.
 */
export function sessionChanging(): boolean {
  return deaf || running.size > 0;
}

/** True only while a change heard here is running: a deaf window may still ask. */
export function sessionChangeRunning(): boolean {
  return running.size > 0;
}

/** Above nothing once this page has heard of any change: what was loaded with it may be another person's. */
export function sessionChangeCount(): number {
  return notices;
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
  if (typeof window !== 'undefined') {
    window.removeEventListener?.('storage', onStorage);
    window.removeEventListener?.('focus', release);
    window.removeEventListener?.('pageshow', onPageShow);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
  }
  storageHeard = false;
  lastSeen = null;
  deaf = false;
  running.clear();
  heard.clear();
  sender = '';
  sent = 0;
  notices = 0;
  listeners.clear();
}
