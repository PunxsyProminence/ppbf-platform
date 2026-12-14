/**
 * @jest-environment jsdom
 */

// ADULTWORDS-2 (21I-F3; OD-2026-10-07-008: the guardian link goes dormant at 18). The server marks each barrier
// report with athlete_is_adult. Only an explicit true drops the link and the "Answer the family" wording that point
// at the Post to the Family's Page form; the report itself stays. False, missing and unknown keep today's screen.

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import CoachWorkspace from './CoachWorkspace';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest} onClick={(event) => event.preventDefault()}>{children}</a>
  ),
}));

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

const HEALTHY_EMPTY = {
  ok: true, authenticated: true, account_id: 'acct_coach_1', items: [], queue: [], run: null,
  classes: [], goals: [], activities: [], marks: [], covered: [], announcements: [],
  painReports: [], barrierReports: [], escalations: [], windowDays: 14, truncated: false,
};

const LINK = "Open Decision Loop to Post to the Family's Page";
const LINE = /Answer the family through Post to the Family's Page/;

function report(id: string, name: string, extra: Record<string, unknown>) {
  return {
    note_id: id, athlete_id: `ath_${id}`, athlete_name: name, reporter_role: 'parent',
    note_type: 'transportation_barrier', note_text: `No ride for ${name}.`, created_at: '2026-10-11T18:00:00.000Z', ...extra,
  };
}

async function mountWith(reports: unknown[]) {
  global.fetch = jest.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes('/api/pilot/athletes/list')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/coach/shared-session-notes')) return jsonResponse({ ok: true, sharedNotes: [], truncated: false });
    if (url.includes('/api/pilot/coach/barrier-reports')) return jsonResponse({ ok: true, truncated: false, barrierReports: reports });
    return jsonResponse(HEALTHY_EMPTY);
  }) as unknown as typeof fetch;
  await act(async () => {
    render(<CoachWorkspace />);
  });
}

jest.setTimeout(20000);
afterEach(() => jest.restoreAllMocks());

async function openStrip() {
  const needs = within(await screen.findByRole('region', { name: /^Needs you now/ }));
  fireEvent.click(await needs.findByRole('button', { name: 'Open' }));
  return needs;
}

async function openGoalsTab() {
  fireEvent.click(screen.getByRole('button', { name: /^Goals/ }));
}

describe('barrier reports and an adult athlete (ADULTWORDS-2)', () => {
  test('an adult: Needs you now still shows the report but offers no Decision Loop link', async () => {
    await mountWith([report('a', 'Adult A', { athlete_is_adult: true })]);
    const needs = await openStrip();
    expect(needs.getByText('No ride for Adult A.')).toBeTruthy();
    expect(needs.queryByRole('link', { name: LINK })).toBeNull();
  });

  test('an adult: the list still shows the report, with no Answer line and no button', async () => {
    await mountWith([report('a', 'Adult A', { athlete_is_adult: true })]);
    await screen.findByRole('region', { name: /^Needs you now/ });
    await openGoalsTab();
    expect(await screen.findByText('No ride for Adult A.')).toBeTruthy();
    expect(screen.queryByText(LINE)).toBeNull();
    expect(screen.queryByRole('link', { name: LINK })).toBeNull();
  });

  test.each([
    ['false (a minor)', { athlete_is_adult: false }],
    ['missing (older response)', {}],
  ])('athlete_is_adult %s keeps the link, the Answer line and the button', async (_n, extra) => {
    await mountWith([report('m', 'Minor M', extra)]);
    const needs = await openStrip();
    expect(needs.getByRole('link', { name: LINK })).toBeTruthy();
    await openGoalsTab();
    expect(await screen.findByText('No ride for Minor M.')).toBeTruthy();
    expect(screen.getByText(LINE)).toBeTruthy();
    expect(screen.getByRole('link', { name: LINK })).toBeTruthy();
  });

  test('a mixed list: only the adult loses the line; the button stays for the minor', async () => {
    await mountWith([report('a', 'Adult A', { athlete_is_adult: true }), report('m', 'Minor M', { athlete_is_adult: false })]);
    await screen.findByRole('region', { name: /^Needs you now/ });
    await openGoalsTab();
    expect(await screen.findByText('No ride for Adult A.')).toBeTruthy();
    expect(screen.getAllByText(LINE)).toHaveLength(1);
    expect(screen.getByRole('link', { name: LINK })).toBeTruthy();
  });
});
