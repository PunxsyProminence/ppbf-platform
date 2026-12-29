/**
 * @jest-environment jsdom
 */

// FIRST TIME IN, IN BOTH LOOKS (issue #3131): /activate, /change-pin and /auth/link, through the pages themselves. One
// server, two drawings: the same words, fields, buttons, refusals, requests and ways on, in the same order. How each
// page works is held by its own page.test.tsx, which runs in the look everybody has; the old look runs them once more
// in page.oldLook.test.tsx beside it.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';

import ActivatePage from '@/app/activate/page';
import MagicLinkPage from '@/app/auth/link/page';
import ChangePinPage from '@/app/change-pin/page';
import { LOOK_KEY } from '@/components/look/looks';

const went: string[] = [];
const router = { push: (to: string) => went.push(`push ${to}`), replace: (to: string) => went.push(`replace ${to}`), refresh: () => went.push('refresh') };
let mockAddress = 'token=link-token';
jest.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/change-pin', useSearchParams: () => new URLSearchParams(mockAddress) }));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, className }: { children: ReactNode; href: string; className?: string }) => <a href={href} className={className}>{children}</a>,
}));

type Look = 'old' | 'new';
/** What the server says at each address: a status and a body, or nothing: it never came, or it is still out. */
type Says = [status: number, body: object] | 'lost' | 'waiting';
type Server = Record<string, Says>;
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(page: ReactNode, look: Look, server: Server) {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  went.length = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(JSON.stringify([init?.method, url, init?.credentials, init?.headers, init?.keepalive, init?.body ?? null]));
    const says = server[url.split('/').at(-1)!] ?? 'lost';
    if (says === 'waiting') return new Promise(() => {});
    if (says === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve({ ok: says[0] < 400, status: says[0], json: async () => says[1] });
  }) as unknown as typeof fetch;
  const { container } = render(page);
  await settle();
  return container;
}
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const fill = (id: string, value: string) => fireEvent.change(document.getElementById(id)!, { target: { value } });
const send = async () => { fireEvent.submit(document.querySelector('form')!); await settle(); };

/** Every word with the kind of part it stands in; every control with all that decides what it takes; what is announced; where the keyboard is. */
function told(box: HTMLElement) {
  const copy = box.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.window').forEach((one) => { expect(one.getAttribute('aria-hidden')).toBe('true'); expect(one.textContent).toBe(''); one.remove(); });
  const words: string[] = [];
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const ours = ['class', 'style', 'data-paper'];
  const controls = [...copy.querySelectorAll('form, label, a, button, input, [tabindex]')].map((one) => [one.tagName, ...[...one.attributes].filter(({ name }) => !ours.includes(name)).map(({ name, value }) => `${name}=${value}`).sort()].join(' '));
  const typed = [...box.querySelectorAll('input')].map((one) => [one.id, one.value, one.disabled]);
  const announced = [...copy.querySelectorAll('[role], [aria-live]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  return { words, controls, typed, announced, focus: document.activeElement?.id || document.activeElement?.tagName, asked: [...asked], went: [...went] };
}
async function bothWays(page: ReactNode, server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(page, look, server);
    await then();
    await settle();
    expect([...box.querySelectorAll('.window, .booth')]).toHaveLength(look === 'new' ? 2 : 0);
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => { mockAddress = 'token=link-token'; });
afterEach(() => { cleanup(); window.localStorage.clear(); jest.useRealTimers(); });

describe('/activate', () => {
  const code = () => fill('activation-code', 'abcd2345efgh');
  const pins = (one: string, two = one) => { fill('new-pin', one); fill('confirm-pin', two); };
  const toThePin = async () => { code(); await press('Continue'); };

  it.each([
    ['at rest', () => {}, 'BUTTON Continue'],
    ['with half a code', () => fill('activation-code', 'ab-12'), 'P 4'],
    ['with half a code sent by the Enter key', async () => { fill('activation-code', 'ab-12'); await send(); }, 'SPAN Your code is 12 characters. Check the slip and try again.'],
    ['at the PIN', toThePin, 'BUTTON Activate my account'],
    ['with two PINs that differ', async () => { await toThePin(); pins('482913', '48'); }, 'P  These do not match yet.'],
    ['with two PINs that differ, sent by the Enter key', async () => { await toThePin(); pins('482913', '482914'); await send(); }, 'SPAN The two PINs do not match.'],
    ['with a short PIN sent by the Enter key', async () => { await toThePin(); pins('4829'); await send(); }, 'SPAN Your PIN must be exactly 6 numbers.'],
    ['back at the code', async () => { await toThePin(); await press('Back to my code'); }, 'BUTTON Continue'],
  ])('is the same page %s, and nothing is sent', async (_what, then, says) => {
    const seen = await bothWays(<ActivatePage />, {}, then);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual([]);
  });

  it.each([
    ['let in', [200, { ok: true, account_id: 'ath-login', signed_in: true }], 'A Go to my dashboard', ['refresh']],
    ['set, but not signed in', [200, { ok: true, account_id: 'ath-login', signed_in: false }], 'A Go to sign in', []],
    ['set, and not told the ID', [200, { ok: true }], 'H2 You’re all set', []],
    ['told the PIN is too easy', [400, { error: 'That PIN is too easy to guess.', code: 'PIN_TRIVIALLY_GUESSABLE' }], 'SPAN That PIN is too easy to guess.', []],
    ['told the code is no good', [401, { error: 'That code is used.', code: 'UNAUTHORIZED' }], 'LABEL Activation code', []],
    ['refused without a word', [500, {}], 'SPAN We could not activate your account.', []],
    ['not answered', 'lost', 'SPAN Failed to fetch', []],
    ['still waiting', 'waiting', 'BUTTON Activating…', []],
  ] as [string, Says, string, string[]][])('is the same page when somebody is %s', async (_what, says, words, ways) => {
    const seen = await bothWays(<ActivatePage />, { activate: says }, async () => { await toThePin(); pins('482913'); await press('Activate my account'); });
    expect(seen.words).toContain(words);
    expect(seen.went).toEqual(ways);
    expect(seen.asked).toEqual([JSON.stringify(['POST', '/api/pilot/auth/activate', 'include', { 'Content-Type': 'application/json' }, null, JSON.stringify({ code: 'ABCD-2345-EFGH', pin: '482913' })])]);
  });
});

it('a refused activation is dark ink on a sheet of its own, not the wall\'s pale letters', async () => {
  await open(<ActivatePage />, 'new', {});
  fill('activation-code', 'ab-12');
  await send();
  expect(screen.getByRole('alert').hasAttribute('data-paper')).toBe(true);
});

describe('/change-pin', () => {
  const three = (now: string, next: string, again = next) => { fill('current-pin', now); fill('new-pin', next); fill('confirm-pin', again); };

  it.each([
    ['at rest', () => {}, 'BUTTON Save My PIN'],
    ['with a short new PIN', async () => { three('111111', '22'); await send(); }, 'P Your new PIN must be exactly 6 digits.'],
    ['with two new PINs that differ', async () => { three('111111', '222222', '333333'); await send(); }, 'P The two new PINs do not match.'],
    ['with the same PIN again', async () => { three('111111', '111111'); await send(); }, 'P Your new PIN must be different from the one you were given.'],
  ])('is the same page %s, and nothing is sent', async (_what, then, says) => {
    const seen = await bothWays(<ChangePinPage />, {}, then);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual([]);
  });

  it.each([
    ['refused', [400, { error: 'That PIN is too easy to guess.' }], 'P That PIN is too easy to guess.'],
    ['refused without a word', [500, {}], 'P Could not change your PIN'],
    ['not answered', 'lost', 'P Failed to fetch'],
    ['still waiting', 'waiting', 'BUTTON Saving…'],
  ] as [string, Says, string][])('is the same page when the new PIN is %s', async (_what, says, words) => {
    const seen = await bothWays(<ChangePinPage />, { 'change-pin': says }, async () => { three('111111', '222222'); await press('Save My PIN'); });
    expect(seen.words).toContain(words);
    expect(seen.asked).toEqual([JSON.stringify(['POST', '/api/pilot/auth/change-pin', 'include', { 'Content-Type': 'application/json' }, null, JSON.stringify({ current_pin: '111111', new_pin: '222222' })])]);
    expect(seen.went).toEqual([]);
  });

  it('says a saved PIN is saved, and goes to the sign-in page at the same moment', async () => {
    jest.useFakeTimers();
    const seen = await bothWays(<ChangePinPage />, { 'change-pin': [200, { ok: true }] }, async () => {
      three('111111', '222222');
      await press('Save My PIN');
      act(() => { jest.advanceTimersByTime(1799); });
      expect(went).toEqual([]);
      act(() => { jest.advanceTimersByTime(1); });
    });
    expect(seen.words).toEqual(['I ✓', 'SPAN PIN updated', 'H1 PIN updated', 'P Sign in again with your new PIN. Taking you to the sign-in page...']);
    expect(seen.went).toEqual(['push /login']);
  });

  it.each([
    ['done', [200, {}], null, ['replace /login']],
    ['refused', [500, {}], 'SPAN That did not sign you out. You are still signed in here.', []],
    ['not answered', 'lost', 'SPAN Could not confirm the sign-out. Try again.', []],
    ['still waiting', 'waiting', null, []],
  ] as [string, Says, string | null, string[]][])('is the same page when a Logout is %s', async (_what, says, words, ways) => {
    const seen = await bothWays(<ChangePinPage />, { logout: says }, () => press('Logout'));
    if (words) expect(seen.words).toContain(words);
    expect(seen.went).toEqual(ways);
    expect(seen.asked).toHaveLength(1);
  });
});

describe('/auth/link', () => {
  const parent: Says = [200, { authenticated: true, role: 'parent', auth_provider: 'microsoft' }];
  const offered: Server = { consume: [200, { ok: true, password_setup: 'offer' }], session: parent };
  const spent: Says = [401, { ok: false, reason: 'TOKEN_ALREADY_USED' }];

  it.each([
    ['a link that is being asked about', { consume: 'waiting' }, 'P Signing you in…', 1, []],
    ['a link that signs in', { consume: [200, { ok: true }], session: parent }, 'P Signing you in…', 2, ['replace /parent/dashboard']],
    ['a link that signs in and offers a password', offered, 'BUTTON Not Now', 2, []],
    ['a link that is too old', { consume: [401, { reason: 'TOKEN_EXPIRED' }] }, 'P That link has expired. Sign-in links last 15 minutes -- ask for a new one.', 1, []],
    ['too many tries', { consume: [429, { reason: 'RATE_LIMITED' }] }, 'P Too many attempts. Wait a few minutes and try again.', 1, []],
    ['a refusal nobody named', { consume: [500, {}] }, 'P That sign-in link did not work. Ask for a new one.', 1, []],
    ['a used link where somebody is signed in', { consume: spent, session: parent }, 'P Signing you in…', 2, ['replace /parent/dashboard']],
    ['a used link where nobody is', { consume: spent, session: [401, {}] }, 'P That link has already been used. Ask for a new one.', 2, []],
    ['a sign-in that could not be confirmed', { consume: [200, { ok: true, password_setup: 'offer' }], session: [500, {}] }, 'P Signed in, but the session could not be confirmed. Try the sign-in page.', 2, []],
    ['no answer', { consume: 'lost' }, 'P Could not reach the gym right now. Try that link again in a moment.', 1, []],
  ] as [string, Server, string, number, string[]][])('is the same page with %s', async (_what, server, words, times, ways) => {
    const seen = await bothWays(<MagicLinkPage />, server);
    expect(seen.words).toContain(words);
    expect(seen.asked).toHaveLength(times);
    expect(seen.asked[0]).toBe(JSON.stringify(['POST', '/api/pilot/auth/magic-link/consume', 'include', { 'Content-Type': 'application/json' }, null, JSON.stringify({ token: 'link-token' })]));
    expect(seen.went).toEqual(ways);
  });

  it('asks nothing of a link with its end cut off', async () => {
    mockAddress = '';
    const seen = await bothWays(<MagicLinkPage />, {});
    expect(seen.words).toContain('P That link is incomplete. Open it directly from the email.');
    expect(seen.asked).toEqual([]);
  });

  it.each([
    ['nothing typed', null, () => {}, 'P Type a password first.', 2],
    ['two that differ', null, () => { fill('link-password', 'three small quiet words'); fill('link-password-again', 'three'); }, 'P Those two don’t match. Type them again.', 2],
    ['one that is saved', [200, { ok: true }], undefined, 'P Password saved. Next time, sign in with your email and this password in any browser.', 3],
    ['one the server will not have', [400, { error: 'Password must be at least 10 characters', code: 'PASSWORD_TOO_SHORT' }], undefined, 'P Password must be at least 10 characters', 3],
    ['a link too old for it', [403, { code: 'PASSWORD_SETUP_LINK_REQUIRED' }], undefined, 'A Back To Sign In', 3],
    ['too many tries', [429, {}], undefined, 'P Too many tries. Wait a minute and try again.', 3],
    ['no answer', 'lost', undefined, 'P Could not save the password right now. You can skip this and try from a new link later.', 3],
    ['a save that is still out', 'waiting', undefined, 'BUTTON Save Password', 3],
  ] as [string, Says | null, (() => void) | undefined, string, number][])('is the same page for a password: %s', async (_what, says, type, words, times) => {
    const both = () => { fill('link-password', ' three small quiet words '); fill('link-password-again', ' three small quiet words '); };
    const seen = await bothWays(<MagicLinkPage />, { ...offered, ...(says ? { set: says } : {}) }, async () => { (type ?? both)(); await press('Save Password'); });
    expect(seen.words).toContain(words);
    expect(seen.asked).toHaveLength(times);
    if (times === 3) expect(seen.asked[2]).toBe(JSON.stringify(['POST', '/api/pilot/auth/password/set', 'include', { 'Content-Type': 'application/json' }, null, JSON.stringify({ password: ' three small quiet words ' })]));
  });

  it('Not Now goes where the link went, and sends nothing', async () => {
    const seen = await bothWays(<MagicLinkPage />, offered, () => press('Not Now'));
    expect(seen.went).toEqual(['replace /parent/dashboard']);
    expect(seen.asked).toHaveLength(2);
  });
});

describe('the window gives nothing away', () => {
  const window_ = () => document.querySelector('.window')!;
  const cuts = () => window_().querySelectorAll('.cut').length;

  it.each([1, 2, 3, 4, 5, 6])('two different PINs of %i digits cut the same key', async (length) => {
    const drawn: string[] = [];
    for (const pin of ['000000', '918273']) {
      await open(<ChangePinPage />, 'new', {});
      fill('new-pin', pin.slice(0, length));
      expect(cuts()).toBe(length);
      drawn.push(window_().outerHTML);
    }
    expect(drawn[0]).toBe(drawn[1]);
  });

  it('and is told nothing of the PIN somebody has now, nor of the second time they type the new one', async () => {
    await open(<ChangePinPage />, 'new', {});
    const before = window_().outerHTML;
    fill('current-pin', '918273');
    fill('confirm-pin', '918273');
    expect(window_().outerHTML).toBe(before);
  });

  it('nor of a code or a password', async () => {
    await open(<ActivatePage />, 'new', {});
    let before = window_().outerHTML;
    fill('activation-code', 'ABCD-2345-EFGH');
    expect(window_().outerHTML).toBe(before);
    await open(<MagicLinkPage />, 'new', { consume: [200, { ok: true, password_setup: 'offer' }], session: [200, { authenticated: true, role: 'parent', auth_provider: 'microsoft' }] });
    before = window_().outerHTML;
    fill('link-password', 'three small quiet words');
    expect(window_().outerHTML).toBe(before);
  });
});

describe('what the window shows is so', () => {
  const shut = () => document.querySelector('.window.shut') !== null;
  const tagged = () => document.querySelector('.ticket') !== null;
  const activated: Says = [200, { ok: true, account_id: 'ath-login', signed_in: true }];

  it('a key has its tag only when the account is set up', async () => {
    await open(<ActivatePage />, 'new', { activate: activated });
    fill('activation-code', 'ABCD-2345-EFGH');
    await press('Continue');
    fill('new-pin', '482913');
    fill('confirm-pin', '482913');
    expect(tagged()).toBe(false);
    await press('Activate my account');
    expect(tagged()).toBe(true);
    expect(document.querySelectorAll('.cut')).toHaveLength(6);
  });

  it('the shutter is down for a refused link and up for every other', async () => {
    await open(<MagicLinkPage />, 'new', { consume: 'waiting' });
    expect([shut(), tagged(), document.querySelectorAll('.key').length]).toEqual([false, false, 0]);
    await open(<MagicLinkPage />, 'new', { consume: 'lost' });
    expect([shut(), tagged()]).toEqual([true, false]);
    await open(<MagicLinkPage />, 'new', { consume: [200, { ok: true, password_setup: 'offer' }], session: [200, { authenticated: true, role: 'parent', auth_provider: 'microsoft' }] });
    expect([shut(), tagged()]).toEqual([false, true]);
  });
});

it('each page is whole as the server draws it, before any script has run', () => {
  window.localStorage.clear();
  const drawn = (page: ReactNode) => { const box = document.createElement('div'); box.innerHTML = renderToString(page); return box; };
  expect(drawn(<ActivatePage />).querySelector('#activation-code')).not.toBeNull();
  expect(drawn(<ChangePinPage />).querySelectorAll('input')).toHaveLength(3);
  expect(drawn(<MagicLinkPage />).textContent).toContain('Signing you in…');
});
