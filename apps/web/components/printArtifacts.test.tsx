/**
 * @jest-environment jsdom
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { act, render, screen } from '@testing-library/react';

import PrintRoom from './PrintRoom';
import PrintableCertificate, { awardedOnLabel, markedByLine } from './PrintableCertificate';
import PrintableFightCard from './PrintableFightCard';
import type { FightCardPayload } from './profileClient';
import { milestoneByKey } from '@/src/shared/achievementPaths';

const GLOBALS = path.resolve(__dirname, '../app/globals.css');

function card(overrides: Partial<FightCardPayload> = {}): FightCardPayload {
  return {
    accountId: 'acct-1',
    displayName: 'Marcus Ruiz',
    initials: 'MR',
    ringName: 'The Engine',
    corner: 'red',
    cornerLabel: 'Red corner',
    program: 'youth_mentorship',
    programLabel: 'Youth Mentorship Program',
    coachName: 'Jason Neale',
    coachAccountId: 'acct-coach',
    coachPhotoAvailable: true,
    coachInitials: 'JN',
    timeAtGym: '2 years',
    photoAvailable: true,
    portraitPath: '/api/pilot/profile/card/photo',
    coachPortraitPath: '/api/pilot/profile/card/coach-photo?coach_name=Jason%20Neale',
    ...overrides,
  };
}

/**
 * Everything a printed artifact must never say. Paper leaves the building and
 * never comes back: it is photographed, filed, and handed to somebody at a
 * tournament, and it says whatever it said on the day it printed forever.
 *
 * Scanned against the rendered TEXT rather than the source, so a field pulled
 * in from an API six months from now is caught even though nobody typed the
 * word into this repository.
 */
const FORBIDDEN_ON_PAPER = [
  'readiness',
  'cleared',
  'clearance',
  'medical',
  'injury',
  'injured',
  'concussion',
  'diagnos',
  'suspend',
  'suspension',
  'discipline',
  'disciplinary',
  'sanction',
  'restricted',
  'locked',
  'weight class',
  'physician',
  'doctor',
];

function assertNothingClinical(text: string) {
  const lower = text.toLowerCase();
  for (const word of FORBIDDEN_ON_PAPER) {
    expect({ word, present: lower.includes(word) }).toEqual({ word, present: false });
  }
}

const originalFetch = global.fetch;
const originalPrint = window.print;

afterEach(() => {
  global.fetch = originalFetch;
  window.print = originalPrint;
  jest.clearAllMocks();
});

function stubFetch(options: {
  cardStatus?: number;
  awards?: Array<{ milestone_key: string; awarded_by_role: string; awarded_at: string }>;
  completedSessions?: number;
  athleteId?: string | null;
  milestonesFail?: boolean;
  role?: string;
}) {
  const mock = jest.fn(async (url: unknown) => {
    const href = String(url);
    if (href.includes('/api/pilot/auth/session')) {
      return {
        ok: true,
        json: async () => ({ authenticated: true, athlete_id: options.athleteId ?? 'ath-1', role: options.role ?? 'athlete' }),
      } as Response;
    }
    if (href.includes('/api/pilot/profile/card')) {
      const status = options.cardStatus ?? 200;
      return { ok: status === 200, status, json: async () => ({ ok: true, card: card() }) } as Response;
    }
    if (href.includes('/api/pilot/achievements/milestones')) {
      if (options.milestonesFail) {
        return { ok: false, status: 500, json: async () => ({ ok: false }) } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          items: options.awards ?? [],
          completed_sessions: options.completedSessions ?? 0,
        }),
      } as Response;
    }
    throw new Error(`unexpected fetch: ${href}`);
  });
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}

async function renderRoom(options: Parameters<typeof stubFetch>[0] = {}) {
  const mock = stubFetch(options);
  let container!: HTMLElement;
  await act(async () => {
    container = render(<PrintRoom />).container;
  });
  return { container, mock };
}

describe('the printed card', () => {
  it('prints who somebody is', () => {
    render(<PrintableFightCard card={card()} now={new Date('2026-08-03T12:00:00.000Z')} />);

    expect(screen.getByText('Marcus Ruiz')).toBeTruthy();
    expect(screen.getByText(/The Engine/)).toBeTruthy();
    expect(screen.getByText('Youth Mentorship Program')).toBeTruthy();
    expect(screen.getByText('Jason Neale')).toBeTruthy();
  });

  it('carries the corner in words, so a photocopier cannot lose it', () => {
    // Law 3: the dye is never the only channel, and a printed sheet is where
    // the dye is most likely to be thrown away.
    render(<PrintableFightCard card={card({ corner: 'blue', cornerLabel: 'Blue corner' })} />);
    expect(screen.getByText('Blue corner')).toBeTruthy();
  });

  /* Parent walk 2026-10-19 item 8: "NO CORNER CHOSEN" meant nothing to a
     parent. Jason 2026-10-19, Q3 "A: Hide until chosen (Rec.)". */
  it('prints no corner line until a corner is chosen', () => {
    const { container } = render(<PrintableFightCard card={card({ corner: 'none', cornerLabel: 'No corner chosen' })} />);
    expect(screen.queryByText('No corner chosen')).toBeNull();
    expect(container.querySelector('.print-card-corner')).toBeNull();
  });

  it('prints the brass plate rather than a photograph, even when one is released', () => {
    const { container } = render(<PrintableFightCard card={card({ photoAvailable: true })} />);

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('img', { name: 'Marcus Ruiz' }).textContent).toBe('MR');
  });

  it('says nothing clinical, and says out loud that it is not a clearance document', () => {
    const { container } = render(<PrintableFightCard card={card()} />);
    const text = container.textContent ?? '';

    // The footer legitimately uses the words in a denial, so the scan runs on
    // the body only and the denial is asserted separately.
    const body = container.querySelector('.print-sheet-body')?.textContent ?? '';
    assertNothingClinical(body);
    expect(text).toMatch(/not a medical, clearance or eligibility document/i);
  });

  it('carries no record, ranking or weight class -- a fitness member’s card is the same object', () => {
    const { container } = render(<PrintableFightCard card={card({ programLabel: 'Fitness Program' })} />);
    const text = (container.textContent ?? '').toLowerCase();

    for (const word of ['win', 'loss', 'record:', 'rank', 'ranking', 'points', 'score']) {
      expect({ word, present: text.includes(word) }).toEqual({ word, present: false });
    }
  });

  it('leaves the coach of record and program off a staff member’s own sheet', () => {
    const { container } = render(
      <PrintableFightCard card={{ ...card({ coachName: null }), staffOwnCard: true }} />,
    );

    expect(screen.queryByText('In your corner')).toBeNull();
    expect(screen.queryByText('No coach of record yet')).toBeNull();
    expect(container.querySelector('.print-card-programme')).toBeNull();
    expect(screen.getByText('At the gym')).toBeTruthy();
  });

  it('is honest about what the platform does not know', () => {
    render(<PrintableFightCard card={card({ coachName: null, timeAtGym: null, ringName: null })} />);

    expect(screen.getByText('No coach of record yet')).toBeTruthy();
    expect(screen.getByText('Start date not recorded')).toBeTruthy();
    // An empty quotation mark is a gap wearing a decoration.
    expect(screen.queryByText('""')).toBeNull();
  });
});

describe('the certificate', () => {
  const milestone = milestoneByKey('community.helped_someone_new');

  it('leads with the words a parent reads, and keeps the gym’s own underneath', () => {
    render(
      <PrintableCertificate
        athleteName="Marcus Ruiz"
        milestone={milestone!}
        awardedAt="2026-06-14T12:00:00.000Z"
        awardedByRole="coach"
      />,
    );

    expect(screen.getByText('Helped a newer kid settle in')).toBeTruthy();
    expect(screen.getByText(/Helped somebody new find their feet/)).toBeTruthy();
    expect(screen.getByText('Marcus Ruiz')).toBeTruthy();
    expect(screen.getByText(/Marked by a coach who watched it happen/)).toBeTruthy();
  });

  it('never ranks, scores or compares', () => {
    const { container } = render(
      <PrintableCertificate athleteName="Marcus Ruiz" milestone={milestone!} awardedAt={null} />,
    );
    const text = (container.textContent ?? '').toLowerCase();

    for (const word of ['points', 'score', 'rank', 'level ', 'out of', 'place', 'best in']) {
      expect({ word, present: text.includes(word) }).toEqual({ word, present: false });
    }
  });

  it('says nothing clinical', () => {
    const { container } = render(
      <PrintableCertificate athleteName="Marcus Ruiz" milestone={milestone!} awardedAt={null} />,
    );
    assertNothingClinical(container.querySelector('.print-sheet-body')?.textContent ?? '');
  });

  it('does not invent a date it does not have', () => {
    expect(awardedOnLabel(null)).toBe('Date not recorded');
    expect(awardedOnLabel('nonsense')).toBe('Date not recorded');
  });

  it('names the athlete’s own mark as a mark, not as a lesser one', () => {
    expect(markedByLine('self')).toMatch(/Their word, and that counts here/);
    expect(markedByLine('coach')).toMatch(/watched it happen/);
    // An unrecognised role is simply not mentioned rather than guessed at.
    expect(markedByLine('gremlin')).toBeNull();
    expect(markedByLine(null)).toBeNull();
  });

  it('carries a stamp, which is the one mark the print rules let keep its colour', () => {
    const { container } = render(
      <PrintableCertificate athleteName="Marcus Ruiz" milestone={milestone!} awardedAt={null} />,
    );
    expect(container.querySelector('.stamp')).not.toBeNull();
  });
});

describe('the print room', () => {
  it('produces two sheets: the card, then a certificate', async () => {
    const { container } = await renderRoom({
      awards: [
        { milestone_key: 'craft.wraps_own_hands', awarded_by_role: 'self', awarded_at: '2026-05-02T10:00:00.000Z' },
      ],
    });

    expect(container.querySelectorAll('.print-sheet')).toHaveLength(2);
    expect(screen.getByText('Certificate')).toBeTruthy();
    expect(screen.getByText('Wraps their own hands properly')).toBeTruthy();
  });

  it('still produces two sheets on day one, and says why the second is blank', async () => {
    const { container } = await renderRoom({ awards: [], completedSessions: 0 });

    expect(container.querySelectorAll('.print-sheet')).toHaveLength(2);
    expect(screen.getByText('No certificate to print')).toBeTruthy();
    expect(screen.getByText(/Nothing is missing and nothing is late/)).toBeTruthy();
  });

  it('says the certificate could not be loaded, not that nothing is missing, when that read fails', async () => {
    const { container } = await renderRoom({ milestonesFail: true });

    expect(container.querySelectorAll('.print-sheet')).toHaveLength(2);
    expect(screen.getByText('The certificate could not be loaded')).toBeTruthy();
    expect(screen.queryByText('No certificate to print')).toBeNull();
    expect(screen.queryByText(/Nothing is missing and nothing is late/)).toBeNull();
  });

  it('counts a milestone the session ledger earned, with no award row behind it', async () => {
    // consistency.first_session is earned by the count alone. A certificate for
    // it must print even though pilot.athlete_milestones has nothing in it.
    await renderRoom({ awards: [], completedSessions: 1 });
    expect(screen.getByText('Came in for the first time')).toBeTruthy();
  });

  it('prints nothing at all for somebody else’s child', async () => {
    // The server answers 404 for a refusal (hiddenNotFound), which is
    // indistinguishable from "no such athlete" on purpose.
    const { container } = await renderRoom({ cardStatus: 404 });

    expect(container.querySelectorAll('.print-sheet')).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toMatch(/ask a coach/i);
  });

  it('keeps the controls off the paper', async () => {
    const { container } = await renderRoom({ awards: [] });
    const bar = container.querySelector('.print-room-bar');

    expect(bar).not.toBeNull();
    expect(bar?.className).toContain('screen-only');
  });

  it('drops an award naming a milestone the catalogue no longer has', async () => {
    const { container } = await renderRoom({
      awards: [
        { milestone_key: 'milestone.that.was.deleted', awarded_by_role: 'coach', awarded_at: '2026-05-02T10:00:00.000Z' },
      ],
      completedSessions: 0,
    });

    // Not a blank certificate: the honest day-one sheet.
    expect(container.querySelectorAll('.print-sheet')).toHaveLength(2);
    expect(screen.getByText('No certificate to print')).toBeTruthy();
  });
});

/**
 * PAGINATION.
 *
 * There is no browser in this environment (`npx playwright install chromium`
 * cannot reach the download host here), so this does not prove what a printer
 * emits -- it proves the arithmetic and the break rules that decide it. What is
 * asserted: the page is US Letter with a stated margin, the sheet box is
 * exactly the printable area that leaves, and the break lands BETWEEN sheets
 * rather than after every one -- the last being the classic way a two-page
 * print becomes a three-page print with a blank at the end.
 */
describe('whose paper: the child id never rides in the address (#1596 item 2b)', () => {
  const cardUrls = (mock: jest.Mock) =>
    mock.mock.calls.map((call) => String(call[0])).filter((href) => href.includes('/api/pilot/profile/card'));

  afterEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('a print opened in a new tab (empty tab storage) still prints the child chosen last', async () => {
    window.history.replaceState({}, '', '/print');
    window.localStorage.setItem('ppbf.parent.chosenChild', 'ath-kid');
    const { mock } = await renderRoom({ role: 'parent', athleteId: null });

    expect(cardUrls(mock)).toEqual([expect.stringContaining('athlete_id=ath-kid')]);
  });

  it('a guardian prints the child they chose on the hub, with nothing in the address', async () => {
    window.history.replaceState({}, '', '/print');
    window.sessionStorage.setItem('ppbf.parent.chosenChild', 'ath-kid');
    const { mock } = await renderRoom({ role: 'parent', athleteId: null });

    expect(cardUrls(mock)).toEqual([expect.stringContaining('athlete_id=ath-kid')]);
  });

  it('a child left in the tab is ignored for anyone signed in as other than a parent', async () => {
    window.history.replaceState({}, '', '/print');
    window.sessionStorage.setItem('ppbf.parent.chosenChild', 'ath-kid');
    const { mock } = await renderRoom({ role: 'athlete', athleteId: 'ath-1' });

    expect(cardUrls(mock)).toEqual([expect.stringContaining('athlete_id=ath-1')]);
  });

  it('an explicit ?athlete_id= still wins (staff links)', async () => {
    window.history.replaceState({}, '', '/print?athlete_id=ath-staff-pick');
    window.sessionStorage.setItem('ppbf.parent.chosenChild', 'ath-kid');
    const { mock } = await renderRoom({ role: 'parent' });

    expect(cardUrls(mock)).toEqual([expect.stringContaining('athlete_id=ath-staff-pick')]);
  });
});

describe('the sheet fits the page', () => {
  const css = readFileSync(GLOBALS, 'utf8');
  const printBlock = css.slice(css.lastIndexOf('@media print'));

  it('cut both windows out of the sheet at the rules they name', () => {
    /* `slice(indexOf(x))` and `slice(indexOf(x), indexOf(y))` are quiet when
       they miss. indexOf returns -1, slice reads it as "one from the end", and
       the result is a one-character string or an empty one -- no throw, no
       message, just a window onto nothing.

       Every assertion below happens to be POSITIVE, so an empty window turns
       them red rather than green. That is luck, not design: add one
       `not.toMatch` to this block -- the natural way to write "and never
       break-after: page" -- and it would pass hardest exactly when the rule it
       polices had been renamed away.

       THE UNBOUNDED END IS THE LIVE HAZARD, and it does not read as empty. Lose
       only the `.print-sheet + .print-sheet` marker and the second slice runs
       from .print-sheet to the end of the file: 20,837 characters instead of
       542. `width:`, `min-height:` and `break-inside: avoid` are then answered
       by whatever rule happens to declare them further down globals.css, and
       `never splits one sheet across a fold` passes while .print-sheet itself
       has lost it. Measured, not supposed.

       So both ends of both windows are pinned, and each window is held to the
       size of the rule it claims to be rather than merely to being non-empty. */
    expect(css.lastIndexOf('@media print')).toBeGreaterThan(-1);
    expect(css.indexOf('.print-sheet {')).toBeGreaterThan(-1);
    expect(css.indexOf('.print-sheet + .print-sheet')).toBeGreaterThan(css.indexOf('.print-sheet {'));

    // 15,441 and 542 characters today.
    expect(printBlock.length).toBeGreaterThan(2_000);
    const sheet = css.slice(css.indexOf('.print-sheet {'), css.indexOf('.print-sheet + .print-sheet'));
    expect(sheet.length).toBeGreaterThan(100);
    expect(sheet.length).toBeLessThan(4_000);
  });

  it('sets US Letter portrait with a stated margin', () => {
    expect(printBlock).toMatch(/@page\s*\{[^}]*size:\s*letter portrait/);
    expect(printBlock).toMatch(/@page\s*\{[^}]*margin:\s*1in/);
  });

  it('sizes the sheet to exactly what the margins leave', () => {
    const sheet = css.slice(css.indexOf('.print-sheet {'), css.indexOf('.print-sheet + .print-sheet'));
    const width = Number(/width:\s*([\d.]+)in/.exec(sheet)?.[1]);
    const height = Number(/min-height:\s*([\d.]+)in/.exec(sheet)?.[1]);

    // US Letter is 8.5in x 11in; a 1in margin on each side leaves 6.5 x 9.
    expect(width).toBe(8.5 - 2 * 1);
    expect(height).toBe(11 - 2 * 1);
  });

  it('breaks between sheets and never after the last one', () => {
    expect(css).toMatch(/\.print-sheet \+ \.print-sheet \{[^}]*break-before:\s*page/);
    expect(css).not.toMatch(/\.print-sheet \{[^}]*break-after:\s*page/);
  });

  it('never splits one sheet across a fold', () => {
    const sheet = css.slice(css.indexOf('.print-sheet {'), css.indexOf('.print-sheet + .print-sheet'));
    expect(sheet).toMatch(/break-inside:\s*avoid/);
  });

  it('hides the screen controls on paper', () => {
    expect(printBlock).toMatch(/\.screen-only\s*\{[^}]*display:\s*none/);
  });
});
