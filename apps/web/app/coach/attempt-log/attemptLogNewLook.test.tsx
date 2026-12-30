/**
 * @jest-environment jsdom
 */

// THE ATTEMPT LOG IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, notices and requests. What the page does with an answer is held in page.test.tsx.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import AttemptLogPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));
let mockWho: { role: string } | null = { role: 'coach' };
jest.mock('@/components/roleSession', () => ({ getRoleSessionSnapshot: () => mockWho, subscribeRoleSession: () => () => {} }));
if (!globalThis.crypto?.randomUUID) Object.defineProperty(globalThis, 'crypto', { value: { randomUUID: () => 'one' }, configurable: true });

const attempt = (n: number, more: object = {}) => ({
  attempt_id: `att-${n}`, athlete_name: 'Ana Boxer', context_type: 'open_floor', context_id: null, metric_kind: 'reps', direction: 'at_least', target_value: '10', achieved_value: String(n), made: false,
  note: '', attempted_at: `2026-08-${String(28 - n).padStart(2, '0')}T22:00:00.000Z`, recorded_by_role: 'coach', review_state: null,
  corrected_target_value: null, corrected_achieved_value: null, corrected_made: null, review_reason: null, ...more,
});
const EVERY_KIND = [
  attempt(1, { made: true, note: 'held the guard' }),
  attempt(2, { made: null, target_value: null, metric_kind: 'time_seconds', recorded_by_role: 'athlete', review_state: 'confirmed' }),
  attempt(3, { partial_held: 'the jab', partial_did_not_hold: 'the feet', review_state: 'disputed', review_reason: 'counted twice' }),
  attempt(4, { review_state: 'corrected', corrected_target_value: '10', corrected_achieved_value: '11', corrected_made: true, review_reason: 'counted again on film', recorded_by_role: 'organization_admin' }),
  attempt(5, { context_type: 'drill_assignment', context_id: 'as-1', recorded_by_role: null }),
  attempt(6, { attempted_at: 'not a time' }),
];
type Read = object[] | 'fails' | 'waiting';
interface Server { role?: string; roster?: Read; attempts?: Read; older?: Read; assignments?: Read; sessions?: Read; history?: Read; record?: 'saved' | 'refused' | 'waiting'; rereadFails?: true }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockWho = { role: server.role ?? 'coach' };
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '').replace(/,"attempt_id":"[^"]+"\}$/, '}')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const read = (what: Read, more: object = {}) => (what === 'waiting' ? new Promise(() => {}) : what === 'fails' ? answer({}, 500) : answer({ items: what, ...more }));
    if (init?.method === 'POST') return server.record === 'waiting' ? new Promise(() => {}) : server.record === 'refused' ? answer({ error: 'x' }, 403) : answer({ item: {} });
    if (url.includes('/athletes/list')) return read(server.roster ?? [{ athlete_id: 'ath-1', full_name: 'Ana Boxer' }, { athlete_id: 'ath-2', full_name: 'Ben Boxer' }]);
    if (url.includes('/training-attempts/review')) return read(server.history ?? [{ review_id: 'r1', review_state: 'corrected', corrected_target_value: '10', corrected_achieved_value: '9', corrected_made: false, reason: 'counted again', reviewed_at: '2026-08-20T22:00:00.000Z' }]);
    if (url.includes('before_id')) return read(server.older ?? [attempt(7)]);
    if (server.rereadFails && /\/training-attempts\?/.test(url) && asked.some((one) => one.startsWith('POST'))) return read('fails');
    if (/\/training-attempts\?/.test(url)) return read(server.attempts ?? EVERY_KIND, { has_more: server.older !== undefined });
    if (url.includes('/progression/assignments')) return read(server.assignments ?? [{ assignment_id: 'as-1', drill_name: 'Slip line', status: 'assigned', due_date: '2026-09-01' }]);
    if (url.includes('/sessions/list')) return read(server.sessions ?? [{ session_id: 's1', date: '2026-08-10', session_type: 'bag_work' }]);
    return answer({ items: [], holds: [] });
  }) as unknown as typeof fetch;
  const { container } = render(<AttemptLogPage />);
  await settle();
  return container;
}
const set = async (label: string | RegExp, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); await settle(); };
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const pick = () => set('Athlete', 'ath-1');
const enter = async () => { await pick(); await set(/^Target/, '10'); await set('Achieved', '8'); await set(/^Note/, 'gassed'); };

/** Every word with the kind of part it stands in, every control, every notice and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, [tabindex]')].map((one) => [
    one.tagName, one.id, one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('inputmode'), one.getAttribute('maxlength'), one.getAttribute('placeholder'), one.getAttribute('tabindex'),
    (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, one.getAttribute('aria-disabled'), one.getAttribute('aria-pressed'), box.querySelector(`label[for="${one.id}"]`)?.textContent,
  ].join('|'));
  const notices = [...box.querySelectorAll('.alert, .badge, .empty, [role]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  // The one thing that stands elsewhere: what went wrong is under the button in the new look, over the form in the old.
  return { words: words.sort(), offers, notices: notices.sort(), asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> = pick) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('.pad') !== null).toBe(look === 'new');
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
    ['nobody picked', {}, async () => {}, 'OPTION Choose an athlete'],
    ['a roster that could not be read', { roster: 'fails' }, async () => {}, 'P Could not read the athlete list.'],
    ['an attempt of every kind', {}, pick, 'SPAN partly done'],
    ['an office reader, who may not review', { role: 'admin' }, pick, 'P Coach confirmed this attempt.'],
    ['the attempts on their way', { attempts: 'waiting' }, pick, 'SPAN Loading attempts...'],
    ['attempts that could not be read', { attempts: 'fails' }, pick, 'P Unable to load attempts.'],
    ['no attempt yet', { attempts: [] }, pick, 'DIV No attempts on record'],
    ['older ones to show', { older: [attempt(7)] }, pick, 'BUTTON Show older'],
    ['older ones that could not be read', { older: 'fails' }, async () => { await pick(); await press('Show older'); }, 'P Could not load older attempts.'],
    ['older ones on their way', { older: 'waiting' }, async () => { await pick(); await press('Show older'); }, 'BUTTON Loading…'],
    ['older ones shown', { older: [attempt(7)] }, async () => { await pick(); await press('Show older'); }, 'SPAN 7'],
    ['the assignments', {}, async () => { await pick(); await set(/^Context/, 'drill_assignment'); }, 'LABEL Which assignment'],
    ['assignments that could not be read', { assignments: 'fails' }, async () => { await pick(); await set(/^Context/, 'drill_assignment'); }, "P Could not read this athlete's drill assignments."],
    ['no open assignment', { assignments: [] }, async () => { await pick(); await set(/^Context/, 'drill_assignment'); }, 'P This athlete has no open drill assignments. Pick another context.'],
    ['the sessions', {}, async () => { await pick(); await set(/^Context/, 'session'); }, 'LABEL Which session'],
    ['sessions on their way', { sessions: 'waiting' }, async () => { await pick(); await set(/^Context/, 'session'); }, 'SPAN Reading sessions…'],
    ['sessions that could not be read', { sessions: 'fails' }, async () => { await pick(); await set(/^Context/, 'session'); }, "P Could not read this athlete's sessions."],
    ['no session', { sessions: [] }, async () => { await pick(); await set(/^Context/, 'session'); }, 'P This athlete has no sessions you can read, so this is saved as open floor.'],
    ['a correction being written', {}, async () => { await pick(); await press('Correct'); await press('Save correction'); }, 'P Corrected achieved must be a non-negative number.'],
    ['a dispute being written', {}, async () => { await pick(); await press('Dispute'); await press('Save dispute'); }, 'P A dispute needs a reason of at least 10 characters.'],
    ['a confirmation that was refused', { record: 'refused' }, async () => { await pick(); await press('Confirm'); }, 'P Your account cannot do this here.'],
    ['the reviews of an attempt', {}, async () => { await pick(); await press('History'); }, 'P Review history'],
    ['no review of an attempt', { history: [] }, async () => { await pick(); await press('History'); }, 'P No reviews yet.'],
    ['a record with nobody picked', {}, () => press('Record attempt'), 'P Pick an athlete first.'],
    ['a record that is not a number', {}, async () => { await enter(); await set('Achieved', 'ten'); await press('Record attempt'); }, 'P Achieved must be a non-negative number.'],
    ['a record of an attempt partly done, not said how', {}, async () => { await enter(); await press('Partly done'); await press('Record attempt'); }, 'P A partly-done attempt needs what held and what did not hold.'],
    ['a record that was refused', { record: 'refused' }, async () => { await enter(); await press('Record attempt'); }, 'P Your account cannot do this here.'],
    ['a record on its way', { record: 'waiting' }, async () => { await enter(); await press('Record attempt'); }, 'BUTTON Recording…'],
    ['a record that was kept', {}, async () => { await enter(); await press('Record attempt'); }, 'BUTTON Record attempt'],
  ] as [string, Server, () => Promise<void>, string][])('with %s', async (_what, server, then, says) => {
    expect((await bothWays(server, then)).words).toContain(says);
  });

  it('keeps what was typed when a record is refused, and clears it when it is kept', async () => {
    const typed = (seen: { offers: string[] }) => seen.offers.filter((one) => /^INPUT\|attempt-(target|achieved|note)\|/.test(one)).map((one) => one.split('|')[9]);
    const go = async () => { await enter(); await press('Record attempt'); };
    expect(typed(await bothWays({ record: 'refused' }, go))).toEqual(['10', '8', 'gassed']);
    const kept = await bothWays({}, go);
    expect(typed(kept)).toEqual(['', '', '']);
    expect(kept.asked.filter((one) => one.startsWith('POST'))).toHaveLength(1);
  });
});

describe('the pad', () => {
  it('says what went wrong right under the button that was pressed', async () => {
    await open('new', {});
    await press('Record attempt');
    expect(screen.getByRole('button', { name: 'Record attempt' }).nextElementSibling).toBe(screen.getByRole('alert'));
  });

  it('says that the attempts could not be read over the form, by the athlete just picked, with no empty page beside it', async () => {
    const box = await open('new', { attempts: 'fails' });
    await pick();
    expect(screen.getByRole('alert').nextElementSibling).toBe(box.querySelector('.pad'));
    expect(box.querySelector('.tally')?.childElementCount).toBe(0);
    expect(box.querySelector('.clean')).toBeNull();
    // A press of save after that is answered under its button, and nothing is said twice.
    await press('Record attempt');
    expect(screen.getByRole('button', { name: 'Record attempt' }).nextElementSibling).toBe(screen.getByRole('alert'));
  });

  it('never says under the button that an attempt failed when it was saved and only the list was not read again', async () => {
    const box = await open('new', { rereadFails: true });
    await enter();
    await press('Record attempt');
    expect(screen.getByRole('alert').textContent).toContain('Unable to load attempts.');
    expect(screen.getByRole('alert').nextElementSibling).toBe(box.querySelector('.pad'));
    expect(screen.getByRole('button', { name: 'Record attempt' }).nextElementSibling).toBeNull();
  });

  it('leaves a list that could not be read where it is said, while a save is on its way', async () => {
    const box = await open('new', { attempts: 'fails', record: 'waiting' });
    await enter();
    await press('Record attempt');
    expect(screen.getByRole('button', { name: 'Recording…' }).nextElementSibling).toBeNull();
    expect(screen.getByRole('alert').nextElementSibling).toBe(box.querySelector('.pad'));
  });

  it.each([['a refused save', { record: 'refused' }], ['a list that could not be read', { attempts: 'fails' }]] as const)('brings %s into sight', async (_, server) => {
    // At once, and never on a later frame: a frame can come before the notice is on the page, and then nothing moved.
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function into(this: Element) { seen.push(this.textContent ?? ''); };
    await open('new', server);
    await enter();
    if ('record' in server) await press('Record attempt');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.at(-1)).toBe(screen.getByRole('alert').textContent);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('has a line of the tally for each attempt read, its verdict in a word on its tag, and a clean page until somebody is picked', async () => {
    const box = await open('new', {});
    expect(box.querySelector('.clean')?.textContent).toBe('');
    await pick();
    expect(box.querySelector('.clean')).toBeNull();
    const lines = [...box.querySelectorAll('.tally > li')] as HTMLElement[];
    expect(lines.map((line) => line.querySelector('.badge')?.lastChild?.textContent)).toEqual(['made', 'measured', 'partly done', 'missed', 'missed', 'missed']);
    for (const line of lines) expect(within(line).getAllByRole('button').map((one) => one.textContent)).toEqual(['Confirm', 'Correct', 'Dispute', 'History']);
  });
});

it.each(['old', 'new'] as const)('stands behind the same door in the %s look', async (look) => {
  const box = await open(look, {});
  expect([...box.querySelectorAll('[data-gate]')].map((one) => one.getAttribute('data-gate'))).toEqual(['coach,admin']);
});
