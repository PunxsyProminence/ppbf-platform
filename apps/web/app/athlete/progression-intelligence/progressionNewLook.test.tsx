/**
 * @jest-environment jsdom
 */

// MY PROGRESSION IN BOTH LOOKS, through the page itself: one server, two drawings, the same words, controls, notices and
// requests, in the same order. The new one hangs each drill a coach set as a heavy bag.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import Page from './page';

// The gate itself has tests of its own; what this page asks of it is on the wall here, to be compared.
jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles, roleLabel, routeLabel, room }: { children: ReactNode; allowedRoles: string[]; roleLabel: string; routeLabel: string; room: string }) => (
    <main data-gate={[allowedRoles.join('+'), roleLabel, routeLabel, room].join('|')}>{children}</main>
  ),
}));

const WHEN = '2026-10-11T15:00:00.000Z';
const gap = (gap_id: string, gap_type: string, severity: string, status: string) => ({ gap_id, athlete_id: 'a-1', gap_type, gap_description: `What the coach saw: ${gap_type}.`, severity, status, created_at: WHEN });
const GAPS = [gap('g-1', 'foot_work', 'high', 'assigned'), gap('g-2', 'guard', 'low', 'deferred'), gap('g-3', 'wind', 'medium', 'completed')];
const drill = (assignment_id: string, name: string, more: object = {}) => ({
  assignment_id, gap_id: null, drill_id: `d-${assignment_id}`, drill_name: name, drill_description: `${name}, on the line.`, drill_difficulty: 'all_levels', completion_percentage: 0, status: 'assigned', created_at: WHEN, ...more,
});
const DRILLS = [
  drill('one', 'Jab and home', { gap_id: 'g-1', assigned_by_name: 'Coach J Rivera', rep_count: 20, duration_minutes: 6, frequency_per_week: 3, due_date: '2026-10-20', completion_percentage: 40, status: 'in_progress' }),
  drill('two', 'Rope', { completion_percentage: 100, status: 'completed' }),
  drill('w-2', 'Jab ladder'), drill('w-1', 'Skip rope', { status: 'incomplete' }),
  drill('off', 'Slip line', { status: 'cancelled', drill_id: null, completion_percentage: 140 }),
];
const WORKOUTS = [{
  issue_id: 'i-1', athlete_id: 'a-1', template_name: 'Technical Tuesday', template_version: 1, issued_at: WHEN, issued_by_name: 'Coach J Rivera',
  steps: [
    { ordinal: 1, block: 'warmup', scale_level: 'A', contact_level: 'none', coach_note: 'Easy pace.', assignment_id: 'w-1' },
    { ordinal: 2, block: 'main_work', scale_level: null, contact_level: 'light_technical', coach_note: null, assignment_id: 'w-2' },
  ],
}];
const done = (completion_id: string, verification_status: string, more: object = {}) => ({ completion_id, assignment_id: 'one', notes: '', verification_status, completed_at: WHEN, ...more });
const HISTORY = [done('c-1', 'verified', { reps_completed: 20, notes: 'Felt quick.', verified_at: WHEN }), done('c-2', 'pending'), done('c-3', 'disputed', { reps_completed: 0, verified_at: WHEN })];
const family = (familyId: string, name: string, needs: string[] = []) => ({ familyId, name, prerequisites: needs.map((one) => ({ familyId: one, name: one })) });
const PATH = {
  steps: [{ step: 1, families: [family('S1', 'Stance')] }, { step: 2, families: [family('S2', 'Jab', ['Stance']), family('S3', 'Hook', ['Stance'])] }],
  acrossAll: [{ familyId: 'S9', name: 'Skill under fatigue', registryText: '' }],
  records: { S1: { state: 'mapped', items: [{ assignment_id: 'one', drill_display_name: 'Jab and home', status: 'in_progress' }] }, S2: { state: 'mapped', items: [] }, S3: { state: 'not_mapped' } },
  unlinked: 2,
};
/** 'late' answers when the test says so: land(how). */
type How = 'waits' | 'late' | 'lost' | number | object;
interface Server { session?: How; gaps?: How; drills?: How; path?: How; why?: How; history?: How; instruction?: How; log?: How; address?: string }
let asked: string[] = [];
let server: Server = {};
let land: (how: How) => Promise<void> = async () => {};
const settle = () => act(async () => { for (let i = 0; i < 60; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', how: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  window.history.replaceState(null, '', how.address ?? '/athlete/progression-intelligence');
  server = { ...how };
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    // The id of one save is made up afresh each time; everything else about a request is compared.
    const post = init?.method === 'POST';
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '').replace(/"completion_key":"[^"]+"/, '"completion_key":"-"')}`);
    const how = (() => {
      if (url.includes('/auth/session')) return server.session ?? { authenticated: true, athlete_id: 'a-1' };
      if (url.includes('/progression/gaps')) return server.gaps ?? { items: GAPS };
      if (url.includes('/progression/assignments')) return server.drills ?? { items: DRILLS, workouts: WORKOUTS };
      if (url.includes('/progression/completions')) return post ? server.log ?? {} : server.history ?? { items: url.endsWith('=one') ? HISTORY : [] };
      if (url.includes('/gap-justification')) return server.why ?? { items: [{ gap_id: 'g-1', explanation: 'Seen in two sessions this month.' }] };
      if (url.includes('/skill-progression')) return server.path ?? PATH;
      if (url.includes('/drill-instruction')) return server.instruction ?? 500;
      if (url.includes('/rabbit-holes/get')) return { ok: true, rabbit_holes: String(init?.body).includes('foot_work') ? [{ rabbit_hole_id: 'r-1', title: 'Push off the floor', concept: 'It starts at the foot.', homework: null, author_display_name: 'Coach J Rivera', citation: null }] : [] };
      throw new Error(`nobody answers ${url}`);
    })();
    const reply = (one: How): Promise<unknown> => {
      if (one === 'waits') return new Promise(() => {});
      if (one === 'late') return new Promise((done) => { land = async (then) => { done(reply(then)); await settle(); }; });
      if (one === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(typeof one === 'number' ? { ok: false, status: one, json: async () => ({}) } : { ok: true, status: 200, json: async () => one });
    };
    return reply(how);
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  return container;
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const write = (reps: string, notes: string) => {
  fireEvent.change(screen.getByLabelText('Reps completed (optional)'), { target: { value: reps } });
  fireEvent.change(screen.getByLabelText('Notes (optional)'), { target: { value: notes } });
};

/** Every word with the kind of part it stands in, every control, every notice, who may come in, and what was asked for. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, textarea, [tabindex]')].map((one) => [
    one.tagName, one.id, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'), one.getAttribute('aria-expanded'), (one as HTMLInputElement).type, (one as HTMLInputElement).min, (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, one === document.activeElement,
  ].join('|'));
  const notices = [...box.querySelectorAll('.badge, .empty, .working, [role="alert"], [role="status"]')].map((one) => `${one.className.match(/badge--\w+/) ?? one.getAttribute('role')} ${one.textContent}`);
  const heads = screen.queryAllByRole('heading').map((one) => `${one.tagName} ${one.textContent}`);
  return { words, offers, notices, heads, gate: box.querySelector('main')?.getAttribute('data-gate'), putAway: box.querySelectorAll('.hidden').length, asked: [...asked] };
}
async function bothWays(how: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, how);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  return seen;
}
async function same(how: Server, then?: () => Promise<void> | void) {
  const [old, now] = await bothWays(how, then);
  expect(now).toEqual(old);
  // A list that is empty in both looks compares nothing.
  expect(now.words.length).toBeGreaterThan(5);
  expect(now.asked.length).toBeGreaterThan(1);
  expect(now.gate).toBe('athlete|Athlete Workspace|/athlete/progression-intelligence|floor');
  return now;
}

beforeEach(() => { window.localStorage.clear(); jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); jest.restoreAllMocks(); });

describe('says, offers and asks for what the old look does', () => {
  it('with gaps, a workout, drills of every standing, history and the skill path', async () => {
    const seen = await same({});
    expect(seen.words).toEqual(expect.arrayContaining(['DIV Completion', 'P Reps not given', 'P Starts here', 'P Not mapped yet — the app cannot tell yet which of your drills belong here.', 'P None of your assigned drills are in this family yet.', 'SPAN Note:', 'SPAN Coach J Rivera', 'H3 Technical Tuesday', 'H4 main work', 'H5 Jab ladder']));
    expect(seen.notices).toEqual(expect.arrayContaining(['badge--restricted ▲high', 'badge--filed ◌Put off for now', 'badge--filed ◌cancelled', 'badge--restricted ▲disputed', 'badge--cleared ✓verified']));
    expect(seen.offers.filter((one) => one.includes('|Log completion|'))).toHaveLength(3);
    expect(seen.offers.filter((one) => one.includes('|Open drill: '))).toHaveLength(4);
    expect(seen.asked.filter((one) => one.includes('/progression/completions'))).toHaveLength(DRILLS.length);
  });

  it.each([
    ['nothing set yet', { gaps: { items: [] }, drills: { items: [], workouts: [] } }, 'DIV No progression gaps assigned'],
    ['a gap and no drill', { drills: { items: [], workouts: [] } }, 'P No drills assigned yet'],
    ['a drill and no gap', { gaps: { items: [] } }, 'H2 Drill Assignments'],
    ['the page on its way', { gaps: 'waits' }, 'SPAN Loading your progression data...'],
    ['the skill path on its way', { path: 'waits' }, 'P Loading your skill path...'],
    ['gaps that failed', { gaps: 500 }, 'P The gaps your coach wrote down did not load. Nothing is lost — they are still there. Try again in a minute.'],
    ['drills that failed', { drills: 500 }, 'P Your drills did not load. Nothing is lost — the work your coach assigned is still there. Try again in a minute.'],
    ['a line that is down', { gaps: 'lost' }, 'P This screen did not load. Nothing is lost — your gaps and your drills are still there. Try again in a minute.'],
    ['nobody signed in', { session: { authenticated: false } }, 'P Unable to resolve athlete session. Sign in again.'],
    ['a skill path that failed', { path: 500 }, 'P Your skill path did not load. Nothing is lost — try again in a minute.'],
    ['reasons that could not be read', { why: 500 }, 'P The reasons for these gaps could not be read.'],
    ['a history that could not be read', { history: 500 }, 'P Your history for this drill did not load. Nothing is lost — it is still there. Try again in a minute.'],
  ] as [string, Server, string][])('with %s', async (_what, how, says) => {
    expect((await same(how)).words).toContain(says);
  });

  it('never calls a list empty that was not read', async () => {
    for (const how of [{ gaps: 500 }, { drills: 500 }, { gaps: 'waits' }] as Server[]) {
      const { words } = await same(how);
      expect(words.join()).not.toMatch(/No progression gaps assigned|No drills assigned yet/);
    }
  });

  it('with the reason for a gap and the lesson about it opened', async () => {
    const seen = await same({}, async () => { await press('Why this gap'); await press(/GO DEEPER/); });
    expect(seen.words).toEqual(expect.arrayContaining(['P Seen in two sessions this month.', 'H4 Push off the floor']));
  });

  it.each([
    ['on its way', 'waits', 'P Loading the drill…'],
    ['that did not load', 500, 'P The drill did not load. Nothing about your assignment changed — try again in a minute.'],
    ['with nothing to open', { assignment_id: 'one', assigned_by: 'Coach J Rivera', state: 'no_drill' }, 'P There are no library instructions to open for this drill. What your coach wrote for this work is above — ask your coach how to run it.'],
  ] as [string, How, string][])('with a drill opened %s, and the list put away behind it', async (_what, instruction, says) => {
    const seen = await same({ instruction }, () => press('Open drill: Jab and home'));
    expect(seen.words).toContain(says);
    expect(seen.words).toContain('P Reading the drill does not log your work. When you have done it, go back to your assigned work and use Log completion.');
    expect(seen.putAway).toBe(2);
    const back = await same({ instruction }, async () => { 
      await press('Open drill: Jab and home');
      await press('Back to your assigned work');
      // The way back is a frame later, in both looks: to the button that opened it.
      await waitFor(() => expect(document.activeElement?.id).toBe('assignment-open-one'));
    });
    expect(back.putAway).toBe(0);
  });

  it('with the form a link from the Floor opens, and the box it lands in', async () => {
    const seen = await same({ address: '/athlete/progression-intelligence?assignment=w-2&intent=log' });
    expect(seen.offers.find((one) => one.startsWith('INPUT|reps-w-2|'))).toMatch(/\|true$/);
  });

  it('with a log that is saved: read again, once', async () => {
    const seen = await same({}, async () => { await press('Log completion'); write('0', ' Good. '); await press('Save log'); });
    expect(seen.asked.filter((one) => one.startsWith('POST') && one.includes('/completions'))).toEqual(['POST /api/pilot/progression/completions {"assignment_id":"one","athlete_id":"a-1","reps_completed":0,"notes":"Good.","completion_key":"-"}']);
    expect(seen.asked.filter((one) => one.includes('/progression/gaps'))).toHaveLength(2);
  });

  it('with a log on its way: pressed twice, sent once', async () => {
    const seen = await same({ log: 'waits' }, async () => { await press('Log completion'); await press('Save log'); await press('Saving…'); });
    expect(seen.asked.filter((one) => one.startsWith('POST') && one.includes('/completions'))).toHaveLength(1);
  });

  it('with a log that is saved and a page that would not read again', async () => {
    const seen = await same({}, async () => { await press('Log completion'); server.gaps = 500; await press('Save log'); });
    expect(seen.words).toEqual(expect.arrayContaining(['P Your log is saved. The numbers on this page have not been read again yet.', 'P These totals have not been read again since your log.', 'BUTTON Try again']));
    expect(seen.words.join()).not.toContain('did not save');
  });
});

describe('a log that did not save', () => {
  const LINE = 'That log did not save. What you typed is still in the box — try Save log again in a minute.';
  const bag = (name: string) => screen.getByRole('heading', { name }).closest('[data-bag]') as HTMLElement;

  it.each([['refused', 500], ['lost', 'lost']] as const)('and was %s says the same words, with what was typed still there', async (_what, log) => {
    const [old, now] = await bothWays({ log }, async () => { await press('Log completion'); write('12', 'Six rounds.'); await press('Save log'); });
    expect([...now.words].sort()).toEqual([...old.words].sort());
    expect(now.words).toContain(`P ${LINE}`);
    expect({ ...now, words: 0, notices: 0 }).toEqual({ ...old, words: 0, notices: 0 });
    expect([...now.notices].sort()).toEqual([...old.notices].sort());
  });

  it('says so in its own form, and at the head of the page once that form is put away', async () => {
    await open('new', { log: 500 });
    await press('Log completion');
    await press('Save log');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(within(bag('Jab and home')).getByRole('alert').textContent).toContain(LINE);
    await press('Cancel');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert').closest('[data-bag]')).toBeNull();
    // Another drill's form does not take the line for its own.
    await press('Log completion', 1);
    expect(screen.getByRole('alert').closest('[data-bag]')).toBeNull();
  });

  /** Said once, in front of whoever is looking: not in a bag, and not on the list that is put away behind an opened drill. */
  const saidAtTheHead = () => {
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(LINE);
    expect(alert.closest('[data-bag], .hidden')).toBeNull();
  };

  it('is still seen with a drill opened after it, and is back in its form, with what was typed, on the way back', async () => {
    const [old, now] = await bothWays({ log: 500 }, async () => { await press('Log completion'); write('12', 'Six rounds.'); await press('Save log'); await press('Open drill: Rope'); saidAtTheHead(); });
    expect(now).toEqual(old);
    await press('Back to your assigned work');
    expect(within(bag('Jab and home')).getByRole('alert').textContent).toContain(LINE);
    expect((screen.getByLabelText('Notes (optional)') as HTMLTextAreaElement).value).toBe('Six rounds.');
  });

  it('is seen when the drill was opened while the save was still out', async () => {
    const [old, now] = await bothWays({ log: 'late' }, async () => { await press('Log completion'); write('12', ''); await press('Save log'); await press('Open drill: Jab and home'); await land(500); saidAtTheHead(); });
    expect(now).toEqual(old);
  });

  it.each([
    ['is completed', DRILLS.map((one) => (one.assignment_id === 'one' ? { ...one, status: 'completed' } : one))],
    ['is cancelled', DRILLS.map((one) => (one.assignment_id === 'one' ? { ...one, status: 'cancelled' } : one))],
    ['is gone', DRILLS.filter((one) => one.assignment_id !== 'one')],
  ])('is still seen when the page is read again and the drill %s', async (_what, items) => {
    const [old, now] = await bothWays({ log: 500 }, async () => {
      await press('Log completion');
      write('12', '');
      await press('Save log');
      server.drills = { items, workouts: WORKOUTS };
      // Back on the page a minute later: the hook takes a return within a second of the last read for the same one.
      const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
      fireEvent(window, new Event('focus'));
      await settle();
      clock.mockRestore();
      expect(screen.queryByLabelText('Reps completed (optional)')).toBeNull();
      saidAtTheHead();
    });
    expect(now).toEqual(old);
  });

  it('does not say "still in the box" beside a box that was emptied', async () => {
    await open('new', { log: 500 });
    await press('Log completion');
    write('12', 'Six rounds.');
    await press('Save log');
    await press('Cancel');
    await press('Log completion');
    expect((screen.getByLabelText('Notes (optional)') as HTMLTextAreaElement).value).toBe('');
    saidAtTheHead();
    // Nor when the form was put away and opened again while the save was out.
    await open('new', { log: 'late' });
    await press('Log completion');
    write('12', 'Six rounds.');
    await press('Save log');
    await press('Log completion');
    await press('Log completion');
    expect(screen.getByLabelText('Notes (optional)').id).toBe('notes-one');
    await land(500);
    saidAtTheHead();
  });
});

describe('the bag row', () => {
  const sheet = readFileSync(path.join(__dirname, 'BagRow.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  /** The layers a rule paints, the one on top first. */
  const paints = (on: string) => {
    let depth = 0;
    const background = sheet.slice(sheet.indexOf(`${on} {`)).match(/background: ([^;]*);/)?.[1] ?? '';
    return [...background].reduce<string[]>((layers, one) => {
      depth += one === '(' ? 1 : one === ')' ? -1 : 0;
      return one === ',' && depth === 0 ? [...layers, ''] : [...layers.slice(0, -1), layers[layers.length - 1] + one];
    }, ['']).map((one) => one.trim());
  };

  it('puts the same tape on every step of the skill path: on a bag, more tape means more work done', async () => {
    const box = await open('new', {});
    const steps = [...box.querySelectorAll('.string > .link')];
    expect(steps).toHaveLength(PATH.steps.length);
    expect(new Set(steps.map((one) => `${one.className} ${one.getAttribute('style')}`)).size).toBe(1);
    // Nothing in the sheet tells one step's tape from the next one's.
    const rules = [...sheet.matchAll(/([^{};]*)\{([^{}]*)\}/g)].filter(([, on]) => on.includes('.link'));
    expect(rules.filter(([, , says]) => says.includes('--turns'))).toHaveLength(2);
    expect(rules.filter(([, on]) => /:(?:nth|first|last|only)/.test(on)).map(([, on]) => on.trim())).toEqual([]);
  });

  it('runs the tape to the seam at 100%, and tears it off short of it before that', async () => {
    const box = await open('new', {});
    expect([...box.querySelectorAll('.round > i')].map((one) => one.classList.contains('whole'))).toEqual([false, true, false, false, true]);
    expect(sheet).toMatch(/\.round > i \{[^}]*clip-path: polygon/);
    expect(sheet).toMatch(/\.round > \.whole \{ clip-path: none; \}/);
  });

  it('hangs one bag for each drill, a workout\'s own together, and the tape goes as far as the number beside it', async () => {
    const box = await open('new', {});
    const bags = [...box.querySelectorAll<HTMLElement>('[data-bag]')];
    expect(bags.map((one) => [one.classList.contains('step'), one.querySelector<HTMLElement>('.round > i')?.style.width, one.querySelector('.far')?.textContent])).toEqual([
      [false, '40%', '40%'], [false, '100%', '100%'], [true, '0%', '0%'], [true, '0%', '0%'], [false, '100%', '100%'],
    ]);
    expect(box.querySelectorAll('.round:not([aria-hidden="true"])')).toHaveLength(0);
  });

  it('puts the heading, the way home and the opening line on the beam, and nothing shows through it', async () => {
    await open('new', {});
    const panel = screen.getByTestId('progression-header-panel');
    const beam = within(panel);
    expect(beam.getByRole('heading', { name: 'My Progression' })).toBeTruthy();
    expect(beam.getByRole('link', { name: /^Back to/ })).toBeTruthy();
    expect(beam.getByText(/What your coach wants you working on/)).toBeTruthy();
    // The room's photograph is brightest behind the heading (U-11): the ground of the beam is whole colours from edge to edge.
    expect(panel.className).toBe('top');
    const ground = paints('.top, .totals, .along').at(-1);
    expect(ground).toMatch(/^linear-gradient\(\d+deg(?:, #[\da-f]{6}(?: \d+%)?){2,}\)$/);
  });
});
