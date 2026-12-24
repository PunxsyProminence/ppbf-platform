/*
 * "Who is signed in on this browser may have changed." It says nothing about
 * anybody: no name, no account id. Whoever shows a person asks the server again.
 */
const CHANNEL = 'ppbf-session-changed';
// Written only where there is no BroadcastChannel. Deliberately not the gym
// tablet's sign-out mark (gymTabletMark.ts): that one makes marked tabs leave.
const FALLBACK_KEY = 'ppbf.sessionChangedAt';

type Listener = () => void;
const listeners = new Set<Listener>();
let channel: BroadcastChannel | null = null;
let toldThisDocument = false;

function openChannel(): BroadcastChannel | null {
  if (!channel && typeof BroadcastChannel === 'function') {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = () => listeners.forEach((listener) => listener());
  }
  return channel;
}

/** Tells this tab (except `from`, who saw it) and every other tab. */
export function announceSessionChange(from?: Listener): void {
  if (typeof window === 'undefined') return;
  toldThisDocument = true;
  listeners.forEach((listener) => {
    if (listener !== from) listener();
  });
  try {
    const open = openChannel();
    if (open) open.postMessage('changed');
    else window.localStorage.setItem(FALLBACK_KEY, String(Date.now()));
  } catch {
    // Other tabs find out at their next focus or refresh.
  }
}

/**
 * The first signed-in answer of a freshly loaded page tells the others once:
 * a Microsoft sign-in is a server redirect, so this is its only sign.
 */
export function announceFirstAnswer(from?: Listener): void {
  if (!toldThisDocument) announceSessionChange(from);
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
  toldThisDocument = false;
  listeners.clear();
}
