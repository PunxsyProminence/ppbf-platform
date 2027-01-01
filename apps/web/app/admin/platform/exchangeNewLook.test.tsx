/**
 * @jest-environment jsdom
 */

// OMEGA IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// questions and requests, in the same order. Two things differ, and each is held here by itself: what came of a press is
// said on the sheet it was pressed on and no longer at the head of the page, and every sheet that acts on the picked gym
// carries that gym's name.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { type PilotSessionRole, usePilotSession } from '@/components/usePilotSession';

import PlatformConsole from './page';

jest.mock('@/components/usePilotSession', () => ({ ...jest.requireActual('@/components/usePilotSession'), usePilotSession: jest.fn() }));

const LONG = 'The Greater Northeastern Highlands Golden Gloves Boxing and Wrestling Hall';
const GYMS = [
  { organization_id: 'one', organization_name: 'Test Gym', status: 'active' },
  { organization_id: 'two', organization_name: LONG, status: 'suspended' },
  { organization_id: 'three', organization_name: '', status: 'odd' },
];
const metric = (count: number | null) => ({ status: count === null ? 'insufficient_data' : 'available', count });
type Answer = 'saved' | 'refused' | 'lost' | 'waiting' | 'cleared' | 'held';
interface Server { gyms?: object[] | 'fails' | 'waiting'; summary?: 'fails' | 'lost' | 'waiting'; write?: Answer; role?: PilotSessionRole | null; by?: 'microsoft' | 'ppbf_local'; loading?: boolean }
let asked: string[] = [];
/** The answer to a write that was held back, when it comes. */
let land: (says: 'saved' | 'refused') => Promise<void>;
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  (usePilotSession as jest.Mock).mockReturnValue({ role: server.role === undefined ? 'platform_owner' : server.role, organizationId: 'org', authProvider: server.by ?? 'microsoft', accountId: 'a', mustChangePin: false, loading: server.loading ?? false });
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${init?.credentials} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const how = init?.method === 'POST' ? server.write ?? 'saved' : url.includes('/gym-summary') ? server.summary ?? 'read' : server.gyms ?? GYMS;
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'held') return new Promise((resolve) => { land = async (says) => { resolve(answer(says === 'saved' ? { ok: true } : { error: 'That cannot be done.' }, says === 'saved' ? 200 : 403)); await settle(); }; });
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'That cannot be done.' }, 403);
    if (how === 'read') return answer({ organization_id: new URLSearchParams(url.split('?')[1]).get('organization_id'), board: { activeAthletes: metric(0), trainingSessions30Days: metric(40), coachReviews30Days: metric(null) }, shadow_uses: metric(23), on_the_floor: metric(2) });
    return answer(typeof how === 'string' ? { ok: true, cleared: how === 'cleared' } : { organizations: how });
  }) as unknown as typeof fetch;
  const { container } = render(<PlatformConsole />);
  await settle();
  return container;
}
const pick = async (id: string) => { fireEvent.change(screen.getByLabelText('Choose A Gym'), { target: { value: id } }); await settle(); };
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const sheetOf = (heading: string) => screen.getByRole('heading', { name: heading }).closest('section') as HTMLElement;
const type = (heading: string, label: string | RegExp, value: string) => fireEvent.change(within(sheetOf(heading)).getByLabelText(label), { target: { value } });

/** Every word but the notice, every heading, control and tag, the question if one is asked, the notice, and every request. */
function told(box: HTMLElement) {
  const notice = box.querySelector('.alert');
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim() && !notice?.contains(walker.currentNode)) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('placeholder'), one.getAttribute('aria-busy'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
    [...((one as HTMLInputElement).labels ?? [])].map((label) => label.firstElementChild?.textContent).join(), /btn--danger/.test(one.className),
  ].join('|'));
  const asks = [...box.querySelectorAll('[role="alertdialog"]')].map((one) => `${one.getAttribute('aria-modal')} ${one.getAttribute('aria-label')} ${one.textContent}`);
  return { words, offers, asks, badges: [...box.querySelectorAll('.badge')].map((one) => one.textContent), notice: notice && `${notice.getAttribute('role')} ${notice.textContent}`, on: document.activeElement === document.body ? 'nothing' : document.activeElement?.textContent, asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect([look, box.querySelector('main > .room') !== null]).toEqual([look, look === 'new' && !server.loading && (server.role ?? 'platform_owner') === 'platform_owner' && server.role !== null && server.by !== 'ppbf_local']);
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => { window.localStorage.clear(); jest.useFakeTimers(); });
afterEach(() => { cleanup(); jest.useRealTimers(); });

const LIST = 'GET include /api/pilot/platform/organizations ';
const SUMMARY = 'GET include /api/pilot/platform/gym-summary?organization_id=one ';

/** Each account write: its sheet, what is filled in, its button, what the armed button says, and what is sent. */
const WRITES: [string, string, [string | RegExp, string][], string, string, string][] = [
  ['Add Staff Or A Gym Admin', 'invite', [['Email', 'pat@example.org'], ['Role', 'board']], 'Add To Gym', 'Press again: add pat@example.org as board to Test Gym', 'staff {"organization_id":"one","login_email":"pat@example.org","role":"board"}'],
  ['Organization Admin', 'promote', [[/^Account ID/, 'acc-1']], 'Promote To Organization Admin', 'Press again: make acc-1 admin of Test Gym', 'organizations/assign-admin {"account_id":"acc-1","organization_id":"one"}'],
  ['Organization Admin', 'transfer', [[/^Current admin/, 'acc-1'], [/^Incoming admin/, 'acc-2'], [/^Move the outgoing/, 'staff']], 'Transfer Admin Seat', 'Press again: hand Test Gym’s admin seat from acc-1 to acc-2; acc-1 becomes Staff', 'organizations/transfer-admin {"organization_id":"one","from_account_id":"acc-1","to_account_id":"acc-2","demote_role":"staff"}'],
  ['Account Status', 'disable', [['Account ID', 'acc-1']], 'Disable Account', 'Press again: disable acc-1 in Test Gym and any other gym they are in', 'users/status {"organization_id":"one","account_id":"acc-1","active_flag":false}'],
  ['Account Status', 'restore', [['Account ID', 'acc-1']], 'Restore Account', 'Press again: restore acc-1 in Test Gym', 'users/status {"organization_id":"one","account_id":"acc-1","active_flag":true}'],
  ['Gym Membership', 'on', [['Account ID', 'acc-1']], 'Set Role, Membership On', 'Press again: set acc-1 as Coach in Test Gym, membership on, and sign them out', 'organizations/memberships {"organization_id":"one","account_id":"acc-1","role":"coach","active_flag":true}'],
  ['Gym Membership', 'off', [['Account ID', 'acc-1']], 'Set Role, Membership Off', 'Press again: set acc-1 as Coach in Test Gym, membership off, and sign them out; if no other gym has them, they cannot sign in until it is switched back on', 'organizations/memberships {"organization_id":"one","account_id":"acc-1","role":"coach","active_flag":false}'],
  ['Master SHADOW Access', 'grant', [['Account ID', 'acc-1']], 'Grant Access', 'Press again: grant acc-1 SHADOW access in every gym', 'users/master-shadow-access {"account_id":"acc-1","granted":true}'],
  ['Master SHADOW Access', 'revoke', [['Account ID', 'acc-1']], 'Revoke Access', 'Press again: revoke acc-1’s SHADOW access in every gym', 'users/master-shadow-access {"account_id":"acc-1","granted":false}'],
  ['Reset Microsoft Sign-In', 'unbind', [['Account ID', 'acc-1']], 'Reset Microsoft Sign-In', 'Press again: if acc-1 has a Microsoft account linked, unlink it and sign them out on every device', 'users/microsoft-unbind {"account_id":"acc-1"}'],
];
const STANDINGS: [string, string, string][] = [
  ['Close This Gym', 'YES, CLOSE THIS GYM', 'inactive'], ['Put This Gym On Hold', 'YES, PUT IT ON HOLD', 'suspended'], ['Mark Not Open Yet', 'YES, MARK IT NOT OPEN YET', 'pending'],
];

it('lets in the platform owner signed in with Microsoft and nobody else, in both looks', async () => {
  const roles: (PilotSessionRole | null)[] = ['platform_owner', 'organization_admin', 'admin', 'coach', 'athlete', 'parent', 'board', 'volunteer', 'staff', null];
  for (const role of roles) for (const by of ['microsoft', 'ppbf_local'] as const) {
    const seen = await bothWays({ role, by });
    const inside = role === 'platform_owner' && by === 'microsoft';
    expect([role, by, seen.words.includes('H1 Omega'), seen.words.includes('H1 Platform Owner Access Required')]).toEqual([role, by, inside, !inside]);
    expect(seen.asked).toEqual(inside ? [LIST] : []);
  }
  expect((await bothWays({ role: null, loading: true })).words).toContain('H1 Loading...');
});

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['no gym picked yet', {}, '', 'P Choose a gym above and this desk will tell you where it stands.'],
    ['the gyms on their way', { gyms: 'waiting' }, '', 'OPTION Select a gym...'],
    ['gyms that could not be read', { gyms: 'fails' }, '', 'OPTION Select a gym...'],
    ['an open gym', {}, 'one', 'P Suppressed'],
    ['a gym on hold with a long name', {}, 'two', 'STRONG Put This Gym On Hold'],
    ['a gym with no name and a standing nobody knows', {}, 'three', 'SPAN unknown'],
    ['figures on their way', { summary: 'waiting' }, 'one', 'P Loading summary...'],
    ['figures that could not be read', { summary: 'fails' }, 'one', 'SPAN open'],
    ['figures that never came', { summary: 'lost' }, 'one', 'SPAN open'],
  ] as [string, Server, string, string][])('with %s', async (what, server, id, says) => {
    const seen = await bothWays(server, () => (id ? pick(id) : undefined));
    expect(seen.words).toContain(what.includes('long name') ? `STRONG ${LONG}` : says);
    expect(seen.asked).toEqual([LIST, ...(id ? [SUMMARY.replace('=one', `=${id}`)] : [])]);
  });

  it.each(WRITES)('on the sheet %s: %s, pressed once, refused, unanswered, on its way and saved', async (heading, _which, fields, button, armed, body) => {
    const fill = async () => { await pick('one'); fields.forEach(([label, value]) => type(heading, label, value)); };
    const sent = `POST include /api/pilot/platform/${body}`;
    const once = await bothWays({}, async () => { await fill(); await press(button); });
    expect(once.offers.join()).toContain(armed);
    expect(once.asked).toEqual([LIST, SUMMARY]);
    for (const [write, says] of [['refused', 'alert ▲That cannot be done.'], ['lost', 'alert ▲Failed to fetch'], ['saved', 'status ✓'], ['cleared', 'status ✓'], ['waiting', null]] as const) {
      const seen = await bothWays({ write }, async () => { await fill(); await press(button); await press(armed); });
      expect(seen.asked).toEqual([LIST, SUMMARY, sent]);
      if (says === null) expect(seen.offers.join()).toContain('Working...');
      else expect(seen.notice).toContain(says);
    }
    const blank = await bothWays({}, async () => { await pick('one'); await press(button); });
    expect(blank.notice).toMatch(/^alert ▲Enter /);
    expect(blank.asked).toEqual([LIST, SUMMARY]);
  });

  it.each(STANDINGS)('%s: asks first, sends nothing until yes, and says what came of it', async (button, yes, status) => {
    const sent = `POST include /api/pilot/platform/organizations/status {"organization_id":"two","status":"${status}"}`;
    const asks = await bothWays({}, async () => { await pick('two'); await press(button); });
    expect(asks.asks).toHaveLength(1);
    expect(asks.asks[0]).toContain(LONG);
    expect(asks.on).toBe('KEEP IT AS IT IS');
    expect(asks.asked).toHaveLength(2);
    const no = await bothWays({}, async () => { await pick('two'); await press(button); await press('KEEP IT AS IT IS'); });
    expect([no.asks, no.asked.length]).toEqual([[], 2]);
    for (const write of ['saved', 'refused', 'lost', 'waiting'] as const) {
      const seen = await bothWays({ write }, async () => { await pick('two'); await press(button); await press(yes); });
      expect(seen.asked.slice(2)).toEqual([sent]);
      expect(seen.asks).toHaveLength(write === 'saved' ? 0 : 1);
    }
  });

  it('opens a gym at one press, and the press names it', async () => {
    const seen = await bothWays({}, async () => { await pick('two'); await press(`Open ${LONG}`); });
    expect(seen.asked[2]).toBe('POST include /api/pilot/platform/organizations/status {"organization_id":"two","status":"active"}');
    expect(seen.notice).toBe(`status ✓${LONG} is open again. Everyone signs in as normal.`);
  });
});

describe('which gym it is', () => {
  const ON_THE_LINE = ['Add Staff Or A Gym Admin', 'Organization Admin', 'Close A Gym', 'Account Status', 'Gym Membership'];
  const EVERY_LINE = ['Master SHADOW Access', 'Reset Microsoft Sign-In'];
  const plates = () => [...ON_THE_LINE, ...EVERY_LINE].map((heading) => sheetOf(heading).getAttribute('data-gym'));

  it('is on the plate of every sheet that acts on it, in full, and on neither of the two that reach past it', async () => {
    const box = await open('new', {});
    expect(plates()).toEqual([null, null, null, null, null, null, null]);
    await pick('two');
    expect(plates()).toEqual([LONG, LONG, LONG, LONG, LONG, null, null]);
    expect(box.querySelector('.drops')?.getAttribute('data-gym')).toBe(LONG);
    await pick('one');
    expect(plates()).toEqual(['Test Gym', 'Test Gym', 'Test Gym', 'Test Gym', 'Test Gym', null, null]);
    // No name on file: its id, as the buttons say it.
    await pick('three');
    expect(plates().slice(0, 5)).toEqual(['three', 'three', 'three', 'three', 'three']);
    expect(screen.getByRole('button', { name: 'Open three' })).toBeTruthy();
    // Every sheet that sends something is one of these seven.
    for (const button of screen.getAllByRole('button')) expect([...ON_THE_LINE, ...EVERY_LINE]).toContain(within(button.closest('section') as HTMLElement).getByRole('heading', { level: 2 }).textContent);
  });

  it('is never another gym than the one a message is about', async () => {
    const box = await open('new', { write: 'refused' });
    await pick('one');
    type('Account Status', 'Account ID', 'acc-1');
    await press('Disable Account'); await press(/^Press again: disable/);
    expect(sheetOf('Account Status').contains(screen.getByRole('alert'))).toBe(true);
    await pick('two');
    expect(screen.getByRole('alert').textContent).toBe('▲Test GymThat cannot be done.');
    expect(screen.getByRole('alert').closest('[data-gym]')).toBeNull();
    expect(box.querySelectorAll('.alert')).toHaveLength(1);
  });

  it.each(['saved', 'refused'] as const)('is said over a message that comes when another gym is picked: %s', async (says) => {
    const box = await open('new', { write: 'held' });
    await pick('one');
    type('Add Staff Or A Gym Admin', 'Email', 'pat@example.org'); type('Add Staff Or A Gym Admin', 'Role', 'coach');
    await press('Add To Gym'); await press(/^Press again:/);
    await pick('two');
    await land(says);
    const message = screen.getByRole(says === 'saved' ? 'status' : 'alert');
    expect(message.parentElement).toBe(box.querySelector('main > .room'));
    expect(message.querySelector('.about')?.textContent).toBe('Test Gym');
    expect(message.textContent).toContain(says === 'saved' ? 'Test Gympat@example.org is now coach in this gym.' : 'Test GymThat cannot be done.');
    expect(message.textContent).not.toContain(LONG);
    // Back at the gym it was pressed for, it is on the sheet again, under the plate that names that gym.
    await pick('one');
    expect(sheetOf('Add Staff Or A Gym Admin').contains(screen.getByRole(says === 'saved' ? 'status' : 'alert'))).toBe(true);
    expect(box.querySelector('.about')).toBeNull();
  });

  it('is not put over what came of a press for every gym: that stays on its own sheet', async () => {
    const box = await open('new', { write: 'refused' });
    await pick('one');
    type('Master SHADOW Access', 'Account ID', 'acc-1');
    await press('Grant Access'); await press(/^Press again:/);
    await pick('two');
    expect(sheetOf('Master SHADOW Access').contains(screen.getByRole('alert'))).toBe(true);
    expect(box.querySelector('.about')).toBeNull();
  });

  it('is said with its ID wherever two gyms carry one name, and with its name alone where they do not', async () => {
    const TWINS = [{ organization_id: 'north', organization_name: 'Test Gym', status: 'active' }, { organization_id: 'south', organization_name: 'TEST  Gym ', status: 'active' }, { organization_id: 'one', organization_name: 'Other Gym', status: 'active' }];
    const box = await open('new', { gyms: TWINS, write: 'refused' });
    const choices = within(screen.getByLabelText('Choose A Gym')).getAllByRole('option').map((one) => one.textContent);
    expect(choices).toEqual(['Select a gym...', 'Test Gym (north) (active)', 'TEST  Gym  (south) (active)', 'Other Gym (active)']);
    await pick('north');
    expect(plates().slice(0, 5)).toEqual(Array(5).fill('Test Gym (north)'));
    expect(box.querySelector('.drops')?.getAttribute('data-gym')).toBe('Test Gym (north)');
    expect(screen.getByRole('button', { name: 'Open Test Gym (north)' })).toBeTruthy();
    type('Account Status', 'Account ID', 'acc-1');
    await press('Disable Account');
    expect(screen.getByRole('button', { name: 'Press again: disable acc-1 in Test Gym (north) and any other gym they are in' })).toBeTruthy();
    await press('Close This Gym');
    expect(within(screen.getByRole('alertdialog')).getByRole('heading').textContent).toBe('Close Test Gym (north)?');
    await press('YES, CLOSE THIS GYM');
    await pick('one');
    expect(box.querySelector('.about')?.textContent).toBe('Test Gym (north)');
    expect(plates().slice(0, 5)).toEqual(Array(5).fill('Other Gym'));
  });
});

describe('the drawing', () => {
  const css = readFileSync(path.join(__dirname, 'Exchange.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, on, says]) => ({ on: on.trim(), says }));

  it('keeps the plate, the question and the board right under the app\'s bar, and at the top once the bar has slid away', () => {
    const held = rules.filter((rule) => rule.says.includes('position: sticky'));
    expect(held.map((rule) => rule.on)).toEqual(['.line::before', '.slip.slip h3', '.board']);
    for (const rule of held) expect([rule.on, rule.says]).toEqual([rule.on, expect.stringMatching(/ top: (calc\()?var\(--bar-now, var\(--bar\)\)/)]);
  });

  it('gives a message at the head of the page the whole width, so no sheet moves for it', async () => {
    await open('new', { write: 'refused' });
    await pick('one');
    type('Account Status', 'Account ID', 'acc-1');
    await press('Disable Account'); await press(/^Press again:/);
    await pick('two');
    const across = rules.filter((rule) => rule.says.includes('grid-column: 1 / -1') && !rule.on.includes('::')).map((rule) => rule.on);
    expect(across.filter((on) => screen.getByRole('alert').matches(on))).toHaveLength(1);
  });

  it('breaks a name with no space in it', () => {
    for (const on of ['.stand', '.said.said', '.slip.slip h3', '.line::before']) expect([on, rules.some((rule) => rule.on === on && rule.says.includes('overflow-wrap: anywhere'))]).toEqual([on, true]);
  });
});

describe('what came of a press', () => {
  it.each(WRITES)('is said on the sheet it was pressed on: %s, %s', async (heading, _which, fields, button) => {
    const seen = jest.fn();
    Element.prototype.scrollIntoView = seen;
    try {
      const box = await open('new', { write: 'refused' });
      await pick('one');
      fields.forEach(([label, value]) => type(heading, label, value));
      await press(button);
      expect(box.querySelectorAll('[data-armed]')).toHaveLength(1);
      await press(/^Press again:/);
      expect(sheetOf(heading).contains(screen.getByRole('alert'))).toBe(true);
      expect(box.querySelectorAll('.alert')).toHaveLength(1);
      expect(seen).toHaveBeenCalledTimes(1);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('is said right after the question while it is still open, and outside it', async () => {
    await open('new', { write: 'refused' });
    await pick('one'); await press('Close This Gym'); await press('YES, CLOSE THIS GYM');
    screen.getByRole('button', { name: 'Put This Gym On Hold' }).focus();
    expect(screen.getByRole('alertdialog').nextElementSibling).toBe(screen.getByRole('alert'));
    // It was about that question, so it does not stand under another one.
    await press('Put This Gym On Hold');
    expect(screen.getByRole('alertdialog').textContent).toContain('Put Test Gym on hold?');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'KEEP IT AS IT IS' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is not wiped by a success from before it, and a success still leaves by itself', async () => {
    await open('new', { write: 'held' });
    await pick('one');
    type('Account Status', 'Account ID', 'acc-1');
    await press('Disable Account'); await press(/^Press again:/); await land('saved');
    expect(screen.getByRole('status').textContent).toContain('acc-1 is disabled in every gym they are in.');
    act(() => { jest.advanceTimersByTime(4000); });
    await press('Restore Account'); await press(/^Press again:/); await land('refused');
    act(() => { jest.advanceTimersByTime(60_000); });
    expect(screen.getByRole('alert').textContent).toBe('▲That cannot be done.');
    await press('Restore Account'); await press(/^Press again:/); await land('saved');
    act(() => { jest.advanceTimersByTime(4900); });
    expect(screen.getByRole('status').textContent).toContain('acc-1 is active again.');
    act(() => { jest.advanceTimersByTime(200); });
    expect(screen.queryByRole('status')).toBeNull();
  });
});

it('stands a word in a window as a word, and only a number as a number', async () => {
  const box = await open('new', {});
  await pick('one');
  const windows = [...box.querySelectorAll('.drop > p:last-child')].map((one) => `${one.className.split(' ')[0]} ${one.textContent}`);
  expect(windows).toEqual(['number 0', 'number 40', 'word Suppressed', 'number 23', 'word Could not be checked']);
});
