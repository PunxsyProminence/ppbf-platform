/*
 * "Who is signed in on this browser may be changing." It says nothing about
 * anybody: no name, no account id. A best-effort speed-up only: what keeps a
 * wrong name off the screen is SignedInName's own focus rule.
 */
const CHANNEL = 'ppbf-session-changed';
// Written only where there is no BroadcastChannel. Deliberately not the gym
// tablet's sign-out mark (gymTabletMark.ts): that one makes marked tabs leave.
const FALLBACK_KEY = 'ppbf.sessionChangedAt';

type Listener = () => void;
const listeners = new Set<Listener>();
let channel: BroadcastChannel | null = null;

function openChannel(): BroadcastChannel | null {
  if (!channel && typeof BroadcastChannel === 'function') {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = () => listeners.forEach((listener) => listener());
  }
  return channel;
}

/** Tells this tab and every other tab. */
export function announceSessionChange(): void {
  if (typeof window === 'undefined') return;
  listeners.forEach((listener) => listener());
  try {
    const open = openChannel();
    if (open) open.postMessage('changed');
    else window.localStorage.setItem(FALLBACK_KEY, String(Date.now()));
  } catch {
    // Other tabs ask again when they next gain focus.
  }
}

/**
 * Wraps a request that may change who is signed in: says so as it goes out,
 * and again however it ends, since a failed answer does not prove nothing
 * changed (a gateway can fail after the server acted).
 */
export async function changingSession<T>(request: Promise<T>): Promise<T> {
  announceSessionChange();
  try {
    return await request;
  } finally {
    announceSessionChange();
  }
}

export function subscribeSessionChange(listener: Listener): () => void {
  openChannel();
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === FALLBACK_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** A test starts as a freshly loaded page does. */
export function resetSessionChangedForTests(): void {
  channel?.close();
  channel = null;
  listeners.clear();
}
