/**
 * @jest-environment jsdom
 */

// A coach reading a gap is the person most likely to want the theory behind it,
// and the one who can write it. These pin that the gap card asks for the two
// vocabulary terms it already names, that the lesson arrives labelled as the
// gym's own coaching rather than as evidence, and that a term nobody has
// written about adds nothing to the surface at all.

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';

import type { RabbitHoleLessonItem } from '@/components/RabbitHole';
import type { AssignmentInstructionResponse } from '@/components/drills/drillInstructionRead';
import type { ClubRole } from '@/components/roleRoutes';
import type { CoachRosterAthlete, PilotAthlete } from '@/src/server/pilot/contracts';
import type { DrillWithDetail } from '@/src/server/pilot/drillLibraryV3';
import type { PilotDrill } from '@/src/server/pilot/drills';
import type { AssignmentCompletion, DrillAssignment } from '@/src/server/pilot/progression';
import { PASSBOOK_PAGE, PROGRESSION_INTELLIGENCE_PAGE } from '@/components/athleteRecordPages';
import { handOffArrivalAthlete, takeArrivalAthlete } from '@/components/decisionLoopArrival';
import CoachProgressionIntelligencePage from './page';
import { fullForm } from '@/src/testing/fullDrillForm';

/** Every sound asked for, in order. A sound goes with an answer that it went through, never with the tap. */
const mockSounds: string[] = [];
jest.mock('@/components/useGymSound', () => ({
  ...jest.requireActual('@/components/useGymSound'),
  playGymSound: (voice: string) => { mockSounds.push(voice); return true; },
}));
beforeEach(() => { mockSounds.length = 0; });

/* The role list the page hands its shell, captured on every render. The shell
   is stubbed out here -- it fetches a session and would gate every test in
   this file -- and a stub that drops `allowedRoles` also drops the only
   evidence in this suite of WHO the page admits. */
const shellGate: ClubRole[][] = [];

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { readonly allowedRoles: ClubRole[]; readonly children: ReactNode }) => {
    shellGate.push(allowedRoles);
    return <div>{children}</div>;
  },
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const GAP = {
  gap_id: 'gap-1',
  athlete_id: 'athlete-001',
  gap_type: 'technique',
  gap_description: 'Rear foot stays flat through the cross.',
  severity: 'high',
  status: 'identified',
  created_at: '2026-07-30T12:00:00.000Z',
};

const LESSON: RabbitHoleLessonItem = {
  rabbit_hole_id: 'rh-1',
  title: 'Why the elbow finishes down',
  concept: 'Rotation ends before impact, not at it.',
  homework: null,
  author_display_name: 'Coach Danielle',
  citation: null,
};

let anchorsAsked: string[] = [];

function mockFetch(
  byAnchor: Record<string, RabbitHoleLessonItem[]>,
  gaps = [GAP],
  holds: Array<Record<string, unknown>> = [],
) {
  anchorsAsked = [];
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/progression/gaps')) {
      return { ok: true, json: async () => ({ items: gaps }) } as Response;
    }
    if (url.includes('/progression/assignments')) {
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }
    if (url.includes('/api/pilot/training-holds')) {
      return { ok: true, json: async () => ({ ok: true, holds }) } as Response;
    }
    if (url.includes('/rabbit-holes/get')) {
      const body = JSON.parse(String(init?.body)) as { anchor_type: string; anchor_key: string };
      const anchor = `${body.anchor_type}:${body.anchor_key}`;
      anchorsAsked.push(anchor);
      return { ok: true, json: async () => ({ ok: true, rabbit_holes: byAnchor[anchor] ?? [] }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  });
}

async function renderWithAthlete(fetchMock: jest.Mock) {
  global.fetch = fetchMock as unknown as typeof fetch;
  await act(async () => {
    render(<CoachProgressionIntelligencePage />);
  });
  await act(async () => {
    fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), {
      target: { value: 'athlete-001' },
    });
  });
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('the gap card asks for the gap type and the severity it names', async () => {
  await renderWithAthlete(mockFetch({}));

  await waitFor(() => expect(anchorsAsked).toContain('gap_type:technique'));
  expect(anchorsAsked).toContain('severity:high');
});

test('a published lesson reads as the gym coaching it is, and carries no evidence tier', async () => {
  await renderWithAthlete(mockFetch({ 'severity:high': [LESSON] }));

  const opener = await screen.findByRole('button', { name: /GO DEEPER \(1 LESSON\)/ });
  fireEvent.click(opener);

  expect(screen.getByText('Why the elbow finishes down')).toBeTruthy();
  expect(screen.getByText(/Rotation ends before impact/)).toBeTruthy();
  expect(screen.getByText(/Gym coaching/)).toBeTruthy();
  expect(screen.getByText(/Written by Coach Danielle/)).toBeTruthy();

  // Not every lesson has something to go and do, and an absent one renders
  // nothing rather than an empty homework box.
  expect(screen.queryByText(/Homework:/)).toBeNull();

  for (const tier of ['PROVEN', 'EMERGING', 'EXPERIMENTAL', 'RESEARCH_NEEDED']) {
    expect(screen.queryByText(tier)).toBeNull();
  }
});

test('a term nobody has written about leaves no expander behind', async () => {
  await renderWithAthlete(mockFetch({}));

  await waitFor(() => expect(anchorsAsked.length).toBeGreaterThan(0));
  expect(screen.queryByText(/GO DEEPER/)).toBeNull();
  expect(screen.getByText('Rear foot stays flat through the cross.')).toBeTruthy();
});

test('a gap that can take a start day carries its control, showing the stored day; another gap carries none (SHADOW-SD-1)', async () => {
  const base = mockFetch({}, [GAP, { ...GAP, gap_id: 'gap-other', gap_description: 'Filed by hand.' }]);
  await renderWithAthlete(jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => (
    String(input).includes('/progression/gap-outcomes')
      ? { ok: true, status: 200, json: async () => ({ items: [{
        gap_id: GAP.gap_id, outcome: 'unassessed', reasons: ['TOO_FEW_AFTER_POINTS'], measure: 'energy', baseline: [], after: [],
        evaluation_day: '2026-12-01', start_day: '2026-12-05', start_day_version: 1, start_day_changed: false,
        can_record_start_day: true, change_pending: false, checks: null,
      }], read_by_account_id: 'acct-made-up' }) } as Response
      : base(input, init)
  )));

  expect(await screen.findByText(/^Start day: December 5, 2026\./)).toBeTruthy();
  expect(screen.getAllByText('First day the work was done')).toHaveLength(1);
  expect((screen.getByLabelText(`First day the work was done: ${GAP.gap_description}`) as HTMLInputElement).value).toBe('2026-12-05');
  expect(screen.getByTestId(`gap-start-day-${GAP.gap_id}`).getAttribute('data-surface')).toBe('kiosk');
});

test('a rule gap carries its before and after readings above the start day; a gap filed by hand carries none, and a read that did not come back is said (SIA-11)', async () => {
  const base = mockFetch({}, [GAP, { ...GAP, gap_id: 'gap-other', gap_description: 'Filed by hand.' }]);
  let status = 200;
  await renderWithAthlete(jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/progression/gap-outcomes')) {
      return { ok: status === 200, status, json: async () => ({ items: [{
        gap_id: GAP.gap_id, outcome: 'unassessed', reasons: ['NOT_DELIVERED'], measure: 'energy', baseline: [], after: [],
        evaluation_day: '2026-12-01', start_day: null, start_day_version: 0, start_day_changed: false,
        can_record_start_day: true, change_pending: false, checks: null,
      }], read_by_account_id: 'acct-made-up' }) } as Response;
    }
    return base(input, init);
  }));

  const summary = await screen.findByText('Not assessed. No coach-recorded start day yet.');
  expect(screen.getAllByRole('heading', { level: 3, name: 'Readings before and after' })).toHaveLength(1);
  const control = screen.getByTestId(`gap-start-day-${GAP.gap_id}`);
  expect(summary.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  // On the page, and empty, before the line is written into it.
  const notice = screen.getByTestId('gap-results-notice');
  expect(notice.textContent).toBe('');
  expect(notice.getAttribute('role')).toBe('status');
  expect(notice.closest('[data-surface="kiosk"]')).not.toBe(notice);
  status = 500;
  await act(async () => { fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: 'athlete-002' } }); });
  await waitFor(() => expect(screen.getByTestId('gap-results-notice').textContent).toBe('The before and after readings could not be read.'));
  expect(screen.getByTestId('gap-results-notice')).toBe(notice);
  expect(screen.queryByText('Not assessed. No coach-recorded start day yet.')).toBeNull();
  // One read, one failure line about it on the page.
  expect(screen.getAllByText(/readings could not be read\./)).toHaveLength(1);
});

test('the coach can reach the surface where a rabbit hole is written', async () => {
  await renderWithAthlete(mockFetch({}));

  const link = screen.getByRole('link', { name: 'Write a Rabbit Hole' }) as HTMLAnchorElement;
  expect(link.getAttribute('href')).toBe('/rabbit-holes');
});

// Capability #5: an active hold must be visible here, not just on the
// safety pages, so a coach assigning progression work sees the context.
describe('options to work on (ALGO-IMPROVE 15c-3)', () => {
  const at = (calls: unknown[][], part: string) => calls.filter(([url]) => String(url).includes(part)).map(([url]) => String(url).replace(/^.*\/api\/pilot\//, ''));
  const gapsOf = (...statuses: string[]) => statuses.map((status) => ({ ...GAP, gap_id: `gap-${status}`, gap_description: `Made-up ${status}`, status }));
  const answering = (answers: Record<string, unknown>, gaps = [GAP]) => {
    const base = mockFetch({}, gaps);
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const found = Object.entries(answers).find(([part]) => String(input).includes(part));
      return found ? { ok: true, status: 200, json: async () => found[1] } as Response : base(input, init);
    });
  };
  const KEYS = { ok: true, keys: [{ behaviour_key: 'bk_slip', label: 'Slips the jab', status: 'active' }] };
  const NONE = { ok: true, read_by_account_id: 'acct-1', athleteId: 'athlete-001', notGivenOut: [], givenOut: [] };

  test('one list of choices above the gaps, a card for each open gap and one for no gap, and the names read once', async () => {
    const fetched = answering({ 'behaviour-keys': KEYS, 'shadow/options?athleteId=': NONE }, gapsOf('identified', 'assigned', 'in_progress', 'completed', 'deferred'));
    await renderWithAthlete(fetched);
    expect(screen.getAllByLabelText(/^What to work on: /).map((each) => each.getAttribute('aria-label'))).toEqual(
      ['no gap', 'Made-up identified', 'Made-up assigned', 'Made-up in_progress'].map((name) => `What to work on: ${name}`));
    for (const each of screen.getAllByLabelText(/^What to work on: /)) expect(each.textContent).toContain('Slips the jab');
    expect(screen.getByTestId('gap-open-choices').compareDocumentPosition(screen.getByText('Made-up identified')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect([at(fetched.mock.calls, 'behaviour-keys'), at(fetched.mock.calls, 'shadow/options')]).toEqual([['coach/behaviour-keys'], ['shadow/options?athleteId=athlete-001']]);
  });

  test('each card asks about its own gap, and the one with no gap about none', async () => {
    const fetched = answering({ 'behaviour-keys': KEYS, 'shadow/options?athleteId=': NONE });
    await renderWithAthlete(fetched);
    for (const name of ['no gap', GAP.gap_description]) {
      await act(async () => { fireEvent.change(screen.getByLabelText(`What to work on: ${name}`), { target: { value: 'energy' } }); });
      await act(async () => { fireEvent.click(screen.getByLabelText(`Show options: ${name}`)); });
    }
    const posts = (fetched.mock.calls as Array<[unknown, RequestInit?]>).filter(([url, init]) => String(url).endsWith('/shadow/options') && init?.method === 'POST').map(([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>);
    expect(posts.map(({ athleteId, gapId }) => [athleteId, gapId])).toEqual([['athlete-001', null], ['athlete-001', 'gap-1']]);
  });

  test('before an athlete is picked none of it is there, and nothing is read for it', async () => {
    const fetched = answering({});
    global.fetch = fetched as unknown as typeof fetch;
    await act(async () => { render(<CoachProgressionIntelligencePage />); });
    expect([screen.queryByText('Options for this athlete'), at(fetched.mock.calls, 'behaviour-keys'), at(fetched.mock.calls, 'shadow/options')]).toEqual([null, [], []]);
  });

  test('the level a drill was given out at is on the list of work in words, and nothing where none was named', async () => {
    const work = (assignment_id: string, demand_level: string | null | undefined) => ({
      assignment_id, gap_id: null, athlete_id: 'athlete-001', drill_id: null, drill_name: assignment_id, drill_description: '', drill_display_name: assignment_id, drill_display_description: '', drill_difficulty: 'beginner',
      due_date: null, status: 'assigned', completion_percentage: 0, frequency_per_week: null, demand_level,
    });
    await renderWithAthlete(answering({ '/progression/assignments': { items: [work('Able', 'C'), work('Zig', null), work('Old', undefined)], workouts: [] } }));
    expect(screen.getByText('Able').parentElement?.textContent).toContain('Level: Harder (C)');
    expect(screen.getAllByText(/^Level: /)).toHaveLength(1);
  });
});

describe('active training hold visibility (#5)', () => {
  test('an athlete under an active hold shows the hold banner with scope and explanation', async () => {
    await renderWithAthlete(mockFetch({}, [GAP], [
      { scope: 'contact_only', reason_category: 'medical', athlete_explanation: 'Waiting on a doctor note before contact resumes.' },
    ]));

    await screen.findByText('Active Training Hold');
    expect(screen.getByText(/Training Hold on CONTACT WORK/)).toBeTruthy();
    expect(screen.getByText('Waiting on a doctor note before contact resumes.')).toBeTruthy();
  });

  test('an athlete with no active hold shows no banner', async () => {
    await renderWithAthlete(mockFetch({}, [GAP], []));

    await screen.findByText('Rear foot stays flat through the cross.');
    expect(screen.queryByText('Active Training Hold')).toBeNull();
  });

  test('progression tools remain usable and are not blocked by an active hold -- visibility only', async () => {
    await renderWithAthlete(mockFetch({}, [GAP], [
      { scope: 'all_training', reason_category: 'behavioral', athlete_explanation: 'explanation' },
    ]));

    await screen.findByText('Active Training Hold');
    // The gap the athlete already has is still rendered underneath the banner.
    expect(screen.getByText('Rear foot stays flat through the cross.')).toBeTruthy();
  });

  // Renamed: this used to be called "shows no banner rather than breaking the
  // page", which read as though silence on a failed read were the intent. It
  // was not -- silence is what a child with NO hold looks like. What this
  // test actually holds is the narrower thing its assertion says: a read that
  // failed is not evidence of a hold and is never dressed as one. The banner
  // such a read DOES owe the coach is pinned in the last describe of this file.
  test('a failed hold fetch is never shown as an active hold, and does not break the page', async () => {
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/pilot/training-holds')) {
        return { ok: false, json: async () => ({ error: 'Forbidden' }) } as Response;
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });

    await renderWithAthlete(fetchMock);

    await screen.findByText('Rear foot stays flat through the cross.');
    expect(screen.queryByText('Active Training Hold')).toBeNull();
  });
});

// REQUEST ORDERING WHEN THE COACH CHANGES ATHLETE.
//
// Every read on this page is keyed to the selected athlete, and none of them
// were cancelled when that selection changed: two athletes' reads ran at once
// and whichever answered last wrote the screen. The hold banner is the one
// that hurts most -- an athlete with no hold answering after an athlete who
// has one leaves a coach assigning contact work to a child their own gym has
// paused.
describe('request ordering when the coach changes athlete', () => {
  const CONTACT_HOLD = {
    scope: 'contact_only',
    reason_category: 'medical',
    athlete_explanation: 'Waiting on a doctor note before contact resumes.',
  };

  const SECOND_GAP = {
    ...GAP,
    gap_id: 'gap-2',
    athlete_id: 'athlete-002',
    gap_description: 'Guard drops after the third round.',
  };

  async function selectAthlete(id: string) {
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: id } });
    });
  }

  test("a slow no-hold answer for the previous athlete cannot clear the selected athlete's hold banner", async () => {
    let releaseFirstHoldRead: () => void = () => {};
    const firstHoldAnswered = new Promise<void>((resolve) => {
      releaseFirstHoldRead = resolve;
    });

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/pilot/training-holds')) {
        if (url.includes('athlete_id=athlete-001')) {
          await firstHoldAnswered;
          return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
        }
        return { ok: true, json: async () => ({ ok: true, holds: [CONTACT_HOLD] }) } as Response;
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });
    await selectAthlete('athlete-001');
    await selectAthlete('athlete-002');

    await screen.findByText('Active Training Hold');

    // The first athlete's "no active hold" finally arrives, last.
    await act(async () => {
      releaseFirstHoldRead();
    });

    expect(screen.getByText('Active Training Hold')).toBeTruthy();
    expect(screen.getByText(/Training Hold on CONTACT WORK/)).toBeTruthy();
  });

  test("the previous athlete's hold banner does not stand over the newly selected athlete", async () => {
    // The mirror image, and the reason the hold is stored with the athlete it
    // was read for: a banner left up through a switch tells a coach that THIS
    // athlete is paused when the claim was about somebody else.
    let releaseSecondHoldRead: () => void = () => {};
    const secondHoldAnswered = new Promise<void>((resolve) => {
      releaseSecondHoldRead = resolve;
    });

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/pilot/training-holds')) {
        if (url.includes('athlete_id=athlete-002')) {
          await secondHoldAnswered;
          return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
        }
        return { ok: true, json: async () => ({ ok: true, holds: [CONTACT_HOLD] }) } as Response;
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });
    await selectAthlete('athlete-001');
    await screen.findByText('Active Training Hold');

    await selectAthlete('athlete-002');

    expect(screen.queryByText('Active Training Hold')).toBeNull();

    await act(async () => {
      releaseSecondHoldRead();
    });

    expect(screen.queryByText('Active Training Hold')).toBeNull();
  });

  test("a slow gaps answer for the previous athlete never lands under the selected athlete", async () => {
    let releaseFirstGapsRead: () => void = () => {};
    const firstGapsAnswered = new Promise<void>((resolve) => {
      releaseFirstGapsRead = resolve;
    });

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/progression/gaps')) {
        if (url.includes('athlete_id=athlete-001')) {
          await firstGapsAnswered;
          return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
        }
        return { ok: true, json: async () => ({ items: [SECOND_GAP] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });
    await selectAthlete('athlete-001');
    await selectAthlete('athlete-002');

    await screen.findByText('Guard drops after the third round.');

    await act(async () => {
      releaseFirstGapsRead();
    });

    expect(screen.queryByText('Rear foot stays flat through the cross.')).toBeNull();
    expect(screen.getByText('Guard drops after the third round.')).toBeTruthy();
  });
});

// Deterministic gap suggestions (owner decision 2026-08-15). A suggestion is
// a machine's unconfirmed observation: it must render on the coach's board,
// become a real gap only through the coach's confirm (filed with the rule
// recorded as its detection source), and vanish for the visit on dismiss.
// No suggestions means no section at all -- not an empty frame.
describe('deterministic gap suggestions', () => {
  const SUGGESTION = {
    athlete_id: 'athlete-001',
    full_name: 'Jordan Doe',
    rule: 'readiness_falling',
    gap_type: 'endurance',
    suggested_description: 'Readiness scores gym staff entered fell from an average of 7.0 to 5.5 across the recent window.',
    evidence: { readiness_early_avg: 7, readiness_late_avg: 5.5 },
  };

  function mockFetchWithSuggestions(items: Array<Record<string, unknown>>, capture: { gapPosts: unknown[] }) {
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/progression/suggestions')) {
        return { ok: true, json: async () => ({ items }) } as Response;
      }
      if (url.includes('/progression/gaps') && init?.method === 'POST') {
        capture.gapPosts.push(JSON.parse(String(init.body)));
        return { ok: true, json: async () => ({ item: {} }) } as Response;
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }

  test('a suggestion renders with its rule and confirm files it as a real gap with the rule recorded', async () => {
    const capture = { gapPosts: [] as unknown[] };
    global.fetch = mockFetchWithSuggestions([SUGGESTION], capture) as unknown as typeof fetch;

    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });

    await screen.findByText('Suggested Gaps');
    expect(screen.getByText('Readiness falling')).toBeTruthy();
    expect(screen.getByText(/fell from an average of 7.0 to 5.5/)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm as gap' }));
    });

    expect(capture.gapPosts).toHaveLength(1);
    const posted = capture.gapPosts[0] as Record<string, unknown>;
    expect(posted.athlete_id).toBe('athlete-001');
    expect(posted.gap_type).toBe('endurance');
    expect(posted.detected_from).toBe('deterministic_rule:readiness_falling');
    expect(posted.detection_data).toEqual({ readiness_early_avg: 7, readiness_late_avg: 5.5 });

    // Confirmed, so it leaves the suggestion board.
    expect(screen.queryByText('Suggested Gaps')).toBeNull();
  });

  test('a training-load jump renders under its own label, explains its rule, and confirms or dismisses like the rest', async () => {
    const LOAD = {
      athlete_id: 'athlete-001',
      full_name: 'Jordan Doe',
      rule: 'load_jumped',
      gap_type: 'endurance',
      suggested_description:
        'Training load jumped: 2400 over the last 7 days against a usual week of 1000 (2.4x, averaged over 4 of the 4 weeks before; session RPE x minutes, unvalidated). Worth a look.',
      evidence: { acute_load: 2400, usual_weekly_load: 1000, ratio: 2.4, prior_weeks_with_load: 4 },
    };
    const capture = { gapPosts: [] as unknown[] };
    global.fetch = mockFetchWithSuggestions([LOAD], capture) as unknown as typeof fetch;

    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });

    await screen.findByText('Suggested Gaps');
    expect(screen.getByText('Training load jumped')).toBeTruthy();
    expect(screen.getByText(/2400 over the last 7 days against a usual week of 1000/)).toBeTruthy();
    // The rule is stated in plain words on the board itself.
    expect(screen.getByText(/at least twice the athlete.s usual week over the 4 weeks before/)).toBeTruthy();
    expect(screen.getByText(/a prompt\s+to look, not a limit or a diagnosis/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm as gap' }));
    });
    const posted = capture.gapPosts[0] as Record<string, unknown>;
    expect(posted.detected_from).toBe('deterministic_rule:load_jumped');
    expect(posted.detection_data).toEqual(LOAD.evidence);
  });

  test('load up, wellness down renders under its own label, explains its rule, and confirms as a recovery gap', async () => {
    const RULE7 = {
      athlete_id: 'athlete-001',
      full_name: 'Jordan Doe',
      rule: 'load_up_wellness_down',
      gap_type: 'recovery',
      suggested_description:
        'Load up, wellness down: 640 this week vs a usual 300 (2.1x); energy 4.0 → 2.5. Session RPE x minutes, unvalidated. Consider whether a lighter week fits.',
      evidence: {
        acute_load: 640,
        usual_weekly_load: 300,
        ratio: 2.13,
        prior_weeks_with_load: 4,
        energy_prior_avg: 4,
        energy_recent_avg: 2.5,
        energy_prior_count: 10,
        energy_recent_count: 3,
      },
    };
    const capture = { gapPosts: [] as unknown[] };
    global.fetch = mockFetchWithSuggestions([RULE7], capture) as unknown as typeof fetch;

    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });

    await screen.findByText('Suggested Gaps');
    expect(screen.getByText('Load up, wellness down')).toBeTruthy();
    expect(screen.getByText(/Consider whether a lighter week fits\./)).toBeTruthy();
    // The rule is stated in plain words on the board itself.
    expect(screen.getByText(/check-in energy fell or soreness rose by a point or more/)).toBeTruthy();
    expect(screen.getByText(/a lighter week for you to weigh, not an order/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm as gap' }));
    });
    const posted = capture.gapPosts[0] as Record<string, unknown>;
    expect(posted.gap_type).toBe('recovery');
    expect(posted.detected_from).toBe('deterministic_rule:load_up_wellness_down');
    expect(posted.detection_data).toEqual(RULE7.evidence);
  });

  test('dismiss hides the suggestion for this visit without filing anything', async () => {
    const capture = { gapPosts: [] as unknown[] };
    global.fetch = mockFetchWithSuggestions([SUGGESTION], capture) as unknown as typeof fetch;

    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });

    await screen.findByText('Suggested Gaps');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    });

    expect(screen.queryByText('Suggested Gaps')).toBeNull();
    expect(capture.gapPosts).toHaveLength(0);
  });

  test('a waiting suggestion lists what is missing, cannot be confirmed, and a warning leaves Confirm available', async () => {
    const capture = { gapPosts: [] as unknown[] };
    global.fetch = mockFetchWithSuggestions([
      { ...SUGGESTION, warnings: ['Training hold on file (all training). Warning only.'] },
      {
        athlete_id: 'athlete-002', full_name: 'Sam Roe', rule: 'load_jumped', gap_type: 'endurance',
        suggested_description: 'Training load cannot be compared with the usual week yet.', evidence: {},
        blocked: ['Ratings for this week: 2 of 5 attended sessions have a rating and minutes.'],
      },
    ], capture) as unknown as typeof fetch;

    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });

    expect(screen.getByText(/^Waiting on data/)).toBeTruthy();
    expect(screen.getByText(/^Missing: Ratings for this week/)).toBeTruthy();
    expect(screen.getByText(/^Warning: Training hold on file/)).toBeTruthy();
    const [open, waiting] = screen.getAllByRole('button', { name: 'Confirm as gap' }) as HTMLButtonElement[];
    expect(open.disabled).toBe(false);
    expect(waiting.disabled).toBe(true);
  });

  test('no suggestions means no section, not an empty frame', async () => {
    const capture = { gapPosts: [] as unknown[] };
    global.fetch = mockFetchWithSuggestions([], capture) as unknown as typeof fetch;

    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });

    await screen.findByRole('heading', { name: 'Progression Intelligence' });
    expect(screen.queryByText('Suggested Gaps')).toBeNull();
  });
});

// The roster picker had no test, which is how it shipped listing raw athlete
// ids to every coach: it read `display_name`, a key /api/pilot/athletes/list
// has never sent, so `display_name || athlete_id` fell through silently.
//
// The type now comes from the producer (CoachRosterAthlete), so a recurrence
// fails to compile. That matters more than this test does, and /coach/cards
// records why: a hand-written mock inventing the same key kept its suite green
// while production showed ids. The fixture below is therefore typed against
// the contract -- a mock free to invent a field is a mock that can agree with
// a bug.
describe('the roster picker', () => {
  const ROSTER: Pick<CoachRosterAthlete, 'athlete_id' | 'full_name'>[] = [
    { athlete_id: 'ath-0f3c9a21', full_name: 'Rosa Delgado' },
  ];

  test('offers athletes by name, never by raw id', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/pilot/athletes/list')) {
        return { ok: true, json: async () => ({ items: ROSTER }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<CoachProgressionIntelligencePage />);

    expect(await screen.findByRole('option', { name: 'Rosa Delgado' })).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('option', { name: 'ath-0f3c9a21' })).toBeNull();
    });
  });
});

// Lane AS-11 (app scrub CF-23; Q5 = A): "Assign a drill" on Passbook Gaps and
// the Morning Read opens this page on the gap's athlete. The athlete travels
// in page memory, never in the address (#1474 Q2 = C), and is chosen only if
// the roster, the server's answer to whom this coach may reach, lists them.
describe('arriving from a link (lane AS-11)', () => {
  const ROSTER: Pick<CoachRosterAthlete, 'athlete_id' | 'full_name'>[] = [
    { athlete_id: 'ath-0f3c9a21', full_name: 'Rosa Delgado' },
    { athlete_id: 'ath-7b21', full_name: 'Sam Reyes' },
  ];

  afterEach(() => {
    takeArrivalAthlete(PROGRESSION_INTELLIGENCE_PAGE);
    takeArrivalAthlete(PASSBOOK_PAGE);
  });

  function rosterFetch(roster: Promise<Response> | null = null) {
    const mock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/pilot/athletes/list')) {
        return roster ?? ({ ok: true, json: async () => ({ items: ROSTER }) } as Response);
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
    global.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  const gapReads = (mock: jest.Mock) =>
    mock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/progression/gaps?'));

  test('a hand-off opens the rostered athlete it names', async () => {
    const mock = rosterFetch();
    handOffArrivalAthlete('ath-7b21', PROGRESSION_INTELLIGENCE_PAGE);
    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });
    await waitFor(() => {
      expect((screen.getByLabelText('Select Athlete') as HTMLSelectElement).value).toBe('ath-7b21');
    });
    await waitFor(() => {
      expect(gapReads(mock)).toEqual([expect.stringMatching(/athlete_id=ath-7b21$/)]);
    });
  });

  test('a hand-off for an athlete not on the roster chooses nobody and reads nothing', async () => {
    const mock = rosterFetch();
    handOffArrivalAthlete('ath-not-mine', PROGRESSION_INTELLIGENCE_PAGE);
    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });
    expect(await screen.findByRole('option', { name: 'Rosa Delgado' })).toBeTruthy();
    expect((screen.getByLabelText('Select Athlete') as HTMLSelectElement).value).toBe('');
    expect(gapReads(mock)).toEqual([]);
  });

  test('a hand-off meant for another page is not taken here', async () => {
    const mock = rosterFetch();
    handOffArrivalAthlete('ath-7b21', PASSBOOK_PAGE);
    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });
    expect(await screen.findByRole('option', { name: 'Sam Reyes' })).toBeTruthy();
    expect((screen.getByLabelText('Select Athlete') as HTMLSelectElement).value).toBe('');
    expect(gapReads(mock)).toEqual([]);
  });

  test('under StrictMode the hand-off survives the double effect and reads that athlete only', async () => {
    const mock = rosterFetch();
    handOffArrivalAthlete('ath-7b21', PROGRESSION_INTELLIGENCE_PAGE);
    await act(async () => {
      render(<StrictMode><CoachProgressionIntelligencePage /></StrictMode>);
    });
    await waitFor(() => {
      expect((screen.getByLabelText('Select Athlete') as HTMLSelectElement).value).toBe('ath-7b21');
    });
    await waitFor(() => {
      expect(gapReads(mock).length).toBeGreaterThan(0);
    });
    expect(gapReads(mock).every((url) => url.endsWith('athlete_id=ath-7b21'))).toBe(true);
  });

  test('a hand-off is taken once: the next visit opens with nobody chosen', async () => {
    rosterFetch();
    handOffArrivalAthlete('ath-7b21', PROGRESSION_INTELLIGENCE_PAGE);
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(<CoachProgressionIntelligencePage />);
    });
    await waitFor(() => {
      expect((screen.getByLabelText('Select Athlete') as HTMLSelectElement).value).toBe('ath-7b21');
    });
    view!.unmount();

    const mock = rosterFetch();
    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });
    expect(await screen.findByRole('option', { name: 'Sam Reyes' })).toBeTruthy();
    expect((screen.getByLabelText('Select Athlete') as HTMLSelectElement).value).toBe('');
    expect(gapReads(mock)).toEqual([]);
  });

  test('a hand-off with a roster that fails to load chooses nobody and reads nothing', async () => {
    const mock = rosterFetch(Promise.resolve({ ok: false, status: 500, json: async () => ({}) } as Response));
    handOffArrivalAthlete('ath-7b21', PROGRESSION_INTELLIGENCE_PAGE);
    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });
    await act(async () => {});
    expect((screen.getByPlaceholderText(/Type the athlete/) as HTMLInputElement).value).toBe('');
    expect(gapReads(mock)).toEqual([]);
  });

  test('a coach who chose someone before the roster answered keeps their own choice', async () => {
    let answerRoster: (response: Response) => void = () => {};
    const mock = rosterFetch(new Promise<Response>((resolve) => { answerRoster = resolve; }));
    handOffArrivalAthlete('ath-7b21', PROGRESSION_INTELLIGENCE_PAGE);
    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: 'ath-0f3c9a21' } });
    });
    await act(async () => {
      answerRoster({ ok: true, json: async () => ({ items: ROSTER }) } as Response);
    });
    await waitFor(() => {
      expect((screen.getByLabelText('Select Athlete') as HTMLSelectElement).value).toBe('ath-0f3c9a21');
    });
    expect(gapReads(mock).some((url) => url.endsWith('athlete_id=ath-7b21'))).toBe(false);
  });
});

// ON THIS PAGE THE ABSENCE OF A BANNER IS ITSELF A CLAIM.
//
// Every other unreadable state in this app has a sentence a coach can read.
// This one did not: a hold read that failed wrote `hold: null`, `null` renders
// nothing, and nothing is exactly what a child with no hold looks like. So the
// failure mode was silent and it pointed the wrong way -- a coach who cannot
// see the hold their own gym placed sends a child who is not cleared back into
// contact work, which is the harm the hold read's own comment names.
//
// Three states now, not two: held, not held, and nobody could look.
describe('a hold read nobody could complete is not the absence of a hold', () => {
  async function selectAthlete(id: string) {
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: id } });
    });
  }

  test('a refused hold read says the hold is UNKNOWN, and does not stand silent as a child with no hold does', async () => {
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/pilot/training-holds')) {
        return { ok: false, json: async () => ({ error: 'Forbidden' }) } as Response;
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });

    await renderWithAthlete(fetchMock);

    // The claim is made out loud, in the word that matters.
    expect(await screen.findByText('Training hold: could not be read')).toBeTruthy();
    expect(screen.getByText(/Whether this athlete is under a training hold is UNKNOWN/)).toBeTruthy();

    // Note what the absence assertion has to be here: on this page the old
    // false claim was not a sentence, it was SILENCE, so what is pinned is
    // that the failure is no longer indistinguishable from a clean read --
    // the test below holds the other half of that pair. What must still be
    // absent is the overshoot: a read that failed is not evidence of a hold
    // either, and must not be dressed as one.
    expect(screen.queryByText('Active Training Hold')).toBeNull();

    // And the page still works underneath it. This banner is context, not a
    // gate; the repair must not cost the coach the board they came for.
    expect(screen.getByText('Rear foot stays flat through the cross.')).toBeTruthy();
  });

  test('a hold read that throws is treated the same as one the server refused', async () => {
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/pilot/training-holds')) {
        throw new Error('Network request failed');
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });

    await renderWithAthlete(fetchMock);

    expect(await screen.findByText('Training hold: could not be read')).toBeTruthy();
    expect(screen.queryByText('Active Training Hold')).toBeNull();
  });

  test('an athlete the platform looked at and found no hold for gets no banner at all', async () => {
    // The other half of the pair, and the one that gives the test above its
    // meaning. Without it, a page that shouted UNKNOWN over every athlete on
    // every load would pass -- and a banner a coach sees on every child is a
    // banner a coach stops seeing, which puts them back where they started on
    // the day it is true.
    await renderWithAthlete(mockFetch({}, [GAP], []));

    await screen.findByText('Rear foot stays flat through the cross.');
    expect(screen.queryByText('Training hold: could not be read')).toBeNull();
    expect(screen.queryByText('Active Training Hold')).toBeNull();
  });

  test('a hold read the coach superseded never lands as UNKNOWN on the athlete they came back to', async () => {
    /* The abort is not a failure and must write nothing. The scenario is a
       coach flicking between two children and returning to the first: read #1
       for athlete-001 is superseded, athlete-002 answers, then the coach comes
       back to athlete-001 whose read #2 is still in flight -- and only THEN
       does the abandoned read #1 fail. Its athlete is selected again, so
       nothing downstream would filter it: if a superseded read were allowed to
       write, UNKNOWN would appear over a child whose real answer nobody has
       yet, from a request that was cancelled. */
    const holdReads: Record<string, number> = {};
    let failSupersededRead: () => void = () => {};
    const supersededRead = new Promise<Response>((resolve) => {
      failSupersededRead = () => resolve({ ok: false, json: async () => ({ error: 'Forbidden' }) } as Response);
    });

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/pilot/training-holds')) {
        if (url.includes('athlete_id=athlete-001')) {
          holdReads['athlete-001'] = (holdReads['athlete-001'] ?? 0) + 1;
          // The first read is the one the coach abandons. The second is the
          // live one, and it deliberately never answers within this test --
          // so anything on screen about a hold came from the abandoned read.
          return holdReads['athlete-001'] === 1 ? supersededRead : new Promise<Response>(() => {});
        }
        return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });
    await selectAthlete('athlete-001');
    await selectAthlete('athlete-002');
    await selectAthlete('athlete-001');

    await act(async () => {
      failSupersededRead();
    });

    expect(screen.queryByText('Training hold: could not be read')).toBeNull();
    expect(screen.queryByText('Active Training Hold')).toBeNull();
  });
});

// W-D3, OD-2026-09-18-001. An assignment is built from a drill in the gym's
// own library; there is no longer a typed-out drill name or description.
describe('assigning a drill requires an operational drill', () => {
  const DRILL = {
    drill_id: 'drill-pivot',
    name: 'Rear-foot pivot',
    focus: 'Heel up before the cross lands.',
    difficulty: 'beginner',
    active: true,
  };

  /** The page's own reads, with the drill library answering as `drills` (false: 503). */
  function assignFetch(drills: unknown[] | false, posts: Array<Record<string, unknown>>) {
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/pilot/drills')) {
        return drills === false
          ? ({ ok: false, status: 503, json: async () => ({ error: 'unavailable' }) } as Response)
          : ({ ok: true, json: async () => ({ items: drills }) } as Response);
      }
      if (url.includes('/progression/assignments') && init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { ok: true, json: async () => ({ ok: true }) } as Response;
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
      }
      if (url.includes('/api/pilot/training-holds')) {
        return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      }
      if (url.includes('/rabbit-holes/get')) {
        return { ok: true, json: async () => ({ ok: true, rabbit_holes: [] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }

  async function openAssignForm(drills: unknown[] | false, posts: Array<Record<string, unknown>> = []) {
    await renderWithAthlete(assignFetch(drills, posts));
    await screen.findByText('Rear foot stays flat through the cross.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
    });
    return posts;
  }

  // F-051. The gap's description reaches the athlete word for word under
  // "Identified gaps"; the form did not say so.
  test('the gap form says the athlete reads the description', async () => {
    await renderWithAthlete(assignFetch([DRILL], []));
    await screen.findByText('Rear foot stays flat through the cross.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '+ Add Gap' }));
    });

    expect(screen.getByLabelText('Description (the athlete reads this)')).toBeTruthy();
    expect(screen.queryByLabelText('Description')).toBeNull();
  });

  test('the drill picker is required and the typed name/description inputs are gone', async () => {
    await openAssignForm([DRILL]);

    const picker = screen.getByLabelText('Drill') as HTMLSelectElement;
    expect(picker.required).toBe(true);
    expect(screen.queryByText(/Free-text or pick/)).toBeNull();
    expect(screen.queryByLabelText('Drill name')).toBeNull();
    expect(screen.queryByLabelText('Description / cues')).toBeNull();
  });

  test('assigning without picking a drill is stopped on the client, and nothing is posted', async () => {
    const posts = await openAssignForm([DRILL]);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
    });

    expect(screen.getByText("Select a gap and a drill from this gym's library")).toBeTruthy();
    expect(posts).toHaveLength(0);
  });

  test("the request carries the picked drill_id and none of the drill's wording", async () => {
    const posts = await openAssignForm([DRILL]);

    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'drill-pivot' } });
    // The drill's own wording is shown, read-only, as what the athlete will see.
    expect(screen.getByText('What the athlete will see')).toBeTruthy();
    expect(screen.getByText('Heel up before the cross lands.')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
    });

    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ gap_id: 'gap-1', athlete_id: 'athlete-001', drill_id: 'drill-pivot' });
    expect(posts[0]).not.toHaveProperty('drill_name');
    expect(posts[0]).not.toHaveProperty('drill_description');
  });

  // UI walk U-02: the refusal is said beside the button, and takes focus.
  test('a refused assign says why beside the button and moves focus to it', async () => {
    const refusal = '"Rear-foot pivot" has no coaching cue.';
    const base = assignFetch([DRILL], []);
    await renderWithAthlete(jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => (
      String(input).includes('/progression/assignments') && init?.method === 'POST'
        ? ({ ok: false, status: 409, json: async () => ({ error: refusal }) } as Response)
        : base(input, init)
    )));
    await screen.findByText('Rear foot stays flat through the cross.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
    });
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'drill-pivot' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
    });

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(refusal);
    expect(document.activeElement).toBe(alert);
    expect(alert.nextElementSibling).toBe(screen.getByRole('button', { name: 'Assign drill' }));
    expect(mockSounds).toEqual([]);
  });

  test('a drill the server would refuse for a missing cue is labelled and cannot be picked', async () => {
    await openAssignForm([DRILL, { ...DRILL, drill_id: 'drill-nocue', name: 'No cue yet', needs_cue: true }]);

    const bare = screen.getByRole('option', { name: 'No cue yet (beginner), needs a cue' }) as HTMLOptionElement;
    expect(bare.disabled).toBe(true);
    expect((screen.getByRole('option', { name: 'Rear-foot pivot (beginner)' }) as HTMLOptionElement).disabled).toBe(false);
  });

  const blocked = { ...DRILL, drill_id: 'drill-nocue', name: 'No cue yet', needs_cue: true };
  const assignButton = () => screen.getAllByRole('button', { name: 'Assign drill' }).at(-1) as HTMLButtonElement;
  const option = (name: RegExp) => screen.getByRole('option', { name }) as HTMLOptionElement;

  test('the picker is described by a line naming the blocked drills; all blocked disables assigning', async () => {
    await openAssignForm([DRILL, blocked]);
    const picker = screen.getByLabelText('Drill');
    const hint = document.getElementById(picker.getAttribute('aria-describedby') as string) as HTMLElement;
    expect(hint.textContent).toBe('Cannot be assigned until it has a coaching cue: No cue yet. Add one in the Drill Library.');
    expect(assignButton().disabled).toBe(false);
  });

  test('two blocked drills read "they have"', async () => {
    await openAssignForm([DRILL, blocked, { ...blocked, drill_id: 'drill-nocue-2', name: 'Also no cue' }]);
    expect(document.getElementById('assign-blocked-drills')?.textContent)
      .toBe('Cannot be assigned until they have a coaching cue: No cue yet; Also no cue. Add one in the Drill Library.');
  });

  test('a later drill read that fails keeps the list already shown', async () => {
    const base = assignFetch([DRILL], []);
    let reads = 0;
    await renderWithAthlete(jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/api/pilot/drills') && ++reads > 1) {
        return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) } as Response;
      }
      return base(input, init);
    }));
    await screen.findByText('Rear foot stays flat through the cross.');
    await act(async () => {
      fireEvent.click(assignButton());
    });

    expect(reads).toBe(2);
    expect(screen.queryByText(/drill library did not load/)).toBeNull();
    expect(option(/Rear-foot pivot/)).toBeTruthy();
  });

  test('every drill blocked: says so and cannot be submitted', async () => {
    await openAssignForm([blocked]);
    expect(screen.getByText(/No drill can be assigned yet\. Each needs a coaching cue: No cue yet/)).toBeTruthy();
    expect(assignButton().disabled).toBe(true);
  });

  test.each([
    ['blocked to eligible', true, false],
    ['eligible to blocked', false, true],
  ])('reopening the form reads the drills again: %s', async (_label, before, after) => {
    const drills = [{ ...DRILL, needs_cue: before }];
    await openAssignForm(drills);
    expect(option(/Rear-foot pivot/).disabled).toBe(before);

    drills[0] = { ...DRILL, needs_cue: after };
    fireEvent.click(screen.getByRole('button', { name: 'Cancel assign' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
    });
    expect(option(/Rear-foot pivot/).disabled).toBe(after);
  });

  test.each([
    ['blocked to eligible', true, false],
    ['eligible to blocked', false, true],
  ])('returning to the page reads the drills again: %s', async (_label, before, after) => {
    const drills = [{ ...DRILL, needs_cue: before }];
    await openAssignForm(drills);
    expect(option(/Rear-foot pivot/).disabled).toBe(before);

    drills[0] = { ...DRILL, needs_cue: after };
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 5_000);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(option(/Rear-foot pivot/).disabled).toBe(after);
  });

  /** The assign POST is held until the test answers it with a refusal. */
  async function submitHeld(
    { drills = [DRILL, { ...DRILL, drill_id: 'drill-other', name: 'Other drill' }], fails = () => false, rosterName = '' }:
    { drills?: unknown[]; fails?: (url: string) => boolean; rosterName?: string } = {},
  ) {
    let answer: (response: Response) => void = () => {};
    // Held until the athlete is chosen: once a roster lands, the typed-ID box becomes a selector.
    let sendRoster: (response: Response) => void = () => {};
    const base = assignFetch(drills, []);
    await renderWithAthlete(jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/progression/assignments') && init?.method === 'POST') {
        return new Promise<Response>((resolve) => { answer = resolve; });
      }
      if (fails(url)) {
        return Promise.resolve({ ok: false, status: 503, json: async () => ({ error: 'unavailable' }) } as Response);
      }
      if (rosterName && url.includes('/api/pilot/athletes')) {
        return new Promise<Response>((resolve) => { sendRoster = resolve; });
      }
      return base(input, init);
    }));
    await screen.findByText('Rear foot stays flat through the cross.');
    if (rosterName) {
      const items = ['001', '002', '003'].map((n) => ({
        athlete_id: `athlete-${n}`, full_name: n === '001' ? rosterName : `Athlete ${n}`,
      }));
      await act(async () => {
        sendRoster({ ok: true, json: async () => ({ items }) } as Response);
      });
    }
    await act(async () => {
      fireEvent.click(assignButton());
    });
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'drill-pivot' } });
    await act(async () => {
      fireEvent.click(assignButton());
    });
    return async () => act(async () => {
      answer({ ok: false, status: 409, json: async () => ({ error: 'Refused: no cue.' }) } as Response);
    });
  }

  test('while the assign is out the gap and drill cannot change; a changed drill then drops the refusal', async () => {
    const refuse = await submitHeld();
    expect((screen.getByLabelText('Gap') as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText('Drill') as HTMLSelectElement).disabled).toBe(true);

    await refuse();
    expect(screen.getByRole('alert').textContent).toBe('Refused: no cue.');
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'drill-other' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'drill-pivot' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a refusal that lands after the coach moved on is still said, naming who it was for', async () => {
    const refuse = await submitHeld();
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: 'athlete-002' } });
    });
    await refuse();
    expect(screen.getByText('Refused: no cue. Drill: Rear-foot pivot (this was for athlete-001)')).toBeTruthy();
  });

  test('a refusal that lands after the coach left and came back is still said', async () => {
    const refuse = await submitHeld();
    for (const id of ['athlete-002', 'athlete-001']) {
      await act(async () => {
        fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: id } });
      });
    }
    await refuse();
    expect(screen.getByText('Refused: no cue. Drill: Rear-foot pivot (this was for athlete-001)')).toBeTruthy();
  });

  const choose = async (id: string) => act(async () => {
    fireEvent.change(document.getElementById('athlete-select') as HTMLElement, { target: { value: id } });
  });
  const REFUSED = 'Refused: no cue. Drill: Rear-foot pivot (this was for athlete-001)';

  test('a later progression read that fails does not write over the refusal; both are said', async () => {
    let failing = false;
    const refuse = await submitHeld({ fails: (url) => failing && url.includes('/progression/gaps') });
    await choose('athlete-002');
    await choose('athlete-001');
    await refuse();
    failing = true;
    await choose('athlete-002');

    expect(screen.getByText(REFUSED)).toBeTruthy();
    // The header line holds the load failure; the refusal is the line under it.
    expect(screen.getByText(REFUSED).previousElementSibling?.textContent).toBe('Unable to load progression data.');
  });

  test('a refusal for a name with ")" in it survives the next load', async () => {
    const refuse = await submitHeld({ rosterName: 'Sam (Junior)' });
    await choose('athlete-002');
    await refuse();
    await choose('athlete-003');

    expect(screen.getByText('Refused: no cue. Drill: Rear-foot pivot (this was for Sam (Junior))')).toBeTruthy();
  });

  test('a refusal after a refresh cleared the drill mid-request is said at the top', async () => {
    const drills: unknown[] = [DRILL];
    const refuse = await submitHeld({ drills });
    drills.splice(0, drills.length, { ...DRILL, needs_cue: true });
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_000);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await refuse();

    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('removing the only drill still says why the pick was cleared', async () => {
    const drills: unknown[] = [DRILL];
    const refresh = await pickThenRefresh(drills, []);
    drills.splice(0, drills.length);
    await refresh();

    expect(screen.getByText(/This gym has no drills to assign yet/)).toBeTruthy();
    expect(screen.getByText('"Rear-foot pivot" was cleared: it is no longer in the gym\'s drill list.')).toBeTruthy();
  });

  const OTHER = { ...DRILL, drill_id: 'drill-other', name: 'Other drill' };
  const picker = () => screen.getByLabelText('Drill') as HTMLSelectElement;

  /** The form open with a gap chosen and Rear-foot pivot picked; `drills` is what the next read answers. */
  async function pickThenRefresh(drills: unknown[], posts: Array<Record<string, unknown>>) {
    await renderWithAthlete(assignFetch(drills, posts));
    await screen.findByText('Rear foot stays flat through the cross.');
    await act(async () => {
      fireEvent.click(assignButton());
    });
    fireEvent.change(picker(), { target: { value: 'drill-pivot' } });
    return async () => {
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_000);
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    };
  }

  test.each([
    ['now blocked', [{ ...DRILL, needs_cue: true }, OTHER], '"Rear-foot pivot" was cleared: it now needs a coaching cue.'],
    ['retired', [{ ...DRILL, active: false }, OTHER], '"Rear-foot pivot" was cleared: it is no longer in the gym\'s drill list.'],
    ['missing', [OTHER], '"Rear-foot pivot" was cleared: it is no longer in the gym\'s drill list.'],
  ])('a refresh that finds the picked drill %s clears it, says why, and sends nothing', async (_label, after, note) => {
    const drills: unknown[] = [DRILL, OTHER];
    const posts: Array<Record<string, unknown>> = [];
    const refresh = await pickThenRefresh(drills, posts);
    drills.splice(0, drills.length, ...after);
    await refresh();

    expect(picker().value).toBe('');
    expect(screen.getByText(note).getAttribute('role')).toBe('status');
    await act(async () => {
      fireEvent.click(assignButton());
    });
    expect(posts).toHaveLength(0);
  });

  test('a refresh that still offers the picked drill keeps it', async () => {
    const drills: unknown[] = [{ ...DRILL, needs_cue: false }, { ...OTHER, needs_cue: true }];
    const refresh = await pickThenRefresh(drills, []);
    drills.splice(0, drills.length, DRILL, OTHER);
    await refresh();

    expect(picker().value).toBe('drill-pivot');
    expect(screen.queryByText(/was cleared/)).toBeNull();
  });

  test('a blocked drill forced into the picker is not sent', async () => {
    const posts: Array<Record<string, unknown>> = [];
    await openAssignForm([DRILL, blocked], posts);
    fireEvent.change(picker(), { target: { value: 'drill-nocue' } });
    await act(async () => {
      fireEvent.click(assignButton());
    });
    expect(posts).toHaveLength(0);
    expect(picker().value).toBe('');
    expect(screen.getByText('"No cue yet" was cleared: it now needs a coaching cue.')).toBeTruthy();
  });

  test('a gym with no drills gets a truthful empty state, not a form that can never submit', async () => {
    await openAssignForm([]);

    expect(screen.getByText(/This gym has no drills to assign yet/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the Drill Library' }).getAttribute('href')).toBe('/coach/drills');
    expect(screen.queryByLabelText('Drill')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Assign drill' })).toBeNull();
  });

  test('a drill list that failed to load says so, rather than claiming the gym has none', async () => {
    await openAssignForm(false);

    expect(screen.getByText(/did not load, so a drill cannot be assigned right now/)).toBeTruthy();
    expect(screen.queryByText(/This gym has no drills to assign yet/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Assign drill' })).toBeNull();
  });

  // W-D3 review N1. Before the drill read lands, the page holds the same empty
  // array it would hold for a gym with no drills. A coach can still reach the
  // Assign form in that window -- the free-text athlete id and the gaps read do
  // not wait on the drill list -- so the form must not read "not answered yet"
  // as "none".
  test('while the drill list has not answered, the form claims nothing; an answer of none then says so', async () => {
    let answerDrills: (items: unknown[]) => void = () => {};
    const drillsAnswer = new Promise<Response>((resolve) => {
      answerDrills = (items) => resolve({ ok: true, json: async () => ({ items }) } as Response);
    });
    const everythingElse = assignFetch([DRILL], []);
    const fetchMock = jest.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/api/pilot/drills') ? drillsAnswer : everythingElse(input, init),
    );

    await renderWithAthlete(fetchMock);
    await screen.findByText('Rear foot stays flat through the cross.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
    });

    expect(screen.getByText(/Loading the gym's drills/)).toBeTruthy();
    expect(screen.queryByText(/This gym has no drills to assign yet/)).toBeNull();
    expect(screen.queryByText(/did not load, so a drill cannot be assigned right now/)).toBeNull();
    expect(screen.queryByLabelText('Drill')).toBeNull();

    await act(async () => {
      answerDrills([]);
    });

    expect(await screen.findByText(/This gym has no drills to assign yet/)).toBeTruthy();
    expect(screen.queryByText(/Loading the gym's drills/)).toBeNull();
  });
});

// W-D4B, OD-2026-09-19-001. A coach can now READ the whole drill -- safety
// first -- both before issuing it (from the assign form) and after (from each
// assigned drill). Reading is all these controls do: every request behind them
// is a GET, so opening a drill can never assign, complete or move anything.
//
// Every describe above answers the assignments read with an empty list, so the
// Assigned Drills list had never rendered a row under test. The list here
// carries one assignment anchored to a drill and one legacy row written before
// drills had identity, because the control exists for the first and must not
// exist for the second.
describe('W-D4B: the coach reads the drill before and after assigning it', () => {
  // Typed against the producers, for the reason the roster picker's fixture
  // is: a hand-written mock free to invent a key is a mock that can agree
  // with a bug.
  type LibraryDrill = Pick<
    PilotDrill,
    'drill_id' | 'name' | 'category' | 'focus' | 'difficulty' | 'active' | 'reference_drill_id'
  >;

  // Adopted from the reference library. It names the exact reference VERSION
  // it adopted, and that id -- never its own id, never a name -- is what the
  // preview asks for.
  const ADOPTED: LibraryDrill = {
    drill_id: 'drill-jab-return',
    name: 'Jab return',
    category: 'striking',
    focus: 'Hand home before the next beat.',
    difficulty: 'intermediate',
    active: true,
    reference_drill_id: 'reference-jab-v1',
  };

  // Written by this gym: no pointer, so there is no reference to open.
  const GYM_WRITTEN: LibraryDrill = {
    drill_id: 'drill-pivot',
    name: 'Rear-foot pivot',
    category: 'footwork',
    focus: 'Heel up before the cross lands.',
    difficulty: 'beginner',
    active: true,
    reference_drill_id: null,
  };

  // Named differently from the operational drill on purpose, so the heading
  // on screen proves which row was rendered.
  const REFERENCE: DrillWithDetail = {
    organization_id: 'org-1',
    drill_id: 'reference-jab-v1',
    lineage_id: 'reference-jab',
    version: 1,
    supersedes_drill_id: null,
    superseded_at: null,
    name: 'Seeded jab return',
    discipline: 'boxing',
    category: 'striking',
    difficulty: 'fundamentals',
    skill_id: 'SK-JAB-01',
    target_behavior: 'Return the hand to guard.',
    purpose: 'Return the hand to guard.',
    standard_setup: 'Partners at technical distance.',
    execution: 'Jab at the mitt.\n\nReturn the hand to the chin.',
    what_good_looks_like: 'Hand back before the next beat',
    what_bad_looks_like: 'Hand drops on the way back',
    common_errors: 'Pawing the jab',
    corrections: '',
    transfer: '',
    exit_condition: '',
    correction_path: '',
    contact_level: 'light_technical',
    equipment_needed: 'focus mitts',
    requires_coach_authorization: true,
    content_class: 'COACHING CRAFT - PPBF source manual v3',
    source_ref: null,
    grounding_claim_ids: [],
    field_provenance: 'PPBF source manual v3',
    active: true,
    created_by_account_id: null,
    created_by_role: null,
    created_at: '2026-09-16T00:00:00.000Z',
    updated_at: '2026-09-16T00:00:00.000Z',
    scale_levels: [],
    stop_rules: [
      {
        organization_id: 'org-1',
        stop_rule_id: 'st-1',
        drill_id: 'reference-jab-v1',
        ordinal: 1,
        condition_text: 'Stop when the hand stops coming home.',
        scope: 'drill_specific',
        rule_kind: 'technique_degradation',
        origin: 'drill',
      },
    ],
    universal_stop_rules: [],
    cues: [],
    secondary_skills: [],
  };

  // A second adopted drill, pointing at a DIFFERENT reference version. A test
  // that swaps one open drill for another needs both to be drills that CAN
  // render: swapping to one the gym wrote itself leaves a stale answer nowhere
  // to land, so the test cannot fail (W-D4B review B).
  const ADOPTED_HOOK: LibraryDrill = {
    drill_id: 'drill-lead-hook',
    name: 'Lead hook check',
    category: 'striking',
    focus: 'Elbow level with the fist.',
    difficulty: 'intermediate',
    active: true,
    reference_drill_id: 'reference-hook-v1',
  };

  const REFERENCE_HOOK: DrillWithDetail = {
    ...REFERENCE,
    drill_id: 'reference-hook-v1',
    lineage_id: 'reference-hook',
    name: 'Seeded lead hook',
    skill_id: 'SK-HOOK-01',
    target_behavior: 'Turn the hook over the lead foot.',
    purpose: 'Turn the hook over the lead foot.',
    execution: 'Hook at the mitt.\n\nTurn the hip with it.',
    stop_rules: [
      {
        organization_id: 'org-1',
        stop_rule_id: 'st-2',
        drill_id: 'reference-hook-v1',
        ordinal: 1,
        condition_text: 'Stop when the elbow drops below the fist.',
        scope: 'drill_specific',
        rule_kind: 'technique_degradation',
        origin: 'drill',
      },
    ],
  };

  const ASSIGNMENT_BASE: Omit<
    DrillAssignment,
    'assignment_id' | 'drill_id' | 'drill_name' | 'drill_description' | 'drill_display_name' | 'drill_display_description'
  > = {
    gap_id: 'gap-1',
    athlete_id: 'athlete-001',
    drill_category: null,
    drill_cues: null,
    drill_difficulty: 'intermediate',
    rep_count: null,
    duration_minutes: null,
    frequency_per_week: 3,
    due_date: null,
    status: 'assigned',
    completion_percentage: 0,
    assigned_by_account_id: 'acct-coach-1',
    assigned_at: '2026-09-18T12:00:00.000Z',
    created_at: '2026-09-18T12:00:00.000Z',
    is_recovery: false,
    is_life_skill: false,
  };

  const LINKED: DrillAssignment = {
    ...ASSIGNMENT_BASE,
    assignment_id: 'assign-linked',
    drill_id: ADOPTED.drill_id,
    drill_name: 'Jab return',
    drill_description: 'Hand home before the next beat.',
    drill_display_name: 'Jab return',
    drill_display_description: 'Hand home before the next beat.',
    drill_category: 'striking',
  };

  // Written before drills had identity: typed text and nothing behind it.
  const LEGACY: DrillAssignment = {
    ...ASSIGNMENT_BASE,
    assignment_id: 'assign-legacy',
    drill_id: null,
    drill_name: 'Shadowbox the cross',
    drill_description: 'Three rounds, cross only.',
    drill_display_name: 'Shadowbox the cross',
    drill_display_description: 'Three rounds, cross only.',
  };

  const LINKED_HOOK: DrillAssignment = {
    ...ASSIGNMENT_BASE,
    assignment_id: 'assign-hook',
    drill_id: ADOPTED_HOOK.drill_id,
    drill_name: 'Lead hook check',
    drill_description: 'Elbow level with the fist.',
    drill_display_name: 'Lead hook check',
    drill_display_description: 'Elbow level with the fist.',
    drill_category: 'striking',
  };

  // 'current': the operational drill the work was issued against is still the
  // one the gym runs, and any of the athlete's work opens the same instruction
  // (athlete_access 'all_work', the Learn rule), so the panel owes the coach no
  // note of any kind.
  const LINKED_INSTRUCTION: AssignmentInstructionResponse = {
    assignment_id: LINKED.assignment_id,
    assigned_by: 'Coach Danielle',
    state: 'available',
    audience: 'coach',
    drill: REFERENCE,
    operational_lifecycle: 'current',
    athlete_access: 'all_work',
    gym_cues: null,
  };

  const HOOK_INSTRUCTION: AssignmentInstructionResponse = {
    assignment_id: LINKED_HOOK.assignment_id,
    assigned_by: 'Coach Danielle',
    state: 'available',
    audience: 'coach',
    drill: REFERENCE_HOOK,
    operational_lifecycle: 'current',
    athlete_access: 'all_work',
    gym_cues: null,
  };

  // The panel's notes about where the work's drill stands now, and which of an
  // athlete's work opens it, word for word as the coach reads them.
  const CHANGED_NOTE =
    'This gym has changed this drill since the work was issued, and another version of it is in use now. These are the reference instructions this work was issued against.';
  const RETIRED_NOTE =
    'This gym has retired this drill since the work was issued. These are the reference instructions it was issued against.';
  // athlete_access 'open_work_only' (OD-2026-09-19-002): the gym retired the
  // drill, so open work keeps it and closed work does not.
  const ATHLETE_OPEN_WORK_ONLY_NOTE =
    'Athletes can still open these instructions from work that is assigned or in progress, but not from completed, cancelled or incomplete work.';
  // athlete_access 'none': the reference itself was withdrawn.
  const ATHLETE_WITHDRAWN_NOTE =
    'Athletes cannot open these instructions from any work, because the reference drill has been withdrawn.';

  /**
   * Any athlete note the panel can write. The negative checks use it beside
   * the two exact texts, so "no athlete note" cannot pass because a note was
   * reworded. A test below holds the pattern to both texts, so it cannot drift
   * into matching nothing.
   */
  const ANY_ATHLETE_NOTE = /^Athletes (can still|cannot) open these instructions from /;
  const RESTRICTED_INK = 'text-[color:var(--restricted-ink)]';

  /** No note about which of an athlete's work opens the drill, by pattern and by each exact text. */
  function expectNoAthleteNote() {
    expect(screen.queryAllByText(ANY_ATHLETE_NOTE)).toEqual([]);
    expect(screen.queryByText(ATHLETE_OPEN_WORK_ONLY_NOTE)).toBeNull();
    expect(screen.queryByText(ATHLETE_WITHDRAWN_NOTE)).toBeNull();
  }

  interface Sent {
    path: string;
    method: string;
    body: unknown;
  }

  type RosterRow = Pick<CoachRosterAthlete, 'athlete_id' | 'full_name'>;

  // The request's init rides along so a test can hold on to the signal a read
  // was sent with, and see whether the page cancelled it.
  type Answer = (path: string, init?: RequestInit) => Response | Promise<Response>;

  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
  const refused = (status: number) =>
    ({ ok: false, status, json: async () => ({ error: 'unavailable' }) }) as Response;

  /**
   * Every request the page makes, recorded with its verb. The two instruction
   * reads answer explicitly -- by the exact id they carry -- and anything
   * else asked of them is a 404, so a read by the wrong id cannot render.
   *
   * Assignments are answered per athlete, as the server answers them: every
   * fixture assignment is athlete-001's, so another athlete's list is empty.
   * The roster is empty unless a test supplies one, which leaves the page on
   * its free-text athlete input.
   */
  function journeyFetch(
    sent: Sent[],
    answers: {
      reference?: Answer;
      instruction?: Answer;
      assignments?: DrillAssignment[];
      drills?: LibraryDrill[];
      roster?: RosterRow[];
    } = {},
  ) {
    const references = [REFERENCE, REFERENCE_HOOK];
    const reference: Answer =
      answers.reference ??
      ((path) => {
        const drill = references.find((candidate) => path.endsWith(`?drill_id=${candidate.drill_id}`));
        return drill ? ok({ drill }) : refused(404);
      });
    const instructions = [LINKED_INSTRUCTION, HOOK_INSTRUCTION];
    const instruction: Answer =
      answers.instruction ??
      ((path) => {
        const found = instructions.find((candidate) => path.endsWith(`?assignment_id=${candidate.assignment_id}`));
        return found ? ok(found) : refused(404);
      });
    const assignments = answers.assignments ?? [LINKED, LEGACY];
    const drills = answers.drills ?? [ADOPTED, GYM_WRITTEN];

    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const path = url.slice(url.indexOf('/api/'));
      const method = (init?.method ?? 'GET').toUpperCase();
      sent.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });

      if (path.startsWith('/api/pilot/drill-library?drill_id=')) return reference(path, init);
      if (path.startsWith('/api/pilot/progression/drill-instruction?assignment_id=')) return instruction(path, init);
      if (path.endsWith('/api/pilot/athletes/list')) return ok({ items: answers.roster ?? [] });
      if (path.endsWith('/api/pilot/drills')) return ok({ items: drills });
      if (path.includes('/progression/assignments') && method === 'POST') return ok({ ok: true });
      if (path.includes('/progression/assignments')) {
        return ok({ items: assignments.filter((assignment) => path.endsWith(`?athlete_id=${assignment.athlete_id}`)) });
      }
      if (path.includes('/progression/gaps')) return ok({ items: [GAP] });
      if (path.includes('/api/pilot/training-holds')) return ok({ ok: true, holds: [] });
      if (path.includes('/rabbit-holes/get')) return ok({ ok: true, rabbit_holes: [] });
      return ok({ items: [] });
    });
  }

  async function openBoard(sent: Sent[], answers: Parameters<typeof journeyFetch>[1] = {}) {
    await renderWithAthlete(journeyFetch(sent, answers));
    await screen.findByText('Rear foot stays flat through the cross.');
    await screen.findByRole('heading', { name: `Assigned Drills (${(answers.assignments ?? [LINKED, LEGACY]).length})` });
  }

  async function click(element: HTMLElement) {
    await act(async () => {
      fireEvent.click(element);
    });
  }

  async function openAssignForm() {
    await click(screen.getByRole('button', { name: 'Assign drill' }));
  }

  async function pick(drillId: string) {
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Drill'), { target: { value: drillId } });
    });
  }

  // By id: with the assign form open, the picked drill's control and the
  // matching assignment's control carry the same label, because they name the
  // same drill. The id says which one is meant.
  function toggle(id: string): HTMLButtonElement {
    const element = document.getElementById(id);
    if (!(element instanceof HTMLButtonElement)) throw new Error(`no button #${id}`);
    return element;
  }

  const writes = (sent: Sent[]) => sent.filter((request) => request.method !== 'GET');

  /** The polite live region a line of the panel sits in, or null when it sits in none. */
  const liveRegionOf = (element: HTMLElement) => element.closest('[role="status"][aria-live="polite"]');

  /**
   * A note about where the work's drill stands, found where the panel is meant
   * to put it: inside the opened drill's own header, after the heading focus
   * lands on and the content-status line it qualifies, and before the Safety
   * section -- so reading forward from the heading reaches it before the
   * instruction. Not in the live region, which says only what the toggle
   * produced.
   */
  function headerNote(shortCard: HTMLElement, text: string): HTMLElement {
    // On the short card too: it is what a reader must know now.
    expect(shortCard.querySelector('header')?.textContent).toContain(text);
    const article = fullForm(shortCard);
    const note = within(article).getByText(text);
    expect(note.closest('header')?.parentElement).toBe(article);

    const follows = (earlier: Node, later: Node) =>
      Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);
    const heading = within(article).getByRole('heading', { level: 2 });
    const contentStatus = within(article).getByText(/^Content: /);
    const safety = within(article).getByRole('region', { name: 'Safety' });
    expect(follows(heading, note)).toBe(true);
    expect(follows(contentStatus, note)).toBe(true);
    expect(follows(note, safety)).toBe(true);

    expect(liveRegionOf(note)).toBeNull();
    return note;
  }

  /** The panel's live region says what the toggle produced, and nothing else. */
  function expectLiveRegionSaysOnlyOpened(name: string) {
    const announcement = screen.getByText(`${name}: instructions open below.`);
    expect(liveRegionOf(announcement)?.textContent).toBe(`${name}: instructions open below.`);
  }

  /**
   * An answer the test releases when it chooses. It ignores the abort signal
   * on purpose: a response already on its way when the page cancels is the
   * case the page's own ordering has to survive.
   */
  function heldAnswer(body: unknown) {
    let release: () => void = () => {};
    const answer = new Promise<Response>((resolve) => {
      release = () => resolve(ok(body));
    });
    return { answer, release: () => act(async () => release()) };
  }

  /**
   * Whether `text` is put on screen at any point from now until the returned
   * check is called -- not only whether it is there at the end. A stale answer
   * that lands and is then replaced would pass a query made afterwards.
   */
  function watchScreenFor(text: string) {
    let seen = document.body.textContent?.includes(text) ?? false;
    const inspect = (records: MutationRecord[]) => {
      for (const record of records) {
        if (record.type === 'characterData' && record.target.textContent?.includes(text)) seen = true;
        for (const node of Array.from(record.addedNodes)) {
          if (node.textContent?.includes(text)) seen = true;
        }
      }
    };
    const observer = new MutationObserver(inspect);
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    return () => {
      inspect(observer.takeRecords());
      observer.disconnect();
      return seen || (document.body.textContent?.includes(text) ?? false);
    };
  }

  /** One animation frame: when a close that hands focus back would move it. */
  const nextFrame = () =>
    act(async () => {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    });

  describe('before assigning: the drill the coach picked', () => {
    test('offers its instructions only when the gym adopted it from the reference library', async () => {
      await openBoard([]);
      await openAssignForm();

      await pick(GYM_WRITTEN.drill_id);
      expect(screen.getByText('Written by this gym, so there are no reference instructions to open.')).toBeTruthy();
      expect(document.getElementById('assign-picked-instructions')).toBeNull();

      await pick(ADOPTED.drill_id);
      const opener = toggle('assign-picked-instructions');
      expect(opener.getAttribute('aria-label')).toBe('View instructions: Jab return');
      expect(opener.getAttribute('aria-expanded')).toBe('false');
      expect(opener.textContent).toBe('View instructions');
      expect(screen.queryByText(/Written by this gym, so there are no reference instructions/)).toBeNull();
    });

    test('opens by GETting the exact reference version it adopted, and renders the full drill', async () => {
      const sent: Sent[] = [];
      await openBoard(sent);
      await openAssignForm();
      await pick(ADOPTED.drill_id);

      const before = sent.length;
      await click(toggle('assign-picked-instructions'));

      const article = await screen.findByRole('article', { name: 'Seeded jab return' });
      // Safety is the first section and always open: the stop rule reads
      // without another click.
      expect(within(fullForm(article)).getByRole('region', { name: 'Safety' }).textContent).toContain(
        'Stop when the hand stops coming home.',
      );

      // One read, by the pointer the operational drill carries -- not by the
      // operational id, and not by the drill's name.
      expect(sent.slice(before).map((request) => [request.method, request.path])).toEqual([
        ['GET', '/api/pilot/drill-library?drill_id=reference-jab-v1'],
      ]);

      const opener = toggle('assign-picked-instructions');
      expect(opener.getAttribute('aria-expanded')).toBe('true');
      expect(opener.getAttribute('aria-label')).toBe('Hide instructions: Jab return');

      // What the toggle produced is also said, in the panel's polite live
      // region, so a screen-reader user hears it as well as a sighted one
      // sees it.
      expect(liveRegionOf(screen.getByText('Seeded jab return: instructions open below.'))).not.toBeNull();

      // A preview is not assigned work: there is no work for the athlete to
      // open it from, and no issued version for the gym to have moved away
      // from. The read does not say, and the panel must not read "does not
      // say" as either "only open work" or "no work".
      expectNoAthleteNote();
      expect(screen.queryByText(/This gym has (changed|retired) this drill/)).toBeNull();
    });

    test('changing the pick closes the preview of the drill that is no longer being assigned', async () => {
      await openBoard([]);
      await openAssignForm();
      await pick(ADOPTED.drill_id);
      await click(toggle('assign-picked-instructions'));
      await screen.findByRole('article', { name: 'Seeded jab return' });

      await pick(GYM_WRITTEN.drill_id);

      expect(screen.queryByRole('article', { name: 'Seeded jab return' })).toBeNull();
      expect(screen.getByText('Written by this gym, so there are no reference instructions to open.')).toBeTruthy();

      // Picking it again does not reopen it: the pick chooses, it does not read.
      await pick(ADOPTED.drill_id);
      expect(toggle('assign-picked-instructions').getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByRole('article', { name: 'Seeded jab return' })).toBeNull();
    });

    // W-D4B review B. This test used to move the pick to a drill the gym wrote
    // itself: that drill has no preview to render into, and the pick change
    // had already closed the only one there was, so a stale answer had nowhere
    // to land and the test could not fail. The second pick is now another
    // ADOPTED drill, its preview open and showing, when the first read answers.
    test('a slow answer for the previous pick never lands under the new one', async () => {
      const jab = heldAnswer({ drill: REFERENCE });
      await openBoard([], {
        drills: [ADOPTED, ADOPTED_HOOK, GYM_WRITTEN],
        reference: (path) => {
          if (path.endsWith(`?drill_id=${REFERENCE.drill_id}`)) return jab.answer;
          return path.endsWith(`?drill_id=${REFERENCE_HOOK.drill_id}`) ? ok({ drill: REFERENCE_HOOK }) : refused(404);
        },
      });
      await openAssignForm();
      await pick(ADOPTED.drill_id);
      const jabShown = watchScreenFor('Seeded jab return');
      await click(toggle('assign-picked-instructions'));
      expect(liveRegionOf(screen.getByText('Loading the drill…'))).not.toBeNull();

      await pick(ADOPTED_HOOK.drill_id);
      await click(toggle('assign-picked-instructions'));
      await screen.findByRole('article', { name: 'Seeded lead hook' });

      // The first pick's answer finally arrives, last.
      await jab.release();

      const hook = screen.getByRole('article', { name: 'Seeded lead hook' });
      expect(within(fullForm(hook)).getByRole('region', { name: 'Safety' }).textContent).toContain(
        'Stop when the elbow drops below the fist.',
      );
      expect(toggle('assign-picked-instructions').getAttribute('aria-label')).toBe('Hide instructions: Lead hook check');
      expect(screen.getAllByRole('article')).toHaveLength(1);
      expect(jabShown()).toBe(false);
    });

    // A close that is a side effect of something else the coach is doing does
    // not move them: they are in the picker, choosing, and the toggle they
    // would be thrown to is one they did not press.
    test('changing the pick leaves focus on the drill picker', async () => {
      await openBoard([], { drills: [ADOPTED, ADOPTED_HOOK, GYM_WRITTEN] });
      await openAssignForm();
      await pick(ADOPTED.drill_id);
      await click(toggle('assign-picked-instructions'));
      await screen.findByRole('article', { name: 'Seeded jab return' });

      const picker = document.getElementById('library-pick');
      if (!(picker instanceof HTMLSelectElement)) throw new Error('no select#library-pick');
      picker.focus();
      // To another adopted drill, so a toggle with the preview's id is on
      // screen for a focus hand-back to land on.
      await pick(ADOPTED_HOOK.drill_id);
      await nextFrame();
      await nextFrame();

      expect(screen.queryByRole('article', { name: 'Seeded jab return' })).toBeNull();
      expect(toggle('assign-picked-instructions').getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(picker);
    });

    test('collapsing the assign form takes the open preview with it', async () => {
      await openBoard([]);
      await openAssignForm();
      await pick(ADOPTED.drill_id);
      await click(toggle('assign-picked-instructions'));
      await screen.findByRole('article', { name: 'Seeded jab return' });

      await click(screen.getByRole('button', { name: 'Cancel assign' }));
      expect(screen.queryByRole('article', { name: 'Seeded jab return' })).toBeNull();

      // The pick survives the collapse; the preview does not. Reopened, the
      // form still has the drill chosen and its instructions closed -- not
      // expanded again, unasked.
      await openAssignForm();
      expect((screen.getByLabelText('Drill') as HTMLSelectElement).value).toBe(ADOPTED.drill_id);
      expect(toggle('assign-picked-instructions').getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByRole('article', { name: 'Seeded jab return' })).toBeNull();
      expect(screen.queryByText('Loading the drill…')).toBeNull();
    });

    test('assigning while the preview is still loading cancels its read', async () => {
      let signal: AbortSignal | null | undefined;
      const jab = heldAnswer({ drill: REFERENCE });
      await openBoard([], {
        reference: (_path, init) => {
          signal = init?.signal;
          return jab.answer;
        },
      });
      await openAssignForm();
      await pick(ADOPTED.drill_id);
      await click(toggle('assign-picked-instructions'));
      expect(screen.getByText('Loading the drill…')).toBeTruthy();
      expect(signal?.aborted).toBe(false);

      await click(screen.getByRole('button', { name: 'Assign drill' }));

      expect(signal?.aborted).toBe(true);
      expect(screen.queryByText('Loading the drill…')).toBeNull();
    });

    test('previewing leaves the assign request exactly as it was', async () => {
      const sent: Sent[] = [];
      await openBoard(sent);
      await openAssignForm();
      await pick(ADOPTED.drill_id);

      const before = sent.length;
      await click(toggle('assign-picked-instructions'));
      await screen.findByRole('article', { name: 'Seeded jab return' });
      await click(screen.getByRole('button', { name: 'Assign drill' }));

      // The one write since the preview opened is the assignment the coach
      // asked for, and its body is the W-D3 body to the key: toEqual, so no
      // drill wording and no reference pointer rode along with it.
      const sinceOpened = writes(sent.slice(before));
      expect(sinceOpened.map((request) => [request.method, request.path])).toEqual([
        ['POST', '/api/pilot/progression/assignments'],
      ]);
      expect(sinceOpened[0].body).toEqual({
        gap_id: 'gap-1',
        athlete_id: 'athlete-001',
        drill_id: 'drill-jab-return',
        drill_difficulty: 'intermediate',
      });

      // The preview belonged to the form, and goes with it.
      expect(screen.queryByRole('article', { name: 'Seeded jab return' })).toBeNull();
    });
  });

  describe('after assigning: each assigned drill', () => {
    test('with a drill behind it opens the instruction its assignment links to, read by the assignment id', async () => {
      const sent: Sent[] = [];
      await openBoard(sent);

      const before = sent.length;
      await click(screen.getByRole('button', { name: 'View instructions: Jab return' }));

      const article = await screen.findByRole('article', { name: 'Seeded jab return' });
      expect(within(fullForm(article)).getByRole('region', { name: 'Safety' }).textContent).toContain(
        'Stop when the hand stops coming home.',
      );

      // The page asks by the assignment and nothing else. It does not resolve
      // the drill's pointer itself: which version the work was issued against
      // is the server's answer, so there is no client lookup that could land
      // on a newer version instead.
      expect(sent.slice(before).map((request) => [request.method, request.path])).toEqual([
        ['GET', '/api/pilot/progression/drill-instruction?assignment_id=assign-linked'],
      ]);

      const opener = toggle('assignment-instructions-assign-linked');
      expect(opener.getAttribute('aria-expanded')).toBe('true');
      expect(opener.getAttribute('aria-label')).toBe('Hide instructions: Jab return');

      // Still the drill the gym runs, and any of the athlete's work opens it
      // too: no note of any kind, in the drill's header or anywhere else.
      expect(screen.queryByText(/This gym has changed this drill/)).toBeNull();
      expect(screen.queryByText(/This gym has retired this drill/)).toBeNull();
      expectNoAthleteNote();
      expectLiveRegionSaysOnlyOpened('Seeded jab return');
    });

    test('with no drill behind it -- a legacy row -- offers nothing to open', async () => {
      await openBoard([]);

      expect(screen.getByText('Shadowbox the cross')).toBeTruthy();
      expect(document.getElementById('assignment-instructions-assign-legacy')).toBeNull();
      expect(screen.queryByRole('button', { name: /instructions: Shadowbox the cross/ })).toBeNull();

      // The list's only instruction control is the linked assignment's.
      expect(screen.getAllByRole('button', { name: /^View instructions: / }).map((button) => button.id)).toEqual([
        'assignment-instructions-assign-linked',
      ]);
    });

    test('the same control hides it again, asks nothing more, and hands focus back', async () => {
      const sent: Sent[] = [];
      await openBoard(sent);
      await click(screen.getByRole('button', { name: 'View instructions: Jab return' }));
      await screen.findByRole('article', { name: 'Seeded jab return' });

      const before = sent.length;
      await click(screen.getByRole('button', { name: 'Hide instructions: Jab return' }));

      expect(screen.queryByRole('article', { name: 'Seeded jab return' })).toBeNull();
      const opener = screen.getByRole('button', { name: 'View instructions: Jab return' });
      expect(opener.getAttribute('aria-expanded')).toBe('false');
      expect(sent.slice(before)).toEqual([]);
      await waitFor(() => expect(document.activeElement).toBe(opener));
    });

    // "Changed" and "retired" are different facts, and the panel must not
    // collapse them: adopting a refinement deactivates the version it replaces,
    // so an inactive operational row alone does not mean the gym stopped
    // running the drill. The server says which (operational_lifecycle); the
    // panel says it in words, in the drill's own header.
    //
    // Retired with no active successor is also the case where the athlete's
    // Learn read (promoted-and-live) no longer finds the reference, but the
    // open-work read still does (OD-2026-09-19-002), so the fixture carries
    // the answer the server gives for it: athlete_access 'open_work_only'.
    test('work issued against a drill the gym has since retired opens at the version it was issued against, and says so', async () => {
      const RETIRED: AssignmentInstructionResponse = {
        assignment_id: LINKED.assignment_id,
        assigned_by: 'Coach Danielle',
        state: 'available',
        audience: 'coach',
        drill: { ...REFERENCE, superseded_at: '2026-09-18T00:00:00.000Z' },
        operational_lifecycle: 'retired',
        athlete_access: 'open_work_only',
        gym_cues: null,
      };
      await openBoard([], { instruction: () => ok(RETIRED) });

      await click(screen.getByRole('button', { name: 'View instructions: Jab return' }));

      const article = await screen.findByRole('article', { name: 'Seeded jab return' });
      const retired = headerNote(article, RETIRED_NOTE);
      const athlete = headerNote(article, ATHLETE_OPEN_WORK_ONLY_NOTE);
      // Where the drill stands first, then which of the athlete's work still
      // opens it.
      expect(retired.compareDocumentPosition(athlete) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // One athlete note, and it is the open-work one: a retired drill is not a
      // withdrawn reference, and the coach must not be told no work opens it.
      expect(screen.getAllByText(ANY_ATHLETE_NOTE)).toEqual([athlete]);
      expect(screen.queryByText(ATHLETE_WITHDRAWN_NOTE)).toBeNull();
      // Open work keeps the drill, so the athlete line is information, not a
      // restriction: it is not in the restricted ink the retirement is.
      expect(retired.className).toContain(RESTRICTED_INK);
      expect(athlete.className).not.toContain(RESTRICTED_INK);
      expect(screen.queryByText(/This gym has changed this drill/)).toBeNull();
      // The version shown is the one the server named, labelled as superseded
      // -- not quietly swapped for whatever is current.
      expect(within(article).getByText(/Superseded by a newer version\./)).toBeTruthy();
      expectLiveRegionSaysOnlyOpened('Seeded jab return');
    });

    // A refinement carries the reference pointer forward to an active
    // successor, so the athlete's Learn read still finds it and any work opens
    // it: nothing to say about the athlete.
    test('work issued against a drill the gym has since changed says it changed, not that it was retired', async () => {
      const CHANGED: AssignmentInstructionResponse = {
        assignment_id: LINKED.assignment_id,
        assigned_by: 'Coach Danielle',
        state: 'available',
        audience: 'coach',
        drill: REFERENCE,
        operational_lifecycle: 'changed',
        athlete_access: 'all_work',
        gym_cues: null,
      };
      await openBoard([], { instruction: () => ok(CHANGED) });

      await click(screen.getByRole('button', { name: 'View instructions: Jab return' }));

      const article = await screen.findByRole('article', { name: 'Seeded jab return' });
      headerNote(article, CHANGED_NOTE);
      expect(screen.queryByText(/This gym has retired this drill/)).toBeNull();
      expectNoAthleteNote();
      expectLiveRegionSaysOnlyOpened('Seeded jab return');
    });

    // The coach read has no active filter, so a coach can still read a
    // reference the library has withdrawn -- and the athlete cannot, from any
    // work: both athlete reads keep the active term, and OD-2026-09-19-002's
    // open-work exception does not reach a withdrawn reference. The operational
    // drill is still the one the gym runs, so this note is the only one: a
    // coach reading it should not send the athlete to go and read it.
    test('work whose instructions the athlete can no longer open from any work says so, even while the drill is still current', async () => {
      const WITHDRAWN: AssignmentInstructionResponse = {
        ...LINKED_INSTRUCTION,
        drill: { ...REFERENCE, active: false },
        operational_lifecycle: 'current',
        athlete_access: 'none',
        gym_cues: null,
      };
      await openBoard([], { instruction: () => ok(WITHDRAWN) });

      await click(screen.getByRole('button', { name: 'View instructions: Jab return' }));

      const article = await screen.findByRole('article', { name: 'Seeded jab return' });
      const note = headerNote(article, ATHLETE_WITHDRAWN_NOTE);
      // Plain text in the header, not a second alert channel -- but in the
      // restricted ink: no work of the athlete's opens it.
      expect(note.getAttribute('role')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(note.className).toContain(RESTRICTED_INK);
      // One athlete note, and it is not the open-work one: a withdrawn
      // reference is withheld from open work too.
      expect(screen.getAllByText(ANY_ATHLETE_NOTE)).toEqual([note]);
      expect(screen.queryByText(ATHLETE_OPEN_WORK_ONLY_NOTE)).toBeNull();
      expect(screen.queryByText(/This gym has (changed|retired) this drill/)).toBeNull();
      expect(within(article).getByText(/Retracted\./)).toBeTruthy();
      // The full drill still opens for the coach: the note qualifies it, it
      // does not replace it.
      expect(within(fullForm(article)).getByRole('region', { name: 'Safety' }).textContent).toContain(
        'Stop when the hand stops coming home.',
      );
      expectLiveRegionSaysOnlyOpened('Seeded jab return');
    });

    // Retired AND withdrawn: the withdrawal is the stronger fact for the
    // athlete, so the server answers 'none' and the open-work exception is not
    // offered. Both notes are said, the drill's standing first.
    test('work on a retired drill whose reference was also withdrawn says both, and that no work opens it', async () => {
      const RETIRED_AND_WITHDRAWN: AssignmentInstructionResponse = {
        ...LINKED_INSTRUCTION,
        drill: { ...REFERENCE, active: false },
        operational_lifecycle: 'retired',
        athlete_access: 'none',
        gym_cues: null,
      };
      await openBoard([], { instruction: () => ok(RETIRED_AND_WITHDRAWN) });

      await click(screen.getByRole('button', { name: 'View instructions: Jab return' }));

      const article = await screen.findByRole('article', { name: 'Seeded jab return' });
      const retired = headerNote(article, RETIRED_NOTE);
      const athlete = headerNote(article, ATHLETE_WITHDRAWN_NOTE);
      expect(retired.compareDocumentPosition(athlete) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getAllByText(ANY_ATHLETE_NOTE)).toEqual([athlete]);
      expect(screen.queryByText(ATHLETE_OPEN_WORK_ONLY_NOTE)).toBeNull();
      expectLiveRegionSaysOnlyOpened('Seeded jab return');
    });

    // The negative checks above lean on ANY_ATHLETE_NOTE. Held to both texts
    // here, so a check that finds no athlete note is finding neither of them.
    test('the any-athlete-note pattern matches both athlete notes the panel can write', () => {
      expect(ATHLETE_OPEN_WORK_ONLY_NOTE).toMatch(ANY_ATHLETE_NOTE);
      expect(ATHLETE_WITHDRAWN_NOTE).toMatch(ANY_ATHLETE_NOTE);
    });

    // The assigned-list twin of the slow-pick test: two drills that can both
    // render, the first read held, the second answering first.
    test('a slow answer for one assigned drill never lands under another opened after it', async () => {
      const jab = heldAnswer(LINKED_INSTRUCTION);
      await openBoard([], {
        assignments: [LINKED, LINKED_HOOK],
        instruction: (path) => {
          if (path.endsWith(`?assignment_id=${LINKED.assignment_id}`)) return jab.answer;
          return path.endsWith(`?assignment_id=${LINKED_HOOK.assignment_id}`) ? ok(HOOK_INSTRUCTION) : refused(404);
        },
      });
      const jabShown = watchScreenFor('Seeded jab return');

      await click(screen.getByRole('button', { name: 'View instructions: Jab return' }));
      expect(screen.getByText('Loading the drill…')).toBeTruthy();

      await click(screen.getByRole('button', { name: 'View instructions: Lead hook check' }));
      await screen.findByRole('article', { name: 'Seeded lead hook' });

      await jab.release();

      const hook = screen.getByRole('article', { name: 'Seeded lead hook' });
      expect(within(fullForm(hook)).getByRole('region', { name: 'Safety' }).textContent).toContain(
        'Stop when the elbow drops below the fist.',
      );
      expect(screen.getAllByRole('article')).toHaveLength(1);
      expect(toggle('assignment-instructions-assign-linked').getAttribute('aria-expanded')).toBe('false');
      expect(toggle('assignment-instructions-assign-hook').getAttribute('aria-expanded')).toBe('true');
      expect(jabShown()).toBe(false);
    });

    test("an assigned drill the gym wrote itself opens to the gym's-own-wording note, not an empty panel", async () => {
      const GYM_ASSIGNMENT: DrillAssignment = {
        ...ASSIGNMENT_BASE,
        assignment_id: 'assign-gym',
        drill_id: GYM_WRITTEN.drill_id,
        drill_name: 'Rear-foot pivot',
        drill_description: 'Heel up before the cross lands.',
        drill_display_name: 'Rear-foot pivot',
        drill_display_description: 'Heel up before the cross lands.',
      };
      const GYM_WRITTEN_INSTRUCTION: AssignmentInstructionResponse = {
        assignment_id: GYM_ASSIGNMENT.assignment_id,
        assigned_by: 'Coach Danielle',
        state: 'gym_written',
        gym_cues: null,
      };
      await openBoard([], {
        assignments: [GYM_ASSIGNMENT],
        instruction: (path) =>
          path.endsWith('?assignment_id=assign-gym') ? ok(GYM_WRITTEN_INSTRUCTION) : refused(404),
      });

      await click(screen.getByRole('button', { name: 'View instructions: Rear-foot pivot' }));

      const note = await screen.findByText(/This drill was written by this gym, so there are no reference instructions/);
      expect(liveRegionOf(note)).not.toBeNull();
      expect(screen.queryByRole('article')).toBeNull();
    });
  });

  // A drill opened for one athlete's work belongs to that athlete's screen.
  // Moving to another athlete closes it -- and cancels its read if it is still
  // in flight -- so it cannot come back expanded, unasked, when the coach
  // returns, nor land late over a list it no longer belongs to. The page has
  // two ways to move: the roster select, and the free-text id it falls back to
  // when there is no roster. Both go through the same handler, and both are
  // held here.
  describe('moving to another athlete', () => {
    const ROSTER: RosterRow[] = [
      { athlete_id: 'athlete-001', full_name: 'Rosa Delgado' },
      { athlete_id: 'athlete-002', full_name: 'Tomas Reyes' },
    ];

    // The same label names the select and the free-text input.
    async function chooseAthlete(athleteId: string) {
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Select Athlete'), { target: { value: athleteId } });
      });
    }

    async function awayAndBackWithAReadInFlight(roster: RosterRow[]) {
      let signal: AbortSignal | null | undefined;
      const jab = heldAnswer(LINKED_INSTRUCTION);
      global.fetch = journeyFetch([], {
        roster,
        instruction: (_path, init) => {
          signal = init?.signal;
          return jab.answer;
        },
      }) as unknown as typeof fetch;

      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      const athleteControl = screen.getByLabelText('Select Athlete');
      expect(athleteControl.tagName).toBe(roster.length > 0 ? 'SELECT' : 'INPUT');

      await chooseAthlete('athlete-001');
      await screen.findByRole('heading', { name: 'Assigned Drills (2)' });
      const jabShown = watchScreenFor('Seeded jab return');
      await click(toggle('assignment-instructions-assign-linked'));
      expect(screen.getByText('Loading the drill…')).toBeTruthy();
      expect(signal?.aborted).toBe(false);

      await chooseAthlete('athlete-002');
      await screen.findByRole('heading', { name: 'Assigned Drills (0)' });
      expect(signal?.aborted).toBe(true);

      await chooseAthlete('athlete-001');
      await screen.findByRole('heading', { name: 'Assigned Drills (2)' });
      const opener = toggle('assignment-instructions-assign-linked');
      expect(opener.getAttribute('aria-expanded')).toBe('false');
      expect(opener.getAttribute('aria-label')).toBe('View instructions: Jab return');
      expect(screen.queryByText('Loading the drill…')).toBeNull();

      // The abandoned read answers now, and has nowhere to land.
      await jab.release();
      expect(toggle('assignment-instructions-assign-linked').getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByRole('article')).toBeNull();
      expect(jabShown()).toBe(false);
    }

    test('by the roster select closes an open drill and cancels its read', async () => {
      await awayAndBackWithAReadInFlight(ROSTER);
    });

    test('by the free-text athlete id closes an open drill and cancels its read', async () => {
      await awayAndBackWithAReadInFlight([]);
    });
  });

  describe('a read that fails', () => {
    test('from an assigned drill says the instructions did not load, not that there are none', async () => {
      const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
      await openBoard([], { instruction: () => refused(503) });

      await click(screen.getByRole('button', { name: 'View instructions: Jab return' }));

      const failure = await screen.findByText(
        /The drill's instructions did not load\. This is a failure to load, not a missing drill/,
      );
      // Said in the panel's one polite live region, and with no role of its
      // own: a second live region would announce it twice, and this is not the
      // failed write the page's alert channel is kept for.
      expect(liveRegionOf(failure)).not.toBeNull();
      expect(failure.getAttribute('role')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('article', { name: 'Seeded jab return' })).toBeNull();
      expect(screen.queryByText(/not in this gym's library/)).toBeNull();
      expect(screen.queryByText(/written by this gym/)).toBeNull();
      // Logged for whoever debugs it; the status code is not what the coach reads.
      expect(logged).toHaveBeenCalledWith(expect.objectContaining({ event: 'drill-instruction-load-failed' }));
      expect(document.body.textContent).not.toMatch(/\b503\b/);
    });

    test('from the picked drill says the same thing', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      await openBoard([], { reference: () => refused(503) });
      await openAssignForm();
      await pick(ADOPTED.drill_id);

      await click(toggle('assign-picked-instructions'));

      const failure = await screen.findByText(/The drill's instructions did not load/);
      expect(liveRegionOf(failure)).not.toBeNull();
      expect(failure.getAttribute('role')).toBeNull();
      expect(screen.queryByRole('article', { name: 'Seeded jab return' })).toBeNull();
    });

    test('is told apart from a reference the library does not hold', async () => {
      await openBoard([], { reference: () => refused(404) });
      await openAssignForm();
      await pick(ADOPTED.drill_id);

      await click(toggle('assign-picked-instructions'));

      const note = await screen.findByText("This drill's reference instructions are not in this gym's library.");
      expect(liveRegionOf(note)).not.toBeNull();
      expect(screen.queryByText(/did not load/)).toBeNull();
    });
  });

  test('no preview action, in either place, sends anything but a GET', async () => {
    const sent: Sent[] = [];
    await openBoard(sent);
    const before = sent.length;

    // Every instruction control, opened and closed, and one open handed
    // straight to the other.
    await click(screen.getByRole('button', { name: 'View instructions: Jab return' }));
    await screen.findByRole('article', { name: 'Seeded jab return' });
    await click(screen.getByRole('button', { name: 'Hide instructions: Jab return' }));

    await openAssignForm();
    await pick(GYM_WRITTEN.drill_id);
    await pick(ADOPTED.drill_id);
    await click(toggle('assign-picked-instructions'));
    await screen.findByRole('article', { name: 'Seeded jab return' });
    await click(toggle('assignment-instructions-assign-linked'));
    await screen.findByRole('article', { name: 'Seeded jab return' });
    // One drill open at a time: opening the assignment's closed the preview.
    expect(toggle('assignment-instructions-assign-linked').getAttribute('aria-expanded')).toBe('true');
    expect(toggle('assign-picked-instructions').getAttribute('aria-expanded')).toBe('false');
    await click(toggle('assignment-instructions-assign-linked'));

    const previewed = sent.slice(before);
    expect(writes(previewed)).toEqual([]);
    // And what was sent was the instruction reads and nothing else.
    expect(previewed.map((request) => [request.method, request.path])).toEqual([
      ['GET', '/api/pilot/progression/drill-instruction?assignment_id=assign-linked'],
      // Opening the assign form reads the drills again (U-02).
      ['GET', '/api/pilot/drills'],
      ['GET', '/api/pilot/drill-library?drill_id=reference-jab-v1'],
      ['GET', '/api/pilot/progression/drill-instruction?assignment_id=assign-linked'],
    ]);
  });
});

// A-FIN-06, owner decisions 2026-09-22. A coach can cancel work that is still
// open -- 'assigned' or 'in progress' -- and nothing else: no edit, no delete,
// no undo or reopen. The first press only asks; backing out sends nothing; a
// failed cancel leaves the card exactly as the server last described it; and
// the cancelled state on screen is always the server's answer to a re-read,
// never the page's own guess.
describe('A-FIN-06: a coach cancels open assigned work', () => {
  // Typed against the producers, for the reason the fixtures above are: a
  // hand-written mock free to invent a key is a mock that can agree with a bug.
  // No drill_id, so no instruction toggle shares the cards with the controls
  // under test.
  const BASE: Omit<
    DrillAssignment,
    'assignment_id' | 'drill_name' | 'drill_display_name' | 'status' | 'completion_percentage'
  > = {
    gap_id: 'gap-1',
    athlete_id: 'athlete-001',
    drill_id: null,
    drill_description: 'Three rounds.',
    drill_display_description: 'Three rounds.',
    drill_category: null,
    drill_cues: null,
    drill_difficulty: 'intermediate',
    rep_count: null,
    duration_minutes: null,
    frequency_per_week: 3,
    due_date: null,
    assigned_by_account_id: 'acct-coach-1',
    assigned_at: '2026-09-18T12:00:00.000Z',
    created_at: '2026-09-18T12:00:00.000Z',
    is_recovery: false,
    is_life_skill: false,
  };

  const work = (
    assignmentId: string,
    name: string,
    status: DrillAssignment['status'],
    completionPercentage = 0,
  ): DrillAssignment => ({
    ...BASE,
    assignment_id: assignmentId,
    drill_name: name,
    drill_display_name: name,
    status,
    completion_percentage: completionPercentage,
  });

  const ASSIGNED = work('assign-open', 'Jab return', 'assigned');
  const IN_PROGRESS = work('assign-going', 'Lead hook check', 'in_progress', 33);
  const COMPLETED = work('assign-done', 'Rear-foot pivot', 'completed', 100);
  const INCOMPLETE = work('assign-lapsed', 'Shadowbox the cross', 'incomplete', 50);
  const CANCELLED = work('assign-dropped', 'Slip line', 'cancelled');
  const EVERY_STATUS = [ASSIGNED, IN_PROGRESS, COMPLETED, INCOMPLETE, CANCELLED];

  // A log the athlete made before the work was cancelled: its history.
  const LOGGED: AssignmentCompletion = {
    completion_id: 'c-1',
    assignment_id: IN_PROGRESS.assignment_id,
    completed_at: '2026-09-20T15:00:00.000Z',
    reps_completed: 12,
    notes: 'Kept the elbow level',
    verification_status: 'pending',
    verified_at: null,
  };

  const CANCEL_PATH = '/api/pilot/progression/assignments/cancel';

  interface Sent {
    path: string;
    method: string;
    body: unknown;
  }

  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
  const failed = (status: number, body: unknown) => ({ ok: false, status, json: async () => body }) as Response;

  type CancelBody = { assignment_id: string; athlete_id: string };
  type CancelAnswer = (body: CancelBody) => Response | Promise<Response>;

  /**
   * A small stand-in for the server: it holds the assignment rows, answers
   * the list read from them, and by default cancels by changing the row it
   * holds -- so what the page shows after a cancel is what the next read
   * returned, not anything the page decided. Every request is recorded.
   */
  function gymServer(sent: Sent[], options: { assignments: DrillAssignment[]; cancel?: CancelAnswer }) {
    const server = { rows: options.assignments.map((row) => ({ ...row })) };
    const cancelRow = (assignmentId: string) => {
      server.rows = server.rows.map((row) =>
        row.assignment_id === assignmentId ? { ...row, status: 'cancelled' as const } : row,
      );
    };
    const cancel: CancelAnswer =
      options.cancel ??
      ((body) => {
        cancelRow(body.assignment_id);
        return ok({
          assignment: server.rows.find((row) => row.assignment_id === body.assignment_id),
          already_cancelled: false,
        });
      });

    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const path = url.slice(url.indexOf('/api/'));
      const method = (init?.method ?? 'GET').toUpperCase();
      const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ path, method, body });

      if (path === CANCEL_PATH && method === 'POST') return cancel(body as CancelBody);
      if (path.startsWith('/api/pilot/progression/assignments?')) {
        return ok({ items: server.rows.filter((row) => path.endsWith(`?athlete_id=${row.athlete_id}`)) });
      }
      if (path.startsWith('/api/pilot/progression/completions?')) {
        return ok({ items: path.endsWith(`?assignment_id=${LOGGED.assignment_id}`) ? [LOGGED] : [] });
      }
      if (path.includes('/progression/gaps')) return ok({ items: [GAP] });
      if (path.includes('/api/pilot/training-holds')) return ok({ ok: true, holds: [] });
      if (path.includes('/rabbit-holes/get')) return ok({ ok: true, rabbit_holes: [] });
      return ok({ items: [] });
    });
    return { fetchMock, cancelRow };
  }

  async function openBoard(sent: Sent[], options: { assignments: DrillAssignment[]; cancel?: CancelAnswer }) {
    const { fetchMock, cancelRow } = gymServer(sent, options);
    await renderWithAthlete(fetchMock);
    await screen.findByRole('heading', { name: `Assigned Drills (${options.assignments.length})` });
    return { cancelRow };
  }

  async function click(element: HTMLElement) {
    await act(async () => {
      fireEvent.click(element);
    });
  }

  const nextFrame = () =>
    act(async () => {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    });

  /** The card an assignment renders in, found from its name. */
  function cardOf(name: string): HTMLElement {
    const card = screen.getByText(name).closest('.mat-leather, .bag');
    if (!(card instanceof HTMLElement)) throw new Error(`no card for ${name}`);
    return card;
  }

  const question = (name: string) => screen.getByRole('group', { name: `Cancel ${name}?` });

  async function askToCancel(name: string) {
    await click(screen.getByRole('button', { name: `Cancel assignment: ${name}` }));
    return question(name);
  }

  async function confirmCancel(name: string) {
    await click(within(question(name)).getByRole('button', { name: 'Yes, cancel assignment' }));
  }

  async function selectAthlete(id: string) {
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: id } });
    });
  }

  /**
   * Every write the page sent. The rabbit-hole reads are POSTs by transport
   * but read-only by contract (they fetch lessons for the gap cards), so they
   * are not writes.
   */
  const writes = (sent: Sent[]) =>
    sent.filter(
      (request) =>
        request.method !== 'GET' &&
        !request.path.includes('/rabbit-holes/get') &&
        !request.path.includes('/api/pilot/auth/session'),
    );

  const listReads = (sent: Sent[]) =>
    sent.filter((request) => request.method === 'GET' && request.path.startsWith('/api/pilot/progression/assignments?'));

  test('WATCHED-1: "Log what I watched" saves one verified log in one request, only on open work', async () => {
    const sent: Sent[] = [];
    await openBoard(sent, { assignments: EVERY_STATUS });

    const offered = screen.getAllByRole('button', { name: /^Log what I watched: / });
    expect(offered.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Log what I watched: Jab return',
      'Log what I watched: Lead hook check',
    ]);

    await click(offered[0]);
    fireEvent.change(screen.getByLabelText('Reps (optional)'), { target: { value: '30' } });
    await click(screen.getByRole('button', { name: 'Save as verified' }));

    const posts = writes(sent).filter((r) => r.path === '/api/pilot/progression/completions');
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toMatchObject({
      assignment_id: 'assign-open',
      athlete_id: 'athlete-001',
      reps_completed: 30,
      verify: true,
      verified: true,
    });
  });

  test('WATCHED-1: the button is not drawn on the coach\'s own athlete record', async () => {
    const sent: Sent[] = [];
    const { fetchMock } = gymServer(sent, { assignments: [ASSIGNED] });
    const withSession = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/api/pilot/auth/session') ? ok({ athlete_id: 'athlete-001' }) : fetchMock(input, init),
    );
    await renderWithAthlete(withSession);
    await screen.findByRole('heading', { name: 'Assigned Drills (1)' });
    expect(screen.queryByRole('button', { name: /^Log what I watched: / })).toBeNull();
  });

  test('WATCHED-1: reps that are not a whole number are refused on screen, nothing is sent', async () => {
    const sent: Sent[] = [];
    await openBoard(sent, { assignments: [ASSIGNED] });
    await click(screen.getByRole('button', { name: 'Log what I watched: Jab return' }));
    fireEvent.change(screen.getByLabelText('Reps (optional)'), { target: { value: '2.5' } });
    await click(screen.getByRole('button', { name: 'Save as verified' }));
    expect(screen.getByRole('alert').textContent).toMatch(/whole number/);
    expect(writes(sent)).toHaveLength(0);
  });

  test('WATCHED-1: a save whose first answer was lost closes the form, re-reads the list and says the later changes were not saved', async () => {
    const sent: Sent[] = [];
    const { fetchMock } = gymServer(sent, { assignments: [ASSIGNED] });
    const reused = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/api/pilot/progression/completions') && init?.method === 'POST'
        ? failed(409, { error: 'That save was already made.', code: 'COMPLETION_KEY_REUSED' })
        : fetchMock(input, init),
    );
    await renderWithAthlete(reused);
    await screen.findByRole('heading', { name: 'Assigned Drills (1)' });
    await click(screen.getByRole('button', { name: 'Log what I watched: Jab return' }));
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'later note' } });
    const readsBefore = listReads(sent).length;
    await click(screen.getByRole('button', { name: 'Save as verified' }));
    expect(screen.queryByTestId('watched-form')).toBeNull();
    expect((await screen.findByTestId('watched-saved-earlier')).textContent).toBe(
      'This was already saved the first time. Changes you made after that were not saved.',
    );
    expect(listReads(sent).length).toBeGreaterThan(readsBefore);
    // Opening the form again clears the line.
    await click(screen.getByRole('button', { name: 'Log what I watched: Jab return' }));
    expect(screen.queryByTestId('watched-saved-earlier')).toBeNull();
  });

  test('WATCHED-1: a refused save says why and leaves the form open', async () => {
    const sent: Sent[] = [];
    const { fetchMock } = gymServer(sent, { assignments: [ASSIGNED] });
    const refusing = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/api/pilot/progression/completions') && init?.method === 'POST'
        ? failed(403, { error: 'Another coach needs to verify your own training.' })
        : fetchMock(input, init),
    );
    await renderWithAthlete(refusing);
    await screen.findByRole('heading', { name: 'Assigned Drills (1)' });
    await click(screen.getByRole('button', { name: 'Log what I watched: Jab return' }));
    await click(screen.getByRole('button', { name: 'Save as verified' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Another coach needs to verify your own training/);
    expect(screen.getByTestId('watched-form')).toBeTruthy();
  });

  test('only open work offers "Cancel assignment"; closed and cancelled work offer nothing', async () => {
    await openBoard([], { assignments: EVERY_STATUS });

    const offered = screen.getAllByRole('button', { name: /^Cancel assignment: / });
    expect(offered.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Cancel assignment: Jab return',
      'Cancel assignment: Lead hook check',
    ]);
    // The words on the button are the words the spec names.
    expect(offered.map((button) => button.textContent)).toEqual(['Cancel assignment', 'Cancel assignment']);

    for (const name of ['Rear-foot pivot', 'Shadowbox the cross', 'Slip line']) {
      expect(within(cardOf(name)).queryByRole('button', { name: /cancel/i })).toBeNull();
    }
    // Work the server reports as cancelled says so in words, not only in the
    // raw status.
    expect(within(cardOf('Slip line')).getByText(/^Cancelled\. The athlete is no longer expected to do this work/)).toBeTruthy();
    expect(within(cardOf('Rear-foot pivot')).queryByText(/^Cancelled\./)).toBeNull();
  });

  // F-072: the row said "% complete · in_progress" and dropped the due date
  // and times a week the coach had just set; statuses read as stored codes.
  test('an assigned drill shows its due date and times a week, and every status in words', async () => {
    const dated: DrillAssignment = { ...IN_PROGRESS, due_date: '2026-10-20', frequency_per_week: 2 };
    await openBoard([], { assignments: [dated] });

    const card = cardOf('Lead hook check');
    expect(within(card).getByText('33% complete · In progress')).toBeTruthy();
    expect(within(card).getByText('Due October 20, 2026 · 2 times a week')).toBeTruthy();
    // The athlete's logged completion is waiting on a coach, said in words.
    expect(await within(card).findByText('Waiting for a coach')).toBeTruthy();
    // The gap's status is words too.
    expect(screen.getByText('Noted')).toBeTruthy();
    for (const code of ['in_progress', 'pending', 'identified', '2026-10-20']) {
      expect({ code, shown: (document.body.textContent ?? '').includes(code) }).toEqual({ code, shown: false });
    }
  });

  test('one time a week reads "once a week", and nothing is said when the coach set neither', async () => {
    const once: DrillAssignment = { ...ASSIGNED, frequency_per_week: 1 };
    const neither: DrillAssignment = { ...work('assign-plain', 'Slip line', 'assigned'), frequency_per_week: null };
    await openBoard([], { assignments: [once, neither] });

    expect(within(cardOf('Jab return')).getByText('once a week')).toBeTruthy();
    expect(within(cardOf('Slip line')).queryByText(/a week|^Due /)).toBeNull();
  });

  test('the first press only asks, and says the athlete is released and the history stays', async () => {
    const sent: Sent[] = [];
    await openBoard(sent, { assignments: [ASSIGNED] });
    const before = sent.length;

    const asked = await askToCancel('Jab return');

    expect(within(asked).getByText(/The athlete will no longer be expected to do this work\./)).toBeTruthy();
    expect(
      within(asked).getByText(/Its history stays: completions already logged are kept, and nothing is deleted\./),
    ).toBeTruthy();
    // Asking is not acting: nothing at all was sent.
    expect(sent.slice(before)).toEqual([]);
    // Focus lands on the safe answer.
    await nextFrame();
    expect(document.activeElement).toBe(within(asked).getByRole('button', { name: 'Keep assignment' }));
  });

  test('backing out of the question sends nothing, leaves the work as it was, and hands focus back', async () => {
    const sent: Sent[] = [];
    await openBoard(sent, { assignments: [ASSIGNED] });
    const before = sent.length;

    const asked = await askToCancel('Jab return');
    await click(within(asked).getByRole('button', { name: 'Keep assignment' }));

    expect(screen.queryByRole('group', { name: 'Cancel Jab return?' })).toBeNull();
    expect(sent.slice(before)).toEqual([]);
    expect(within(cardOf('Jab return')).getByText('0% complete · Assigned')).toBeTruthy();
    await nextFrame();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel assignment: Jab return' }));
  });

  test('confirming sends one cancel for that assignment and athlete, re-reads the list, and shows what the server now says', async () => {
    const sent: Sent[] = [];
    await openBoard(sent, { assignments: [ASSIGNED, IN_PROGRESS] });
    await askToCancel('Lead hook check');
    const before = sent.length;

    await confirmCancel('Lead hook check');

    await waitFor(() =>
      expect(within(cardOf('Lead hook check')).getByText('33% complete · Cancelled')).toBeTruthy(),
    );
    const since = sent.slice(before);
    expect(writes(since)).toEqual([
      { path: CANCEL_PATH, method: 'POST', body: { assignment_id: 'assign-going', athlete_id: 'athlete-001' } },
    ]);
    // The list was read again AFTER the write, and that read is what the card
    // now shows.
    const postAt = since.findIndex((request) => request.path === CANCEL_PATH);
    expect(listReads(since.slice(postAt + 1))).toHaveLength(1);

    const card = cardOf('Lead hook check');
    expect(within(card).getByText(/^Cancelled\. The athlete is no longer expected to do this work/)).toBeTruthy();
    expect(within(card).queryByRole('button', { name: /Cancel assignment/ })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Cancel Lead hook check?' })).toBeNull();
    // Its history stays on the card, and a pending log can still be reviewed:
    // verify and dispute are untouched by the cancel.
    expect(within(card).getByText('Kept the elbow level')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Verify' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Dispute' })).toBeTruthy();
    // The other open work is left alone.
    expect(within(cardOf('Jab return')).getByText('0% complete · Assigned')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel assignment: Jab return' })).toBeTruthy();
    // And the result is said, in the section's polite live region.
    const notice = screen.getByText(/^Lead hook check is cancelled\./);
    expect(notice.closest('[role="status"][aria-live="polite"]')).not.toBeNull();
  });

  test("the cancelled state on screen is the server's re-read, never the page's own guess", async () => {
    // The cancel answers success but the next list read still says the work
    // is in progress. The page shows what the read says: it does not paint
    // "cancelled" on the strength of its own request.
    const sent: Sent[] = [];
    await openBoard(sent, { assignments: [IN_PROGRESS], cancel: () => ok({}) });
    await askToCancel('Lead hook check');
    const readsBefore = listReads(sent).length;

    await confirmCancel('Lead hook check');

    await waitFor(() => expect(listReads(sent).length).toBe(readsBefore + 1));
    expect(within(cardOf('Lead hook check')).getByText('33% complete · In progress')).toBeTruthy();
    expect(within(cardOf('Lead hook check')).queryByText(/^Cancelled\./)).toBeNull();
  });

  describe('a cancel that fails', () => {
    // A 5xx or a request that never came back: the page cannot know which side
    // of the server's write it failed on, so the sentence says exactly that.
    const UNCONFIRMED =
      'The cancel could not be confirmed, so it may or may not have gone through. The work is shown as it was before you asked. Reload this athlete to see where it stands before trying again.';

    test.each<[string, CancelAnswer, string]>([
      ['on the server', () => failed(500, { error: 'Internal server error' }), UNCONFIRMED],
      ['at a gateway in front of the server', () => failed(502, { error: 'Bad gateway' }), UNCONFIRMED],
      [
        'on the network',
        () => {
          throw new TypeError('Failed to fetch');
        },
        UNCONFIRMED,
      ],
      [
        'because the work closed first',
        () =>
          failed(409, {
            error: 'This work is already completed, so it cannot be cancelled.',
            code: 'ASSIGNMENT_CLOSED',
          }),
        'This work is already closed, so it can no longer be cancelled. Nothing was cancelled. Reload this athlete to see where it stands.',
      ],
      [
        'because the work is not reachable',
        () => failed(404, { error: 'Not found' }),
        'This work could not be found for this athlete, or your access to their work has ended. Nothing was cancelled.',
      ],
    ])('%s leaves the card as it was and says so in plain words', async (_label, cancel, message) => {
      const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
      const sent: Sent[] = [];
      await openBoard(sent, { assignments: [ASSIGNED], cancel });
      await askToCancel('Jab return');
      const before = sent.length;

      await confirmCancel('Jab return');

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(message);
      // Said on the card it is about, inside the question, which stays open
      // so the coach can try again or keep the work.
      expect(question('Jab return').contains(alert)).toBe(true);
      expect(within(question('Jab return')).getByRole('button', { name: 'Yes, cancel assignment' })).toBeTruthy();
      // The card still shows what the server last said, and nothing claims a
      // cancel happened.
      expect(within(cardOf('Jab return')).getByText('0% complete · Assigned')).toBeTruthy();
      expect(screen.queryByText(/^Cancelled\./)).toBeNull();
      expect(screen.queryByText(/is cancelled\./)).toBeNull();
      // No re-read: nothing changed that the page knows of.
      expect(listReads(sent.slice(before))).toEqual([]);
      // The status code and the server's words go to the console, not the coach.
      expect(document.body.textContent).not.toMatch(/\b(500|502|409|404)\b/);
      expect(document.body.textContent).not.toContain('Internal server error');
      expect(document.body.textContent).not.toContain('Bad gateway');
      expect(document.body.textContent).not.toContain('Failed to fetch');
      expect(logged).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'assignment-cancel-failed', assignmentId: 'assign-open' }),
      );
    });

    test('an unconfirmed cancel claims neither outcome, and trying again is safe', async () => {
      // The worst case the sentence has to be honest about: the server's
      // update committed, then the answer was lost (a gateway 5xx after the
      // write). The work IS cancelled; the page cannot know it.
      jest.spyOn(console, 'error').mockImplementation(() => {});
      const sent: Sent[] = [];
      // Filled in once the stand-in server exists; the answer below runs later.
      const onServer: { cancelRow?: (assignmentId: string) => void } = {};
      let attempts = 0;
      const { cancelRow } = await openBoard(sent, {
        assignments: [ASSIGNED],
        cancel: (body) => {
          attempts += 1;
          onServer.cancelRow?.(body.assignment_id);
          // The retry meets work that is already cancelled, and the real route
          // answers that with success and nothing written.
          return attempts === 1
            ? failed(502, { error: 'Bad gateway' })
            : ok({ assignment: { ...ASSIGNED, status: 'cancelled' }, already_cancelled: true });
        },
      });
      onServer.cancelRow = cancelRow;
      await askToCancel('Jab return');

      await confirmCancel('Jab return');

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(UNCONFIRMED);
      // It must not say the cancel failed -- here it did not -- nor that it
      // happened: both would be a guess.
      expect(alert.textContent).not.toMatch(/Nothing was cancelled|did not go through|failed/i);
      expect(alert.textContent).not.toMatch(/\bis cancelled\b|\bwas cancelled\b/i);
      expect(within(cardOf('Jab return')).getByText('0% complete · Assigned')).toBeTruthy();

      // Trying again from the same question reaches the same work and ends in
      // what the server now says.
      const before = sent.length;
      await confirmCancel('Jab return');

      await waitFor(() => expect(within(cardOf('Jab return')).getByText('0% complete · Cancelled')).toBeTruthy());
      expect(writes(sent.slice(before))).toEqual([
        { path: CANCEL_PATH, method: 'POST', body: { assignment_id: 'assign-open', athlete_id: 'athlete-001' } },
      ]);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByText(/^Jab return is cancelled\./)).toBeTruthy();
    });
  });

  test('no edit, delete, undo or reopen is offered anywhere, before or after a cancel', async () => {
    await openBoard([], { assignments: EVERY_STATUS });
    const forbidden = /\b(edit|delete|remove|undo|reopen|restore|uncancel)\b/i;
    const offered = () =>
      screen
        .getAllByRole('button')
        .map((button) => `${button.getAttribute('aria-label') ?? ''} ${button.textContent ?? ''}`)
        .filter((label) => forbidden.test(label));

    expect(offered()).toEqual([]);

    await askToCancel('Jab return');
    expect(offered()).toEqual([]);

    await confirmCancel('Jab return');
    await waitFor(() => expect(within(cardOf('Jab return')).getByText('0% complete · Cancelled')).toBeTruthy());
    expect(offered()).toEqual([]);
    // In particular, cancelled work -- the two now on screen -- offers no way back.
    for (const name of ['Jab return', 'Slip line']) {
      expect(within(cardOf(name)).queryAllByRole('button')).toEqual([]);
    }
  });

  test('moving to another athlete closes an open question, and it does not come back', async () => {
    const sent: Sent[] = [];
    await openBoard(sent, { assignments: [ASSIGNED] });
    await askToCancel('Jab return');

    await selectAthlete('athlete-002');
    await screen.findByRole('heading', { name: 'Assigned Drills (0)' });
    await selectAthlete('athlete-001');
    await screen.findByRole('heading', { name: 'Assigned Drills (1)' });

    expect(screen.queryByRole('group', { name: 'Cancel Jab return?' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel assignment: Jab return' })).toBeTruthy();
    expect(writes(sent)).toEqual([]);
  });

  test("a cancel that lands after the coach moved on does not draw the previous athlete's work under the new one", async () => {
    let answerCancel: () => void = () => {};
    let cancelled: (assignmentId: string) => void = () => {};
    const sent: Sent[] = [];
    const board = await openBoard(sent, {
      assignments: [ASSIGNED],
      cancel: (body) =>
        new Promise<Response>((resolve) => {
          answerCancel = () => {
            cancelled(body.assignment_id);
            resolve(ok({ already_cancelled: false }));
          };
        }),
    });
    cancelled = board.cancelRow;
    await askToCancel('Jab return');
    await confirmCancel('Jab return');

    await selectAthlete('athlete-002');
    await screen.findByRole('heading', { name: 'Assigned Drills (0)' });
    const before = sent.length;

    await act(async () => {
      answerCancel();
    });

    // athlete-002's screen stays athlete-002's: no reload of the first
    // athlete's list, and no notice about somebody else's work.
    expect(screen.getByRole('heading', { name: 'Assigned Drills (0)' })).toBeTruthy();
    expect(screen.queryByText('Jab return')).toBeNull();
    expect(screen.queryByText(/is cancelled\./)).toBeNull();
    expect(listReads(sent.slice(before))).toEqual([]);
  });

  // THE REVIEW FINDING THIS ANSWERS. The cancel route admits coach, admin and
  // organization_admin, and so does every read this page makes -- but the
  // surface was gated to ['coach'] and the building map advertised it to a
  // coach alone. An Admin was authorized by the server and had no route to the
  // control through the product: a backend-only permission with no journey.
  //
  // The gate is the entire fix. Nothing on this page branches on role, so
  // these are the coach's own controls, reached by the one role the APIs were
  // already answering -- which is why the journey below is driven through the
  // same helpers every test above uses, and not through a second surface.
  describe('an organization admin reaches the same control', () => {
    /* What /api/pilot/athletes/list hands an ORGANIZATION ADMIN: the org-wide
       row, not the coach's redacted roster row (getAthletesByOrganization
       returns PilotAthlete; getAthletesForCoach returns CoachRosterAthlete).
       Typed against that producer for the reason the fixtures above are --
       a mock free to invent a key is a mock that can agree with a bug. */
    const ORG_ROSTER: Pick<PilotAthlete, 'athlete_id' | 'full_name'>[] = [
      { athlete_id: 'athlete-001', full_name: 'Rosa Delgado' },
    ];

    /** The same stand-in server, answering the roster read an admin gets. */
    async function openBoardAsAdmin(sent: Sent[], assignments: DrillAssignment[]) {
      const { fetchMock } = gymServer(sent, { assignments });
      global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/api/pilot/athletes/list')) return ok({ items: ORG_ROSTER });
        return fetchMock(input, init);
      }) as unknown as typeof fetch;
      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      // A roster that answered replaces the free-text fallback with the picker.
      const picker = await screen.findByRole('combobox', { name: 'Select Athlete' });
      await act(async () => {
        fireEvent.change(picker, { target: { value: 'athlete-001' } });
      });
      await screen.findByRole('heading', { name: `Assigned Drills (${assignments.length})` });
      return picker;
    }

    test('the surface is gated to coach AND admin, so neither is bounced off it', async () => {
      await openBoard([], { assignments: [] });

      // Both, and only both: platform_owner and board are refused by name in
      // assertActorCanAccessAthlete, so advertising them here would be a door
      // onto a page whose every read fails.
      expect(shellGate[shellGate.length - 1]).toEqual(['coach', 'admin']);
    });

    test('an admin picks an athlete off the org roster and cancels open work', async () => {
      const sent: Sent[] = [];
      const picker = await openBoardAsAdmin(sent, [ASSIGNED]);

      // What makes this an ADMIN's journey and not a second coach's: the gate
      // this page hands its shell. Asserted here as well as on its own above,
      // because a page that no longer admits an admin would otherwise carry on
      // passing every step below -- nothing here branches on role, which is
      // the whole reason the gate was the only thing that needed to move.
      expect(shellGate[shellGate.length - 1]).toContain('admin');
      // The selection is a real choice off the admin's own roster read, by
      // name -- not a typed-in id.
      expect(within(picker).getByRole('option', { name: 'Rosa Delgado' })).toBeTruthy();

      await askToCancel('Jab return');
      const before = sent.length;
      await confirmCancel('Jab return');

      await waitFor(() =>
        expect(within(cardOf('Jab return')).getByText('0% complete · Cancelled')).toBeTruthy(),
      );
      // One cancel, for that assignment and that athlete -- the identical
      // request the coach's own confirmation sends.
      expect(writes(sent.slice(before))).toEqual([
        { path: CANCEL_PATH, method: 'POST', body: { assignment_id: 'assign-open', athlete_id: 'athlete-001' } },
      ]);
      expect(screen.getByText(/^Jab return is cancelled\./)).toBeTruthy();
    });
  });
});

describe('a progression read that failed is not an athlete with no gaps or drills', () => {
  test('a refused gaps read says unavailable and never shows "(0)" or "none yet"', async () => {
    const base = mockFetch({});
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/progression/gaps')) {
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }
      return base(input, init);
    });

    await renderWithAthlete(fetchMock);

    expect(await screen.findByTestId('gaps-unreadable')).toBeTruthy();
    expect(screen.getByTestId('assignments-unreadable')).toBeTruthy();
    expect(screen.queryByText('No gaps identified yet.')).toBeNull();
    expect(screen.queryByText('No drills assigned yet.')).toBeNull();
    expect(screen.queryByText('Progression Gaps (0)')).toBeNull();
    expect(screen.queryByText('Assigned Drills (0)')).toBeNull();
  });

  test("a failed read for the next athlete clears the previous athlete's gaps", async () => {
    let fail = false;
    const base = mockFetch({});
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (fail && String(input).includes('/progression/gaps')) {
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }
      return base(input, init);
    });

    await renderWithAthlete(fetchMock);
    await screen.findByText('Rear foot stays flat through the cross.');

    fail = true;
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: 'athlete-002' } });
    });

    expect(await screen.findByTestId('gaps-unreadable')).toBeTruthy();
    expect(screen.queryByText('Rear foot stays flat through the cross.')).toBeNull();
  });
});

// OD-2026-10-06-024 ruling 1, "Warn only, both places": an active training hold
// is shown beside the Assign controls, and after an assignment that went
// through, and blocks nothing. Pinned on the rendered DOM (jsdom), so what is
// proven is that the words are in the document -- not how they look. The look
// has not been checked and needs Jason's signed-in view on staging.
describe('drill assignment warns on an active training hold and does not block', () => {
  const DRILL = {
    drill_id: 'drill-jab-return',
    name: 'Jab return',
    category: 'striking',
    focus: 'Hand home before the next beat.',
    difficulty: 'intermediate',
    active: true,
    reference_drill_id: null,
  };
  const HOLD = {
    scope: 'contact_only',
    reason_category: 'medical',
    athlete_explanation: 'Waiting on a doctor note before contact resumes.',
  };

  interface Posted { path: string; body: unknown }

  function fetchFor(options: {
    holds?: Array<Record<string, unknown>>;
    holdsOk?: boolean;
    assignAnswer?: Record<string, unknown>;
    /** The 201 arrives but its body is not JSON (truncated, proxied). */
    assignBodyUnreadable?: boolean;
    posted: Posted[];
  }) {
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.endsWith('/api/pilot/progression/assignments') && method === 'POST') {
        options.posted.push({ path: url, body: JSON.parse(String(init?.body)) });
        return {
          ok: true,
          status: 201,
          json: async () => {
            if (options.assignBodyUnreadable) throw new SyntaxError('Unexpected end of JSON input');
            return options.assignAnswer ?? { assignment_id: 'asg-1' };
          },
        } as Response;
      }
      if (url.includes('/api/pilot/training-holds')) {
        if (options.holdsOk === false) return { ok: false, status: 500, json: async () => ({}) } as Response;
        return { ok: true, json: async () => ({ ok: true, holds: options.holds ?? [] }) } as Response;
      }
      if (url.includes('/progression/gaps')) return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
      if (url.endsWith('/api/pilot/drills')) return { ok: true, json: async () => ({ items: [DRILL] }) } as Response;
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }

  async function openAssignForm() {
    await screen.findByText('Rear foot stays flat through the cross.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
    });
    await screen.findByLabelText('Drill');
  }

  async function assign() {
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Drill'), { target: { value: DRILL.drill_id } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
    });
  }

  test('with an active hold the notice is also inside the Assign form, with the form unchanged', async () => {
    const posted: Posted[] = [];
    await renderWithAthlete(fetchFor({ holds: [HOLD], posted }));
    await screen.findByText('Active Training Hold');
    await openAssignForm();

    const form = screen.getByLabelText('Drill').closest('div.mat-leather') as HTMLElement;
    expect(within(form).getByText('Active Training Hold')).toBeTruthy();
    expect(within(form).getByText(/Training Hold on CONTACT WORK/)).toBeTruthy();
    expect(within(form).getByText('Waiting on a doctor note before contact resumes.')).toBeTruthy();
    // Nothing blocked, nothing to confirm: the controls are live and unguarded.
    expect((screen.getByLabelText('Drill') as HTMLSelectElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Assign drill' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(/are you sure|confirm assigning/i)).toBeNull();
  });

  test('the assignment goes through, and the answer\'s hold warning is shown after the form closes', async () => {
    const posted: Posted[] = [];
    await renderWithAthlete(fetchFor({ holds: [HOLD], posted, assignAnswer: { assignment_id: 'asg-1', hold_warning: { ...HOLD, hold_id: 'h1', lift_condition_text: '', expires_at: null } } }));
    await screen.findByText('Active Training Hold');
    await openAssignForm();

    await assign();

    expect(posted).toHaveLength(1);
    expect(await screen.findByText(/Drill assigned\. This athlete has an active training hold \(CONTACT WORK\)/)).toBeTruthy();
    expect(screen.getByText(/Assigning was NOT blocked/)).toBeTruthy();
    expect(mockSounds).toEqual(['card']);
  });

  test('a hold the page did not know about is picked up from the assignment answer', async () => {
    const posted: Posted[] = [];
    // The page's own hold read says "none"; the server, reading after the write, says held.
    await renderWithAthlete(fetchFor({ holds: [], posted, assignAnswer: { assignment_id: 'asg-1', hold_warning: { ...HOLD, hold_id: 'h1', lift_condition_text: '', expires_at: null } } }));
    await openAssignForm();
    expect(screen.queryByText('Active Training Hold')).toBeNull();

    await assign();

    expect(await screen.findByText('Active Training Hold')).toBeTruthy();
    expect(screen.getByText(/Assigning was NOT blocked/)).toBeTruthy();
  });

  test('no hold: nothing shows, before or after assigning', async () => {
    const posted: Posted[] = [];
    await renderWithAthlete(fetchFor({ holds: [], posted }));
    await openAssignForm();
    expect(screen.queryByText('Active Training Hold')).toBeNull();

    await assign();

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(screen.queryByText('Active Training Hold')).toBeNull();
    expect(screen.queryByText(/Assigning was NOT blocked/)).toBeNull();
    expect(screen.queryByText(/training hold/i)).toBeNull();
  });

  test('an unreadable hold answer after assigning says it could not be read, not that there is no hold', async () => {
    const posted: Posted[] = [];
    await renderWithAthlete(fetchFor({ holds: [], posted, assignAnswer: { assignment_id: 'asg-1', hold_warning: 'unreadable' } }));
    await openAssignForm();

    await assign();

    expect(await screen.findByText(/whether this athlete is under a training hold could not be read/i)).toBeTruthy();
  });

  test('an assignment answer that is not readable JSON is "unknown", never "no hold"', async () => {
    const posted: Posted[] = [];
    await renderWithAthlete(fetchFor({ holds: [], posted, assignBodyUnreadable: true }));
    await openAssignForm();

    await assign();

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(await screen.findByText(/whether this athlete is under a training hold could not be read/i)).toBeTruthy();
    expect(screen.queryByText('Active Training Hold')).toBeNull();
  });

  test('a hold_warning this screen cannot read is never drawn as a hold, and never as "no hold"', async () => {
    const posted: Posted[] = [];
    await renderWithAthlete(fetchFor({ holds: [], posted, assignAnswer: { assignment_id: 'asg-1', hold_warning: { scope: 'made_up' } } }));
    await openAssignForm();

    await assign();

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(await screen.findByText(/whether this athlete is under a training hold could not be read/i)).toBeTruthy();
    expect(screen.queryByText('Active Training Hold')).toBeNull();
  });

  test("the previous assignment's hold note does not stand beside a new attempt", async () => {
    const posted: Posted[] = [];
    await renderWithAthlete(fetchFor({ holds: [HOLD], posted, assignAnswer: { assignment_id: 'asg-1', hold_warning: { ...HOLD, hold_id: 'h1', lift_condition_text: '', expires_at: null } } }));
    await screen.findByText('Active Training Hold');
    await openAssignForm();
    await assign();
    expect(await screen.findByText(/Drill assigned\. This athlete has an active training hold/)).toBeTruthy();

    // Second attempt: open the form again, pick nothing, press Assign -> refused client-side.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
    });
    await screen.findByLabelText('Drill');
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Assign drill' }).pop() as HTMLElement);
    });

    expect(screen.queryByText(/Drill assigned\. This athlete has an active training hold/)).toBeNull();
  });

  // P14 notes on a sparring-level assignment (lane BB2-FU, FU-7; plan PR #2379 Q2 A).
  describe('the notes a sparring-level assignment answers with', () => {
    const NOTE = {
      key: 'no_current_physical', athlete_id: 'ath-1', text: 'No current physical is recorded.', sources: ['Test source'],
      display: 'full', event_id: '00000000-0000-4000-8000-000000000002',
    };

    test('the notes show after assigning, with the seen tap', async () => {
      const posted: Posted[] = [];
      await renderWithAthlete(fetchFor({ holds: [], posted, assignAnswer: { assignment_id: 'asg-1', hold_warning: null, app_notes: { notes: [NOTE], unchecked: [] } } }));
      await openAssignForm();
      expect(screen.queryByTestId('assignment-app-notes')).toBeNull();

      await assign();

      const notes = await screen.findByTestId('assignment-app-notes');
      expect(within(notes).getByText('No current physical is recorded.')).toBeTruthy();
      expect(within(notes).getByRole('button', { name: /seen/i })).toBeTruthy();
    });

    test('below sparring the answer has no app_notes, and nothing is shown', async () => {
      const posted: Posted[] = [];
      await renderWithAthlete(fetchFor({ holds: [], posted }));
      await openAssignForm();

      await assign();

      // The form closes only once the answer has been handled.
      await waitFor(() => expect(screen.queryByLabelText('Drill')).toBeNull());
      expect(posted).toHaveLength(1);
      expect(screen.queryByTestId('assignment-app-notes')).toBeNull();
    });

    test('app_notes null says the notes could not be checked, never none', async () => {
      const posted: Posted[] = [];
      await renderWithAthlete(fetchFor({ holds: [], posted, assignAnswer: { assignment_id: 'asg-1', hold_warning: null, app_notes: null } }));
      await openAssignForm();

      await assign();

      expect(within(await screen.findByTestId('assignment-app-notes')).getByTestId('app-notes-not-checked')).toBeTruthy();
    });

    test('an answer that is not readable JSON says the notes could not be checked', async () => {
      const posted: Posted[] = [];
      await renderWithAthlete(fetchFor({ holds: [], posted, assignBodyUnreadable: true }));
      await openAssignForm();

      await assign();

      expect(within(await screen.findByTestId('assignment-app-notes')).getByTestId('app-notes-not-checked')).toBeTruthy();
    });

    test("the last assignment's notes do not stand beside a new attempt", async () => {
      const posted: Posted[] = [];
      await renderWithAthlete(fetchFor({ holds: [], posted, assignAnswer: { assignment_id: 'asg-1', app_notes: { notes: [NOTE], unchecked: [] } } }));
      await openAssignForm();
      await assign();
      await screen.findByTestId('assignment-app-notes');

      // Second attempt: open the form again, pick nothing, press Assign -> refused client-side.
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
      });
      await screen.findByLabelText('Drill');
      await act(async () => {
        fireEvent.click(screen.getAllByRole('button', { name: 'Assign drill' }).pop() as HTMLElement);
      });

      expect(posted).toHaveLength(1);
      expect(screen.queryByTestId('assignment-app-notes')).toBeNull();
    });
  });
});

describe('"Why?" on a gap card (staff shape of gap-justification)', () => {
  function mockFetchWithJustification(items: Array<Record<string, unknown>> | 'refuse', asked: string[]) {
    return jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/progression/gap-justification')) {
        asked.push(url);
        if (items === 'refuse') return { ok: false, status: 403, json: async () => ({}) } as Response;
        return { ok: true, json: async () => ({ items }) } as Response;
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
      }
      if (url.includes('/api/pilot/training-holds')) {
        return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }

  test('nothing is read until the coach asks; then the rule and its fields show under the gap', async () => {
    const asked: string[] = [];
    await renderWithAthlete(mockFetchWithJustification([
      { gap_id: 'gap-1', rule: 'readiness_falling', fields: { avg_readiness: 6.1, readiness_late_avg: 5.5 } },
    ], asked));
    expect(asked).toHaveLength(0);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    });

    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('athlete_id=athlete-001');
    const why = await screen.findByTestId('gap-why-gap-1');
    expect(within(why).getByText('Rule: Readiness falling')).toBeTruthy();
    expect(within(why).getByText('Average readiness: filed not kept · today 6.1')).toBeTruthy();
    expect(within(why).getByText('Readiness, late window: filed not kept · today 5.5')).toBeTruthy();
  });

  // PROGNUM-1 (6F-F4)
  test('the filed numbers and date show beside today\'s, and a number that was not kept says so', async () => {
    await renderWithAthlete(mockFetchWithJustification([
      {
        gap_id: 'gap-1',
        rule: 'readiness_falling',
        fields: { readiness_late_avg: 5.5, readiness_early_avg: 7.5 },
        filed: { readiness_late_avg: 6.2, readiness_early_avg: null },
        filed_at: '2026-10-01T15:00:00.000Z',
      },
    ], []));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    });
    const why = await screen.findByTestId('gap-why-gap-1');
    expect(within(why).getByText('Readiness, late window: filed 6.2 · today 5.5')).toBeTruthy();
    // Not kept is said, and today's 7.5 is not shown as the filed number.
    expect(within(why).getByText('Readiness, early window: filed not kept · today 7.5')).toBeTruthy();
    expect(within(why).getByText(/^Filed .*2026.*, against today$/)).toBeTruthy();
  });

  test('a gap a coach filed by observation says so instead of showing nothing', async () => {
    await renderWithAthlete(mockFetchWithJustification([], []));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    });
    const why = await screen.findByTestId('gap-why-gap-1');
    expect(within(why).getByText(/filed this gap by observation/)).toBeTruthy();
  });

  test('a refused read is reported as unreadable, never as "no reasons"', async () => {
    await renderWithAthlete(mockFetchWithJustification('refuse', []));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    });
    const why = await screen.findByTestId('gap-why-gap-1');
    expect(within(why).getByText(/could not be read/)).toBeTruthy();
    expect(within(why).queryByText(/by observation/)).toBeNull();
  });
});

// RECOVERY HOMEWORK (lane REC-1, CAP-L-008; Overwatch GO on PR #2485). The
// coach sees which assignments are recovery homework, which need in the picker
// is a Recovery one, and the family's tick as a completion to check.
describe('recovery homework on the coach page', () => {
  const RECOVERY_GAP = { ...GAP, gap_id: 'gap-rec', gap_type: 'recovery', gap_description: 'Needs an easier week.', severity: 'medium' };
  const assignmentRow = (id: string, name: string, overrides: Record<string, unknown> = {}) => ({
    assignment_id: id,
    gap_id: 'gap-rec',
    athlete_id: 'athlete-001',
    drill_id: null,
    drill_name: name,
    drill_description: `${name} at home`,
    drill_display_name: name,
    drill_display_description: `${name} at home`,
    drill_difficulty: 'beginner',
    due_date: null,
    status: 'in_progress',
    completion_percentage: 50,
    frequency_per_week: 2,
    ...overrides,
  });

  function recoveryFetch(extraItems: Record<string, unknown>[] = []) {
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST' && String(input).includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ gap_id: 'gap-new' }) } as Response;
      }
      const url = String(input);
      if (url.endsWith('/api/pilot/drills')) {
        return { ok: true, json: async () => ({ items: [{ drill_id: 'drill-walk', name: 'Walk', focus: 'Easy pace.', difficulty: 'beginner', active: true }] }) } as Response;
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP, RECOVERY_GAP] }) } as Response;
      }
      if (url.includes('/progression/completions')) {
        const id = new URL(url, 'http://localhost').searchParams.get('assignment_id');
        const items = id === 'asg-rec'
          ? [{ completion_id: 'c1', assignment_id: 'asg-rec', completed_at: '2026-12-06T18:00:00.000Z', reps_completed: null, notes: '', verification_status: 'pending', verified_at: null }]
          : [];
        return { ok: true, json: async () => ({ items }) } as Response;
      }
      if (url.includes('/progression/assignments')) {
        return {
          ok: true,
          json: async () => ({
            items: [
              assignmentRow('asg-rec', 'Breathing walk', { is_recovery: true }),
              assignmentRow('asg-tech', 'Pivot drill', { gap_id: 'gap-1', is_recovery: false }),
              ...extraItems,
            ],
          }),
        } as Response;
      }
      if (url.includes('/api/pilot/training-holds')) {
        return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      }
      if (url.includes('/rabbit-holes/get')) {
        return { ok: true, json: async () => ({ ok: true, rabbit_holes: [] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }

  test('a recovery assignment carries its tag and the family tick shows under Completions; other work does not', async () => {
    await renderWithAthlete(recoveryFetch());
    await screen.findByText('Breathing walk');

    const tags = screen.getAllByTestId('coach-recovery-homework');
    expect(tags).toHaveLength(1);
    // It names the work and promises no one: an adult's guardian link has
    // ended, and some athletes have no linked guardian.
    expect(tags[0].textContent).toBe('Recovery homework');
    const recoveryCard = tags[0].closest('.mat-leather, .bag') as HTMLElement;
    expect(within(recoveryCard).getByText('Breathing walk')).toBeTruthy();
    await waitFor(() => expect(within(recoveryCard).getByText('Completions')).toBeTruthy());

    const otherCard = screen.getByText('Pivot drill').closest('.mat-leather, .bag') as HTMLElement;
    expect(within(otherCard).queryByTestId('coach-recovery-homework')).toBeNull();
  });

  test('the gap picker names each need by its type, so a Recovery need is plain', async () => {
    await renderWithAthlete(recoveryFetch());
    await screen.findByText('Needs an easier week.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
    });
    const picker = screen.getByLabelText('Gap') as HTMLSelectElement;
    const labels = Array.from(picker.options).map((option) => option.textContent);
    expect(labels).toContain('[recovery, medium] Needs an easier week.');
    expect(labels).toContain('[technique, high] Rear foot stays flat through the cross.');
  });

  test('a Life skill need reads as words, not as its stored value, in the picker and the gap list', async () => {
    const LIFE_GAP = { ...GAP, gap_id: 'gap-life', gap_type: 'life_skill', gap_description: 'Reset breath before homework.', severity: 'low' };
    const base = recoveryFetch();
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method && String(input).includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP, RECOVERY_GAP, LIFE_GAP] }) } as Response;
      }
      return base(input, init);
    });
    await renderWithAthlete(fetchMock);
    await screen.findByText('Reset breath before homework.');
    expect(screen.queryByText('life_skill')).toBeNull();
    expect(screen.getByText('life skill')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assign drill' }));
    });
    const picker = screen.getByLabelText('Gap') as HTMLSelectElement;
    expect(Array.from(picker.options).map((option) => option.textContent)).toContain('[life skill, low] Reset breath before homework.');
  });

  // LIFE-SKILL HOMEWORK (lane LIFE-1, CAP-L-009; Overwatch GO on PR #2487).
  test('a life-skill assignment carries its own tag; recovery and other work do not', async () => {
    await renderWithAthlete(recoveryFetch([
      assignmentRow('asg-life', 'Reset breath', { gap_id: 'gap-life', is_recovery: false, is_life_skill: true }),
    ]));
    await screen.findByText('Reset breath');
    const tags = screen.getAllByTestId('coach-life-skill-homework');
    expect(tags).toHaveLength(1);
    expect(tags[0].textContent).toBe('Life-skill homework');
    const lifeCard = tags[0].closest('.mat-leather, .bag') as HTMLElement;
    expect(within(lifeCard).getByText('Reset breath')).toBeTruthy();
    expect(within(lifeCard).queryByTestId('coach-recovery-homework')).toBeNull();
    for (const name of ['Breathing walk', 'Pivot drill']) {
      const card = screen.getByText(name).closest('.mat-leather, .bag') as HTMLElement;
      expect(within(card).queryByTestId('coach-life-skill-homework')).toBeNull();
    }
  });

  test('a coach can record a Life skill need, sent as life_skill', async () => {
    const fetchMock = recoveryFetch();
    await renderWithAthlete(fetchMock);
    await screen.findByText('Breathing walk');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '+ Add Gap' }));
    });
    const typeSelect = screen.getByLabelText('Gap Type') as HTMLSelectElement;
    const option = Array.from(typeSelect.options).find((o) => o.value === 'life_skill');
    expect(option?.textContent).toBe('Life skill');
    fireEvent.change(typeSelect, { target: { value: 'life_skill' } });
    fireEvent.change(screen.getByLabelText('Description (the athlete reads this)'), {
      target: { value: 'Use the reset breath before starting homework.' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create Gap' }));
    });
    const post = fetchMock.mock.calls.find(([url, init]) => String(url).includes('/progression/gaps') && init?.method === 'POST');
    expect(post).toBeDefined();
    expect(JSON.parse(String(post![1]!.body))).toMatchObject({ gap_type: 'life_skill', gap_description: 'Use the reset breath before starting homework.' });
  });
});

// TRAIN-1 PR b (16E-F1, 16E-F2, 20C-F10, 16E-F5): nothing read or saved for one athlete is shown
// under, or reloads, the athlete chosen next; a failed completions read is not "no completions".
describe('TRAIN-1: the athlete on screen, late answers, and unread completions', () => {
  const GAP_B = { ...GAP, gap_id: 'gap-b', athlete_id: 'athlete-002', gap_description: 'Guard drops after the third round.' };
  const ASSIGNMENT = {
    assignment_id: 'assign-a1', gap_id: 'gap-1', athlete_id: 'athlete-001', drill_id: null,
    drill_name: 'Shadowbox the cross', drill_description: 'Three rounds.',
    drill_display_name: 'Shadowbox the cross', drill_display_description: 'Three rounds.',
    drill_difficulty: 'beginner', rep_count: null, duration_minutes: null, frequency_per_week: null,
    due_date: null, status: 'assigned', completion_percentage: 0, assigned_by_account_id: 'acct-1',
    assigned_at: '2026-09-18T12:00:00.000Z', created_at: '2026-09-18T12:00:00.000Z',
    is_recovery: false, is_life_skill: false,
  };

  interface World {
    /** Holds athlete-002's gaps read until released. */
    holdB?: Promise<void>;
    /** Holds the gap POST until released; then answers `postOk`. */
    holdPost?: Promise<void>;
    postOk?: boolean;
    completionsOk?: boolean;
    assignmentsForA?: unknown[];
    /** A pending completion on A's assignment, and the verify POST held until released. */
    pendingForA?: boolean;
    holdVerify?: Promise<void>;
    verifyOk?: boolean;
  }

  function world(w: World) {
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;
      if (url.includes('/progression/gaps') && init?.method === 'POST') {
        await w.holdPost;
        return json(w.postOk === false ? { error: 'server said no' } : { ok: true }, w.postOk !== false);
      }
      if (url.includes('/progression/gaps')) {
        if (url.includes('athlete_id=athlete-002')) {
          await w.holdB;
          return json({ items: [GAP_B] });
        }
        return json({ items: [GAP] });
      }
      if (url.includes('/progression/assignments')) {
        return json({ items: url.includes('athlete_id=athlete-001') ? (w.assignmentsForA ?? []) : [] });
      }
      if (url.includes('/progression/completions') && init?.method === 'POST') {
        await w.holdVerify;
        return json(w.verifyOk === false ? { error: 'verify refused' } : { ok: true }, w.verifyOk !== false);
      }
      if (url.includes('/progression/completions')) {
        if (w.completionsOk === false) return json({ error: 'no' }, false);
        return json({
          items: w.pendingForA
            ? [{ completion_id: 'c-1', assignment_id: 'assign-a1', completed_at: '2026-09-20T12:00:00.000Z', verification_status: 'pending' }]
            : [],
        });
      }
      if (url.includes('/api/pilot/training-holds')) return json({ ok: true, holds: [] });
      return json({ items: [] });
    });
  }

  async function select(id: string) {
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: id } });
    });
  }

  async function startOn(fetchMock: jest.Mock) {
    global.fetch = fetchMock as unknown as typeof fetch;
    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });
    await select('athlete-001');
    await screen.findByText('Rear foot stays flat through the cross.');
  }

  const gapReads = (fetchMock: jest.Mock, athlete: string) => fetchMock.mock.calls.filter(
    ([u, init]) => String(u).includes(`/progression/gaps?athlete_id=${athlete}`) && (init as RequestInit | undefined)?.method !== 'POST',
  ).length;

  test("switching shows a loading line at once: the previous athlete's rows and a false 'none yet' are both gone", async () => {
    let releaseB: () => void = () => {};
    const fetchMock = world({ holdB: new Promise<void>((resolve) => { releaseB = resolve; }) });
    await startOn(fetchMock);

    await select('athlete-002');

    expect(screen.queryByText('Rear foot stays flat through the cross.')).toBeNull();
    expect(screen.queryByText('No gaps identified yet.')).toBeNull();
    expect(screen.queryByText('No drills assigned yet.')).toBeNull();
    expect(screen.getByTestId('gaps-loading')).toBeTruthy();
    expect(screen.getByTestId('assignments-loading')).toBeTruthy();

    await act(async () => { releaseB(); });
    expect(await screen.findByText('Guard drops after the third round.')).toBeTruthy();
    expect(screen.queryByTestId('gaps-loading')).toBeNull();
  });

  async function startCreateGap(fetchMock: jest.Mock) {
    await startOn(fetchMock);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '+ Add Gap' })); });
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Say it the way you would say it/), { target: { value: 'New gap for A' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create Gap' })); });
  }

  test("a gap saved for the previous athlete after the switch does not reload them or cancel the new athlete's load", async () => {
    let releasePost: () => void = () => {};
    const fetchMock = world({ holdPost: new Promise<void>((resolve) => { releasePost = resolve; }) });
    await startCreateGap(fetchMock);
    await select('athlete-002');
    await screen.findByText('Guard drops after the third round.');
    const readsOfA = gapReads(fetchMock, 'athlete-001');

    await act(async () => { releasePost(); });

    expect(gapReads(fetchMock, 'athlete-001')).toBe(readsOfA);
    expect(screen.getByText('Guard drops after the third round.')).toBeTruthy();
    expect(screen.queryByText('Rear foot stays flat through the cross.')).toBeNull();
    expect(screen.queryByText(/this was for/)).toBeNull();
    expect(screen.queryByText('Failed to create gap')).toBeNull();
  });

  test('a gap that FAILS to save after the switch is still said, with its athlete named, and never drawn in the new list', async () => {
    let releasePost: () => void = () => {};
    const fetchMock = world({ holdPost: new Promise<void>((resolve) => { releasePost = resolve; }), postOk: false });
    await startCreateGap(fetchMock);
    await select('athlete-002');
    await screen.findByText('Guard drops after the third round.');

    await act(async () => { releasePost(); });

    expect(await screen.findByText('Failed to create gap (this was for athlete-001)')).toBeTruthy();
    expect(screen.getByText('Guard drops after the third round.')).toBeTruthy();
    expect(screen.queryByText('Rear foot stays flat through the cross.')).toBeNull();
  });

  test("the new athlete's load landing after the named failure does not wipe it", async () => {
    let releasePost: () => void = () => {};
    let releaseB: () => void = () => {};
    const fetchMock = world({
      holdPost: new Promise<void>((resolve) => { releasePost = resolve; }),
      holdB: new Promise<void>((resolve) => { releaseB = resolve; }),
      postOk: false,
    });
    await startCreateGap(fetchMock);
    await select('athlete-002');

    await act(async () => { releasePost(); });
    expect(await screen.findByText('Failed to create gap (this was for athlete-001)')).toBeTruthy();

    await act(async () => { releaseB(); });
    expect(await screen.findByText('Guard drops after the third round.')).toBeTruthy();
    expect(screen.getByText('Failed to create gap (this was for athlete-001)')).toBeTruthy();
  });

  test('a gap that fails for the athlete still on screen keeps the plain message, with no athlete named', async () => {
    let releasePost: () => void = () => {};
    const fetchMock = world({ holdPost: new Promise<void>((resolve) => { releasePost = resolve; }), postOk: false });
    await startCreateGap(fetchMock);

    await act(async () => { releasePost(); });

    expect(await screen.findByText('Failed to create gap')).toBeTruthy();
    expect(screen.queryByText(/this was for/)).toBeNull();
  });

  test("a failed completions read says it could not be read; it is not drawn as no completions", async () => {
    await startOn(world({ assignmentsForA: [ASSIGNMENT], completionsOk: false }));
    const note = await screen.findByTestId('completions-unreadable');
    expect(note.textContent).toContain('cannot say whether any are waiting for verification');
  });

  test('a completions read that answered with none says nothing about being unread', async () => {
    await startOn(world({ assignmentsForA: [ASSIGNMENT] }));
    await screen.findByText('Shadowbox the cross');
    expect(screen.queryByTestId('completions-unreadable')).toBeNull();
  });

  async function startVerify(fetchMock: jest.Mock) {
    await startOn(fetchMock);
    await screen.findByText('Shadowbox the cross');
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Verify' })); });
  }

  test("a verification finishing after the switch neither reloads the previous athlete nor is drawn under the new one", async () => {
    let release: () => void = () => {};
    const fetchMock = world({
      assignmentsForA: [ASSIGNMENT], pendingForA: true, holdVerify: new Promise<void>((resolve) => { release = resolve; }),
    });
    await startVerify(fetchMock);
    await select('athlete-002');
    await screen.findByText('Guard drops after the third round.');
    const readsOfA = gapReads(fetchMock, 'athlete-001');

    await act(async () => { release(); });

    expect(gapReads(fetchMock, 'athlete-001')).toBe(readsOfA);
    expect(screen.getByText('Guard drops after the third round.')).toBeTruthy();
    expect(screen.queryByText(/this was for/)).toBeNull();
  });

  test('a verification that fails after the switch is said, naming its athlete', async () => {
    let release: () => void = () => {};
    const fetchMock = world({
      assignmentsForA: [ASSIGNMENT], pendingForA: true, verifyOk: false,
      holdVerify: new Promise<void>((resolve) => { release = resolve; }),
    });
    await startVerify(fetchMock);
    await select('athlete-002');
    await screen.findByText('Guard drops after the third round.');

    await act(async () => { release(); });

    expect(await screen.findByText('verify refused (this was for athlete-001)')).toBeTruthy();
    expect(screen.queryByText('Shadowbox the cross')).toBeNull();
  });
});

// TRAIN-2 PR a (20C-F1, 20C-F3): the coach sees the reps the adult logged (0 included), and a
// disputed completion can still be verified, through the same call a pending one uses.
describe('TRAIN-2: reps on the completion row, and Verify on a disputed one', () => {
  const ASSIGNMENT = {
    assignment_id: 'assign-t2', gap_id: 'gap-1', athlete_id: 'athlete-001', drill_id: null,
    drill_name: 'Shadowbox the cross', drill_description: 'Three rounds.',
    drill_display_name: 'Shadowbox the cross', drill_display_description: 'Three rounds.',
    drill_difficulty: 'beginner', rep_count: null, duration_minutes: null, frequency_per_week: null,
    due_date: null, status: 'assigned', completion_percentage: 0, assigned_by_account_id: 'acct-1',
    assigned_at: '2026-09-18T12:00:00.000Z', created_at: '2026-09-18T12:00:00.000Z',
    is_recovery: false, is_life_skill: false,
  };
  const row = (id: string, status: string, reps: number | null) => ({
    completion_id: id, assignment_id: 'assign-t2', completed_at: '2026-09-20T12:00:00.000Z',
    reps_completed: reps, notes: '', verification_status: status, verified_at: null,
  });

  function start(initial: Array<ReturnType<typeof row>>) {
    const state = { rows: initial };
    const posts: Array<Record<string, unknown>> = [];
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
      if (url.includes('/progression/completions') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { completion_id: string; verified: boolean };
        posts.push(body);
        state.rows = state.rows.map((r) =>
          r.completion_id === body.completion_id ? { ...r, verification_status: body.verified ? 'verified' : 'disputed' } : r);
        return json({ ok: true });
      }
      if (url.includes('/progression/completions')) return json({ items: state.rows });
      if (url.includes('/progression/gaps')) return json({ items: [GAP] });
      if (url.includes('/progression/assignments')) return json({ items: [ASSIGNMENT] });
      if (url.includes('/api/pilot/training-holds')) return json({ ok: true, holds: [] });
      return json({ items: [] });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return { posts };
  }

  async function open() {
    await act(async () => { render(<CoachProgressionIntelligencePage />); });
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: 'athlete-001' } });
    });
    await screen.findByText('Shadowbox the cross');
  }

  test('the row says the reps as logged: a 0 reads Reps: 0, a blank reads Reps not given', async () => {
    start([row('c-zero', 'pending', 0), row('c-blank', 'pending', null), row('c-ten', 'verified', 10)]);
    await open();
    const lines = (await screen.findAllByTestId('completion-reps')).map((n) => n.textContent);
    expect(lines).toEqual(['Reps: 0', 'Reps not given', 'Reps: 10']);
  });

  test('a disputed completion offers Verify only; the press goes through the same call and the row then reads Verified', async () => {
    const { posts } = start([row('c-disp', 'disputed', 5)]);
    await open();
    const card = screen.getByText('Shadowbox the cross').closest('.mat-leather, .bag') as HTMLElement;
    expect(within(card).queryByRole('button', { name: 'Dispute' })).toBeNull();
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Verify' })); });
    await waitFor(() => expect(posts).toEqual([{ completion_id: 'c-disp', athlete_id: 'athlete-001', verify: true, verified: true }]));
    await waitFor(() => expect(within(card).getByText(/Verified/)).toBeTruthy());
    expect(within(card).queryByRole('button', { name: 'Verify' })).toBeNull();
  });

  test('a pending row keeps Verify and Dispute; a verified row offers Dispute only; a disputed row Verify only', async () => {
    start([row('c-p', 'pending', 1), row('c-v', 'verified', 1)]);
    await open();
    expect(screen.getAllByRole('button', { name: 'Verify' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Dispute' })).toHaveLength(2);
  });

  test('a wrong Verify is taken back: Dispute on a verified row posts verified:false and the row reads Disputed (22C-F2)', async () => {
    const { posts } = start([row('c-v', 'verified', 4)]);
    await open();
    const card = screen.getByText('Shadowbox the cross').closest('.mat-leather, .bag') as HTMLElement;
    expect(within(card).queryByRole('button', { name: 'Verify' })).toBeNull();
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Dispute' })); });
    await waitFor(() => expect(posts).toEqual([{ completion_id: 'c-v', athlete_id: 'athlete-001', verify: true, verified: false }]));
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Verify' })).toBeTruthy());
    expect(within(card).queryByRole('button', { name: 'Dispute' })).toBeNull();
  });
});

// WRONGREC-2 PR a: nothing a coach typed or read for one athlete lands on another.
describe('21C-F1 / 21C-F4 / 21C-F6: the athlete on screen owns the screen', () => {
  const A = 'athlete-001';
  const B = 'athlete-002';
  const GAP_B = { ...GAP, gap_id: 'gap-2', athlete_id: B, gap_description: 'Guard drops after the third round.' };
  const HOLD_B = {
    scope: 'contact_only',
    reason_category: 'medical',
    athlete_explanation: 'Waiting on a doctor note before contact resumes.',
  };
  const DRILL_X = { drill_id: 'drill-pivot', name: 'Rear-foot pivot', focus: 'Heel up.', difficulty: 'beginner', active: true };

  interface Gate { promise: Promise<void>; open: () => void }
  function gate(): Gate {
    let open: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { promise, open };
  }
  const idIn = (url: string) => (url.includes(`athlete_id=${B}`) ? B : A);

  interface World {
    gapPosts: Array<Record<string, unknown>>;
    assignPosts: Array<Record<string, unknown>>;
    gapPostGate?: Gate;
    assignGate?: Gate;
    whyGate?: Gate;
  }

  function worldFetch(world: World) {
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const post = (init?.method ?? 'GET').toUpperCase() === 'POST';
      const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
      if (url.endsWith('/progression/gaps') && post) {
        world.gapPosts.push(JSON.parse(String(init?.body)));
        if (world.gapPostGate) await world.gapPostGate.promise;
        return ok({ ok: true });
      }
      if (url.endsWith('/progression/assignments') && post) {
        world.assignPosts.push(JSON.parse(String(init?.body)));
        if (world.assignGate) await world.assignGate.promise;
        return ok({ assignment_id: 'asg-1', hold_warning: { ...HOLD_B, hold_id: 'h1', lift_condition_text: '', expires_at: null } });
      }
      if (url.includes('/progression/gap-justification')) {
        if (idIn(url) === A && world.whyGate) await world.whyGate.promise;
        return ok({ items: [{ gap_id: idIn(url) === A ? 'gap-1' : 'gap-2', rule: 'readiness_falling', fields: { avg_readiness: idIn(url) === A ? 1.1 : 2.2 } }] });
      }
      if (url.includes('/progression/gaps')) return ok({ items: [idIn(url) === B ? GAP_B : GAP] });
      if (url.includes('/api/pilot/training-holds')) return ok({ ok: true, holds: idIn(url) === B ? [HOLD_B] : [] });
      if (url.endsWith('/api/pilot/drills')) return ok({ items: [DRILL_X] });
      return ok({ items: [] });
    });
  }

  async function start(world: World) {
    global.fetch = worldFetch(world) as unknown as typeof fetch;
    await act(async () => {
      render(<CoachProgressionIntelligencePage />);
    });
    await pick(A);
  }
  async function pick(id: string) {
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: id } });
    });
  }
  async function press(name: string) {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name }));
    });
  }
  const typeGap = async (text: string) => {
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Description (the athlete reads this)'), { target: { value: text } });
    });
  };
  const fresh = (): World => ({ gapPosts: [], assignPosts: [] });

  test('21C-F1: a gap typed for one athlete is not saved on the next', async () => {
    const world = fresh();
    await start(world);
    await screen.findByText('Rear foot stays flat through the cross.');
    await press('+ Add Gap');
    await typeGap('Typed for the first athlete.');

    await pick(B);
    await screen.findByText('Guard drops after the third round.');
    expect(screen.queryByLabelText('Description (the athlete reads this)')).toBeNull();

    await press('+ Add Gap');
    expect((screen.getByLabelText('Description (the athlete reads this)') as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByLabelText('Gap Type') as HTMLSelectElement).value).toBe('technique');
    await press('Create Gap');
    expect(world.gapPosts).toHaveLength(0);

    await typeGap('Typed for the second athlete.');
    await press('Create Gap');
    expect(world.gapPosts).toHaveLength(1);
    expect(world.gapPosts[0]).toMatchObject({ athlete_id: B, gap_description: 'Typed for the second athlete.' });
  });

  test('21C-F1: going to another athlete and back leaves the first one with no half-typed form', async () => {
    await start(fresh());
    await screen.findByText('Rear foot stays flat through the cross.');
    await press('+ Add Gap');
    await typeGap('Half typed.');
    await pick(B);
    await pick(A);
    await screen.findByText('Rear foot stays flat through the cross.');
    expect(screen.queryByLabelText('Description (the athlete reads this)')).toBeNull();
    expect(screen.getByRole('button', { name: '+ Add Gap' })).toBeTruthy();
  });

  test('21C-F1: the assign form closes and empties on a switch', async () => {
    await start(fresh());
    await screen.findByText('Rear foot stays flat through the cross.');
    await press('Assign drill');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Frequency / week'), { target: { value: '4' } });
      fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2026-12-31' } });
    });
    await pick(B);
    await screen.findByText('Guard drops after the third round.');
    expect(screen.queryByLabelText('Frequency / week')).toBeNull();

    await press('Assign drill');
    expect((screen.getByLabelText('Frequency / week') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Due date') as HTMLInputElement).value).toBe('');
    // The picker holds the second athlete's own gap, never the first's.
    expect((screen.getByLabelText('Gap') as HTMLSelectElement).value).not.toBe('gap-1');
  });

  test('21C-F1: a save in flight lands on its own athlete, disables Create, and leaves the next athlete\'s form alone', async () => {
    const world = fresh();
    world.gapPostGate = gate();
    await start(world);
    await screen.findByText('Rear foot stays flat through the cross.');
    await press('+ Add Gap');
    await typeGap('For the first athlete.');
    await press('Create Gap');
    expect(world.gapPosts[0]).toMatchObject({ athlete_id: A, gap_description: 'For the first athlete.' });
    expect((screen.getByRole('button', { name: 'Create Gap' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);

    await pick(B);
    await screen.findByText('Guard drops after the third round.');
    await act(async () => {
      world.gapPostGate?.open();
    });
    await waitFor(() => expect((screen.getByRole('button', { name: '+ Add Gap' }) as HTMLButtonElement).disabled).toBe(false));
    await press('+ Add Gap');
    await typeGap('Being typed for the second athlete.');
    expect((screen.getByLabelText('Description (the athlete reads this)') as HTMLTextAreaElement).value).toBe(
      'Being typed for the second athlete.',
    );
    expect(world.gapPosts).toHaveLength(1);
  });

  test("21C-F4: a late assign reply for the first athlete does not replace the second athlete's hold notice", async () => {
    const world = fresh();
    world.assignGate = gate();
    await start(world);
    await screen.findByText('Rear foot stays flat through the cross.');
    await press('Assign drill');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Gap'), { target: { value: 'gap-1' } });
      fireEvent.change(screen.getByLabelText('Drill'), { target: { value: DRILL_X.drill_id } });
    });
    await press('Assign drill');
    expect(world.assignPosts[0]).toMatchObject({ athlete_id: A });

    await pick(B);
    await screen.findByText('Active Training Hold');
    await act(async () => {
      world.assignGate?.open();
    });

    expect(screen.getByText('Active Training Hold')).toBeTruthy();
    expect(screen.getByText('Waiting on a doctor note before contact resumes.')).toBeTruthy();
    expect(screen.queryByText(/Drill assigned\./)).toBeNull();
  });

  test('21C-F6: a late "Why?" reply for the first athlete leaves the second athlete\'s row with its own answer', async () => {
    const world = fresh();
    world.whyGate = gate();
    await start(world);
    await screen.findByText('Rear foot stays flat through the cross.');
    await press('Why?');
    await pick(B);
    await screen.findByText('Guard drops after the third round.');
    await press('Why?');
    const why = await screen.findByTestId('gap-why-gap-2');
    await within(why).findByText('Average readiness: filed not kept · today 2.2');

    await act(async () => {
      world.whyGate?.open();
    });

    expect(within(screen.getByTestId('gap-why-gap-2')).getByText('Average readiness: filed not kept · today 2.2')).toBeTruthy();
    expect(within(screen.getByTestId('gap-why-gap-2')).queryByText('Reading…')).toBeNull();
  });

  test('21C-F6: coming back to the first athlete after a dropped "Why?" reply shows the row closed, and asking again reads it', async () => {
    const world = fresh();
    world.whyGate = gate();
    await start(world);
    await screen.findByText('Rear foot stays flat through the cross.');
    await press('Why?');
    await pick(B);
    await screen.findByText('Guard drops after the third round.');
    await act(async () => {
      world.whyGate?.open();
    });
    await pick(A);
    await screen.findByText('Rear foot stays flat through the cross.');
    expect(screen.queryByTestId('gap-why-gap-1')).toBeNull();

    await press('Why?');
    const why = await screen.findByTestId('gap-why-gap-1');
    await within(why).findByText('Average readiness: filed not kept · today 1.1');
  });
});

// TRAIN-2 PR b (20C-F7, G19, 22C-F6): an issued workout is one workout on the coach page.
describe('TRAIN-2: an issued workout is drawn as one workout', () => {
  const asg = (id: string, name: string) => ({
    assignment_id: id, gap_id: null, athlete_id: 'athlete-001', drill_id: null,
    drill_name: name, drill_description: 'Rounds.', drill_display_name: name, drill_display_description: 'Rounds.',
    drill_difficulty: 'beginner', rep_count: null, duration_minutes: null, frequency_per_week: null,
    due_date: null, status: 'assigned', completion_percentage: 0, assigned_by_account_id: 'acct-1',
    assigned_at: '2026-09-18T12:00:00.000Z', created_at: '2026-09-18T12:00:00.000Z',
    is_recovery: false, is_life_skill: false,
  });
  const step = (id: string, ordinal: number, block: string) => ({
    ordinal, block, scale_level: null, contact_level: 'no_contact', coach_note: ordinal === 2 ? 'Keep the chin down' : null, assignment_id: id,
  });
  const ITEMS = [asg('a-loose', 'Skipping'), asg('a-s2', 'Pivot work'), asg('a-s1', 'Jab ladder'), asg('a-s3', 'Cool-down walk')];
  const WORKOUT = {
    issue_id: 'issue-1', template_name: 'Tuesday boxing', issued_at: '2026-09-18T12:00:00.000Z', issued_by_name: 'Coach',
    steps: [step('a-s1', 1, 'warm_up'), step('a-s2', 2, 'main_work'), step('a-s3', 3, 'main_work')],
  };

  function start(workouts: unknown, completionsFor: Record<string, unknown[]> = {}) {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
      if (url.includes('/progression/completions')) {
        const id = new URL(url, 'http://x').searchParams.get('assignment_id') ?? '';
        return json({ items: completionsFor[id] ?? [] });
      }
      if (url.includes('/progression/gaps')) return json({ items: [GAP] });
      if (url.includes('/progression/assignments')) return json({ items: ITEMS, ...(workouts === undefined ? {} : { workouts }) });
      if (url.includes('/api/pilot/training-holds')) return json({ ok: true, holds: [] });
      return json({ items: [] });
    }) as unknown as typeof fetch;
  }
  async function open() {
    await act(async () => { render(<CoachProgressionIntelligencePage />); });
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: 'athlete-001' } });
    });
  }

  test('three steps of two blocks are one workout heading, the block names, and the steps in order; a plain drill stays where it stands', async () => {
    start([WORKOUT], { 'a-s1': [{
      completion_id: 'c1', assignment_id: 'a-s1', completed_at: '2026-09-20T12:00:00.000Z',
      reps_completed: 3, notes: '', verification_status: 'pending', verified_at: null,
    }] });
    await open();
    const heading = await screen.findByTestId('issued-workout');
    expect(within(heading).getByText('Tuesday boxing')).toBeTruthy();
    expect(within(heading).getByText('3 steps, in this order')).toBeTruthy();
    // Loose drill first (it came first), then the workout whole, in the coach's order.
    const text = document.body.textContent ?? '';
    const at = (t: string) => text.indexOf(t);
    expect(at('Skipping')).toBeGreaterThan(-1);
    expect(at('Skipping')).toBeLessThan(at('Tuesday boxing'));
    expect(at('Tuesday boxing')).toBeLessThan(at('Jab ladder'));
    expect(at('Jab ladder')).toBeLessThan(at('Pivot work'));
    expect(at('Pivot work')).toBeLessThan(at('Cool-down walk'));
    expect(screen.getByText('warm up')).toBeTruthy();
    expect(screen.getAllByText('main work')).toHaveLength(1);
    expect(screen.getByText('Step 1')).toBeTruthy();
    expect(screen.getByText('Step 3')).toBeTruthy();
    // Each step keeps its own card body: its completions and controls.
    expect(screen.getByRole('button', { name: 'Verify' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Cancel assignment/ }).length).toBe(4);
  });

  test('a workouts answer the page cannot read says the drills could not be read, not a flat list', async () => {
    start([{ issue_id: 'issue-1', template_name: 'Tuesday boxing', steps: 'nope' }]);
    await open();
    expect(await screen.findByTestId('assignments-unreadable')).toBeTruthy();
    expect(screen.queryByText('Jab ladder')).toBeNull();
  });

  test('an answer with no workouts key draws the list as it always did', async () => {
    start(undefined);
    await open();
    expect(await screen.findByText('Jab ladder')).toBeTruthy();
    expect(screen.queryByTestId('issued-workout')).toBeNull();
  });
});

describe('TRAIN-3 PR b: staff move a gap on (22C-F8)', () => {
  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
  const MOVE_PATH = '/api/pilot/progression/gaps/status';

  function gapServer(startStatus: string, moveAnswer?: Response) {
    const state = { status: startStatus };
    const moves: unknown[] = [];
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const path = url.slice(url.indexOf('/api/'));
      if (path === MOVE_PATH && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        moves.push(body);
        if (moveAnswer) return moveAnswer;
        state.status = body.action === 'defer' ? 'deferred' : body.action === 'complete' ? 'completed' : 'identified';
        return ok({ gap: { ...GAP, status: state.status } });
      }
      if (path.includes('/progression/gaps')) return ok({ items: [{ ...GAP, status: state.status }] });
      if (path.includes('/api/pilot/training-holds')) return ok({ ok: true, holds: [] });
      if (path.includes('/rabbit-holes/get')) return ok({ ok: true, rabbit_holes: [] });
      return ok({ items: [] });
    });
    return { fetchMock, moves };
  }

  test('an open gap offers Mark done and Defer; Defer posts one action and the card then offers Reopen', async () => {
    const { fetchMock, moves } = gapServer('identified');
    await renderWithAthlete(fetchMock);

    expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Defer' }));
    });

    expect(moves).toEqual([{ gap_id: 'gap-1', athlete_id: 'athlete-001', action: 'defer' }]);
    expect(await screen.findByRole('button', { name: 'Reopen' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Defer' })).toBeNull();
  });

  test('a completed gap offers no control', async () => {
    const { fetchMock } = gapServer('completed');
    await renderWithAthlete(fetchMock);
    await screen.findByText(GAP.gap_description);
    expect(screen.queryByRole('button', { name: /^(Mark done|Defer|Reopen)$/ })).toBeNull();
  });

  test('a refused move says nothing changed and the card keeps its status', async () => {
    const refused = { ok: false, status: 409, json: async () => ({}) } as Response;
    const { fetchMock } = gapServer('identified', refused);
    await renderWithAthlete(fetchMock);
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Mark done' }));
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Nothing changed');
    expect(screen.getByRole('button', { name: 'Mark done' })).toBeTruthy();
  });
});

describe('TRAIN-3 PR c: a gap move that fails after the coach picked another athlete is said (30C-F4)', () => {
  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

  test('the refusal reaches the page error line with the athlete named, not a card nobody is looking at', async () => {
    let releaseMove: (response: Response) => void = () => {};
    const moveAnswer = new Promise<Response>((resolve) => {
      releaseMove = resolve;
    });
    const SECOND = { ...GAP, gap_id: 'gap-2', athlete_id: 'athlete-002', gap_description: 'Guard drops late.' };
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/progression/gaps/status') && init?.method === 'POST') return moveAnswer;
      if (url.includes('/progression/gaps')) return ok({ items: [url.includes('athlete-002') ? SECOND : GAP] });
      if (url.includes('/api/pilot/training-holds')) return ok({ ok: true, holds: [] });
      return ok({ items: [] });
    }) as unknown as typeof fetch;

    await renderWithAthlete(global.fetch as unknown as jest.Mock);
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Mark done' }));
    });
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: 'athlete-002' } });
    });
    await screen.findByText('Guard drops late.');

    await act(async () => {
      releaseMove({ ok: false, status: 409, json: async () => ({}) } as Response);
    });

    expect(await screen.findByText(/Nothing changed.*\(this was for athlete-001\)/)).toBeTruthy();
  });
});

// DRILLOPEN-1: the coach's step panel opens at the level the step names (26E-F7), and the roster
// and the drill list fail on their own (6F-F11).
describe('DRILLOPEN-1: the coach progression page', () => {
  const json = (body: unknown, status = 200) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

  const asg = (id: string, name: string) => ({
    assignment_id: id,
    athlete_id: 'athlete-001',
    gap_id: null,
    drill_id: `drill-${id}`,
    drill_name: name,
    drill_description: `${name} description.`,
    drill_display_name: name,
    drill_display_description: `${name} description.`,
    drill_difficulty: 'intermediate',
    drill_category: 'striking',
    completion_percentage: 0,
    status: 'assigned',
    created_at: '2026-10-11T10:00:00.000Z',
    updated_at: '2026-10-11T10:00:00.000Z',
  });
  const step = (ordinal: number, id: string, scale: string | null) => ({
    ordinal,
    block: 'main_work',
    scale_level: scale,
    contact_level: 'none',
    coach_note: null,
    assignment_id: id,
  });
  const WORKOUT = {
    issue_id: 'issue-1',
    athlete_id: 'athlete-001',
    template_name: 'Technical Tuesday',
    template_version: 1,
    issued_at: '2026-10-11T15:00:00.000Z',
    issued_by_name: 'Coach J Rivera',
    steps: [step(1, 'a1', 'A'), step(2, 'a2', 'C'), step(3, 'a3', null)],
  };
  const ITEMS = [{ ...asg('a1', 'Jab Ladder'), demand_level: 'A' }, asg('a2', 'Body Sparring'), asg('a3', 'Skip Rope'), { ...asg('a4', 'Heavy Bag'), demand_level: 'C' }];
  const level = (scale: string, start: boolean) => ({
    scale_level: scale,
    is_starting_point: start,
    demand_description: `Demand ${scale}.`,
    constraint_applied: '',
    contact_level: 'none',
    coach_watch_point: '',
    authoring_state: 'authored',
  });
  const instructionFor = (assignmentId: string) => ({
    assignment_id: assignmentId,
    assigned_by: 'Coach Danielle',
    state: 'available',
    audience: 'coach',
    operational_lifecycle: 'current',
    athlete_access: 'all_work',
    gym_cues: null,
    drill: {
      drill_id: 'reference-1',
      name: 'Opened drill',
      purpose: 'Purpose.',
      standard_setup: 'Setup.',
      execution: 'Do it.',
      contact_level: 'none',
      requires_coach_authorization: false,
      scale_levels: [level('A', false), level('B', true), level('C', false)],
      stop_rules: [],
      universal_stop_rules: [],
      cues: [],
      secondary_skills: [],
    },
  });

  interface Calls {
    roster: number;
    drills: number;
  }
  interface World {
    roster: () => Promise<Response>;
    drills: () => Promise<Response>;
    calls: Calls;
  }
  const newWorld = (): World => ({
    roster: async () => json({ items: [] }),
    drills: async () => json({ items: [] }),
    calls: { roster: 0, drills: 0 },
  });

  function start(w: World) {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/api/pilot/athletes/list')) {
        w.calls.roster += 1;
        return w.roster();
      }
      if (url.endsWith('/api/pilot/drills')) {
        w.calls.drills += 1;
        return w.drills();
      }
      if (url.includes('/progression/drill-instruction')) {
        return json(instructionFor(new URL(url, 'http://x').searchParams.get('assignment_id') ?? ''));
      }
      if (url.includes('/progression/assignments') && method === 'GET') return json({ items: ITEMS, workouts: [WORKOUT] });
      if (url.includes('/progression/gaps')) return json({ items: [GAP] });
      if (url.includes('/api/pilot/training-holds')) return json({ ok: true, holds: [] });
      return json({ items: [] });
    }) as unknown as typeof fetch;
  }

  const ROSTER = [
    { athlete_id: 'athlete-001', full_name: 'Rosa Delgado' },
    { athlete_id: 'ath-7b21', full_name: 'Sam Reyes' },
  ];

  const chosen = () =>
    Array.from(document.querySelectorAll('summary'))
      .filter((s) => /chosen for this block/.test(s.textContent ?? ''))
      .map((s) => s.textContent as string);
  const openLevels = () =>
    Array.from(document.querySelectorAll('details'))
      .filter((d) => d.open)
      .map((d) => d.querySelector(':scope > summary')?.textContent ?? '')
      .filter((t) => /\((A|B|C)\)|where to start/.test(t));

  async function openInstructions(name: string) {
    const button = await screen.findByRole('button', { name: `View instructions: ${name}` });
    await act(async () => {
      fireEvent.click(button);
    });
    await screen.findByRole('article', { name: 'Opened drill' });
  }

  afterEach(() => {
    jest.restoreAllMocks();
    takeArrivalAthlete(PROGRESSION_INTELLIGENCE_PAGE);
  });

  describe('item 1: the level the coach picked', () => {
    async function board() {
      start(newWorld());
      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      await act(async () => {
        fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: 'athlete-001' } });
      });
      await screen.findByRole('heading', { name: 'Assigned Drills (4)' });
    }

    test('two steps of one workout open at their own levels', async () => {
      await board();
      await openInstructions('Jab Ladder');
      expect(chosen()).toHaveLength(1);
      expect(chosen()[0]).toMatch(/\(A\)/);
      expect(openLevels()).toHaveLength(1);
      expect(openLevels()[0]).toMatch(/\(A\)/);

      await openInstructions('Body Sparring');
      expect(chosen()).toHaveLength(1);
      expect(chosen()[0]).toMatch(/\(C\)/);
      expect(openLevels()).toHaveLength(1);
      expect(openLevels()[0]).toMatch(/\(C\)/);
    });

    test('a step with no level opens at the starting level and chooses nothing', async () => {
      await board();
      await openInstructions('Skip Rope');
      expect(chosen()).toEqual([]);
      expect(openLevels()).toHaveLength(1);
      expect(openLevels()[0]).toMatch(/where to start/);
    });

    test('a drill that is not a step of a workout says its level on the list, and opens at the starting level', async () => {
      await board();
      // A step has its own line for it.
      expect(screen.getAllByText(/^Level: /).map((each) => each.textContent)).toEqual(['Level: Harder (C)']);
      await openInstructions('Heavy Bag');
      expect(chosen()).toEqual([]);
      expect(openLevels()[0]).toMatch(/where to start/);
    });
  });

  describe('item 3: a failed roster read', () => {
    const UNREAD = 'Your roster could not be loaded.';

    test('while the first read runs it says it is loading, and a gym with no athletes never says it failed', async () => {
      const w = newWorld();
      let answer: (r: Response) => void = () => {};
      w.roster = () => new Promise<Response>((resolve) => { answer = resolve; });
      start(w);
      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      expect(screen.getByText('Loading your roster…')).toBeTruthy();
      expect(screen.queryByText(UNREAD)).toBeNull();

      await act(async () => {
        answer(json({ items: [] }));
      });
      expect(screen.queryByText('Loading your roster…')).toBeNull();
      expect(screen.queryByText(UNREAD)).toBeNull();
      expect(screen.getByPlaceholderText(/Type the athlete/)).toBeTruthy();
    });

    test.each([
      ['a 500', () => json({}, 500)],
      ['a 403', () => json({}, 403)],
      ['a body that will not read', () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }) as unknown as Response],
    ])('%s says it could not load and keeps the typed-ID box', async (_name, answer) => {
      const w = newWorld();
      w.roster = async () => answer();
      start(w);
      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      expect(await screen.findByText(UNREAD)).toBeTruthy();
      expect(screen.getByPlaceholderText(/Type the athlete/)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    });

    test('a dropped connection says the same', async () => {
      const w = newWorld();
      w.roster = async () => { throw new TypeError('Failed to fetch'); };
      start(w);
      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      expect(await screen.findByText(UNREAD)).toBeTruthy();
    });

    test('the roster and the drill list fail separately, and Try again reads only the one that failed', async () => {
      const w = newWorld();
      w.roster = async () => json({}, 500);
      start(w);
      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      await screen.findByText(UNREAD);
      // The drill list answered: the assign form says nothing about it failing.
      w.roster = async () => json({ items: ROSTER });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      });
      await screen.findByRole('option', { name: 'Rosa Delgado' });
      expect(w.calls.drills).toBe(1);
      expect(w.calls.roster).toBe(2);
    });

    test('a drill list that fails does not mark the roster, and its Try again reads only the drills', async () => {
      const w = newWorld();
      w.roster = async () => json({ items: ROSTER });
      w.drills = async () => json({}, 500);
      start(w);
      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      await screen.findByRole('option', { name: 'Rosa Delgado' });
      expect(screen.queryByText(UNREAD)).toBeNull();
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Select Athlete'), { target: { value: 'athlete-001' } });
      });
      await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: 'Assign drill' }));
      });
      expect(await screen.findByText(/drill library did not load/)).toBeTruthy();
      w.drills = async () => json({ items: [] });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      });
      await waitFor(() => expect(screen.queryByText(/drill library did not load/)).toBeNull());
      expect(w.calls.roster).toBe(1);
      // The load, the form opening, and Try again.
      expect(w.calls.drills).toBe(3);
    });

    test('Try again that answers with athletes shows the roster, and the line goes', async () => {
      const w = newWorld();
      w.roster = async () => json({}, 500);
      start(w);
      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      await screen.findByText(UNREAD);
      w.roster = async () => json({ items: ROSTER });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      });
      expect(await screen.findByRole('option', { name: 'Rosa Delgado' })).toBeTruthy();
      expect(screen.queryByText(UNREAD)).toBeNull();
    });

    test('a coach who typed an athlete keeps that choice, and the roster picker shows it, when the retry answers', async () => {
      const w = newWorld();
      w.roster = async () => json({}, 500);
      start(w);
      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      await screen.findByText(UNREAD);
      await act(async () => {
        fireEvent.change(screen.getByPlaceholderText(/Type the athlete/), { target: { value: 'typed-id-9' } });
      });
      w.roster = async () => json({ items: ROSTER });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      });
      await screen.findByRole('option', { name: 'Rosa Delgado' });
      expect((screen.getByLabelText('Select Athlete') as HTMLSelectElement).value).toBe('typed-id-9');
    });

    test('an athlete handed over by a link still opens when the retry answers', async () => {
      const w = newWorld();
      w.roster = async () => json({}, 500);
      start(w);
      handOffArrivalAthlete('ath-7b21', PROGRESSION_INTELLIGENCE_PAGE);
      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      await screen.findByText(UNREAD);
      expect(screen.getByPlaceholderText(/Type the athlete/)).toBeTruthy();
      w.roster = async () => json({ items: ROSTER });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      });
      await waitFor(() => expect((screen.getByLabelText('Select Athlete') as HTMLSelectElement).value).toBe('ath-7b21'));
    });

    test('focus moves to the selector only when Try again had it as the answer came', async () => {
      const w = newWorld();
      w.roster = async () => json({}, 500);
      start(w);
      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      await screen.findByText(UNREAD);
      const button = screen.getByRole('button', { name: 'Try again' });
      button.focus();
      w.roster = async () => json({ items: ROSTER });
      await act(async () => {
        fireEvent.click(button);
      });
      await screen.findByRole('option', { name: 'Rosa Delgado' });
      expect(document.activeElement).toBe(screen.getByLabelText('Select Athlete'));
    });

    test('focus stays where the coach put it when Try again did not have it', async () => {
      const w = newWorld();
      w.roster = async () => json({}, 500);
      start(w);
      await act(async () => {
        render(<CoachProgressionIntelligencePage />);
      });
      await screen.findByText(UNREAD);
      w.roster = async () => json({ items: ROSTER });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      });
      await screen.findByRole('option', { name: 'Rosa Delgado' });
      expect(document.activeElement).not.toBe(screen.getByLabelText('Select Athlete'));
    });
  });
});
