/**
 * @jest-environment jsdom
 */

// SCOUT REPORTS IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, tags and requests, in the same order.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import ScoutReportPage from './page';

let mockGates: string[][] = [];
jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => { mockGates.push(allowedRoles); return children; } }));
let mockSession: { role: string | null; loading: boolean } = { role: 'admin', loading: false };
jest.mock('@/components/usePilotSession', () => ({ usePilotSession: () => mockSession }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children, href, className }: { children: ReactNode; href: string; className?: string }) => <a href={href} className={className}>{children}</a> }));

const AT = '2026-12-28T12:00:00.000Z';
const job = (jobId: string, status: string, more: object = {}) => ({ jobId, status, sessionType: 'scout_report', safetyStatus: 'passed', createdAt: AT, completedAt: '2026-12-28T12:00:42.000Z', ...more });
const REPORT = { resultStatus: 'ok', profileTier: 'gold', summary: 'Sharp off the jab.', strengths: ['Feet set'], growthAreas: ['Right hand home'], recommendedTopics: ['guard'], insightNotes: 'Watch round three.' };
const JOBS = [
  job('aaaaaaaa-1', 'completed', { output: REPORT }), job('bbbbbbbb-2', 'completed', { safetyStatus: 'filtered', output: { ...REPORT, summary: 'Never shown.' } }), job('cccccccc-3', 'pending'), job('dddddddd-4', 'running'),
  job('eeeeeeee-5', 'failed', { error: 'worker stopped' }), job('ffffffff-6', 'cancelled', { error: 'expired' }),
  job('gggggggg-7', 'completed', { sessionType: 'board_summary', output: { resultStatus: 'ok', summary: 'Quiet month.' } }), job('hhhhhhhh-8', 'completed', { sessionType: 'board_summary', safetyStatus: 'filtered' }),
  job('iiiiiiii-9', 'completed', { sessionType: 'heavy_bag' }), job('jjjjjjjj-0', 'failed', { sessionType: 'heavy_bag' }),
];
const METRICS = {
  organizationId: 'o', period: '30 days', effectiveness: { avgRecommendationScore: null, concernedTopics: ['weight'] },
  engagement: { dailyActiveUsers: 4, avgMessagesPerSession: null, feedbackRate: null, usersByTier: { bronze: 5, silver: 3, gold: 2 }, newUsersThisPeriod: 1 },
  safety: { highRiskFlagCount: 0, escalationsToHuman: 1, flaggedTopicsNeedingReview: [] }, growth: { totalInteractions: 77, reviewedHelpfulRate: 0.8 },
};
type How = 'fails' | 'lost' | 'waiting';
interface Server { role?: string; opening?: boolean; jobs?: object[] | How; metrics?: How | null; send?: 'refused' | 'lost' | 'waiting' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 4; i += 1) { jest.runOnlyPendingTimers(); for (let k = 0; k < 10; k += 1) await Promise.resolve(); } });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockSession = { role: server.role ?? 'admin', loading: Boolean(server.opening) };
  mockGates = [];
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const jobs = url.includes('/jobs');
    const how = jobs ? server.jobs : url.includes('/metrics') ? server.metrics : server.send;
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'The worker is off.' }, 503);
    if (jobs) return answer({ ok: true, jobs: server.jobs ?? JOBS });
    if (url.includes('/metrics')) return answer({ ok: true, metrics: server.metrics === null ? null : METRICS });
    return answer({ state: 'queued', jobId: 'kkkkkkkk-1' });
  }) as unknown as typeof fetch;
  const { container } = render(<ScoutReportPage />);
  await settle();
  return container;
}
const press = async (name: string | RegExp) => { fireEvent.click(screen.getAllByRole('button', { name })[0]); await settle(); };

/** Every word with the kind of part it stands in, every control and how it stands, every tag and notice, in the order of the page. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input')].map((one) => [one.tagName, one.id, one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, (one as HTMLInputElement).maxLength].join('|'));
  const notices = [...box.querySelectorAll('.badge, .stamp, .plaque, .stat, .gauge, [role="alert"], [role="status"]')].map((one) => `${one.classList[0]} ${one.getAttribute('role')} ${one.textContent}`);
  return { words, offers, notices, asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(mockGates.at(-1)).toEqual(['admin', 'platform_owner', 'coach', 'athlete', 'parent', 'board', 'staff', 'volunteer']);
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => { window.localStorage.clear(); jest.useFakeTimers(); });
afterEach(() => { cleanup(); jest.useRealTimers(); });

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['the office', {}, 'SPAN 77', 2],
    ['a coach, without the readings', { role: 'coach' }, 'SPAN Pending', 1],
    ['a role it is not for', { role: 'athlete' }, 'P SHADOW', 0],
    ['the platform owner, with a way to that desk', { role: 'platform_owner' }, 'A Omega', 0],
    ['a session still opening', { opening: true }, 'H1 Opening Scout', 2],
    ['nothing in yet', { jobs: [], metrics: null }, 'P No Scout Reports yet. Generate one above — it is processed by the background worker and listed here when complete.', 2],
    ['reports on their way', { jobs: 'waiting' }, 'P Loading...', 2],
    ['reports that failed', { jobs: 'fails' }, 'P Not available -- the reports could not be read.', 2],
    ['reports that never came', { jobs: 'lost' }, 'P Scout Reports could not be loaded.', 2],
    ['readings that failed', { metrics: 'fails' }, 'P Not available -- The Scorecard could not be read.', 2],
  ] as [string, Server, string, number][])('to %s', async (_who, server, says, requests) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toHaveLength(requests);
  });

  it.each([
    [/aaaaaaaa/, 'Sharp off the jab.'], [/bbbbbbbb/, 'Withheld'], [/Pending/, 'Queued for secure background processing.'], [/Failed/, 'worker stopped'], [/Cancelled/, 'the request expired before'],
  ])('with the report %s opened', async (name, says) => {
    const seen = await bothWays({}, () => press(name));
    expect(seen.words.join()).toContain(says);
    expect(seen.words.join()).not.toContain('Never shown.');
  });

  it.each([
    [undefined, 'Queued as job kkkkkkkk'], ['refused', 'The worker is off.'], ['lost', 'The generation request could not be sent.'], ['waiting', 'Queuing…'],
  ] as const)('with a report asked for, and the answer %s', async (send, says) => {
    const seen = await bothWays({ send }, async () => { fireEvent.change(screen.getByLabelText('Generate (optional focus)'), { target: { value: 'the last cycle' } }); await press('Generate scout report'); });
    expect(seen.words.join()).toContain(says);
    expect(seen.asked.filter((one) => one.includes('the last cycle'))).toHaveLength(1);
  });
});

it('opens a telegram and folds it again, and has nothing of its own in the old look', async () => {
  await open('new', {});
  const first = () => screen.getByRole('button', { name: /aaaaaaaa/ }).className;
  expect(first()).toBe('wire folded');
  await press(/aaaaaaaa/);
  expect(first()).toBe('wire open');
  await press(/aaaaaaaa/);
  expect(first()).toBe('wire folded');
  expect((await open('old', {})).querySelector('.wire, .form, .mast, [data-paper]')).toBeNull();
});
