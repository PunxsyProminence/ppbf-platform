/**
 * @jest-environment jsdom
 */

// DEVELOPMENT PLANS IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls and requests in the same order, for every form of the page: saved, refused, and no answer. page.test.tsx and
// page.olderFocus.test.tsx run in the look everybody sees, so all they promise is held for the new drawing as well.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CoachDevelopmentBlocksPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const EVENT = { kind: 'competition', id: 'cmp-1', name: 'Winter Open', date: '2026-10-20', location: 'Pittsburgh', sanctioning_body: null, status: 'planned' };
const block = (block_id: string, title: string, more: object = {}) => ({
  block_id, athlete_id: 'ath-1', title, training_emphasis: 'Guard recovery off the jab.', starts_on: '2026-09-01', ends_on: '2026-10-13', status: 'draft',
  target_competition_id: null, target_wrestling_event_id: null, target: null, created_by_account_id: 'acct-a', created_by_name: 'Coach Rivera',
  created_at: '2026-08-28T00:00:00.000Z', updated_at: '2026-08-28T00:00:00.000Z', ...more,
});
const BLOCKS = [
  block('blk-1', 'Winter technical block', { status: 'active', target: EVENT }),
  block('blk-2', 'Autumn block', { target: { ...EVENT, id: 'cmp-2', name: 'Fall show', status: 'cancelled' } }),
  block('blk-3', 'Plain block', { status: 'completed' }),
];
const aim = (objective_id: string, objective: string) => ({ objective_id, block_id: 'blk-1', domain: 'technical', objective, status: 'draft', created_by_account_id: 'acct-a', created_at: '2026-08-28T00:00:00.000Z', updated_at: '2026-08-28T00:00:00.000Z' });
const run = (run_id: string) => ({ run_id, script_id: 'scr-1', script_name: `Plan ${run_id}`, delivered_on: '2026-09-08', run_state: 'completed', delivered_by_account_id: 'acct-a', athletes_present: 9, blocks_completed: 4, deviation_note: 'Ran short.', what_worked: 'The slip line.', what_did_not: 'Ropes.', linked_by_account_id: 'acct-a', linked_at: '2026-09-08T20:00:00.000Z' });
const REVIEW = { review_id: 'rev-1', block_id: 'blk-1', adherence_state: 'under_delivered', deviations: 'Two nights off.', reason: 'Snow.', what_worked: 'Rope.', what_did_not: 'Mitts.', next_adjustment: 'Shorter.', reviewed_by_account_id: 'acct-a', created_at: '2026-10-14T00:00:00.000Z' };
const OUTCOME = { outcome_id: 'out-1', run_id: 'run-1', objective_id: 'obj-1', block_id: 'blk-1', outcome: 'partly_met', note: 'Held it for two rounds.', recorded_by_name: 'Coach Rivera', recorded_at: '2026-09-08T21:00:00.000Z', script_name: 'Plan run-1', delivered_on: '2026-09-08' };
const GAP = { gap_id: 'gap-1', gap_type: 'technique', gap_description: 'Drops the right hand after the jab.', severity: 'medium', status: 'identified', created_at: '2026-09-10T16:00:00.000Z' };
const TEMPLATE = { id: 'power', name: 'Power', title: 'Power block', emphasis: 'Strength into speed.', evidence: [{ tag: 'PS', text: 'A strike can happen in under 300 ms.' }] };

type Answered = 'saved' | 'refused' | 'lost' | 'waiting' | 'broken';
interface Server { write?: Answered; fails?: RegExp; waits?: RegExp; failsAfterWrite?: boolean; empty?: boolean; noBlocks?: boolean; adult?: boolean; arrives?: object; roster?: object[]; blocks?: object[] }
let server: Server = {};
let asked: string[] = [];
let answerNow: () => void = () => {};
/** The writes still out (a server that is 'waiting'), oldest first, and the same for the reads it holds back. */
let writesOut: ((how: 'saved' | 'refused' | 'lost' | 'broken') => void)[] = [];
let readsOut: (() => void)[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', now: Server, pick = 'ath-1') {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  server = now;
  asked = [];
  writesOut = [];
  readsOut = [];
  let wrote = false;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const method = init?.method ?? 'GET';
    // The shell asks who is signed in; that is not this page's.
    if (url.includes('/auth/session')) return Promise.resolve({ ok: false, status: 401, json: async () => ({}) });
    asked.push(`${method} ${url} ${String(init?.body ?? '')}`);
    if (method !== 'GET') {
      wrote = true;
      if (server.write === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (server.write === 'refused') return answer({ error: 'The server says no.' }, 400);
      if (server.write === 'broken') return answer({ error: 'Internal error.' }, 500);
      if (server.write === 'waiting') return new Promise((resolve, reject) => {
        const as = (how: 'saved' | 'refused' | 'lost' | 'broken') => (how === 'lost' ? reject(new TypeError('Failed to fetch')) : how === 'broken' ? resolve(answer({ error: 'Internal error.' }, 500)) : resolve(how === 'saved' ? answer({ ok: true }) : answer({ error: 'The server says no.' }, 400)));
        writesOut.push(as);
        answerNow = () => as('saved');
      });
      return answer({ ok: true, created: true });
    }
    if (server.fails?.test(url) || (wrote && server.failsAfterWrite)) return answer({}, 503);
    if (server.waits?.test(url)) return new Promise((resolve) => { readsOut.push(() => resolve(read(url))); });
    return read(url);
  }) as unknown as typeof fetch;
  const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
  function read(url: string) {
    const has = <T,>(rows: T[]) => (server.empty ? [] : rows);
    if (url.includes('/coach/athletes')) return answer({ items: server.roster ?? [{ athlete_id: 'ath-1', full_name: LONG }, { athlete_id: 'ath-2', full_name: 'Marcus Webb' }] });
    if (url.includes('-templates')) return answer({ athlete_is_adult: server.adult ?? true, templates: (server.adult ?? true) || url.includes('minor_opt_in') ? [TEMPLATE] : [] });
    if (url.includes('domains=options')) return answer({ domains: ['technical', 'mental'] });
    if (url.includes('targets=options')) return answer({ options: has([EVENT]) });
    if (url.includes('runs=options')) return answer({ runs: has([run('run-1'), run('run-2')]), has_more: true });
    if (url.includes('/development-block-objectives')) return answer({ objectives: has([aim('obj-1', 'Jab off the back foot.'), aim('obj-2', 'Slip, then answer.')]) });
    if (url.includes('/development-blocks')) return answer({ blocks: url.includes('ath-1') && !server.noBlocks ? ([...(server.blocks ?? BLOCKS), ...(wrote && server.arrives ? [server.arrives] : [])]) : [] });
    if (url.includes('/block-review')) return answer({ reviews: has([REVIEW]), evidence: [{ key: 'a', label: 'Training attempts recorded', recorded: 3, openInWindow: 1, recent: [{ when: '2026-09-09', detail: 'Rope' }] }] });
    if (url.includes('/session-objective-links')) return answer({ objectives: has([aim('obj-1', 'Jab off the back foot.'), aim('obj-2', 'Slip, then answer.')]), links: [{ run_id: 'run-1', objective_id: 'obj-1', linked_by_account_id: 'acct-a' }] });
    if (url.includes('/session-block-links')) return answer({ sessions: has([run('run-1')]) });
    if (url.includes('/session-objective-outcomes')) return answer({ outcomes: has([OUTCOME]) });
    if (url.includes('/progression/gaps')) return answer({ items: [GAP] });
    throw new Error(`Nobody answers ${url}`);
  }
  const { container } = render(<CoachDevelopmentBlocksPage />);
  await settle();
  if (pick) await choose('Which athlete', pick);
  return container;
}
const sheet = (title: string) => within([...document.querySelectorAll('li')].find((one) => one.textContent?.includes(title)) as HTMLElement);
const press = async (name: string | RegExp, on = sheet('Winter technical block')) => { fireEvent.click(on.getAllByRole('button', { name })[0]); await settle(); };
const type = (label: string | RegExp, value: string, nth = 0) => fireEvent.change(screen.getAllByLabelText(label)[nth], { target: { value } });
async function choose(label: string | RegExp, value: string, nth = 0) { type(label, value, nth); await settle(); }
const answerOldest = async (how: 'saved' | 'refused' | 'lost' | 'broken') => { await act(async () => { writesOut.shift()?.(how); }); await settle(); };
const all = within(document.body);
const openAll = async () => { for (const panel of ['Sessions', 'Plan vs actual', 'Edit block', 'Objectives']) await press(panel); };
const newPlan = () => { type('Title', 'Spring block'); type('Training emphasis', 'Feet first.'); type('Starts on', '2027-03-01'); type('Ends on', '2027-04-01'); };

/** What the last press came to, wherever the look puts it. */
const answered = () => [...document.querySelectorAll('.answer [role="status"], .answer [role="alert"] p, form.space-y-\\[var\\(--s4\\)\\] ~ p, form.space-y-\\[var\\(--s4\\)\\] ~ div p')].map((one) => one.textContent);
/** Every word with the kind of part it stands in, every control as it stands, what is wired to what, and every request. */
function told(box: HTMLElement) {
  const said = [...box.querySelectorAll('.answer, form.space-y-\\[var\\(--s4\\)\\] ~ p, form.space-y-\\[var\\(--s4\\)\\] ~ div')];
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim() && !said.some((one) => one.contains(walker.currentNode))) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const controls = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.id, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('placeholder'), (one as HTMLInputElement).value,
    (one as HTMLInputElement).disabled, (one as HTMLInputElement).readOnly, (one as HTMLInputElement).checked, one.getAttribute('aria-disabled'), one.getAttribute('aria-expanded'), one.getAttribute('aria-pressed'), one.getAttribute('aria-describedby'),
  ].join('|'));
  const named = [...box.querySelectorAll('label[for], section[aria-label], .badge, [role]')].filter((one) => !said.some((a) => a.contains(one))).map((one) => [one.getAttribute('for'), one.getAttribute('aria-label'), one.getAttribute('role'), one.textContent].join('|'));
  return { words, controls, named, answered: answered(), asked: [...asked] };
}
async function bothWays(now: Server, then: () => Promise<void> = async () => {}, pick = 'ath-1') {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, now, pick);
    expect(box.querySelector('.room > .top') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

afterEach(() => { cleanup(); window.localStorage.clear(); });

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['nobody chosen', {}, '', 'OPTION Choose an athlete'],
    ['athletes on their way', { waits: /coach\/athletes/ }, '', 'OPTION Loading your athletes...'],
    ['athletes that could not be read', { fails: /coach\/athletes/ }, '', 'P Your athletes could not be loaded, so there is nobody to choose. This is not a statement that your gym has none — reload and try again.'],
    ['a gym with nobody in it', { roster: [] }, '', 'P There are no active athletes in your gym yet, so there is nobody to plan for. An administrator adds athletes to the gym.'],
    ['three blocks, a long name, and what the page proposes', {}, 'ath-1', 'P Proposed route changes'],
    ['blocks on their way', { waits: /development-blocks\?athlete/ }, 'ath-1', 'P Loading plans...'],
    ['blocks that could not be read', { fails: /development-blocks\?athlete/ }, 'ath-1', "P This athlete's blocks could not be read. This is not a statement that they have none — do not write a new one over a plan you cannot see."],
    ['no block yet', { noBlocks: true }, 'ath-1', 'P No development plan has been written for this athlete yet.'],
    ['an athlete under 18', { adult: false }, 'ath-1', "LABEL Show block templates for this athlete (under 18 or no date of birth on file). Template numbers are adult starting points; set this athlete's limits yourself."],
    ['templates and events that could not be read', { fails: /-templates|targets=options/ }, 'ath-1', 'P Block templates could not be loaded. You can still write the block yourself.'],
    ['gaps that could not be read', { fails: /gaps/ }, 'ath-1', "P Proposals unavailable: this athlete's gaps or objectives could not be read, so nothing is proposed from them."],
  ] as [string, Server, string, string][])('with %s', async (_what, now, pick, says) => {
    expect((await bothWays(now, undefined, pick)).words).toContain(says);
  });

  it.each([
    ['everything in them', {}, 'P Ran short.'],
    ['nothing in them', { empty: true }, 'P No session has been linked to this block yet.'],
    ['nothing that could be read', { fails: /block-links|objective-links|outcomes|block-review|block-objectives/ }, 'P The record for this block could not be read. This is not a statement that nothing was recorded — nobody could look.'],
    ['everything on its way', { waits: /block-links|objective-links|outcomes|block-review|objectives\?block/ }, 'P Loading linked sessions...'],
  ] as [string, Server, string][])('with every panel open and %s', async (_what, now, says) => {
    const seen = await bothWays(now, openAll);
    expect(seen.words).toContain(says);
    expect(seen.controls.length).toBeGreaterThan(20);
  });

  it('with a template put in the form, and its notes', async () => {
    const seen = await bothWays({}, () => choose('Start from a template (optional)', 'power'));
    expect(seen.controls.join()).toContain('|Power block|');
    expect(seen.words).toContain('P Evidence notes: ');
  });
});

/** Every form and every press of the page that writes. */
const WRITES: [string, string, () => Promise<void>][] = [
  ['a new plan', '', async () => { newPlan(); await press('Save plan', all); }],
  ['an edit', 'edit', async () => { await press('Edit block'); type('Title', 'Winter block', 1); await press('Save changes'); }],
  ['an event chosen', 'target', () => choose('Change what this block is preparing for', 'competition:cmp-1', 1)],
  ['an event cleared', 'target', () => choose('Change what this block is preparing for', '')],
  ['a session linked', 'sessions', async () => { await press('Sessions'); await choose('Link a session', 'run-2'); }],
  ['a session unlinked', 'sessions', async () => { await press('Sessions'); await press('Unlink'); }],
  ['an objective marked', 'sessions', async () => { await press('Sessions'); await press(/^Not marked/); }],
  ['a mark taken back', 'sessions', async () => { await press('Sessions'); await press(/^Addressed/); }],
  ['an outcome', 'own', async () => { await press('Sessions'); await choose(/^Record a new outcome/, 'met'); await press('Record outcome'); }],
  ['a review', 'review', async () => { await press('Plan vs actual'); type('How did it go', 'not_delivered'); type('Why', 'Snow again.'); await press('Record review'); }],
  ['a new objective', 'objectives', async () => { await press('Objectives'); type('Domain', 'mental'); type('What this is trying to move', 'Breathes out.'); await press('Add objective'); }],
  ['an objective moved', 'objectives', async () => { await press('Objectives'); await choose('Objective status', 'active'); }],
  ['a proposed end date', 'route', () => press('Apply: change end date')],
  ['a proposed objective', 'route', async () => { await choose('Domain for this objective', 'mental'); await press('Apply: add draft objective'); }],
];

const MAY_BE_IN = ['an edit', 'an event chosen', 'an event cleared', 'a proposed end date', 'a proposed objective'];
describe.each(WRITES)('%s', (what, _where, send) => {
  it.each([
    ['saved', { write: 'saved' }], ['refused', { write: 'refused' }], ['not answered', { write: 'lost' }],
    ['not answered, and the list not read again', { write: 'lost', failsAfterWrite: true }], ['saved, and the list not read again', { write: 'saved', failsAfterWrite: true }],
  ] as [string, Server][])('%s: the same requests in the same order, the same words', async (how, now) => {
    const seen = await bothWays(now, send);
    expect(seen.asked.filter((one) => !one.startsWith('GET'))).toHaveLength(1);
    if (what === 'an outcome') { expect(seen.words.join()).toMatch(/Outcome recorded\.|The server says no\.|The outcome could not be recorded|could not be read/); return; }
    expect(seen.answered).toHaveLength(1);
    const typed = { 'a new plan': '|Spring block|', 'an edit': '|Winter block|', 'a review': '|Snow again.|', 'a new objective': '|Breathes out.|' }[what];
    if (typed && !how.startsWith('saved')) expect(seen.controls.join()).toContain(typed);
    if (how === 'refused') expect(seen.answered).toEqual(['The server says no.']);
    if (how.startsWith('not answered')) expect(seen.answered[0]).toMatch(MAY_BE_IN.includes(what) ? /^It is not known whether that was saved\./ : /reply was lost|could not be saved/);
  });
  // The server can fail after it has saved, so its error says no more than no answer does, and the page looks as it does then.
  // An outcome is saved by a part of its own (components/SessionObjectiveOutcomes.tsx), which still says the server's words.
  if (what !== 'an outcome') it('met with a server error: the same words and the same reads as with no answer at all', async () => {
    const broken = await bothWays({ write: 'broken' }, send);
    const lost = await bothWays({ write: 'lost' }, send);
    expect([broken.answered, broken.asked]).toEqual([lost.answered, lost.asked]);
    expect(broken.words.join()).not.toContain('Internal error.');
  });
});

it('a new plan not confirmed: the next press looks and does not send, in both looks', async () => {
  const seen = await bothWays({ write: 'lost', failsAfterWrite: true }, async () => { newPlan(); await press('Save plan', all); await press('Save plan', all); });
  expect(seen.asked.filter((one) => one.startsWith('POST'))).toHaveLength(1);
  expect(seen.answered).toEqual(['The reply was lost and the list could not be re-read. Check the list before saving again.']);
  expect(seen.controls.join()).toContain('|Spring block|');
});
it('a new plan whose reply was lost but which is there, in both looks', async () => {
  const seen = await bothWays({ write: 'lost', arrives: block('blk-9', 'Spring block', { starts_on: '2027-03-01', ends_on: '2027-04-01' }) }, async () => { newPlan(); await press('Save plan', all); });
  expect(seen.answered).toEqual(['The reply was lost, but the block was saved. It is in the list below.']);
});

describe('the new table', () => {
  const answer = () => document.querySelector('.answer') as HTMLElement;

  it.each(WRITES.filter(([, where]) => where !== 'own'))('puts the answer to %s beside what was pressed, and brings a refusal into sight', async (what, where, send) => {
    const seen = jest.fn();
    Element.prototype.scrollIntoView = seen;
    try {
      await open('new', { write: 'refused' });
      await send();
      expect(document.querySelectorAll('.answer')).toHaveLength(1);
      expect(within(answer()).getByRole('alert').textContent).toBe('The server says no.');
      expect(seen.mock.contexts).toEqual([answer()]);
      if (!where) { expect(answer().parentElement?.classList).toContain('tray'); return; }
      // An event is chosen on the second block, and is answered there.
      expect(answer().closest('li')?.textContent).toContain(what === 'an event chosen' ? 'Autumn block' : 'Winter technical block');
      const before = answer().previousElementSibling as HTMLElement;
      const beside = { route: 'Proposed route changes', target: 'Preparing for', sessions: 'Sessions that worked this plan', review: 'Plan versus what was recorded', edit: 'Save changes', objectives: 'Hide objectives' }[where] as string;
      expect(before.textContent).toContain(beside);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('names the block when its sheet is not on the table any more', async () => {
    await open('new', { write: 'saved', failsAfterWrite: true });
    await choose('Change what this block is preparing for', '');
    expect(answer().textContent).toBe('Winter technical blockTarget cleared.');
    expect(screen.getByText(/blocks could not be read/)).toBeTruthy();
  });

  it('puts a late answer where it was asked for, not where the coach is now', async () => {
    await open('new', { write: 'waiting' });
    await press('Edit block');
    await press('Save changes');
    await press('Sessions', sheet('Autumn block'));
    await act(async () => { answerNow(); });
    await settle();
    expect(answer().textContent).toBe('Block updated.');
    expect(answer().closest('li')?.textContent).toContain('Winter technical block');
  });

  it('does not move the page under somebody typing somewhere else for a word that all went well', async () => {
    const seen = jest.fn();
    Element.prototype.scrollIntoView = seen;
    try {
      await open('new', { write: 'saved' });
      await press('Plan vs actual');
      await act(async () => { screen.getByLabelText('Why').focus(); });
      await choose('Change what this block is preparing for', 'competition:cmp-1', 1);
      expect(answer().textContent).toBe('Target saved.');
      expect(seen).not.toHaveBeenCalled();
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('keeps the sheets, the box in use and its words while the list is read again, and nothing old can be sent', async () => {
    await open('new', { write: 'saved' });
    await press('Plan vs actual');
    await press('Edit block', sheet('Autumn block'));
    const why = screen.getByLabelText('Why') as HTMLTextAreaElement;
    type('Why', 'Snow, twice.');
    await act(async () => { why.focus(); });
    server = { write: 'saved', waits: /development-blocks\?athlete/ };
    await choose('Change what this block is preparing for', '');
    // Over the sheets, and beside the answer.
    expect(screen.getAllByText('Loading plans...').map((one) => one.parentElement?.className)).toEqual(['record', 'answer']);
    expect(document.activeElement).toBe(why);
    expect(why.value).toBe('Snow, twice.');
    for (const held of ['Save changes', 'Edit block']) screen.getAllByRole('button', { name: held }).forEach((one) => expect((one as HTMLButtonElement).disabled).toBe(true));
    screen.getAllByRole('button', { name: /^Apply/ }).forEach((one) => expect((one as HTMLButtonElement).disabled).toBe(true));
    screen.getAllByLabelText('Change what this block is preparing for').forEach((one) => expect((one as HTMLSelectElement).disabled).toBe(true));
  });

  it("never leaves one athlete's sheets on the table under another's name", async () => {
    const box = await open('new', {});
    expect(box.querySelector('[data-name]')?.getAttribute('data-name')).toBe(LONG);
    server = { waits: /development-blocks\?athlete/ };
    await choose('Which athlete', 'ath-2');
    expect(box.querySelector('[data-name]')?.getAttribute('data-name')).toBe('Marcus Webb');
    expect(screen.queryByText('Winter technical block')).toBeNull();
    expect(screen.getByText('Loading plans...')).toBeTruthy();
  });

  it('has the name of the athlete round every form and every sheet', async () => {
    const box = await open('new', {});
    await openAll();
    const table = box.querySelector('[data-name]') as HTMLElement;
    const outside = [...box.querySelectorAll('.room :is(button, input, textarea, select)')].filter((one) => !table.contains(one));
    expect(outside.map((one) => one.id)).toEqual(['blockAthlete']);
  });

  it('keeps an edit when another block is edited, and an objective when its panel is shut or another is opened', async () => {
    await open('new', {});
    await press('Edit block');
    type('Title', 'Half a thought', 1);
    await press('Edit block', sheet('Autumn block'));
    expect((screen.getAllByLabelText('Title')[1] as HTMLInputElement).value).toBe('Half a thought');
    await press('Objectives');
    type('What this is trying to move', 'Half an aim');
    await press('Objectives', sheet('Autumn block'));
    expect((screen.getByLabelText('What this is trying to move') as HTMLTextAreaElement).value).toBe('');
    await press('Objectives');
    expect((screen.getByLabelText('What this is trying to move') as HTMLTextAreaElement).value).toBe('Half an aim');
    // An edit is shut when the coach goes to another athlete: what is stored can change before they come back.
    await choose('Which athlete', 'ath-2');
    expect(screen.getAllByLabelText('Title')).toHaveLength(1);
    await choose('Which athlete', 'ath-1');
    expect(screen.getAllByLabelText('Title')).toHaveLength(1);
  });

  it('holds a form as it was sent while the request is out', async () => {
    await open('new', { write: 'waiting' });
    await press('Edit block');
    await press('Save changes');
    for (const label of ['Title', 'Training emphasis', 'Starts on', 'Ends on']) expect((screen.getAllByLabelText(label)[1] as HTMLInputElement).readOnly).toBe(true);
    await act(async () => { answerNow(); });
    await press('Objectives');
    type('Domain', 'mental'); type('What this is trying to move', 'Breathes out.');
    await press('Add objective');
    expect((screen.getByLabelText('What this is trying to move') as HTMLTextAreaElement).readOnly).toBe(true);
    // The form for a new block is left open: it is emptied only while it still says what was sent.
    expect((screen.getAllByLabelText('Title')[0] as HTMLInputElement).readOnly).toBe(false);
  });
});

describe.each(['old', 'new'] as const)('an answer that comes late, in the %s look', (look) => {
  const edit = (title: string) => sheet(title).getAllByRole('button').filter((one) => /^(Save changes|Saving…)$/.test(one.textContent ?? ''));
  const box = (id: string) => document.getElementById(id) as HTMLInputElement;
  const ONE_BEFORE = 'It is not known whether something you submitted for the athlete you were on before was saved. Go back to them and check before you send it again.';

  it('an edit left open is shut by a change of athlete, so it cannot put an old end date back', async () => {
    await open(look, { write: 'waiting' });
    await press('Edit block');
    await press('Apply: change end date');
    await choose('Which athlete', 'ath-2');
    server = { write: 'saved', blocks: [{ ...BLOCKS[0], ends_on: '2026-10-20' }, BLOCKS[1]] };
    await answerOldest('saved');
    await choose('Which athlete', 'ath-1');
    expect(edit('Winter technical block')).toEqual([]);
    await press('Edit block');
    expect(box('edit-end-blk-1').value).toBe('2026-10-20');
    await press('Save changes');
    expect(asked.filter((one) => one.startsWith('PATCH')).map((one) => /"ends_on":"([^"]+)"/.exec(one)?.[1])).toEqual(['2026-10-20', undefined]);
  });

  it('a save sends what was typed and nothing else, so what another coach has changed since this page last read the block stays', async () => {
    // Another coach completes it, and nothing on this page has read the list again: the form still says it is active.
    await open(look, {});
    await press('Edit block');
    type('Title', 'Typed here', 1);
    asked = [];
    await press('Save changes');
    expect(JSON.parse(asked.find((one) => one.startsWith('PATCH'))!.split(' ').slice(2).join(' '))).toEqual({ block_id: 'blk-1', title: 'Typed here' });
  });

  it('a value put back after a save nobody answered is sent, for the block may hold the other one', async () => {
    await open(look, { write: 'lost' });
    await press('Edit block');
    fireEvent.change(box('edit-status-blk-1'), { target: { value: 'completed' } });
    await press('Save changes');
    expect(answered()).toEqual(['It is not known whether that was saved. Reload the page and look at this block before you send it again.']);
    server = { write: 'saved' };
    fireEvent.change(box('edit-status-blk-1'), { target: { value: 'active' } });
    asked = [];
    await press('Save changes');
    expect(JSON.parse(asked.find((one) => one.startsWith('PATCH'))!.split(' ').slice(2).join(' '))).toEqual({ block_id: 'blk-1', status: 'active' });
  });

  it('an edit that is open while another coach completes the block shows the rest as it is now, and sends only what was typed in it', async () => {
    await open(look, {});
    await press('Edit block');
    type('Title', 'Typed here', 1);
    // Another coach completes it; the list is read again because of something else on this page.
    server = { blocks: BLOCKS.map((one) => (one.block_id === 'blk-1' ? { ...one, status: 'completed', training_emphasis: 'Words of another coach.' } : one)) };
    await choose('Change what this block is preparing for', '');
    const at = (part: string) => (document.getElementById(`edit-${part}-blk-1`) as HTMLInputElement).value;
    expect([at('title'), at('emphasis'), at('status')]).toEqual(['Typed here', 'Words of another coach.', 'completed']);
    asked = [];
    await press('Save changes');
    const sent = JSON.parse(asked.find((one) => one.startsWith('PATCH'))!.split(' ').slice(2).join(' '));
    expect(sent).toEqual({ block_id: 'blk-1', title: 'Typed here' });
  });
  it('nor the words and the status another coach has changed meanwhile', async () => {
    await open(look, {});
    await press('Edit block');
    await choose('Which athlete', 'ath-2');
    server = { blocks: [{ ...BLOCKS[0], status: 'completed', training_emphasis: 'Words of another coach.' }] };
    await choose('Which athlete', 'ath-1');
    expect(edit('Winter technical block')).toEqual([]);
    await press('Edit block');
    expect([box('edit-status-blk-1').value, box('edit-emphasis-blk-1').value]).toEqual(['completed', 'Words of another coach.']);
  });

  it.each([
    ['ath-2', 'lost'], ['ath-1', 'lost'], ['ath-2', 'broken'], ['ath-1', 'broken'],
  ] as const)('a proposed change with no answer after the coach moved on, now on %s (%s): said of the athlete before, and never of the wrong one', async (then, how) => {
    const page = await open(look, { write: 'waiting' });
    await press('Apply: change end date');
    await choose('Which athlete', 'ath-2');
    if (then === 'ath-1') await choose('Which athlete', 'ath-1');
    await answerOldest(how);
    expect(answered()).toEqual([then === 'ath-2' ? ONE_BEFORE : 'It is not known whether that was saved. Reload the page and look at this block before you send it again.']);
    if (then === 'ath-2') expect(page.textContent).not.toMatch(/Winter technical block|did not go through|look at this block/);
  });

  it.each(['ath-2', 'ath-1'] as const)('a proposed change that is refused after the coach moved on, now on %s: said, and never of the wrong one', async (then) => {
    const page = await open(look, { write: 'waiting' });
    await press('Apply: change end date');
    await choose('Which athlete', 'ath-2');
    if (then === 'ath-1') await choose('Which athlete', 'ath-1');
    await answerOldest('refused');
    expect(answered()).toHaveLength(1);
    if (then === 'ath-2') {
      expect(answered()).toEqual(['Something you submitted for the athlete you were on before did not go through. Go back to them and check.']);
      expect(page.textContent).not.toMatch(/Winter technical block|not known whether/);
    } else expect(answered()[0]).not.toMatch(/did not go through|not known whether/);
  });

  it('an objective that is sent says so on its own block, and on no other', async () => {
    await open(look, { write: 'waiting' });
    await press('Objectives');
    type('Domain', 'mental'); type('What this is trying to move', 'Breathes out.');
    await press('Add objective');
    expect(sheet('Winter technical block').getByRole('button', { name: 'Saving…' })).toBeTruthy();
    await press('Objectives', sheet('Autumn block'));
    const other = sheet('Autumn block').getByRole('button', { name: 'Add objective' }) as HTMLButtonElement;
    // One at a time, as ever; but nothing says that this one is on its way, and its boxes take words.
    expect(other.disabled).toBe(true);
    expect([box('obj-domain-blk-2').disabled, box('obj-text-blk-2').readOnly]).toEqual([false, false]);
  });
});

describe('two blocks at once on the new table', () => {
  const beside = () => [...document.querySelectorAll('.answer')].map((one) => [one.closest('li')?.querySelector('.called')?.textContent ?? 'the tray', one.textContent]);

  it('an edit that is sent holds its own form and says so there, and the other goes on taking words', async () => {
    await open('new', { write: 'waiting' });
    await press('Edit block');
    await press('Edit block', sheet('Autumn block'));
    await press('Save changes');
    expect(sheet('Winter technical block').getByRole('button', { name: 'Saving…' })).toBeTruthy();
    expect((sheet('Autumn block').getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
    const held = (id: string) => ['title', 'emphasis', 'start', 'end'].map((part) => (document.getElementById(`edit-${part}-${id}`) as HTMLInputElement).readOnly);
    expect([held('blk-1'), held('blk-2')]).toEqual([[true, true, true, true], [false, false, false, false]]);
    expect(['blk-1', 'blk-2'].map((id) => (document.getElementById(`edit-status-${id}`) as HTMLSelectElement).disabled)).toEqual([true, false]);
    fireEvent.change(document.getElementById('edit-title-blk-2') as HTMLElement, { target: { value: 'Typed meanwhile' } });
    await answerOldest('saved');
    expect((document.getElementById('edit-title-blk-2') as HTMLInputElement).value).toBe('Typed meanwhile');
    expect(document.getElementById('edit-title-blk-1')).toBeNull();
    expect((sheet('Autumn block').getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each(['the refusal first', 'the good word first'])('a refusal stays with its block when another block is answered: %s', async (order) => {
    await open('new', { write: 'waiting' });
    await press('Edit block');
    await press('Plan vs actual', sheet('Autumn block'));
    await press('Save changes');
    await press('Record review', sheet('Autumn block'));
    if (order === 'the good word first') writesOut.reverse();
    await answerOldest(order === 'the good word first' ? 'saved' : 'refused');
    await answerOldest(order === 'the good word first' ? 'refused' : 'saved');
    expect(beside()).toEqual([['Winter technical block', 'The server says no.'], ['Autumn block', 'Review recorded.']]);
  });

  it('says beside the good word that the list is still being read, for as long as the sheet may be out of date', async () => {
    await open('new', { write: 'saved' });
    await press('Edit block');
    server = { write: 'saved', waits: /development-blocks\?athlete/ };
    await press('Save changes');
    expect(beside()).toEqual([['Winter technical block', 'Block updated.Loading plans...']]);
    await act(async () => { readsOut.forEach((go) => go()); });
    await settle();
    expect(beside()).toEqual([['Winter technical block', 'Block updated.']]);
  });

  it('works the proposals out from the newest list when an objective is answered after a block was made active', async () => {
    await open('new', { write: 'waiting' });
    await press('Objectives');
    type('Domain', 'mental'); type('What this is trying to move', 'Breathes out.');
    await press('Add objective');
    await press('Edit block', sheet('Autumn block'));
    await press('Save changes', sheet('Autumn block'));
    server = { write: 'waiting', blocks: [BLOCKS[0], { ...BLOCKS[1], status: 'active' }, BLOCKS[2]] };
    writesOut.reverse();
    await answerOldest('saved');
    const proposed = () => screen.queryAllByRole('region', { name: /^Proposed route changes/ }).map((one) => one.getAttribute('aria-label'));
    expect(proposed()).toEqual(['Proposed route changes: Winter technical block', 'Proposed route changes: Autumn block']);
    await answerOldest('saved');
    expect(proposed()).toEqual(['Proposed route changes: Winter technical block', 'Proposed route changes: Autumn block']);
  });
});

it.each(['old', 'new'] as const)('stands behind the same door in the %s look', async (look) => {
  const box = await open(look, {});
  expect([...box.querySelectorAll('[data-gate]')].map((one) => one.getAttribute('data-gate'))).toEqual(['coach,admin']);
});
