/**
 * @jest-environment jsdom
 */

// WHAT WE LEARNED IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices and requests. What the page does with an answer is held in page.test.tsx.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import InterventionReviewPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));
const mockWho = { role: 'coach' };
jest.mock('@/components/roleSession', () => ({ getRoleSessionSnapshot: () => mockWho, subscribeRoleSession: () => () => {} }));
jest.mock('next/navigation', () => ({ usePathname: () => '/coach/intervention-review' }));

const LONG = 'Maximiliana Bartholomew-Featherstonehaugh de la Cruz y Montgomery-Wellington';
const work = (n: number, more: object = {}) => ({
  execution_id: `e-${n}`, athlete_name: 'Jordan P.', athlete_id: 'ath-1', protocol_title: `Hands home ${n}`, protocol_id: 'p-1', protocol_version: 2, status: 'completed', planned_exposure: { rounds: 6 }, actual_exposure: { rounds: 5 },
  adherence: 'delivered_with_deviations', deviations: '', stop_change_reason: '', created_at: '2026-08-16T16:00:00.000Z', ...more,
});
const link = (n: number, more: object = {}) => ({
  link_id: `l-${n}`, evidence_role: 'baseline', source_kind: 'training_attempt', source_id: `att-${n}`, note: '', status: 'active', removed_reason: '', source_admissible: true, inadmissible_reason: null,
  source_record: { recorded_on: '2026-08-17', description: `9 reps of 10, ${n}` }, ...more,
});
const verdict = (more: object = {}) => ({ review_id: 'r-1', performance_result: 'improved', performance_notes: 'held to the bell', hypothesis_result: 'partially_supported', learning_signal: 'unresolved', learning_notes: 'only on the bag', ...more });
const earlier = (reopened: boolean) => ({ ...verdict({ review_id: `r-${reopened}`, performance_result: 'unknown', performance_notes: 'could not tell' }), retired_on_reopen: reopened, retired_at: '2026-08-20T16:00:00.000Z', reviewed_at: '2026-08-18T16:00:00.000Z' });
const NOT_USABLE = link(3, { source_kind: 'film_study', source_admissible: false, inadmissible_reason: 'film_study_not_accepted', source_record: null });
const STRUCK = link(4, { status: 'removed', removed_reason: 'linked twice' });
const CHAIN = [
  { execution: work(1), decision_text: 'Guard before the third punch.', evidence: [link(1), link(2, { evidence_role: 'counterevidence', note: 'fresh legs' }), NOT_USABLE, STRUCK], review: verdict(), review_history: [earlier(false)] },
  { execution: work(2, { status: 'stopped', stop_change_reason: 'out of time', deviations: 'two, not six', athlete_name: LONG }), decision_text: null, evidence: [NOT_USABLE, STRUCK], review: null, review_history: [] },
  { execution: work(3, { status: 'in_progress', actual_exposure: {}, planned_exposure: {}, adherence: 'unknown', athlete_name: null, protocol_title: null, created_at: 'not a time' }), decision_text: null, evidence: [], review: null, review_history: [earlier(true)] },
  { execution: work(4), decision_text: null, evidence: [], review: verdict({ performance_result: 'unknown', hypothesis_result: 'insufficient_evidence', learning_notes: '' }) },
];
type Read = object[] | 'fails' | 'waiting';
interface Server { chain?: Read; records?: Read; more?: string[]; write?: 'saved' | 'refused' | 'waiting'; rereadFails?: true }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const read = (what: Read, body: (rows: object[]) => object) => (what === 'waiting' ? new Promise(() => {}) : what === 'fails' ? answer({}, 500) : answer(body(what)));
    if (init?.method) return server.write === 'waiting' ? new Promise(() => {}) : server.write === 'refused' ? answer({ error: 'Not while it is in use.' }, 409) : answer({ item: verdict({ review_id: 'r-9', performance_notes: 'as the server has it' }) });
    if (url.includes('eligible_for')) return read(server.records ?? [{ source_kind: 'training_attempt', source_id: 'att-1', recorded_on: '2026-08-17', description: 'nine', source_admissible: true, inadmissible_reason: null }, { source_kind: 'training_attempt', source_id: 'att-8', recorded_on: null, description: 'eight', source_admissible: false, inadmissible_reason: null }], (records) => ({ records, more: server.more ?? [] }));
    if (server.rereadFails && asked.some((one) => /^(POST|PATCH)/.test(one))) return read('fails', () => ({}));
    return read(server.chain ?? CHAIN, (items) => ({ items }));
  }) as unknown as typeof fetch;
  const { container } = render(<InterventionReviewPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const type = async (id: string, value: string) => { fireEvent.change(document.getElementById(id)!, { target: { value } }); await settle(); };
const linking = async () => { await press('Link evidence', 1); await type('link-source-e-2', 'att-8'); await type('link-note-e-2', 'typed'); await press('Link it'); };
const reviewing = async () => { await press('Review outcome'); await type('review-notes-e-2', 'typed'); await press('Record review'); };
const removing = async () => { await press('Remove link'); await type('remove-reason-l-1', 'wrong one'); await press('Remove it'); };

/** Every word with the kind of part it stands in, every control, every notice and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, option, [tabindex]')].map((one) => [
    one.tagName, one.id, one.textContent, one.getAttribute('href'), one.getAttribute('aria-describedby'), one.getAttribute('aria-busy'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, box.querySelector(`label[for="${one.id}"]`)?.textContent,
  ].join('|'));
  const notices = [...box.querySelectorAll('.alert, .badge, .empty, [role]')].map((one) => `${one.getAttribute('role')} ${one.className} ${one.textContent}`);
  const rows = [...box.querySelectorAll('dl > div')].map((one) => one.querySelector('dt')?.textContent);
  // The one thing that stands elsewhere in the new look: what went wrong, on the form it is about.
  return { words: words.sort(), offers, notices: notices.sort(), rows, asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].offers.length).toBeGreaterThan(2);
  return seen[1];
}
beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['work of every kind', {}, () => {}, 'DD Not yet reviewed by a human.'],
    ['a verdict that was taken back', {}, () => {}, 'DD No standing verdict since the record was reopened.'],
    ['nothing to review', { chain: [] }, () => {}, 'DIV Nothing to review yet'],
    ['the chain on its way', { chain: 'waiting' }, () => {}, 'H1 What We Learned'],
    ['a chain that could not be read', { chain: 'fails' }, () => {}, 'P Unable to load the review chain.'],
    ['a link being written', { more: ['training_attempt'] }, () => press('Link evidence'), 'P  records are not listed.'],
    ['the records on their way', { records: 'waiting' }, () => press('Link evidence'), 'OPTION Loading records…'],
    ['records that could not be read', { records: 'fails' }, () => press('Link evidence'), "P This athlete's records could not be loaded."],
    ['no record to link', { records: [] }, () => press('Link evidence'), 'OPTION No training attempt records that can be linked'],
    ['a link with nothing chosen', {}, async () => { await press('Link evidence'); await press('Link it'); }, 'P Choose the record to link.'],
    ['a link that is kept', {}, linking, 'BUTTON Link evidence'],
    ['a link that is refused', { write: 'refused' }, linking, 'P Not while it is in use.'],
    ['a link on its way', { write: 'waiting' }, linking, 'BUTTON Linking…'],
    ['a review being written', {}, () => press('Re-review (supersedes)'), 'LABEL The belief we tested'],
    ['a review that is kept', {}, reviewing, 'BUTTON Review outcome'],
    ['a review that is kept and the list not read again', { rereadFails: true }, reviewing, 'P Saved'],
    ['a review that is refused', { write: 'refused' }, reviewing, 'P Not while it is in use.'],
    ['a link taken off with no reason', {}, async () => { await press('Remove link'); await press('Remove it'); }, 'P Say why this link no longer counts before removing it.'],
    ['a link taken off', {}, removing, 'BUTTON Remove link'],
    ['a link taken off and the list not read again', { rereadFails: true }, removing, 'P Saved'],
    ['a link that could not be taken off', { write: 'refused' }, removing, 'P Not while it is in use.'],
    ['a form given up', {}, async () => { await press('Review outcome'); await press('Cancel'); }, 'BUTTON Review outcome'],
  ] as [string, Server, () => Promise<void> | void, string][])('with %s', async (_what, server, then, says) => {
    expect((await bothWays(server, then)).words).toContain(says);
  });

  it('keeps what was typed when a review is refused, and sends it once, with the verdict the screen showed', async () => {
    const seen = await bothWays({ write: 'refused' }, reviewing);
    expect(seen.offers.find((one) => one.startsWith('TEXTAREA|review-notes-e-2|'))?.split('|')[6]).toBe('typed');
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toEqual([expect.stringContaining('"expected_review_id":null')]);
  });
});

it.each([['Linking…', linking], ['Recording…', reviewing], ['Removing…', removing]] as const)('says %s of the button that was pressed, and of no other, in both looks', async (says, go) => {
  const seen = await bothWays({ write: 'waiting' }, async () => {
    // Another form stands open beside it.
    await press(go === removing ? 'Review outcome' : 'Remove link');
    await go();
  });
  expect(seen.words.filter((one) => one.endsWith('ing…'))).toEqual([`BUTTON ${says}`]);
});

describe('the laced cuff', () => {
  const alert = () => screen.getByRole('alert');
  const lacing = (box: HTMLElement) => [...box.querySelectorAll('.cuff')].map((one) => [...one.querySelectorAll('.chain > div')].map((row) => ['laced', 'bare', 'tied', 'loose'].filter((how) => row.classList.contains(how)).join()));

  it('runs the lace where something was recorded that counts, and ties it only where a verdict stands', async () => {
    expect(lacing(await open('new', {}))).toEqual([
      ['laced', 'laced', 'laced', 'laced', 'tied', 'bare'],
      ['bare', 'laced', 'laced', 'bare', 'loose'],
      ['bare', 'bare', 'bare', 'bare', 'loose', 'bare'],
      ['bare', 'laced', 'laced', 'bare', 'tied'],
    ]);
  });

  it('leaves the eyelets empty for a record that is not there any more, whatever the server thinks of it', async () => {
    const gone = link(5, { source_admissible: true, source_record: null });
    const box = await open('new', { chain: [{ execution: work(1), decision_text: null, evidence: [gone], review: null }, { execution: work(2), decision_text: null, evidence: [gone, link(6)], review: null }] });
    expect(screen.getAllByText(/the record is not available/)).toHaveLength(2);
    expect(lacing(box).map((rows) => rows[3])).toEqual(['bare', 'laced']);
  });

  it('never ties a different knot for a good verdict, a bad one or one that could not tell', async () => {
    const box = await open('new', { chain: ['improved', 'declined', 'unknown'].map((performance_result, n) => ({ execution: work(n), decision_text: null, evidence: [], review: verdict({ performance_result }) })) });
    expect([...box.querySelectorAll('.chain > div:last-child')].map((one) => one.className)).toEqual(['tied', 'tied', 'tied']);
  });

  it('never says that there is nothing while the chain is on its way or could not be read', async () => {
    for (const chain of ['waiting', 'fails'] as const) {
      await open('new', { chain });
      expect(screen.queryByText('Nothing to review yet')).toBeNull();
    }
  });

  it('says a refusal on the form it is about, and over the page once that is shut or what failed was a read', async () => {
    let box = await open('new', { write: 'refused' });
    for (const [go, form] of [[linking, '.writing'], [reviewing, '.writing'], [removing, '.taking']] as const) {
      await go();
      expect(alert().closest(form)?.firstElementChild).toBe(alert());
    }
    fireEvent.click(box.querySelector('.taking')!.querySelector('.btn--ghost')!);
    expect(alert().previousElementSibling).toBe(box.querySelector('.top'));
    for (const server of [{ rereadFails: true }, { chain: 'fails' }] as Server[]) {
      box = await open('new', server);
      if (server.rereadFails) await reviewing();
      expect(alert().previousElementSibling).toBe(box.querySelector('.top'));
    }
  });

  it('opens a form fresh, with nothing on it that was said about the one before: that is over the page and says whose it was', async () => {
    for (const [go, again, form] of [[linking, () => press('Link evidence', 1), '.writing'], [reviewing, () => press('Review outcome'), '.writing'], [removing, () => press('Remove link'), '.taking']] as const) {
      const box = await open('new', { write: 'refused' });
      await go();
      expect(alert().closest(form)).not.toBeNull();
      await press('Cancel');
      await again();
      expect(box.querySelector(form)).not.toBeNull();
      expect(alert().closest('.cuff')).toBeNull();
      expect(alert().previousElementSibling).toBe(box.querySelector('.top'));
      expect(alert().textContent).toContain(go === removing ? 'Hands home 1 (v2) · Jordan P.' : `Hands home 2 (v2) · ${LONG}`);
    }
  });

  it('says the same refusal anew the second time, so that a screen reader does too', async () => {
    await open('new', { write: 'refused' });
    await reviewing();
    const first = alert().querySelector('.alert-msg');
    await press('Record review');
    expect(alert().querySelector('.alert-msg')).not.toBe(first);
    expect(alert().querySelector('.alert-msg')?.textContent).toBe(first?.textContent);
  });

  it('brings what went wrong into sight once it is on the page', async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function into(this: Element) { seen.push(this.textContent ?? ''); };
    await open('new', { write: 'refused' });
    await reviewing();
    expect(seen).toEqual([alert().textContent]);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
});

it.each(['old', 'new'] as const)('stands behind the same door in the %s look', async (look) => {
  const box = await open(look, {});
  expect([...box.querySelectorAll('[data-gate]')].map((one) => one.getAttribute('data-gate'))).toEqual(['coach,admin']);
});
