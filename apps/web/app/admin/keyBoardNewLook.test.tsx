/**
 * @jest-environment jsdom
 */

// THE KEY BOARD IN BOTH LOOKS, through its two pages, Activation Codes and Reset Athlete Sign-In (issue #3131): one
// server, two drawings, the same words, controls, notices and requests, in the same order. Both hand out a way to sign
// in, so what a code is shown in, and how often, is held here too.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import ActivationCodesPage from './activation-codes/page';
import ResetSignInPage from './pin/page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));
let mockRole = 'admin';
jest.mock('@/components/roleSession', () => ({ ...jest.requireActual('@/components/roleSession'), getRoleSessionSnapshot: () => ({ role: mockRole, expiresAt: 1 }) }));

const CODE = 'ABCD-1234-EFGH';
const NEXT = 'WXYZ-9876-MNPQ';
const codes = [
  { account_id: 'ring-1', athlete_id: 'a1', organization_id: 'o', issued_by_account_id: 'hidden-id', issued_by_name: 'Pat Lowe', created_at: '2026-08-01T00:00:00Z', expires_at: '2026-08-15T00:00:00Z', is_expired: false },
  { account_id: 'ring-2', athlete_id: null, organization_id: 'o', issued_by_account_id: 'hidden-id', created_at: '2026-07-01T00:00:00Z', expires_at: '2026-07-15T00:00:00Z', is_expired: true },
];
const athlete = (athlete_id: string, full_name: string, account_id: string | null, account_active: boolean | null, has_pin: boolean) => ({ athlete_id, full_name, account_id, account_active, has_pin, account_updated_at: null });
const athletes = [athlete('a1', 'Ace Example', 'ring-1', true, true), athlete('a2', 'Bo Example', 'ring-2', false, true), athlete('a3', 'Cruz Example', 'ring-3', true, false), athlete('a4', 'Dee Example', null, null, false)];

type Read = object[] | 'fails' | 'lost' | 'waiting';
type Write = 'saved' | 'no code' | 'no date' | 'refused' | 'unsaid' | 'lost' | 'waiting';
interface Server { list?: Read; again?: Read; write?: Write }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', Page: () => ReactNode, server: Server = {}) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  let wrote = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push([init?.method, url, init?.credentials, JSON.stringify(init?.headers), init?.body].join(' '));
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const ofCodes = url.endsWith('/activation-codes');
    if (init?.method === 'POST') {
      wrote += 1;
      const how = server.write ?? 'saved';
      if (how === 'waiting') return new Promise(() => {});
      if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (how === 'refused') return answer({ error: 'That cannot be done.' }, 403);
      if (how === 'unsaid') return answer({}, 500);
      if (how === 'no code') return answer({ ok: true });
      return answer({ ok: true, account_id: 'ring-9', activation_code: wrote === 1 ? CODE : NEXT, expires_at: how === 'no date' ? null : '2026-08-20T00:00:00Z' });
    }
    const rows = (wrote ? server.again : undefined) ?? server.list ?? (ofCodes ? codes : athletes);
    if (rows === 'waiting') return new Promise(() => {});
    if (rows === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (rows === 'fails') return answer({ error: 'The list is out of reach.' }, 500);
    return answer({ ok: true, [ofCodes ? 'codes' : 'items']: rows });
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  return container;
}
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const send = async (box: HTMLElement, nth = 0) => { fireEvent.submit(box.querySelectorAll('form')[nth]); await settle(); };

/** Every word with the kind of part it stands in, every control, every notice as it is announced, and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input')].map((one) => {
    const field = one as HTMLInputElement;
    return [one.tagName, field.type, one.id, one.textContent, ...['href', 'placeholder', 'min', 'max', 'title', 'aria-label'].map((name) => one.getAttribute(name)), field.value, field.disabled].join('|');
  });
  const notices = [...box.querySelectorAll('.badge, [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.getAttribute('aria-live')} ${one.textContent}`);
  return { words, offers, notices, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked] };
}
async function bothWays(Page: () => ReactNode, server: Server = {}, then: (box: HTMLElement) => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, Page, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new' && mockRole === 'admin');
    await then(box);
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toBe('admin,platform_owner');
  return seen[1];
}

beforeEach(() => { mockRole = 'admin'; window.localStorage.clear(); });
afterEach(cleanup);

const READS_CODES = 'GET /api/pilot/admin/activation-codes include  ';
const READS_ATHLETES = 'GET /api/pilot/admin/athlete-pin-directory include  ';
const JSON_SENT = '{"Content-Type":"application/json"}';

describe('Activation Codes says, offers and asks for what the old look does', () => {
  it.each([
    ['codes still out, and one run out', {}, 'SPAN Expired'],
    ['none out', { list: [] }, 'LI No outstanding activation codes for this organization.'],
    ['the list on its way', { list: 'waiting' }, 'P Loading activation codes...'],
    ['a list that failed', { list: 'fails' }, 'LI Outstanding activation codes could not be loaded, so this is not a list of what is still open.'],
    ['a list that never came', { list: 'lost' }, 'DIV Failed to fetch'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(ActivationCodesPage, server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual([READS_CODES]);
    expect(document.body.textContent).not.toContain('hidden-id');
  });

  const issue = async (box: HTMLElement) => { fill('Athlete Account ID', '  ring-9 '); fill('Expiration (Hours)', '48'); await send(box); };
  const sent = `POST /api/pilot/admin/activation-codes include ${JSON_SENT} {"account_id":"ring-9","ttl_hours":48}`;

  it('with a code issued', async () => {
    const seen = await bothWays(ActivationCodesPage, {}, issue);
    expect(seen.asked).toEqual([READS_CODES, sent, READS_CODES]);
    expect(seen.words).toEqual(expect.arrayContaining([`P ${CODE}`, 'P ▲ Copy or write down this code now. It is shown ONCE and cannot be recovered later.']));
    expect(seen.notices.at(-1)).toMatch(new RegExp(`^status polite .*${CODE}`));
  });

  it('with a code issued, and the list then lost', async () => {
    const seen = await bothWays(ActivationCodesPage, { again: 'fails' }, issue);
    expect(seen.words).toEqual(expect.arrayContaining([`P ${CODE}`, 'DIV The list is out of reach.']));
  });

  it.each([
    ['refused', 'That cannot be done.'], ['unsaid', 'Failed to issue activation code'], ['no code', 'Failed to issue activation code'], ['lost', 'Failed to fetch'],
  ] as const)('with an answer that is %s', async (write, says) => {
    const seen = await bothWays(ActivationCodesPage, { write }, issue);
    expect(seen.notices).toContain(`alert null ${says}`);
    expect(seen.asked).toEqual([READS_CODES, sent]);
  });

  it('while it is being issued: the button says so and cannot be pressed', async () => {
    const seen = await bothWays(ActivationCodesPage, { write: 'waiting' }, issue);
    expect(seen.offers.at(-1)).toMatch(/^BUTTON\|submit\|\|Issuing\.\.\.\|.*true$/);
  });

  it('with no account named', async () => {
    const seen = await bothWays(ActivationCodesPage, {}, send);
    expect(seen.notices).toContain('alert null Account ID is required.');
    expect(seen.asked).toEqual([READS_CODES]);
  });

  it.each([['copied', '✓ Copied'], ['not copied', 'Copy failed — select it by hand']])('with the code %s, and a new one after it', async (how, says) => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { if (how !== 'copied') throw new Error('no'); copied.push(text); } } });
    await bothWays(ActivationCodesPage, {}, async (box) => { await issue(box); await press('Copy code'); expect(screen.getByRole('button', { name: says })).toBeTruthy(); });
    expect(copied).toEqual(how === 'copied' ? [CODE, CODE] : []);
    const seen = await bothWays(ActivationCodesPage, {}, async (box) => { await issue(box); await press('Copy code'); await issue(box); });
    expect(seen.words).toContain(`P ${NEXT}`);
    expect(seen.words.join()).not.toContain(CODE);
    expect(seen.offers.some((one) => one.includes('|Copy code|'))).toBe(true);
  });
});

describe('Reset Athlete Sign-In says, offers and asks for what the old look does', () => {
  it.each([
    ['every way an athlete can stand', {}, 'SPAN No PIN'],
    ['nobody on it', { list: [] }, 'LI No athletes found in this organization.'],
    ['the list on its way', { list: 'waiting' }, 'P Loading athletes...'],
    ['a list that failed', { list: 'fails' }, 'LI The athlete list could not be loaded, so this is not a list of who is in this organization.'],
    ['a list that never came', { list: 'lost' }, 'P Failed to fetch'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(ResetSignInPage, server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual([READS_ATHLETES]);
  });

  const issue = async (box: HTMLElement) => { await press(/Bo Example/); await send(box, 1); };
  const sent = `POST /api/pilot/admin/accounts/pin-reset include ${JSON_SENT} {"account_id":"ring-2"}`;

  it.each(['saved', 'no date'] as const)('with a code issued (%s)', async (write) => {
    const seen = await bothWays(ResetSignInPage, { write }, issue);
    expect(seen.asked).toEqual([READS_ATHLETES, sent, READS_ATHLETES]);
    expect(seen.words).toEqual(expect.arrayContaining([`P ${CODE}`, 'P Write it down or hand it over now. It is shown once, it works once, and it cannot be read back from anywhere.']));
    expect(seen.notices.at(-1)).toMatch(new RegExp(`^status polite One-time code for Bo Example${CODE}`));
  });

  it('with a code put away: it is gone, and nothing is asked again', async () => {
    const seen = await bothWays(ResetSignInPage, {}, async (box) => { await issue(box); await press('Done — I have written it down'); });
    expect(document.documentElement.outerHTML).not.toContain(CODE);
    expect(seen.asked).toHaveLength(3);
  });

  it.each([
    ['refused', 'That cannot be done.'], ['unsaid', 'Could not issue an activation code'], ['lost', 'Failed to fetch'],
    ['no code', 'The code did not come back. This athlete is now deactivated and cannot sign in. Issue another code from Activation Codes before they next come to the gym.'],
  ] as const)('with an answer that is %s', async (write, says) => {
    const seen = await bothWays(ResetSignInPage, { write }, issue);
    expect(seen.notices).toContain(`alert null ▲${says}`);
    expect(seen.notices.some((one) => one.startsWith('status'))).toBe(false);
    expect(seen.asked).toEqual([READS_ATHLETES, sent]);
  });

  it('while it is being issued', async () => {
    const seen = await bothWays(ResetSignInPage, { write: 'waiting' }, issue);
    expect(seen.offers.at(-1)).toMatch(/^BUTTON\|submit\|\|Issuing\.\.\.\|.*true$/);
  });

  it('with an athlete who has no account: none is issued, and one can be made', async () => {
    const seen = await bothWays(ResetSignInPage, {}, issueToNobody);
    expect(seen.notices).toContain('alert null ▲This athlete does not have a linked account ID yet.');
    expect(seen.asked).toEqual([READS_ATHLETES]);
  });
  const issueToNobody = async (box: HTMLElement) => { await press(/Dee Example/); await send(box, 1); };

  const make = async (box: HTMLElement) => { await press(/Dee Example/); fill('New Account ID', ' ring-4 '); await send(box, 0); };
  const made = `POST /api/pilot/admin/athlete-accounts include ${JSON_SENT} {"account_id":"ring-4","athlete_id":"a4"}`;
  it('with an account made', async () => {
    const seen = await bothWays(ResetSignInPage, {}, make);
    expect(seen.words).toContain('P Athlete account created. Next step: Issue Activation Code.');
    expect(seen.asked).toEqual([READS_ATHLETES, made, READS_ATHLETES]);
  });
  it.each([['refused', 'That cannot be done.'], ['unsaid', 'Unable to create athlete account'], ['lost', 'Failed to fetch'], ['waiting', '']] as const)('with an account that is %s', async (write, says) => {
    const seen = await bothWays(ResetSignInPage, { write }, make);
    if (says) expect(seen.notices).toContain(`alert null ▲${says}`);
    expect(seen.offers.some((one) => one.includes('|Creating...|'))).toBe(write === 'waiting');
    expect(seen.asked).toEqual([READS_ATHLETES, made]);
  });
  it.each([
    ['nobody picked', { list: [] }, () => {}, 'Select an athlete first.'],
    ['no ID typed', {}, () => press(/Dee Example/), 'Account ID is required.'],
    ['an account there already', {}, () => { fill('New Account ID', 'ring-5'); }, 'This athlete already has a linked account. Use Issue Activation Code instead.'],
  ] as [string, Server, () => Promise<void> | void, string][])('with %s', async (_what, server, first, says) => {
    const seen = await bothWays(ResetSignInPage, server, async (box) => { await first(); await send(box, 0); });
    expect(seen.notices).toContain(`alert null ▲${says}`);
    expect(seen.asked).toEqual([READS_ATHLETES]);
  });
});

it.each([['Activation Codes', ActivationCodesPage, 'H1 Activation codes are managed per gym'], ['Reset Athlete Sign-In', ResetSignInPage, 'H1 Athlete PINs are managed per gym']] as const)('%s sends a platform owner to their own console', async (_what, Page, says) => {
  mockRole = 'platform_owner';
  const seen = await bothWays(Page);
  expect(seen.words).toContain(says);
  expect(seen.asked).toEqual([]);
});

describe('the board', () => {
  it.each([['Activation Codes', ActivationCodesPage], ['Reset Athlete Sign-In', ResetSignInPage]] as const)('%s shows a code in one place: as words on the fob, in no attribute, address, store or log', async (_what, Page) => {
    const logs = (['log', 'info', 'warn', 'error'] as const).map((how) => jest.spyOn(console, how).mockImplementation(() => {}));
    const box = await open('new', Page);
    if (Page === ActivationCodesPage) fill('Athlete Account ID', 'ring-9');
    await send(box, Page === ActivationCodesPage ? 0 : 1);
    expect(document.documentElement.outerHTML.split(CODE)).toHaveLength(2);
    expect(screen.getByText(CODE).className).toContain('code');
    expect(`${window.location.href} ${document.title} ${JSON.stringify({ ...window.localStorage })} ${JSON.stringify({ ...window.sessionStorage })}`).not.toContain(CODE);
    for (const log of logs) { expect(JSON.stringify(log.mock.calls)).not.toContain(CODE); log.mockRestore(); }
  });

  it('hangs a whole key for a code still out, and a snapped one for a code run out', async () => {
    const box = await open('new', ActivationCodesPage);
    expect([...box.querySelectorAll('main li')].map((one) => [one.className, one.querySelector('.badge')?.textContent])).toEqual([['tied cut', '✓Pending Redemption'], ['tied snapped', '▲Expired']]);
  });

  it('hangs each athlete\'s key by how they stand, and says which one is picked', async () => {
    const box = await open('new', ResetSignInPage);
    const plates = () => [...box.querySelectorAll('main li > button')].map((one) => [one.className, one.querySelector('.badge')?.textContent, one.getAttribute('aria-pressed')].join(' '));
    expect(plates()).toEqual(['plate cut ✓Active true', 'plate taped ▲Inactive false', 'plate uncut ▲No PIN false', 'plate bare ▲No account false']);
    await press(/Cruz Example/);
    expect(plates().map((one) => one.endsWith('true'))).toEqual([false, false, true, false]);
  });

  it('keeps the code of a reset one press to pick up whole', async () => {
    const box = await open('new', ResetSignInPage);
    await send(box, 1);
    expect(screen.getByText(CODE).className).toContain('select-all');
  });
});
