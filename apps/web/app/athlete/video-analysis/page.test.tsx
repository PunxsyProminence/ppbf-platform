/**
 * @jest-environment jsdom
 */

/**
 * The athlete's own film screen, and specifically the one thing this file
 * exists to pin: WHAT THIS SCREEN SAYS WHEN IT REFUSES.
 *
 * GET /api/pilot/video/[videoId] can now answer 409 for a guardian consent
 * condition -- a photo-only consent, or a standing withdrawal. This page's
 * generic failure text is "That round would not open. Try it again.", which is
 * the right thing to say about a hiccup and the wrong thing to say about a
 * consent refusal: retrying will refuse every time until a guardian signs, and
 * a kid told to try again will sit there trying.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

import AthleteVideoAnalysisPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

const video = (overrides: Record<string, unknown> = {}) => ({
  video_session_id: 'vid-1',
  title: 'Sparring round 3',
  file_name: 'round3.mp4',
  file_size_bytes: 2_000_000,
  status: 'ready',
  created_at: '2026-07-30T00:00:00.000Z',
  ...overrides,
});

function mockFetch(options: { openVideo?: () => Response; observations?: unknown[] } = {}) {
  return jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/pilot/video/list')) {
      return { ok: true, json: async () => ({ items: [video()], has_more: false, next_cursor: null }) } as Response;
    }
    if (url.includes('/api/pilot/shadow/observation-projection')) {
      return { ok: true, json: async () => ({ items: options.observations ?? [] }) } as Response;
    }
    // The Play path. '/list' is handled above, so a bare id is all that is
    // left under this prefix.
    if (/\/api\/pilot\/video\/[^/]+$/.test(url)) {
      return options.openVideo
        ? options.openVideo()
        : ({ ok: true, json: async () => ({ stream_url: 'https://example.invalid/stream', title: 'Sparring round 3' }) } as Response);
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  });
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe("what the athlete's film screen says when it refuses", () => {
  test("a consent refusal is shown in the server's own words, not as 'try again'", async () => {
    global.fetch = mockFetch({
      openVideo: () => ({
        ok: false,
        status: 409,
        json: async () => ({
          error: "Blocked: 1 of this athlete's guardians has withdrawn media consent.",
          code: 'GUARDIAN_CONSENT_WITHDRAWN',
        }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<AthleteVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));

    await screen.findByText("Blocked: 1 of this athlete's guardians has withdrawn media consent.");
    expect(screen.queryByText('That round would not open. Try it again.')).toBeNull();
  });

  test('a 404 keeps the retry text -- the page does not echo every status', async () => {
    // The route answers the same 404 for "not there" and "there but not
    // yours" on purpose, so there is nothing in that body worth repeating.
    // This is the test that fails if the 409 condition is ever dropped and
    // the page starts echoing whatever the server said.
    global.fetch = mockFetch({
      openVideo: () => ({
        ok: false,
        status: 404,
        json: async () => ({ error: 'Not found' }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<AthleteVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));

    await screen.findByText('That round would not open. Try it again.');
    expect(screen.queryByText('Not found')).toBeNull();
  });

  test('a 409 with no readable body falls back to the retry text rather than showing nothing', async () => {
    global.fetch = mockFetch({
      openVideo: () => ({
        ok: false,
        status: 409,
        json: async () => { throw new Error('not json'); },
      }) as unknown as Response,
    }) as unknown as typeof fetch;

    render(<AthleteVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));

    await screen.findByText('That round would not open. Try it again.');
  });

  test('a video that opens plays, and no refusal text is shown', async () => {
    global.fetch = mockFetch() as unknown as typeof fetch;

    render(<AthleteVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));

    await screen.findByText('Sparring round 3', { selector: 'h2, h3, p' });
    expect(screen.queryByText('That round would not open. Try it again.')).toBeNull();
  });
});

/*
 * COACH NOTES ON THE ATHLETE'S OWN ROUND (OD-2026-10-06-025 ruling 1). They
 * arrive with the playback response, signed with the coach's display name
 * (ruling 2), and the screen shows them under the player as a plain list.
 */
describe("coach notes on the athlete's film screen", () => {
  test('the note shows under the opened round with the coach name and date, read-only', async () => {
    global.fetch = mockFetch({
      openVideo: () => ({
        ok: true,
        json: async () => ({
          stream_url: 'https://example.invalid/stream',
          title: 'Sparring round 3',
          coach_notes: [
            { text: 'Guard dropped in round 2. Keep the right hand home.', coach_name: 'Coach Jane', noted_at: '2026-07-30T14:00:00.000Z' },
          ],
        }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<AthleteVideoAnalysisPage />);

    // Nothing about notes before a round is opened.
    expect(screen.queryByText('Coach notes')).toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));

    await screen.findByText('Coach notes');
    await screen.findByText('Guard dropped in round 2. Keep the right hand home.');
    expect(screen.getByText(/Coach Jane/)).toBeTruthy();
    // No way to write: nothing on the screen edits or adds a note.
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.body.textContent).not.toContain('coach-1');
  });

  test('a round with no note says so, rather than showing an empty heading', async () => {
    global.fetch = mockFetch({
      openVideo: () => ({
        ok: true,
        json: async () => ({ stream_url: 'https://example.invalid/stream', title: 'Sparring round 3', coach_notes: [] }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<AthleteVideoAnalysisPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));

    await screen.findByText('No coach notes on this round.');
  });

  test('a round that is refused (409) shows the refusal and no notes', async () => {
    global.fetch = mockFetch({
      openVideo: () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'Blocked: photo-only media consent on file.', code: 'GUARDIAN_CONSENT_EXCLUDES_VIDEO' }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<AthleteVideoAnalysisPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));

    await screen.findByText('Blocked: photo-only media consent on file.');
    expect(screen.queryByText('Coach notes')).toBeNull();
  });
});

describe("what SHADOW noticed, on the athlete's film screen (F-005)", () => {
  test('a system event name is left off; a note written as a sentence stays, with its state in words', async () => {
    global.fetch = mockFetch({
      observations: [
        { id: 'obs-1', source: 'event', label: 'SHADOW_AUDIT_LOGIN_ACCOUNT', entity_type: null, entity_id: null, review_state: 'unknown', created_at: '2026-10-11T12:00:00Z' },
        { id: 'obs-2', source: 'event', label: 'Your guard dropped late in round 2.', entity_type: null, entity_id: null, review_state: 'approved', created_at: '2026-10-11T12:01:00Z' },
      ],
    }) as unknown as typeof fetch;
    render(<AthleteVideoAnalysisPage />);

    await screen.findByText('Your guard dropped late in round 2.');
    expect(screen.getByText('A coach looked at it and agreed.')).toBeTruthy();
    expect(screen.queryByText('SHADOW_AUDIT_LOGIN_ACCOUNT')).toBeNull();
  });

  test('a feed holding only system events reads as nothing noticed', async () => {
    global.fetch = mockFetch({
      observations: [
        { id: 'obs-1', source: 'event', label: 'SHADOW_AUDIT_LOGIN_ACCOUNT', entity_type: null, entity_id: null, review_state: 'unknown', created_at: '2026-10-11T12:00:00Z' },
      ],
    }) as unknown as typeof fetch;
    render(<AthleteVideoAnalysisPage />);
    // "Nothing noticed yet." also shows before the feed answers, so wait for
    // the feed to have answered before reading the list.
    await waitFor(() => {
      expect((global.fetch as jest.Mock).mock.calls.some(([url]) => String(url).includes('observation-projection'))).toBe(true);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByText('Nothing noticed yet.')).toBeTruthy();
    expect(screen.queryByText('SHADOW_AUDIT_LOGIN_ACCOUNT')).toBeNull();
  });
});

/*
 * SHADOW-1 17F-F6 (Jason, 2026-12-10: "A: Yes, accepted only (Recommended)"):
 * the Film Study observations a coach accepted reach the athlete here. The
 * server sends only accepted ones, to this athlete only (shadowReadModels).
 */
describe("a coach's accepted Film Study notes, on the athlete's film screen (17F-F6)", () => {
  const filmNote = (overrides: Record<string, unknown> = {}) => ({
    id: 'film-study-prop-1',
    source: 'film_study',
    label: 'Hands drop after the jab.',
    entity_type: null,
    entity_id: null,
    review_state: 'approved',
    created_at: '2026-12-01T10:00:00Z',
    ...overrides,
  });

  test('an accepted note shows under What SHADOW noticed, with the agreed line', async () => {
    global.fetch = mockFetch({ observations: [filmNote()] }) as unknown as typeof fetch;
    render(<AthleteVideoAnalysisPage />);

    await screen.findByText('Hands drop after the jab.');
    expect(screen.getByText('A coach looked at it and agreed.')).toBeTruthy();
    expect(screen.queryByText('Nothing noticed yet.')).toBeNull();
  });

  test('a one-word accepted note is kept; a system event name beside it is still left off', async () => {
    global.fetch = mockFetch({
      observations: [
        filmNote({ label: 'Balanced.' }),
        { id: 'obs-1', source: 'event', label: 'SHADOW_AUDIT_LOGIN_ACCOUNT', entity_type: null, entity_id: null, review_state: 'unknown', created_at: '2026-12-02T12:00:00Z' },
      ],
    }) as unknown as typeof fetch;
    render(<AthleteVideoAnalysisPage />);

    await screen.findByText('Balanced.');
    expect(screen.queryByText('SHADOW_AUDIT_LOGIN_ACCOUNT')).toBeNull();
  });

  test('every fetched note is reachable: 5 first, then Show all, then Show fewer (23C-F3)', async () => {
    const notes = Array.from({ length: 12 }, (_, i) => filmNote({ id: `film-study-${i}`, label: `Note number ${i}.` }));
    global.fetch = mockFetch({ observations: notes }) as unknown as typeof fetch;
    render(<AthleteVideoAnalysisPage />);

    await screen.findByText('Note number 0.');
    expect(screen.queryByText('Note number 5.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all 12' }));
    expect(screen.getByText('Note number 11.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(screen.queryByText('Note number 11.')).toBeNull();
  });

  test('no Show all control at exactly five notes; one at six', async () => {
    const make = (n: number) => Array.from({ length: n }, (_, i) => filmNote({ id: `film-study-${i}`, label: `Note number ${i}.` }));
    global.fetch = mockFetch({ observations: make(5) }) as unknown as typeof fetch;
    const { unmount } = render(<AthleteVideoAnalysisPage />);
    await screen.findByText('Note number 4.');
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
    unmount();
    global.fetch = mockFetch({ observations: make(6) }) as unknown as typeof fetch;
    render(<AthleteVideoAnalysisPage />);
    await screen.findByRole('button', { name: 'Show all 6' });
  });

  test('no Show all control when a single note', async () => {
    global.fetch = mockFetch({ observations: [filmNote()] }) as unknown as typeof fetch;
    render(<AthleteVideoAnalysisPage />);
    await screen.findByText('Hands drop after the jab.');
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });

  test('a note with a video id links to it and Watch opens it; a note with null has no link (23C-F3)', async () => {
    global.fetch = mockFetch({
      observations: [
        filmNote({ video_session_id: 'vid-1' }),
        filmNote({ id: 'film-study-2', label: 'Footwork is square.', video_session_id: null }),
      ],
    }) as unknown as typeof fetch;
    render(<AthleteVideoAnalysisPage />);

    await screen.findByText('Footwork is square.');
    const watch = screen.getAllByRole('button', { name: 'Watch this round' });
    expect(watch).toHaveLength(1);
    fireEvent.click(watch[0]!);
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
  });

  test('with consent withdrawn, the accepted note still shows and the video still will not play (OVERWATCH Q1 A, #2561)', async () => {
    global.fetch = mockFetch({
      observations: [filmNote()],
      openVideo: () => ({
        ok: false,
        status: 409,
        json: async () => ({
          error: "Blocked: 1 of this athlete's guardians has withdrawn media consent.",
          code: 'GUARDIAN_CONSENT_WITHDRAWN',
        }),
      }) as Response,
    }) as unknown as typeof fetch;
    render(<AthleteVideoAnalysisPage />);

    await screen.findByText('Hands drop after the jab.');
    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));

    await screen.findByText("Blocked: 1 of this athlete's guardians has withdrawn media consent.");
    expect(screen.getByText('Hands drop after the jab.')).toBeTruthy();
    expect(document.querySelector('video')).toBeNull();
  });
});

/*
 * LANE AS-8, ATH-25 (Overwatch Q8 A on #2020). The way back is at the top, as
 * My Progression and the Sparring Log have it, and the foot link stays.
 * Opening a round brings the player into view -- it is drawn above the list,
 * so on a phone a round opened from further down started out of sight -- and
 * a reduced-motion reader gets no animated scroll.
 */
describe('My Film: the way back at the top, and the player brought into view', () => {
  afterEach(() => {
    clearRoleSession();
    delete (window as { matchMedia?: unknown }).matchMedia;
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  test('BackHome sits in the header, above the rounds, and the foot link is still there', async () => {
    createPersistentRoleSession('athlete');
    global.fetch = mockFetch() as unknown as typeof fetch;
    render(<AthleteVideoAnalysisPage />);
    await screen.findByRole('button', { name: 'Play' });

    const back = screen.getByRole('link', { name: 'Back to Athlete Workspace' });
    const title = screen.getByRole('heading', { level: 1, name: 'My Film' });
    expect(title.closest('header')?.contains(back)).toBe(true);
    const rounds = screen.getByRole('heading', { name: 'Your rounds' });
    expect(back.compareDocumentPosition(rounds) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to your dashboard' }).getAttribute('href')).toBe('/athlete/dashboard');
  });

  async function openRound(reduced: boolean) {
    window.matchMedia = jest.fn((query: string) => ({
      matches: reduced && query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    const calls: Array<{ text: string; options: unknown }> = [];
    // jsdom has no scrollIntoView; record each call instead.
    (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView = function (this: HTMLElement, options?: unknown) {
      calls.push({ text: this.textContent ?? '', options });
    };
    global.fetch = mockFetch() as unknown as typeof fetch;
    render(<AthleteVideoAnalysisPage />);
    expect(calls).toEqual([]);
    const play = await screen.findByRole('button', { name: 'Play' });
    await act(async () => {
      fireEvent.click(play);
    });
    const title = await screen.findByRole('heading', { level: 2, name: 'Sparring round 3' });
    return { calls, title };
  }

  test('opening a round scrolls its player into view and puts the keyboard on its title', async () => {
    const { calls, title } = await openRound(false);
    expect(calls).toEqual([{ text: 'Sparring round 3', options: { behavior: 'smooth', block: 'start' } }]);
    expect(document.activeElement).toBe(title);
  });

  test('with reduced motion asked for, the jump is not animated', async () => {
    const { calls } = await openRound(true);
    expect(calls).toEqual([{ text: 'Sparring round 3', options: { behavior: 'auto', block: 'start' } }]);
  });
});

// VIDPRIV-1 10E-F5: of two rounds opened in turn, only the latest tap's
// answer reaches the screen -- a slow first answer, or a late failure for it,
// never replaces the round the athlete chose after it.
describe('a late playback answer never shows the wrong round (VIDPRIV-1 10E-F5)', () => {
  function twoRounds(first: Promise<Response>, second: Promise<Response>) {
    return jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/pilot/video/list')) {
        return { ok: true, json: async () => ({ items: [video(), video({ video_session_id: 'vid-2', title: 'Pad work round 1', file_name: 'pads1.mp4' })], has_more: false, next_cursor: null }) } as Response;
      }
      if (url.endsWith('/api/pilot/video/vid-1')) return first;
      if (url.endsWith('/api/pilot/video/vid-2')) return second;
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }
  function deferred() {
    let resolve: (response: Response) => void = () => {};
    const promise = new Promise<Response>((r) => { resolve = r; });
    return { promise, resolve };
  }
  const opened = (title: string, url: string) =>
    ({ ok: true, json: async () => ({ stream_url: url, title, coach_notes: [] }) } as Response);

  test("the first round's answer landing last does not replace the second", async () => {
    const first = deferred();
    const second = deferred();
    global.fetch = twoRounds(first.promise, second.promise) as unknown as typeof fetch;

    render(<AthleteVideoAnalysisPage />);
    const [playA, playB] = await screen.findAllByRole('button', { name: 'Play' });
    fireEvent.click(playA);
    fireEvent.click(playB);

    await act(async () => { second.resolve(opened('Pad work round 1', 'https://example.invalid/b')); });
    await screen.findByText('Pad work round 1', { selector: 'h2' });
    await act(async () => { first.resolve(opened('Sparring round 3', 'https://example.invalid/a')); });

    expect(screen.getByText('Pad work round 1', { selector: 'h2' })).toBeTruthy();
    expect(screen.queryByText('Sparring round 3', { selector: 'h2' })).toBeNull();
    expect(document.querySelector('video')?.getAttribute('src')).toBe('https://example.invalid/b');
  });

  test("a late failure for the first round shows no refusal over the second", async () => {
    const first = deferred();
    const second = deferred();
    global.fetch = twoRounds(first.promise, second.promise) as unknown as typeof fetch;

    render(<AthleteVideoAnalysisPage />);
    const [playA, playB] = await screen.findAllByRole('button', { name: 'Play' });
    fireEvent.click(playA);
    fireEvent.click(playB);

    await act(async () => { second.resolve(opened('Pad work round 1', 'https://example.invalid/b')); });
    await screen.findByText('Pad work round 1', { selector: 'h2' });
    await act(async () => { first.resolve({ ok: false, status: 404, json: async () => ({}) } as Response); });

    expect(screen.queryByText('That round would not open. Try it again.')).toBeNull();
    expect(screen.getByText('Pad work round 1', { selector: 'h2' })).toBeTruthy();
  });

  test('a round closed before its answer lands stays closed', async () => {
    const first = deferred();
    const second = deferred();
    global.fetch = twoRounds(first.promise, second.promise) as unknown as typeof fetch;

    render(<AthleteVideoAnalysisPage />);
    const [, playB] = await screen.findAllByRole('button', { name: 'Play' });
    fireEvent.click(playB);
    await act(async () => { second.resolve(opened('Pad work round 1', 'https://example.invalid/b')); });
    await screen.findByText('Pad work round 1', { selector: 'h2' });

    fireEvent.click(screen.getAllByRole('button', { name: 'Play' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await act(async () => { first.resolve(opened('Sparring round 3', 'https://example.invalid/a')); });

    expect(document.querySelector('video')).toBeNull();
  });

  test("Close does not hide a consent refusal for the latest tap", async () => {
    const first = deferred();
    const second = deferred();
    global.fetch = twoRounds(first.promise, second.promise) as unknown as typeof fetch;

    render(<AthleteVideoAnalysisPage />);
    const [, playB] = await screen.findAllByRole('button', { name: 'Play' });
    fireEvent.click(playB);
    await act(async () => { second.resolve(opened('Pad work round 1', 'https://example.invalid/b')); });
    await screen.findByText('Pad work round 1', { selector: 'h2' });

    fireEvent.click(screen.getAllByRole('button', { name: 'Play' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await act(async () => {
      first.resolve({ ok: false, status: 409, json: async () => ({ error: 'A guardian has withdrawn consent for this video.' }) } as Response);
    });

    expect(screen.getByText('A guardian has withdrawn consent for this video.')).toBeTruthy();
    expect(document.querySelector('video')).toBeNull();
  });

  test("a newer tap clears an older tap's refusal", async () => {
    const first = deferred();
    const second = deferred();
    global.fetch = twoRounds(first.promise, second.promise) as unknown as typeof fetch;

    render(<AthleteVideoAnalysisPage />);
    const [playA, playB] = await screen.findAllByRole('button', { name: 'Play' });
    fireEvent.click(playA);
    await act(async () => {
      first.resolve({ ok: false, status: 409, json: async () => ({ error: 'A guardian has withdrawn consent for this video.' }) } as Response);
    });
    await screen.findByText('A guardian has withdrawn consent for this video.');

    fireEvent.click(playB);
    await act(async () => { second.resolve(opened('Pad work round 1', 'https://example.invalid/b')); });

    await screen.findByText('Pad work round 1', { selector: 'h2' });
    expect(screen.queryByText('A guardian has withdrawn consent for this video.')).toBeNull();
  });
});


// VIDREVIEW-1 PR b1: My Film pages (items 6 and 7).
describe('My Film paging and reading again on return (VIDREVIEW-1 PR b1)', () => {
  const clip = (n: number, extra: Record<string, unknown> = {}) =>
    video({ video_session_id: `clip-${n}`, title: `Clip ${n}`, file_name: `c${n}.mp4`, created_at: new Date(Date.UTC(2026, 6, 30, 0, 0, 0) - n * 1000).toISOString(), ...extra });
  const cursorOf = (n: number) => ({ before_at: clip(n).created_at, before_id: `clip-${n}` });

  type Answer = () => Promise<Response> | Response;
  function film(listAnswers: Answer[], urls: string[] = []) {
    let i = 0;
    return jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/pilot/video/list')) {
        urls.push(url);
        const answer = listAnswers[Math.min(i, listAnswers.length - 1)];
        i += 1;
        return answer();
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }
  const page = (items: unknown[], more: boolean, cursor: unknown = null) =>
    ({ ok: true, json: async () => ({ items, has_more: more, next_cursor: cursor }) }) as Response;

  beforeEach(() => {
    createPersistentRoleSession('athlete');
  });

  async function open() {
    render(<AthleteVideoAnalysisPage />);
    await act(async () => { await Promise.resolve(); });
  }
  const comeBack = async () => {
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
  };

  it('Show older sends the cursor, appends once, skips a repeat, and says so', async () => {
    const urls: string[] = [];
    global.fetch = film([() => page([clip(1), clip(2)], true, cursorOf(2)), () => page([clip(2), clip(3)], false)], urls) as unknown as typeof fetch;
    await open();
    expect(await screen.findByText('Clip 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    expect(await screen.findByText('Clip 3')).toBeTruthy();
    expect(urls[1]).toContain(`before_at=${encodeURIComponent(clip(2).created_at)}`);
    expect(urls[1]).toContain('before_id=clip-2');
    expect(screen.getAllByText('Clip 2')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    expect(screen.getByText('That is all of your film.').getAttribute('role')).toBe('status');
  });

  it('a second press while Show older is running sends nothing', async () => {
    const urls: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    global.fetch = film([() => page([clip(1)], true, cursorOf(1)), async () => { await gate; return page([clip(2)], false); }], urls) as unknown as typeof fetch;
    await open();
    const button = await screen.findByRole('button', { name: 'Show older' });
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Loading…' }));
    expect(urls).toHaveLength(2);
    await act(async () => { release(); await Promise.resolve(); });
    expect(await screen.findByText('Clip 2')).toBeTruthy();
  });

  it('a failed older read keeps the list and says so as an alert', async () => {
    global.fetch = film([() => page([clip(1)], true, cursorOf(1)), () => ({ ok: false, status: 500, json: async () => ({}) }) as Response]) as unknown as typeof fetch;
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    const alert = await screen.findByText('Older film could not be read. Try again.');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(screen.getByText('Clip 1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show older' })).toBeTruthy();
  });

  it('focus stays in the list when Show older goes away: on the first added row', async () => {
    global.fetch = film([() => page([clip(1)], true, cursorOf(1)), () => page([clip(2)], false)]) as unknown as typeof fetch;
    await open();
    const button = await screen.findByRole('button', { name: 'Show older' });
    button.focus();
    fireEvent.click(button);
    await screen.findByText('Clip 2');
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-film-row')).toBe('clip-2');
  });

  it('a 2xx without items, or with a bad flag or cursor, is a failed read and never "no film yet"', async () => {
    for (const body of [{}, { items: [] }, { items: [clip(1)], has_more: 'yes' }, { items: [clip(1)], has_more: true, next_cursor: { before_at: 'nope', before_id: 'x' } }, { items: [clip(1)], has_more: true }]) {
      global.fetch = film([() => ({ ok: true, json: async () => body }) as Response]) as unknown as typeof fetch;
      const view = render(<AthleteVideoAnalysisPage />);
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(await screen.findByText('Your film did not load. Try again in a minute.')).toBeTruthy();
      expect(screen.queryByText(/No film yet/)).toBeNull();
      view.unmount();
    }
  });

  it('film released while the page was away shows when the person comes back', async () => {
    global.fetch = film([() => page([clip(2)], false), () => page([clip(1), clip(2)], false)]) as unknown as typeof fetch;
    await open();
    await screen.findByText('Clip 2');
    await comeBack();
    expect(await screen.findByText('Clip 1')).toBeTruthy();
    expect(screen.getAllByText('Clip 2')).toHaveLength(1);
  });

  it('a read on return drops a loaded row the fresh page no longer holds, and keeps the older pages', async () => {
    global.fetch = film([
      () => page([clip(1), clip(2)], true, cursorOf(2)),
      () => page([clip(3), clip(4)], false),
      () => page([clip(1), clip(3)], true, cursorOf(3)),
    ]) as unknown as typeof fetch;
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    await screen.findByText('Clip 4');
    await comeBack();
    await waitFor(() => expect(screen.queryByText('Clip 2')).toBeNull());
    expect(screen.getByText('Clip 1')).toBeTruthy();
    expect(screen.getByText('Clip 3')).toBeTruthy();
    expect(screen.getByText('Clip 4')).toBeTruthy();
  });

  it('a failed quiet read keeps the film and says nothing new; with no film it says "could not be checked", not "no film yet"', async () => {
    global.fetch = film([() => page([clip(1)], false), () => ({ ok: false, status: 500, json: async () => ({}) }) as Response]) as unknown as typeof fetch;
    await open();
    await screen.findByText('Clip 1');
    await comeBack();
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText('Clip 1')).toBeTruthy();
    expect(screen.queryByText('Your film could not be checked just now.')).toBeNull();
  });

  it('a failed quiet read after an empty read says it could not be checked, never that there is no film', async () => {
    global.fetch = film([() => page([], false), () => ({ ok: false, status: 500, json: async () => ({}) }) as Response]) as unknown as typeof fetch;
    await open();
    await screen.findByText(/No film yet/);
    await comeBack();
    expect((await screen.findByText('Your film could not be checked just now.')).closest('[role="alert"]')).toBeTruthy();
    expect(screen.queryByText(/No film yet/)).toBeNull();
  });

  it('overlapping return events are one read, and an answer after unmount changes nothing', async () => {
    const urls: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    global.fetch = film([() => page([clip(1)], false), async () => { await gate; return page([clip(1), clip(0)], false); }], urls) as unknown as typeof fetch;
    const view = render(<AthleteVideoAnalysisPage />);
    await screen.findByText('Clip 1');
    await comeBack();
    await comeBack();
    await comeBack();
    expect(urls).toHaveLength(2);
    view.unmount();
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    expect(errors).not.toHaveBeenCalled();
  });

  it('the Check for new film button reads again', async () => {
    global.fetch = film([() => page([clip(2)], false), () => page([clip(1), clip(2)], false)]) as unknown as typeof fetch;
    await open();
    await screen.findByText('Clip 2');
    fireEvent.click(screen.getByRole('button', { name: 'Check for new film' }));
    expect(await screen.findByText('Clip 1')).toBeTruthy();
  });
});
