/**
 * @jest-environment jsdom
 */

/**
 * VIS-1 a: THE MARK BESIDE EACH TRACK NAME.
 *
 * A small drawing sits before every track's name in the Earned panel. It is
 * decoration only: the name says everything, so a screen reader must hear the
 * name and nothing else (Law 3), and the drawing must not take a tab stop.
 *
 * MUTATION CHECK: remove `aria-hidden="true"` from the mark span, or
 * `focusable="false"` from its svg, or the `community` entry from TRACK_MARK
 * (the original mock keyed it `room`, which never drew), and this goes red.
 */

import { render, screen, waitFor } from '@testing-library/react';

import { resetAchievementCeremonyMemory } from './achievementCeremony';
import AthleteAchievements from './AthleteAchievements';
import { TRACKS, TRACK_META } from '@/src/shared/achievementPaths';


jest.mock('./useGymSound', () => ({
  __esModule: true,
  default: () => ({
    enabled: false,
    ready: false,
    status: 'off' as const,
    play: () => false,
    setEnabled: async () => false,
  }),
}));

function jsonResponse(body: unknown): Response {
  return { ok: true, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  window.localStorage.clear();
  resetAchievementCeremonyMemory();
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/achievements/milestones')) {
      return jsonResponse({ ok: true, program: 'competitive', completed_sessions: 0, items: [] });
    }
    return jsonResponse({ ok: true, items: [] });
  }) as unknown as typeof fetch;
});

async function renderPanel(audience?: 'family') {
  const view = render(<AthleteAchievements athleteId="ath_1" audience={audience} />);
  await waitFor(() => {
    expect(screen.getByText(/Earned milestones stay\./)).toBeTruthy();
  });
  return view;
}

describe.each([
  ['athlete', undefined],
  ['family', 'family' as const],
])('the %s view', (_label, audience) => {
  it('draws exactly one hidden mark in each of the five track headings', async () => {
    const { container } = await renderPanel(audience);
    const headings = [...container.querySelectorAll('section[aria-label] h4.ach-track-name')];
    expect(headings).toHaveLength(5);
    for (const heading of headings) {
      const marks = heading.querySelectorAll('.ach-track-mark');
      expect(marks).toHaveLength(1);
      expect(marks[0].getAttribute('aria-hidden')).toBe('true');
      const svg = marks[0].querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute('focusable')).toBe('false');
      // A drawing, not a blank: something was actually drawn.
      expect(svg?.querySelectorAll('path, circle').length).toBeGreaterThan(0);
    }
  });

  it('centres the row that holds each track name, not baseline', async () => {
    const { container } = await renderPanel(audience);
    const headings = [...container.querySelectorAll('h4.ach-track-name')];
    expect(headings).toHaveLength(5);
    for (const heading of headings) {
      const row = heading.parentElement as HTMLElement;
      expect(row.classList.contains('items-center')).toBe(true);
      expect(row.classList.contains('items-baseline')).toBe(false);
    }
  });

  it('draws a different mark for each track', async () => {
    const { container } = await renderPanel(audience);
    const drawings = [...container.querySelectorAll('.ach-track-mark svg')].map((svg) => svg.innerHTML);
    expect(new Set(drawings).size).toBe(5);
  });

  it('keeps the heading name to the track name alone', async () => {
    await renderPanel(audience);
    const expected = TRACKS.map((t) => (audience === 'family' ? TRACK_META[t].family : TRACK_META[t].label));
    const trackHeadings = screen
      .getAllByRole('heading', { level: 4 })
      .filter((h) => h.classList.contains('ach-track-name'));
    // textContent is the name alone: the mark holds no text, title or desc.
    expect(trackHeadings.map((h) => h.textContent)).toEqual(expected);
    for (const h of trackHeadings) {
      expect(h.querySelector('title, desc')).toBeNull();
    }
  });
});
