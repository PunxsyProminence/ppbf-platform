/**
 * @jest-environment jsdom
 */

// THE OFFICE HOME IN BOTH LOOKS, through the page itself (issue #3131). The new look is a drawing: the same reads, the
// same words, the same presses. So the page is drawn both ways from one server, and whatever the old one says or
// offers the new one must too. What the new one says of its own is listed in OWN.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import AdminCapabilitiesPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { readonly children: ReactNode }) => children }));
jest.mock('@/components/RevenueFundingCenter', () => ({ __esModule: true, default: () => <p>the funding center</p> }));
jest.mock('@/components/ShadowChatButton', () => ({ __esModule: true, default: () => <button type="button">Open SHADOW Chat</button> }));
let role = 'organization_admin';
jest.mock('@/components/usePilotSession', () => ({
  ...jest.requireActual('@/components/usePilotSession'),
  usePilotSession: () => ({ role, organizationId: 'org-1', authProvider: 'microsoft', accountId: 'me', mustChangePin: false, loading: false }),
}));

type Look = 'old' | 'new';
type Server = { registry?: object[] | 'fails' | 'waiting'; marks?: Record<string, boolean> | 'fails' | 'waiting'; save?: 'refused' | 'lost' };
const LONG = 'Wilhelmina Featherstonehaugh-Nakamura-Vanderwoude Memorial Programme';
const row = (id: number, over: object = {}) => ({
  id, capabilityId: `CAP-10${id}`, name: `Thing ${id}`, group: 'Core Platform', status: 'ACTIVE', visibility: 'Role-Bound', owner: 'Operations', assignedRoles: ['Admin'],
  description: `What thing ${id} does.`, dependencies: '', notes: '', reviewNeeded: false, createdAt: '2026-12-01T12:00:00Z', updatedAt: `2026-12-0${id}T12:00:00Z`, ...over,
});
const FULL = [
  row(1),
  row(2, { name: LONG, status: 'DRAFT', assignedRoles: ['Coach', 'Parent / Guardian'], dependencies: 'Needs a printer', notes: 'Ask the board', visibility: 'Internal', owner: 'Board Office' }),
  row(3, { status: 'BLOCKED', assignedRoles: [], group: 'Safety & Compliance' }),
  row(4, { status: 'ARCHIVED', assignedRoles: ['Safety'] }),
];
const GOOD: Server = { registry: FULL, marks: { 'CAP-101': true } };
const TABS = ['Overview', 'Capability Library', 'Assignment Board', 'Capability Builder', 'Revenue & Funding Center'];

let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); });

async function open(look: Look, server: Server = GOOD) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${path} ${String(init?.body ?? '').replace(/"(updatedAt|createdAt)":"[^"]*"/g, '')}`);
    const answer = (body: object, ok = true) => Promise.resolve({ ok, status: ok ? 200 : 403, json: async () => body });
    if (init?.method === 'POST') {
      if (server.save === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      return server.save === 'refused' ? answer({ error: 'Forbidden: role not allowed' }, false) : answer({ ok: true });
    }
    const said = path.includes('gym-capabilities') ? server.marks : server.registry;
    if (said === 'waiting') return new Promise(() => {});
    if (said === 'fails') return answer({ error: 'Forbidden: role not allowed' }, false);
    return answer(path.includes('gym-capabilities') ? { capabilityAccess: said } : { stored: true, capabilities: said });
  }) as unknown as typeof fetch;
  render(<AdminCapabilitiesPage />);
  await settle();
  // The desk opens with this session's changes unfolded; the old page is asked to show them too.
  const show = screen.queryByRole('button', { name: 'Show what changed this session' });
  if (show) fireEvent.click(show);
}
const press = async (name: string | RegExp, at = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[at]); await settle(); };

/** Every line of words on the page, each once. A sentence in pieces is one line: it is read off its own element. */
function words() {
  const lines = new Set<string>();
  document.body.querySelectorAll('*').forEach((node) => {
    if ([...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim())) lines.add((node.textContent ?? '').replace(/\s+/g, ' ').trim());
  });
  return lines;
}
/** Every control, by name, state and value. The library draws each row twice in the old look, so each is said once. */
function controls() {
  const all = new Set<string>();
  document.body.querySelectorAll<HTMLElement>('button, a, input, select, textarea').forEach((node) => {
    const label = node.getAttribute('aria-labelledby');
    const name = node.getAttribute('aria-label') ?? (label ? document.getElementById(label)?.textContent : null) ?? (node.id ? document.querySelector(`label[for="${node.id}"]`)?.textContent : null) ?? node.getAttribute('placeholder') ?? node.textContent;
    const box = node as HTMLInputElement;
    all.add([node.tagName, name?.trim(), node.getAttribute('href') ?? '', box.disabled ? 'off' : 'on', node.tagName === 'BUTTON' ? '' : box.value, box.checked ?? '', node.getAttribute('aria-current') ?? ''].join('|'));
  });
  return [...all].sort();
}
/** What the desk adds: the word on the open pile, the counts on the piles, and a dash for a number nobody has read. */
const OWN = /^(Open|Could not be read|—|\d+ (active|on file|with no role|in draft))$/;

async function sameInBoth(server: Server, steps: () => Promise<void>, unread = false) {
  await open('old', server);
  await steps();
  const [oldWords, oldControls, oldAsked] = [words(), controls(), [...asked]];
  await open('new', server);
  await steps();
  const newWords = words();
  const missing = [...oldWords].filter((line) => !newWords.has(line));
  // A number off the template, before the registry is read, is the one thing the desk does not repeat.
  expect(missing.filter((line) => !(unread && /^\d+$/.test(line)))).toEqual([]);
  expect([...newWords].filter((line) => !oldWords.has(line) && !OWN.test(line))).toEqual([]);
  expect(controls()).toEqual(oldControls);
  expect(asked).toEqual(oldAsked);
}

beforeEach(() => { role = 'organization_admin'; jest.useFakeTimers({ now: Date.parse('2026-12-28T17:00:00Z'), doNotFake: ['queueMicrotask'] }); });
afterEach(() => { cleanup(); jest.useRealTimers(); window.localStorage.clear(); });

describe.each(TABS)('%s says and offers the same in both looks', (tab) => {
  it.each<[string, Server]>([
    ['with a full record', GOOD],
    ['with an empty record', { registry: [], marks: {} }],
    ['with everything archived', { registry: [row(4, { status: 'ARCHIVED' })], marks: {} }],
    ['while both reads are out', { registry: 'waiting', marks: 'waiting' }],
    ['when both reads are refused', { registry: 'fails', marks: 'fails' }],
    ['when only the marks are refused', { registry: FULL, marks: 'fails' }],
  ])('%s', async (_, server) => {
    await sameInBoth(server, () => press(tab), typeof server.registry === 'string');
  });
});

describe('the desk', () => {
  const pile = (name: string) => screen.getByRole('button', { name });

  it('names each pile, says what is on it, and marks the open one', async () => {
    await open('new');
    expect(TABS.map((tab) => document.getElementById(pile(tab).getAttribute('aria-describedby') ?? '')?.textContent ?? '')).toEqual(['1 active', '4 on file', '1 with no role', '1 in draft', '']);
    expect(pile('Overview').getAttribute('aria-current')).toBe('true');
    await press('Assignment Board');
    expect(pile('Overview').getAttribute('aria-current')).toBeNull();
    expect(pile('Assignment Board')).toHaveProperty('textContent', 'Assignment Board1 with no roleOpen');
  });

  it.each(['waiting', 'fails'] as const)('gives no number for a record that is %s', async (registry) => {
    await open('new', { registry, marks: {} });
    const piles = screen.getByRole('region', { name: 'Capability room sections' });
    expect(piles.textContent).not.toMatch(/\d/);
    expect(within(piles).queryByText('Could not be read') === null).toBe(registry === 'waiting');
    for (const label of ['TOTAL CAPABILITIES', 'ACTIVE', 'DRAFT', 'ASSIGNED', 'UNASSIGNED', 'ARCHIVED', 'Nobody Assigned', 'Waiting On Review', 'Still In Draft', 'Public']) {
      expect(screen.getByText(label).nextElementSibling?.textContent).toBe('—');
    }
  });

  it('shows this session from the start, and folds it away', async () => {
    await open('new');
    expect(screen.getByText('Nothing logged yet')).toBeTruthy();
    await press('Hide what changed this session');
    expect(screen.queryByText('Nothing logged yet')).toBeNull();
    await press('Show what changed this session');
    expect(screen.getByText('Nothing logged yet')).toBeTruthy();
  });

  it('draws a switch as on only where the record says so, and calls the board a record', async () => {
    await open('new');
    const levers = [...document.querySelectorAll<HTMLElement>('[data-on]')].map((one) => one.textContent);
    expect(levers).toEqual(['On', 'Marked']);
    expect(screen.getByText('Record Only')).toBeTruthy();
    await open('new', { registry: FULL, marks: 'waiting' });
    expect([...document.querySelectorAll<HTMLElement>('[data-on]')].map((one) => one.textContent)).toEqual(['On']);
  });
});

describe('the same presses', () => {
  it('flips both kinds of switch and saves the same record', async () => {
    await sameInBoth(GOOD, async () => { await press('Off'); await press('Not Marked'); await press('Show what still needs wiring'); });
    expect(asked.filter((one) => one.startsWith('POST'))).toHaveLength(2);
  });

  it.each(['refused', 'lost'] as const)('says the same when a save is %s', async (save) => {
    await sameInBoth({ ...GOOD, save }, () => press('Off'));
    expect(screen.getByRole('alert').textContent).toMatch(save === 'lost' ? /may or may not have been stored/ : /will be lost on reload/);
  });

  it('gives the platform owner the same notice, and asks for nothing', async () => {
    role = 'platform_owner';
    await sameInBoth(GOOD, async () => {});
    expect(asked).toEqual([]);
    expect(screen.getByRole('heading', { name: 'Capabilities are set per gym' })).toBeTruthy();
  });
});
