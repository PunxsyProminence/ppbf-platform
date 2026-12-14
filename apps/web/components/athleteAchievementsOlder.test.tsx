/**
 * @jest-environment jsdom
 */

/**
 * CAPS-2 (23F-F8): the wall of what coaches have said reads past the newest
 * 50. The athlete's and the family's wall both say older ones exist, in words
 * and with no number, and "Show older" adds them under the rows shown.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { resetAchievementCeremonyMemory } from './achievementCeremony';
import AthleteAchievements from './AthleteAchievements';

jest.mock('./useGymSound', () => ({
  __esModule: true,
  default: () => ({ enabled: false, ready: false, status: 'off' as const, play: () => false, setEnabled: async () => false }),
}));

function respond(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

function note(i: number) {
  return {
    recognition_id: `r-${String(i).padStart(3, '0')}`,
    coach_display_name: 'Coach Jason',
    kind: 'showed_up_hard_day',
    note: `Note ${i}`,
    created_at: '2026-07-30T18:00:00.000Z',
  };
}
const notes = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_v, k) => note(from + k));
const POS = (i: number) => ({ created_at: `2026-07-30 18:00:00.000${String(i).padStart(3, '0')}+00`, recognition_id: `r-${String(i).padStart(3, '0')}` });

type Reply = Response | Promise<Response>;
let recognitionReply: (url: URL) => Reply;
let urls: URL[];

beforeEach(() => {
  window.localStorage.clear();
  resetAchievementCeremonyMemory();
  urls = [];
  recognitionReply = () => respond({ ok: true, items: [], next: null });
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.includes('/achievements/milestones')) {
      return respond({ ok: true, program: 'fitness', completed_sessions: 0, items: [] });
    }
    if (url.pathname.includes('/achievements/recognition')) {
      urls.push(url);
      return recognitionReply(url);
    }
    if (url.pathname.includes('/achievements/mentorships')) return respond({ ok: true, items: [] });
    return respond({});
  }) as unknown as typeof fetch;
});

afterEach(() => jest.restoreAllMocks());

async function renderWall(props: Partial<React.ComponentProps<typeof AthleteAchievements>> = {}) {
  const view = render(<AthleteAchievements athleteId="ath_1" {...props} />);
  await waitFor(() => expect(screen.getByText(/Earned milestones stay\./)).toBeTruthy());
  return view;
}

const wallItems = (container: HTMLElement) => Array.from(container.querySelectorAll('[data-recognition-id]'));
const ids = (container: HTMLElement) => wallItems(container).map((el) => el.getAttribute('data-recognition-id'));

let rereadTick = 0;
async function comeBack() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  rereadTick += 1;
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000 * rereadTick);
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

async function showOlder(name = 'Show older') {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

describe('older ones are said in words, in the athlete\'s form and the family\'s, with no number', () => {
  it('the athlete\'s wall', async () => {
    recognitionReply = () => respond({ ok: true, items: notes(0, 49), next: POS(49) });
    const { container } = await renderWall();
    expect(screen.getByText('There are older ones from your coaches.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show older' })).toBeTruthy();
    expect(container.textContent).not.toMatch(/\b50\b/);
  });

  it('the family\'s wall', async () => {
    recognitionReply = () => respond({ ok: true, items: notes(0, 49), next: POS(49) });
    await renderWall({ audience: 'family' });
    expect(screen.getByText('There are older ones from the coaches.')).toBeTruthy();
  });

  it('nothing is said when nothing is older', async () => {
    recognitionReply = () => respond({ ok: true, items: notes(0, 49), next: null });
    await renderWall();
    expect(screen.queryByText(/There are older ones/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  });
});

describe('Show older', () => {
  it('reads the next page by the position it was handed, adds it once, and says only "Older ones are shown."', async () => {
    recognitionReply = (url) => (url.searchParams.has('before_recognition_id')
      ? respond({ ok: true, items: [note(49), ...notes(50, 54)], next: null })
      : respond({ ok: true, items: notes(0, 49), next: POS(49) }));
    const { container } = await renderWall();

    await showOlder();

    await waitFor(() => expect(wallItems(container)).toHaveLength(55));
    const older = urls.find((u) => u.searchParams.has('before_created_at'))!;
    expect(older.searchParams.get('before_created_at')).toBe(POS(49).created_at);
    expect(older.searchParams.get('before_recognition_id')).toBe('r-049');
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Older ones are shown.');
    // Focus: the first row just added.
    expect(document.activeElement?.getAttribute('data-recognition-id')).toBe('r-050');
  });

  it('a failed older read (5xx, 400, dropped line) keeps the wall, says so, and Try again reads it', async () => {
    for (const failure of [() => respond({}, 503), () => respond({}, 400), () => { throw new Error('offline'); }]) {
      let fail = true;
      recognitionReply = (url) => {
        if (url.searchParams.has('before_recognition_id')) {
          if (fail) return failure();
          return respond({ ok: true, items: notes(50, 51), next: null });
        }
        return respond({ ok: true, items: notes(0, 49), next: POS(49) });
      };
      const { container, unmount } = await renderWall();

      await showOlder();

      expect(await screen.findByText('Older ones could not be read just now.')).toBeTruthy();
      expect(wallItems(container)).toHaveLength(50);
      expect(screen.queryByText('The coaches’ notes could not be loaded just now.')).toBeNull();
      fail = false;
      await showOlder('Try again');
      await waitFor(() => expect(wallItems(container)).toHaveLength(52));
      unmount();
    }
  });

  it.each([401, 403, 404])('only a refusal drops the panel: %s', async (status) => {
    recognitionReply = (url) => (url.searchParams.has('before_recognition_id')
      ? respond({}, status)
      : respond({ ok: true, items: notes(0, 49), next: POS(49) }));
    const { container } = await renderWall();

    await showOlder();

    await waitFor(() => expect(wallItems(container)).toHaveLength(0));
  });

  it('does nothing while the panel is being read again; a re-read that lands during an older read drops the older answer', async () => {
    let release: (value: Response) => void = () => undefined;
    const heldOlder = new Promise<Response>((resolve) => { release = resolve; });
    let firstPageReads = 0;
    recognitionReply = (url) => {
      if (url.searchParams.has('before_recognition_id')) return heldOlder;
      firstPageReads += 1;
      return respond({ ok: true, items: notes(0, 49), next: POS(49) });
    };
    const { container } = await renderWall();

    await showOlder(); // out, held
    await comeBack(); // the screen comes back: a re-read of the panel
    await act(async () => {
      release(respond({ ok: true, items: notes(50, 54), next: null }));
    });

    expect(firstPageReads).toBeGreaterThanOrEqual(2);
    expect(ids(container)).not.toContain('r-050');
    expect(screen.getByRole('button', { name: 'Show older' }).hasAttribute('disabled')).toBe(false);
  });

  it('the button does nothing while the panel is being read again', async () => {
    let release: (value: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => { release = resolve; });
    let first = 0;
    recognitionReply = (url) => {
      if (url.searchParams.has('before_recognition_id')) return respond({ ok: true, items: notes(50, 51), next: null });
      first += 1;
      return first === 1 ? respond({ ok: true, items: notes(0, 49), next: POS(49) }) : held;
    };
    await renderWall();

    await comeBack(); // the re-read is out
    const button = screen.getByRole('button', { name: 'Show older' });
    expect(button.hasAttribute('disabled')).toBe(true);
    await act(async () => {
      fireEvent.click(button);
    });
    expect(urls.some((u) => u.searchParams.has('before_recognition_id'))).toBe(false);

    await act(async () => {
      release(respond({ ok: true, items: notes(0, 49), next: POS(49) }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show older' }).hasAttribute('disabled')).toBe(false));
  });

  it('a re-read that meets the wall keeps the older rows and the last position; one that does not starts again', async () => {
    let first = 0;
    recognitionReply = (url) => {
      if (url.searchParams.has('before_recognition_id')) return respond({ ok: true, items: notes(50, 54), next: POS(54) });
      first += 1;
      if (first === 1) return respond({ ok: true, items: notes(0, 49), next: POS(49) });
      if (first === 2) return respond({ ok: true, items: [note(900), ...notes(0, 48)], next: POS(48) });
      return respond({ ok: true, items: notes(700, 749), next: POS(749) });
    };
    const { container } = await renderWall();
    await showOlder();
    await waitFor(() => expect(wallItems(container)).toHaveLength(55));

    await comeBack();
    await waitFor(() => expect(wallItems(container)).toHaveLength(56));
    expect(ids(container)[0]).toBe('r-900');
    expect(ids(container)).toContain('r-054');
    await showOlder();
    expect(urls[urls.length - 1].searchParams.get('before_recognition_id')).toBe('r-054');

    // A page that shares no row with the wall: a hole, so start again from it.
    await comeBack();
    await waitFor(() => expect(ids(container)[0]).toBe('r-700'));
    expect(wallItems(container)).toHaveLength(50);
  });
});

describe('"Older ones are shown." and the button', () => {
  it('the line goes when a re-read shares no row and the wall starts again', async () => {
    let first = 0;
    recognitionReply = (url) => {
      if (url.searchParams.has('before_recognition_id')) return respond({ ok: true, items: notes(50, 54), next: null });
      first += 1;
      return first === 1
        ? respond({ ok: true, items: notes(0, 49), next: POS(49) })
        : respond({ ok: true, items: notes(700, 749), next: POS(749) });
    };
    const { container } = await renderWall();
    await showOlder();
    await waitFor(() => expect(wallItems(container)).toHaveLength(55));
    expect(screen.getByRole('status').textContent).toBe('Older ones are shown.');

    await comeBack();

    await waitFor(() => expect(ids(container)[0]).toBe('r-700'));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps the tap floor', async () => {
    recognitionReply = () => respond({ ok: true, items: notes(0, 49), next: POS(49) });
    await renderWall();
    expect(screen.getByRole('button', { name: 'Show older' }).className).toContain('min-h-[var(--tap)]');
  });

  it('a position in the wrong shape is an unreadable answer, as on the coach\'s list', async () => {
    recognitionReply = () => respond({ ok: true, items: notes(0, 49), next: { created_at: 5 } });
    const { container } = await renderWall();
    expect(wallItems(container)).toHaveLength(0);
    expect(screen.getByText('The coaches’ notes could not be loaded just now.')).toBeTruthy();
  });
});

