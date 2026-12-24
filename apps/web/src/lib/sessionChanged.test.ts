/**
 * @jest-environment jsdom
 */

// The "session changed" notification: it reaches this tab and the others, and
// says nothing about anybody.

import {
  announceSessionChange,
  changingSession,
  resetSessionChangedForTests,
  subscribeSessionChange,
} from './sessionChanged';

const posted: unknown[] = [];
let channels: FakeChannel[] = [];
// jsdom has no BroadcastChannel. Like the real one, a post reaches every OTHER channel.
class FakeChannel {
  onmessage: (() => void) | null = null;
  constructor(readonly name: string) { channels.push(this); }
  postMessage(message: unknown) {
    posted.push(message);
    channels.filter((other) => other !== this && other.name === this.name).forEach((other) => other.onmessage?.());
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
  expect(posted).toEqual(['changed']);
  expect(window.localStorage.length).toBe(0);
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
  expect(window.localStorage.getItem('ppbf.sessionChangedAt')).toMatch(/^\d+$/);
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
