/**
 * @jest-environment jsdom
 */

// THE COACH'S PLANS IN BOTH LOOKS (issue #3131, lane I): Class plans and Workout Templates, through the pages
// themselves. The new look is a drawing: the same reads, words, presses and refusals. So each page is drawn both ways
// from one server, and whatever the old one says or offers the new one must too, in the same order. The one thing left
// out is the small "Coach Workspace" line.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import WorkoutTemplatesPage from '../workout-templates/page';
import ClassPlansPage from './page';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';

const track = (track_id: string, name: string, duration_weeks: number | null = 8) => ({ track_id, name, lane: 'standard', track: 'fitness', duration_weeks, age_band: 'all ages', block_count: 2, day_count: 6 });
const TRACKS = [track('trk_1', 'Eight weeks, no contact'), track('trk_2', `The ${LONG} plan`, null)];
const day = (id: string, name: string, state: string, drills: [number, number] | null = null) => ({
  block_session_id: id, ordinal: 1, day: name, template_lineage_id: id,
  template: { state, template_id: state === 'missing' ? null : `wt-${id}`, name: state === 'missing' ? null : `Work ${id}`, drill_count: drills?.[1] ?? null, drills_to_complete: drills?.[0] ?? null },
});
const PLAN = {
  ...TRACKS[0], sources: [],
  details: { primary_cue: 'Get set first.', daily_domain_order: ['Footwork', 'Defense'], domain_roles: { Footwork: 'Positional control' } },
  weeks: [
    { week: 1, block_order: 1, title: 'Week 1: Hold Position', days: [day('d1', 'Monday', 'ready'), day('d2', 'Tuesday', 'not_ready', [3, 4]), day('d3', 'Wednesday', 'missing'), day('d4', 'Thursday', 'withdrawn'), day('d5', 'Friday', 'coach_run'), day('d6', 'Saturday', 'empty')] },
    { week: 2, block_order: 2, title: null, days: [] },
  ],
};
const session = (id: string, state: string | null) => ({ block_session_id: id, ordinal: 1, week: 1, day: 'Monday', template: { template_id: 'wt-1', name: 'Work d1', withdrawn: false }, state, marked_on: state && '2026-12-02', issue_id: null });
const STARTED = {
  track_id: 'trk_1', track_name: 'Plan', start_number: 1, last_marked_on: '2026-12-02',
  next: { block_id: 'b1', block_order: 1, block_session_id: 's2', ordinal: 2, week: 1, day: 'Monday', template: { template_id: 'wt-1', name: 'Work d1', withdrawn: false } },
  blocks: [{ block_id: 'b1', block_order: 1, title: 'Week 1', status: 'active', starts_on: '2026-12-01', ends_on: '2026-12-07', sessions: [session('s1', 'done'), session('s2', null)] }],
};

const template = (template_id: string, name: string, over: object = {}) => ({
  organization_id: 'org-1', template_id, lineage_id: `lin-${template_id}`, version: 1, supersedes_template_id: null, superseded_at: null, name,
  session_type: 'group_class', difficulty: 'beginner', age_band: '11-14', duration_minutes: 60, intent: 'Stance and guard.', coach_notes: 'Keep moving.',
  requires_coach_authorization: true, active: true, created_by_account_id: null, created_by_role: null, created_at: '2026-08-01T00:00:00Z', updated_at: '2026-08-01T00:00:00Z', ...over,
});
const TEMPLATES = [template('wt-1', 'Fundamentals'), template('wt-2', `Circuit ${LONG}`, { difficulty: null, duration_minutes: null, intent: '', requires_coach_authorization: false }), template('wt-3', 'Bag night')];
const step = (ordinal: number, block: string, name: string) => ({
  organization_id: 'org-1', item_id: `i${ordinal}`, template_id: 'wt-1', ordinal, block, drill_id: null, free_text_drill: name, scale_level: 'B',
  duration_minutes: 10, rep_count: null, contact_level: 'none', coach_note: 'Feet quiet.', details: {}, created_at: '2026-08-01T00:00:00Z',
});
const OPENED = {
  template: TEMPLATES[0], items: [step(1, 'warmup', 'Rope'), step(2, 'technical', 'Jab')], untested_drills: [{ name: 'Rope' }], refused_drills: [], closed_cards: null,
  field_drafts: { labelled: true, name: true, session_type: false, difficulty: null, age_band: false, duration_minutes: false, intent: true, requires_coach_authorization: false, coach_notes: true, items: true },
};

type Answer = object | 'fails' | 'waiting';
/** What the server says to an address, the first part of it that fits. */
type Server = Record<string, Answer>;
const PLANS: Server = {
  '?track=': { track: PLAN }, 'training-tracks': { tracks: TRACKS }, 'class-plans/athletes': { ok: true, athletes: [{ athlete_id: 'a1', full_name: LONG, last_marked_on: '2026-12-02' }] },
  'class-plans/progress?': { ok: true, plans: [STARTED] }, 'coach/athletes': { items: [{ athlete_id: 'a1', full_name: LONG }] },
};
const PADS: Server = {
  'template_id=': OPENED, 'workout-templates/issue': { steps: [1, 2], untested_drills: [{ name: 'Rope' }], hold_warning: { scope: 'contact_only' } },
  'workout-templates': { templates: TEMPLATES }, 'coach/athletes': { items: [{ athlete_id: 'a1', full_name: LONG }] },
};
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', Page: () => ReactNode, server: Server) {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')} ${init?.credentials}`);
    const said = server[Object.keys(server).find((part) => `${init?.method ?? 'GET'} ${url}`.includes(part)) ?? ''] ?? {};
    if (said === 'waiting') return new Promise(() => {});
    if (said === 'fails') return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
    const status = (said as { status?: number }).status ?? (init?.method === 'POST' ? 201 : 200);
    return Promise.resolve({ ok: status < 300, status, json: async () => said });
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  return container;
}

const clean = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim();
function told(box: HTMLElement) {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (walker.nextNode()) { const text = clean(walker.currentNode.textContent); if (text) words.push(text); }
  return {
    words,
    headings: [...box.querySelectorAll('h1, h2, h3, h4, h5')].map((one) => `${one.tagName} ${clean(one.textContent)}`),
    offers: [...box.querySelectorAll('a, button, input, select, option, textarea, summary')].map((one) => [
      one.tagName, one.getAttribute('aria-label') ?? (one as HTMLInputElement).labels?.[0]?.textContent ?? clean(one.textContent), one.getAttribute('href'), one.id,
      (one as HTMLInputElement).disabled, (one as HTMLInputElement).value, one.getAttribute('aria-pressed'), one.getAttribute('aria-expanded'), (one as HTMLInputElement).checked,
      one.closest('[data-surface]')?.getAttribute('data-surface'), one.closest('[aria-labelledby]')?.getAttribute('aria-labelledby'),
    ].join('|')),
    notices: [...box.querySelectorAll('[role="alert"], [role="status"], [aria-live]')].map((one) => `${one.getAttribute('role')}: ${clean(one.textContent)}`),
    hidden: [...box.querySelectorAll('[hidden]')].map((one) => clean(one.textContent)),
    focus: clean(document.activeElement === document.body ? '' : document.activeElement?.textContent ?? ''),
    asked: [...asked],
  };
}
async function bothWays(Page: () => ReactNode, server: Server, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, Page, server);
    expect(box.querySelector('.room > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[0].words.shift()).toBe('Coach Workspace');
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const pick = async (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); await settle(); };

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { randomUUID: () => 'one-request-key' } });
});
afterEach(cleanup);

describe('Class plans says, offers and asks for what the old look does', () => {
  const both = (server: Server, then?: () => Promise<void>) => bothWays(ClassPlansPage, { ...server, ...PLANS, ...server }, then);

  it.each([
    ['its plans', {}, '· 6 sessions · all ages'],
    ['no plans', { 'training-tracks': { tracks: [] } }, 'No class plans are loaded in this environment yet.'],
    ['plans that could not be read', { 'training-tracks': 'fails' }, 'This is a failure to load, not an empty list of class plans.'],
    ['plans still being read', { 'training-tracks': 'waiting' }, 'Loading...'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    expect((await both(server)).words).toContain(says);
  });

  it('with a plan open: every day in words, and every week open', async () => {
    const seen = await both({}, () => press('Open plan'));
    for (const words of ['Ready to issue', 'Not ready: 3 of 4 drills need completing', 'Template missing', 'Withdrawn', 'Coach-run day: nothing to issue', 'No steps in this template', 'Week 2', 'No days listed.', 'About this plan']) expect(seen.words).toContain(words);
    expect(seen.offers.filter((one) => one.startsWith('A|Open template|'))).toHaveLength(5);
  });

  it.each([['that could not be read', 'fails', 'This class plan could not be loaded.'], ['still being read', 'waiting', 'Loading the plan...'], ['with no weeks', { track: { ...PLAN, weeks: [] } }, 'This plan has no weeks yet.']] as [string, Answer, string][])('with a plan %s', async (_what, plan, says) => {
    expect((await both({ '?track=': plan }, () => press('Open plan'))).words).toContain(says);
  });

  it('starting an athlete: a refusal that asks for the load tick, and a start', async () => {
    const start = async () => {
      await press('Open plan'); await press('Start an athlete on this plan'); await pick('Which athlete', 'a1'); await press('Start on this plan');
    };
    const refused = await both({ 'class-plans/start': { status: 409, code: 'TRACK_NEEDS_LOAD_TICK', error: 'Check the load numbers first.' } }, start);
    expect(refused.notices).toContain('alert: Check the load numbers first.');
    expect(refused.words.join(' ')).toContain('under 18 or no date of birth on file');
    const done = await both({ 'class-plans/start': { created: true, blocks: [{ block_id: 'b1', block_order: 1, title: 'Week 1', starts_on: '2026-12-01', ends_on: '2026-12-07' }] } }, start);
    expect(done.notices.join()).toContain(`${LONG} is started: 1 draft block written.`);
  });

  it('where an athlete is: the marks, and an issue that names a training hold', async () => {
    const seen = await both({ 'workout-templates/issue': { issue_id: 'x', hold_warning: { scope: 'all_training' } } }, async () => {
      await press('Open plan'); await press('See where an athlete is on this plan'); await pick('Which athlete', 'a1'); await press('Issue this session');
    });
    expect(seen.words).toContain('Done on 2026-12-02');
    expect(seen.words.join(' ')).toContain('This athlete has an active training hold (ALL TRAINING). Issuing was NOT blocked;');
    expect(seen.asked.filter((one) => one.includes('workout-templates/issue'))).toHaveLength(1);
  });

  it('marks the open clipboard, and only that one', async () => {
    const box = await open('new', ClassPlansPage, PLANS);
    expect(box.querySelectorAll('.clipboard')).toHaveLength(2);
    expect(box.querySelectorAll('.open')).toHaveLength(0);
    await press('Open plan');
    expect([...box.querySelectorAll('.open h3')].map((one) => one.textContent)).toEqual(['Eight weeks, no contact']);
  });
});

describe('Workout Templates says, offers and asks for what the old look does', () => {
  const both = (server: Server, then?: () => Promise<void>) => bothWays(WorkoutTemplatesPage, { ...server, ...PADS, ...server }, then);
  const openFirst = () => press('Open template');

  it.each([
    ['its templates', {}, 'Requires coach authorization before use.'],
    ['none', { 'workout-templates': { templates: [] } }, 'No workout templates are loaded in this environment yet.'],
    ['a failed read', { 'workout-templates': 'fails' }, 'This is a failure to load, not an empty catalog of templates.'],
    ['a read still out', { 'workout-templates': 'waiting' }, 'Loading...'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    expect((await both(server)).words).toContain(says);
  });

  it('with a template open: its draft marks, blocks and steps, with focus on its name', async () => {
    const seen = await both({}, openFirst);
    expect(seen.focus).toBe('Fundamentals');
    expect(seen.offers.filter((one) => one.includes('Looks right: '))).toHaveLength(4);
    expect(seen.headings).toEqual(expect.arrayContaining(['H4 Warm-up', 'H5 Rope', 'H5 Jab', 'H3 Issue to athlete', 'H3 Make a session plan']));
  });

  it.each([['could not be read', 'fails', 'That workout template could not be opened.'], ['is still being read', 'waiting', 'Loading the template...'], ['has no steps', { ...OPENED, items: [] }, 'This template has no items yet.']] as [string, Answer, string][])('with a template that %s', async (_what, detail, says) => {
    expect((await both({ 'template_id=': detail }, openFirst)).words).toContain(says);
  });

  it('with steps that would be refused, and with checks that could not run', async () => {
    const refused = await both({ 'template_id=': { ...OPENED, refused_drills: [{ name: 'Jab', steps: [2], reason: 'Retired.' }] } }, openFirst);
    expect(refused.words).toContain('These steps would be refused if you issue now:');
    const unchecked = await both({ 'template_id=': { ...OPENED, refused_drills: null, untested_drills: null } }, openFirst);
    expect(unchecked.words.join(' ')).toContain('could not be checked. Issuing will check again and name them.');
  });

  it('issuing: the second press, the training hold, a refusal and an answer that never came', async () => {
    const ask = async () => { await openFirst(); await pick('Athlete', 'a1'); await press('Issue to athlete'); };
    const armed = await both({}, ask);
    expect(armed.focus).toBe(`Issue Fundamentals to ${LONG} as one workout?`);
    expect(armed.asked.some((one) => one.startsWith('POST'))).toBe(false);
    const confirm = async () => { await ask(); await press('Confirm issue'); };
    const issued = await both({}, confirm);
    expect(issued.asked.filter((one) => one.startsWith('POST'))).toHaveLength(1);
    expect(issued.notices.join()).toMatch(/2 Coach Cards\..*not been floor-tested.*active training hold \(CONTACT WORK\)\. Issuing was NOT blocked/);
    const refused = await both({ 'workout-templates/issue': { status: 409, code: 'WORKOUT_TEMPLATE_ISSUE_REFUSED', error: 'Nothing was issued: a drill is retired.', drills: [{ name: 'Jab', steps: [2], reason: 'Retired' }] } }, confirm);
    expect(refused.notices.join()).toContain('alert: Nothing was issued: a drill is retired.');
    expect((await both({ 'workout-templates/issue': 'fails' }, confirm)).notices.join()).toContain('could not tell whether the template was issued');
  });

  it('editing, making a session plan, and recording a field as right', async () => {
    const editing = await both({}, async () => { await openFirst(); await press('Edit: Fundamentals'); });
    expect(editing.hidden.join()).toContain('Issue to athlete');
    expect((await both({ 'session-scripts': { script: { script_id: 's1', name: 'Fundamentals', blocks: [1, 2] } } }, async () => { await openFirst(); await press('Make a session plan'); })).notices.join()).toContain('Made the session plan Fundamentals: 2 blocks.');
    const right = await both({ PATCH: { status: 200, changed: true, template_id: 'wt-1', version: 2 } }, async () => { await openFirst(); await press('Looks right: Intent'); });
    expect(right.notices).toContain('status: Recorded as looks right. Saved as version 2.');
    const stale = await both({ PATCH: { status: 409, error: 'Someone saved a newer version. Reload it.' } }, async () => { await openFirst(); await press('Looks right: Intent'); });
    expect(stale.notices.join()).toContain('Someone saved a newer version. Reload it.');
  });

  it('finding one: the open template stays, straight after its own pad, and keeps what is being done in it', async () => {
    const seen = await both({}, async () => {
      await press('Open template', 2); await pick('Athlete', 'a1'); await press('Issue to athlete'); await pick('Find a template', 'circuit');
    });
    expect(seen.words.join(' ')).toContain('1 of 3 templates match. The open template stays in the list.');
    expect(seen.offers.join()).toContain('Confirm issue');
    const box = await open('new', WorkoutTemplatesPage, PADS);
    await openFirst();
    const pads = [...box.querySelectorAll('.pads > *')];
    expect(pads.map((one) => one.className)).toEqual(['pad', 'mat-leather board', 'pad', 'pad']);
    const picker = screen.getByLabelText('Athlete');
    await pick('Find a template', 'circuit');
    expect(screen.getByLabelText('Athlete')).toBe(picker);
  });
});

describe('the keyboard, and the app\'s bars', () => {
  const scrolled = jest.fn();
  beforeEach(() => { scrolled.mockClear(); Element.prototype.scrollIntoView = function moved(this: Element, how?: unknown) { scrolled(this, how); }; });
  afterEach(() => { delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView; });

  it('says nothing of the whole page, which would be taken off Page Down', () => {
    for (const file of ['page.tsx', 'PlansRoom.module.css', '../workout-templates/page.tsx', '../workout-templates/TemplatesRoom.module.css']) {
      const text = readFileSync(path.join(__dirname, file), 'utf8');
      expect(text).not.toContain('scroll-padding');
      if (file.endsWith('.css')) expect(text).toMatch(/scroll-margin-block: min\(280px, 60vh\) min\(110px, 20vh\);/);
    }
  });

  it.each([['new', 1], ['old', 0]] as const)('in the %s look, Tab onto a date or a box of several lines clears the bars, and no other key or field does', async (look, times) => {
    await open(look, ClassPlansPage, PLANS);
    await press('Open plan'); await press('Start an athlete on this plan');
    const date = screen.getByLabelText('First day of the first block');
    fireEvent.keyUp(date, { key: '1' });
    fireEvent.keyUp(screen.getByLabelText('Which athlete'), { key: 'Tab' });
    expect(scrolled).not.toHaveBeenCalled();
    fireEvent.keyUp(date, { key: 'Tab' });
    expect(scrolled).toHaveBeenCalledTimes(times);
    if (times) expect(scrolled).toHaveBeenCalledWith(date, { block: 'nearest' });

    await open(look, WorkoutTemplatesPage, PADS);
    await press('Open template'); await press('Edit: Fundamentals');
    scrolled.mockClear();
    const words = document.querySelector('textarea')!;
    fireEvent.keyUp(words, { key: 'Tab' });
    expect(scrolled).toHaveBeenCalledTimes(times);
  });
});
