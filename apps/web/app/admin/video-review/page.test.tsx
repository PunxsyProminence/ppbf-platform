/**
 * @jest-environment jsdom
 */

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import VideoReviewManagementPage from './page';
import { getRoleSessionSnapshot } from '@/components/roleSession';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('@/components/roleSession', () => ({
  ...jest.requireActual('@/components/roleSession'),
  getRoleSessionSnapshot: jest.fn(),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

// The address's query, per test. Empty is the ordinary review.
let searchParams = new URLSearchParams();
jest.mock('next/navigation', () => ({
  useSearchParams: () => searchParams,
}));

const mockGetRoleSessionSnapshot = getRoleSessionSnapshot as jest.Mock;
const originalFetch = global.fetch;

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as Response;
}

afterEach(() => {
  global.fetch = originalFetch;
  searchParams = new URLSearchParams();
  jest.clearAllMocks();
});

describe('VideoReviewManagementPage', () => {
  it('renders WrongRoleNotice for platform_owner role', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'platform_owner', expiresAt: Date.now() + 10000 });
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(screen.getByText('Video review escalation is managed per gym')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Omega' }).getAttribute('href')).toBe('/admin/platform');
  });

  it('renders quarantined videos list for organization admin', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });

    const videoItems = [
      {
        video_session_id: 'vid-101',
        title: 'Sparring Drill 1',
        notes: 'Needs review',
        file_name: 'clip.mp4',
        file_size_bytes: 1048576,
        mime_type: 'video/mp4',
        status: 'quarantined',
        scan_state: 'needs_human_review',
        athlete_id: 'ath-001',
        uploaded_by_account_id: 'coach-1',
        created_at: '2026-08-01T12:00:00Z',
      },
    ];

    const fetchMock = jest.fn(async (url: string) => {
      if (String(url).includes('/api/pilot/video/list')) {
        return jsonResponse({ items: videoItems, has_more: false });
      }
      return jsonResponse({ ok: true });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/pilot/video/list'),
        expect.objectContaining({ method: 'GET' }),
      ),
    );

    expect(screen.getByText('Video Scan Review')).toBeTruthy();
    expect(await screen.findByText('Sparring Drill 1')).toBeTruthy();
    // VIDREVIEW-1 item 4: no ids on the card. The athlete is a name (see below).
    expect(document.body.textContent ?? '').not.toContain('vid-101');
    expect(document.body.textContent ?? '').not.toContain('ath-001');
    expect(screen.getByText(/Athlete: Athlete name not on file/)).toBeTruthy();
  });

  // OD-2026-10-06-025, "Show coach name, hide ID": who filmed it is a name.
  it('prints who filmed a clip by name, never the uploading account id', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });
    const clip = {
      video_session_id: 'vid-101',
      title: 'Sparring Drill 1',
      notes: '',
      file_name: 'clip.mp4',
      file_size_bytes: 1048576,
      mime_type: 'video/mp4',
      status: 'quarantined',
      scan_state: 'needs_human_review',
      athlete_id: 'ath-001',
      uploaded_by_account_id: 'acct-coach-91c',
      created_at: '2026-08-01T12:00:00Z',
    };
    global.fetch = jest.fn(async () => jsonResponse({
      items: [
        { ...clip, uploaded_by_name: 'Sam Rivera' },
        { ...clip, video_session_id: 'vid-102', title: 'Sparring Drill 2' },
      ],
      has_more: false,
    })) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText(/Filmed by: Sam Rivera/)).toBeTruthy();
    // A row from a server that sent no name reads as the floor, not the id.
    expect(screen.getByText(/Filmed by: Gym office/)).toBeTruthy();
    expect(document.body.textContent ?? '').not.toContain('acct-coach-91c');
  });

  it('requests temporary review link when Inspect / Watch Video is clicked', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });

    const videoItems = [
      {
        video_session_id: 'vid-101',
        title: 'Sparring Drill 1',
        notes: 'Needs review',
        file_name: 'clip.mp4',
        file_size_bytes: 1048576,
        mime_type: 'video/mp4',
        status: 'quarantined',
        scan_state: 'needs_human_review',
        athlete_id: 'ath-001',
        uploaded_by_account_id: 'coach-1',
        created_at: '2026-08-01T12:00:00Z',
      },
    ];

    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/video/list')) {
        return jsonResponse({ items: videoItems, has_more: false });
      }
      if (String(url).includes('/api/pilot/video/review-link') && init?.method === 'POST') {
        return jsonResponse({
          ok: true,
          video_session_id: 'vid-101',
          url: 'https://blob.example.com/stream?sas=token',
          scan_detail: 'Sensitive content scan flagged for review',
          expires_in_minutes: 15,
        });
      }
      return jsonResponse({ ok: true });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    const inspectBtn = await screen.findByRole('button', { name: 'Inspect / Watch Video' });
    fireEvent.click(inspectBtn);

    expect(await screen.findByText(/Temporary inspection link, open until/)).toBeTruthy();
    expect(
      screen.getByText('Automated Scanner Detail: Sensitive content scan flagged for review'),
    ).toBeTruthy();
  });

  it('submits approve decision to scan-review route', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });

    const videoItems = [
      {
        video_session_id: 'vid-101',
        title: 'Sparring Drill 1',
        notes: 'Needs review',
        file_name: 'clip.mp4',
        file_size_bytes: 1048576,
        mime_type: 'video/mp4',
        status: 'quarantined',
        scan_state: 'needs_human_review',
        athlete_id: 'ath-001',
        uploaded_by_account_id: 'coach-1',
        created_at: '2026-08-01T12:00:00Z',
      },
    ];

    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/video/list')) {
        return jsonResponse({ items: videoItems, has_more: false });
      }
      if (String(url).includes('/api/pilot/video/review-link') && init?.method === 'POST') {
        return jsonResponse({ ok: true, url: 'https://blob.example.com/s?sas=t', expires_in_minutes: 15 });
      }
      if (String(url).includes('/api/pilot/video/scan-review') && init?.method === 'POST') {
        return jsonResponse({
          ok: true,
          video_session_id: 'vid-101',
          decision: 'approve',
          status: 'ready',
          scan_state: 'cleared',
        });
      }
      return jsonResponse({ ok: true });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);

    render(<VideoReviewManagementPage />);

    // Approve now requires the reviewer to have opened the footage first, so the
    // happy path has to inspect before it can decide.
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect / Watch Video' }));
    await screen.findByText(/Temporary inspection link, open until/);

    const approveBtn = await screen.findByRole('button', { name: 'Approve Video (Set Ready)' });
    fireEvent.click(approveBtn);

    expect(
      await screen.findByText('✓ "Sparring Drill 1" approved: it is ready.'),
    ).toBeTruthy();
    expect(confirmSpy).toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('refuses to approve a video the reviewer has not opened', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });

    const fetchMock = jest.fn(async (url: string) => {
      if (String(url).includes('/api/pilot/video/list')) {
        return jsonResponse({
          items: [
            {
              video_session_id: 'vid-101',
              title: 'Sparring Drill 1',
              notes: 'Needs review',
              file_name: 'clip.mp4',
              file_size_bytes: 1048576,
              mime_type: 'video/mp4',
              status: 'quarantined',
              scan_state: 'needs_human_review',
              athlete_id: 'ath-001',
              uploaded_by_account_id: 'coach-1',
              created_at: '2026-08-01T12:00:00Z',
            },
          ],
          has_more: false,
        });
      }
      return jsonResponse({ ok: true });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    const approveBtn = await screen.findByRole('button', { name: 'Approve Video (Set Ready)' });
    // aria-disabled, not disabled, so a press never drops focus (house rule).
    expect(approveBtn.getAttribute('aria-disabled')).toBe('true');
    // The reason is stated in words, not carried by the disabled styling alone.
    expect(screen.getByTestId('approve-gate-vid-101')).toBeTruthy();

    // And no decision request escapes even if the click lands.
    fireEvent.click(approveBtn);
    expect(
      fetchMock.mock.calls.filter((call) => String(call[0]).includes('/scan-review')),
    ).toHaveLength(0);
  });

  it('abandons the approval when the reviewer cancels the confirm', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });

    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/video/list')) {
        return jsonResponse({
          items: [
            {
              video_session_id: 'vid-101',
              title: 'Sparring Drill 1',
              notes: 'Needs review',
              file_name: 'clip.mp4',
              file_size_bytes: 1048576,
              mime_type: 'video/mp4',
              status: 'quarantined',
              scan_state: 'needs_human_review',
              athlete_id: 'ath-001',
              uploaded_by_account_id: 'coach-1',
              created_at: '2026-08-01T12:00:00Z',
            },
          ],
          has_more: false,
        });
      }
      if (String(url).includes('/api/pilot/video/review-link') && init?.method === 'POST') {
        return jsonResponse({ ok: true, url: 'https://blob.example.com/s?sas=t', expires_in_minutes: 15 });
      }
      return jsonResponse({ ok: true });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false);

    render(<VideoReviewManagementPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Inspect / Watch Video' }));
    await screen.findByText(/Temporary inspection link, open until/);

    fireEvent.click(await screen.findByRole('button', { name: 'Approve Video (Set Ready)' }));

    expect(confirmSpy).toHaveBeenCalled();
    expect(
      fetchMock.mock.calls.filter((call) => String(call[0]).includes('/scan-review')),
    ).toHaveLength(0);
    confirmSpy.mockRestore();
  });

  it('submits block decision to scan-review route', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });

    const videoItems = [
      {
        video_session_id: 'vid-102',
        title: 'Drill 2',
        notes: 'Flagged',
        file_name: 'clip2.mp4',
        file_size_bytes: 2048576,
        mime_type: 'video/mp4',
        status: 'quarantined',
        scan_state: 'blocked',
        athlete_id: 'ath-002',
        uploaded_by_account_id: 'coach-2',
        created_at: '2026-08-02T12:00:00Z',
      },
    ];

    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/video/list')) {
        return jsonResponse({ items: videoItems, has_more: false });
      }
      if (String(url).includes('/api/pilot/video/scan-review') && init?.method === 'POST') {
        return jsonResponse({
          ok: true,
          video_session_id: 'vid-102',
          decision: 'block',
          status: 'quarantined',
          scan_state: 'blocked',
        });
      }
      return jsonResponse({ ok: true });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    const blockBtn = await screen.findByRole('button', { name: 'Block Video (Keep Quarantined)' });
    fireEvent.click(blockBtn);

    expect(
      await screen.findByText('✓ "Drill 2" blocked: it stays locked away.'),
    ).toBeTruthy();
  });
});

// A failed read of the safeguarding queue is not "nothing is waiting". Before
// this, the catch set only the alert and left `videos` at [], so the page said
// "Quarantined Videos (0)" and "No quarantined videos requiring admin review at
// this time." directly under it.
describe('a quarantine list that could not be read', () => {
  const EMPTY_SENTENCE = 'No videos are waiting for a decision.';
  const UNAVAILABLE_SENTENCE =
    'These videos could not be loaded. The list is unavailable, not empty. Reload to retry.';

  const failures: Array<[string, () => Promise<Response>]> = [
    ['answers non-ok', async () => jsonResponse({ error: 'Database unavailable' }, false, 500)],
    ['rejects', async () => { throw new Error('network down'); }],
    ['answers 200 without a list', async () => jsonResponse({ ok: true })],
    [
      'answers 200 with a body that will not parse',
      async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token'); } }) as unknown as Response,
    ],
  ];

  it.each(failures)('says unavailable, never zero or empty, when the read %s', async (_label, listRead) => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });
    global.fetch = jest.fn(listRead) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText(UNAVAILABLE_SENTENCE)).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByText(EMPTY_SENTENCE)).toBeNull();
    expect(document.body.textContent).not.toContain('Waiting for a decision (0)');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Waiting for a decision');
  });

  it('still says none are waiting when the read succeeded and the list is empty', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });
    global.fetch = jest.fn(async () => jsonResponse({ items: [], has_more: false })) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText(EMPTY_SENTENCE)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Waiting for a decision (0)');
    expect(screen.queryByText(UNAVAILABLE_SENTENCE)).toBeNull();
  });

  it('does not leave the previous list standing when the re-read after a decision fails', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });

    let listReads = 0;
    global.fetch = jest.fn(async (url: string) => {
      if (String(url).includes('/api/pilot/video/list')) {
        listReads += 1;
        if (listReads > 1) return jsonResponse({ error: 'Database unavailable' }, false, 500);
        return jsonResponse({
          items: [
            {
              video_session_id: 'vid-103',
              title: 'Drill 3',
              notes: '',
              file_name: 'clip3.mp4',
              file_size_bytes: 1,
              mime_type: 'video/mp4',
              status: 'quarantined',
              scan_state: 'blocked',
              athlete_id: 'ath-003',
              uploaded_by_account_id: 'coach-3',
              created_at: '2026-08-03T12:00:00Z',
            },
          ],
          has_more: false,
        });
      }
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Block Video (Keep Quarantined)' }));

    expect(await screen.findByText(UNAVAILABLE_SENTENCE)).toBeTruthy();
    expect(screen.queryByText('Drill 3')).toBeNull();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Waiting for a decision');
  });
});

/*
 * ?filter=refused-team is where the top bar's refused-team-clips count leads
 * (#1445). It lists the server's set -- the same predicate the count reads --
 * not a client filter over a capped page of everything.
 */
describe('the refused team clips view behind the top-bar count', () => {
  function refusedClip(id: string) {
    return {
      video_session_id: id,
      title: `Team clip ${id}`,
      notes: '',
      file_name: `${id}.mp4`,
      file_size_bytes: 1024,
      mime_type: 'video/mp4',
      status: 'quarantined',
      scan_state: 'blocked',
      athlete_id: null,
      uploaded_by_account_id: 'coach-1',
      created_at: '2026-08-02T12:00:00Z',
    };
  }

  function listUrls(fetchMock: jest.Mock): string[] {
    return fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/api/pilot/video/list'));
  }

  it('reads the filtered set from the server and says what it is showing', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });
    searchParams = new URLSearchParams('filter=refused-team');
    const fetchMock = jest.fn(async () => jsonResponse({ items: [refusedClip('v1'), refusedClip('v2')] }));
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText('Team clip v1')).toBeTruthy();
    expect(screen.getByText('Team clip v2')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Refused team clips awaiting a decision (2)');
    expect(screen.getByRole('link', { name: 'Back to the review list' }).getAttribute('href')).toBe('/admin/video-review');
    expect(listUrls(fetchMock)).toEqual([
      expect.stringContaining('/api/pilot/video/list?scope=all&filter=refused_team&limit=101'),
    ]);
    expect(screen.queryByText(/The newest 100 are shown/)).toBeNull();
  });

  it('says when the list is the newest hundred of more, and shows a hundred', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });
    searchParams = new URLSearchParams('filter=refused-team');
    const page = Array.from({ length: 101 }, (_, index) => refusedClip(`v${index}`));
    global.fetch = jest.fn(async () => jsonResponse({ items: page })) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText(/The newest 100 are shown\./)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Refused team clips awaiting a decision (100)');
    expect(screen.queryByText('Team clip v100')).toBeNull();
  });

  it('exactly a hundred is all of them, and does not say otherwise', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });
    searchParams = new URLSearchParams('filter=refused-team');
    const page = Array.from({ length: 100 }, (_, index) => refusedClip(`v${index}`));
    global.fetch = jest.fn(async () => jsonResponse({ items: page })) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText('Team clip v99')).toBeTruthy();
    expect(screen.queryByText(/The newest 100 are shown/)).toBeNull();
  });

  it('a slow read for the view just left never lands under the new heading', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });
    searchParams = new URLSearchParams('filter=refused-team');
    let finishFiltered: ((value: Response) => void) | null = null;
    global.fetch = jest.fn((url: string) => {
      if (String(url).includes('filter=refused_team')) {
        return new Promise<Response>((resolve) => { finishFiltered = resolve; });
      }
      return Promise.resolve(jsonResponse({ items: [], has_more: false }));
    }) as unknown as typeof fetch;

    const view = render(<VideoReviewManagementPage />);
    searchParams = new URLSearchParams();
    view.rerender(<VideoReviewManagementPage />);

    expect(await screen.findByText('No videos are waiting for a decision.')).toBeTruthy();
    await act(async () => {
      finishFiltered?.(jsonResponse({ items: [refusedClip('v-late')] }));
    });
    expect(screen.queryByText('Team clip v-late')).toBeNull();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Waiting for a decision (0)');
  });

  it('says none are waiting when the filtered read is empty', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });
    searchParams = new URLSearchParams('filter=refused-team');
    global.fetch = jest.fn(async () => jsonResponse({ items: [] })) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText('No refused team clips are waiting for a decision.')).toBeTruthy();
  });

  it('re-reads the same filtered set after a decision', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });
    searchParams = new URLSearchParams('filter=refused-team');
    let items = [refusedClip('v1')];
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/video/scan-review') && init?.method === 'POST') {
        items = [];
        return jsonResponse({ ok: true, video_session_id: 'v1', decision: 'block', status: 'quarantined', scan_state: 'blocked' });
      }
      return jsonResponse({ items });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const changed = jest.fn();
    window.addEventListener('ppbf:refused-team-clips-changed', changed);
    render(<VideoReviewManagementPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Block Video (Keep Quarantined)' }));

    expect(await screen.findByText('No refused team clips are waiting for a decision.')).toBeTruthy();
    // The top bar is told to re-read now, so it and this list agree.
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener('ppbf:refused-team-clips-changed', changed);
    const urls = listUrls(fetchMock);
    expect(urls).toHaveLength(2);
    expect(urls.every((url) => url.includes('filter=refused_team'))).toBe(true);
  });

  it('without the filter, the ordinary review asks the server for the clips waiting for a decision', async () => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });
    const fetchMock = jest.fn(async () => jsonResponse({ items: [], has_more: false }));
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText('No videos are waiting for a decision.')).toBeTruthy();
    expect(listUrls(fetchMock)).toEqual([expect.stringMatching(/\/api\/pilot\/video\/list\?scope=all&filter=held&limit=100$/)]);
    expect(screen.queryByRole('link', { name: 'Back to the review list' })).toBeNull();
  });
});

/*
 * VIDREVIEW-1 PR a: two views read by the server, a person's Block shown as
 * such, the link's lifetime checked before the confirm, names not ids, and a
 * lost answer that is "not known" until a read says otherwise.
 */
describe('VIDREVIEW-1: the review views', () => {
  function heldClip(id: string, overrides: Record<string, unknown> = {}) {
    return {
      video_session_id: id,
      title: `Clip ${id}`,
      notes: '',
      file_name: `${id}.mp4`,
      file_size_bytes: 1024,
      mime_type: 'video/mp4',
      status: 'quarantined',
      scan_state: 'needs_human_review',
      athlete_id: 'ath-7',
      athlete_name: 'Jordan Example',
      uploaded_by_account_id: 'acct-coach-1',
      uploaded_by_name: 'Sam Rivera',
      created_at: '2026-08-01T12:00:00Z',
      ...overrides,
    };
  }

  const blockedClip = heldClip('v-blocked', {
    scan_state: 'blocked',
    human_review: { decided_by_name: 'Riley Admin', decided_at: '2026-08-02T15:30:00Z', notes: 'Wrong gym in frame' },
  });

  function linkAnswer() {
    return jsonResponse({ ok: true, url: 'https://blob.example.com/s?sas=t', expires_in_minutes: 15 });
  }

  function scanReviewCalls(fetchMock: jest.Mock) {
    return fetchMock.mock.calls.filter((call) => String(call[0]).includes('/scan-review'));
  }

  beforeEach(() => {
    mockGetRoleSessionSnapshot.mockReturnValue({ role: 'admin', expiresAt: Date.now() + 10000 });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('shows the athlete by name and a team clip in words, never an id', async () => {
    global.fetch = jest.fn(async () => jsonResponse({
      items: [heldClip('v1'), heldClip('v2', { athlete_id: null, athlete_name: null })],
      has_more: false,
    })) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText(/Athlete: Jordan Example/)).toBeTruthy();
    expect(screen.getByText(/Athlete: Team clip, no athlete/)).toBeTruthy();
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('ath-7');
    expect(text).not.toContain('acct-coach-1');
    expect(text).not.toMatch(/ID: v1/);
  });

  it('says when the server had more than it shows, oldest first being the ones kept', async () => {
    const page = Array.from({ length: 100 }, (_, index) => heldClip(`v${index}`));
    global.fetch = jest.fn(async () => jsonResponse({ items: page, has_more: true })) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText('More than 100 are waiting. The 100 that have waited longest are shown.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Waiting for a decision (100+)');
  });

  it('a 2xx list without has_more is a failed read, not a list', async () => {
    global.fetch = jest.fn(async () => jsonResponse({ items: [heldClip('v1')] })) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText(/The list is unavailable, not empty/)).toBeTruthy();
    expect(screen.queryByText('Clip v1')).toBeNull();
  });

  it('lists a clip a person blocked under its own view, with who, when and their note, and no Block button', async () => {
    searchParams = new URLSearchParams('view=blocked');
    const fetchMock = jest.fn(async (url: string) => jsonResponse({ items: url ? [blockedClip] : [], has_more: false }));
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText(/^Blocked by Riley Admin on /)).toBeTruthy();
    expect(screen.getByText('Their note: Wrong gym in frame')).toBeTruthy();
    expect(screen.getByText('It stays locked away.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Blocked by a person (1)');
    expect(screen.getByRole('button', { name: 'Approve Video (Set Ready)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Block Video (Keep Quarantined)' })).toBeNull();
    expect(String(fetchMock.mock.calls[0]![0])).toContain('scope=all&filter=blocked_by_person&limit=100');
  });

  it('a blocked clip with no note says so', async () => {
    searchParams = new URLSearchParams('view=blocked');
    global.fetch = jest.fn(async () => jsonResponse({
      items: [{ ...blockedClip, human_review: { decided_by_name: 'Gym office', decided_at: null, notes: null } }],
      has_more: false,
    })) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);

    expect(await screen.findByText('Blocked by Gym office.')).toBeTruthy();
    expect(screen.getByText('No note was left.')).toBeTruthy();
  });

  it('an expired link stops Approve before the confirm, counted from when the link was asked for', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const fetchMock = jest.fn(async (url: string) => {
      if (String(url).includes('/review-link')) {
        // The answer is slow: a minute after the request was sent.
        now += 60_000;
        return linkAnswer();
      }
      if (String(url).includes('/scan-review')) return jsonResponse({ ok: true });
      return jsonResponse({ items: [heldClip('v1')], has_more: false });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);

    render(<VideoReviewManagementPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect / Watch Video' }));
    await screen.findByText(/Temporary inspection link, open until/);

    // 14m31s after the request was SENT: within 30 seconds of its end. Counted
    // from the answer it would still have more than a minute left.
    now = 1_000_000 + 14 * 60_000 + 31_000;
    fireEvent.click(screen.getByRole('button', { name: 'Approve Video (Set Ready)' }));

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(scanReviewCalls(fetchMock)).toHaveLength(0);
    expect(await screen.findByText('The review link has run out. Open it again with Inspect / Watch Video before you approve.')).toBeTruthy();
    expect(screen.getByTestId('approve-gate-v1')).toBeTruthy();
    expect(screen.queryByText(/Temporary inspection link, open until/)).toBeNull();
  });

  it('a link still in its time lets Approve reach the confirm', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const fetchMock = jest.fn(async (url: string) => {
      if (String(url).includes('/review-link')) return linkAnswer();
      if (String(url).includes('/scan-review')) return jsonResponse({ ok: true });
      return jsonResponse({ items: [heldClip('v1')], has_more: false });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false);

    render(<VideoReviewManagementPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect / Watch Video' }));
    await screen.findByText(/Temporary inspection link, open until/);
    now += 14 * 60_000;
    fireEvent.click(screen.getByRole('button', { name: 'Approve Video (Set Ready)' }));

    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });

  describe('a decision whose answer was lost', () => {
    function lostDecision(afterLoss: { waiting: unknown[]; blocked?: unknown[] }) {
      let decided = false;
      const fetchMock = jest.fn(async (url: string) => {
        const text = String(url);
        if (text.includes('/scan-review')) {
          decided = true;
          throw new Error('connection dropped');
        }
        if (text.includes('filter=blocked_by_person')) {
          return jsonResponse({ items: afterLoss.blocked ?? [], has_more: false });
        }
        return jsonResponse({ items: decided ? afterLoss.waiting : [heldClip('v1')], has_more: false });
      });
      global.fetch = fetchMock as unknown as typeof fetch;
      return fetchMock;
    }

    it('says not known, reads again, and says it is still waiting when it is', async () => {
      lostDecision({ waiting: [heldClip('v1')] });
      render(<VideoReviewManagementPage />);
      fireEvent.change(await screen.findByLabelText('Reviewer Notes (Optional)'), { target: { value: 'kept words' } });
      fireEvent.click(screen.getByRole('button', { name: 'Block Video (Keep Quarantined)' }));

      expect(await screen.findByText(
        'It is not known whether this decision was recorded. It is still waiting for a decision. You can try again.',
      )).toBeTruthy();
      expect((screen.getByLabelText('Reviewer Notes (Optional)') as HTMLInputElement).value).toBe('kept words');
    });

    it('names the Block only when the blocked view shows it', async () => {
      lostDecision({ waiting: [], blocked: [heldClip('v1', { human_review: { decided_by_name: 'Riley Admin', decided_at: null, notes: null } })] });
      render(<VideoReviewManagementPage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Block Video (Keep Quarantined)' }));

      expect(await screen.findByText(
        '"Clip v1": It is not known whether this decision was recorded. It is now under Blocked by a person.',
      )).toBeTruthy();
    });

    it('gone from Waiting and not under Blocked: says only that it is no longer waiting', async () => {
      const fetchMock = lostDecision({ waiting: [], blocked: [] });
      render(<VideoReviewManagementPage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Block Video (Keep Quarantined)' }));

      expect(await screen.findByText(
        '"Clip v1": It is not known whether this decision was recorded. It is no longer waiting for a decision.',
      )).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/approved|blocked:/);
      expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('filter=blocked_by_person'))).toBe(true);
    });

    it('a 5xx is not known too, never "failed"', async () => {
      let decided = false;
      global.fetch = jest.fn(async (url: string) => {
        if (String(url).includes('/scan-review')) {
          decided = true;
          return jsonResponse({ error: 'Internal server error' }, false, 500);
        }
        return jsonResponse({ items: decided ? [heldClip('v1')] : [heldClip('v1')], has_more: false });
      }) as unknown as typeof fetch;
      render(<VideoReviewManagementPage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Block Video (Keep Quarantined)' }));

      expect(await screen.findByText(/^It is not known whether this decision was recorded\./)).toBeTruthy();
      expect(document.body.textContent).not.toContain('Internal server error');
    });
  });

  it('a refusal keeps the note and puts the server\'s words on that card', async () => {
    global.fetch = jest.fn(async (url: string) => {
      if (String(url).includes('/scan-review')) {
        return jsonResponse({ error: 'This video changed state while you were reviewing it. Reload and check before deciding again.' }, false, 409);
      }
      return jsonResponse({ items: [heldClip('v1'), heldClip('v2')], has_more: false });
    }) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);
    const inputs = await screen.findAllByLabelText('Reviewer Notes (Optional)');
    fireEvent.change(inputs[0]!, { target: { value: 'my reason' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Block Video (Keep Quarantined)' })[0]!);

    expect(await screen.findByTestId('card-notice-v1')).toBeTruthy();
    expect(screen.getByTestId('card-notice-v1').textContent).toContain('changed state');
    expect(screen.queryByTestId('card-notice-v2')).toBeNull();
    expect((screen.getAllByLabelText('Reviewer Notes (Optional)')[0] as HTMLInputElement).value).toBe('my reason');
  });

  it('a decision that landed clears its note and reads the list again', async () => {
    let decided = false;
    const fetchMock = jest.fn(async (url: string) => {
      if (String(url).includes('/scan-review')) {
        decided = true;
        // A 2xx is done, whatever its body.
        return { ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } } as unknown as Response;
      }
      return jsonResponse({ items: [heldClip('v1')], has_more: false });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);
    fireEvent.change(await screen.findByLabelText('Reviewer Notes (Optional)'), { target: { value: 'gone after' } });
    fireEvent.click(screen.getByRole('button', { name: 'Block Video (Keep Quarantined)' }));

    expect(await screen.findByText('✓ "Clip v1" blocked: it stays locked away.')).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Reviewer Notes (Optional)') as HTMLInputElement).value).toBe(''));
    expect(decided).toBe(true);
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes('/api/pilot/video/list'))).toHaveLength(2);
  });

  it('a decision\'s re-read never lands under another view the admin moved to meanwhile', async () => {
    let finishDecision: ((value: Response) => void) | null = null;
    const fetchMock = jest.fn((url: string) => {
      const text = String(url);
      if (text.includes('/scan-review')) {
        return new Promise<Response>((resolve) => { finishDecision = resolve; });
      }
      if (text.includes('filter=blocked_by_person')) {
        return Promise.resolve(jsonResponse({ items: [blockedClip], has_more: false }));
      }
      return Promise.resolve(jsonResponse({ items: [heldClip('v-wait-a'), heldClip('v-wait-b')], has_more: false }));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = render(<VideoReviewManagementPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Block Video (Keep Quarantined)' }))[0]!);
    await waitFor(() => expect(scanReviewCalls(fetchMock)).toHaveLength(1));

    searchParams = new URLSearchParams('view=blocked');
    view.rerender(<VideoReviewManagementPage />);
    expect(await screen.findByText(/^Blocked by Riley Admin on /)).toBeTruthy();

    await act(async () => { finishDecision?.(jsonResponse({ ok: true })); });

    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Blocked by a person (1)');
    expect(screen.queryByText('Clip v-wait-b')).toBeNull();
    // The Waiting view was not read again under the Blocked heading.
    const heldReads = fetchMock.mock.calls.filter((call) => String(call[0]).includes('filter=held'));
    expect(heldReads).toHaveLength(1);
  });

  it('a confirm left open past the link\'s end sends nothing', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const fetchMock = jest.fn(async (url: string) => {
      if (String(url).includes('/review-link')) return linkAnswer();
      if (String(url).includes('/scan-review')) return jsonResponse({ ok: true });
      return jsonResponse({ items: [heldClip('v1')], has_more: false });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.spyOn(window, 'confirm').mockImplementation(() => {
      // The admin left the box open for ten minutes.
      now += 10 * 60_000;
      return true;
    });

    render(<VideoReviewManagementPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect / Watch Video' }));
    await screen.findByText(/Temporary inspection link, open until/);
    now += 10 * 60_000;
    fireEvent.click(screen.getByRole('button', { name: 'Approve Video (Set Ready)' }));

    expect(await screen.findByText('The review link has run out. Open it again with Inspect / Watch Video before you approve.')).toBeTruthy();
    expect(scanReviewCalls(fetchMock)).toHaveLength(0);
  });

  it('a 409 reads the list again quietly, and the server\'s words stay on the card', async () => {
    let reads = 0;
    global.fetch = jest.fn(async (url: string) => {
      if (String(url).includes('/scan-review')) {
        return jsonResponse({ error: 'This video changed state while you were reviewing it. Reload and check before deciding again.' }, false, 409);
      }
      reads += 1;
      return jsonResponse({ items: [heldClip('v1')], has_more: false });
    }) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Block Video (Keep Quarantined)' }));

    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByTestId('card-notice-v1').textContent).toContain('changed state');
    expect(screen.queryByText('Loading...')).toBeNull();
  });

  it('a 409 for a clip gone from the re-read puts the server\'s words on the page, with the clip\'s name', async () => {
    let refused = false;
    global.fetch = jest.fn(async (url: string) => {
      if (String(url).includes('/scan-review')) {
        refused = true;
        return jsonResponse({ error: "This video is 'ready', so there is nothing to review." }, false, 409);
      }
      return jsonResponse({ items: refused ? [heldClip('v2')] : [heldClip('v1'), heldClip('v2')], has_more: false });
    }) as unknown as typeof fetch;
    const changed = jest.fn();
    window.addEventListener('ppbf:refused-team-clips-changed', changed);

    render(<VideoReviewManagementPage />);
    const block = (await screen.findAllByRole('button', { name: 'Block Video (Keep Quarantined)' }))[0]!;
    block.focus();
    fireEvent.click(block);

    expect(await screen.findByText(`"Clip v1": This video is 'ready', so there is nothing to review.`)).toBeTruthy();
    expect(screen.queryByText('Clip v1')).toBeNull();
    expect(document.body.textContent).not.toMatch(/blocked: it stays locked away/);
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener('ppbf:refused-team-clips-changed', changed);
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('status'));
  });

  it('a 409 whose re-read fails still says the server\'s words on the page', async () => {
    let refused = false;
    global.fetch = jest.fn(async (url: string) => {
      if (String(url).includes('/scan-review')) {
        refused = true;
        return jsonResponse({ error: 'This video changed state while you were reviewing it. Reload and check before deciding again.' }, false, 409);
      }
      if (refused) return jsonResponse({ error: 'Database unavailable' }, false, 500);
      return jsonResponse({ items: [heldClip('v1')], has_more: false });
    }) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Block Video (Keep Quarantined)' }));

    expect(await screen.findByText(/^"Clip v1": This video changed state/)).toBeTruthy();
    expect(screen.getByText(/The list is unavailable, not empty/)).toBeTruthy();
  });

  it('after a lost answer the card stays on screen while the list is read again, and keeps focus', async () => {
    let finishRead: ((value: Response) => void) | null = null;
    let reads = 0;
    global.fetch = jest.fn((url: string) => {
      if (String(url).includes('/scan-review')) return Promise.reject(new Error('dropped'));
      reads += 1;
      if (reads === 2) return new Promise<Response>((resolve) => { finishRead = resolve; });
      return Promise.resolve(jsonResponse({ items: [heldClip('v1')], has_more: false }));
    }) as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);
    const block = await screen.findByRole('button', { name: 'Block Video (Keep Quarantined)' });
    block.focus();
    fireEvent.click(block);
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByText('Clip v1')).toBeTruthy();
    expect(screen.queryByText('Loading...')).toBeNull();

    await act(async () => { finishRead?.(jsonResponse({ items: [heldClip('v1')], has_more: false })); });
    expect(await screen.findByText(/It is still waiting for a decision\. You can try again\./)).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('Block Video (Keep Quarantined)');
  });

  it('a second press while a decision is out sends nothing, and the button keeps focus', async () => {
    let finish: ((value: Response) => void) | null = null;
    const fetchMock = jest.fn((url: string) => {
      if (String(url).includes('/scan-review')) {
        return new Promise<Response>((resolve) => { finish = resolve; });
      }
      return Promise.resolve(jsonResponse({ items: [heldClip('v1')], has_more: false }));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<VideoReviewManagementPage />);
    const block = await screen.findByRole('button', { name: 'Block Video (Keep Quarantined)' });
    block.focus();
    fireEvent.click(block);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Submitting...' }).length).toBeGreaterThan(0));
    const busy = screen.getAllByRole('button', { name: 'Submitting...' });
    fireEvent.click(busy[1]!);
    expect(scanReviewCalls(fetchMock)).toHaveLength(1);
    expect(busy[1]!.hasAttribute('disabled')).toBe(false);
    expect(busy[1]!.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(busy[1]);
    await act(async () => { finish?.(jsonResponse({ ok: true })); });
  });
});
