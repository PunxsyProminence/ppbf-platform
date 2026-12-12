/**
 * @jest-environment jsdom
 */

/**
 * REREAD-6, 12A-F8: a failed quotes read keeps the quotes the TV last read, but the wall says they
 * are not checked since that time; a good read clears the line. A TV has no Retry: the next poll asks.
 */

import { act, render } from '@testing-library/react';

import WallDisplay, { quotesNotCheckedLine, WALL_POLL_MS } from './WallDisplay';
import type { WallBoard } from '@/src/server/pilot/wallDisplay';

const LIBRARY = [
  { quote_text: 'FLOAT LIKE A BUTTERFLY, STING LIKE A BEE.', speaker: 'Muhammad Ali', shown: ['anywhere'] },
];

function board(): WallBoard {
  return {
    generated_at: '2026-08-03T18:30:00.000Z',
    gym_day: '2026-08-03',
    time_zone: 'America/New_York',
    name_mode: 'initials',
    sessions: [],
    on_floor: [],
    on_floor_total: 0,
    marquee: [],
    notice: null,
  };
}

function answer(quotes: unknown) {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ board: board(), board_status: 'ok', quotes }),
  } as unknown as Response) as unknown as typeof fetch;
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function poll() {
  await act(async () => {
    jest.advanceTimersByTime(WALL_POLL_MS);
  });
  await settle();
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-08-03T18:30:00.000Z'));
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('a failed quotes read is not shown as fresh (12A-F8)', () => {
  it('says nothing while the quotes are a good read', async () => {
    answer(LIBRARY);
    const { container } = render(<WallDisplay />);
    await settle();
    expect(container.querySelector('.marquee-idle-status')).toBeNull();
  });

  it('keeps the line but dates it after a failed read, and clears the date on a good read', async () => {
    answer(LIBRARY);
    const { container } = render(<WallDisplay />);
    await settle();
    const line = container.querySelector('.marquee-idle-line')?.textContent;
    expect(line).toContain('FLOAT LIKE A BUTTERFLY');

    answer(null);
    await poll();
    expect(container.querySelector('.marquee-idle-line')?.textContent).toBe(line);
    const status = container.querySelector('.marquee-idle-status');
    expect(status?.textContent).toBe(quotesNotCheckedLine(Date.parse('2026-08-03T18:30:00.000Z'), 'America/New_York'));
    expect(status?.textContent).toMatch(/^Quotes not checked since /);

    answer(LIBRARY);
    await poll();
    expect(container.querySelector('.marquee-idle-status')).toBeNull();
  });

  it('says nothing when no quotes were ever read (the gym\'s own sayings are not read data)', async () => {
    answer(null);
    const { container } = render(<WallDisplay />);
    await settle();
    expect(container.querySelector('.marquee-idle-status')).toBeNull();
  });

  it('dates the quotes when the whole poll fails, not only when the quotes read is null', async () => {
    answer(LIBRARY);
    const { container } = render(<WallDisplay />);
    await settle();
    global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch;
    await poll();
    expect(container.querySelector('.marquee-idle-status')?.textContent)
      .toBe(quotesNotCheckedLine(Date.parse('2026-08-03T18:30:00.000Z'), 'America/New_York'));
  });
});
