/**
 * @jest-environment jsdom
 */

import { act, render, screen } from '@testing-library/react';

import { announceSessionChange, changingSession, resetSessionChangedForTests, sessionChanging } from '@/src/lib/sessionChanged';

import WallOfNames from './WallOfNames';

const originalFetch = global.fetch;
let visibility: DocumentVisibilityState = 'visible';

beforeEach(() => {
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});

afterEach(() => {
  resetSessionChangedForTests();
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

function board(overrides: Record<string, unknown> = {}) {
  return {
    generated_at: '2026-08-03T15:00:00.000Z',
    name_mode: 'initials',
    total_people: 2,
    total_training: 1,
    first_year: 2019,
    last_year: 2024,
    truncated: false,
    years: [
      {
        year: 2019,
        entries: [{ key: 'aaaaaaaaaaaa', name: 'A.D.', visibility: 'initials', standing: 'came_through' }],
      },
      {
        year: 2024,
        entries: [{ key: 'bbbbbbbbbbbb', name: 'B.K.', visibility: 'initials', standing: 'training' }],
      },
    ],
    ...overrides,
  };
}

async function renderWall(response: { ok?: boolean; body?: unknown }) {
  const mock = jest.fn(async () => ({
    ok: response.ok ?? true,
    json: async () => response.body,
  } as Response));
  global.fetch = mock as unknown as typeof fetch;

  let container!: HTMLElement;
  await act(async () => {
    container = render(<WallOfNames />).container;
  });
  return { container, mock };
}

describe('the wall of names on screen', () => {
  it('draws every year, oldest first, with everybody in it', async () => {
    const { container } = await renderWall({ body: { ok: true, board: board() } });

    expect(screen.getByText('2019')).toBeTruthy();
    expect(screen.getByText('2024')).toBeTruthy();
    expect(screen.getByText('A.D.')).toBeTruthy();
    expect(screen.getByText('B.K.')).toBeTruthy();

    const years = [...container.querySelectorAll('.wall-names-year-plate')].map((el) => el.textContent);
    expect(years).toEqual(['2019', '2024']);
  });

  it('says in words why everybody is initials, so it does not read as broken', async () => {
    await renderWall({ body: { ok: true, board: board() } });
    expect(screen.getByText(/needs a signed release naming that screen/i)).toBeTruthy();
  });

  it('marks who is still training in words as well as in weight', async () => {
    // Law 3: never colour alone. A photocopy, a monochrome screen, or a reader
    // who cannot separate the two tints still gets the fact.
    await renderWall({ body: { ok: true, board: board() } });

    expect(screen.getByText('Training now')).toBeTruthy();
    expect(screen.getByText('Came through')).toBeTruthy();
  });

  it('carries no per-person number anywhere on the page', async () => {
    const { container } = await renderWall({ body: { ok: true, board: board() } });

    // Nothing beside a person's name is a number: no session count, no years
    // served, no milestone tally. A shared board that puts 233 beside one child
    // and 3 beside another ranks children against each other.
    const people = [...container.querySelectorAll('.wall-names-item')].map((el) => el.textContent ?? '');
    expect(people).toHaveLength(2);
    for (const entry of people) {
      expect({ entry, hasDigit: /\d/.test(entry) }).toEqual({ entry, hasDigit: false });
    }

    // The only numbers on the surface are the year plates and the whole-wall
    // aggregates, neither of which is a fact about one person.
    expect(screen.getByText('People on this wall')).toBeTruthy();
  });

  it('is a finished object on the day nobody is on it', async () => {
    await renderWall({
      body: {
        ok: true,
        board: board({ total_people: 0, total_training: 0, first_year: null, last_year: null, years: [] }),
      },
    });

    expect(screen.getByText('Nobody is on the wall yet')).toBeTruthy();
    expect(screen.getByText(/it never comes down/i)).toBeTruthy();
    expect(screen.getByText('Not recorded')).toBeTruthy();
  });

  it('explains the operator switch rather than showing a blank board', async () => {
    await renderWall({
      body: { ok: true, board: board({ name_mode: 'off', years: [] }) },
    });

    expect(screen.getByText(/Names are switched off/i)).toBeTruthy();
    // The lineage is still reported. The records behind it are unchanged.
    expect(screen.getByText('2019–2024')).toBeTruthy();
  });

  it('does not pretend the wall is empty when the read failed', async () => {
    await renderWall({ ok: false, body: {} });

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('The wall did not load')).toBeTruthy();
    expect(screen.queryByText('Nobody is on the wall yet')).toBeNull();
  });

  it('files an undated record under its own heading', async () => {
    await renderWall({
      body: {
        ok: true,
        board: board({
          years: [
            {
              year: null,
              entries: [{ key: 'cccccccccccc', name: 'C.D.', visibility: 'initials', standing: 'came_through' }],
            },
          ],
        }),
      },
    });

    expect(screen.getByText('Year not recorded')).toBeTruthy();
  });

  it('says what the year actually means, because the platform does not know when anybody walked in', async () => {
    await renderWall({ body: { ok: true, board: board() } });
    expect(screen.getByText(/plenty of people trained here long before any of this existed/i)).toBeTruthy();
  });
});

/**
 * F12-01. A member who stops being one while the wall is open: the names must
 * not outlive the membership that allowed them.
 */
describe('the names come down when the session may have changed', () => {
  type Answer = { status: number; body?: unknown };
  const allowed: Answer = { status: 200, body: { ok: true, board: board() } };
  const refused: Answer = { status: 403, body: { error: 'Forbidden' } };

  // Each read waits here until the test answers it, in whatever order it likes.
  // Abort is ignored on purpose: a late answer still arrives, and must be dropped.
  let waiting: Array<(answer: Answer | Error) => void> = [];

  async function answer(index: number, what: Answer | Error) {
    await act(async () => waiting[index](what));
  }

  function listenForReads() {
    waiting = [];
    global.fetch = jest.fn(() => new Promise((resolve, reject) => {
      waiting.push((what) => (what instanceof Error
        ? reject(what)
        : resolve({ ok: what.status === 200, status: what.status, json: async () => what.body })));
    })) as unknown as typeof fetch;
  }

  async function openWall() {
    listenForReads();
    const view = render(<WallOfNames />);
    await answer(0, allowed);
    expect(screen.getByText('A.D.')).toBeTruthy();
    return view;
  }

  function show(state: DocumentVisibilityState) {
    visibility = state;
    document.dispatchEvent(new Event('visibilitychange'));
  }

  function restoredFromBackForwardCache() {
    const event = new Event('pageshow');
    Object.defineProperty(event, 'persisted', { value: true });
    window.dispatchEvent(event);
  }

  const noNames = () => {
    expect(screen.queryByText('A.D.')).toBeNull();
    expect(screen.queryByText('B.K.')).toBeNull();
  };

  it.each([
    ['a session-change notice', () => announceSessionChange()],
    ['the tab being shown again', () => show('visible')],
    ['the window taking focus', () => window.dispatchEvent(new Event('focus'))],
    ['a Back/Forward restore', restoredFromBackForwardCache],
  ])('lost membership: %s takes the names down at once, and a refusal keeps them down', async (_what, happen) => {
    await openWall();

    act(() => happen());
    noNames();
    expect(waiting).toHaveLength(2);

    await answer(1, refused);
    noNames();
    expect(screen.getByText('The wall did not load')).toBeTruthy();
  });

  it('still a member: the wall comes back on the fresh answer', async () => {
    await openWall();
    act(() => announceSessionChange());
    noNames();
    await answer(1, allowed);
    expect(screen.getByText('A.D.')).toBeTruthy();
  });

  it('a read that fails outright shows no names', async () => {
    await openWall();
    act(() => announceSessionChange());
    await answer(1, new Error('network'));
    noNames();
    expect(screen.getByText('The wall did not load')).toBeTruthy();
  });

  it('drops an answer that arrives after a later read began', async () => {
    await openWall();
    act(() => announceSessionChange());
    act(() => announceSessionChange());
    await answer(2, refused);
    await answer(1, allowed);
    noNames();
    expect(screen.getByText('The wall did not load')).toBeTruthy();
  });

  it.each([
    ['the tab was hidden', () => show('hidden')],
    ['a sign-out began', () => void changingSession(new Promise<void>(() => {}))],
  ])('drops an answer that arrives after %s, with no newer read out', async (_what, happen) => {
    await openWall();
    act(() => window.dispatchEvent(new Event('focus')));
    act(() => happen());
    expect(waiting).toHaveLength(2);
    await answer(1, allowed);
    noNames();
  });

  it('waits for a sign-out to end before it asks again', async () => {
    await openWall();
    let finish!: () => void;
    let change!: Promise<void>;
    act(() => {
      change = changingSession(new Promise<void>((resolve) => { finish = resolve; }));
    });
    noNames();
    expect(waiting).toHaveLength(1);

    await act(async () => {
      finish();
      await change;
    });
    expect(waiting).toHaveLength(2);
    await answer(1, refused);
    noNames();
  });

  // The header listens on every page, so the module knows of the change before
  // the wall is opened by a link.
  function changeAlreadyRunning() {
    let finish!: () => void;
    const change = changingSession(new Promise<void>((resolve) => { finish = resolve; }));
    return async () => {
      finish();
      await change;
    };
  }

  it('opened while a session change is running: no names and no read until it ends (F12-02)', async () => {
    listenForReads();
    const end = changeAlreadyRunning();
    render(<WallOfNames />);
    noNames();
    expect(screen.getByRole('status')).toBeTruthy();
    expect(waiting).toHaveLength(0);

    await act(end);
    expect(waiting).toHaveLength(1);
    await answer(0, refused);
    noNames();
  });

  it('opened while a change is running whose end never comes: the next return reads', async () => {
    listenForReads();
    changeAlreadyRunning();
    render(<WallOfNames />);
    expect(waiting).toHaveLength(0);
    act(() => window.dispatchEvent(new Event('focus')));
    expect(waiting).toHaveLength(1);
    await answer(0, allowed);
    expect(screen.getByText('A.D.')).toBeTruthy();
  });

  it.each([
    ['no channel', undefined],
    ['a channel that is blocked', class { constructor() { throw new Error('blocked'); } }],
  ])('a window that can hear no change, with %s and no storage, still reads at once', async (_what, channel) => {
    const owner = window as unknown as { BroadcastChannel?: unknown };
    const real = owner.BroadcastChannel;
    owner.BroadcastChannel = channel;
    const storage = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    try {
      await openWall();
      // The case this is about: true here with no change running.
      expect(sessionChanging()).toBe(true);
    } finally {
      storage.mockRestore();
      owner.BroadcastChannel = real;
    }
  });

  it('a window with a channel but no storage still waits for a running change', async () => {
    const owner = window as unknown as { BroadcastChannel?: unknown };
    const real = owner.BroadcastChannel;
    owner.BroadcastChannel = class { postMessage() {} close() {} };
    const storage = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    try {
      listenForReads();
      const end = changeAlreadyRunning();
      render(<WallOfNames />);
      expect(waiting).toHaveLength(0);
      await act(end);
      expect(waiting).toHaveLength(1);
    } finally {
      storage.mockRestore();
      owner.BroadcastChannel = real;
    }
  });

  it.each([
    ['hidden', () => show('hidden')],
    ['left', () => window.dispatchEvent(new Event('pagehide'))],
  ])('a tab that is %s holds no names and asks for none', async (_what, leave) => {
    await openWall();
    act(() => {
      leave();
      // Inside act(), before it flushes anything: the names must be gone when
      // the handler returns, since the browser may freeze the page right after.
      noNames();
    });
    expect(waiting).toHaveLength(1);
  });

  it('a session change behind a hidden tab asks nothing until the tab is shown', async () => {
    await openWall();
    act(() => show('hidden'));
    act(() => announceSessionChange());
    expect(waiting).toHaveLength(1);
    act(() => show('visible'));
    expect(waiting).toHaveLength(2);
  });

  it('holds the height of the wall while it reads again, so nobody loses their place', async () => {
    // jsdom lays nothing out: a page holding names is 4000 tall here, and one
    // holding none is as tall as the room held for it.
    const height = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.querySelector('.wall-names-item') ? 4000 : parseInt(this.style.minHeight, 10) || 300;
    });
    try {
      const { container } = await openWall();
      const page = container.querySelector<HTMLElement>('main > div');

      act(() => window.dispatchEvent(new Event('focus')));
      noNames();
      expect(page?.style.minHeight).toBe('4000px');
      act(() => window.dispatchEvent(new Event('focus')));
      expect(page?.style.minHeight).toBe('4000px');

      await answer(2, allowed);
      expect(page?.style.minHeight).toBe('');

      // A refusal lets the room go too, so its message is not left off screen.
      act(() => window.dispatchEvent(new Event('focus')));
      expect(page?.style.minHeight).toBe('4000px');
      await answer(3, refused);
      expect(page?.style.minHeight).toBe('');
    } finally {
      height.mockRestore();
    }
  });

  it('stops listening once the page is closed', async () => {
    const { unmount } = await openWall();
    unmount();
    act(() => {
      announceSessionChange();
      show('visible');
      window.dispatchEvent(new Event('focus'));
      restoredFromBackForwardCache();
    });
    expect(waiting).toHaveLength(1);
  });
});
