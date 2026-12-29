/**
 * @jest-environment jsdom
 */

// YOUR PROFILE IN BOTH LOOKS, through the component the page draws (issue #3131): one server, two drawings, the same
// words, controls, notices and requests, in the same order.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import ProfileSettings from '@/components/ProfileSettings';

jest.mock('next/navigation', () => ({ usePathname: () => '/profile', useRouter: () => ({ replace: jest.fn() }) }));

const SETTINGS = { nickname: 'Lefty', nickname_locked: false, corner: 'none', program: 'fitness', has_photo: true, photo_review_state: 'approved', photo_version: 'v1', photo_removal_unfinished: false, has_athlete_record: true };
const CARD = { displayName: 'Demo Athlete', initials: 'DA', ringName: 'Lefty', corner: 'none', cornerLabel: 'No corner chosen', programLabel: 'Fitness Program', coachName: 'Coach M.', coachInitials: 'CM', timeAtGym: 'New this month', photoAvailable: false, portraitPath: null, coachPortraitPath: null, coachPhotoAvailable: false };
interface Server { settings?: object; card?: object; read?: 'fails' | 'waiting'; write?: 'refused' | 'lost' | 'saved' | 'waiting'; alerts?: 'fails' | object }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look);
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${typeof init?.body === 'string' ? init.body : ''}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (/email|push/.test(url)) return server.alerts === 'fails' ? answer({}, 500) : server.alerts ? answer(server.alerts) : answer({}, 403);
    if ((init?.method ?? 'GET') === 'GET') {
      if (server.read === 'waiting') return new Promise(() => {});
      return server.read === 'fails' ? answer({}, 500) : answer({ settings: { ...SETTINGS, ...server.settings }, card: { ...CARD, ...server.card } });
    }
    if (server.write === 'waiting') return new Promise(() => {});
    if (server.write === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return server.write === 'refused' ? answer({ error: 'That cannot be done.' }, 409) : answer({ ok: true });
  }) as unknown as typeof fetch;
  const { container } = render(<ProfileSettings />);
  await settle();
  return container;
}
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };

/** Every word with the kind of part it stands in, every control and its state, and everything read out when it changes. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input')].map((one) => [
    one.tagName, one.getAttribute('type'), one.textContent, one.getAttribute('aria-pressed'), one.getAttribute('aria-disabled'), one.getAttribute('placeholder'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const named = [...box.querySelectorAll('[aria-label], [aria-labelledby], [role], [aria-live]')].map((one) => ['aria-label', 'aria-labelledby', 'role', 'aria-live'].map((what) => one.getAttribute(what)).join('|') + (one.getAttribute('aria-live') || one.getAttribute('role') === 'alert' ? one.textContent : ''));
  return { words, offers, named, asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('.thing') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

it.each([
  ['an athlete', {}, 'H2 Your program'],
  ['somebody with no athlete record, whose card has no program', { settings: { has_athlete_record: false }, card: { staffOwnCard: true } }, 'H2 Your sign-in'],
  ['a ring name the gym cleared', { settings: { nickname: null, nickname_locked: true } }, 'P Your ring name was cleared by the gym. Talk to your coach before setting a new one.'],
  ['a photo nobody has looked at', { settings: { photo_review_state: 'pending_review' } }, 'P Only you can see this until a coach or an administrator releases it.'],
  ['a photo taken down', { settings: { photo_review_state: 'blocked' } }, 'P This photo was taken down by the gym. Talk to your coach.'],
  ['a card on its way', { read: 'waiting' }, 'P Loading your card…'],
  ['a card that could not be read', { read: 'fails' }, 'SPAN Could not load your card.'],
  ['alerts that could not be read', { alerts: 'fails' }, 'H2 Email alerts'],
  ['an alert switch', { alerts: { ok: true, offered: true, switched_on: true, user_type: 'staff' } }, 'H2 Your sign-in'],
] as [string, Server, string][])('shows %s as the old look does', async (_who, server, says) => {
  expect((await bothWays(server)).words).toContain(says);
});

it.each([
  ['Red corner', 'saved', 'Saved.'], ['Red corner', 'refused', 'That change was not saved.'], ['Red corner', 'lost', 'That change was not saved.'], ['Red corner', 'waiting', 'Saving…'],
  ['Competitive Program', 'saved', 'Saved.'], ['Save ring name', 'refused', 'That cannot be done.'], ['Clear it', 'saved', 'Saved.'],
  ['Remove photo', 'saved', 'Removed.'], ['Remove photo', 'refused', 'That cannot be done.'], ['Remove photo', 'lost', 'That photo could not be removed.'],
  ['Sign out of every device', 'refused', 'That cannot be done.'], ['Sign out of every device', 'lost', 'Could not confirm the sign-out. Try again.'], ['Sign out of every device', 'waiting', 'Signing out…'],
] as const)('%s that is %s: the same request and the same answer', async (button, write, says) => {
  const seen = await bothWays({ write }, () => press(button));
  expect(seen.words.join('\n')).toContain(says);
  expect(seen.asked.filter((one) => !one.startsWith('GET'))).toHaveLength(1);
});

it('keeps the alert switch above "Your sign-in", at the gym-floor tap height', async () => {
  await open('new', { alerts: { ok: true, offered: true, switched_on: true, user_type: 'staff' } });
  const alerts = screen.getByRole('heading', { name: 'Email alerts' });
  expect(alerts.compareDocumentPosition(screen.getByRole('heading', { name: 'Your sign-in' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  for (const name of ['On', 'Off']) expect(screen.getByRole('button', { name }).className.split(' ')).toContain('pick');
  const sheet = readFileSync(join(__dirname, '../../components/ProfileLocker.module.css'), 'utf8');
  expect(Number(sheet.match(/\.pick \{[^}]*min-height: (\d+)px/)?.[1])).toBeGreaterThanOrEqual(55);
});

it('draws Retry as a button: the house sheet only draws the buttons that are one of a pair', async () => {
  const box = await open('new', { alerts: 'fails' });
  const retries = [...box.querySelectorAll('button')].filter((one) => one.textContent === 'Retry');
  expect(retries.length).toBeGreaterThan(0);
  expect(retries.every((one) => !one.hasAttribute('aria-pressed') && !one.classList.contains('btn'))).toBe(true);
  const sheet = readFileSync(join(__dirname, '../../components/ProfileLocker.module.css'), 'utf8');
  expect(sheet).toMatch(/\.pick\.pick:not\(\[aria-pressed\]\) \{ border: 3px solid [^}]*background: /);
});
