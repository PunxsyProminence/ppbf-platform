/**
 * @jest-environment jsdom
 */

// SYSTEM IN BOTH LOOKS, through the page itself (issue #3131): the platform owner's view and the gym admin's, one server,
// two drawings, the same words, controls, tables and requests. Who may open it is page.guard.test.tsx.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactElement } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import AdminSystemPage from './page';

const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => router }));
let mockRole = 'organization_admin';
const guarded = jest.fn();
jest.mock('@/src/server/pilot/pageGuard', () => ({ requirePageRole: async (roles: string[]) => { guarded(roles); return { accountId: 'acct_1', organizationId: 'org_1', role: mockRole }; } }));
jest.mock('@/src/server/pilot/pilotOpsReadiness', () => ({ buildPilotOpsReadinessReport: () => ({ shadowWorker: { enabled: true } }) }));
let mockRegistered = false;
jest.mock('@/src/server/pilot/paymentConnect', () => ({ readPaymentPlatformConfig: () => ({ connectClientId: mockRegistered ? 'x' : null, platformSecretKey: 'x', webhookSecret: 'x' }) }));
type Rows = 'some' | 'none' | 'fail';
let mockRows: Rows = 'some';
let asked: string[] = [];
const mockRead = (what: string, args: unknown[], rows: unknown[]) => {
  asked.push(`${what} ${JSON.stringify(args)}`);
  return mockRows === 'fail' ? Promise.reject(new Error('database unavailable')) : Promise.resolve(mockRows === 'none' ? [] : rows);
};
const FINDING = {
  finding_id: 'lf_1', title: 'Late guard drop', statement: 'Hands drop in the third round.', applies_to: 'Youth boxers', prediction_statement: 'A guard drill holds them up.', known_limitations: 'Six athletes.',
  competing_explanations: '', contradiction_note: 'One paper disagrees.', domain: 'technical', local_tier: 'local_pattern', status: 'active', athletes_observed: 6, observation_span_days: 40, independent_observers: 1, prediction_outcome: null, agrees_with_literature: 'agrees',
};
const CITATION = { source_id: 'src_1', claimed_title: 'Punch kinematics', identifier_kind: 'doi', identifier_value: '10.1000/xyz', outcome: 'resolved_title_match', retrieved_title: null, match_method: 'title_overlap', match_score: '0.830', checked_at: new Date('2026-10-02T02:30:00Z'), review_signal: 'ok', verification_state: 'unverified' };
const RETRACTION = { source_id: 'src_2', title: 'An older study', status: 'retracted', notice_type: 'retraction', notice_date: '2026-09-02', disposition: null, dependent_chunks: '3', checked_at: new Date('2026-10-02T10:00:00Z'), action_signal: 'urgent_unhandled' };
jest.mock('@/src/server/pilot/localFindings', () => ({ listLocalFindings: (...args: unknown[]) => mockRead('findings', args, [FINDING]) }));
jest.mock('@/src/server/pilot/sourceCitationChecks', () => ({ getSourceCitationStatus: (...args: unknown[]) => mockRead('citations', args, [CITATION]) }));
jest.mock('@/src/server/pilot/sourceRetractionChecks', () => ({ getSourceRetractionStatus: (...args: unknown[]) => mockRead('retractions', args, [RETRACTION]) }));

interface Server { role?: string; rows?: Rows; registered?: boolean; params?: Record<string, string>; write?: 'saved' | 'refused' | 'lost' | 'waiting' }
const settle = () => act(async () => { for (let i = 0; i < 15; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockRole = server.role ?? 'organization_admin';
  mockRows = server.rows ?? 'some';
  mockRegistered = server.registered ?? false;
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    asked.push(`${init?.method} ${String(input).replace(/^https?:\/\/[^/]+/, '')} ${String(init?.body)}`);
    if (server.write === 'waiting') return new Promise(() => {});
    if (server.write === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve({ ok: server.write !== 'refused', status: 403, json: async () => (server.write === 'refused' ? { error: 'Not your tier.' } : {}) });
  }) as unknown as typeof fetch;
  const page = (await AdminSystemPage({ searchParams: Promise.resolve(server.params ?? {}) })) as ReactElement<Record<string, unknown>>;
  const view = page.type as (props: Record<string, unknown>) => Promise<ReactElement> | ReactElement;
  const { container } = render(await view(page.props));
  await settle();
  return container;
}

/** Every word with the kind of part it stands in, every control as it stands, every notice, and every table's own names. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, form')].map((one) => [
    one.tagName, one.id, one.getAttribute('name'), one.getAttribute('aria-label'), one.getAttribute('href'), one.getAttribute('action'), one.getAttribute('target'), one.tagName === 'FORM' ? '' : one.textContent, (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, (one as HTMLInputElement).required,
  ].join('|'));
  const named = [...box.querySelectorAll('[aria-labelledby], [role="alert"], [role="status"]')].map((one) => `${one.tagName} ${one.tagName === 'TABLE' ? '' : one.getAttribute('role')} ${document.getElementById(one.getAttribute('aria-labelledby') ?? '')?.textContent}`);
  return { words, offers, named, asked: [...asked] };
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
  expect(guarded.mock.calls.every(([roles]) => roles.join() === 'platform_owner,organization_admin')).toBe(true);
  return seen[1];
}
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = async (name: string) => { fireEvent.submit(screen.getByRole('button', { name }).closest('form') as HTMLFormElement); await settle(); };

beforeEach(() => { window.localStorage.clear(); guarded.mockClear(); jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); jest.restoreAllMocks(); });

describe('says, offers and asks for what the old look does', () => {
  it.each([[true, false], [false, true]])('to the platform\'s owner, registered or not (%s)', async (registered, told_) => {
    const seen = await bothWays({ role: 'platform_owner', registered });
    expect(seen.words.some((one) => one.includes('Platform account registration'))).toBe(told_);
    expect(seen.words.filter((one) => one === 'TD No runtime status recorded').length).toBeGreaterThan(100);
    expect(seen.words.filter((one) => one.startsWith('TD Status unavailable.')).length).toBeGreaterThan(30);
    expect(seen.asked).toEqual([]);
  });

  it.each([
    ['some', 'B Late guard drop', 0],
    ['none', 'P None recorded.', 3],
    ['fail', 'P This could not be read just now.', 3],
  ] as const)('to a gym\'s admin, with %s to read', async (rows, says, times) => {
    const seen = await bothWays({ rows });
    expect(seen.words.filter((one) => one === says)).toHaveLength(times || 1);
    expect(seen.asked).toHaveLength(3);
    if (rows === 'fail') expect(seen.words).not.toContain('P None recorded.');
  });

  it('with the lists narrowed', async () => {
    const seen = await bothWays({ params: { domain: 'safety', review_signal: 'ok' } });
    expect(seen.asked[0]).toBe('findings ["org_1",{"domain":"safety"}]');
    expect(seen.offers.filter((one) => /^INPUT\|\|(domain|review_signal)\|/.test(one))).toHaveLength(2);
  });

  it.each(['saved', 'refused', 'lost', 'waiting'] as const)('with a finding raised that is %s', async (write) => {
    const seen = await bothWays({ write }, async () => { fill('Title', 'Slow feet'); fill('What you found', 'They stop in round two.'); await press('Raise finding'); });
    expect(seen.asked[3]).toBe('POST /api/pilot/admin/local-findings {"title":"Slow feet","statement":"They stop in round two.","domain":"technical","originating_source":"coach_observation"}');
    const says = { saved: 'P Finding raised at observation.', refused: 'P Not saved. Not your tier.', lost: 'P Not saved. The server could not be reached.', waiting: 'H3 Raise a finding' }[write];
    expect(seen.words).toContain(says);
  });

  it('with a tier changed to one that needs its prediction', async () => {
    const seen = await bothWays({ write: 'refused' }, async () => { fill('Move to tier', 'local_tested'); fill('Why (at least 15 characters)', 'Held up three times.'); await press('Change tier'); });
    expect(seen.offers.some((one) => one.startsWith('TEXTAREA|advance-prediction|'))).toBe(true);
    expect(seen.asked[3]).toContain('"to_tier":"local_tested"');
  });
});

describe('the sheets', () => {
  it('bring the server\'s answer into sight', async () => {
    const seen = jest.fn();
    Element.prototype.scrollIntoView = seen;
    await open('new', { write: 'refused' });
    fill('Title', 'Slow feet');
    fill('What you found', 'They stop.');
    await press('Raise finding');
    expect(seen.mock.contexts.map((one) => (one as HTMLElement).textContent)).toEqual(['Not saved. Not your tier.']);
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  const css = readFileSync(path.join(__dirname, 'BoilerRoom.module.css'), 'utf8');

  it.each([['platform_owner', 2], ['organization_admin', 3]] as const)('have every column\'s name on a card and say what each part is (%s)', async (role, tables) => {
    await open('new', { role });
    expect(screen.getAllByRole('table')).toHaveLength(tables);
    expect([...document.querySelectorAll('table, thead, tbody, tr, th, td')].every((one) => one.getAttribute('role'))).toBe(true);
    for (const table of screen.getAllByRole('table')) {
      const drawn = [...css.matchAll(new RegExp(`aria-labelledby='${table.getAttribute('aria-labelledby')}'\\] td:nth-child\\((\\d+)\\)::before \\{ content: '([^']+)'`, 'g'))].map(([, n, name]) => [Number(n), name]);
      expect(drawn).toEqual(within(table).getAllByRole('columnheader').map((one, i) => [i + 1, one.textContent]));
    }
  });
});
