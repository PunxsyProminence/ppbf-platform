/**
 * @jest-environment jsdom
 */

// THE DECISION LOOP IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, notices and requests, in the same order. What the page does with an answer is held in page.test.tsx, which
// reads the page in the look everybody sees.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import DecisionLoopReviewPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));
Object.defineProperty(globalThis, 'crypto', { value: { randomUUID: () => 'one-note' }, configurable: true });

const at = '2026-08-28T22:00:00.000Z';
const recommendation = (id: string, text: string, status: string) => ({ recommendation_id: id, athlete_id: 'ath-1', recommendation_text: text, expected_outcome: `${text} seen by a coach`, status, created_by_account_id: 'x', created_at: at, expires_at: at, decided_by_account_id: null, decided_at: null });
const decision = (id: string, text: string, more: object = {}) => ({ decision_id: id, athlete_id: 'ath-1', recommendation_id: null, decision_text: text, expected_outcome: `${text} held`, decided_by_account_id: 'x', decided_by_role: 'organization_admin', status: 'active', decided_at: at, ...more });
const RECOMMENDATIONS = ['provisional', 'accepted', 'rejected', 'expired', 'superseded'].map((status, i) => recommendation(`r${i}`, `Jab first ${i}`, status));
const DECISIONS = [decision('d1', 'Feet only this week', { medical_status_on_file: 'cleared', medical_status_expires_at: at }), decision('d2', 'Rope, then mitts')];
const NEAR = [
  { near_miss_id: 'n1', athlete_id: 'ath-1', decision_id: null, description: 'Slipped by the steps', severity: 'moderate', detected_by: 'human', created_at: at },
  { near_miss_id: 'n2', athlete_id: 'ath-1', decision_id: null, description: 'Told us it hurts', severity: 'high', detected_by: 'system', created_at: at, metadata: { source: 'athlete_checkin', kind: 'pain_report', pain_score: 6 } },
];
const status = (value: string, effective = value) => ({ status: { status_id: 's', athlete_id: 'ath-1', status: value, restriction_flags: {}, source_reference: 'Form 12', set_by_account_id: 'x', set_by_role: 'organization_admin', effective_at: at, created_at: at }, effectiveStatus: effective });
const OUTCOMES = ['match', 'partial', 'miss', 'confounded'].map((state) => ({ outcome_id: state, decision_id: 'd1', match_state: state, notes: `Said of ${state}` }));
const DRAFT = { previewToken: 'tok', draftId: 'x', status: 'unpersisted_needs_coach_review', recommendationText: 'Slow the last round', expectedOutcome: 'Hands stay high', modelUsed: 'model', citations: [{ chunkId: 'c1', sourceTitle: 'A book', documentName: 'a page' }] };
const CHOICES = { choices: [{ resultId: 'm1', formulaId: 'pace', outputKey: 'rounds', value: 3, unit: 'rounds', computedAt: at, validationState: 'valid', warnings: ['short'], inputObservationIds: ['o1'] }], origins: { r0: { generatedBy: 'x', modelUsed: 'model', sourceFormulaResultId: 'm1', citations: DRAFT.citations } } };

const THREAD = { thread_id: 't1', athlete_id: 'ath-1', created_at: at, guardian_name: 'A Guardian', posts: [{ post_id: 'p1', from: 'guardian', staff_name: null, text: 'Is practice on Saturday?', created_at: at, new_to_me: true }] };

type Way = 'saved' | 'refused' | 'lost' | 'unsaid' | 'waiting';
interface Server { roster?: object[] | 'fails' | 'waiting'; reads?: 'fails' | 'waiting' | 'empty'; medical?: object; outcomes?: object[] | 'fails' | 'waiting'; draft?: 'nobody'; write?: Way; rereads?: 'held' }
const ROSTER = [{ athlete_id: 'ath-1', full_name: 'Ana Boxer', dob: '2015-01-01' }, { athlete_id: 'ath-2', full_name: 'Ben Boxer', dob: '2015-01-01' }, { athlete_id: 'ath-3', full_name: ' ', dob: null }, { athlete_id: 'ath-4', full_name: 'Cy Grown', dob: '1990-01-01' }];
let asked: string[] = [];
let release: (() => void)[] = [];
const sentOf = (all: string[]) => all.filter((one) => one.startsWith('POST') && !one.includes('/auth/session'));
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });

/** What each route says to a write that it kept, as page.test.tsx has it from the routes. */
function kept(url: string, sent: Record<string, unknown>): object {
  if (url.includes('/draft')) return sent.action === 'draft' ? { ok: true, preview: DRAFT } : { ok: true, recommendation: { recommendation_id: 'new', athlete_id: sent.athleteId } };
  if (url.includes('/decide')) return { ok: true, recommendation: { recommendation_id: sent.recommendationId, athlete_id: sent.athleteId, status: sent.decision } };
  if (url.includes('/shadow/decisions')) return { ok: true, decision: { decision_id: 'new', athlete_id: sent.athleteId } };
  if (url.includes('/near-misses')) return { ok: true, nearMiss: { near_miss_id: 'new', athlete_id: sent.athleteId } };
  if (url.includes('/incidents')) return { ok: true, escalation: { escalation_id: 'new', athlete_id: sent.athleteId } };
  if (url.includes('/decision-outcomes')) return { ok: true, outcome: { outcome_id: 'new', decision_id: sent.decisionId } };
  if (url.includes('/parent-tasks')) return { ok: true, task: { due_date: sent.due_date } };
  if (url.includes('/domain-upsert')) return { ok: true, entity_type: sent.entity_type, entity_id: 'new', athlete_id: sent.athlete_id };
  if (url.includes('/family-goals')) return { ok: true, item: { goal_id: 'g1', title: sent.title, support_action: sent.support_action ?? 'Leave at five', target_date: null, state: 'active', completed_at: null, set_by: 'Coach M.', mine_to_change: true } };
  return { ok: true };
}
async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  release = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, code = 200) => Promise.resolve({ ok: code < 400, status: code, json: async () => body });
    const waits = () => new Promise(() => {});
    if (url.endsWith('/auth/session')) return answer({ ok: true }); // who is signed in, asked by the bar's parts
    if (init?.method === 'POST') {
      const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (server.write === 'waiting') return new Promise((resolve) => { release.push(() => void answer({ ok: false, error: 'Refused late.' }, 409).then(resolve)); });
      if (server.write === 'refused') return answer({ ok: false, error: 'That was refused.' }, 409);
      if (server.write === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (server.write === 'unsaid') return Promise.resolve({ ok: true, status: 200, json: async () => { throw new SyntaxError('not json'); } });
      return answer(kept(url, sent));
    }
    if (url.includes('/athletes/list')) return server.roster === 'waiting' ? waits() : server.roster === 'fails' ? answer({}, 500) : answer({ items: server.roster ?? ROSTER });
    if (url.includes('/draft')) return server.draft === 'nobody' ? answer({}, 404) : answer({ ok: true, ...CHOICES });
    if (url.includes('/decision-outcomes')) return server.outcomes === 'waiting' ? waits() : server.outcomes === 'fails' ? answer({}, 500) : answer({ ok: true, outcomes: server.outcomes ?? OUTCOMES });
    if (url.includes('/shadow/')) {
      if (server.reads === 'waiting') return waits();
      if (server.reads === 'fails') return answer({}, 500);
      if (server.rereads === 'held' && url.includes('/medical-status') && sentOf(asked).length > 0) return new Promise((resolve) => { release.push(() => void answer({ ok: true, ...status('cleared') }).then(resolve)); });
      const none = server.reads === 'empty' || !url.includes('ath-1');
      if (url.includes('/medical-status')) return answer({ ok: true, ...(none ? { status: null, effectiveStatus: 'no_record' } : server.medical ?? status('cleared')) });
      if (url.includes('/recommendations')) return answer({ ok: true, recommendations: none ? [] : RECOMMENDATIONS });
      if (url.includes('/decisions')) return answer({ ok: true, decisions: none ? [] : DECISIONS });
      return answer({ ok: true, nearMisses: none ? [] : NEAR });
    }
    if (url.includes('/unread')) return answer({ ok: true, items: [{ athlete_id: 'ath-2', unseen: 2 }] });
    if (url.includes('/family-threads?')) return answer({ ok: true, items: url.includes('ath-1') ? [THREAD] : [] });
    return answer({ ok: true, items: [] });
  }) as unknown as typeof fetch;
  const { container } = render(<DecisionLoopReviewPage />);
  await settle();
  return container;
}
const picker = () => screen.getByLabelText('Athlete') as HTMLSelectElement;
const pick = async (id = 'ath-1') => { fireEvent.change(picker(), { target: { value: id } }); await settle(); };
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
/** Fills in boxes of the section under a heading, by their labels. */
const write = (heading: string, said: Record<string, string>) => {
  const section = within(screen.getByRole('heading', { name: heading }).closest('section') as HTMLElement);
  for (const [label, value] of Object.entries(said)) fireEvent.change(section.getByLabelText(label), { target: { value } });
};

/** Every word with the kind of part it stands in, every control, every notice and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, summary, [tabindex]')].map((one) => [
    one.tagName, one.closest('label')?.querySelector('.t-label')?.textContent ?? one.textContent, one.getAttribute('aria-label'), one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('maxlength'), one.getAttribute('placeholder'),
    (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, one.closest('section')?.querySelector('h2, h3')?.textContent,
  ].join('|'));
  const notices = [...box.querySelectorAll('.badge, [role]')].map((one) => `${one.getAttribute('role')} ${one.className.toString().match(/badge--\w+/) ?? ''} ${one.textContent}`);
  // Sorted, for the three things that stand elsewhere: the outcome's form lies under the decisions, "Incident filed" and
  // the like under the button that was pressed, and the line about the athlete before beside the name.
  return { gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), words: words.sort(), offers: offers.sort(), notices: notices.sort(), asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> = pick) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('.plate') !== null).toBe(look === 'new');
    expect(box.querySelector('.mat-leather') !== null).toBe(look === 'old');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toBe('coach,admin');
  expect(seen[1].words.length).toBeGreaterThan(10);
  expect(seen[1].asked.length).toBeGreaterThan(0);
  return seen[1];
}
beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  const nobody = async () => {};
  it.each([
    ['nobody picked', {}, nobody, 'P Select an athlete to review their decision loop.'],
    ['the roster on its way', { roster: 'waiting' }, nobody, 'P Loading your athletes…'],
    ['a roster that could not be read', { roster: 'fails' }, nobody, "P Couldn't load your athletes."],
    ['nobody on the roster', { roster: [] }, nobody, 'P No athletes on your roster.'],
    ['one of everything', {}, pick, 'P Feet only this week'],
    ['the records on their way', { reads: 'waiting' }, pick, 'P Reading medical administrative status…'],
    ['records that could not be read', { reads: 'fails' }, pick, 'P Recommendations could not be read — not a statement that there are none.'],
    ['nothing on record', { reads: 'empty' }, pick, 'P No medical administrative status recorded yet.'],
    ['a clearance that ran out', { medical: status('cleared', 'cleared_expired') }, pick, 'P This clearance passed its end date.'],
    ['an athlete who is not cleared', { medical: status('not_cleared') }, pick, 'SPAN not_cleared'],
    ['an athlete with no name on file', {}, () => pick('ath-3'), 'OPTION Unnamed athlete'],
    ['a grown athlete, whose family page is closed', {}, () => pick('ath-4'), "H2 Post to the Family's Page"],
    ['a role that may not ask for a draft', { draft: 'nobody' }, pick, 'H2 Recommendations'],
    ['the outcomes of a decision', {}, async () => { await pick(); await press('Load Outcomes'); }, 'P Said of confounded'],
    ['no outcome yet', { outcomes: [] }, async () => { await pick(); await press('Load Outcomes'); }, 'P No outcomes evaluated yet.'],
    ['outcomes on their way', { outcomes: 'waiting' }, async () => { await pick(); await press('Load Outcomes'); }, 'BUTTON Loading outcomes…'],
    ['outcomes that could not be read', { outcomes: 'fails' }, async () => { await pick(); await press('Load Outcomes'); }, 'P Failed to load decision outcomes.'],
    ['a try again after a read that failed', { reads: 'fails' }, async () => { await pick(); await press('Check again'); }, 'P Failed to load medical status.'],
    ['a tap on a family that wrote', {}, () => press('Ben Boxer (2 new)'), 'P No decisions recorded yet.'],
  ] as [string, Server, () => Promise<void>, string][])('with %s', async (_what, server, then, says) => {
    expect((await bothWays(server, then)).words).toContain(says);
  });

  const UNSURE = 'The server did not confirm this. It may or may not have gone through: check before sending it again.';
  const FORMS: [string, () => Promise<void>, string, string][] = [
    ['Accept', () => press('Accept'), '/recommendations/decide', 'Recommendation accepted.'],
    ['Reject', () => press('Reject'), '/recommendations/decide', 'Recommendation rejected.'],
    ['a decision', async () => { write('Decisions', { 'Link to recommendation (optional)': 'r1', 'Decision text': 'Two rounds, then stop', 'Expected outcome': 'Feet set' }); await press('Record Decision'); }, '/shadow/decisions', 'Decision recorded.'],
    ['an outcome', async () => { write('Evaluate a Decision Outcome', { Decision: 'd1', 'Match state': 'confounded', 'Observation IDs (comma-separated)': 'o1, o2,', Notes: 'Left early' }); await press('Evaluate Outcome'); }, '/decision-outcomes', 'Outcome recorded.'],
    ['a near-miss', async () => { write('Near-Misses', { Description: 'Wet floor', Severity: 'high', 'Related decision (optional)': 'd2' }); await press('Flag Near-Miss'); }, '/near-misses', 'Near-miss flagged.'],
    ['an incident', async () => { write('Report Incident', { 'What happened': 'A knock', Severity: 'critical', 'When it happened (optional, if not today)': '2026-08-05' }); await press('File Incident Report'); }, '/incidents', 'Incident filed -- it is now in the escalation queue.'],
    ['a note on behavior', async () => { write('Behavior & Habit Note', { Note: 'Set up the mats' }); await press('Log Note'); }, '/domain-upsert', 'Note logged.'],
    ['a post to the family with a day on it', async () => { write("Post to the Family's Page", { Message: 'Bring wraps', 'Due by (optional)': '2026-10-20' }); await press('Post to Family'); }, '/domain-upsert', "Posted to the family's page, due October 20, 2026."],
    ['a message to the athlete', async () => { write('Message the Athlete', { 'Message to the athlete': 'Good work' }); await press('Send to athlete'); }, '/domain-upsert', "Sent. It is on the athlete's Dashboard under From your coach."],
    ['a reply to a guardian', async () => { write("Post to the Family's Page", { 'Reply to A Guardian': 'Yes, at ten' }); await press('Send reply to A Guardian'); }, '/family-threads', ''],
    ['a goal for the family', async () => { write("Post to the Family's Page", { Goal: 'On time', 'What the family will do': 'Leave at five' }); await press('Add goal'); }, '/family-goals', 'P Leave at five'],
    ['a draft asked for', async () => { write('Ask SHADOW for a draft', { 'Current measurement': 'm1', 'Coaching question': 'What next?' }); await press('Generate draft for coach review'); }, '/recommendations/draft', 'Slow the last round'],
    ['a draft kept', async () => { write('Ask SHADOW for a draft', { 'Current measurement': 'm1', 'Coaching question': 'What next?' }); await press('Generate draft for coach review'); if (screen.queryByRole('button', { name: 'Save as provisional' })) await press('Save as provisional'); }, '/recommendations/draft', 'Saved as provisional. Acceptance is a separate coach action.'],
  ];
  const WAYS: Way[] = ['saved', 'refused', 'lost', 'unsaid', 'waiting'];
  it.each(FORMS.flatMap(([what, go, route, done]) => WAYS.map((way) => [what, way, go, route, done] as const)))('with %s that is %s', async (what, way, go, route, done) => {
    const seen = await bothWays({ write: way }, async () => { await pick(); await go(); });
    const posts = sentOf(seen.asked);
    expect(posts.length).toBeGreaterThan(0);
    expect(posts[0]).toContain(route);
    expect(posts[0]).toMatch(route === '/decision-outcomes' ? '"decisionId":"d1"' : route === '/family-threads' ? '"thread_id":"t1"' : 'ath-1');
    const page = seen.words.join('\n');
    if (way === 'saved') expect(page).toContain(done);
    else if (done) expect(page).not.toContain(done);
    if (way === 'refused' && !/draft/.test(route)) expect(page).toContain('That was refused');
    if (way === 'unsaid' && !/draft|family-/.test(route) && what !== 'a message to the athlete') expect(page).toContain(UNSURE);
  });

  it('with an answer still out when the coach moves on: nothing of the first under the second, and their words kept', async () => {
    const seen = await bothWays({ write: 'waiting' }, async () => {
      await pick();
      write('Report Incident', { 'What happened': 'A knock' });
      await press('File Incident Report');
      await pick('ath-2');
      await act(async () => { release.forEach((go) => go()); });
      await settle();
      expect(screen.queryByText('Refused late.')).toBeNull();
      expect((screen.getByLabelText('What happened') as HTMLTextAreaElement).value).toBe('');
      expect(screen.getByText(/did not go through\. Go back to them and check\.$/)).toBeTruthy();
      await pick();
      expect((screen.getByLabelText('What happened') as HTMLTextAreaElement).value).toBe('A knock');
    });
    expect(sentOf(seen.asked)).toHaveLength(1);
  });
});

describe('on the desk', () => {
  const section = (name: string) => screen.getByRole('heading', { name }).closest('section') as HTMLElement;

  it('what the machine proposed and what a coach decided are never on the same paper', async () => {
    const box = await open('new', {});
    await pick();
    const slips = [...box.querySelectorAll('.slip')];
    const cards = [...box.querySelectorAll('.card')];
    expect(slips.map((one) => one.querySelector('.badge')?.textContent?.replace(/^\W+/, ''))).toEqual(['provisional', 'accepted', 'rejected', 'expired', 'superseded']);
    expect(slips.every((one) => section('Recommendations').contains(one))).toBe(true);
    expect(cards.map((one) => one.querySelector('p')?.textContent)).toEqual(['Feet only this week', 'Rope, then mitts']);
    expect(cards.every((one) => section('Decisions').contains(one) && one.textContent?.includes('By organization admin at'))).toBe(true);
    // Only a proposal that waits for a person has the two stamps, and neither of them is drawn as the one to press.
    const stamps = screen.getAllByRole('button', { name: /^(Accept|Reject)$/ });
    expect(stamps.every((one) => slips[0].contains(one))).toBe(true);
    expect(stamps.map((one) => one.className)).toEqual(['rubber yes', 'rubber no']);
    // Its own drafts are on its own tape.
    expect(box.querySelector('.machine')?.contains(section('Ask SHADOW for a draft'))).toBe(true);
  });

  it('an outcome nobody could call wears neither the good nor the bad mark, and lies under its decision', async () => {
    const box = await open('new', {});
    await pick();
    await press('Load Outcomes');
    const marks = [...box.querySelectorAll('.card')[0].querySelectorAll('.badge')].map((one) => one.className);
    expect(marks).toEqual(['badge badge--cleared', 'badge badge--restricted', 'badge badge--restricted', 'badge badge--filed']);
    expect(section('Decisions').nextElementSibling).toBe(section('Evaluate a Decision Outcome'));
  });

  it('what could not be read is on a slip of its own, and "nothing yet" is not', async () => {
    const box = await open('new', { reads: 'fails' });
    await pick();
    expect(box.querySelectorAll('.unread')).toHaveLength(4);
    expect(screen.queryByText(/yet\.$/, { selector: '.desk > .chart *, .desk > .tray *, .desk > .blotter *, .desk > .close *' })).toBeNull();
    const clean = await open('new', { reads: 'empty' });
    await pick();
    expect(clean.querySelectorAll('.unread')).toHaveLength(0);
    expect(screen.getByText('No recommendations yet.')).toBeTruthy();
  });

  it('the name block holds the picker, the whole of a long name, and what is said of the athlete before', async () => {
    const long = 'Maximiliana Alexandrina Constantinopoulou-Featherstonehaugh de la Fuente';
    const box = await open('new', { write: 'waiting', roster: [...ROSTER, { athlete_id: 'ath-5', full_name: long }] });
    const block = box.querySelector('.plate') as HTMLElement;
    expect(block.contains(picker())).toBe(true);
    await pick();
    expect(block.hasAttribute('data-name')).toBe(false);
    write('Behavior & Habit Note', { Note: 'Set up the mats' });
    await press('Log Note');
    await pick('ath-5');
    expect(block.getAttribute('data-name')).toBe(long);
    await act(async () => { release.forEach((go) => go()); });
    await settle();
    expect(within(block).getByText(/^Something you submitted for the athlete you were on before/)).toBeTruthy();
    await pick('ath-2');
    expect(block.hasAttribute('data-name')).toBe(false);
  });

  it('says that it is reading, that it could not, and offers to try again, beside the name that was picked', async () => {
    const box = await open('new', { reads: 'waiting' });
    await pick();
    const block = within(box.querySelector('.plate') as HTMLElement);
    expect(block.getByText('Loading…')).toBeTruthy();
    // And a list nobody has read yet is not a blank one. Drawn, not said twice.
    expect([...box.querySelectorAll('[data-reading="Loading…"]')].map((one) => one.closest('section')?.querySelector('h2')?.textContent)).toEqual(['Recommendations', 'Decisions', 'Near-Misses']);
    const failed = await open('new', { reads: 'fails' });
    await pick();
    const said = within(failed.querySelector('.plate') as HTMLElement);
    expect(said.getByText('Failed to load medical status.')).toBeTruthy();
    expect(said.getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(failed.querySelectorAll('[data-reading]')).toHaveLength(0);
  });

  it.each([[true, 640, 260], [false, 640, 100]] as const)('the name block lets go (%s) of a screen of %s once it is %s tall', async (loose, screenTall, tall) => {
    const real = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { value: screenTall, configurable: true });
    const bar = document.createElement('header');
    bar.setAttribute('data-session-bar', '');
    bar.getBoundingClientRect = () => ({ height: 240, bottom: 240 }) as DOMRect;
    document.body.append(bar);
    const box = await open('new', {});
    const block = box.querySelector('.plate') as HTMLElement;
    block.getBoundingClientRect = () => ({ height: tall, bottom: 240 + tall }) as DOMRect;
    await pick();
    expect(block.hasAttribute('data-loose')).toBe(loose);
    expect((block.closest('.room') as HTMLElement).style.getPropertyValue('--block')).toBe(loose ? '0px' : `${tall}px`);
    bar.remove();
    Object.defineProperty(window, 'innerHeight', { value: real, configurable: true });
  });

  it.each([
    ['Report Incident', { 'What happened': 'A knock' }, 'File Incident Report', 'Incident filed -- it is now in the escalation queue.'],
    ['Behavior & Habit Note', { Note: 'Mats' }, 'Log Note', 'Note logged.'],
    ["Post to the Family's Page", { Message: 'Wraps' }, 'Post to Family', "Posted to the family's page."],
  ] as [string, Record<string, string>, string, string][])('%s says it was kept right under the button that was pressed', async (heading, words, button, done) => {
    await open('new', {});
    await pick();
    write(heading, words);
    await press(button);
    expect(screen.getByRole('button', { name: button }).nextElementSibling?.textContent).toBe(done);
  });

  it('the wire machine is gone with its panel for a role that may not ask it', async () => {
    const box = await open('new', { draft: 'nobody' });
    await pick();
    expect(box.querySelector('.machine')?.childNodes).toHaveLength(0);
  });
});

describe('what is said can be read, where the coach is', () => {
  it('every slip with a paper of its own says what ink is on it: the wall\'s is pale, and outranks a colour alone', () => {
    const css = readFileSync(path.join(__dirname, 'MatchmakersDesk.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const slips = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , says]) => /background: #/.test(says) && /[; ]color: #17120e/.test(says));
    const named = (part: string) => slips.filter(([, on]) => on.includes(part));
    expect(named('.unread')).toHaveLength(1);
    expect(named("[role='alert']")).toHaveLength(1);
    expect(slips.filter(([, , says]) => !/--ink: #17120e/.test(says)).map(([, on]) => on.trim())).toEqual([]);
  });

  describe('what a form was told', () => {
    let shown: string[] = [];
    const original = Element.prototype.scrollIntoView;
    beforeEach(() => { shown = []; Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { shown.push(this.textContent ?? ''); }; });
    afterEach(() => { Element.prototype.scrollIntoView = original; });

    it.each(['Accept', 'Reject'])('%s that is refused is brought into sight, each time it is said', async (stamp) => {
      await open('new', { write: 'refused' });
      await pick();
      expect(shown).toEqual([]);
      await press(stamp);
      expect(shown).toEqual(['That was refused.']);
      await press(stamp);
      expect(shown).toEqual(['That was refused.', 'That was refused.']);
    });

    const unsure = 'The server did not confirm this. It may or may not have gone through: check before sending it again.';
    const readAgain = async () => { await act(async () => { release.forEach((go) => go()); }); await settle(); };
    it('an answer nobody confirmed is too, and again once the records have been read again above it', async () => {
      await open('new', { write: 'unsaid', rereads: 'held' });
      await pick();
      await press('Accept');
      expect(shown).toEqual([unsure]);
      await readAgain();
      expect(shown).toEqual([unsure, unsure]);
    });

    it('but the page is not moved a second time under somebody who has gone on to write', async () => {
      await open('new', { write: 'unsaid', rereads: 'held' });
      await pick();
      await press('Accept');
      screen.getByLabelText('Decision text').focus();
      await readAgain();
      expect(shown).toEqual([unsure]);
    });

    /* THE PAGE MOVES TO A REFUSAL ONLY FOR A COACH WHO IS STILL WHERE THEY PRESSED: not once they have reached or touched
       something else, or the page has gone on under them, or another athlete is up. */
    const stamp = () => screen.getAllByRole('button', { name: 'Accept' })[0];
    const at = (top: number) => ({ top, bottom: top + 80, height: 80, left: 0, right: 90, width: 90 }) as DOMRect;
    const GONE_ON: [string, () => void][] = [
      ['to write in another form', () => screen.getByLabelText('Decision text').focus()],
      ['with the keyboard, to another button', () => screen.getByRole('button', { name: 'Log Note' }).focus()],
      ['by touching something else', () => { fireEvent.pointerDown(screen.getByRole('heading', { name: 'Near-Misses' })); }],
      ['down the page', () => { stamp().getBoundingClientRect = () => at(-300); }],
    ];
    it.each(GONE_ON)('a late refusal does not pull the page from a coach who has gone on %s', async (_what, goOn) => {
      await open('new', { write: 'waiting' });
      await pick();
      stamp().getBoundingClientRect = () => at(300);
      await press('Accept');
      goOn();
      await readAgain();
      expect(screen.getByText('Refused late.')).toBeTruthy();
      expect(shown).toEqual([]);
    });
    it.each(GONE_ON)('nor does the reading again after an answer nobody confirmed, %s', async (_what, goOn) => {
      await open('new', { write: 'unsaid', rereads: 'held' });
      await pick();
      stamp().getBoundingClientRect = () => at(300);
      await press('Accept');
      expect(shown).toEqual([unsure]);
      goOn();
      await readAgain();
      expect(screen.getByText(unsure)).toBeTruthy();
      expect(shown).toEqual([unsure]);
    });
    it('one athlete\'s reading again never moves the page to what another one was refused', async () => {
      const server: Server = { write: 'unsaid', rereads: 'held' };
      await open('new', server);
      await pick();
      write('Behavior & Habit Note', { Note: 'Mats' });
      await press('Log Note');
      expect(shown).toEqual([unsure]);
      server.write = 'refused';
      await pick('ath-2');
      write('Behavior & Habit Note', { Note: 'Ropes' });
      await press('Log Note');
      expect(shown).toEqual([unsure, 'That was refused.']);
      await readAgain();
      expect(shown).toEqual([unsure, 'That was refused.']);
    });
    it('a coach who only taps the same stamp again while it is out is still there', async () => {
      await open('new', { write: 'waiting' });
      await pick();
      await press('Accept');
      fireEvent.pointerDown(stamp());
      await readAgain();
      expect(shown).toEqual(['Refused late.']);
    });
    it('the line about the athlete before never pulls it, not even where the name block has to let go', async () => {
      const real = window.innerHeight;
      Object.defineProperty(window, 'innerHeight', { value: 300, configurable: true });
      let grew = () => {};
      Object.assign(globalThis, { ResizeObserver: class { constructor(then: () => void) { grew = then; } observe() {} disconnect() {} } });
      const box = await open('new', { write: 'waiting' });
      await pick();
      await press('Accept');
      await pick('ath-2');
      screen.getByLabelText('Decision text').focus();
      await readAgain();
      const block = box.querySelector('.plate') as HTMLElement;
      expect(within(block).getByText(/^Something you submitted/)).toBeTruthy();
      block.getBoundingClientRect = () => ({ height: 200 }) as DOMRect;
      act(() => grew());
      expect(block.hasAttribute('data-loose')).toBe(true);
      expect(shown).toEqual([]);
      delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
      Object.defineProperty(window, 'innerHeight', { value: real, configurable: true });
    });

    it.each([['stayed put', 0, 1], ['read on with the wheel', -400, 0]])('and with nothing touched since the pick it goes to that line only for a coach who %s', async (_what, top, times) => {
      const real = window.innerHeight;
      Object.defineProperty(window, 'innerHeight', { value: 300, configurable: true });
      let grew = () => {};
      Object.assign(globalThis, { ResizeObserver: class { constructor(then: () => void) { grew = then; } observe() {} disconnect() {} } });
      const box = await open('new', { write: 'waiting' });
      await pick();
      await press('Accept');
      await pick('ath-2');
      const page = jest.spyOn(document.body, 'getBoundingClientRect').mockReturnValue({ top } as DOMRect);
      await readAgain();
      const block = box.querySelector('.plate') as HTMLElement;
      block.getBoundingClientRect = () => ({ height: 200 }) as DOMRect;
      act(() => grew());
      expect(shown).toHaveLength(times);
      page.mockRestore();
      delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
      Object.defineProperty(window, 'innerHeight', { value: real, configurable: true });
    });

    it('is where it always was in the old look', async () => {
      await open('old', { write: 'refused' });
      await pick();
      await press('Accept');
      expect(screen.getByText('That was refused.')).toBeTruthy();
      expect(shown).toEqual([]);
    });
  });
});

describe('the keyboard', () => {
  const rect = (top: number, height: number) => ({ top, height, bottom: top + height, left: 0, right: 300, width: 300, x: 0, y: top, toJSON: () => ({}) });
  it.each([
    ['half behind the name block', 'new', 0, 150, 100, [[0, 150 - 212]]],
    // The bar was away, and comes back at the move up: what it will cover is counted before it does.
    ['half behind the name block, with the bar slid away', 'new', -100, 80, 100, [[0, 80 - 212]]],
    ['just under the name block, with the bar slid away', 'new', -100, 130, 100, [[0, 130 - 212]]],
    ['half behind the foot bar', 'new', 0, 700, 100, [[0, 800 - 728]]],
    ['in the clear', 'new', 0, 400, 100, []],
    ['half behind the name block, in the old look', 'old', 0, 150, 100, []],
  ] as [string, 'old' | 'new', number, number, number, number[][]][])('what it moves to, %s', async (_what, look, barAt, top, height, moved) => {
    const frames = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((go) => { go(0); return 0; });
    const by = jest.spyOn(window, 'scrollBy').mockImplementation(() => {});
    const bar = document.createElement('header');
    bar.setAttribute('data-session-bar', '');
    bar.style.position = 'sticky';
    bar.getBoundingClientRect = () => rect(barAt, 100);
    document.body.append(bar);
    const box = await open(look, {});
    await pick();
    const block = box.querySelector<HTMLElement>('.plate');
    if (block) { block.style.position = 'sticky'; block.getBoundingClientRect = () => rect(barAt + 100, 100); }
    const foot = document.createElement('nav');
    foot.className = 'job-bar--phone';
    foot.style.position = 'fixed';
    foot.getBoundingClientRect = () => rect(740, 60);
    document.body.append(foot);
    const note = screen.getByLabelText('Note');
    note.getBoundingClientRect = () => rect(top, height);
    note.focus();
    fireEvent.keyDown(note, { key: 'Tab' });
    expect(by.mock.calls).toEqual(moved);
    foot.remove();
    bar.remove();
    frames.mockRestore();
    by.mockRestore();
  });
});
