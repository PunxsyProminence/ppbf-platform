/**
 * @jest-environment jsdom
 */

// THE PUBLISH PICKER SAYS ITS LIST IS CUT (COACHREACH-1 PR c; REVIEW-3P
// 30C-F2, with 10D-F3, 10E-F3, 16G-F2, 18J-F2). The picker offers the ready
// clips with an athlete out of the newest page of the gym's clips; when older
// ones exist it says so and "Show older" reads them, so an older ready clip of
// any gym athlete can be published again. Kept in its own file beside
// page.test.tsx, which another open lane appends to.

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import CoachVideoPublicationsPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

const SESSION_PATH = '/api/pilot/auth/session';

const clip = (overrides: Record<string, unknown>) => ({
  video_session_id: 'vid-x',
  title: 'Clip',
  athlete_id: 'ath-1',
  status: 'ready',
  created_at: '2026-11-01T00:00:00.000Z',
  ...overrides,
});

// The newest page holds only footage the picker cannot offer (unassigned, and
// one still held for review); the older page holds a ready clip of an athlete.
const unassigned = clip({ video_session_id: 'vid-team', title: 'Team warm-up', athlete_id: null, created_at: '2026-11-03T00:00:00.000Z' });
const held = clip({ video_session_id: 'vid-held', title: 'Held upload', status: 'quarantined', created_at: '2026-11-02T00:00:00.000Z' });
const olderReady = clip({ video_session_id: 'vid-old', title: 'Older pad work', created_at: '2026-09-02T00:00:00.000Z' });

function pagedFetch({ olderFails = false } = {}) {
  const videoReads: string[] = [];
  let failOnce = olderFails;
  const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(SESSION_PATH)) {
      return { ok: true, json: async () => ({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' }) } as Response;
    }
    if (url.includes('/api/pilot/video/list')) {
      videoReads.push(url);
      const params = new URL(url, 'http://localhost').searchParams;
      if (params.get('before_at')) {
        if (failOnce) {
          failOnce = false;
          return { ok: false, status: 503, json: async () => ({}) } as Response;
        }
        return { ok: true, json: async () => ({ items: [olderReady], has_more: false }) } as Response;
      }
      // A re-read down to an older held clip asks for pages of 100 and gets
      // everything back to it.
      if (params.get('limit') === '100') {
        return { ok: true, json: async () => ({ items: [unassigned, held, olderReady], has_more: false }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [unassigned, held], has_more: true }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  });
  return { fetchMock, videoReads };
}

async function openForm() {
  render(<CoachVideoPublicationsPage />);
  fireEvent.click(await screen.findByRole('button', { name: '+ New Publication' }));
  return screen.findByDisplayValue('-- Choose Video --') as Promise<HTMLSelectElement>;
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Coach Video Publications -- the publish picker pages back', () => {
  test('COACHREACH-1: a re-read that lands after Show older does not cut the older clip back off', async () => {
    let releaseReread: (() => void) | null = null;
    let rereadStarted = false;
    let firstListRead = true;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' }) } as Response;
      }
      if (url.includes('/api/pilot/video/list')) {
        const params = new URL(url, 'http://localhost').searchParams;
        if (params.get('before_at')) return { ok: true, json: async () => ({ items: [olderReady], has_more: false }) } as Response;
        if (firstListRead) {
          firstListRead = false;
          return { ok: true, json: async () => ({ items: [unassigned, held], has_more: true }) } as Response;
        }
        // The return's re-read: held in flight until released.
        rereadStarted = true;
        await new Promise<void>((resolve) => { releaseReread = resolve; });
        return { ok: true, json: async () => ({ items: [unassigned, held, olderReady], has_more: false }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    const picker = await openForm();
    await screen.findByRole('button', { name: 'Show older' });

    // Come back to the screen: the re-read starts and hangs.
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(rereadStarted).toBe(true));

    // Show older lands first.
    fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    await within(picker).findByRole('option', { name: /Older pad work/ });

    // Then the re-read lands; the older clip stays.
    await act(async () => {
      releaseReread!();
    });
    expect(within(picker).getByRole('option', { name: /Older pad work/ })).toBeTruthy();
  });

  test('COACHREACH-1: a cut list with nothing publishable says so, never "No videos linked to an athlete yet"', async () => {
    global.fetch = pagedFetch().fetchMock as unknown as typeof fetch;

    await openForm();

    expect((await screen.findByTestId('publish-videos-cut')).textContent).toContain(
      'None of the newest 2 videos is ready with an athlete on it. Show older to look further back.',
    );
    expect(screen.queryByText(/No videos linked to an athlete yet/)).toBeNull();
  });

  test('COACHREACH-1: Show older offers an older ready clip in the picker, and the notice goes when nothing older is left', async () => {
    const { fetchMock, videoReads } = pagedFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    const picker = await openForm();
    fireEvent.click(await screen.findByRole('button', { name: 'Show older' }));

    expect(await within(picker).findByRole('option', { name: /Older pad work/ })).toBeTruthy();
    const olderRead = new URL(videoReads.find((url) => url.includes('before_at='))!, 'http://localhost');
    expect(olderRead.searchParams.get('before_id')).toBe('vid-held');
    await waitFor(() => expect(screen.queryByTestId('publish-videos-cut')).toBeNull());
  });

  test('COACHREACH-1: a failed older page keeps the picker as it was, says so, and Try again reads it', async () => {
    global.fetch = pagedFetch({ olderFails: true }).fetchMock as unknown as typeof fetch;

    const picker = await openForm();
    fireEvent.click(await screen.findByRole('button', { name: 'Show older' }));

    expect(await screen.findByText('Could not load older videos.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await within(picker).findByRole('option', { name: /Older pad work/ })).toBeTruthy();
  });

  test('COACHREACH-1: a return to the screen re-reads down to the older clip, so it stays in the picker', async () => {
    const { fetchMock, videoReads } = pagedFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    const picker = await openForm();
    fireEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    await within(picker).findByRole('option', { name: /Older pad work/ });

    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => expect(videoReads.some((url) => url.includes('limit=100'))).toBe(true));
    expect(within(picker).getByRole('option', { name: /Older pad work/ })).toBeTruthy();
  });
});
