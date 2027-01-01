/**
 * @jest-environment jsdom
 */

// WHO TO SEE FIRST IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// figures, controls, notices and requests, in the same order. The new one is a statistician's table: a sheet for each
// athlete, a box for each figure, a slide rule for the window.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import PerformanceAnalyticsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const athlete = (athlete_id: string, full_name: string, more: object = {}) => ({
  athlete_id, full_name, sessions_total: 3, sessions_completed: 3, avg_rpe: 6.5, avg_session_load: 390, session_load_count: 1, training_days: 8, readiness_count: 6, avg_readiness: 7.1,
  readiness_early_avg: 7, readiness_late_avg: 7.1, open_gaps: 0, active_assignments: 0, avg_assignment_completion: null, ...more,
});
const REGISTER = { window_from: '2026-09-21', window_to: '2026-10-18', days_present: 3, days_absent: 1, days_excused: 1, attendance_rate: 0.75, last_present_day: '2026-10-06', days_since_last_present: 12 };
const ROLLUP = [
  athlete('quiet', 'Ace Example'),
  athlete('behind', 'Bo Example', { active_assignments: 2, avg_assignment_completion: 0, session_load_count: 4 }),
  athlete('missed', 'Cruz Example', { sessions_completed: 0, avg_rpe: 0, avg_session_load: 0 }),
  athlete('gaps', LONG, { open_gaps: 3, readiness_early_avg: 6, readiness_late_avg: 7.6, attendance_28d: REGISTER }),
  athlete('falling', 'Eli Example', { readiness_early_avg: 7.5, readiness_late_avg: 6 }),
  // Nothing recorded at all, and beside it a register that marked three days and none of them present.
  athlete('nothing', 'Finn Example', { sessions_total: 0, sessions_completed: 0, avg_rpe: null, avg_session_load: null, session_load_count: 0, training_days: 0, training_days_recorded: 0, readiness_count: 0, avg_readiness: null, readiness_early_avg: null, readiness_late_avg: null, attendance_28d: null }),
  athlete('absent', 'Gia Example', { training_days: 0, training_days_recorded: 3, attendance_28d: { ...REGISTER, days_present: 0, days_absent: 3, attendance_rate: 0, last_present_day: null, days_since_last_present: null } }),
];
const WEEKS = [['2026-11-13', '2026-11-19'], ['2026-11-06', '2026-11-12'], ['2026-10-30', '2026-11-05'], ['2026-10-23', '2026-10-29'], ['2026-10-16', '2026-10-22']].map(([first_day, last_day], week_index) => ({ week_index, first_day, last_day }));
const COVERAGE = [['logged', 4, 4], ['partly_logged', 4, 2], ['rest_marked', 0, 0], ['not_logged', 0, 0]].map(([status, attended, rated], week_index) => ({ athlete_id: 'quiet', week_index, attended, rated, marked_days: 0, status }));
const MARKS = [
  { mark_id: 'm1', athlete_id: 'quiet', kind: 'rest', first_day: '2026-10-30', last_day: '2026-11-05' },
  { mark_id: 'm2', athlete_id: 'quiet', kind: 'away', first_day: '2026-12-01', last_day: '2026-12-05' },
];
type How = 'fails' | 'lost' | 'waiting';
interface Server { rollup?: object[] | How; marks?: object[] | How; coverage?: object[] | null; write?: 'saved' | 'refused' | 'lost' | 'waiting' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (!/rest-marks|analytics/.test(url)) return answer({}, 401);
    const wrote = init?.method === 'POST' || init?.method === 'DELETE';
    const how = wrote ? server.write ?? 'saved' : url.includes('/rest-marks') ? server.marks ?? MARKS : server.rollup ?? ROLLUP;
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({}, 503);
    if (how === 'refused') return answer({ error: 'That cannot be done.' }, 403);
    if (wrote) return answer({ ok: true });
    return url.includes('/rest-marks') ? answer({ today: '2026-11-19', weeks: WEEKS, marks: how, coverage: server.coverage === undefined ? COVERAGE : server.coverage }) : answer({ items: how });
  }) as unknown as typeof fetch;
  const { container } = render(<PerformanceAnalyticsPage />);
  await settle();
  return container;
}
/** What the page itself asked for: the frame every page stands in asks who is signed in. */
const own = (all: string[]) => all.filter((one) => /rest-marks|analytics/.test(one));
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };

/** Every word with the kind of part it stands in, every control, every notice and tag, every figure under its label, and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, summary')].map((one) => [
    one.tagName, one.closest('label')?.textContent ?? one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('aria-pressed'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const notices = [...box.querySelectorAll('.badge, .empty, .working, [role="alert"], [role="status"], [data-week-status]')].map((one) => `${one.getAttribute('role')} ${one.className.match(/badge--\w+/)?.[0]} ${one.getAttribute('data-week-status')} ${one.textContent}`);
  const figures = [...box.querySelectorAll('dl')].map((one) => [...one.children].map((each) => [...each.children].map((part) => `${part.tagName} ${part.textContent}`).join(' = ')));
  const parts = [...box.querySelectorAll('nav, section, li, [aria-label]')].map((one) => `${one.tagName} ${one.getAttribute('aria-label')}`);
  return { words, offers, notices, figures, parts, asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it('with a roster: every figure under its own label, a dash where nothing was recorded and 0 where a 0 was', async () => {
    const seen = await bothWays({});
    expect(seen.figures).toHaveLength(ROLLUP.length);
    expect(seen.figures.every((one) => one.length === 9)).toBe(true);
    const of = (name: string) => seen.figures[seen.words.filter((one) => /^SPAN .*(Example|Vanderwoude)$/.test(one)).indexOf(`SPAN ${name}`)];
    expect(of('Finn Example')).toEqual([
      'DT Sessions = DD 0/0', 'DT Avg RPE = DD —', 'DT Avg session load (RPE × min, unvalidated) = DD —', 'DT Training days = DD —', 'DT Attendance, last 28 days = DD —',
      'DT Last marked present = DD —', 'DT Readiness = DD —', 'DT Open gaps = DD 0', 'DT Drill completion = DD —',
    ]);
    expect(of('Cruz Example').slice(0, 4)).toEqual(['DT Sessions = DD 0/3', 'DT Avg RPE = DD 0.0', 'DT Avg session load (RPE × min, unvalidated) = DD 0(1 session)', 'DT Training days = DD 8']);
    expect(of('Gia Example')).toEqual(expect.arrayContaining(['DT Training days = DD 0', 'DT Last marked present = DD Not marked present on the class register']));
    expect(of('Bo Example')).toContain('DT Drill completion = DD 0%(2 active)');
    expect(of(LONG)).toContain('DT Attendance, last 28 days = DD 75% (present 3 of 4 days marked on the class register, 1 excused)(9/21/2026 to 10/18/2026)');
    expect(seen.notices.filter((one) => one.includes('badge--')).join()).toMatch(/restricted null ▲readiness falling.*restricted null ▼falling.*3 open gaps.*rising.*drills behind.*3 booked, not completed.*steady/);
  });

  it('in the order the old page has them: nobody is put anywhere new', async () => {
    const seen = await bothWays({});
    expect(seen.words.filter((one) => /^SPAN .*(Example|Vanderwoude)$/.test(one))).toEqual(['Eli Example', LONG, 'Bo Example', 'Cruz Example', 'Finn Example', 'Ace Example', 'Gia Example'].map((one) => `SPAN ${one}`));
  });

  it.each([
    ['the rollup on its way', { rollup: 'waiting' }, 'SPAN Loading performance rollup...', 'No athletes'],
    ['a rollup that failed', { rollup: 'fails' }, 'P Failed to load performance analytics: 503', 'No athletes'],
    ['a rollup that never came', { rollup: 'lost' }, 'DIV The rollup could not be read', 'No athletes'],
    ['nobody in the gym', { rollup: [] }, 'DIV No athletes in your gym yet', 'could not be read'],
    ['the marks on their way', { marks: 'waiting' }, 'P Loading rest and away marks...', 'could not be loaded'],
    ['marks that failed', { marks: 'fails' }, 'P Rest and away marks could not be loaded. This is not a statement that none are recorded.', 'Not logged'],
    ['weeks whose status could not be read', { coverage: null }, 'SPAN Status not read', 'Not logged'],
  ] as [string, Server, string, string][])('with %s', async (_what, server, says, never) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.words.join()).not.toContain(never);
    expect(own(seen.asked)).toEqual(['GET /api/pilot/coach/rest-marks ', 'GET /api/pilot/analytics/performance?window_days=28 ']);
  });

  it('with the weeks of one athlete: a word and a sign for each, never a load or a nought', async () => {
    const seen = await bothWays({ rollup: [ROLLUP[0]] });
    expect(seen.notices.filter((one) => / (logged|partly_logged|rest_marked|not_logged|unread) /.test(one))).toEqual([
      'null undefined logged ✓ Logged · 4 of 4 rated', 'null undefined partly_logged ◐ Partly logged · 2 of 4 rated', 'null undefined rest_marked — Rest (marked) · no sessions',
      'null undefined not_logged ? Not logged · no sessions', 'null undefined unread Status not read',
    ]);
    expect(seen.words).toContain('SPAN Marked ahead');
    expect(seen.offers.filter((one) => one.startsWith('BUTTON|Undo|'))).toHaveLength(2);
    expect(seen.offers.filter((one) => /^BUTTON\|(Rest|Away)\|/.test(one))).toHaveLength(10);
  });

  it('with another window picked', async () => {
    const seen = await bothWays({}, () => press('90 days'));
    expect(own(seen.asked).at(-1)).toBe('GET /api/pilot/analytics/performance?window_days=90 ');
    expect(seen.offers.filter((one) => /^BUTTON.* days\|/.test(one))).toEqual(['BUTTON|7 days||button|false||false', 'BUTTON|28 days||button|false||false', 'BUTTON|90 days||button|true||false']);
  });

  it.each([
    ['saved', undefined], ['waiting', undefined], ['refused', 'That cannot be done.'], ['lost', 'Failed to fetch'],
  ] as const)('with a week marked, and the mark %s', async (write, says) => {
    const seen = await bothWays({ rollup: [ROLLUP[0]], write }, () => press('Rest'));
    expect(own(seen.asked).filter((one) => one.startsWith('POST'))).toEqual(['POST /api/pilot/coach/rest-marks {"athlete_id":"quiet","kind":"rest","first_day":"2026-11-13","last_day":"2026-11-19"}']);
    if (says) expect(seen.notices).toContain(`alert undefined null ${says}`);
    else expect(seen.notices.join()).not.toContain('alert');
    expect(seen.offers.filter((one) => /^BUTTON\|Rest\|.*true$/.test(one))).toHaveLength(write === 'waiting' ? 5 : 1);
  });

  it('with a mark undone, and with days marked that are not a whole week', async () => {
    const seen = await bothWays({ rollup: [ROLLUP[0]] }, async () => {
      await press('Undo');
      fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-24' } });
      fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-26' } });
      await press('Away', 4);
    });
    expect(own(seen.asked).filter((one) => !one.startsWith('GET'))).toEqual([
      'DELETE /api/pilot/coach/rest-marks?athlete_id=quiet&mark_id=m1 ', 'POST /api/pilot/coach/rest-marks {"athlete_id":"quiet","kind":"away","first_day":"2026-12-24","last_day":"2026-12-26"}',
    ]);
  });
});

describe('the table', () => {
  it('draws no line, bar or picture of a figure: the old page drew none', async () => {
    const box = await open('new', {});
    expect(box.querySelectorAll('main .room :is(svg, canvas, meter, progress, img, [style])')).toHaveLength(0);
    expect(box.querySelectorAll('.sheet dl > div')).toHaveLength(ROLLUP.length * 9);
  });

  it('keeps every press for an athlete on that athlete\'s sheet, and brings a refusal into sight', async () => {
    const seen = jest.fn();
    Element.prototype.scrollIntoView = seen;
    try {
      const box = await open('new', { write: 'refused' });
      const sheets = [...box.querySelectorAll<HTMLElement>('li.sheet')];
      expect(sheets).toHaveLength(ROLLUP.length);
      for (const sheet of sheets) expect(within(sheet).getAllByRole('button', { name: 'Rest' }).length).toBeGreaterThan(4);
      fireEvent.click(within(sheets[2]).getAllByRole('button', { name: 'Away' })[0]);
      await settle();
      expect(within(sheets[2]).getByRole('alert').textContent).toBe('That cannot be done.');
      expect(seen).toHaveBeenCalledTimes(1);
      expect(asked.at(-1)).toContain('"athlete_id":"behind"');
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
});

it.each(['old', 'new'] as const)('stands behind the same door in the %s look', async (look) => {
  const box = await open(look, {});
  expect([...box.querySelectorAll('[data-gate]')].map((one) => one.getAttribute('data-gate'))).toEqual(['coach,admin']);
});
