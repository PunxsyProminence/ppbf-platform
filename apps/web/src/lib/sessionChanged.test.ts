/**
 * @jest-environment jsdom
 */

// The "session changed" notification: it reaches this tab and the others, and
// says nothing about anybody.

import {
  announceFirstAnswer,
  announceSessionChange,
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

it('tells this tab, except the one who saw it, and posts to the others with nothing about anybody', () => {
  const mine = jest.fn();
  const theirs = jest.fn();
  subscribeSessionChange(mine);
  subscribeSessionChange(theirs);
  announceSessionChange(mine);

  expect(mine).not.toHaveBeenCalled();
  expect(theirs).toHaveBeenCalledTimes(1);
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
  announceSessionChange(listener);

  expect(Object.keys(window.localStorage)).toEqual(['ppbf.sessionChangedAt']);
  expect(window.localStorage.getItem('ppbf.sessionChangedAt')).toMatch(/^\d+$/);
  window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.sessionChangedAt' }));
  window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' }));
  expect(listener).toHaveBeenCalledTimes(1);
});

it('announces a page\'s first answer once', () => {
  announceFirstAnswer();
  announceFirstAnswer();
  expect(posted).toHaveLength(1);

  resetSessionChangedForTests();
  announceSessionChange();
  announceFirstAnswer();
  expect(posted).toHaveLength(2);
});
