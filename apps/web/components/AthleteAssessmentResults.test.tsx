/**
 * @jest-environment jsdom
 */

/*
 * ADULTTESTS-1 (20D-F1 A): an adult athlete sees their own assessment results,
 * read only; a minor or an unknown age sees the rail exactly as before.
 *
 * Whether the reader is an adult is the route's answer (200 or one 403). These
 * cases pin the page side: the tab appears only on a 200; a refusal, a failure
 * and a read in flight all leave today's rail; the address cannot open the tab
 * for anyone the rail does not draw it for; and the panel has nothing to press.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: function MockLink({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
    return React.createElement('a', { href, ...rest }, children);
  },
}));

import AthleteAssessmentResults, { athleteTabGroups, type OwnAssessmentsRead } from './AthleteAssessmentResults';
import AthleteWorkspace from './AthleteWorkspace';
import type { OwnAssessmentsResponse } from '@/app/api/pilot/athlete/assessments/route';

const ADULT_BODY: OwnAssessmentsResponse = {
  ok: true,
  results: [
    { kind: 'jump', test: 'Countermovement jump height', administered_on: '2026-12-01', value: 41.5, unit: 'cm' },
    {
      kind: 'timed', test: '505 out-and-back (5 m)', administered_on: '2026-11-20', value: 2.41, unit: 's',
      side: 'left', method: 'stopwatch', best_of: 3,
    },
    { kind: 'shuttle', test: '20-m shuttle run', administered_on: '2026-11-10', level: 7, shuttle: 4 },
    { kind: 'skill_rating', test: 'Stance / Guard / Reset', administered_on: '2026-11-01', level: 3, level_label: 'Solid' },
  ],
  results_truncated: false,
  mobility: [
    { kind: 'mobility', test: 'Ankle knee-to-wall', administered_on: '2026-11-15', value: 9, unit: 'cm', side: 'right' },
  ],
  mobility_truncated: false,
  mobility_unavailable: false,
};

const REFUSAL = { error: 'Not available.', code: 'ASSESSMENTS_NOT_AVAILABLE' };

type Group = { id: string; label: string; tabs: { id: string; label: string }[] };
const BASE: Group[] = [
  { id: 'today', label: 'Today', tabs: [{ id: 'bio-checkin', label: 'How I feel today' }] },
  { id: 'development', label: 'Progress', tabs: [{ id: 'smart-goals', label: 'Goals' }, { id: 'tracks', label: 'Tracks' }] },
];

describe('athleteTabGroups', () => {
  test.each<OwnAssessmentsRead>([{ state: 'loading' }, { state: 'refused' }])(
    'a %p read returns the same groups, untouched',
    (read) => {
      expect(athleteTabGroups(BASE, read)).toBe(BASE);
    },
  );

  test('a readable answer adds Assessments to Progress, last, and nowhere else', () => {
    const groups = athleteTabGroups(BASE, { state: 'readable', data: ADULT_BODY });
    expect(groups[0]).toBe(BASE[0]);
    expect(groups[1].tabs.map((tab) => tab.id)).toEqual(['smart-goals', 'tracks', 'assessments']);
    expect(BASE[1].tabs).toHaveLength(2);
  });
});

describe('the panel, read only', () => {
  test('each kind is listed as recorded, with nothing to press or type', () => {
    const { container } = render(<AthleteAssessmentResults data={ADULT_BODY} />);
    expect(within(screen.getByRole('region', { name: 'Jumps' })).getByText(/41\.5 cm/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Timed runs' })).getByText(/2\.41 s, left side, best of 3, by stopwatch/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: '20-m shuttle' })).getByText(/Level 7, shuttle 4/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Skill ratings' })).getByText(/Level 3 of 5: Solid/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Mobility' })).getByText(/9 cm, right side/)).toBeTruthy();
    expect(container.querySelectorAll('button, input, select, textarea, a')).toHaveLength(0);
    expect(screen.queryByText(/NOT BUILT YET/)).toBeNull();
  });

  test('nothing recorded says so; a cut list and a failed mobility read say so', () => {
    const { rerender } = render(
      <AthleteAssessmentResults data={{ ...ADULT_BODY, results: [], mobility: [] }} />,
    );
    expect(screen.getByText('Nothing recorded yet.')).toBeTruthy();
    rerender(<AthleteAssessmentResults data={{ ...ADULT_BODY, results_truncated: true, mobility: [], mobility_unavailable: true }} />);
    expect(screen.getByText('Older results are not shown here.')).toBeTruthy();
    expect(screen.getByText('Mobility results could not be loaded.')).toBeTruthy();
    expect(screen.queryByText('Nothing recorded yet.')).toBeNull();
  });
});

describe('in the athlete workspace', () => {
  let assessments: { status: number; body: unknown } | 'throw' | 'pending';
  const assessmentCalls: string[] = [];

  function jsonResponse(body: unknown, status = 200): Response {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
  }

  beforeEach(() => {
    assessmentCalls.length = 0;
    assessments = { status: 200, body: ADULT_BODY };
    window.history.replaceState(null, '', '/athlete/dashboard');
    Element.prototype.scrollIntoView = jest.fn();
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/pilot/athlete/assessments')) {
        assessmentCalls.push(`${init?.method ?? 'GET'} ${url}`);
        if (assessments === 'throw') throw new Error('offline');
        if (assessments === 'pending') return new Promise<Response>(() => {});
        return jsonResponse(assessments.body, assessments.status);
      }
      if (url.includes('/api/pilot/auth/session')) return jsonResponse({ authenticated: true, athlete_id: 'ath_test' });
      if (url.includes('/api/pilot/sessions/list')) return jsonResponse({ items: [] });
      if (url.includes('/api/pilot/training-holds')) return jsonResponse({ ok: true, hold: null });
      if (url.includes('/api/pilot/athlete/check-in')) return jsonResponse({ today: null, recent: [] });
      if (url.includes('/api/pilot/athlete/tracks')) return jsonResponse({ tracks: [] });
      return jsonResponse({});
    }) as unknown as typeof fetch;
  });

  async function renderWorkspace() {
    render(<AthleteWorkspace />);
    await act(async () => {
      await Promise.resolve();
    });
  }

  function openProgress() {
    fireEvent.click(screen.getByRole('button', { name: 'Progress' }));
  }

  test('an adult finds Assessments under Progress and reads their results there', async () => {
    await renderWorkspace();
    await waitFor(() => expect(assessmentCalls).toEqual(['GET /api/pilot/athlete/assessments']));
    openProgress();
    fireEvent.click(await screen.findByRole('button', { name: 'Assessments' }));
    expect(await screen.findByRole('region', { name: 'Jumps' })).toBeTruthy();
    expect(screen.getByText('Your assessments')).toBeTruthy();
    expect(screen.queryByText(/NOT BUILT YET/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start Assessment' })).toBeNull();
    expect(window.location.search).toBe('?tab=assessments');
  });

  test('an adult\'s address ?tab=assessments opens the tab once the route has answered', async () => {
    window.history.replaceState(null, '', '/athlete/dashboard?tab=assessments');
    await renderWorkspace();
    expect(await screen.findByRole('region', { name: 'Jumps' })).toBeTruthy();
  });

  test('a malformed answer leaves out what cannot be drawn and keeps the workspace up', async () => {
    assessments = {
      status: 200,
      body: { ...ADULT_BODY, results: [null, { kind: 'jump' }, 'x', ADULT_BODY.results[0]], mobility: [{ kind: 'mystery', test: 'x', administered_on: 'y', value: 1 }] },
    };
    await renderWorkspace();
    openProgress();
    fireEvent.click(await screen.findByRole('button', { name: 'Assessments' }));
    const jumps = await screen.findByRole('region', { name: 'Jumps' });
    expect(within(jumps).getAllByRole('listitem')).toHaveLength(1);
    for (const other of ['Timed runs', '20-m shuttle', 'Skill ratings', 'Mobility']) {
      expect(screen.queryByRole('region', { name: other })).toBeNull();
    }
  });

  test.each<[string, typeof assessments]>([
    ['refused (a minor, an unknown age, no record: one answer)', { status: 403, body: REFUSAL }],
    ['not signed in (401)', { status: 401, body: { error: 'Unauthorized' } }],
    ['no such route (404)', { status: 404, body: {} }],
    ['a read still in flight', 'pending'],
  ])('%s: Progress shows today\'s tabs only, and the address cannot open Assessments', async (_label, answer) => {
    assessments = answer;
    window.history.replaceState(null, '', '/athlete/dashboard?tab=assessments');
    await renderWorkspace();
    await waitFor(() => expect(assessmentCalls).toHaveLength(1));
    await act(async () => {
      await Promise.resolve();
    });
    // The address fell back to the opening tab, so nothing of the assessments tab is drawn.
    expect(screen.queryByText(/NOT BUILT YET/)).toBeNull();
    expect(screen.queryByText('Your assessments')).toBeNull();
    openProgress();
    const progressTabs = ['Goals', 'Attempts', 'Tracks'];
    for (const name of progressTabs) expect(screen.getByRole('button', { name })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Assessments' })).toBeNull();
  });
  describe('REREAD-3 the tab follows the latest answer (21F-F1, 21F-F2, 22E-F1)', () => {
    afterEach(() => jest.restoreAllMocks());

    async function comeBack() {
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }

    test.each<[string, typeof assessments]>([
      ['a server failure', { status: 500, body: { error: 'down' } }],
      ['a dropped connection', 'throw'],
      ['a malformed 200', { status: 200, body: { ok: true } }],
    ])('REREAD-5 a first read that fails (%s) shows the tab with a could-not-be-read line; a good return fills it', async (_label, answer) => {
      assessments = answer;
      await renderWorkspace();
      await waitFor(() => expect(assessmentCalls).toHaveLength(1));
      openProgress();
      fireEvent.click(await screen.findByRole('button', { name: 'Assessments' }));
      expect(await screen.findByText('Your results could not be read just now.')).toBeTruthy();
      expect(screen.queryByText(/NOT BUILT YET/)).toBeNull();
      expect(screen.queryByText('Nothing recorded yet.')).toBeNull();
      expect(screen.queryByText('Your results could not be refreshed just now.')).toBeNull();
      assessments = { status: 200, body: ADULT_BODY };
      await comeBack();
      expect(await screen.findByRole('region', { name: 'Jumps' })).toBeTruthy();
      expect(screen.queryByText('Your results could not be read just now.')).toBeNull();
      expect(assessmentCalls.length).toBeGreaterThan(1);
    });

    test('REREAD-5 a second failure keeps one line; a refusal after a first failure drops the tab', async () => {
      assessments = { status: 500, body: { error: 'down' } };
      await renderWorkspace();
      await waitFor(() => expect(assessmentCalls).toHaveLength(1));
      openProgress();
      fireEvent.click(await screen.findByRole('button', { name: 'Assessments' }));
      await screen.findByText('Your results could not be read just now.');
      await comeBack();
      expect(screen.queryByText('Your results could not be refreshed just now.')).toBeNull();
      assessments = { status: 403, body: REFUSAL };
      await comeBack();
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Assessments' })).toBeNull());
    });

    test('REREAD-5 a failed read after a refusal does not show the tab', async () => {
      assessments = { status: 403, body: REFUSAL };
      await renderWorkspace();
      await waitFor(() => expect(assessmentCalls).toHaveLength(1));
      assessments = 'throw';
      await comeBack();
      expect(assessmentCalls.length).toBeGreaterThan(1);
      openProgress();
      expect(screen.queryByRole('button', { name: 'Assessments' })).toBeNull();
    });

    test('REREAD-3 a refused first read is retried on return and still shows nothing meanwhile', async () => {
      assessments = { status: 403, body: REFUSAL };
      await renderWorkspace();
      await waitFor(() => expect(assessmentCalls).toHaveLength(1));
      openProgress();
      expect(screen.queryByRole('button', { name: 'Assessments' })).toBeNull();
      await comeBack();
      expect(assessmentCalls.length).toBeGreaterThan(1);
      expect(screen.queryByRole('button', { name: 'Assessments' })).toBeNull();
    });

    test('REREAD-3 a failure after a good read keeps the tab and the results and says so', async () => {
      await renderWorkspace();
      openProgress();
      fireEvent.click(await screen.findByRole('button', { name: 'Assessments' }));
      expect(await screen.findByRole('region', { name: 'Jumps' })).toBeTruthy();
      assessments = 'throw';
      await comeBack();
      expect(await screen.findByText('Your results could not be refreshed just now.')).toBeTruthy();
      expect(screen.getByRole('region', { name: 'Jumps' })).toBeTruthy();
    });

    test('REREAD-3 a good read after that clears the line', async () => {
      await renderWorkspace();
      openProgress();
      fireEvent.click(await screen.findByRole('button', { name: 'Assessments' }));
      await screen.findByRole('region', { name: 'Jumps' });
      assessments = 'throw';
      await comeBack();
      await screen.findByText('Your results could not be refreshed just now.');
      assessments = { status: 200, body: ADULT_BODY };
      await comeBack();
      await waitFor(() => expect(screen.queryByText('Your results could not be refreshed just now.')).toBeNull());
      expect(screen.getByRole('region', { name: 'Jumps' })).toBeTruthy();
    });

    test('REREAD-3 a refusal after a good read removes the tab (the server now says not an adult)', async () => {
      await renderWorkspace();
      openProgress();
      await screen.findByRole('button', { name: 'Assessments' });
      assessments = { status: 403, body: REFUSAL };
      await comeBack();
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Assessments' })).toBeNull());
    });
  });
});
