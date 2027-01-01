/**
 * @jest-environment jsdom
 */

// SESSION PLANS IN BOTH LOOKS, through the page itself with its class picker, its editor and its finished sessions
// (issue #3131): one server, two drawings, the same words, controls, notices, questions and requests, in the same order.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CoachSessionScriptsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));
const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({ ...jest.requireActual('next/navigation'), useRouter: () => mockRouter }));

const plan = (script_id: string, name: string, more: object = {}) => ({
  script_id, name, discipline: 'boxing', theme: 'Hands home', phase: 'sharpening', day_of_week: 'friday', total_minutes: 60, contact_structure: 'split_non_contact_then_contact',
  block_contact_levels: ['none', 'light_technical'], authoring_state: 'in_use', version: 2, updated_at: '2026-10-01T12:00:00.000Z', ...more,
});
const block = (block_order: number, block_label: string, more: object = {}) => ({
  block_id: `b${block_order}`, block_order, start_offset_min: block_order * 10, end_offset_min: block_order * 10 + 10, block_label, what_to_say: null, what_to_explain: null, what_to_watch: null, what_to_fix: null,
  block_kind: 'arrival', drill_id: null, scale_level: null, contact_level: 'none', ...more,
});
const PLANS = [plan('p1', 'Friday sparring'), plan('p2', 'Tuesday technical', { authoring_state: 'draft', theme: ' ', total_minutes: null }), plan('p3', 'Put away', { authoring_state: 'retired' })];
const FULL = {
  reset_protocol: 'Hands down, feet still.', coach_priorities: 'The room, then the lesson.',
  blocks: [block(0, 'Arrival and wraps'), block(1, 'Slip and answer', { block_kind: 'drill_round', scale_level: 'B', drill_withdrawn: true, what_to_say: 'Eyes on the chest.', what_to_fix: 'Chin down.' })],
  renderings: [{ rendering_id: 'r1', format: 'cheat_sheet', generated_from_blocks: true, audience_note: 'Assistants', body: 'One page.' }],
};
const DELIVERED = [
  { run_id: 'u1', script_id: 'p0', script_version: 1, delivered_on: '2026-09-18', run_state: 'completed', blocks_completed: 1, athletes_present: null, reset_protocol_used: true, deviation_note: 'Cut a round', what_worked: 'Slip line', what_did_not: 'Late start' },
  { run_id: 'u2', script_id: null, script_version: 1, delivered_on: '2026-09-11', run_state: null, blocks_completed: null, athletes_present: null, reset_protocol_used: false, deviation_note: null, what_worked: null, what_did_not: null },
];
const ENDED = [{
  run_id: 'f1', script_id: 'p1', script_version: 1, script_name: 'Friday sparring', class_title: null, contact_level_reached: null, contact_structure: null, block_contact_levels: null, run_state: 'abandoned', started_at: '2026-09-18T21:00:00.000Z',
  ended_at: '2026-09-18T22:00:00.000Z', athletes_present: 1, blocks_completed: null, deviation_note: null, what_worked: null, what_did_not: null, delivered_by_name: 'Coach M.', delivered_by_me: false, present: [{ athlete_id: 'a1', full_name: 'Ana Boxer' }],
}];
const HELD = [{ class_id: 'c1', title: 'Youth boxing', start_at: '2026-10-01T21:00:00.000Z', end_at: '2026-10-01T22:00:00.000Z', held_by_other_session: true }];

type Read = object | 'fails' | 'waiting';
interface Server { plans?: Read; open?: Read; live?: Read; delivered?: Read; ended?: Read; classes?: Read; write?: Read | 'lost' | 'refused' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockRouter.push.mockClear();
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const read = (what: Read) => (what === 'waiting' ? new Promise(() => {}) : what === 'fails' ? answer({}, 500) : answer(what as object));
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    if (init?.method === 'PATCH' || init?.method === 'POST' || init?.method === 'PUT') {
      if (server.write === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      return server.write === 'refused' ? answer({ error: 'SESSION_SCRIPT_CHANGED' }, 409) : read((server.write as Read) ?? {});
    }
    if (url.includes('classes=today')) return read(server.classes ?? { classes: HELD });
    if (url.includes('finished=true')) return read(server.ended ?? { runs: ENDED });
    if (url.includes('/runs?script_id=')) return read(server.delivered ?? { runs: DELIVERED });
    if (url.includes('/session-scripts/runs')) return read(server.live ?? { run: null });
    const id = /script_id=(\w+)/.exec(url)?.[1];
    if (id) return read(server.open ?? { script: { ...(PLANS.find((one) => one.script_id === id) ?? plan(id, 'As it was')), ...FULL } });
    return read(server.plans ?? { scripts: PLANS });
  }) as unknown as typeof fetch;
  const { container } = render(<CoachSessionScriptsPage />);
  await settle();
  return container;
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const showPlan = (nth = 0) => press('Open plan', nth);

/** Every word with the kind of part it stands in, every control, every list, every notice and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, summary')].map((one) => [
    one.tagName, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('type'), (one as HTMLInputElement).value, (one as HTMLInputElement).checked, (one as HTMLInputElement).disabled, one.getAttribute('aria-disabled'),
  ].join('|'));
  const named = [...box.querySelectorAll('main, section, nav, ol, ul, details')].map((one) => [one.tagName, one.getAttribute('aria-label'), one.getAttribute('aria-labelledby'), one.closest('[data-surface]')?.getAttribute('data-surface')].join('|'));
  const notices = [...box.querySelectorAll('.badge, .plaque, [role="alert"], [role="status"], [aria-live]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  return { words, offers, named, notices, asked: [...asked], on: document.activeElement?.textContent, left: mockRouter.push.mock.calls.map(([to]) => String(to)) };
}
async function bothWays(server: Server, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > #stand') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['three plans, a class somebody else is running, and a session that ended', {}, 'H3 Friday sparring'],
    ['everything on its way', { plans: 'waiting', live: 'waiting', ended: 'waiting', classes: 'waiting' }, 'P Loading...'],
    ['nothing that could be read', { plans: 'fails', live: 'fails', ended: 'fails' }, 'P This is a failure to load, not an empty set of scripts.'],
    ['classes that could not be read', { classes: 'fails' }, "P Today's classes could not be loaded, so this session starts without a class."],
    ['no plans, no classes and nothing ended', { plans: { scripts: [] }, classes: { classes: [] }, ended: { runs: [] } }, 'P No session plans in the list.'],
    ['a class running', { live: { run: { run_id: 'u9', run_state: 'live' } } }, 'H2 A class is running'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    expect((await bothWays(server)).words).toContain(says);
  });

  it.each([
    ['every block and what was delivered', {}, 'SPAN withdrawn'],
    ['on its way', { open: 'waiting', delivered: 'waiting' }, 'P Loading the plan...'],
    ['that could not be read', { open: 'fails', delivered: 'fails' }, 'P That session plan could not be opened.'],
    ['with no blocks, never delivered', { open: { script: { ...PLANS[0], ...FULL, blocks: [], renderings: [], reset_protocol: '', coach_priorities: '' } }, delivered: { runs: [] } }, 'P This plan has no blocks yet. It cannot be delivered live until it has blocks.'],
  ] as [string, Server, string][])('with a plan open: %s', async (_what, server, says) => {
    const seen = await bothWays(server, () => showPlan());
    expect(seen.words).toContain(says);
    // The keyboard is on the plan that was opened.
    expect(seen.on).toBe(server.open === undefined || typeof server.open === 'object' ? 'Friday sparring' : 'Session plan');
  });

  it('with a draft open, a retired plan open, and the version that was delivered open', async () => {
    expect((await bothWays({}, () => showPlan(1))).offers.join()).toContain('BUTTON|Mark reviewed|');
    expect((await bothWays({}, () => showPlan(2))).offers.join()).toContain('BUTTON|Bring this plan back|');
    const past = await bothWays({}, async () => { await showPlan(); await press(/^Open plan version 1, as delivered/); });
    expect(past.words).toContain('P Version 2, as it was delivered. Read only: start, schedule or edit a plan from the list above.');
    expect(past.offers.join()).not.toContain('Start live delivery');
  });

  it('with retired plans asked for', async () => {
    const seen = await bothWays({}, () => press('Show retired plans'));
    expect(seen.asked.at(-1)).toContain('include_retired=true');
    expect(seen.offers.join()).toContain('Hide retired plans');
  });

  it('with a plan being changed: the start put away, every other plan held, and what was typed', async () => {
    const seen = await bothWays({}, async () => { await showPlan(); await press('Edit minutes and titles'); fireEvent.change(screen.getByLabelText('Plan name'), { target: { value: 'Friday, again' } }); });
    expect(seen.offers.join()).toContain('Friday, again');
    expect(seen.offers.join()).not.toContain('Start live delivery');
    expect(seen.offers.filter((one) => one.startsWith('BUTTON|Open plan|')).every((one) => one.includes('|true|'))).toBe(true);
  });

  it.each([
    ['done', {}, 'status Friday sparring is retired. It is kept, and is left out of the list unless retired plans are shown.'],
    ['refused', { write: 'refused' }, 'alert This plan was saved after you opened it, so it was not changed. Open the plan again to see how it stands, then try again.'],
    ['lost', { write: 'lost' }, 'alert No answer arrived, so it is not known whether the plan was changed. Reload the list to see which.'],
  ] as [string, Server, string][])('with a plan retired: asked first, then %s', async (_what, server, says) => {
    const asks = await bothWays(server, async () => { await showPlan(); await press('Retire this plan'); });
    expect(asks.words).toContain('P Retire this plan? It leaves the plan list. It is kept, and you can bring it back.');
    expect(asks.asked.some((one) => one.startsWith('PATCH'))).toBe(false);
    const seen = await bothWays(server, async () => { await showPlan(); await press('Retire this plan'); await press('Yes, retire it'); });
    expect(seen.notices).toContain(says);
    expect(seen.asked.filter((one) => one.startsWith('PATCH'))).toHaveLength(1);
  });

  it('with a session started, and one that was refused', async () => {
    const start = async (name: string) => { await showPlan(); fireEvent.click(screen.getByRole('radio', { name: 'No class (open gym)' })); await press(name); };
    const plain = await bothWays({ write: 'fails' }, () => start('Start a plain session'));
    expect(plain.notices.filter((one) => one.startsWith('alert'))).toHaveLength(1);
    const live = await bothWays({ write: { run: { run_id: 'u9', run_state: 'live' } } }, () => start('Start live delivery'));
    expect(live.asked.filter((one) => one.startsWith('POST'))).toHaveLength(1);
    expect(live.left).toEqual(['/coach/class']);
  });
});

it('marks the sheet of the plan that is up on the stand, and no sheet for a version from before', async () => {
  const box = await open('new', {});
  const up = () => [...box.querySelectorAll('article.up h3')].map((one) => one.textContent);
  expect(up()).toEqual([]);
  await showPlan(1);
  expect(up()).toEqual(['Tuesday technical']);
  await press(/^Open version 1/);
  expect(up()).toEqual([]);
});

it.each(['old', 'new'] as const)('stands behind the same door in the %s look', async (look) => {
  const box = await open(look, {});
  expect([...box.querySelectorAll('[data-gate]')].map((one) => one.getAttribute('data-gate'))).toEqual(['coach,admin']);
});

it('keeps the line about today\'s classes on the page while it has nothing to say, so what it says next is read aloud', async () => {
  const box = await open('new', {});
  const line = box.querySelector('.start fieldset > [aria-live]') as HTMLElement;
  expect(line.textContent).toBe('');
  // The sheet's own rules for it, worn by the page itself.
  const sheet = readFileSync(path.join(__dirname, 'MusicStand.module.css'), 'utf8');
  const worn = [...sheet.matchAll(/^\.room#stand (\.start fieldset > [^{]*:empty) \{([^}]*)\}/gm)].filter(([, on]) => line.matches(on));
  expect(worn).toHaveLength(1);
  expect(worn[0][2]).not.toMatch(/display|visibility/);
  expect(worn[0][2]).toContain('position: absolute'); // no gap in the rows, seen
});
