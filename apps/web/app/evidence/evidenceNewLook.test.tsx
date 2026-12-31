/**
 * @jest-environment jsdom
 */

// THE EVIDENCE REVIEW QUEUE IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same
// words, controls, notices and requests, in the same order. The new one is a cage of bags and envelopes; how a bag is
// drawn may say only that somebody decided, and the words say what.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import EvidenceReviewPage from './page';

const mockGates: unknown[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { mockGates.push(allowedRoles); return children; },
}));

type State = 'pending_review' | 'approved' | 'rejected';
const source = (source_id: string, approval_state: State, more: object = {}) => ({
  source_id, title: `Source ${source_id}`, publisher: 'Demo Press', source_type: 'journal', status: 'active', approval_state, verification_state: 'unverified', ...more,
});
const paper = (document_id: string, approval_state: State, more: object = {}) => ({
  document_id, source_id: 'a', document_name: `Document ${document_id}`, ingest_state: 'indexed', index_completed_at: '2026-08-11T09:00:00.000Z', approval_state, verification_state: 'verified', extraction_error: null, chunk_count: 1, ...more,
});
const QUEUE = {
  sources: [source('waits', 'pending_review', { publisher: null }), source('good', 'approved', { verification_state: 'verified' }), source('bad', 'rejected')],
  documents: [
    paper('waits', 'pending_review', { ingest_state: 'chunking', index_completed_at: null, chunk_count: 14, verification_state: 'unverified' }),
    paper('good', 'approved'),
    paper('bad', 'rejected'),
    paper('broken', 'pending_review', { extraction_error: 'no text', index_completed_at: null, chunk_count: 0 }),
  ],
};
interface Server { role?: string; list?: object | 'fails' | 'lost' | 'waiting'; write?: 'saved' | 'refused' | 'no reason' | 'lost' | 'waiting'; then?: 'fails' }
let asked: string[] = [];
/** The decisions still out (a server that is 'waiting'), oldest first: each is answered when the test says so. */
let out: ((how: 'saved' | 'refused') => void)[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  out = [];
  mockGates.length = 0;
  let reads = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (url.includes('/auth/session')) return answer({ authenticated: true, role: server.role ?? 'admin' });
    if (!url.includes('/evidence/review')) return answer({});
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const write = init?.method === 'PATCH';
    if (!write) reads += 1;
    const how = write ? server.write ?? 'saved' : (reads > 1 && server.then) || (server.list ?? QUEUE);
    if (how === 'waiting') return new Promise((resolve) => { if (write) out.push((as) => resolve(as === 'saved' ? answer({ ok: true }) : answer({ error: `${JSON.parse(String(init?.body)).entityId} cannot be done.` }, 409))); });
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails' || how === 'no reason') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'That cannot be done.' }, 409);
    return answer(write ? { ok: true } : (how as object));
  }) as unknown as typeof fetch;
  const { container } = render(<EvidenceReviewPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const answer = async (how: 'saved' | 'refused') => { await act(async () => { out.shift()?.(how); }); await settle(); };

/** Every word with the kind of part it stands in, every control and every notice. The one thing only the new look says, the
 *  name of what a decision failed on, stands apart under `about`: null when the page says none. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const on = walker.currentNode.parentElement;
    if (walker.currentNode.textContent?.trim() && !on?.classList.contains('about')) words.push(`${on?.tagName} ${walker.currentNode.textContent}`);
  }
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [one.tagName, one.textContent, one.getAttribute('href'), one.getAttribute('aria-pressed'), (one as HTMLButtonElement).disabled].join('|'));
  const notices = [...box.querySelectorAll('.badge, .stamp, .working, [role="alert"], [aria-busy]')].map((one) => `${one.tagName} ${one.className.includes('badge') ? one.className : ''} ${[...one.childNodes].filter((part) => !(part as HTMLElement).classList?.contains('about')).map((part) => part.textContent).join('')}`);
  return { words, offers, notices, about: box.querySelector('.about')?.textContent ?? null, asked: [...asked], gates: [...mockGates] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelectorAll('.cage')).toHaveLength(look === 'new' ? 2 : 0);
    await then();
    seen.push(told(box));
  }
  expect(seen[0].about).toBeNull();
  expect({ ...seen[1], about: null }).toEqual(seen[0]);
  expect(seen[1].gates.length).toBeGreaterThan(0);
  for (const gate of seen[1].gates) expect(gate).toEqual(['admin', 'platform_owner']);
  return seen[1];
}

const looked = jest.fn();
beforeEach(() => { window.localStorage.clear(); looked.mockClear(); Element.prototype.scrollIntoView = looked; });
afterEach(cleanup);

const READ = 'GET /api/pilot/shadow/evidence/review?limit=200 ';
describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['records in every state', {}, 'P Extraction failed; this document cannot be approved.'],
    ['an empty library', { list: { sources: [], documents: [] } }, 'SPAN No sources have been recorded for this organization yet. This is an empty library, not a cleared queue.'],
    ['the list on its way', { list: 'waiting' }, 'SPAN Loading the evidence library...'],
    ['a list that failed', { list: 'fails' }, 'P Unable to load the evidence review queue.'],
    ['a list that never came', { list: 'lost' }, 'P Failed to fetch'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words.map((one) => one.replace(/\s+/g, ' ')).join('\n').replace(/\nSPAN (?=for this|yet|on the)/g, '')).toContain(says.slice(0, 40));
    expect(seen.asked).toEqual([READ]);
  });

  it('for the platform owner, on both shelves', async () => {
    const seen = await bothWays({ role: 'platform_owner' }, () => press("Gym shelf (this account's gym only)"));
    expect(seen.asked).toEqual(['GET /api/pilot/shadow/evidence/review?limit=200&shelf=platform ', READ]);
    expect(seen.offers).toContain("BUTTON|Gym shelf (this account's gym only)||true|false");
  });

  it.each([
    ['Approve + verify', 0, '{"entityType":"source","entityId":"waits","action":"review","approvalState":"approved"}'],
    ['Reject', 1, '{"entityType":"source","entityId":"good","action":"review","approvalState":"rejected"}'],
    ['Reject', 3, '{"entityType":"document","entityId":"waits","action":"review","approvalState":"rejected"}'],
    ['Confirm index complete', 0, '{"entityType":"document","entityId":"waits","action":"complete_indexing"}'],
  ] as const)('with %s (%s) pressed: sent, then read again', async (name, nth, sent) => {
    const seen = await bothWays({}, () => press(name, nth));
    expect(seen.asked).toEqual([READ, `PATCH /api/pilot/shadow/evidence/review ${sent}`, READ]);
  });

  it('while a decision is on its way: both buttons of that record are held, and no others', async () => {
    const seen = await bothWays({ write: 'waiting' }, () => press('Approve + verify', 1));
    expect(seen.offers.filter((one) => one.endsWith('|true'))).toEqual(['BUTTON|Approve + verify|||true', 'BUTTON|Reject|||true']);
  });

  it.each([
    ['refused', {}, 'P That cannot be done.', 'Document good'],
    ['no reason', {}, 'P Evidence review failed.', 'Document good'],
    ['lost', {}, 'P Failed to fetch', 'Document good'],
    // The decision itself went through, so nothing is named: a name there reads as if that record had failed.
    ['saved', { then: 'fails' }, 'P Unable to load the evidence review queue.', null],
  ] as const)('with a decision that is %s', async (write, more, says, about) => {
    const seen = await bothWays({ write, ...more }, () => press('Approve + verify', 4));
    expect(seen.words).toContain(says);
    expect(seen.about).toBe(about);
    // The list that was read stays.
    expect(seen.words).toContain('H3 Document good');
  });
});

describe('the cage', () => {
  const drawn = (box: HTMLElement) => [...box.querySelectorAll('article')].map((one) => one.className);

  it('is folded shut on what was decided, and never on what waits', async () => {
    const box = await open('new', {});
    expect(drawn(box)).toEqual(['bag open', 'bag shut', 'bag shut', 'envelope open', 'envelope shut', 'envelope shut', 'envelope open']);
    // An approved bag and a rejected one are drawn alike: only the words tell them apart.
    expect(screen.getAllByText('Rejected', { selector: '.stamp' })).toHaveLength(2);
  });

  it.each([['waiting', true], ['fails', true], [{ sources: [], documents: [] }, false]] as const)('with a list that is %j: shut is %s', async (list, shut) => {
    const box = await open('new', { list });
    expect([...box.querySelectorAll('.cage')].map((one) => one.classList.contains('closed'))).toEqual([shut, shut]);
  });

  it('goes up to a decision that failed, and names what it was about', async () => {
    const box = await open('new', { write: 'refused' });
    expect(looked).not.toHaveBeenCalled();
    await press('Reject', 6);
    expect(looked).toHaveBeenCalledTimes(1);
    expect(looked.mock.instances[0]).toBe(screen.getByRole('alert'));
    expect(box.querySelector('.about')?.textContent).toBe('Document broken');
  });

  it.each([['first', 'Source waits', 'waits cannot be done.'], ['second', 'Source good', 'good cannot be done.']] as const)('names the record that was refused, not the one pressed last, when two decisions are out and the %s is refused', async (which, name, says) => {
    const box = await open('new', { write: 'waiting' });
    await press('Approve + verify', 0);
    await press('Reject', 1);
    expect(asked.filter((one) => one.startsWith('PATCH'))).toHaveLength(2);
    if (which === 'second') await answer('saved');
    await answer('refused');
    expect(box.querySelector('.about')?.textContent).toBe(name);
    expect(screen.getByRole('alert').textContent).toContain(says);
    if (which === 'first') { await answer('saved'); expect(box.querySelector('.about')?.textContent).toBe(name); }
  });
});
