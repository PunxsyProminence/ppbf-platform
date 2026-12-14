/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import type { AnnouncementItem } from './AnnouncementBanner';
import ParentHub from './ParentHub';

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 400,
    json: async () => body,
  } as unknown as Response;
}

function announcement(overrides: Partial<AnnouncementItem> = {}): AnnouncementItem {
  return {
    announcement_id: 'ann_1',
    message: 'Gym closed Monday for the holiday.',
    author_name: 'Coach J.',
    author_role: 'coach',
    created_at: '2026-07-30T12:00:00.000Z',
    placement: 'everywhere',
    kind: 'notice',
    active: true,
    starts_at: null,
    ends_at: null,
    ...overrides,
  };
}

function installFetch(
  announcements: () => Promise<Response> = async () => jsonResponse({ ok: true, announcements: [] }),
  safety: () => Promise<Response> = async () => jsonResponse({ ok: true, items: [] }),
  barrierReport: (init?: RequestInit) => Promise<Response> = async () => jsonResponse({ ok: true, note_id: 'note-1' }),
  messages: () => Promise<Response> = async () => jsonResponse({ ok: true, items: [] }),
  // The Attendance tab reads the shared scheduler. Answering it here keeps
  // these tests exercising the hub rather than its error path -- without this
  // branch the request hits the throw below, and every case in this file runs
  // with the schedule permanently 'failed'.
  scheduler: () => Promise<Response> = async () =>
    jsonResponse({ ok: true, classes: [], registrations: [], attendance: [] }),
): jest.Mock {
  const fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    // FC-06: the Messages tab's "Sent to your athlete" copy; none here.
    if (url.includes('/api/pilot/parent/athlete-messages')) return jsonResponse({ ok: true, items: [] });
    // W4 item 4: the guardian's own messages to the coach; none here.
    if (url.includes('/api/pilot/parent/family-threads')) return jsonResponse({ ok: true, items: [] });

    if (url.includes('/api/pilot/auth/session')) {
      return jsonResponse({ authenticated: true, account_id: 'acct_parent_1' });
    }
    if (url.includes('/api/pilot/athletes/list')) {
      return jsonResponse({
        items: [
          { athlete_id: 'ath_1', full_name: 'First Child' },
          { athlete_id: 'ath_2', full_name: 'Second Child' },
        ],
      });
    }
    if (url.includes('/api/pilot/announcements/get')) {
      return announcements();
    }
    if (url.includes('/api/pilot/parent/safety')) {
      return safety();
    }
    if (url.includes('/api/pilot/parent/barrier-report')) {
      return barrierReport(init);
    }
    if (url.includes('/api/pilot/parent/messages')) {
      return messages();
    }
    // This guardian's own opens (FC-08): none, so every message is new.
    if (url.includes('/api/pilot/parent/message-reads')) {
      return jsonResponse({ ok: true, items: [] });
    }
    if (url.includes('/api/pilot/scheduler')) {
      return scheduler();
    }
    if (url.includes('/api/pilot/parent/family-goals')) {
      const athleteId = new URL(url, 'http://localhost').searchParams.get('athlete_id');
      return jsonResponse({
        ok: true,
        items: [{ goal_id: `g-${athleteId}`, title: `Goal for ${athleteId}`, support_action: 'Drive.', target_date: null, state: 'active', completed_at: null, set_by: 'You', mine: true }],
      });
    }
    if (url.includes('/api/pilot/parent/resources')) {
      const athleteId = new URL(url, 'http://localhost').searchParams.get('athlete_id');
      return jsonResponse({
        ok: true,
        items: [{ resource_id: `r-${athleteId}`, title: `Resource for ${athleteId}`, summary: 'S.', resource_type: 'guide', destination_kind: 'internal', destination: '/help' }],
      });
    }

    throw new Error(`Unexpected fetch: ${url}`);
  });

  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

afterEach(() => {
  jest.restoreAllMocks();
  // The hub opens on the child remembered last (src/lib/chosenChild.ts); one
  // test's pick must not choose the next test's opening child.
  window.sessionStorage.clear();
  window.localStorage.clear();
});

// #1593 PH-11: the Resources tab is built, so its "not built yet" stamp is
// gone (F-019), and it reads the selected child's family resources, per child.
describe('resources on the parent hub', () => {
  test("the tab reads the selected child's resources and follows a switch", async () => {
    const fetchMock = installFetch();
    await act(async () => {
      render(<ParentHub />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resources' }));
    });

    expect(screen.queryByText(/no backend feed for parent resources/)).toBeNull();
    expect(screen.getByText('Resource for ath_1')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });
    expect(screen.queryByText('Resource for ath_1')).toBeNull();
    expect(screen.getByText('Resource for ath_2')).toBeInTheDocument();
    const reads = fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes('/parent/resources'));
    expect(reads.map((url) => new URL(url, 'http://localhost').searchParams.get('athlete_id'))).toEqual(['ath_1', 'ath_2']);
  });

  test("a sibling's resources are never shown under the other child while their read is still out", async () => {
    let releaseSecond: (() => void) | null = null;
    const fetchMock = installFetch();
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      if (String(input).includes('/parent/resources') && String(input).includes('athlete_id=ath_2')) {
        await new Promise<void>((resolve) => { releaseSecond = resolve; });
      }
      return answer(input, init);
    });
    await act(async () => {
      render(<ParentHub />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resources' }));
    });
    expect(screen.getByText('Resource for ath_1')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });
    expect(screen.queryByText('Resource for ath_1')).toBeNull();
    await act(async () => {
      releaseSecond?.();
    });
    expect(screen.getByText('Resource for ath_2')).toBeInTheDocument();
  });
});

// #1593 PH-06: the Family Goals tab is built, so its "not built yet" stamp is
// gone (F-019), and it reads the selected child's goals, per child.
describe('family goals on the parent hub', () => {
  test("the tab reads the selected child's goals and drops them on a switch", async () => {
    const fetchMock = installFetch();
    await act(async () => {
      render(<ParentHub />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Family Goals' }));
    });

    expect(screen.queryByText(/no backend feed for family goals/)).toBeNull();
    expect(screen.getByText('Goal for ath_1')).toBeInTheDocument();
    // Progress is Done or In progress with the date: no bar, no percentage
    // anywhere on the tab (the old placeholder drew both).
    const panel = screen.getByRole('list', { name: 'Family goals' }).closest('.panel-settle') as HTMLElement | null;
    expect(panel).not.toBeNull();
    expect(panel!.textContent).not.toMatch(/%/);
    expect(within(panel!).queryByRole('progressbar')).toBeNull();
    // A goal half-typed for one child is not left in the box for the sibling.
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Half-typed for the first child' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });
    expect(screen.getByLabelText('Goal')).toHaveValue('');
    expect(screen.queryByText('Goal for ath_1')).toBeNull();
    expect(screen.getByText('Goal for ath_2')).toBeInTheDocument();
    const goalReads = fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes('/family-goals'));
    expect(goalReads.map((url) => new URL(url, 'http://localhost').searchParams.get('athlete_id'))).toEqual(['ath_1', 'ath_2']);
  });
});

describe('parent hub child selector', () => {
  test('switching child does not refetch the roster or re-show the loading spinner', async () => {
    const fetchMock = installFetch();
    await act(async () => {
      render(<ParentHub />);
    });

    const rosterCalls = () =>
      fetchMock.mock.calls.filter((call) => String(call[0]).includes('/api/pilot/athletes/list')).length;
    expect(rosterCalls()).toBe(1);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });

    // The roster is the same list either way; refetching it made every child
    // switch flash the spinner and blank the selector.
    expect(rosterCalls()).toBe(1);
    expect(screen.queryByText(/Loading your children/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'First Child' })).not.toBeNull();
  });

  test('the first child is selected by default and switching selects the other child', async () => {
    installFetch();
    await act(async () => {
      render(<ParentHub />);
    });

    // The Overview's "Child Name" row went (scrub FAM-20): the child picker
    // already says whose hub this is, so the selection is read from it.
    expect(screen.getByRole('button', { name: 'First Child' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Second Child' })).toHaveAttribute('aria-pressed', 'false');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });

    expect(screen.getByRole('button', { name: 'Second Child' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'First Child' })).toHaveAttribute('aria-pressed', 'false');
  });
});

// REQUEST ORDERING ON THE FIGHT CARD.
//
// The card is the one object on this hub that carries a named child's identity
// -- their face, the ring name they wrote themselves, and the coach who is
// with them -- and it is refetched per selection while the child's NAME beside
// it comes from the roster and changes the instant the guardian taps. So when
// the two card reads race, the loser can land last and print one child's
// identity under their sibling's name. Not a stale field: the wrong child.
describe('request ordering when the guardian switches child', () => {
  function card(overrides: Record<string, unknown> = {}) {
    return {
      accountId: 'acct_child_1',
      displayName: 'First Child',
      initials: 'FC',
      ringName: 'Thunder',
      corner: 'red',
      cornerLabel: 'Red Corner',
      program: 'youth_mentorship',
      programLabel: 'Youth Mentorship',
      coachName: 'Coach Danielle',
      coachAccountId: 'acct_coach_1',
      coachPhotoAvailable: false,
      coachInitials: 'CD',
      timeAtGym: '1 year',
      photoAvailable: false,
      ...overrides,
    };
  }

  const SECOND_CARD = card({
    accountId: 'acct_child_2',
    displayName: 'Second Child',
    initials: 'SC',
    ringName: 'Lightning',
    corner: 'blue',
    cornerLabel: 'Blue Corner',
  });

  // The roster load reads every child's card once for the selector plate, so
  // the read this test holds open is the SECOND one for the first child --
  // the per-selection read that fills the card panel.
  function installCardFetch(firstChildCardAnswered: Promise<void>): jest.Mock {
    let firstChildCardReads = 0;
    const fetchMock = jest.fn(async (input: unknown) => {
      const url = String(input);
    // FC-06: the Messages tab's "Sent to your athlete" copy; none here.
    if (url.includes('/api/pilot/parent/athlete-messages')) return jsonResponse({ ok: true, items: [] });
    // W4 item 4: the guardian's own messages to the coach; none here.
    if (url.includes('/api/pilot/parent/family-threads')) return jsonResponse({ ok: true, items: [] });
      if (url.includes('/api/pilot/athletes/list')) {
        return jsonResponse({
          items: [
            { athlete_id: 'ath_1', full_name: 'First Child' },
            { athlete_id: 'ath_2', full_name: 'Second Child' },
          ],
        });
      }
      if (url.includes('/api/pilot/profile/card')) {
        if (url.includes('ath_1')) {
          firstChildCardReads += 1;
          if (firstChildCardReads > 1) await firstChildCardAnswered;
          return jsonResponse({ card: card() });
        }
        return jsonResponse({ card: SECOND_CARD });
      }
      if (url.includes('/api/pilot/announcements/get')) return jsonResponse({ ok: true, announcements: [] });
      if (url.includes('/api/pilot/parent/safety')) return jsonResponse({ ok: true, items: [] });
      if (url.includes('/api/pilot/parent/messages')) return jsonResponse({ ok: true, items: [] });
      return jsonResponse({ ok: true, items: [] });
    });

    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  test("a slow card read for the child left behind never renders under the selected child's name", async () => {
    let releaseFirstChildCard: () => void = () => {};
    const firstChildCardAnswered = new Promise<void>((resolve) => {
      releaseFirstChildCard = resolve;
    });
    installCardFetch(firstChildCardAnswered);

    await act(async () => {
      render(<ParentHub />);
    });

    // The first child is selected by default and their card read is still open.
    expect(screen.queryByLabelText('Fight card for First Child')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });

    expect(screen.getByLabelText('Fight card for Second Child')).toBeTruthy();

    // The first child's card finally arrives -- last, and for a child the
    // guardian is no longer looking at.
    await act(async () => {
      releaseFirstChildCard();
    });

    expect(screen.queryByLabelText('Fight card for First Child')).toBeNull();
    expect(screen.queryByText('“Thunder”')).toBeNull();
    expect(screen.getByLabelText('Fight card for Second Child')).toBeTruthy();
    expect(screen.getByText('“Lightning”')).toBeTruthy();
  });

  test("the previous child's card does not hang over the new name while the new read is open", async () => {
    // The mirror image: the first child's card has already landed, and the
    // SECOND child's read is the slow one. A card left on screen through the
    // switch would be the same wrong-child claim, just reached the other way,
    // so the card is matched against the current selection at render.
    let releaseSecondChildCard: () => void = () => {};
    const secondChildCardAnswered = new Promise<void>((resolve) => {
      releaseSecondChildCard = resolve;
    });
    let secondChildCardReads = 0;
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
    // FC-06: the Messages tab's "Sent to your athlete" copy; none here.
    if (url.includes('/api/pilot/parent/athlete-messages')) return jsonResponse({ ok: true, items: [] });
    // W4 item 4: the guardian's own messages to the coach; none here.
    if (url.includes('/api/pilot/parent/family-threads')) return jsonResponse({ ok: true, items: [] });
      if (url.includes('/api/pilot/athletes/list')) {
        return jsonResponse({
          items: [
            { athlete_id: 'ath_1', full_name: 'First Child' },
            { athlete_id: 'ath_2', full_name: 'Second Child' },
          ],
        });
      }
      if (url.includes('/api/pilot/profile/card')) {
        if (url.includes('ath_2')) {
          secondChildCardReads += 1;
          if (secondChildCardReads > 1) await secondChildCardAnswered;
          return jsonResponse({ card: SECOND_CARD });
        }
        return jsonResponse({ card: card() });
      }
      return jsonResponse({ ok: true, items: [] });
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<ParentHub />);
    });

    expect(screen.getByLabelText('Fight card for First Child')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });

    // Nothing claimed about the newly selected child yet: no card at all is
    // the honest state, and it is what a failed card read already looks like.
    expect(screen.queryByLabelText('Fight card for First Child')).toBeNull();
    expect(screen.queryByText('“Thunder”')).toBeNull();

    await act(async () => {
      releaseSecondChildCard();
    });

    expect(screen.getByLabelText('Fight card for Second Child')).toBeTruthy();
  });
});

// The hub asks for its own surface. 'parent_hub' is the placement an author
// chooses to reach guardians specifically, and the server's read includes
// 'everywhere' with any placement, so gym-wide items still arrive.
describe('authored announcements on the parent hub', () => {
  function announcementRequests(fetchMock: jest.Mock): Array<Record<string, unknown>> {
    return fetchMock.mock.calls
      .filter((call) => String(call[0]).includes('/api/pilot/announcements/get'))
      .map((call) => JSON.parse(String((call[1] as RequestInit | undefined)?.body ?? '{}')) as Record<string, unknown>);
  }

  test('the hub asks for the parent surface', async () => {
    const fetchMock = installFetch();
    await act(async () => {
      render(<ParentHub />);
    });

    const requests = announcementRequests(fetchMock);
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.placement).toBe('parent_hub');
    }
    expect(requests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'notice' }),
        expect.objectContaining({ kind: 'motivation' }),
      ]),
    );
  });

  test('a live gym-wide notice reaches the parent', async () => {
    installFetch(async () => jsonResponse({ ok: true, announcements: [announcement()] }));
    await act(async () => {
      render(<ParentHub />);
    });

    expect(screen.queryByText('Gym closed Monday for the holiday.')).not.toBeNull();
  });

  // FC-07 (#1542, Q-1 A): announcements are a section of their own, labelled
  // as posted for every family; the Messages tab holds only what was written
  // to this family, and neither shows the other's items.
  test('a gym announcement is labelled for every family and kept out of the Messages tab', async () => {
    installFetch(
      async () => jsonResponse({ ok: true, announcements: [announcement()] }),
      undefined,
      undefined,
      async () => jsonResponse({
        ok: true,
        items: [{ note_id: 'msg-1', athlete_id: 'ath_1', athlete_name: 'First Child', note_text: 'Bring a mouthguard Thursday.', created_at: '2026-07-30T12:00:00.000Z', sender_role: 'coach', task: null }],
      }),
    );
    await act(async () => {
      render(<ParentHub />);
    });

    const notices = screen.getByRole('region', { name: 'Gym announcements' });
    expect(notices.textContent).toContain('Posted for every family at the gym, not a message to you.');
    expect(notices.textContent).toContain('Gym closed Monday for the holiday.');
    expect(notices.textContent).not.toContain('Bring a mouthguard Thursday.');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Messages' }));
    });
    expect(screen.getByText('HELP: Messages from the coaches')).toBeTruthy();
    expect(screen.getByText(/What the coaches and gym staff wrote to your family about your child\. You can reply under a message, or write to the coach first\. Gym announcements for every family are at the top of the hub\./)).toBeTruthy();
    expect(screen.getAllByText('Bring a mouthguard Thursday.')).toHaveLength(1);
    expect(screen.getAllByText('Gym closed Monday for the holiday.')).toHaveLength(1);
    expect(notices.contains(screen.getByText('Bring a mouthguard Thursday.'))).toBe(false);
    // The help, opened, says what a guardian can actually do here.
    await act(async () => {
      fireEvent.click(screen.getByText('HELP: Messages from the coaches'));
    });
    expect(screen.getByText('Reply under a message to answer the gym')).toBeTruthy();
    expect(screen.getByText('Tick a to-do as Done when it is done')).toBeTruthy();
    expect(screen.queryByText('Ask questions about training')).toBeNull();
  });

  test('the Messages tab opens the coaches\' messages; the Overview no longer repeats it as a button', async () => {
    installFetch();
    await act(async () => {
      render(<ParentHub />);
    });

    // The Quick Action "View Messages from the Coaches" only switched to this
    // tab, which is in the row above, so it went (scrub FAM-05).
    expect(screen.queryByRole('button', { name: 'View Messages from the Coaches' })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Messages' }));
    });
    expect(screen.getByText('HELP: Messages from the coaches')).toBeTruthy();
  });

  test('nothing live leaves no heading and no empty box behind', async () => {
    installFetch();
    await act(async () => {
      render(<ParentHub />);
    });

    expect(screen.queryByText('Gym announcements')).toBeNull();
    expect(screen.queryByText('From the Gym')).toBeNull();
  });

  test('a failed announcements read leaves the rest of the hub working', async () => {
    installFetch(async () => {
      throw new Error('announcements offline');
    });
    await act(async () => {
      render(<ParentHub />);
    });

    expect(screen.queryByText('Gym announcements')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Second Child' })).not.toBeNull();
  });
});

// Capabilities #93/#167: the hub previously never linked to /parent/safety
// or /parent/consent (both already built, #84/T-008) even though those
// pages link back to it -- a pure aggregation gap, no new schema.
describe('Safety & Consent card on the parent hub', () => {
  test('links to both surfaces are always present', async () => {
    installFetch();
    await act(async () => {
      render(<ParentHub />);
    });

    expect(screen.getByRole('link', { name: 'View Safety Status' })).toHaveAttribute('href', '/parent/safety');
    expect(screen.getByRole('link', { name: 'Manage Consent' })).toHaveAttribute('href', '/parent/consent');
  });

  test('nothing to flag reads as a plain, non-alarming prompt', async () => {
    installFetch(undefined, async () => jsonResponse({ ok: true, items: [{ athlete_id: 'ath_1', hold: null, gates: [] }] }));
    await act(async () => {
      render(<ParentHub />);
    });

    expect(screen.getByText(/Check your child.s active training-hold and safety-gate status/)).toBeDefined();
    expect(screen.queryByText(/active training hold/)).toBeNull();
  });

  test('an active hold and a flagged gate are summarized without staff detail', async () => {
    installFetch(
      undefined,
      async () =>
        jsonResponse({
          ok: true,
          items: [
            {
              athlete_id: 'ath_1',
              hold: { scope: 'full', athlete_explanation: 'Taking a short break.', lift_condition_text: '', placed_at: '2026-08-01T00:00:00Z', expires_at: null },
              gates: [{ gate_key: 'contact_medical_clearance', name: 'Contact Requires Medical Clearance', category: 'medical', outcome: 'flagged', evaluated_at: '2026-08-01T00:00:00Z' }],
            },
          ],
        }),
    );
    await act(async () => {
      render(<ParentHub />);
    });

    expect(screen.getByText(/Your child: 1 active training hold, 1 gate awaiting clearance\./)).toBeDefined();
    expect(screen.getByText(/This is not a punishment/)).toBeDefined();
    // Never staff detail -- reason_text/reason_category never leave the server.
    expect(screen.queryByText('Taking a short break.')).toBeNull();
  });

  // UXB-24: a failed read used to print the same neutral prompt as a read that
  // answered with nothing to flag. It now says the check did not answer.
  test('a failed safety read leaves the rest of the hub working and says the check did not answer', async () => {
    installFetch(undefined, async () => {
      throw new Error('safety summary offline');
    });
    await act(async () => {
      render(<ParentHub />);
    });

    expect(screen.getByRole('link', { name: 'View Safety Status' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Second Child' })).not.toBeNull();
    expect(screen.getByText("Couldn't check right now. Use View Safety Status to see it.")).toBeDefined();
    expect(screen.queryByText(/Check your child.s active training-hold and safety-gate status/)).toBeNull();
  });

  test('a refused safety read says the check did not answer, not the all-quiet prompt', async () => {
    installFetch(undefined, async () => jsonResponse({ error: 'nope' }, false));
    await act(async () => {
      render(<ParentHub />);
    });

    expect(screen.getByText("Couldn't check right now. Use View Safety Status to see it.")).toBeDefined();
    expect(screen.queryByText(/Check your child.s active training-hold and safety-gate status/)).toBeNull();
  });

  test('a safety read still in flight reads as checking, not as nothing to report', async () => {
    installFetch(undefined, () => new Promise<Response>(() => {}));
    await act(async () => {
      render(<ParentHub />);
    });

    expect(screen.getByText('Checking safety status')).toBeDefined();
    expect(screen.queryByText(/Check your child.s active training-hold and safety-gate status/)).toBeNull();
    expect(screen.queryByText(/Couldn.t check right now/)).toBeNull();
  });
});

// Capabilities #95/#96: no parent-facing write path existed for a
// guardian-reported home or transportation barrier -- this is the new one,
// on the Parent Floor tab.
describe('Report a Barrier (#95/#96)', () => {
  async function openParentFloor() {
    await act(async () => {
      render(<ParentHub />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Parent Floor' }));
    });
  }

  test('two presses of Send to Coach in the same tick send one report (#1529)', async () => {
    let finish: ((value: Response) => void) | null = null;
    const fetchMock = installFetch(
      undefined,
      undefined,
      () => new Promise<Response>((resolve) => { finish = resolve; }),
    );
    await openParentFloor();
    fireEvent.change(screen.getByLabelText("What's going on"), { target: { value: 'No ride most weeknights.' } });
    const send = screen.getByRole('button', { name: 'Send to Coach' });

    await act(async () => {
      fireEvent.click(send);
      fireEvent.click(send);
    });
    await act(async () => {
      finish?.(jsonResponse({ ok: true, note_id: 'note-1' }));
    });

    const reports = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/pilot/parent/barrier-report'));
    expect(reports).toHaveLength(1);
  });

  test('defaults to Home and posts athleteId/barrierType/description', async () => {
    const fetchMock = installFetch();
    await openParentFloor();

    fireEvent.change(screen.getByLabelText("What's going on"), { target: { value: 'No ride most weeknights.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to Coach' }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/parent/barrier-report'));
      expect(call).toBeDefined();
    });

    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/parent/barrier-report'));
    const body = JSON.parse(String((call?.[1] as RequestInit).body));
    expect(body).toEqual({ athleteId: 'ath_1', barrierType: 'home', description: 'No ride most weeknights.' });

    await screen.findByText("Sent to your child's coach.");
  });

  test('switching to Transportation changes the posted barrierType', async () => {
    const fetchMock = installFetch();
    await openParentFloor();

    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'transportation' } });
    fireEvent.change(screen.getByLabelText("What's going on"), { target: { value: 'Car broke down.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to Coach' }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/parent/barrier-report'));
      expect(call).toBeDefined();
    });

    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/parent/barrier-report'));
    const body = JSON.parse(String((call?.[1] as RequestInit).body));
    expect(body.barrierType).toBe('transportation');
  });

  test('the description clears after a successful send', async () => {
    installFetch();
    await openParentFloor();

    const textarea = screen.getByLabelText("What's going on") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Something.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to Coach' }));

    await waitFor(() => expect(textarea.value).toBe(''));
  });

  test('an empty description does not submit', async () => {
    const fetchMock = installFetch();
    await openParentFloor();

    fireEvent.click(screen.getByRole('button', { name: 'Send to Coach' }));

    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/pilot/parent/barrier-report'))).toBe(false);
  });

  test('a failed send shows the error, not a false success message', async () => {
    installFetch(undefined, undefined, async () => jsonResponse({ error: 'Forbidden' }, false));
    await openParentFloor();

    fireEvent.change(screen.getByLabelText("What's going on"), { target: { value: 'Something.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to Coach' }));

    await screen.findByText('Forbidden');
    expect(screen.queryByText("Sent to your child's coach.")).toBeNull();
  });

  // UXB-23: success and failure used to share one unmarked line.
  test('a sent report is a status line and a failed one is an alert', async () => {
    let answer = jsonResponse({ ok: true, note_id: 'note-1' });
    installFetch(undefined, undefined, async () => answer);
    await openParentFloor();

    // Scoped to the barrier card: a status or alert elsewhere on the hub must
    // neither break nor satisfy this.
    const card = within(screen.getByText('Report a Barrier').closest('div') as HTMLElement);

    fireEvent.change(card.getByLabelText("What's going on"), { target: { value: 'Something.' } });
    fireEvent.click(card.getByRole('button', { name: 'Send to Coach' }));
    expect((await card.findByRole('status')).textContent).toBe("Sent to your child's coach.");

    answer = jsonResponse({ error: 'Forbidden' }, false);
    fireEvent.change(card.getByLabelText("What's going on"), { target: { value: 'Again.' } });
    fireEvent.click(card.getByRole('button', { name: 'Send to Coach' }));
    expect((await card.findByRole('alert')).textContent).toBe('Forbidden');
    expect(card.queryByRole('status')).toBeNull();
  });
});

// Capability #90, read side: the Messages tab previously showed hardcoded
// mock data behind a permanent "PLANNED | NOT YET IMPLEMENTED" notice --
// this is the real feed from GET /api/pilot/parent/messages.
describe('Messages tab (#90)', () => {
  async function openMessages() {
    await act(async () => {
      render(<ParentHub />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Messages' }));
    });
  }

  test('no messages reads as a plain empty state, not fabricated content', async () => {
    installFetch();
    await openMessages();

    // The default mock ANSWERS with zero messages, so this empty state is a
    // real observation. Its counterpart -- the read that never answered -- is
    // the test three below, and the two must not print the same sentence.
    expect(screen.getByText('No messages yet.')).toBeDefined();
  });

  test('a real message renders with the sending role and the child it concerns', async () => {
    installFetch(undefined, undefined, undefined, async () =>
      jsonResponse({
        ok: true,
        items: [
          {
            note_id: 'note-1',
            athlete_id: 'ath_1',
            athlete_name: 'First Child',
            sender_role: 'coach',
            note_text: 'Great effort at practice this week!',
            created_at: '2026-08-01T23:15:00.000Z',
          },
        ],
      }),
    );
    await openMessages();

    expect(await screen.findByText('Great effort at practice this week!')).toBeDefined();
    expect(screen.getByText('First Child', { selector: 'h4' })).toBeDefined();
    expect(screen.getByText('From Coach')).toBeDefined();
  });

  test('a failed messages read leaves the rest of the hub working', async () => {
    installFetch(undefined, undefined, undefined, async () => {
      throw new Error('messages offline');
    });
    await openMessages();

    expect(screen.getByText(/your messages have not loaded/i)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Second Child' })).not.toBeNull();
  });

  // A FAILED READ IS NOT AN EMPTY INBOX, AND THE TAB USED TO SAY IT WAS.
  //
  // `messagesLoaded` stays false when GET /api/pilot/parent/messages does not
  // answer -- the effect swallows the failure so the rest of the hub keeps
  // working -- and this tab rendered that as "No messages yet.", which tells a
  // guardian the gym has written nothing to them, as a fact, when nobody
  // knows. The summary tile above already drew this distinction; the tab did
  // not, and it is the surface a guardian actually reads for messages.
  //
  // WATCHED TO FAIL, 2026-08-25: drop the `!messagesLoaded` branch and this
  // goes red on the sentence, both halves of it.
  test('a failed read never renders as "No messages yet."', async () => {
    installFetch(undefined, undefined, undefined, async () => {
      throw new Error('messages offline');
    });
    await openMessages();

    expect(screen.queryByText('No messages yet.')).toBeNull();
    expect(screen.getByText(/This is not an empty inbox\./i)).toBeDefined();
  });

  // UXB-13: a read still in flight used to print "Unavailable - your messages
  // have not loaded", which claims a failure nobody has observed.
  test('a messages read still in flight reads as loading, not as unavailable or empty', async () => {
    installFetch(undefined, undefined, undefined, () => new Promise<Response>(() => {}));
    await openMessages();

    expect(screen.getByText('Reading your messages')).toBeDefined();
    expect(screen.queryByText(/your messages have not loaded/i)).toBeNull();
    expect(screen.queryByText('No messages yet.')).toBeNull();
  });

  // A refusal is a failed read too: the effect returns early on !response.ok
  // without setting messagesLoaded, so the tab must not call that empty
  // either.
  test('a refused messages read is not an empty inbox either', async () => {
    installFetch(undefined, undefined, undefined, async () => jsonResponse({ error: 'nope' }, false));
    await openMessages();

    expect(screen.queryByText('No messages yet.')).toBeNull();
    expect(screen.getByText(/your messages have not loaded/i)).toBeDefined();
  });

  // Replies are built (#1542, FC-03): the old disabled "Send Message
  // (unavailable)" block is gone, and an empty inbox offers no reply box.
  test('the disabled placeholder reply block is gone', async () => {
    installFetch();
    await openMessages();

    expect(screen.queryByRole('button', { name: 'Send Message (unavailable)' })).toBeNull();
    expect(screen.queryByText('Reply to Coach')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send reply' })).toBeNull();
  });
});

// The summary tiles' honesty rule: null means "no feed answered", and it must
// never render as a number. The distinction matters most at zero -- "0 tasks
// due" tells a parent nothing is expected of them, which is a claim, not a
// default.
describe('summary tile honesty', () => {
  function tileValue(label: string): string {
    // A tile label may also be a tab button; the tile's label is the <p>. A tile
    // that counts the selected child alone names the child after it (FAM-12).
    const labelElement = screen
      .getAllByText((_, element) => element?.tagName === 'P' && (element.textContent === label || (element.textContent ?? '').startsWith(`${label} · `)))
      .find((element) => element.tagName === 'P');
    const tile = labelElement?.parentElement;
    return tile?.textContent?.replace(labelElement?.textContent ?? label, '').trim() ?? '';
  }

  test('Upcoming counts from the answered schedule read and Parent Floor tasks from the answered messages read (a real zero on both here)', async () => {
    installFetch();
    await act(async () => {
      render(<ParentHub />);
    });

    // Parent Floor tasks reads the messages feed (lane P6): zero tasks with a due
    // date is an observation once that read answered. The unanswered case
    // is pinned in parentHubTasks.test.tsx. Named per child (AS-9 Q4 = A).
    expect(tileValue('Parent Floor tasks')).toBe('First 0 · Second 0');
    // The schedule answered with nothing booked for this child: a real zero.
    // The unanswered case is pinned in parentHubSummary.test.tsx.
    expect(tileValue('Upcoming')).toBe('0');
  });

  test('a failed messages read renders the New messages tile as Unavailable, not as 0', async () => {
    installFetch(undefined, undefined, undefined, async () => {
      throw new Error('messages offline');
    });
    await act(async () => {
      render(<ParentHub />);
    });

    expect(tileValue('New messages')).toBe('Unavailable');
  });

  test('a messages read that answered keeps its real count -- including a real zero', async () => {
    installFetch();
    await act(async () => {
      render(<ParentHub />);
    });

    // The default mock answers with zero messages; that zero is an
    // observation, not a fabrication, and stays a number, for each child.
    expect(tileValue('New messages')).toBe('First 0 · Second 0');
  });

  test('a message that arrived, not yet opened, is counted on the tile', async () => {
    installFetch(undefined, undefined, undefined, async () =>
      jsonResponse({
        ok: true,
        items: [
          { note_id: 'n1', note_text: 'Great week.', created_at: '2026-08-10T12:00:00.000Z', reporter_role: 'coach', athlete_id: 'ath_1', athlete_name: 'First Child' },
          { note_id: 'n2', note_text: 'See you Friday.', created_at: '2026-08-11T12:00:00.000Z', reporter_role: 'coach', athlete_id: 'ath_1', athlete_name: 'First Child' },
        ],
      }));
    await act(async () => {
      render(<ParentHub />);
    });

    expect(tileValue('New messages')).toBe('First 2 · Second 0');
  });
});

// useTabParam keeps the open tab in the address (lane AS4-4D4E, AS-4 part 4e),
// and jsdom keeps the address from one test to the next, so each test starts
// from a clean one.
afterEach(() => {
  window.history.replaceState(null, '', '/');
});

// WRONGREC-1 (3D-F1): a barrier report typed about one child is never filed
// on a sibling's record. Choosing another child shows an empty form; a send
// that answers after the switch is not shown as the new child's.
describe('WRONGREC-1 the barrier report belongs to the child it was typed for', () => {
  async function openParentFloor() {
    await act(async () => {
      render(<ParentHub />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Parent Floor' }));
    });
  }

  test('WRONGREC-1 switching child empties the form, and the next send carries nothing of the first', async () => {
    const fetchMock = installFetch();
    await openParentFloor();
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'transportation' } });
    fireEvent.change(screen.getByLabelText("What's going on"), { target: { value: 'About the first child.' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });
    expect((screen.getByLabelText('Type') as HTMLSelectElement).value).toBe('home');
    expect((screen.getByLabelText("What's going on") as HTMLTextAreaElement).value).toBe('');

    // Send pressed now sends nothing: the form for the second child is empty.
    fireEvent.click(screen.getByRole('button', { name: 'Send to Coach' }));
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/pilot/parent/barrier-report'))).toBe(false);

    fireEvent.change(screen.getByLabelText("What's going on"), { target: { value: 'About the second child.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to Coach' }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/pilot/parent/barrier-report'))).toBe(true);
    });
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/parent/barrier-report'));
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({
      athleteId: 'ath_2', barrierType: 'home', description: 'About the second child.',
    });
  });

  test('WRONGREC-1 a send that answers after the switch: a success is not shown, a failure says so in the ruled words', async () => {
    let finish: ((value: Response) => void) | null = null;
    installFetch(undefined, undefined, () => new Promise<Response>((resolve) => { finish = resolve; }));
    await openParentFloor();
    const card = () => within(screen.getByText('Report a Barrier').closest('div') as HTMLElement);

    fireEvent.change(card().getByLabelText("What's going on"), { target: { value: 'About the first child.' } });
    await act(async () => {
      fireEvent.click(card().getByRole('button', { name: 'Send to Coach' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });
    await act(async () => {
      finish?.(jsonResponse({ error: 'Forbidden' }, false));
    });
    expect((await card().findByRole('alert')).textContent).toBe(
      'Something you submitted for the child you were on before did not go through. Go back to them and check.',
    );

    // A success for the first child never reads as sent for the second.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'First Child' }));
    });
    fireEvent.change(card().getByLabelText("What's going on"), { target: { value: 'Again, first child.' } });
    await act(async () => {
      fireEvent.click(card().getByRole('button', { name: 'Send to Coach' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });
    await act(async () => {
      finish?.(jsonResponse({ ok: true, note_id: 'note-2' }));
    });
    expect(card().queryByText("Sent to your child's coach.")).toBeNull();
  });
});
