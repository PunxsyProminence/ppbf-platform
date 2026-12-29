/**
 * @jest-environment jsdom
 */

// JUMP TEST AND SKILL RATINGS IN BOTH LOOKS, through the page itself with its own four panels (issue #3131): one server,
// two drawings, the same words, choices, notices and requests, in the same order. The old look picks a rating from a
// list and the new one from a box; what can be picked, and what is picked, is compared as one thing.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CoachAssessmentsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const LEVELS = [
  { level: 1, label: 'Learning', description: "Can't do it yet without step-by-step coaching" }, { level: 2, label: 'Developing', description: 'Does it in slow drills, with mistakes' },
  { level: 3, label: 'Solid', description: 'Does it right in drills at full speed' }, { level: 4, label: 'Applies', description: 'Uses it under pressure in partner work or sparring' },
  { level: 5, label: 'Sharp', description: 'Uses it automatically in hard sparring and bouts, and adapts it' },
];
const side = (assessment_id: string, level: number, label: string) => ({ assessment_id, level, label, administered_on: '2026-10-01', rated_by: 'you' });
const past = (assessment_id: string, kind: string, protocol_id: string, value: number, more: object = {}) => ({ assessment_id, kind, protocol_id, value, administered_on: '2026-10-02', skill_family_id: null, note: '', ...more });
const RECORD = {
  jump_protocols: [
    { protocol_id: 'cmj', name: 'Countermovement jump height', summary: 'Jump up.', equipment: 'Jump app' },
    { protocol_id: 'broad', name: 'Standing broad jump distance', summary: 'Jump forward.', equipment: '' },
  ],
  timed_protocols: [{ protocol_id: 'five', name: '505', summary: 'Turn once.', equipment: 'Cones', sided: true, best_of: 2, max_seconds: 60 }],
  timing_methods: [{ id: 'stopwatch', label: 'Stopwatch' }],
  skill_families: [{ skill_family_id: 'SKILL-01', name: 'Stance / Guard / Reset' }, { skill_family_id: 'SKILL-02', name: 'Jab System' }],
  rating_levels: LEVELS,
  history: [
    past('h1', 'jump', 'cmj', 41.5, { note: 'On the mat' }), past('h2', 'skill_rating', 'ppbf-skill-rating-skill-02', 2, { skill_family_id: 'SKILL-02' }),
    past('h3', 'shuttle', 'ppbf-shuttle-20m', 6, { shuttle: 3 }), past('h4', 'timed', 'five', 2.41, { assessor_role: 'coach', timing: { method: 'stopwatch', side: 'left' } }),
  ],
  history_truncated: true,
  skill_ratings_went_back: [
    { skill_family_id: 'SKILL-02', skill_family_name: 'Jab System', compared_with: 'rating_before', earlier: side('e1', 4, 'Applies'), newer: side('n1', 2, 'Developing'), reviews: [{ reviewed_by: 'you', reviewed_at: '2026-10-03', note: 'A hard day' }] },
    { skill_family_id: 'SKILL-01', skill_family_name: 'Stance / Guard / Reset', compared_with: 'same_rater_before', earlier: side('e2', 3, 'Solid'), newer: side('n2', 1, 'Learning') },
  ],
  imported_tests: [
    { protocol_id: 'gait', name: 'Gait speed', summary: 'Walk.', unit: 'm/s', max: 4, entry_note: 'One walk.', loaded: true },
    { protocol_id: 'grip', name: 'Grip', summary: 'Squeeze.', unit: 'kg', max: 90, loaded: false },
  ],
  imported_results: [{ assessment_id: 'i1', protocol_id: 'gait', protocol_version: 2, test_name: 'Gait speed', administered_on: '2026-10-02', value: 1.4, unit: 'm/s' }],
  mobility_tests: [{ protocol_id: 'knee', name: 'Knee to wall', how: 'Lunge.', equipment: '', active: true, usual_unit: 'cm' }, { protocol_id: 'hip', name: 'Hip turn', how: '', equipment: '', active: false, usual_unit: null }],
  mobility_methods: [{ id: 'by_eye', label: 'By eye' }],
  mobility_units: [{ id: 'cm', label: 'cm' }, { id: 'deg', label: 'degrees' }],
  mobility_readings: ['left', 'right'].map((one, i) => ({ assessment_id: `m${i}`, protocol_id: 'knee', test_name: 'Knee to wall', test_active: true, administered_on: '2026-10-02', side: one, value: 9 + i, unit: 'cm', method: 'by_eye', assessor_role: 'coach', note: '', recorded_at: '' })),
  mobility_readings_truncated: false,
};
const NOTHING_YET = { ...RECORD, history: [], history_truncated: false, skill_ratings_went_back: [], imported_tests: [], imported_results: [], mobility_tests: [], mobility_readings: [] };
const REQUESTS = [
  { request_id: 'r1', athlete_id: 'a1', request_kind: 'physical_test', prompt_text: 'Jump again', capture_hint: 'On the mat', due_on: '2026-10-20', priority: 'high', protocol_id: 'cmj' },
  { request_id: 'r2', athlete_id: 'a1', request_kind: 'skill_rubric', prompt_text: 'Rate the guard', capture_hint: '', due_on: null, priority: 'low', protocol_id: null },
  { request_id: 'r3', athlete_id: 'a1', request_kind: 'physical_test', prompt_text: 'Broad jump', capture_hint: '', due_on: null, priority: 'low', protocol_id: 'broad' },
];
const ROSTER = [{ athlete_id: 'a1', full_name: 'Ana Boxer' }, { athlete_id: 'a2', full_name: 'Ben Boxer' }];

type Read = object | 'fails' | 'waiting';
interface Server { roster?: Read; record?: Read; again?: Read; requests?: Read; between?: Read; save?: 'saved' | 'refused' | 'lost' | 'waiting'; close?: 'closed' | 'refused' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  let wrote = false;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (url.endsWith('/auth/session')) return answer({}, 401);
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const read = (what: Read) => (what === 'waiting' ? new Promise(() => {}) : what === 'fails' ? answer({}, 500) : answer(what as object));
    if (init?.method === 'PATCH') return server.close === 'refused' ? answer({ error: 'That result is of another test.' }, 400) : answer({ ok: true });
    if (init?.method === 'POST') {
      wrote = true;
      if (server.save === 'waiting') return new Promise(() => {});
      if (server.save === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      return server.save === 'refused' ? answer({ error: 'The test date cannot be in the future.' }, 400) : answer({ ok: true }, 201);
    }
    if (url.endsWith('/coach/athletes')) return read(server.roster ?? { items: ROSTER });
    if (url.includes('/data-collection-requests')) return read(server.requests ?? { requests: REQUESTS });
    if (url.includes('/coach/retest-training')) return read(server.between ?? { athlete_id: url.slice(-2), groups: [], truncated: false });
    return read((wrote && server.again) || server.record || RECORD);
  }) as unknown as typeof fetch;
  const { container } = render(<CoachAssessmentsPage />);
  await settle();
  return container;
}
const pick = async (id = 'a1') => { fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: id } }); await settle(); };
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** Picks a rating the way each look has it: off the list, or by pressing the box. */
function rate(skill: string, level: string) {
  const part = screen.getByLabelText(skill);
  if (part.tagName === 'SELECT') fireEvent.change(part, { target: { value: level } });
  else fireEvent.click(within(part).getAllByRole('radio').find((one) => (one as HTMLInputElement).value === level) as HTMLElement);
}
const plain = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

/** What a skill can be given and what it has now, whichever way it is drawn. */
function ratingsOf(box: HTMLElement) {
  return [...box.querySelectorAll('select[id^="rate-"], [role="radiogroup"]')].map((part) => {
    if (part instanceof HTMLSelectElement) return [part.id, plain(part.labels[0].textContent), [...part.options].map((one) => plain(one.textContent)).join('/'), plain(part.selectedOptions[0].textContent)].join('|');
    const boxes = within(part as HTMLElement).getAllByRole('radio') as HTMLInputElement[];
    const called = box.querySelector(`[id="${part.getAttribute('aria-labelledby')}"]`);
    return [called?.id, plain(called?.textContent), boxes.map((one) => plain(one.labels?.[0].textContent)).join('/'), boxes.filter((one) => one.checked).map((one) => plain(one.labels?.[0].textContent)).join('+')].join('|');
  });
}
/** Every word, every control, every notice and every request; the ratings as above. */
function told(box: HTMLElement) {
  const isRating = (one: Element | null) => Boolean(one?.closest('[role="radiogroup"]') || one?.closest('.field')?.querySelector('select[id^="rate-"]'));
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim() && !isRating(walker.currentNode.parentElement)) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].filter((one) => !isRating(one)).map((one) => [
    one.tagName, one.id, one.getAttribute('aria-label') ?? one.textContent, plain((one as HTMLInputElement).labels?.[0]?.textContent), one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('placeholder'),
    (one as HTMLInputElement).value, (one as HTMLInputElement).checked, (one as HTMLInputElement).disabled, (one as HTMLInputElement).maxLength,
  ].join('|'));
  const notices = [...box.querySelectorAll('[role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  return { words, offers, notices, ratings: ratingsOf(box), asked: asked.map((one) => one.replace(/"request_key":"[^"]+"/, '"request_key"')) };
}
async function bothWays(server: Server, then: () => Promise<void> = () => pick()) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('#table') !== null).toBe(look === 'new');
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
    ['nobody chosen', {}, 'OPTION Choose an athlete'],
    ['the roster on its way', { roster: 'waiting' }, 'OPTION Loading your athletes...'],
    ['a roster that failed', { roster: 'fails' }, 'P Your athletes could not be loaded. This is not a statement that you have none — reload and try again.'],
    ['a gym with nobody in it', { roster: { items: [] } }, 'P There are no active athletes in your gym yet.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    expect((await bothWays(server, async () => {})).words).toContain(says);
  });

  it.each([
    ['a record of every kind', {}, 'SPAN Level '],
    ['nothing recorded yet', { record: NOTHING_YET, requests: { requests: [] } }, 'P Nothing recorded yet.'],
    ['everything on its way', { record: 'waiting', requests: 'waiting', between: 'waiting' }, 'P Loading speed tests...'],
    ['nothing that could be read', { record: 'fails', requests: 'fails', between: 'fails' }, 'P The open requests could not be loaded. Open requests may exist that are not shown here.'],
    ['ratings that could not be checked', { record: { ...RECORD, skill_ratings_went_back: undefined } }, 'P Could not check whether a rating is lower than an earlier one.'],
    ['other tests that could not be loaded', { record: { ...RECORD, imported_unavailable: true } }, 'P These tests could not be loaded. Refresh to try again.'],
  ] as [string, Server, string][])('with an athlete chosen: %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toHaveLength(6);
  });

  it.each([
    ['saved', {}, 'status 2 ratings saved.'],
    ['refused', { save: 'refused' }, 'alert The test date cannot be in the future.'],
    ['lost', { save: 'lost' }, 'alert Not saved: the server could not be reached.'],
    ['on its way', { save: 'waiting' }, ''],
    ['saved, and not read again', { again: 'fails' }, 'status 2 ratings saved. The history could not be reloaded; refresh to see it.'],
  ] as [string, Server, string][])('with ratings that are %s', async (_what, server, says) => {
    const seen = await bothWays(server, async () => { await pick(); rate('Jab System', '2'); rate('Stance / Guard / Reset', '5'); rate('Stance / Guard / Reset', '4'); type('Rating date (blank = today)', '2026-10-05'); await press('Save ratings'); });
    if (says) expect(seen.notices).toContain(says);
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toEqual(['POST /api/pilot/coach/assessments {"athlete_id":"a1","kind":"skill_ratings","ratings":[{"skill_family_id":"SKILL-02","level":2},{"skill_family_id":"SKILL-01","level":4}],"administered_on":"2026-10-05","note":""}']);
    // What was not saved is still picked.
    if (!/saved\./.test(says) || says.startsWith('alert')) expect(seen.ratings.map((one) => one.split('|')[3])).toEqual(['4 Applies', '2 Developing']);
  });

  it('with nothing picked, or a rating taken back: nothing is sent', async () => {
    const seen = await bothWays({}, async () => { await pick(); rate('Jab System', '2'); rate('Jab System', ''); await press('Save ratings'); });
    expect(seen.notices).toContain('alert Rate at least one skill family.');
    expect(seen.ratings[1]).toBe('rate-SKILL-02|Jab System|Not rated/1 Learning/2 Developing/3 Solid/4 Applies/5 Sharp|Not rated');
    expect(seen.asked.some((one) => one.startsWith('POST'))).toBe(false);
  });

  it('with a jump saved, and one with no number', async () => {
    const seen = await bothWays({}, async () => { await pick(); type('Best of 3 (cm)', '40'); await press('Save jump'); });
    expect(seen.notices).toContain('status Jump saved.');
    expect((await bothWays({}, async () => { await pick(); await press('Save jump'); })).notices).toContain('alert Enter the best result in centimetres.');
  });

  it('with a pair marked reviewed', async () => {
    const seen = await bothWays({}, async () => { await pick(); await press('Add another review'); type('What do you make of it? For example a hard day, a different standard or a real change. (optional)', 'Tired'); await press('Save'); });
    expect(seen.notices).toContain('status Marked reviewed.');
  });

  it('with a request closed, or refused', async () => {
    const close = async () => { await pick(); await press('Close request'); fireEvent.click(screen.getByRole('radio', { name: /41\.5$/ })); await press('Close request'); };
    expect((await bothWays({}, close)).notices).toContain('status Request closed.');
    expect((await bothWays({ close: 'refused' }, close)).notices).toContain('alert That result is of another test.');
  });

  it('with another athlete chosen: every draft of the first is gone', async () => {
    const seen = await bothWays({}, async () => { await pick(); rate('Jab System', '5'); type('Best of 3 (cm)', '62'); await pick('a2'); });
    expect(seen.ratings.every((one) => one.endsWith('|Not rated'))).toBe(true);
    expect(seen.words.join()).not.toContain('for Ana Boxer');
  });
});

describe('the judge\'s card', () => {
  it('has one box picked on every line, and says Not rated in words where nothing was scored', async () => {
    await open('new', {});
    await pick();
    rate('Jab System', '3');
    const lines = screen.getAllByRole('radiogroup');
    expect(lines.map((line) => within(line).getAllByRole('radio', { checked: true }).map((one) => (one as HTMLInputElement).labels?.[0].textContent))).toEqual([['Not rated'], ['3 Solid']]);
    expect(within(lines[0]).queryByText('0')).toBeNull();
  });

  it('stays on the table while its own save is read again: the button keeps the keyboard, and another panel its number', async () => {
    await open('new', {});
    await pick();
    fireEvent.change(screen.getByLabelText('Test', { selector: '#importedTest' }), { target: { value: 'gait' } });
    type('Result (m/s)', '1.9');
    rate('Jab System', '3');
    const button = screen.getByRole('button', { name: 'Save ratings' });
    button.focus();
    await press('Save ratings');
    expect(document.activeElement).toBe(button);
    expect((screen.getByLabelText('Result (m/s)') as HTMLInputElement).value).toBe('1.9');
  });

  it('never keeps one athlete\'s sheets for another', async () => {
    const box = await open('new', {});
    await pick();
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'a2' } });
    expect(box.querySelector('[role="radiogroup"]')).toBeNull();
    expect(box.textContent).not.toContain('for Ana Boxer');
    await settle();
    expect(screen.getByText('Skill ratings for Ben Boxer')).toBeTruthy();
  });
});

it.each(['old', 'new'] as const)('stands behind the same door in the %s look', async (look) => {
  const box = await open(look, {});
  expect([...box.querySelectorAll('[data-gate]')].map((one) => one.getAttribute('data-gate'))).toEqual(['coach,admin']);
});
