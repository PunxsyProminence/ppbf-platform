/**
 * @jest-environment jsdom
 */

// The "session changed" notification: it reaches this tab and the others, and
// says nothing about anybody.

import {
  announceSessionChange,
  changingSession,
  resetSessionChangedForTests,
  sessionChanging,
  subscribeSessionChange,
} from './sessionChanged';

const posted: unknown[] = [];
let channels: FakeChannel[] = [];
// jsdom has no BroadcastChannel. Like the real one, a post reaches every OTHER channel.
class FakeChannel {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) { channels.push(this); }
  postMessage(message: unknown) {
    posted.push(message);
    channels.filter((other) => other !== this && other.name === this.name).forEach((other) => other.onmessage?.({ data: message }));
  }
  close() { channels = channels.filter((other) => other !== this); }
}
const setChannel = (value: unknown) => { (window as unknown as { BroadcastChannel: unknown }).BroadcastChannel = value; };

beforeEach(() => {
  posted.length = 0;
  channels = [];
  setChannel(FakeChannel);
  resetSessionChangedForTests();
  window.localStorage.clear();
});

it('tells this tab and posts to the others, with nothing about anybody', () => {
  const listener = jest.fn();
  subscribeSessionChange(listener);
  announceSessionChange();

  expect(listener).toHaveBeenCalledTimes(1);
  expect(posted).toEqual([expect.stringMatching(/^changed [0-9a-z-]+:\d+$/)]);
  // Written too, for a tab that could set up no channel: the same message.
  expect(window.localStorage.getItem('ppbf.sessionChangedAt')).toBe(posted[0]);
});

it('hears another tab, until it unsubscribes', () => {
  const listener = jest.fn();
  const off = subscribeSessionChange(listener);
  new FakeChannel('ppbf-session-changed').postMessage('changed');
  expect(listener).toHaveBeenCalledTimes(1);

  off();
  new FakeChannel('ppbf-session-changed').postMessage('changed');
  expect(listener).toHaveBeenCalledTimes(1);
});

it('without BroadcastChannel uses its own storage key, never the tablet\'s sign-out mark', () => {
  setChannel(undefined);
  const listener = jest.fn();
  subscribeSessionChange(listener);
  announceSessionChange();
  listener.mockClear();

  expect(Object.keys(window.localStorage)).toEqual(['ppbf.sessionChangedAt']);
  expect(window.localStorage.getItem('ppbf.sessionChangedAt')).toMatch(/^changed [0-9a-z-]+:\d+$/);
  window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.sessionChangedAt' }));
  window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' }));
  expect(listener).toHaveBeenCalledTimes(1);
});

it('a session-changing request says so before it answers, and again when it does', async () => {
  const listener = jest.fn();
  subscribeSessionChange(listener);
  let answer!: (value: string) => void;
  const done = changingSession(new Promise<string>((resolve) => { answer = resolve; }));
  expect(listener).toHaveBeenCalledTimes(1);

  answer('ok');
  await expect(done).resolves.toBe('ok');
  expect(listener).toHaveBeenCalledTimes(2);
});

it('and again when it fails', async () => {
  const listener = jest.fn();
  subscribeSessionChange(listener);

  await expect(changingSession(Promise.reject(new TypeError('Failed to fetch')))).rejects.toThrow('Failed to fetch');
  expect(listener).toHaveBeenCalledTimes(2);
});

const other = () => new FakeChannel('ppbf-session-changed');

it('a change holds from its start until its own end, and posts nothing about anybody', async () => {
  let answer!: () => void;
  const done = changingSession(new Promise<void>((resolve) => { answer = resolve; }));
  expect(sessionChanging()).toBe(true);

  answer();
  await done;
  expect(sessionChanging()).toBe(false);
  expect(posted).toHaveLength(2);
  const [start, end] = posted as string[];
  expect(start).toMatch(/^start:[0-9a-z]+ [0-9a-z-]+:\d+$/);
  expect(end.split(' ')[0]).toBe(start.split(' ')[0].replace('start:', 'end:'));
  expect(end.split(' ')[1]).not.toBe(start.split(' ')[1]);
});

it('another tab\'s change holds here until its matching end, and only that one', () => {
  const listener = jest.fn();
  subscribeSessionChange(listener);
  const tab = other();
  tab.postMessage('start:one');
  tab.postMessage('start:two');
  expect(sessionChanging()).toBe(true);
  expect(listener).toHaveBeenCalledTimes(2);

  tab.postMessage('end:one');
  tab.postMessage('changed');
  tab.postMessage('end:unknown');
  expect(sessionChanging()).toBe(true);
  tab.postMessage('end:two');
  expect(sessionChanging()).toBe(false);
  expect(listener).toHaveBeenCalledTimes(6);
});

it('time releases nothing: no timer is set, however long the end takes', () => {
  jest.useFakeTimers();
  const listener = jest.fn();
  subscribeSessionChange(listener);
  other().postMessage('start:lost');
  expect(jest.getTimerCount()).toBe(0);
  jest.advanceTimersByTime(60 * 60 * 1000);

  expect(sessionChanging()).toBe(true);
  expect(listener).toHaveBeenCalledTimes(1);
  jest.useRealTimers();
});

it.each([
  ['focus', () => window.dispatchEvent(new Event('focus'))],
  ['becoming visible', () => document.dispatchEvent(new Event('visibilitychange'))],
])('this window\'s own %s releases the hold, before any subscriber hears of it', (_label, back) => {
  subscribeSessionChange(jest.fn());
  const seen = jest.fn(() => sessionChanging());
  window.addEventListener('focus', seen);
  document.addEventListener('visibilitychange', seen);
  other().postMessage('start:lost');
  back();

  expect(sessionChanging()).toBe(false);
  expect(seen).toHaveLastReturnedWith(false);
  window.removeEventListener('focus', seen);
  document.removeEventListener('visibilitychange', seen);
});

it('being hidden releases nothing', () => {
  subscribeSessionChange(jest.fn());
  other().postMessage('start:lost');
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  delete (document as { visibilityState?: unknown }).visibilityState;

  expect(sessionChanging()).toBe(true);
});

it('hears a window that could set up no channel, and hears each notice once', () => {
  const listener = jest.fn();
  subscribeSessionChange(listener);
  const hear = (newValue: string) => window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.sessionChangedAt', newValue }));

  // A storage-only sender: nothing arrives on the channel.
  hear('start:one a:1');
  expect(sessionChanging()).toBe(true);
  hear('end:one a:2');
  expect(sessionChanging()).toBe(false);
  expect(listener).toHaveBeenCalledTimes(2);

  // A sender with both: the channel's copy, then storage's, late.
  const tab = other();
  tab.postMessage('start:two b:1');
  tab.postMessage('end:two b:2');
  hear('start:two b:1');
  hear('end:two b:2');
  expect(sessionChanging()).toBe(false);
  expect(listener).toHaveBeenCalledTimes(4);
});

it('holds across tabs without BroadcastChannel too', () => {
  setChannel(undefined);
  subscribeSessionChange(jest.fn());
  const hear = (newValue: string) => window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.sessionChangedAt', newValue }));
  hear('start:one 1');
  expect(sessionChanging()).toBe(true);
  hear('end:one 2');
  expect(sessionChanging()).toBe(false);
});

const throwingChannel = class { constructor() { throw new Error('blocked'); } };
const hear = (newValue: string) => window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.sessionChangedAt', newValue }));

it('a channel that cannot be set up falls back to storage, both ways', () => {
  setChannel(throwingChannel);
  const listener = jest.fn();
  expect(() => subscribeSessionChange(listener)).not.toThrow();
  expect(sessionChanging()).toBe(false);
  hear('changed 1');
  expect(listener).toHaveBeenCalledTimes(1);

  announceSessionChange();
  expect(window.localStorage.getItem('ppbf.sessionChangedAt')).toMatch(/^changed [0-9a-z-]+:\d+$/);
});

it('with neither, it reports a change for good, and recovers on a new page', () => {
  setChannel(throwingChannel);
  const read = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  subscribeSessionChange(jest.fn());
  expect(sessionChanging()).toBe(true);

  read.mockRestore();
  resetSessionChangedForTests();
  expect(sessionChanging()).toBe(false);
});

it('a failed post or write does not stop the change being announced', async () => {
  setChannel(class extends FakeChannel { postMessage() { throw new Error('closed'); } });
  const listener = jest.fn();
  subscribeSessionChange(listener);
  await changingSession(Promise.resolve());

  expect(listener).toHaveBeenCalledTimes(2);
  expect(window.localStorage.getItem('ppbf.sessionChangedAt')).toMatch(/^end:/);
});

it('drops only a sending it has heard: by sender and number together, never by the words', () => {
  const listener = jest.fn();
  subscribeSessionChange(listener);
  const tab = other();
  tab.postMessage('changed a:1');
  tab.postMessage('changed a:2');
  expect(listener).toHaveBeenCalledTimes(2);

  // Another sender counts from the start too.
  tab.postMessage('changed b:1');
  expect(listener).toHaveBeenCalledTimes(3);

  tab.postMessage('changed a:1');
  tab.postMessage('changed a:2');
  tab.postMessage('changed b:1');
  expect(listener).toHaveBeenCalledTimes(3);
});

it.each([
  ['randomUUID', () => '11111111-2222-3333-4444-555555555555'],
  ['no randomUUID', undefined],
])('with %s, one sender id for the page load and a rising number', (_label, randomUUID) => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { randomUUID } });
  try {
    subscribeSessionChange(jest.fn());
    announceSessionChange();
    announceSessionChange();
  } finally {
    Object.defineProperty(globalThis, 'crypto', real);
  }

  const [first, second] = (posted as string[]).map((message) => message.split(' ')[1].split(':'));
  expect(first[0]).toMatch(randomUUID ? /^11111111-/ : /^[0-9a-z]+-[0-9a-z]+$/);
  expect(second[0]).toBe(first[0]);
  expect([first[1], second[1]]).toEqual(['1', '2']);
});
