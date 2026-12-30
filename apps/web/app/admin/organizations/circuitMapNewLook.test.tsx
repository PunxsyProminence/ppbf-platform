/**
 * @jest-environment jsdom
 */

// ALL GYMS and GET YOUR GYM ONLINE IN BOTH LOOKS, through the pages themselves (issue #3131): one server, two drawings,
// the same words, controls, notices and requests, in the same order. What the new look adds is the gym's name on the
// board over the button that gives it an admin, and that is held here by itself.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { type PilotSessionRole, usePilotSession } from '@/components/usePilotSession';

import PlatformOverview from '../platform/overview/page';
import SetupWizard from './page';

jest.mock('@/components/usePilotSession', () => ({ ...jest.requireActual('@/components/usePilotSession'), usePilotSession: jest.fn() }));

const LONG = 'The Greater Northeastern Highlands Golden Gloves Boxing and Wrestling Hall';
const metric = (count: number | null, status = count === null ? 'insufficient_data' : 'available') => ({ status, count });
const gym = (organizationId: string, organizationName: string, more: object = {}) => ({
  organizationId, organizationName, status: 'active', board: { activeAthletes: metric(12), trainingSessions30Days: metric(40), coachReviews30Days: metric(null) }, shadowUses: metric(23), capabilityCount: 4, trackAssignmentCount: 0, ...more,
});
const GYMS = [
  gym('one', 'Test Gym'),
  gym('two', LONG, { status: 'suspended', board: { activeAthletes: metric(null), trainingSessions30Days: metric(null, 'unavailable') }, shadowUses: metric(4), capabilityCount: 0 }),
  gym('three', 'Third Gym', { status: 'inactive', board: null, shadowUses: null, capabilityCount: 0, error: 'Failed to load summary' }),
];
type Answer = 'saved' | 'refused' | 'lost' | 'waiting' | 'garbled' | 'held';
interface Server { gyms?: object[] | 'fails' | 'lost' | 'waiting'; list?: object[] | 'fails'; create?: Answer; staff?: Answer; role?: PilotSessionRole | null; by?: 'microsoft' | 'ppbf_local'; loading?: boolean }
let asked: string[] = [];
/** The answer to a write that was held back, when it comes. */
let land: (says: object) => Promise<void>;
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', Page: () => ReactNode, server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  (usePilotSession as jest.Mock).mockReturnValue({ role: server.role === undefined ? 'platform_owner' : server.role, organizationId: 'org', authProvider: server.by ?? 'microsoft', accountId: 'a', mustChangePin: false, loading: server.loading ?? false });
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${init?.credentials} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const how = url.endsWith('/overview') ? server.gyms ?? GYMS : init?.method !== 'POST' ? server.list ?? [{ organization_id: 'taken', organization_name: 'Taken Gym' }] : (url.endsWith('/staff') ? server.staff : server.create) ?? 'saved';
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'held') return new Promise((resolve) => { land = async (says) => { resolve(answer(says)); await settle(); }; });
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'That cannot be done.' }, 403);
    if (how === 'garbled') return Promise.resolve({ ok: false, status: 502, json: async () => { throw new Error('not json'); } });
    return answer(how === 'saved' ? { ok: true } : { ok: true, gyms: how, organizations: how });
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  return container;
}
const type = (placeholder: string, value: string) => fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const fill = (id = 'golden_boxing', name = 'Golden Boxing Studio') => { type('golden_boxing', id); type('Golden Boxing Studio', name); };
const first = async () => { fill(); await press('Create Gym & Continue'); await press(/^Press again: save/); };
const second = async () => { await first(); type('owner@goldenboxing.org', 'owner@golden.org'); await press('Add Gym Admin & Finish'); await press(/^Press again: make/); };

/** Every word, heading, control and notice, every row as a screen reader has it, where the focus is, and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim() && !walker.currentNode.parentElement?.closest('[data-sign]')) words.push(walker.currentNode.textContent.trim());
  const heads = [...box.querySelectorAll('h1, h2, h3')].map((one) => `${one.tagName} ${one.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('placeholder'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const marks = [...box.querySelectorAll('.badge, .stamp, .alert')].map((one) => one.textContent);
  const rows = screen.queryAllByRole('row').map((row) => [...within(row).queryAllByRole('columnheader'), ...within(row).queryAllByRole('cell')].map((cell) => cell.textContent));
  return { words, heads, offers, marks, rows, on: document.activeElement?.id, asked: [...asked] };
}
async function bothWays(Page: () => ReactNode, server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, Page, server);
    expect(box.querySelector('.map, .away') !== null).toBe(look === 'new' && !server.loading);
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => { window.localStorage.clear(); jest.useFakeTimers(); });
afterEach(() => { cleanup(); jest.useRealTimers(); });

describe.each([['All Gyms Overview', PlatformOverview], ['Get Your Gym Online', SetupWizard]] as const)('who gets into %s', (name, Page) => {
  it('is the platform owner signed in with Microsoft, and nobody else', async () => {
    const roles: (PilotSessionRole | null)[] = ['platform_owner', 'organization_admin', 'admin', 'coach', 'athlete', 'parent', 'board', 'volunteer', 'staff', null];
    for (const role of roles) for (const by of ['microsoft', 'ppbf_local'] as const) {
      const seen = await bothWays(Page, { role, by });
      const inside = role === 'platform_owner' && by === 'microsoft';
      expect([role, by, seen.heads[0]]).toEqual([role, by, `H1 ${inside ? name : 'Platform Owner Access Required'}`]);
      expect(seen.asked).toHaveLength(inside ? 1 : 0);
    }
  });
  it('is not settled while the session is on its way: nothing is asked for', async () => {
    const seen = await bothWays(Page, { loading: true, role: null });
    expect(seen.words).toContain('Loading...');
    expect(seen.asked).toEqual([]);
  });
});

describe('All Gyms Overview says what the old look does', () => {
  it.each([
    ['running, on hold and unread gyms', {}, 'Failed to load summary'],
    ['no gyms', { gyms: [] }, 'No gyms yet.'],
    ['the list on its way', { gyms: 'waiting' }, 'Loading...'],
    ['a list that failed', { gyms: 'fails' }, 'Failed to load gyms overview'],
    ['a list that never came', { gyms: 'lost' }, 'Failed to load gyms overview'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(PlatformOverview, server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual(['GET include /api/pilot/platform/overview ']);
    expect(seen.words.includes('No gyms yet.')).toBe(says === 'No gyms yet.');
  });

  it('gives each gym one row, its name first, and each figure its column\'s name', async () => {
    const seen = await bothWays(PlatformOverview, {});
    expect(seen.rows).toEqual([
      ['Gym', 'Status', 'Active Athletes', 'Sessions (30d)', 'Coach Reviews (30d)', 'SHADOW Uses (30d)', 'Marked In Record'],
      ['Test Gym', 'active', '12', '40', 'Suppressed', '23', '4'],
      [LONG, 'suspended', 'Suppressed', 'No data yet', 'No data yet', 'No data yet', '0'],
      ['Third Gym', 'inactive', '▲ Failed to load summary', '0'],
    ]);
    const [head, whole] = screen.getAllByRole('row');
    const names = within(head).getAllByRole('columnheader').map((one) => one.textContent);
    expect(within(whole).getAllByRole('cell').map((one) => one.getAttribute('data-label')).slice(2)).toEqual(names.slice(2));
  });

  it('puts tape over every figure that is a word, and over no number', async () => {
    const box = await open('new', PlatformOverview, {});
    const plates = [...box.querySelectorAll('.figure')];
    expect(plates).toHaveLength(12);
    for (const plate of plates) expect([plate.textContent, plate.className.includes('taped')]).toEqual([plate.textContent, !/^\d+$/.test(plate.textContent ?? '')]);
  });
});

describe('Get Your Gym Online says, offers and sends what the old look does', () => {
  const GET = 'GET include /api/pilot/platform/organizations ';
  const CREATE = 'POST include /api/pilot/platform/organizations {"organization_id":"golden_boxing","organization_name":"Golden Boxing Studio"}';
  const STAFF = 'POST include /api/pilot/platform/staff {"organization_id":"golden_boxing","login_email":"owner@golden.org","role":"organization_admin"}';

  it.each([
    ['as it opens', {}, () => {}, 'Step 1: Create Your Gym Profile', [GET]],
    ['with the gyms not read', { list: 'fails' }, () => fill('taken'), 'Create Gym & Continue', [GET]],
    ['with an id that is taken', {}, async () => { fill('taken'); await press('Create Gym & Continue'); }, '▲', [GET]],
    ['pressed once', {}, async () => { fill(); await press('Create Gym & Continue'); }, 'Press again: save Golden Boxing Studio (golden_boxing)', [GET]],
    ['with a gym on its way', { create: 'waiting' }, first, 'Creating...', [GET, CREATE]],
    ['with a gym refused', { create: 'refused' }, first, 'That cannot be done.', [GET, CREATE]],
    ['with a refusal that cannot be read', { create: 'garbled' }, first, 'Request failed: /api/pilot/platform/organizations', [GET, CREATE]],
    ['with no answer', { create: 'lost' }, first, 'Failed to fetch', [GET, CREATE]],
    ['with a gym made', {}, first, 'Gym "Golden Boxing Studio" created successfully!', [GET, CREATE]],
    ['with an admin refused', { staff: 'refused' }, second, 'That cannot be done.', [GET, CREATE, STAFF]],
    ['with no answer about the admin', { staff: 'lost' }, second, 'Failed to fetch', [GET, CREATE, STAFF]],
    ['with an admin on their way', { staff: 'waiting' }, second, 'Saving…', [GET, CREATE, STAFF]],
    ['finished', {}, second, 'Gym Setup Complete!', [GET, CREATE, STAFF]],
  ] as [string, Server, () => Promise<void> | void, string, string[]][])('%s', async (_what, server, then, says, sent) => {
    const seen = await bothWays(SetupWizard, server, then);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual(sent);
  });

  it('keeps the board bare until the server has the gym, then paints its name right over the button that acts on it', async () => {
    const box = await open('new', SetupWizard, {});
    const board = () => box.querySelector('[data-sign]');
    fill('golden_boxing', LONG);
    await press('Create Gym & Continue');
    expect(board()).toBeNull();
    await press(/^Press again: save/);
    expect(board()?.textContent).toBe(`${LONG} golden_boxing`);
    expect(board()?.nextElementSibling).toBe(screen.getByRole('button', { name: 'Add Gym Admin & Finish' }));
    type('owner@goldenboxing.org', 'owner@golden.org');
    await press('Add Gym Admin & Finish');
    expect(screen.getByRole('button', { name: `Press again: make owner@golden.org admin of ${LONG}` }).previousElementSibling).toBe(board());
  });

  it.each([
    ['as the server said it', { ok: true, organization_id: 'golden_boxing', organization_name: 'Golden Boxing Studio' }],
    ['as it was sent, where the answer has no id', { ok: true }],
  ])('holds the two fields still while the gym is on its way, and gives its admin to the gym that was made: %s', async (_what, answer) => {
    const field = (placeholder: string) => screen.getByPlaceholderText(placeholder) as HTMLInputElement;
    const seen = await bothWays(SetupWizard, { create: 'held' }, async () => {
      fill();
      expect([field('golden_boxing').readOnly, field('Golden Boxing Studio').readOnly]).toEqual([false, false]);
      await first();
      expect([field('golden_boxing').readOnly, field('Golden Boxing Studio').readOnly]).toEqual([true, true]);
      // Whatever gets into the fields all the same: 'one' is another gym, and it has an admin of its own.
      fill('one', 'Another Gym');
      await land(answer);
      type('owner@goldenboxing.org', 'owner@golden.org');
      await press('Add Gym Admin & Finish');
      expect(document.querySelector('[data-sign]')?.textContent ?? 'Golden Boxing Studio golden_boxing').toBe('Golden Boxing Studio golden_boxing');
      await press('Press again: make owner@golden.org admin of Golden Boxing Studio');
    });
    expect(seen.asked).toEqual([GET, CREATE, STAFF]);
    expect(seen.words).toContain('Gym Setup Complete!');
  });

  it('lets the two fields go again when the gym was refused', async () => {
    await bothWays(SetupWizard, { create: 'refused' }, async () => {
      await first();
      expect((screen.getByPlaceholderText('golden_boxing') as HTMLInputElement).readOnly).toBe(false);
    });
  });

  it('leaves the board bare when the gym was refused', async () => {
    const box = await open('new', SetupWizard, { create: 'refused' });
    await first();
    expect(box.querySelector('[data-sign]')).toBeNull();
    expect(box.querySelector('.bare')).not.toBeNull();
  });

  it('says aloud what came of a press, and brings it into sight once', async () => {
    const seen = jest.fn();
    Element.prototype.scrollIntoView = seen;
    try {
      await open('new', SetupWizard, { create: 'refused' });
      await first();
      expect(screen.getByRole('alert').textContent).toBe('▲ That cannot be done.');
      expect(seen).toHaveBeenCalledTimes(1);
      type('golden_boxing', 'other');
      expect(seen).toHaveBeenCalledTimes(1);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
});
