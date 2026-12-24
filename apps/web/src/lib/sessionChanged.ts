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

type Listener = () => void;
const listeners = new Set<Listener>();
// Changes started and not yet ended, each with the timer that gives up on it.
const running = new Map<string, ReturnType<typeof setTimeout>>();
let channel: BroadcastChannel | null = null;
let storageHeard = false;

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

function listen(): void {
  if (typeof BroadcastChannel === 'function') {
    if (channel) return;
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent) => receive(event.data);
  } else if (!storageHeard) {
    storageHeard = true;
    window.addEventListener('storage', onStorage);
  }
}

function send(notice: string): void {
  if (typeof window === 'undefined') return;
  receive(notice);
  try {
    listen();
    if (channel) channel.postMessage(notice);
    else window.localStorage.setItem(FALLBACK_KEY, `${notice} ${Date.now()}`);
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

/** True while a change this window has heard of is still running. */
export function sessionChanging(): boolean {
  return running.size > 0;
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
  running.forEach((timer) => clearTimeout(timer));
  running.clear();
  listeners.clear();
}
