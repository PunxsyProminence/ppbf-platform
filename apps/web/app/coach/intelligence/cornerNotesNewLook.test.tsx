/**
 * @jest-environment jsdom
 */

// THE CORNER OF THE RING IN BOTH LOOKS, through the pages themselves (issue #3131): the Morning Read and Athlete
// Intelligence, one room. One server, two drawings: the same words, controls, tags, notices and requests, in the same
// order, and the same people let in. What the app worked out about a child says so, and says how sure it is, in both.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import AthleteIntelligencePage from '../athlete-intelligence/page';
import CoachIntelligencePage from './page';

let letIn: string[][] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { letIn.push(allowedRoles); return children; },
}));
jest.mock('next/navigation', () => ({ usePathname: () => '/coach/intelligence' }));
jest.mock('@/components/roleSession', () => {
  const session = { role: 'coach' };
  return { ...jest.requireActual('@/components/roleSession'), getRoleSessionSnapshot: () => session, subscribeRoleSession: () => () => {} };
});

const LONG = 'A'.repeat(75);
const at = '2026-08-10T12:00:00.000Z';
const DIGEST = {
  open_safety_escalations: [
    { athlete_id: 'ath-1', athlete_name: 'Jordan P.', escalation_id: 'e-1', source_type: 'near_miss', severity: 'critical', reason: 'Pain 9/10 reported after sparring.', created_at: at, pain_report: true },
    { athlete_id: 'ath-2', athlete_name: 'Sam R.', escalation_id: 'e-2', source_type: 'near_miss', severity: 'moderate', reason: 'Slipped on the apron.', created_at: at },
  ],
  open_compliance_violations: [{ athlete_id: 'ath-3', athlete_name: 'Rosa D.', violation_id: 'v-1', rule_id: 'r-1', rule_name: 'Waiver on file', severity: 'high', status: 'under_review', days_open: 3 }],
  expiring_holds: [{ athlete_id: 'ath-4', athlete_name: 'Kim L.', hold_id: 'h-1', expires_at: '2026-08-20 00:00:00+00' }],
  readiness_concerns: [{ athlete_id: 'ath-2', athlete_name: LONG, red_days: 3 }, { athlete_id: 'ath-1', athlete_name: 'Jordan P.', red_days: 5 }],
  fading_attendance: [{ athlete_id: 'ath-3', athlete_name: 'Rosa D.', training_days_early: 6, training_days_late: 2 }],
  stalled_gaps: [{ athlete_id: 'ath-1', athlete_name: 'Jordan P.', gap_type: 'endurance', gap_description: 'Fades in round 3', days_open: 21 }],
  unreviewed_sessions: [{ athlete_id: 'ath-1', athlete_name: 'Jordan P.', session_id: 's-1', session_date: '2026-08-01', days_waiting: 15 }],
};

const entry = (resultId: string, result: object = {}, formulaRequiresHumanReview = false) => ({
  result: {
    resultId, formulaId: 'CORE-01', formulaVersion: '1.0.0', outputKey: 'acute_load', policyVersion: 'p1', parameters: {}, value: 412, unit: 'load_au', computedAt: '2026-08-28T14:00:00.000Z',
    inputObservationIds: ['o-1', 'o-2'], validation: { state: 'valid', hardBlocks: [], warnings: [] }, quality: { confidence: 'HIGH', completeness: 1, worstSourceQuality: 'verified' }, unavailableReason: null, ...result,
  },
  formulaRequiresHumanReview,
  perResultReviewState: null,
});
const ITEMS = [
  entry('sure'),
  entry('short', { formulaId: 'MVP-09', outputKey: 'raw_change', parameters: { metricKey: 'sleep_hours', windowDays: 28 }, value: -1.5, unit: 'hours', validation: { state: 'warning', hardBlocks: [], warnings: ['SHORT_BASELINE'] } }),
  entry('too-few', { formulaId: 'MVP-09', outputKey: 'z', parameters: { metricKey: 'mood', windowDays: 28 }, value: null, unavailableReason: 'INSUFFICIENT_HISTORY', validation: { state: 'insufficient', hardBlocks: ['INSUFFICIENT_HISTORY'], warnings: [] }, inputObservationIds: ['o-1'] }),
  entry('no-reason', { value: null, validation: { state: 'unsupported', hardBlocks: [], warnings: [] } }),
  entry('unsure', { value: 0, quality: { confidence: 'INSUFFICIENT', completeness: 0.4, worstSourceQuality: null } }, true),
  entry('wrong', { validation: { state: 'invalid', hardBlocks: ['RPE_OUT_OF_RANGE'], warnings: [] } }),
];
const model = (more: object = {}) => ({
  organizationId: 'org-a', athleteId: 'ath-1', generatedAt: '2026-08-29T09:00:00.000Z', formulaOutputs: { availability: 'available', items: ITEMS },
  trainingAttempts: { availability: 'available', items: [{ attempt_id: 'a-1' }] }, metricTransfer: { availability: 'none_recorded', items: [], windowDays: 60 }, reviewedFilmStudy: { availability: 'none_recorded', items: [] }, ...more,
});
const bucket = (label: string, sessions: number, sessionsWithReps: number, sessionsWithPlannedMinutes: number) => ({ key: label, label, sessions, reps: 40, sessionsWithReps, plannedMinutes: 30, sessionsWithPlannedMinutes });
const exposure = (total: number) => ({
  athleteId: 'ath-1', window: { from: '2026-09-06', to: '2026-10-03' }, groupSessionsCounted: false,
  drillSessions: { total: bucket('All', total, 2, 2), byContactLevel: [bucket('No contact', 3, 2, 3), bucket('Light contact', 1, 0, 0)], bySkillFamily: [bucket('Family not mapped yet', 2, 2, 1)], pendingVerification: total ? 2 : 0, disputedExcluded: total ? 1 : 0 },
  rounds: total ? { total: 9, attempts: 3, byContext: [{ contextType: 'open_floor', rounds: 9, attempts: 1 }], disputedExcluded: 1 } : { total: 0, attempts: 0, byContext: [], disputedExcluded: 0 },
});

type Answer = object | 'fails' | 'lost' | 'waiting';
interface Server { digest?: Answer; roster?: Answer; model?: Answer; exposure?: Answer }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(Page: () => ReactNode, look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  letIn = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const how: Answer = url.endsWith('/coach/intelligence') ? server.digest ?? DIGEST
      : url.includes('/athletes/list') ? server.roster ?? { items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }, { athlete_id: 'ath-2', full_name: LONG }] }
        : url.includes('/athlete-intelligence?') ? server.model ?? model()
          : url.includes('/athlete-drill-exposure?') ? server.exposure ?? exposure(4) : 'lost';
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
    return Promise.resolve({ ok: true, status: 200, json: async () => how });
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  return container;
}
const pick = async (id = 'ath-1') => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: id } }); await settle(); };

/** Every word with the kind of part it stands in, every control, every tag and notice, and every table row. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select')].map((one) => [one.tagName, one.id, one.textContent, one.getAttribute('href'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled].join('|'));
  const tags = [...box.querySelectorAll('.badge')].map((one) => `${[...one.classList].find((name) => name.startsWith('badge--'))} ${one.textContent}`);
  const notices = [...box.querySelectorAll('[role="alert"], .empty, .working')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const lines = [...box.querySelectorAll('li')].map((one) => one.textContent);
  const rows = screen.queryAllByRole('row').map((row) => within(row).queryAllByRole(/^(cell|columnheader|rowheader)$/ as unknown as 'cell').map((cell) => cell.textContent));
  return { words, offers, tags, notices, lines, rows, asked: [...asked], letIn: letIn[0] };
}
async function bothWays(Page: () => ReactNode, server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(Page, look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].words.length).toBeGreaterThan(10);
  expect(seen[1].letIn).toEqual(['coach', 'admin']);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('the Morning Read says, offers and asks for what the old look does', () => {
  it('with something in all seven reads', async () => {
    const seen = await bothWays(CoachIntelligencePage, {});
    expect(seen.tags).toEqual(['badge--restricted ▲Pain report', 'badge--monitor ◉moderate', 'badge--restricted ▲high']);
    expect(seen.lines.filter((line) => line?.includes(' — '))).toHaveLength(9);
    // In the order the server gave, not by how many days: nobody is ranked here.
    expect(seen.words.filter((word) => word.startsWith('A ')).slice(-7, -1)).toEqual([`A ${LONG}`, 'A Jordan P.', 'A Rosa D.', 'A Jordan P.', 'A Assign a drill', 'A Jordan P.']);
    expect(seen.offers.filter((one) => one.includes('Escalation queue'))).toHaveLength(2);
    expect(seen.asked).toEqual(['GET /api/pilot/coach/intelligence ']);
  });

  it.each([
    ['nothing over a line', Object.fromEntries(Object.keys(DIGEST).map((key) => [key, []])), 'null Nothing needs your eyesNo item crossed a threshold. This is a read of the ledger, not a guarantee the floor is fine.'],
    ['the read on its way', 'waiting', 'null Reading the ledger...'],
    ['a read that failed', 'fails', 'alert ▲FailedUnable to load the digest. Items may exist that are not shown here.'],
    ['a read that never came', 'lost', 'alert ▲FailedFailed to fetch Items may exist that are not shown here.'],
  ] as [string, Answer, string][])('with %s', async (_what, digest, says) => {
    expect((await bothWays(CoachIntelligencePage, { digest })).notices).toEqual([says]);
  });
});

describe('Athlete Intelligence says, offers and asks for what the old look does', () => {
  it('before anybody is chosen', async () => {
    const seen = await bothWays(AthleteIntelligencePage, {});
    expect(seen.words).toContain('P Choose an athlete to see what has been computed for them.');
    expect(seen.asked).toEqual(['GET /api/pilot/athletes/list ']);
  });

  it('with every kind of number, how sure it is, what it rests on, and why there is none', async () => {
    const seen = await bothWays(AthleteIntelligencePage, {}, pick);
    expect(seen.tags).toEqual(['badge--cleared ✓valid', 'badge--monitor ◉warning', 'badge--filed ▣Provisional: fewer than 14 check-ins in the last 28 days', 'badge--filed ▣insufficient', 'badge--filed ▣unsupported', 'badge--cleared ✓valid', 'badge--restricted ✕invalid']);
    const page = seen.words.join('\n');
    for (const words of ['Needs 7 check-ins in the last 28 days', 'no reason recorded', 'INSUFFICIENT', 'no source quality recorded', 'not a review queued']) expect(page).toContain(words);
    expect(seen.rows).toHaveLength(6);
    expect(seen.asked.slice(1).sort()).toEqual(['GET /api/pilot/coach/athlete-drill-exposure?athlete_id=ath-1 ', 'GET /api/pilot/coach/athlete-intelligence?athlete_id=ath-1 ']);
  });

  it.each([
    ['nothing computed', { model: model({ formulaOutputs: { availability: 'none_recorded', items: [] } }), exposure: exposure(0) }, 'null Nothing has been computed for this athlete'],
    ['the numbers on their way', { model: 'waiting', exposure: 'waiting' }, 'null Reading computed values...'],
    ['numbers that could not be read', { model: 'fails' }, 'alert This athlete’s computed values could not be read.Nothing is shown below, because a failed read is not an empty record.'],
    ['an answer without the numbers', { model: {} }, 'alert This athlete’s computed values could not be read.'],
    ['counts that could not be read', { exposure: 'fails' }, 'alert This athlete’s drill exposure could not be read.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(AthleteIntelligencePage, server, pick);
    expect(seen.notices.some((one) => one.startsWith(says))).toBe(true);
  });

  it('with a roster that failed, and one press to ask again', async () => {
    const seen = await bothWays(AthleteIntelligencePage, { roster: 'fails' }, async () => {
      expect(screen.getByRole('alert').textContent).toBe('Your roster could not be loaded.Retry');
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await settle();
    });
    expect(seen.asked).toHaveLength(2);
    expect(seen.words.join()).not.toContain('Choose an athlete to see');
  });

  it('with other days asked for', async () => {
    const seen = await bothWays(AthleteIntelligencePage, {}, async () => {
      await pick();
      fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-09-10' } });
      await settle();
    });
    expect(seen.asked.at(-1)).toBe('GET /api/pilot/coach/athlete-drill-exposure?athlete_id=ath-1&from=2026-09-10&to=2026-10-03 ');
  });
});

describe('a guess never looks like a fact', () => {
  it('every number the app worked out is on the machine\'s paper, and nothing else is', async () => {
    const box = await open(AthleteIntelligencePage, 'new', {});
    await pick();
    const strips = [...box.querySelectorAll('.printed')];
    expect(strips).toHaveLength(ITEMS.length);
    for (const strip of strips) {
      expect(strip.closest('section')?.getAttribute('aria-labelledby')).toBe('formula-outputs-heading');
      expect(strip.querySelector('[data-testid="quality-line"]')?.textContent).toMatch(/^Validation \w+ · confidence \w+ · completeness \d+%/);
      expect(strip.textContent).toMatch(/Computed .+ from \d observations?$/);
    }
    // A blank is drawn as a blank, and a real nought as a number.
    expect(strips.map((strip) => (strip.querySelector('.none') ? 'none' : strip.querySelector('.value')?.textContent))).toEqual(['412 load_au', '-1.5 hours', 'none', 'none', '0 load_au', '412 load_au']);
  });

  it('every pad is drawn alike: no read is made to look worse than its words', async () => {
    const box = await open(CoachIntelligencePage, 'new', {});
    expect(new Set([...box.querySelectorAll('section > h2')].map((one) => one.className))).toEqual(new Set(['pad']));
    expect(new Set([...box.querySelectorAll('section > ul > li')].map((one) => one.className))).toEqual(new Set(['slip']));
  });
});
