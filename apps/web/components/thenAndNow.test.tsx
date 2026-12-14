/**
 * @jest-environment jsdom
 */

import React from 'react';
import { act, render, screen } from '@testing-library/react';

import ThenAndNow from './ThenAndNow';

function jsonResponse(body: unknown, ok = true): Promise<Response> {
  return Promise.resolve({ ok, json: () => Promise.resolve(body) } as Response);
}

const originalFetch = global.fetch;

function installFetch(handler: (url: string) => Promise<Response>): void {
  global.fetch = jest.fn(async (input: unknown) => handler(String(input))) as unknown as typeof fetch;
}

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('the then-and-now frame', () => {
  it('holds day one against the current record', async () => {
    installFetch((url) => {
      if (url.includes('/sessions/list')) {
        return jsonResponse({
          items: [
            { date: '2026-07-01', created_at: '2026-07-01T18:00:00Z', completed_flag: true },
            { date: '2026-01-12', created_at: '2026-01-12T18:00:00Z', completed_flag: true },
            { date: '2026-08-01', created_at: '2026-08-01T18:00:00Z', completed_flag: true },
          ],
        });
      }
      if (url.includes('/achievements/milestones')) {
        return jsonResponse({
          ok: true,
          items: [
            { milestone_key: 'sessions-13', note: '', awarded_at: '2026-07-20T00:00:00Z' },
            { milestone_key: 'first_week', note: '', awarded_at: '2026-01-19T00:00:00Z' },
          ],
        });
      }
      return jsonResponse({
        ok: true,
        items: [
          {
            recognition_id: 'rec-1',
            coach_display_name: 'Coach Neale',
            note: 'Kept her guard up the whole round.',
            created_at: '2026-08-01T00:00:00Z',
          },
        ],
      });
    });

    await act(async () => {
      render(<ThenAndNow athleteId="ath-1" />);
    });

    // Then: the EARLIEST session date, not list order.
    expect(await screen.findByText(/January 12, 2026/)).toBeTruthy();
    expect(screen.getByText('first week')).toBeTruthy();
    // Now: the count, the latest seal, the latest signed word.
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByText('sessions 13')).toBeTruthy();
    expect(screen.getByText(/Kept her guard up/)).toBeTruthy();
    expect(screen.getByText(/Coach Neale/)).toBeTruthy();
  });

  it('F-118: draws no empty quote marks when the latest recognition has no words', async () => {
    installFetch((url) => {
      if (url.includes('/sessions/list')) {
        return jsonResponse({ items: [{ date: '2026-01-12', created_at: '2026-01-12T18:00:00Z' }] });
      }
      if (url.includes('/achievements/milestones')) return jsonResponse({ ok: true, items: [] });
      return jsonResponse({
        ok: true,
        items: [{ recognition_id: 'rec-1', coach_display_name: 'Coach Neale', note: '  ', created_at: '2026-08-01T00:00:00Z' }],
      });
    });

    let container: HTMLElement = document.body;
    await act(async () => {
      ({ container } = render(<ThenAndNow athleteId="ath-1" />));
    });

    expect(await screen.findByText(/January 12, 2026/)).toBeTruthy();
    expect(container.textContent).not.toContain('\u201c');
    expect(container.textContent).not.toContain('\u201d');
    expect(screen.queryByText(/Coach Neale/)).toBeNull();
  });

  it('says the frame fills itself when there is no history yet', async () => {
    installFetch((url) => {
      if (url.includes('/sessions/list')) return jsonResponse({ items: [] });
      return jsonResponse({ ok: true, items: [] });
    });

    await act(async () => {
      render(<ThenAndNow athleteId="ath-1" />);
    });

    expect(await screen.findByText(/This frame fills itself/)).toBeTruthy();
  });

  it('says the frame could not be loaded, not that day one is coming, when the reads fail', async () => {
    installFetch(() => jsonResponse({}, false));

    await act(async () => {
      render(<ThenAndNow athleteId="ath-1" />);
    });

    expect(await screen.findByText(/could not be loaded just now/)).toBeTruthy();
    expect(screen.queryByText(/This frame fills itself/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not print "0 sessions" when only the session read fails', async () => {
    installFetch((url) => {
      if (url.includes('/sessions/list')) return jsonResponse({}, false);
      if (url.includes('/achievements/milestones')) {
        return jsonResponse({ ok: true, items: [{ milestone_key: 'first_week', note: '', awarded_at: '2026-01-19T00:00:00Z' }] });
      }
      return jsonResponse({ ok: true, items: [] });
    });

    await act(async () => {
      render(<ThenAndNow athleteId="ath-1" />);
    });

    expect(await screen.findByText(/Sessions could not be loaded just now/)).toBeTruthy();
    expect(screen.queryByText(/sessions on the card/)).toBeNull();
  });

  it('does not carry one athlete’s failed read over to the next athlete', async () => {
    installFetch((url) => {
      if (url.includes('athlete_id=ath-1')) return jsonResponse({}, false);
      if (url.includes('/sessions/list')) return jsonResponse({ items: [{ date: '2026-01-12', completed_flag: true }] });
      return jsonResponse({ ok: true, items: [] });
    });

    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<ThenAndNow athleteId="ath-1" />);
    });
    expect(await screen.findByText(/could not be loaded just now/)).toBeTruthy();

    await act(async () => {
      view.rerender(<ThenAndNow athleteId="ath-2" />);
    });
    expect(await screen.findByText(/completed session on the card/)).toBeTruthy();
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
  });

  it('names a catalogue milestone in its own words, never by its key (F-004)', async () => {
    installFetch((url) => {
      if (url.includes('/sessions/list')) return jsonResponse({ items: [{ date: '2026-07-01', completed_flag: true }] });
      if (url.includes('/achievements/milestones')) {
        return jsonResponse({
          ok: true,
          items: [
            { milestone_key: 'community.kept_it_together_outside', note: '', awarded_at: '2026-07-02T00:00:00Z' },
            { milestone_key: 'conditioning.mile_unbroken', note: '', awarded_at: '2026-08-02T00:00:00Z' },
          ],
        });
      }
      return jsonResponse({ ok: true, items: [] });
    });

    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<ThenAndNow athleteId="ath-1" />);
    });

    expect(await screen.findByText('Ran a mile without stopping')).toBeTruthy();
    expect(screen.getByText('Held up your end outside the gym')).toBeTruthy();
    const text = view.container.textContent ?? '';
    expect(text).not.toMatch(/conditioning|community|mile unbroken|kept it together outside/i);
    expect(view.container.querySelector('.capitalize')).toBeNull();
  });

  it('renders nothing at all without a resolved athlete identity', () => {
    const { container } = render(<ThenAndNow athleteId={null} />);
    expect(container.firstChild).toBeNull();
  });

  it('is built from the record, never from photographs', () => {
    // The portrait store keeps one image per member, overwritten on replace,
    // so a photo before/after cannot exist here -- pin that this component
    // never reaches for member media.
    const { readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
    const path = jest.requireActual<typeof import('node:path')>('node:path');
    const source = readFileSync(path.join(__dirname, 'ThenAndNow.tsx'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ');

    for (const forbidden of ['profile/photo', 'account_profiles', 'portraitUrl', 'gym-photos', '<img']) {
      expect({ forbidden, present: source.includes(forbidden) }).toEqual({ forbidden, present: false });
    }
  });
});

// PROGNUM-1 (19E-F2): the same thing the training card counts.
describe('the Now count is completed sessions', () => {
  const sessionsBody = (extra: Record<string, unknown> = {}) => ({
    items: [
      { date: '2026-07-01', completed_flag: true },
      { date: '2026-07-02', completed_flag: false },
      { date: '2026-07-03', completed_flag: false },
    ],
    ...extra,
  });
  const install = (body: unknown) => installFetch((url) => (
    url.includes('/sessions/list') ? jsonResponse(body) : jsonResponse({ ok: true, items: [] })
  ));

  it('asks for the summary and shows its completed count, not the row count', async () => {
    install(sessionsBody({ summary: { completed_count: 240, total_count: 251, first_session_date: '2025-03-04' } }));
    await act(async () => { render(<ThenAndNow athleteId="ath-1" />); });
    expect(await screen.findByText(/completed sessions on the card/)).toBeTruthy();
    expect(screen.getByText('240')).toBeTruthy();
    const urls = (global.fetch as jest.Mock).mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes('/sessions/list') && u.includes('summary=1'))).toBe(true);
  });

  it('with no summary it counts only the completed rows, so booked sessions are not counted', async () => {
    install(sessionsBody());
    await act(async () => { render(<ThenAndNow athleteId="ath-1" />); });
    expect(await screen.findByText(/completed session on the card/)).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();
    expect(screen.queryByText('3')).toBeNull();
  });
});
