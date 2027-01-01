/**
 * @jest-environment jsdom
 */

// THE CLASS SCREEN IN BOTH LOOKS, through the page itself (issue #3131, lane C). The new look is a drawing: the same
// reads, the same words, the same presses. So the page is drawn both ways from one server, and whatever the old one
// says or offers the new one must too. What each control does is the business of the suites beside this one
// (sessionScriptLiveDelivery, roundTimerControls and the page's own), which run on the look everybody sees.

import '@testing-library/jest-dom';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import CoachClassPage from '@/app/coach/class/page';
import { resetSaveQueueForTests } from '@/src/lib/saveQueue';
import { LOOK_FOR_EVERYBODY, LOOK_KEY, type LookRoom } from './look/looks';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('next/navigation', () => ({ ...jest.requireActual('next/navigation'), useSearchParams: () => new URLSearchParams() }));
jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

const NOW = Date.parse('2027-01-04T22:18:00Z');
beforeEach(() => { jest.useFakeTimers({ now: NOW }); window.localStorage.clear(); resetSaveQueueForTests(); });
afterEach(() => { cleanup(); jest.useRealTimers(); });

const LONG = 'Bartholomew Featherstonehaugh-Montgomery';
const PEOPLE = [{ athlete_id: 'a0', full_name: 'Ada Reyes' }, { athlete_id: 'a1', full_name: LONG }, { athlete_id: 'a2', full_name: 'Cy Young' }];
const block = (i: number, block_label: string, over = {}) => ({ block_id: `b${i}`, block_order: i + 1, start_offset_min: i * 10, end_offset_min: i * 10 + 10, minutes_set: true, block_label, what_to_say: null, what_to_explain: null, what_to_watch: null, what_to_fix: null, block_kind: 'drill_round', drill_id: null, scale_level: null, contact_level: 'none', ...over });
const PLAN = { script_id: 's1', name: 'Week 4 Monday', version: 3, blocks: [block(0, 'Arrival and wraps', { block_kind: 'arrival' }), block(1, 'Jab and slip', { what_to_say: 'Eyes on the chest.', scale_level: 'B', drill_id: 'd1' }), block(2, 'Conditioning finish', { block_kind: 'conditioning' })], renderings: [] };
const RUN = { organization_id: 'o', run_id: 'r1', script_id: 's1', script_version: 3, activity_id: null, delivered_by_account_id: 'me', delivered_on: '2027-01-04', athletes_present: null, blocks_completed: null, reset_protocol_used: false, deviation_note: '', what_worked: '', what_did_not: '', created_at: '2027-01-04T22:00:00Z', run_state: 'in_progress', started_at: '2027-01-04T22:00:00Z', ended_at: null, current_block_id: 'b1', paused_at: null, paused_seconds: 0, show_on_wall: false, class_id: null, elapsed_seconds: 1080, is_paused: false };
const TIMER = { state: 'running', phase: 'work', round: 2, rounds_total: 6, round_seconds: 180, rest_seconds: 60, seconds_left: 100, is_paused: false };

interface Server { run?: object | null; timer?: object | null; plan?: object | null; failed?: boolean }
type Look = 'old' | 'new';
let asked: string[] = [];

async function open(look: Look, { run = RUN, timer = TIMER, plan = PLAN, failed = false }: Server = {}) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look);
  asked = [];
  global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const body = /\/runs($|\?(?!finish))/.test(url) ? { run }
      : failed ? undefined
        : url.endsWith('/timer') ? { timer, revision: '1' }
          : url.endsWith('/athletes') ? { present: [{ ...PEOPLE[1], marked_at: '2027-01-04T22:05:00Z' }], gym: PEOPLE }
            : url.includes('script_id=') ? (plan ? { script: plan } : undefined)
              : url.includes('/athletes/list') || url.includes('/intervention-protocols') ? { items: [] }
                : url.includes('/pain-reports') ? { ok: true, windowDays: 7, truncated: false, count: 1, painReports: [{ nearMissId: 'n1', athleteId: 'a2', athleteName: 'Cy Young', severity: 'moderate', painScore: 6, location: 'Left wrist', painType: 'Sharp', observedAt: '2027-01-04T16:00:00Z', recordedAt: '2027-01-04T16:05:00Z', reporter: 'athlete', note: null, reviewed: null }] }
                  : url.includes('/gym-tvs') ? { tvs: [] } : undefined;
    return { ok: body !== undefined, status: body ? 200 : 500, json: async () => body ?? { error: 'x' } } as unknown as Response;
  }) as unknown as typeof fetch;
  let box!: HTMLElement;
  await act(async () => { box = render(<CoachClassPage />).container; });
  await act(async () => { await jest.advanceTimersByTimeAsync(50); });
  return box;
}
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await act(async () => { await jest.advanceTimersByTimeAsync(50); }); };
const isNew = (box: HTMLElement) => box.querySelector('.floor') !== null;

/** Every word, control and notice on the page. Words are compared one by one: the looks break lines in other places. */
function page(box: HTMLElement) {
  const words = (one: Element) => (one.textContent ?? '').replace(/\s+/g, ' ').trim();
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const text: string[] = [];
  while (walker.nextNode()) text.push(walker.currentNode.textContent ?? '');
  return {
    words: text.join(' ').split(/\s+/).filter((one) => one && one !== '·'),
    controls: [...box.querySelectorAll('button, a, input, select, textarea')].map((one) => `${one.tagName} ${one.getAttribute('aria-label') ?? words(one)} ${one.getAttribute('aria-checked') ?? ''}${(one as HTMLButtonElement).disabled ? ' (off)' : ''}`),
    notices: [...box.querySelectorAll('[role=alert], [role=status], .badge')].map(words),
    regions: [...box.querySelectorAll('section[aria-label], section[aria-labelledby], h1, h2, h3')].map((one) => `${one.tagName} ${one.getAttribute('aria-label') ?? (one.tagName === 'SECTION' ? '' : words(one))}`),
  };
}
const lost = (first: readonly string[], second: readonly string[]) => {
  const left = [...second];
  return first.filter((one) => { const i = left.indexOf(one); if (i < 0) return true; left.splice(i, 1); return false; });
};

describe('which look the page wears', () => {
  it('everybody has the new one', async () => {
    expect(LOOK_FOR_EVERYBODY.classTimer).toBe('new');
    expect(isNew(await open('new'))).toBe(true);
  });

  it('a device that keeps the old look has the old one, whole', async () => {
    expect(isNew(await open('old'))).toBe(false);
    expect(screen.getByRole('region', { name: 'Live session delivery' })).toHaveClass('ge-frame');
  });

  it('is its own switch: any other room leaves this page alone', async () => {
    const rooms: Record<LookRoom, Look> = LOOK_FOR_EVERYBODY;
    const before = { ...rooms };
    try {
      for (const room of Object.keys(rooms) as LookRoom[]) rooms[room] = room === 'classTimer' ? 'old' : 'new';
      expect(isNew(await open('new'))).toBe(false);
      for (const room of Object.keys(rooms) as LookRoom[]) rooms[room] = room === 'classTimer' ? 'new' : 'old';
      expect(isNew(await open('new'))).toBe(true);
    } finally {
      Object.assign(rooms, before);
    }
  });
});

const STATES: readonly [string, Server, readonly string[]][] = [
  ['a class under way', {}, []],
  ['paused, with the rounds paused in a rest', { run: { ...RUN, is_paused: true }, timer: { ...TIMER, phase: 'rest', state: 'paused', is_paused: true, seconds_left: 50 } }, []],
  ['the first and last block, and the rounds not started', { run: { ...RUN, current_block_id: 'b2' }, timer: { ...TIMER, state: 'ready', phase: 'ready', round: 0, seconds_left: 0 } }, []],
  ['all rounds done', { timer: { ...TIMER, phase: 'done', round: 6, seconds_left: 0 } }, []],
  ['rounds ended', { timer: { ...TIMER, state: 'ended', phase: 'ended', round: 0, seconds_left: 0 } }, []],
  ['a plain session with no rounds set', { run: { ...RUN, script_id: null, script_version: null, current_block_id: null }, timer: null }, []],
  ['a plan that could not be loaded', { plan: null }, []],
  ['a plan of another version', { plan: { ...PLAN, version: 4 } }, []],
  ['a block that is not in the plan', { run: { ...RUN, current_block_id: 'gone' } }, []],
  ['every read but the session failed', { failed: true }, []],
  ['logging an intervention and ending, both open', {}, ['Log an intervention...', 'End session...']],
  ['the drill instructions open', {}, ['View instructions: Jab and slip']],
  ['no session', { run: null }, []],
  ['no session, every other read failed', { run: null, failed: true }, []],
];

describe.each(STATES)('%s', (_name, server, presses) => {
  it('says and offers what the old look does, and asks the server for the same things', async () => {
    const seen: ReturnType<typeof page>[] = [];
    const reads: string[][] = [];
    for (const look of ['old', 'new'] as const) {
      const box = await open(look, server);
      for (const name of presses) await press(name);
      seen.push(page(box));
      reads.push(asked);
    }
    const [before, after] = seen;
    expect(before.words.length).toBeGreaterThan(20);
    for (const what of ['words', 'controls', 'notices', 'regions'] as const) expect({ what, lost: lost(before[what], after[what]) }).toEqual({ what, lost: [] });
    // Nothing is added but the numbers of the blocks.
    expect(lost(after.controls, before.controls)).toEqual([]);
    expect(lost(after.words, before.words).filter((one) => !/^[1-3]$/.test(one))).toEqual([]);
    expect(reads[1].sort()).toEqual(reads[0].sort());
  });
});

describe('the round clock', () => {
  const lit = () => [...document.querySelectorAll('.box .lamps > i')].findIndex((one) => one.hasAttribute('data-lit'));
  it.each([
    ['work', TIMER, 2, 'Round 2 of 6 · Work · 1:40 left'],
    ['the last ten seconds', { ...TIMER, seconds_left: 9 }, 1, 'Round 2 of 6 · Work · 0:09 left'],
    ['rest', { ...TIMER, phase: 'rest', seconds_left: 30 }, 0, 'Round 2 of 6 · Rest · 0:30 left'],
    ['paused', { ...TIMER, state: 'paused', is_paused: true }, 1, 'Round 2 of 6 · Work · Paused at 1:40'],
    ['ready', { ...TIMER, state: 'ready', phase: 'ready', round: 0, seconds_left: 0 }, -1, 'Ready'],
    ['done', { ...TIMER, phase: 'done', round: 6, seconds_left: 0 }, 0, 'Round 6 of 6 · All rounds done'],
  ])('%s: its lamp, and the same sentence in words', async (_name, timer, lamp, words) => {
    await open('new', { timer });
    expect(lit()).toBe(lamp);
    expect(screen.getByTestId('round-timer-status')).toHaveTextContent(words);
  });

  it('announces the round and phase, never the seconds', async () => {
    await open('new');
    const clock = screen.getByRole('region', { name: 'Round timer' });
    const said = () => within(clock).getAllByRole('status').map((one) => one.textContent);
    const before = said();
    expect(before).toEqual(['Round 2 of 6, Work']);
    await act(async () => { await jest.advanceTimersByTimeAsync(3000); });
    expect(within(clock).getByTestId('round-timer-status')).toHaveTextContent('1:37 left');
    expect(said()).toEqual(before);
    expect(within(clock).getByTestId('round-timer-status').closest('[role=status], [aria-live]')).toBeNull();
  });
});

it('the way to close a session that is not live stands outside what is locked', async () => {
  await open('new');
  const controls = screen.getByRole('button', { name: 'Pause session' }).closest('.rest');
  expect(controls).not.toBeNull();
  expect(controls).toContainElement(screen.getByRole('switch', { name: 'Allow on a TV' }));
  for (const name of ['Tie to a class', 'Go to this block', 'Pause rounds', 'Mark here', 'End session...', 'Log an intervention...']) {
    for (const one of screen.getAllByRole('button', { name: new RegExp(name.replace(/\./g, '\\.')) })) expect(controls).toContainElement(one);
  }
  expect(controls).not.toContainElement(screen.getByLabelText('Elapsed delivery time'));
});

it('the round clock and who is here keep what they hold when the plan comes and goes', async () => {
  const { default: ClassFloor } = jest.requireActual('./ClassFloor') as typeof import('./ClassFloor');
  const floor = (slate: ReactNode) => (
    <ClassFloor title="" elapsed="" lamp="none" runState="" guard={{}} controls="" said="" slate={slate} timer={<input aria-label="clock" />} presence={<input aria-label="who" />} tiles="" desk="" sheets={[]} />
  );
  const { rerender } = render(floor(null));
  const held = ['clock', 'who'].map((name) => screen.getByLabelText(name));
  rerender(floor(<p>The plan</p>));
  expect(['clock', 'who'].map((name) => screen.getByLabelText(name))).toEqual(held);
  held.forEach((one) => expect(one).toBeInTheDocument());
});

it('what the server refuses is said right above the TV switch', async () => {
  const box = await open('new');
  const said = box.querySelector('.said');
  expect(said?.nextElementSibling).toContainElement(screen.getByRole('switch', { name: 'Allow on a TV' }));
});
