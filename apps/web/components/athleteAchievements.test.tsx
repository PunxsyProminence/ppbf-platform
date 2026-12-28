/**
 * @jest-environment jsdom
 */

/**
 * THE PANEL AS EACH OF THE THREE READERS SEES IT.
 *
 * A fitness-only member, who must find a whole path rather than a boxing ladder
 * with the fighting greyed out. An athlete crossing something, who must get the
 * one ceremony this application has rather than a second one invented for
 * achievements. And a parent, who must be told the same facts in the words they
 * actually came to hear.
 *
 * The fourth reader is the one nobody wants: a kid comparing themselves to the
 * kid next to them. Nothing rendered here gives them anything to compare.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { resetAchievementCeremonyMemory } from './achievementCeremony';
import AthleteAchievements from './AthleteAchievements';

const played: string[] = [];

jest.mock('./useGymSound', () => ({
  __esModule: true,
  default: () => ({
    enabled: false,
    ready: false,
    status: 'off' as const,
    play: (name: string) => {
      played.push(name);
      return false;
    },
    setEnabled: async () => false,
  }),
}));

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, json: async () => body } as unknown as Response;
}

let program = 'fitness';
let completedSessions = 0;
let awards: Array<{ milestone_key: string; awarded_by_role: string; note: string; awarded_at: string }> = [];
let recognitions: Array<Record<string, unknown>> = [];
let mentorships: Array<Record<string, unknown>> = [];
let milestonesFail = false;
let recognitionFail = false;
let mentorshipStatus = 200;

beforeEach(() => {
  played.length = 0;
  window.localStorage.clear();
  resetAchievementCeremonyMemory();
  program = 'fitness';
  completedSessions = 0;
  awards = [];
  recognitions = [];
  mentorships = [];
  milestonesFail = false;
  recognitionFail = false;
  mentorshipStatus = 200;

  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/achievements/milestones')) {
      if (milestonesFail) return jsonResponse({ error: 'no' }, false);
      return jsonResponse({
        ok: true,
        program,
        completed_sessions: completedSessions,
        items: awards,
      });
    }
    if (url.includes('/achievements/recognition')) {
      if (recognitionFail) return jsonResponse({ error: 'no' }, false);
      return jsonResponse({ ok: true, items: recognitions });
    }
    if (url.includes('/achievements/mentorships')) {
      if (mentorshipStatus !== 200) return { ok: false, status: mentorshipStatus, json: async () => ({}) } as unknown as Response;
      return jsonResponse({ ok: true, items: mentorships });
    }
    return jsonResponse({});
  }) as unknown as typeof fetch;
});

async function renderPanel(props: Partial<React.ComponentProps<typeof AthleteAchievements>> = {}) {
  const view = render(<AthleteAchievements athleteId="ath_1" {...props} />);
  await waitFor(() => {
    expect(screen.getByText(/Earned milestones stay\./)).toBeTruthy();
  });
  return view;
}

describe('a fitness-only member gets a complete path', () => {
  it('shows four full tracks and no competition track at all', async () => {
    const { container } = await renderPanel();

    for (const track of ['Showing Up', 'Engine', 'Craft', 'The Room']) {
      expect(screen.getByRole('region', { name: track })).toBeTruthy();
    }

    // ABSENT, not greyed out. A rendered rung somebody can never reach tells
    // them they are the incomplete version of somebody else; a rung the
    // renderer was never handed cannot.
    expect(screen.queryByRole('region', { name: 'Competition' })).toBeNull();
    expect(container.textContent).not.toContain('First bout');
    expect(container.textContent).not.toContain('sparring');
  });

  it('never says why something is not earned yet', async () => {
    const { container } = await renderPanel();
    const text = (container.textContent ?? '').toLowerCase();
    // If an unearned entry could carry a reason, its absence would be readable
    // backwards as "not cleared", "not allowed", "not good enough".
    for (const word of ['locked', 'not cleared', 'requires', 'eligible', 'unlock', 'restricted']) {
      expect(text).not.toContain(word);
    }
  });

  it('shows a competitive athlete the same four plus one, not a different system', async () => {
    program = 'competitive';
    await renderPanel();

    for (const track of ['Showing Up', 'Engine', 'Craft', 'The Room', 'Competition']) {
      expect(screen.getByRole('region', { name: track })).toBeTruthy();
    }
  });
});

describe('an absence takes nothing away', () => {
  it('holds everything earned when the count stops moving', async () => {
    // Forty sessions and two marked milestones, then months out under the
    // safety gate. What they hold is what they held.
    completedSessions = 40;
    awards = [
      { milestone_key: 'conditioning.mile_unbroken', awarded_by_role: 'self', note: '', awarded_at: '2026-02-01' },
      { milestone_key: 'community.helped_someone_new', awarded_by_role: 'coach', note: '', awarded_at: '2026-02-08' },
    ];

    const { container, rerender } = await renderPanel();
    const before = (container.textContent ?? '').match(/✓/g)?.length ?? 0;
    expect(before).toBeGreaterThan(0);

    // Re-render months later with the identical ledger: nothing has decayed,
    // nothing has expired, and no copy anywhere mentions the gap.
    await act(async () => {
      rerender(<AthleteAchievements athleteId="ath_1" />);
    });

    const after = (container.textContent ?? '').match(/✓/g)?.length ?? 0;
    expect(after).toBe(before);
    const text = (container.textContent ?? '').toLowerCase();
    for (const word of ['streak', 'expired', 'lapsed', 'missed', 'in a row', 'consecutive']) {
      expect(text).not.toContain(word);
    }
  });
});

describe('the ceremony is the one this application already has', () => {
  it('presses nothing the first time it sees somebody, however much is on the record', async () => {
    completedSessions = 90;
    awards = [{ milestone_key: 'craft.jab_lands_clean', awarded_by_role: 'coach', note: '', awarded_at: '2026-01-01' }];

    const { container } = await renderPanel();

    // Opening it on a new phone crosses nothing -- they are looking at history.
    expect(container.querySelector('.tcard-seal-slot--pressed')).toBeNull();
    expect(container.querySelector('.tcard-earned')).toBeNull();
    expect(played).toEqual([]);
  });

  it('presses the seal, says it in words, and rings once on the crossing', async () => {
    completedSessions = 4;
    const { container, rerender } = await renderPanel();
    expect(played).toEqual([]);

    // The fifth session lands.
    completedSessions = 5;
    await act(async () => {
      rerender(<AthleteAchievements athleteId="ath_1" key="reload" />);
    });

    await waitFor(() => {
      expect(container.querySelector('.tcard-earned')).not.toBeNull();
    });

    // Law 3 and rule 2 of the sound system: the words carry the whole message
    // on their own, for the volume-down and the screen reader.
    const note = container.querySelector('.tcard-earned');
    expect(note?.getAttribute('role')).toBe('status');
    expect(note?.textContent).toContain('5 sessions logged');
    expect(container.querySelector('.tcard-seal-slot--pressed')).not.toBeNull();
    expect(played).toEqual(['bell']);
  });
});

describe('what a coach said lands here, reading like a person said it', () => {
  it('shows the sentence, the coach\'s name, and the day', async () => {
    recognitions = [{
      recognition_id: 'r1',
      coach_display_name: 'Coach Jason',
      kind: 'showed_up_hard_day',
      note: 'Best round you have had.',
      created_at: '2026-07-30T18:00:00.000Z',
    }];

    const { container } = await renderPanel();

    expect(container.textContent).toContain('You showed up on a day it would have been easy not to.');
    expect(container.textContent).toContain('Best round you have had.');
    expect(container.textContent).toContain('Coach Jason');
    expect(container.textContent).toContain('Jul 30, 2026');
  });

  // F-045. A note sent at 10:52 PM gym time on October 11 is October 12 in
  // UTC; the athlete's page printed the UTC day, the parent's the gym day.
  it('dates a note by the gym day, not the UTC day', async () => {
    recognitions = [{
      recognition_id: 'r-late',
      coach_display_name: 'Coach Jason',
      kind: 'showed_up_hard_day',
      note: 'Late note.',
      created_at: '2026-10-12T02:52:00.000Z',
    }];

    const { container } = await renderPanel();

    expect(container.textContent).toContain('Oct 11, 2026');
    expect(container.textContent).not.toContain('Oct 12, 2026');
  });

  it('says it is empty rather than pretending, and never counts it', async () => {
    const { container } = await renderPanel();
    expect(container.textContent).toContain('This fills up when a coach catches you doing something right.');
    // No tally beside the heading -- a number of compliments is the one figure
    // on this panel that two kids would immediately compare.
    expect(container.textContent).not.toMatch(/\d+\s+recognitions?/i);
  });

  it('says the notes could not be loaded, not that there are none, when that read fails', async () => {
    recognitionFail = true;
    const { container } = await renderPanel();
    expect(container.textContent).toContain('could not be loaded just now');
    expect(container.textContent).not.toContain('Nothing here yet');
    // One quiet line, not a banner over the wall.
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('mentorship is visible from both ends', () => {
  it('reads one way for the mentor and the other for the mentee', async () => {
    mentorships = [
      {
        mentorship_id: 'm1',
        mentor_athlete_id: 'ath_1',
        mentor_name: 'Ada Rivera',
        mentee_athlete_id: 'ath_9',
        mentee_name: 'Sam Doyle',
        started_on: '2026-03-01',
        ended_on: null,
      },
      {
        mentorship_id: 'm2',
        mentor_athlete_id: 'ath_4',
        mentor_name: 'Marcus Bell',
        mentee_athlete_id: 'ath_1',
        mentee_name: 'Ada Rivera',
        started_on: '2026-01-05',
        ended_on: null,
      },
    ];

    const { container } = await renderPanel();
    expect(container.textContent).toContain('You mentor Sam Doyle');
    expect(container.textContent).toContain('Marcus Bell mentors you');
  });

  // Jason 2026-12-26: "Until it is confirmed, families see 'your partner' with no name."
  it.each([
    ['athlete', ['You mentor your partner', 'Your partner mentors you']],
    ['family', ['Mentors your partner', 'Your partner mentors them']],
  ] as const)('says "your partner" when the server sends no name (%s screen)', async (audience, lines) => {
    const link = { started_on: '2026-03-01', ended_on: null };
    mentorships = [
      { ...link, mentorship_id: 'm1', mentor_athlete_id: 'ath_1', mentor_name: 'Ada Rivera', mentee_athlete_id: null, mentee_name: null },
      { ...link, mentorship_id: 'm2', mentor_athlete_id: null, mentor_name: null, mentee_athlete_id: 'ath_1', mentee_name: 'Ada Rivera' },
      // A closed pairing says the same words, with its two dates.
      { ...link, ended_on: '2026-04-01', mentorship_id: 'm3', mentor_athlete_id: 'ath_1', mentor_name: 'Ada Rivera', mentee_athlete_id: null, mentee_name: null },
    ];
    await renderPanel({ audience });
    // Exact text of each row, less its "since" date: "Mentors" alone is inside other lines.
    const said = screen.getAllByRole('listitem')
      .map((item) => (item.textContent ?? '').split(/since|(?=[A-Z][a-z]{2} \d)/)[0].trim())
      .filter((text) => /partner/i.test(text));
    expect(said).toEqual([...lines, lines[0]]);
  });

  it('treats a closed pairing as history, never as a failure', async () => {
    mentorships = [{
      mentorship_id: 'm3',
      mentor_athlete_id: 'ath_1',
      mentor_name: 'Ada Rivera',
      mentee_athlete_id: 'ath_9',
      mentee_name: 'Sam Doyle',
      started_on: '2025-09-01',
      ended_on: '2026-04-01',
    }];

    const { container } = await renderPanel();
    const text = (container.textContent ?? '').toLowerCase();
    expect(text).toContain('sam doyle');
    for (const word of ['failed', 'unsuccessful', 'did not work', 'terminated']) {
      expect(text).not.toContain(word);
    }
  });
});

describe('the family surface translates the same facts', () => {
  it('uses the parent wording and never the gym wording', async () => {
    completedSessions = 13;
    awards = [{ milestone_key: 'craft.slip_and_return', awarded_by_role: 'coach', note: '', awarded_at: '2026-05-01' }];
    recognitions = [{
      recognition_id: 'r1',
      coach_display_name: 'Coach Jason',
      kind: 'helped_someone',
      note: '',
      created_at: '2026-07-30T18:00:00.000Z',
    }];

    const { container } = await renderPanel({ audience: 'family', athleteName: 'Ada' });
    const text = container.textContent ?? '';

    // The track names a parent came for.
    expect(text).toContain('Showing up');
    expect(text).toContain('Getting stronger');
    expect(text).toContain('Helping people');

    // The same achievements, said to somebody who was not in the room.
    expect(text).toContain('Has stuck with it — thirteen sessions');
    expect(text).toContain('Moves out of the way and answers back');
    expect(text).toContain('Helped somebody in the gym who needed it.');

    // Not the athlete's second-person voice, and no gym jargon.
    expect(text).not.toContain('Slip, and answer');
    expect(text.toLowerCase()).not.toContain('rpe');
  });

  it('rings nothing and offers no controls on a parent\'s screen', async () => {
    completedSessions = 5;
    const { container } = await renderPanel({ audience: 'family' });

    // The bell belongs to the person who earned the thing.
    expect(played).toEqual([]);
    expect(container.querySelector('.tcard-earned')).toBeNull();

    // Read-only: no "Did it" self-marking, and no programme switch.
    expect(screen.queryByRole('button', { name: /did it/i })).toBeNull();
    expect(container.textContent).not.toContain('What you came here for');
  });
});

it('says a load failed rather than showing an empty record', async () => {
  milestonesFail = true;
  const { container } = render(<AthleteAchievements athleteId="ath_1" />);

  await waitFor(() => {
    expect(container.textContent).toContain('connection problem');
  });
  // The distinction matters: "nothing earned" and "could not load" look
  // identical and mean opposite things to somebody who has been training a year.
  expect(container.textContent).toContain('nothing already earned has gone anywhere');
});

// F-118 (LIVE-AUDIT 2026-10-17): the page text read "Wraps your own handsI did it".
it('separates a milestone from its I did it button with a real space', async () => {
  await renderPanel();
  const button = screen.getAllByRole('button', { name: 'I did it' })[0]!;
  const row = button.closest('li')!;
  expect(row.textContent).toMatch(/\S I did it/);
  expect(row.textContent).not.toMatch(/\SI did it/);
});

describe('one mark per press (#1529)', () => {
  it('two presses of Did it in the same tick send one mark', async () => {
    await renderPanel();
    const button = screen.getAllByRole('button', { name: 'I did it' })[0]!;
    const posts = () => (global.fetch as jest.Mock).mock.calls
      .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');

    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()).toHaveLength(1);
  });
});

/* Lane AS-8 (Overwatch Q11 A and Q13 A on #2020; OD-2026-11-20-001): the
   athlete's two headings. "Corner" stays for My Corner and the red or blue
   choice; the family wording is unchanged. */
describe("the athlete's headings", () => {
  it('reads "What your coaches have said" and "Who you train with"', async () => {
    mentorships = [{
      mentorship_id: 'm1',
      mentor_athlete_id: 'ath_1',
      mentor_name: 'Ada Rivera',
      mentee_athlete_id: 'ath_9',
      mentee_name: 'Sam Doyle',
      started_on: '2026-03-01',
      ended_on: null,
    }];
    await renderPanel();
    expect(screen.getByRole('heading', { name: 'What your coaches have said' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Who you train with' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /^Your corner$|^From your coaches$/ })).toBeNull();
  });
});

// ---- REREAD-4 PR b: the screen comes back into view ----
let rereadTick = 0;
/** The person comes back to the tab: past the hook's one-second gap, visible, event fired. */
async function comeBack() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  rereadTick += 1;
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000 * rereadTick);
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}
afterAll(() => jest.restoreAllMocks());

describe('REREAD-4 PR b: the achievements panel on return', () => {
  const note = (text: string) => ({
    recognition_id: `r-${text}`, coach_display_name: 'Coach Jason', kind: 'showed_up_hard_day', note: text, created_at: '2026-07-30T18:00:00.000Z',
  });

  it('a note a coach sent meanwhile shows on return', async () => {
    const { container } = await renderPanel();
    expect(container.textContent).not.toContain('Fresh note.');
    recognitions = [note('Fresh note.')];
    await comeBack();
    await waitFor(() => expect(container.textContent).toContain('Fresh note.'));
  });

  it('a failed return read keeps the panel as it was', async () => {
    recognitions = [note('Kept note.')];
    const { container } = await renderPanel();
    expect(container.textContent).toContain('Kept note.');
    milestonesFail = true;
    await comeBack();
    expect(container.textContent).toContain('Kept note.');
    expect(container.textContent).not.toContain('could not be read');
  });

  it('a first read that fails still says it is unavailable', async () => {
    milestonesFail = true;
    render(<AthleteAchievements athleteId="ath_1" />);
    await waitFor(() => expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy());
  });

  it('a failed first read for another athlete never keeps the previous athlete\'s panel', async () => {
    recognitions = [note('Athlete one note.')];
    const { container, rerender } = await renderPanel();
    expect(container.textContent).toContain('Athlete one note.');
    milestonesFail = true;
    await act(async () => {
      rerender(<AthleteAchievements athleteId="ath_2" />);
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy());
    expect(container.textContent).not.toContain('Athlete one note.');
  });

  it('a refused return read (403) drops the panel instead of keeping it', async () => {
    recognitions = [note('Refused note.')];
    const { container } = await renderPanel();
    expect(container.textContent).toContain('Refused note.');
    const answer = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => (String(input).includes('/achievements/milestones')
      ? ({ ok: false, status: 403, json: async () => ({}) } as unknown as Response)
      : (answer as typeof fetch)(input))) as unknown as typeof fetch;
    await comeBack();
    await waitFor(() => expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy());
    expect(container.textContent).not.toContain('Refused note.');
  });
});

describe('MENTOR-1 PR a: a failed mentorship read is said, not hidden', () => {
  const link = {
    mentorship_id: 'm1', mentor_athlete_id: 'ath_4', mentor_name: 'Mentor Four',
    mentee_athlete_id: 'ath_1', mentee_name: 'Ada', started_on: '2026-01-05', ended_on: null,
  };

  it('a first read that fails says it could not be read', async () => {
    mentorshipStatus = 500;
    await renderPanel();
    expect(screen.getByTestId('mentorship-unreadable').textContent).toContain('could not be read');
  });

  it('a failed return read keeps the last good list and says so; a good one clears the line', async () => {
    mentorships = [link];
    const { container } = await renderPanel();
    expect(container.textContent).toContain('Mentor Four mentors you');
    expect(screen.queryByTestId('mentorship-unreadable')).toBeNull();
    mentorshipStatus = 500;
    await comeBack();
    await waitFor(() => expect(screen.getByTestId('mentorship-unreadable')).toBeTruthy());
    expect(container.textContent).toContain('Mentor Four mentors you');
    mentorshipStatus = 200;
    await comeBack();
    await waitFor(() => expect(screen.queryByTestId('mentorship-unreadable')).toBeNull());
    expect(container.textContent).toContain('Mentor Four mentors you');
  });

  it('a failed read for another athlete never shows the previous athlete\'s pairings', async () => {
    mentorships = [link];
    const { container, rerender } = await renderPanel();
    expect(container.textContent).toContain('Mentor Four mentors you');
    mentorshipStatus = 500;
    await act(async () => {
      rerender(<AthleteAchievements athleteId="ath_2" />);
    });
    await waitFor(() => expect(screen.getByTestId('mentorship-unreadable')).toBeTruthy());
    expect(container.textContent).not.toContain('Mentor Four');
  });

  it('a refused return read (403) drops the list', async () => {
    mentorships = [link];
    const { container } = await renderPanel();
    mentorshipStatus = 403;
    await comeBack();
    await waitFor(() => expect(screen.getByTestId('mentorship-unreadable')).toBeTruthy());
    expect(container.textContent).not.toContain('Mentor Four');
  });
});
