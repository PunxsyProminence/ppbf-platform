/**
 * @jest-environment jsdom
 */

// An upload is held on arrival and nothing else in the platform moves it, so
// the release control on this page is the only thing standing between a coach
// and footage that can never be played. It belongs to the coach who uploaded
// the video and to nobody else.
//
// It is also the only irreversible control here, which is why so much of this
// suite is about what has to happen BEFORE it fires: the reviewer must have
// opened the footage, and must confirm. A Release that can be reached without
// looking is the rubber stamp the preview was added to prevent.

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import CoachVideoAnalysisPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

const SESSION_PATH = '/api/pilot/auth/session';

const video = (overrides: Record<string, unknown> = {}) => ({
  video_session_id: 'vid-1',
  title: 'Sparring round 3',
  notes: '',
  file_name: 'round3.mp4',
  file_size_bytes: 2_000_000,
  mime_type: 'video/mp4',
  status: 'quarantined',
  athlete_id: 'ath-1',
  uploaded_by_account_id: 'coach-1',
  created_at: '2026-07-30T00:00:00.000Z',
  ...overrides,
});

const athlete = (overrides: Record<string, unknown> = {}) => ({
  athlete_id: 'ath-1',
  full_name: 'Marcus Reed',
  ...overrides,
});

// The empty review queue. Scoped to the reader: the queue lists only athletes
// they may reach, so "none awaiting review" is true only of those.
const EMPTY_QUEUE_TEXT = 'No Film Study observations awaiting review for athletes you can see.';

function mockFetch(options: {
  videos: () => Array<Record<string, unknown>>;
  /** Answers GET /api/pilot/video/list by URL (COACHREACH-1 PR c paging). Unset, `videos` answers with no has_more. */
  videoList?: (url: string) => Response;
  athletes?: () => Array<Record<string, unknown>>;
  release?: () => Response;
  onRelease?: () => void;
  openVideo?: () => Response;
  reviewLink?: () => Response;
  role?: string;
  requestFilmStudy?: () => Response;
  pollFilmStudyJob?: (jobId: string) => Response;
  proposals?: () => Array<Record<string, unknown>>;
  /** GET /api/pilot/shadow/film-study/validation. Unset, it falls through to the default. */
  validation?: () => Response;
  resolveProposal?: () => Response;
  onResolveProposal?: (body: {
    proposal_id?: string;
    verdict?: string;
    corrected_observation_text?: string;
  }) => void;
  reportObservation?: () => Response;
  onReportObservation?: (body: {
    athlete_id?: string;
    video_session_id?: string;
    observation_text?: string;
  }) => void;
  complianceRules?: () => Response;
  fileViolation?: () => Response;
  onFileViolation?: (body: Record<string, unknown>) => void;
  /** GET /api/pilot/coach/behaviour-drafts and /{id}. Unset, the list answers lock 1's 403, as in production. */
  poseDrafts?: (url: string, init?: RequestInit) => Response | Promise<Response>;
  /** GET proposals, when a test needs to hold its answer back. Unset, `proposals` answers. */
  proposalsGet?: () => Response | Promise<Response>;
  /** GET /api/pilot/coach/behaviour-keys. Unset, it falls through to the default. */
  behaviourKeys?: () => Response;
}) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith(SESSION_PATH)) {
      return {
        ok: true,
        json: async () => ({
          authenticated: true,
          role: options.role ?? 'coach',
          account_id: 'coach-1',
          organization_id: 'org-1',
        }),
      } as Response;
    }
    if (url.includes('/release')) {
      options.onRelease?.();
      return options.release
        ? options.release()
        : ({ ok: true, json: async () => ({ ok: true, status: 'ready' }) } as Response);
    }
    if (url.includes('/api/pilot/video/list')) {
      if (options.videoList) return options.videoList(url);
      return { ok: true, json: async () => ({ items: options.videos() }) } as Response;
    }
    // The 15-minute review link behind 'Watch first'. Resolving it is what
    // records the inspection, so a test that needs Release reachable has to go
    // through here.
    if (url.includes('/api/pilot/video/review-link')) {
      return options.reviewLink
        ? options.reviewLink()
        : ({ ok: true, json: async () => ({ url: 'https://example.invalid/sas', title: 'Sparring round 3' }) } as Response);
    }
    // GET /api/pilot/video/[videoId] -- the Play path. Matched last of the
    // video routes on purpose: '/list', '/release' and '/review-link' all sit
    // under the same prefix and are already handled above, so this one is the
    // bare-id case and nothing else.
    if (/\/api\/pilot\/video\/[^/]+$/.test(url) && !url.includes('/list')) {
      return options.openVideo
        ? options.openVideo()
        : ({ ok: true, json: async () => ({ stream_url: 'https://example.invalid/stream', title: 'Sparring round 3' }) } as Response);
    }
    if (url.includes('/api/pilot/athletes/list')) {
      return { ok: true, json: async () => ({ items: options.athletes ? options.athletes() : [] }) } as Response;
    }
    if (url.includes('/api/pilot/shadow/video-analysis')) {
      if (init?.method === 'POST') {
        return options.requestFilmStudy
          ? options.requestFilmStudy()
          : ({
            ok: true,
            status: 202,
            json: async () => ({ ok: true, jobId: 'job-1', status: 'queued', message: 'Film Study queued.' }),
          } as Response);
      }
      const jobId = url.split('jobId=')[1] ?? '';
      return options.pollFilmStudyJob
        ? options.pollFilmStudyJob(decodeURIComponent(jobId))
        : ({
          ok: true,
          json: async () => ({ ok: true, jobId, status: 'completed', message: 'Video analysis job completed.' }),
        } as Response);
    }
    if (url.includes('/api/pilot/shadow/film-study/validation') && options.validation) {
      return options.validation();
    }
    if (url.includes('/api/pilot/coach/behaviour-keys') && options.behaviourKeys) return options.behaviourKeys();
    if (url.includes('/api/pilot/coach/behaviour-drafts')) {
      return options.poseDrafts
        ? options.poseDrafts(url, init)
        : ({ ok: false, status: 403, json: async () => ({ ok: false, error: 'Pose drafts are not open here.' }) } as Response);
    }
    if (url.includes('/api/pilot/shadow/film-study/proposals')) {
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body ?? '{}')) as {
          proposal_id?: string;
          verdict?: string;
          corrected_observation_text?: string;
        };
        options.onResolveProposal?.(body);
        return options.resolveProposal
          ? options.resolveProposal()
          : ({ ok: true, json: async () => ({ ok: true, proposal: {} }) } as Response);
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as {
          athlete_id?: string;
          video_session_id?: string;
          observation_text?: string;
        };
        options.onReportObservation?.(body);
        return options.reportObservation
          ? options.reportObservation()
          : ({ ok: true, status: 201, json: async () => ({ ok: true, proposal: {} }) } as Response);
      }
      if (options.proposalsGet) return options.proposalsGet();
      return { ok: true, json: async () => ({ ok: true, proposals: options.proposals ? options.proposals() : [] }) } as Response;
    }
    // The rules read behind Escalate to Compliance. Defaults to none, so a
    // suite that does not care about escalation sees no escalation control.
    if (url.includes('/api/pilot/compliance/rules')) {
      return options.complianceRules
        ? options.complianceRules()
        : ({ ok: true, json: async () => ({ ok: true, rules: [] }) } as Response);
    }
    if (url.includes('/api/pilot/compliance/violations') && init?.method === 'POST') {
      options.onFileViolation?.(JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>);
      return options.fileViolation
        ? options.fileViolation()
        : ({ ok: true, status: 201, json: async () => ({ violation_id: 'v1' }) } as Response);
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  });
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('coach video release control', () => {
  // jsdom has no confirm, and the release path now asks for one. Returning
  // true is "the reviewer agreed"; the refusal is asserted on its own below.
  beforeEach(() => {
    jest.spyOn(window, 'confirm').mockReturnValue(true);
  });

  // Release is gated on the reviewer having opened the footage, so every test
  // that gets as far as releasing has to watch first -- which is the point.
  const watchFirst = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Watch first' }));
    await waitFor(() => {
      expect((screen.getByRole('button', { name: 'Release' }) as HTMLButtonElement).disabled).toBe(false);
    });
  };

  test('the uploading coach is offered Release on their held video, and Play stays unavailable', async () => {
    global.fetch = mockFetch({ videos: () => [video()] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByRole('button', { name: 'Release' });
    const play = screen.getByRole('button', { name: 'Not released' });
    expect((play as HTMLButtonElement).disabled).toBe(true);
  });

  test('a coach who did not upload the video is not offered Release', async () => {
    global.fetch = mockFetch({
      videos: () => [video({ uploaded_by_account_id: 'coach-2' })],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText('Held for review by the coach who uploaded it.');
    expect(screen.queryByRole('button', { name: 'Release' })).toBeNull();
  });

  test('an organization admin may release a video another coach uploaded', async () => {
    global.fetch = mockFetch({
      role: 'organization_admin',
      videos: () => [video({ uploaded_by_account_id: 'coach-2' })],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByRole('button', { name: 'Release' });
  });

  test('an already released video offers Play and no Release', async () => {
    global.fetch = mockFetch({ videos: () => [video({ status: 'ready' })] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByRole('button', { name: 'Play' });
    expect(screen.queryByRole('button', { name: 'Release' })).toBeNull();
  });

  test.each(['infected', 'error'])('a %s video is never offered Release', async (status) => {
    global.fetch = mockFetch({ videos: () => [video({ status })] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText('Sparring round 3');
    expect(screen.queryByRole('button', { name: 'Release' })).toBeNull();
  });

  test('releasing reloads the library so the video becomes playable', async () => {
    let released = false;
    global.fetch = mockFetch({
      videos: () => [video({ status: released ? 'ready' : 'quarantined' })],
      onRelease: () => { released = true; },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await watchFirst();
    fireEvent.click(screen.getByRole('button', { name: 'Release' }));

    await screen.findByRole('button', { name: 'Play' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Release' })).toBeNull());
  });

  test("a refused release shows the server's reason", async () => {
    global.fetch = mockFetch({
      videos: () => [video()],
      release: () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'This video has already been released.' }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await watchFirst();
    fireEvent.click(screen.getByRole('button', { name: 'Release' }));

    await screen.findByText('This video has already been released.');
  });

  test("a consent refusal on Play shows the server's reason, not a generic failure", async () => {
    // GET /api/pilot/video/[videoId] answers 409 with an authored message for
    // the guardian-consent conditions -- a photo-only consent, or a standing
    // withdrawal. 'Could not load video' would read as a fault to retry, when
    // the only thing that changes the answer is a guardian signing.
    global.fetch = mockFetch({
      videos: () => [video({ status: 'ready' })],
      openVideo: () => ({
        ok: false,
        status: 409,
        json: async () => ({
          error: "Blocked: 1 of this athlete's guardians has withdrawn media consent.",
          code: 'GUARDIAN_CONSENT_WITHDRAWN',
        }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));

    await screen.findByText("Blocked: 1 of this athlete's guardians has withdrawn media consent.");
  });

  test('a 404 on Play still shows the generic failure -- it is not an oracle', async () => {
    // The route answers the same 404 for "not there" and "there but not
    // yours", so echoing its body would be harmless but pointless; what
    // matters is that the page does NOT start echoing every status, which is
    // what a body-first implementation would do. This is the test that fails
    // if the 409 condition is dropped.
    global.fetch = mockFetch({
      videos: () => [video({ status: 'ready' })],
      openVideo: () => ({
        ok: false,
        status: 404,
        json: async () => ({ error: 'Not found' }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));

    await screen.findByText('Could not load video');
    expect(screen.queryByText('Not found')).toBeNull();
  });

  test('Release is unavailable until the footage has been watched, and says so in words', async () => {
    global.fetch = mockFetch({ videos: () => [video()] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    const release = await screen.findByRole('button', { name: 'Release' });
    expect((release as HTMLButtonElement).disabled).toBe(true);
    // Law 3: a greyed button is colour only. The reason has to be readable.
    await screen.findByText('Watch it first — Release stays unavailable until you have opened this video for review.');
  });

  test('watching the footage unlocks Release and withdraws the explanation', async () => {
    global.fetch = mockFetch({ videos: () => [video()] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await watchFirst();

    expect(
      screen.queryByText('Watch it first — Release stays unavailable until you have opened this video for review.'),
    ).toBeNull();
  });

  test('a preview that never resolves is not an inspection and does not unlock Release', async () => {
    global.fetch = mockFetch({
      videos: () => [video()],
      reviewLink: () => ({
        ok: false,
        status: 502,
        json: async () => ({ error: 'Could not issue a review link.' }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Watch first' }));

    await screen.findByText('Could not issue a review link.');
    expect((screen.getByRole('button', { name: 'Release' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('watching a second video does not re-lock the first — inspection is per video', async () => {
    global.fetch = mockFetch({
      videos: () => [video(), video({ video_session_id: 'vid-2', title: 'Bag work', file_name: 'bag.mp4' })],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.click((await screen.findAllByRole('button', { name: 'Watch first' }))[0]);
    await waitFor(() => {
      expect((screen.getAllByRole('button', { name: 'Release' })[0] as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Watch first' })[1]);
    await waitFor(() => {
      expect((screen.getAllByRole('button', { name: 'Release' })[1] as HTMLButtonElement).disabled).toBe(false);
    });

    // The player is a single slot, so the second video replaced the first in
    // it. That is not the first video's inspection being taken back -- gating
    // on the open player rather than on a set of ids would have said it was.
    expect((screen.getAllByRole('button', { name: 'Release' })[0] as HTMLButtonElement).disabled).toBe(false);
  });

  test('declining the confirm releases nothing', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(false);
    let releaseCalls = 0;
    global.fetch = mockFetch({
      videos: () => [video()],
      onRelease: () => { releaseCalls += 1; },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await watchFirst();
    fireEvent.click(screen.getByRole('button', { name: 'Release' }));

    // Nothing is sent, and the video is still held -- a coach who thought
    // better of it must not find the footage playable anyway.
    await waitFor(() => expect(releaseCalls).toBe(0));
    expect(screen.getByRole('button', { name: 'Not released' })).toBeTruthy();
  });

  test('releasing asks first, naming who can then play the footage', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    global.fetch = mockFetch({ videos: () => [video()] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await watchFirst();
    fireEvent.click(screen.getByRole('button', { name: 'Release' }));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    // AS-13 CS-12a (Jason, 2026-11-26, Q-AS13-2 A): the box says who can watch
    // each kind of clip.
    const asked = String(confirmSpy.mock.calls[0][0]);
    expect(asked).toContain('A clip of one athlete with no tags becomes playable for that athlete and their guardians.');
    expect(asked).toContain('A team clip, or a sparring or bout clip with tagged athletes, can be watched by staff only.');
  });

  test('the held line says who can watch each kind of clip once it is released', async () => {
    global.fetch = mockFetch({ videos: () => [video()] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText(/the athlete and their guardians for a one-athlete clip with no tags, staff only for a team clip or a tagged sparring or bout clip/);
  });

  test('no Planned Features panel; the intro says scoring is parked and not scheduled (Q-AS13-3 A)', async () => {
    global.fetch = mockFetch({ videos: () => [video()] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByRole('button', { name: 'Release' });
    expect(screen.queryByText(/Planned Features/)).toBeNull();
    expect(screen.queryByText(/Not Yet Implemented/i)).toBeNull();
    expect(document.body.textContent).toContain('is parked and not scheduled.');
  });
});

describe('athlete identity on this page', () => {
  test('the library names the athlete rather than printing their id', async () => {
    global.fetch = mockFetch({
      videos: () => [video()],
      athletes: () => [athlete()],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText(/Athlete: Marcus Reed/);
  });

  test('an id the roster read did not return still identifies the row', async () => {
    global.fetch = mockFetch({
      videos: () => [video({ athlete_id: 'ath-off-roster' })],
      athletes: () => [athlete()],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    // Falling back to the raw id is worse than a name and far better than a
    // blank: the row is about a real minor and has to stay traceable.
    await screen.findByText(/Athlete: ath-off-roster/);
  });

  test('the review queue names the athlete a proposal is about', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      athletes: () => [athlete()],
      proposals: () => [{
        proposal_id: 'prop-1',
        athlete_id: 'ath-1',
        video_session_id: 'vid-1',
        origin: 'model_proposed',
        observation_text: 'Athlete kept guard low in round 2.',
        model_deployment: 'gpt-4o-vision',
        frames_analyzed: 12,
        review_state: 'pending_review',
        created_at: '2026-08-04T00:00:00.000Z',
      }],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText(/Athlete: Marcus Reed · 12 frame\(s\)$/);
  });

  test('the upload form picks an athlete from the roster instead of asking for a UUID', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      athletes: () => [athlete(), athlete({ athlete_id: 'ath-2', full_name: 'Dana Whitcomb' })],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    const picker = await screen.findByLabelText('Athlete (optional)');
    expect(picker.tagName).toBe('SELECT');
    await waitFor(() => expect(within(picker).getByRole('option', { name: 'Dana Whitcomb' })).toBeTruthy());
    // Optional means optional: linking no athlete has to stay reachable.
    expect((within(picker).getByRole('option', { name: 'Not linked to one athlete…' }) as HTMLOptionElement).value)
      .toBe('');
  });
});

describe('requesting Film Study analysis', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test('a released video offers Request Film Study', async () => {
    global.fetch = mockFetch({ videos: () => [video({ status: 'ready' })] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByRole('button', { name: 'Request Film Study' });
  });

  test('a video still held for review does not offer Request Film Study', async () => {
    global.fetch = mockFetch({ videos: () => [video()] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText('Sparring round 3');
    expect(screen.queryByRole('button', { name: 'Request Film Study' })).toBeNull();
  });

  test('requesting shows the queued message, then the completed message once the job settles', async () => {
    jest.useFakeTimers();
    global.fetch = mockFetch({
      videos: () => [video({ status: 'ready' })],
      requestFilmStudy: () => ({
        ok: true,
        status: 202,
        json: async () => ({ ok: true, jobId: 'job-1', status: 'queued', message: 'Film Study queued.' }),
      }) as Response,
      pollFilmStudyJob: () => ({
        ok: true,
        json: async () => ({ ok: true, jobId: 'job-1', status: 'completed', message: 'Video analysis job completed.' }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Request Film Study' }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('Film Study: Film Study queued.')).toBeTruthy();

    await act(async () => {
      jest.advanceTimersByTime(3_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('Film Study: Video analysis job completed.')).toBeTruthy();
  });

  test('an unconfigured Film Study deployment shows the server reason, not a generic error', async () => {
    global.fetch = mockFetch({
      videos: () => [video({ status: 'ready' })],
      requestFilmStudy: () => ({
        ok: false,
        status: 503,
        json: async () => ({
          ok: false,
          jobId: '',
          status: 'unavailable',
          message: 'Film Study is not enabled in this environment. No analysis job was created.',
        }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Request Film Study' }));

    await screen.findByText('Film Study: Film Study is not enabled in this environment. No analysis job was created.');
    // 'unavailable' is a terminal state, not an in-flight one -- the button
    // must not stay stuck disabled after a refusal the coach could act on
    // (e.g. try a different video).
    expect((screen.getByRole('button', { name: 'Request Film Study' }) as HTMLButtonElement).disabled).toBe(false);
  });

  /*
   * A CONSENT REFUSAL NAMES WHICH ONE, at request time (the route's 409 code)
   * and when consent changed after queueing (the failed job's reason).
   * Wording approved by Jason, AskUserQuestion 2026-10-05, overwatch-relayed.
   */
  const WITHDRAWN = 'Film Study refused: a guardian has withdrawn media consent for an athlete in this video.';
  const PHOTO_ONLY = 'Film Study refused: guardian consent for an athlete in this video covers photos only, not video.';
  const OTHER = 'Film Study refused: guardian media consent for an athlete in this video is missing or could not be read.';
  // An athlete 18 or older decides for themselves (OD-2026-10-08-015); same
  // pattern, athlete not named (Overwatch, applying the 2026-10-05 approved pattern).
  const ADULT_WITHDRAWN = 'Film Study refused: an athlete in this video, who is 18 or older, has withdrawn their own media consent.';
  const ADULT_PHOTO_ONLY = 'Film Study refused: an athlete in this video, who is 18 or older, consented to photos only, not video.';
  const ADULT_UNREADABLE = 'Film Study refused: the media consent of an athlete in this video could not be read.';

  test.each([
    ['GUARDIAN_CONSENT_WITHDRAWN', WITHDRAWN],
    ['GUARDIAN_CONSENT_EXCLUDES_VIDEO', PHOTO_ONLY],
    ['GUARDIAN_CONSENT_UNREADABLE', OTHER],
    ['GUARDIAN_CONSENT_MISSING', OTHER],
    ['ADULT_OWN_CONSENT_WITHDRAWN', ADULT_WITHDRAWN],
    ['ADULT_OWN_CONSENT_EXCLUDES_VIDEO', ADULT_PHOTO_ONLY],
    ['ADULT_OWN_CONSENT_UNREADABLE', ADULT_UNREADABLE],
  ])('a request refused with %s says why, in the approved words', async (code, sentence) => {
    global.fetch = mockFetch({
      videos: () => [video({ status: 'ready' })],
      requestFilmStudy: () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'Blocked: server wording for playback.', code }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Request Film Study' }));

    await screen.findByText(sentence);
    expect(screen.getByTestId('film-study-status-vid-1').textContent).toBe(sentence);
    expect((screen.getByRole('button', { name: 'Request Film Study' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test.each([
    ['SHADOW_FILM_CONSENT_WITHDRAWN', WITHDRAWN],
    ['SHADOW_FILM_CONSENT_EXCLUDES_VIDEO', PHOTO_ONLY],
    ['SHADOW_FILM_CONSENT_BLOCKED', OTHER],
    ['SHADOW_FILM_CONSENT_ADULT_WITHDRAWN', ADULT_WITHDRAWN],
    ['SHADOW_FILM_CONSENT_ADULT_EXCLUDES_VIDEO', ADULT_PHOTO_ONLY],
    ['SHADOW_FILM_CONSENT_ADULT_UNREADABLE', ADULT_UNREADABLE],
  ])('a queued job that failed with %s says why, in the approved words', async (reason, sentence) => {
    jest.useFakeTimers();
    global.fetch = mockFetch({
      videos: () => [video({ status: 'ready' })],
      pollFilmStudyJob: () => ({
        ok: true,
        json: async () => ({
          ok: false, jobId: 'job-1', status: 'failed', message: 'Video analysis job did not complete.', reason,
        }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Request Film Study' }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      jest.advanceTimersByTime(3_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId('film-study-status-vid-1').textContent).toBe(sentence);
  });

  test('a job that failed for any other reason keeps the general message', async () => {
    jest.useFakeTimers();
    global.fetch = mockFetch({
      videos: () => [video({ status: 'ready' })],
      pollFilmStudyJob: () => ({
        ok: true,
        json: async () => ({
          ok: false, jobId: 'job-1', status: 'failed', message: 'Video analysis job did not complete.',
          reason: 'SHADOW_JOB_EXECUTION_FAILED',
        }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Request Film Study' }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      jest.advanceTimersByTime(3_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId('film-study-status-vid-1').textContent)
      .toBe('Film Study: Video analysis job did not complete.');
  });
});

// POLL-1 (10D-F6). A job that outlasts the 6-minute poll is still read, once a
// minute, for as long as the page is open; a reopened page resumes a job whose
// id it saved (ids only); a saved job the server refuses is dropped unseen.
describe('Film Study keeps watching a long job', () => {
  const STORAGE_KEY = 'ppbf.filmStudyJobs.v1';
  const SIX_MINUTES_MS = 20 * 3_000 + 20 * 15_000;
  const json = (body: Record<string, unknown>, status = 200) =>
    ({ ok: status < 400, status, json: async () => body }) as Response;
  const processing = () => json({ ok: false, jobId: 'job-1', status: 'processing', message: 'Video analysis job is still processing.' });
  const completed = () => json({ ok: true, jobId: 'job-1', status: 'completed', message: 'Video analysis job completed.' });
  const advance = async (ms: number) => {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  };
  const pollCalls = (fetchMock: jest.Mock) =>
    fetchMock.mock.calls.filter(([url, init]) =>
      String(url).includes('video-analysis?jobId=') && init?.method !== 'POST').length;
  const button = () => screen.getByRole('button', { name: /Request Film Study|Analyzing/ }) as HTMLButtonElement;

  const setup = async (poll: () => Response) => {
    jest.useFakeTimers();
    const fetchMock = mockFetch({
      videos: () => [video({ status: 'ready' })],
      pollFilmStudyJob: poll,
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const view = render(<CoachVideoAnalysisPage />);
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Request Film Study' }));
    await advance(0);
    return { fetchMock, view };
  };

  beforeEach(() => {
    window.localStorage.clear();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test('a job still processing after 6 minutes keeps being read once a minute, then shows the result and re-enables Film Study', async () => {
    let answer = processing;
    const { fetchMock } = await setup(() => answer());

    await advance(SIX_MINUTES_MS);
    expect(pollCalls(fetchMock)).toBe(40);
    expect(button().disabled).toBe(true);

    await advance(180_000);
    expect(pollCalls(fetchMock)).toBe(43);
    expect(button().disabled).toBe(true);

    answer = completed;
    await advance(60_000);
    expect(screen.getByText('Film Study: Video analysis job completed.')).toBeTruthy();
    expect(button().disabled).toBe(false);
    expect(button().textContent).toBe('Request Film Study');
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('{}');

    await advance(180_000);
    expect(pollCalls(fetchMock)).toBe(44);
  });

  test('after 6 minutes the message says the page keeps checking, not that it stopped', async () => {
    await setup(processing);
    await advance(SIX_MINUTES_MS);
    const text = screen.getByTestId('film-study-status-vid-1').textContent ?? '';
    expect(text).toContain('keeps checking');
    expect(text).not.toContain('stopped checking');
  });

  test('a job that fails after 6 minutes shows its failure and re-enables Film Study', async () => {
    let answer = processing;
    await setup(() => answer());
    await advance(SIX_MINUTES_MS + 60_000);
    answer = () => json({ ok: false, jobId: 'job-1', status: 'failed', message: 'Video analysis job did not complete.' });
    await advance(60_000);
    expect(screen.getByTestId('film-study-status-vid-1').textContent).toBe('Film Study: Video analysis job did not complete.');
    expect(button().disabled).toBe(false);
  });

  test('the saved value holds the video id and the job id and nothing else', async () => {
    await setup(processing);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('{"vid-1":"job-1"}');
  });

  test('a reopened page resumes a saved job, reads it at once, and shows the result', async () => {
    jest.useFakeTimers();
    window.localStorage.setItem(STORAGE_KEY, '{"vid-1":"job-9"}');
    const seen: string[] = [];
    global.fetch = mockFetch({
      videos: () => [video({ status: 'ready' })],
      pollFilmStudyJob: (jobId) => {
        seen.push(jobId);
        return completed();
      },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);
    await advance(0);

    expect(seen).toEqual(['job-9']);
    expect(screen.getByText('Film Study: Video analysis job completed.')).toBeTruthy();
    expect(button().disabled).toBe(false);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('{}');
  });

  test('a resumed job that is still processing keeps the button disabled until it ends', async () => {
    jest.useFakeTimers();
    window.localStorage.setItem(STORAGE_KEY, '{"vid-1":"job-9"}');
    let answer = processing;
    global.fetch = mockFetch({
      videos: () => [video({ status: 'ready' })],
      pollFilmStudyJob: () => answer(),
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);
    await advance(0);
    expect(button().disabled).toBe(true);
    answer = completed;
    await advance(15_000);
    expect(button().disabled).toBe(false);
  });

  test.each([401, 403, 404])(
    'a saved job whose read is refused with %s is dropped from storage and never shown',
    async (status) => {
      jest.useFakeTimers();
      window.localStorage.setItem(STORAGE_KEY, '{"vid-1":"job-of-another-coach"}');
      const fetchMock = mockFetch({
        videos: () => [video({ status: 'ready' })],
        pollFilmStudyJob: () => json({ ok: false, jobId: 'job-of-another-coach', status: 'failed', message: 'Job not found' }, status),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      render(<CoachVideoAnalysisPage />);
      await advance(0);

      expect(window.localStorage.getItem(STORAGE_KEY)).toBe('{}');
      expect(screen.queryByTestId('film-study-status-vid-1')).toBeNull();
      expect(screen.queryByText(/Job not found/)).toBeNull();
      expect(button().disabled).toBe(false);
      await advance(120_000);
      expect(pollCalls(fetchMock)).toBe(1);
    },
  );

  test.each([429, 500, 503])('a resumed job answered with %s keeps its saved id and is read again', async (status) => {
    jest.useFakeTimers();
    window.localStorage.setItem(STORAGE_KEY, '{"vid-1":"job-9"}');
    let answer: () => Response = () => json({ error: 'try later' }, status);
    const fetchMock = mockFetch({
      videos: () => [video({ status: 'ready' })],
      pollFilmStudyJob: () => answer(),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);
    await advance(0);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('{"vid-1":"job-9"}');
    expect(button().disabled).toBe(true);

    answer = completed;
    await advance(15_000);
    expect(screen.getByText('Film Study: Video analysis job completed.')).toBeTruthy();
    expect(button().disabled).toBe(false);
  });

  test.each([500, 502, 503])('an answer %s with no job status mid-watch does not end the watch or drop the saved id', async (status) => {
    let answer: () => Response = processing;
    await setup(() => answer());
    await advance(SIX_MINUTES_MS + 60_000);
    answer = () => ({ ok: false, status, json: async () => { throw new Error('not json'); } }) as unknown as Response;
    await advance(120_000);
    expect(button().disabled).toBe(true);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('{"vid-1":"job-1"}');
    answer = completed;
    await advance(60_000);
    expect(screen.getByText('Film Study: Video analysis job completed.')).toBeTruthy();
    expect(button().disabled).toBe(false);
  });

  test('a request that resolves after the page is gone starts no read but keeps its saved id', async () => {
    jest.useFakeTimers();
    let release: (r: Response) => void = () => {};
    const fetchMock = mockFetch({
      videos: () => [video({ status: 'ready' })],
      requestFilmStudy: () => new Promise<Response>((resolve) => { release = resolve; }) as unknown as Response,
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const view = render(<CoachVideoAnalysisPage />);
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Request Film Study' }));
    await advance(0);
    view.unmount();
    release(json({ ok: true, jobId: 'job-1', status: 'queued', message: 'Film Study queued.' }, 202));
    await advance(SIX_MINUTES_MS);
    expect(pollCalls(fetchMock)).toBe(0);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('{"vid-1":"job-1"}');
  });

  test('leaving the page stops the reads', async () => {
    const { fetchMock, view } = await setup(processing);
    await advance(6_000);
    const before = pollCalls(fetchMock);
    view.unmount();
    await advance(SIX_MINUTES_MS);
    expect(pollCalls(fetchMock)).toBe(before);
  });

  test('a network error while watching does not end the watch', async () => {
    let fail = true;
    const { fetchMock } = await setup(() => {
      if (fail) throw new Error('offline');
      return completed();
    });
    await advance(SIX_MINUTES_MS + 60_000);
    expect(button().disabled).toBe(true);
    fail = false;
    await advance(60_000);
    expect(screen.getByText('Film Study: Video analysis job completed.')).toBeTruthy();
    expect(pollCalls(fetchMock)).toBeGreaterThan(40);
  });
});

describe('Film Study review queue', () => {
  const proposal = (overrides: Record<string, unknown> = {}) => ({
    proposal_id: 'prop-1',
    athlete_id: 'ath-1',
    video_session_id: 'vid-1',
    origin: 'model_proposed',
    observation_text: 'Athlete kept guard low in round 2.',
    model_deployment: 'gpt-4o-vision',
    frames_analyzed: 12,
    review_state: 'pending_review',
    created_at: '2026-08-04T00:00:00.000Z',
    ...overrides,
  });

  test('lists a pending observation for review', async () => {
    global.fetch = mockFetch({ videos: () => [], proposals: () => [proposal()] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText('Athlete kept guard low in round 2.');
  });

  test('an empty queue says so rather than showing nothing', async () => {
    global.fetch = mockFetch({ videos: () => [], proposals: () => [] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText(EMPTY_QUEUE_TEXT);
  });

  // The queue is limited to athletes the reader may reach; the accept-rate
  // line above it counts the whole gym's outstanding proposals. A coach whose
  // own athletes have nothing pending used to read "No Film Study
  // observations awaiting review." right under "(3 outstanding)" -- two
  // statements about the same queue that could not both be true. The empty
  // state now names its scope.
  test('an empty queue under a gym-wide outstanding count names whose queue is empty', async () => {
    const summary = 'No Film Study proposal has been reviewed yet (3 outstanding).'
      + ' Nothing can be said about the model until coaches clear the queue.';
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [],
      validation: () => ({
        ok: true,
        json: async () => ({
          ok: true,
          summary,
          validation: {
            organizationId: 'org-1',
            minimumReviewed: 20,
            overall: {},
            byDeployment: [],
          },
        }),
      } as Response),
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    expect((await screen.findByTestId('film-study-validation-summary')).textContent).toBe(summary);
    await screen.findByText(EMPTY_QUEUE_TEXT);
    expect(screen.queryByText('No Film Study observations awaiting review.')).toBeNull();
  });

  test('the queue read asks for state=all, keeps pending and corrected in the queue, and lists accepted notes; rejected is not drawn (23C-F4)', async () => {
    global.fetch = mockFetch({
      videos: () => [video({ status: 'ready' })],
      proposals: () => [
        proposal(),
        proposal({ proposal_id: 'prop-2', review_state: 'corrected', observation_text: 'Corrected pending.', corrected_observation_text: 'Mid-rework wording.' }),
        proposal({ proposal_id: 'prop-3', review_state: 'accepted', observation_text: 'Model words.', corrected_observation_text: 'Coach words.' }),
        proposal({ proposal_id: 'prop-4', review_state: 'accepted', observation_text: 'Plain accepted.' }),
        proposal({ proposal_id: 'prop-5', review_state: 'rejected', observation_text: 'Rejected words.' }),
      ],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText('Athlete kept guard low in round 2.');
    const urls = (global.fetch as jest.Mock).mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes('/film-study/proposals?state=all'))).toBe(true);
    expect(urls.some((u) => u.includes('/film-study/proposals?state=pending'))).toBe(false);
    const accepted = within(screen.getByRole('region', { name: 'Accepted Film Study notes' }));
    expect(accepted.getByText('Coach words.')).toBeTruthy();
    expect(accepted.getByText('Plain accepted.')).toBeTruthy();
    expect(accepted.queryByText('Model words.')).toBeNull();
    expect(accepted.queryByText('Mid-rework wording.')).toBeNull();
    expect(screen.queryByText('Rejected words.')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Accept' })).toHaveLength(2);
  });

  test('a saved upload note shows on its library row, and none when empty (23C-F4)', async () => {
    global.fetch = mockFetch({
      videos: () => [
        video({ notes: 'Focus on the jab.' }),
        video({ video_session_id: 'vid-2', title: 'Other', notes: '' }),
      ],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText('Focus on the jab.');
    expect(screen.queryByTestId('upload-note-vid-2')).toBeNull();
  });

  test('a corrected proposal, once accepted, shows the coach wording in the accepted section (23C-F4)', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal({ review_state: 'corrected', corrected_observation_text: 'Coach wording.' })],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));

    const accepted = within(screen.getByRole('region', { name: 'Accepted Film Study notes' }));
    await waitFor(() => expect(accepted.getByText('Coach wording.')).toBeTruthy());
    expect(accepted.queryByText('Athlete kept guard low in round 2.')).toBeNull();
  });

  test('accepting a proposal sends the accepted verdict and removes it from the queue', async () => {
    let recordedVerdict: string | undefined;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal()],
      onResolveProposal: (body) => { recordedVerdict = body.verdict; },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));

    // It leaves the queue and shows in the accepted section instead.
    await waitFor(() => expect(screen.getAllByText('Athlete kept guard low in round 2.')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    within(screen.getByRole('region', { name: 'Accepted Film Study notes' })).getByText('Athlete kept guard low in round 2.');
    expect(recordedVerdict).toBe('accepted');
  });

  test('rejecting a proposal sends the rejected verdict and removes it from the queue', async () => {
    let recordedVerdict: string | undefined;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal()],
      onResolveProposal: (body) => { recordedVerdict = body.verdict; },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));

    await waitFor(() => expect(screen.queryByText('Athlete kept guard low in round 2.')).toBeNull());
    expect(recordedVerdict).toBe('rejected');
  });

  test('a proposal already settled by another reviewer shows the server reason', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal()],
      resolveProposal: () => ({
        ok: false,
        status: 409,
        json: async () => ({
          ok: false,
          error: 'This proposal was already accepted by another reviewer. A recorded verdict cannot be replaced.',
        }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));

    await screen.findByText('This proposal was already accepted by another reviewer. A recorded verdict cannot be replaced.');
    // A rejected write must not silently clear a real proposal from view --
    // the coach still needs to see it to retry or escalate.
    expect(screen.getByText('Athlete kept guard low in round 2.')).toBeTruthy();
  });

  test('correcting sends the replacement wording, not just a verdict', async () => {
    let recorded: { verdict?: string; corrected_observation_text?: string } = {};
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal()],
      onResolveProposal: (body) => { recorded = body; },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.change(await screen.findByLabelText('Corrected observation (only needed if you are correcting)'), {
      target: { value: 'Guard dropped in round 3, not round 2.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Correct' }));

    await waitFor(() => expect(recorded.verdict).toBe('corrected'));
    expect(recorded.corrected_observation_text).toBe('Guard dropped in round 3, not round 2.');
  });

  test('a correction with no wording is refused before anything is sent', async () => {
    let called = false;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal()],
      onResolveProposal: () => { called = true; },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Correct' }));

    // An empty rewrite would settle as 'corrected' while reading, downstream,
    // as agreement.
    await screen.findByText('Write the corrected observation before recording a correction.');
    expect(called).toBe(false);
    expect(screen.getByText('Athlete kept guard low in round 2.')).toBeTruthy();
  });

  test('a coach-reported observation says the model did not propose it', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal({
        origin: 'coach_reported',
        observation_text: 'Head stayed still on the slip.',
        model_deployment: null,
        frames_analyzed: null,
      })],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText('Head stayed still on the slip.');
    // It must not render "null frame(s) · null" -- a coach entry has no
    // inference run to describe, and saying so is the point of the row.
    await screen.findByText(/reported by a coach — the model did not propose this/);
  });
});

// Nothing in the app could file a compliance violation before this control,
// so the Compliance Center and the coach morning read both read a list
// nothing added to. The queue's reviewers can now file one
// from a proposal, under a rule they choose.
describe('escalating a proposal to Compliance', () => {
  const proposal = (overrides: Record<string, unknown> = {}) => ({
    proposal_id: 'prop-1',
    athlete_id: 'ath-1',
    video_session_id: 'vid-1',
    origin: 'model_proposed',
    observation_text: 'Athlete kept guard low in round 2.',
    model_deployment: 'gpt-4o-vision',
    frames_analyzed: 12,
    review_state: 'pending_review',
    created_at: '2026-08-04T00:00:00.000Z',
    ...overrides,
  });

  const RULES = [
    { rule_id: 'rule-injury', rule_name: 'Physical Injury Prevention', rule_category: 'safety', severity: 'critical', escalation_level: 'admin', active_flag: true },
    { rule_id: 'rule-form', rule_name: 'Proper Technique & Form', rule_category: 'technique', severity: 'high', escalation_level: 'coach', active_flag: true },
  ];

  const rulesResponse = () => ({ ok: true, json: async () => ({ ok: true, rules: RULES }) }) as Response;

  const RULE_LABEL = 'Compliance rule this breaks (only needed if you are escalating)';

  test("files a violation from the proposal: its athlete and video, the chosen rule, and that rule's severity", async () => {
    let filed: Record<string, unknown> | undefined;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal()],
      complianceRules: rulesResponse,
      onFileViolation: (body) => { filed = body; },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.change(await screen.findByLabelText(RULE_LABEL), { target: { value: 'rule-injury' } });
    fireEvent.click(screen.getByRole('button', { name: 'Escalate to Compliance' }));

    await screen.findByText(/Filed as a compliance violation under “Physical Injury Prevention”/);
    expect(filed).toEqual({
      rule_id: 'rule-injury',
      athlete_id: 'ath-1',
      video_session_id: 'vid-1',
      severity: 'critical',
      details: { source: 'film_study_proposal', proposal_id: 'prop-1' },
    });
    // Filing is not a verdict: the observation stays in the queue with all
    // three exits, and cannot be filed a second time from this row.
    expect(screen.getByText('Athlete kept guard low in round 2.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy();
    expect(screen.getByText(/This observation still needs its own verdict\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Escalate to Compliance' })).toBeNull();
  });

  test('escalating with no rule chosen is refused before anything is sent', async () => {
    let called = false;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal()],
      complianceRules: rulesResponse,
      onFileViolation: () => { called = true; },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Escalate to Compliance' }));

    await screen.findByText('Choose the compliance rule this breaks before escalating.');
    expect(called).toBe(false);
  });

  test("a refused escalation shows the server's reason and leaves the control in place", async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal()],
      complianceRules: rulesResponse,
      fileViolation: () => ({
        ok: false,
        status: 403,
        json: async () => ({ error: 'Forbidden: coach is not assigned to this athlete' }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.change(await screen.findByLabelText(RULE_LABEL), { target: { value: 'rule-form' } });
    fireEvent.click(screen.getByRole('button', { name: 'Escalate to Compliance' }));

    await screen.findByText('Forbidden: coach is not assigned to this athlete');
    expect(screen.queryByText(/Filed as a compliance violation/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Escalate to Compliance' })).toBeTruthy();
  });

  // VIDSTATE-1 (14E-F5): a filing made on an earlier visit comes back on the
  // proposal, so a reload shows it as filed and offers no second Escalate.
  test('after a reload, a proposal the server says is escalated shows Filed and no Escalate', async () => {
    let called = false;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal({ escalations: [{ rule_name: 'Physical Injury Prevention', severity: 'critical' }] })],
      complianceRules: rulesResponse,
      onFileViolation: () => { called = true; },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText(/Filed as a compliance violation under “Physical Injury Prevention” \(critical\)\. This observation still needs its own verdict\./);
    expect(screen.queryByRole('button', { name: 'Escalate to Compliance' })).toBeNull();
    expect(screen.queryByLabelText(RULE_LABEL)).toBeNull();
    // Still not a verdict: the three exits stay.
    expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy();
    expect(called).toBe(false);
  });

  test('a proposal filed under two rules names both', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal({ escalations: [
        { rule_name: 'Physical Injury Prevention', severity: 'critical' },
        { rule_name: 'Proper Technique & Form', severity: 'high' },
      ] })],
      complianceRules: rulesResponse,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText(/under “Physical Injury Prevention” \(critical\), “Proper Technique & Form” \(high\)\./);
    expect(screen.queryByRole('button', { name: 'Escalate to Compliance' })).toBeNull();
  });

  test('a proposal with no filings still offers Escalate', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal({ escalations: [] })],
      complianceRules: rulesResponse,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    expect(await screen.findByRole('button', { name: 'Escalate to Compliance' })).toBeTruthy();
    expect(screen.queryByText(/Filed as a compliance violation/)).toBeNull();
  });

  // A filing another coach made after this page loaded: the server refuses a
  // second record under the same rule (409), and the row now says it is filed
  // instead of showing an error and leaving Escalate up.
  test('a 409 already-filed answer shows the row as filed, with no error and no second Escalate', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal()],
      complianceRules: rulesResponse,
      fileViolation: () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'This observation is already filed under this rule.', violation_id: 'v-existing' }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.change(await screen.findByLabelText(RULE_LABEL), { target: { value: 'rule-injury' } });
    fireEvent.click(screen.getByRole('button', { name: 'Escalate to Compliance' }));

    await screen.findByText(/Filed as a compliance violation under “Physical Injury Prevention”\. This observation/);
    expect(screen.queryByText('This observation is already filed under this rule.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Escalate to Compliance' })).toBeNull();
  });

  // VIDSTATE-1 follow-up (Codex on #2641): the existing filing was made at
  // 'high', not the rule's default 'critical'. The row shows the stored one,
  // read back from the queue, and never the default.
  test('after a 409, the row shows the existing filing\'s stored severity, not the rule\'s default', async () => {
    let reads = 0;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => {
        reads += 1;
        return reads === 1
          ? [proposal()]
          : [proposal({ escalations: [{ rule_name: 'Physical Injury Prevention', severity: 'high' }] })];
      },
      complianceRules: rulesResponse,
      fileViolation: () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'This observation is already filed under this rule.', violation_id: 'v-existing' }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.change(await screen.findByLabelText(RULE_LABEL), { target: { value: 'rule-injury' } });
    fireEvent.click(screen.getByRole('button', { name: 'Escalate to Compliance' }));

    await screen.findByText(/Filed as a compliance violation under “Physical Injury Prevention” \(high\)\. This observation/);
    expect(screen.queryByText(/\(critical\)/)).toBeNull();
    expect(reads).toBe(2);
  });

  test('a new filing shows the severity it was filed at, with no extra queue read', async () => {
    let reads = 0;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => { reads += 1; return [proposal()]; },
      complianceRules: rulesResponse,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.change(await screen.findByLabelText(RULE_LABEL), { target: { value: 'rule-form' } });
    fireEvent.click(screen.getByRole('button', { name: 'Escalate to Compliance' }));

    await screen.findByText(/under “Proper Technique & Form” \(high\)\. This observation/);
    expect(reads).toBe(1);
  });

  // Review A-1: a filing from this visit does not hide what a later queue
  // read returns (another coach's filing), and is not named twice.
  test('a later queue read adds another coach\'s filing beside this visit\'s, without naming one twice', async () => {
    let reads = 0;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => {
        reads += 1;
        return reads === 1
          ? [proposal()]
          : [proposal({
            review_state: 'corrected',
            corrected_observation_text: 'Guard low in round 3.',
            escalations: [
              { rule_name: 'Physical Injury Prevention', severity: 'critical' },
              { rule_name: 'Proper Technique & Form', severity: 'high' },
            ],
          })];
      },
      complianceRules: rulesResponse,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.change(await screen.findByLabelText(RULE_LABEL), { target: { value: 'rule-injury' } });
    fireEvent.click(screen.getByRole('button', { name: 'Escalate to Compliance' }));
    await screen.findByText(/Filed as a compliance violation under “Physical Injury Prevention” \(critical\)\./);

    fireEvent.change(screen.getByLabelText('Corrected observation (only needed if you are correcting)'), {
      target: { value: 'Guard low in round 3.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Correct' }));

    await screen.findByText(
      /under “Physical Injury Prevention” \(critical\), “Proper Technique & Form” \(high\)\. This observation/,
    );
  });

  test('a 409 that names no existing violation is shown as a refusal, not as filed', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal()],
      complianceRules: rulesResponse,
      fileViolation: () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'Some other conflict.' }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    fireEvent.change(await screen.findByLabelText(RULE_LABEL), { target: { value: 'rule-injury' } });
    fireEvent.click(screen.getByRole('button', { name: 'Escalate to Compliance' }));

    await screen.findByText('Some other conflict.');
    expect(screen.queryByText(/Filed as a compliance violation/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Escalate to Compliance' })).toBeTruthy();
  });

  test('a failed rules read says Escalate is unavailable, instead of silently offering no control', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal()],
      complianceRules: () => ({ ok: false, status: 500, json: async () => ({ error: 'Internal server error' }) }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText("Could not load this gym's compliance rules, so Escalate to Compliance is unavailable right now.");
    expect(screen.queryByRole('button', { name: 'Escalate to Compliance' })).toBeNull();
  });

  test('a gym with no active rules says there is nothing to escalate under', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [proposal()],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByText('This gym has no active compliance rules, so there is nothing to escalate an observation under.');
    expect(screen.queryByRole('button', { name: 'Escalate to Compliance' })).toBeNull();
  });
});

describe('recording what the model missed', () => {
  // Neither id is typed any more, so the form can only be filled from the
  // roster read and the video library -- which is the fix. A test that
  // supplies neither is testing an empty picker, not a coach's entry.
  const fillMissedForm = async () => {
    await waitFor(() => expect(within(screen.getByLabelText('Athlete')).getByRole('option', { name: 'Marcus Reed' })).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Video session'), { target: { value: 'vid-1' } });
    fireEvent.change(screen.getByLabelText('What did you see that the model did not raise?'), {
      target: { value: 'Model said nothing about the head staying still.' },
    });
  };

  test('a coach picks the athlete and the video by name, and the ids still reach the server', async () => {
    let recorded: { athlete_id?: string; video_session_id?: string; observation_text?: string } = {};
    global.fetch = mockFetch({
      videos: () => [video()],
      athletes: () => [athlete()],
      proposals: () => [],
      onReportObservation: (body) => { recorded = body; },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);
    await screen.findByText(EMPTY_QUEUE_TEXT);

    await fillMissedForm();
    fireEvent.click(screen.getByRole('button', { name: 'Add to review queue' }));

    await waitFor(() => expect(recorded.athlete_id).toBe('ath-1'));
    expect(recorded.video_session_id).toBe('vid-1');
    expect(recorded.observation_text).toBe('Model said nothing about the head staying still.');
  });

  test('the video is chosen from the library the page already lists', async () => {
    global.fetch = mockFetch({
      videos: () => [video()],
      athletes: () => [athlete()],
      proposals: () => [],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    const picker = await screen.findByLabelText('Video session');
    expect(picker.tagName).toBe('SELECT');
    // Title plus file name: two sessions can share a title, and the coach has
    // to be able to tell which clip they just watched.
    await waitFor(() => {
      expect((within(picker).getByRole('option', { name: 'Sparring round 3 · round3.mp4' }) as HTMLOptionElement).value)
        .toBe('vid-1');
    });
  });

  test('an empty library says there is nothing to record against', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      athletes: () => [athlete()],
      proposals: () => [],
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    // An empty picker on its own reads as a broken form.
    await screen.findByText('No videos in the library yet, so there is nothing to record an observation against.');
  });

  test('a library read that failed says so, never that there is nothing to record against', async () => {
    const base = mockFetch({
      videos: () => [],
      athletes: () => [athlete()],
      proposals: () => [],
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/pilot/video/list')) {
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    await screen.findByTestId('missed-video-unreadable');
    expect(screen.queryByText('No videos in the library yet, so there is nothing to record an observation against.')).toBeNull();
  });

  test('an incomplete entry is refused before anything is sent', async () => {
    let called = false;
    global.fetch = mockFetch({
      videos: () => [video()],
      athletes: () => [athlete()],
      proposals: () => [],
      onReportObservation: () => { called = true; },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);
    await screen.findByText(EMPTY_QUEUE_TEXT);

    await waitFor(() => expect(within(screen.getByLabelText('Athlete')).getByRole('option', { name: 'Marcus Reed' })).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to review queue' }));

    await screen.findByText('Athlete, video and the observation are all required.');
    expect(called).toBe(false);
  });

  test("a refused entry shows the server's reason", async () => {
    global.fetch = mockFetch({
      videos: () => [video()],
      athletes: () => [athlete()],
      proposals: () => [],
      reportObservation: () => ({
        ok: false,
        status: 403,
        json: async () => ({ ok: false, error: 'Forbidden: that athlete is not on your roster.' }),
      }) as Response,
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);
    await screen.findByText(EMPTY_QUEUE_TEXT);

    await fillMissedForm();
    fireEvent.click(screen.getByRole('button', { name: 'Add to review queue' }));

    await screen.findByText('Forbidden: that athlete is not on your roster.');
  });

  test('a recorded observation reloads the queue rather than assuming it landed', async () => {
    let submitted = false;
    global.fetch = mockFetch({
      videos: () => [video()],
      athletes: () => [athlete()],
      // It lands pending like anything else, so it must appear in the queue
      // above rather than counting itself as settled.
      proposals: () => (submitted
        ? [{
          proposal_id: 'prop-2',
          athlete_id: 'ath-1',
          video_session_id: 'vid-1',
          origin: 'coach_reported',
          observation_text: 'Head stayed still on the slip.',
          model_deployment: null,
          frames_analyzed: null,
          review_state: 'pending_review',
          created_at: '2026-08-04T00:00:00.000Z',
        }]
        : []),
      onReportObservation: () => { submitted = true; },
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);
    await screen.findByText(EMPTY_QUEUE_TEXT);

    await fillMissedForm();
    fireEvent.click(screen.getByRole('button', { name: 'Add to review queue' }));

    await screen.findByText('Head stayed still on the slip.');
  });
});

describe('clip tags on the video library', () => {
  test('Tags opens the panel on that video, and tagging re-reads Tagged Clips', async () => {
    const base = mockFetch({ videos: () => [video({ status: 'ready' })], athletes: () => [athlete()] });
    let tagged = false;
    const clipsReads: number[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/pilot/video/vid-1/tags')) {
        if (init?.method === 'POST') {
          tagged = true;
          return { ok: true, status: 201, json: async () => ({ tag_id: 'tag-1' }) } as Response;
        }
        const items = tagged
          ? [{ tag_id: 'tag-1', athlete_id: 'ath-1', event_kind: 'sparring', competition_id: null, note: '', created_at: '2026-10-01T00:00:00Z' }]
          : [];
        return { ok: true, status: 200, json: async () => ({ consent_blocked: false, items }) } as Response;
      }
      if (url.includes('/api/pilot/video/clips')) {
        clipsReads.push(clipsReads.length);
        return { ok: true, status: 200, json: async () => ({ items: [] }) } as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);
    await screen.findByText('No tagged clips yet.');
    const readsBefore = clipsReads.length;

    fireEvent.click(await screen.findByRole('button', { name: 'Tags' }));
    await screen.findByText('No athletes tagged on this clip yet.');
    fireEvent.change(screen.getByLabelText('Athlete to tag'), { target: { value: 'ath-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tag athlete' }));

    expect(await screen.findByText('Marcus Reed · Sparring')).toBeTruthy();
    await waitFor(() => expect(clipsReads.length).toBeGreaterThan(readsBefore));
  });
});

/*
 * THE LIBRARY SAYS IT IS CUT (COACHREACH-1 PR c; REVIEW-3P 30C-F2). The coach
 * list is the newest page of the gym's clips; when older ones exist the page
 * says so and "Show older" appends them, so an older clip of any athlete can
 * be opened, tagged or picked for a missed observation again.
 */
describe('Coach Video Analysis -- the library pages back', () => {
  const newest = video({ video_session_id: 'vid-new', title: 'Newest bag work', status: 'ready', created_at: '2026-11-02T00:00:00.000Z' });
  const older = video({ video_session_id: 'vid-old', title: 'Older pad work', status: 'ready', created_at: '2026-09-02T00:00:00.000Z' });

  function pagedList({ olderFails = false } = {}) {
    const reads: string[] = [];
    let failOnce = olderFails;
    const videoList = (url: string) => {
      reads.push(url);
      if (url.includes('before_at=')) {
        if (failOnce) {
          failOnce = false;
          return { ok: false, status: 503, json: async () => ({}) } as Response;
        }
        return { ok: true, json: async () => ({ items: [older], has_more: false }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [newest], has_more: true }) } as Response;
    };
    return { videoList, reads };
  }

  test('COACHREACH-1: a cut library says so, and Show older appends the older clip, which the observation picker then offers', async () => {
    const { videoList, reads } = pagedList();
    global.fetch = mockFetch({ videos: () => [], videoList }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    expect(await screen.findByText(/Showing the newest 1 videos\./)).toBeTruthy();
    expect(screen.getByTestId('missed-video-cut').textContent).toContain('Only the newest 1 videos are listed');
    expect(screen.queryByText('Older pad work')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show older' }));

    expect(await screen.findByText('Older pad work')).toBeTruthy();
    // The cursor is the oldest clip held.
    const olderRead = new URL(reads.find((url) => url.includes('before_at='))!, 'http://localhost');
    expect(olderRead.searchParams.get('before_id')).toBe('vid-new');
    expect(olderRead.searchParams.get('before_at')).toBe('2026-11-02T00:00:00.000Z');
    // Nothing older is left: the notice goes, and the picker offers both.
    await waitFor(() => expect(screen.queryByTestId('videos-cut')).toBeNull());
    expect(screen.queryByTestId('missed-video-cut')).toBeNull();
    const picker = screen.getByLabelText('Video session') as HTMLSelectElement;
    expect(within(picker).getByRole('option', { name: /Older pad work/ })).toBeTruthy();
  });

  test('COACHREACH-1: a failed older page keeps the clips shown, says so, and Try again reads it', async () => {
    const { videoList } = pagedList({ olderFails: true });
    global.fetch = mockFetch({ videos: () => [], videoList }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show older' }));

    expect(await screen.findByText('Could not load older videos.')).toBeTruthy();
    expect(screen.getByText('Newest bag work')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Older pad work')).toBeTruthy();
    expect(screen.queryByText('Could not load older videos.')).toBeNull();
  });

  test('a library that is not cut says nothing about older videos', async () => {
    global.fetch = mockFetch({ videos: () => [newest] }) as unknown as typeof fetch;

    render(<CoachVideoAnalysisPage />);

    expect(await screen.findByText('Newest bag work')).toBeTruthy();
    expect(screen.queryByTestId('videos-cut')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  });
});

// ALGO-POSE-SLICE-5, 5-A1. While a pose draft is open, its video's Film Study
// notes stay off this page whatever order the answers arrive in (R3140-01,
// S5-03), and both notes sections say so (R3128-03). The server holds them too;
// these answers deliberately carry held notes, as a late or stale one would.
describe('pose drafts hold back Film Study notes on their video', () => {
  const HELD = 'While a pose draft is open, Film Study notes on its video are not listed here. They come back when it is closed or withdrawn.';
  const UNCHECKED = 'Whether any Film Study notes are held for an open pose draft could not be checked.';
  const FAILED = 'Which Film Study notes are held for an open pose draft could not be checked, so none are shown here.';
  const CHECKING = 'Checking for open pose drafts.';
  const NOT_OPEN = 'Pose drafts are not open here.';

  const reply = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
  function later() {
    let answer!: (response: Response) => void;
    const promise = new Promise<Response>((resolve) => { answer = resolve; });
    return { promise, answer };
  }
  const note = (id: string, videoSessionId: string, reviewState = 'pending_review') => ({
    proposal_id: id, athlete_id: 'ath-1', video_session_id: videoSessionId, origin: 'model_proposed',
    observation_text: `Note ${id}`, model_deployment: 'film-study-test', frames_analyzed: 3,
    review_state: reviewState, corrected_observation_text: null, created_at: '2026-07-30T00:00:00.000Z',
  });
  const row = (draftId: string, overrides: Record<string, unknown> = {}) => ({
    draftId, athleteId: 'ath-1', behaviourKey: 'jab-return', filmedOn: '2026-07-30', state: 'open', mayTap: true, canTapNow: true, ...overrides,
  });
  const list = (...rows: Array<Record<string, unknown>>) => reply({ ok: true, drafts: rows });
  const readOf = (video: string | null) => () => reply({ ok: true, draft: { ...row('any'), videoSessionId: video, chances: [] } });
  // The list answers from `lists` in turn (the last repeats); each draft read from `reads`.
  function drafts(lists: Array<Response | Promise<Response>>, reads: Record<string, () => Response | Promise<Response>> = {}) {
    let listed = 0;
    return (url: string) => {
      const id = url.split('/behaviour-drafts/')[1];
      if (id) return reads[decodeURIComponent(id)]?.() ?? reply({ ok: false, error: 'Not found' }, 404);
      const answer = lists[Math.min(listed, lists.length - 1)]!;
      listed += 1;
      return answer;
    };
  }
  const urls = () => (global.fetch as unknown as jest.Mock).mock.calls.map((call) => String(call[0]));
  const draftReads = (id: string) => urls().filter((url) => url.endsWith(`/behaviour-drafts/${id}`)).length;
  const proposalReads = () => urls().filter((url) => url.includes('/film-study/proposals')).length;
  const drawn = (id: string) => screen.queryAllByText(`Note ${id}`).length > 0;
  const lines = (text: string) => screen.queryAllByText(text).length;
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });

  const NOTES = [note('x', 'vid-x'), note('y', 'vid-y', 'accepted'), note('z', 'vid-z'), note('z2', 'vid-z', 'accepted')];

  test('every open draft holds its video, opened here or not, in both sections, with the held line in each', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: drafts([list(row('d1'), row('d2'), row('d3', { state: 'closed' }))], { d1: readOf('vid-x'), d2: readOf('vid-y') }),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await screen.findByText('Note z');
    expect(drawn('z2')).toBe(true);
    expect(drawn('x')).toBe(false);
    expect(drawn('y')).toBe(false);
    expect(lines(HELD)).toBe(2);
    expect(draftReads('d3')).toBe(0);
  });

  test.each([
    ['the lock-1 403', reply({ ok: false, error: NOT_OPEN }, 403), 0, 0],
    ['another 403', reply({ ok: false, error: 'Only staff of this gym can use a draft.' }, 403), 2, 0],
    ['R3149-C03 S-03 a 401', reply({ ok: false, error: 'Sign in again.' }, 401), 2, 0],
    ['R3149-C03 S-03 a 404', reply({ ok: false, error: 'Not found' }, 404), 2, 0],
    ['R3149-C03 S-03 a 403 with no words', reply({ ok: false }, 403), 2, 0],
    ['a fault', reply({ error: 'Internal server error' }, 500), 2, 1],
    ['a 200 with no drafts', reply({ ok: true }), 2, 1],
  ])('%s: the notes are drawn, and only a refusal other than lock 1 says it could not be checked', async (_name, answer, unchecked, retries) => {
    global.fetch = mockFetch({ videos: () => [], proposals: () => NOTES, poseDrafts: drafts([answer]) }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await screen.findByText('Note x');
    expect(lines(UNCHECKED)).toBe(unchecked);
    expect(lines(HELD)).toBe(0);
    // A refusal would only come back the same, so it gets no retry (plan section 5); a list it could not
    // read gets the reader's own, and the notes lines none.
    expect(screen.queryAllByRole('button', { name: 'Read pose drafts again' })).toHaveLength(retries);
  });

  test('R3149-C03 S-03 a list refusal with no words is a refusal, named by its status', async () => {
    global.fetch = mockFetch({ videos: () => [], proposals: () => NOTES, poseDrafts: drafts([reply({ ok: false }, 403)]) }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    const reader = await screen.findByRole('region', { name: 'Pose drafts' });
    expect(await within(reader).findByText('The server answered 403.')).toBeTruthy();
    expect(within(reader).queryByRole('button', { name: 'Read pose drafts again' })).toBeNull();
  });

  test('the held line stands beside both empty sections', async () => {
    global.fetch = mockFetch({ videos: () => [], proposals: () => [], poseDrafts: drafts([list(row('d1'))], { d1: readOf('vid-x') }) }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await screen.findByText(EMPTY_QUEUE_TEXT);
    expect(screen.getByText('No accepted notes yet for athletes you can see.')).toBeTruthy();
    expect(lines(HELD)).toBe(2);
  });

  test('a verdict refused on the page leaves the held line standing: only the proposals read failing takes it away', async () => {
    global.fetch = mockFetch({ videos: () => [], proposals: () => NOTES, poseDrafts: drafts([list(row('d1'))], { d1: readOf('vid-x') }) }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await screen.findByText('Note z');
    fireEvent.click(screen.getByRole('button', { name: 'Correct' }));
    await screen.findByText('Write the corrected observation before recording a correction.');
    expect(lines(HELD)).toBe(2);
  });

  // A verdict clears its own error, not the read's failure: "none" is never drawn from a list that could not be read (5-A2 review).
  test('after a failed proposals read, a verdict that succeeds draws no "none" in either section', async () => {
    let asked = 0;
    global.fetch = mockFetch({
      videos: () => [],
      proposalsGet: () => {
        asked += 1;
        return asked === 1 ? reply({ ok: true, proposals: [note('z', 'vid-z')] }) : reply({ error: 'Internal server error' }, 500);
      },
      poseDrafts: drafts([list(row('d1'))], { d1: readOf('vid-x') }),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(proposalReads()).toBe(2));
    await screen.findByText('Note z');
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(drawn('z')).toBe(false));
    await settle();
    expect(screen.queryByText(EMPTY_QUEUE_TEXT)).toBeNull();
    expect(screen.queryByText('No accepted notes yet for athletes you can see.')).toBeNull();
  });

  test('a 200 draft read that names no video is not an answer: the notes stay held back', async () => {
    global.fetch = mockFetch({ videos: () => [], proposals: () => NOTES, poseDrafts: drafts([list(row('d1'))], { d1: () => reply({ ok: true, draft: {} }) }) }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(lines(FAILED)).toBe(2));
    expect(drawn('x') || drawn('z')).toBe(false);
  });

  test('a stale proposals failure that lands after a newer read is dropped', async () => {
    const mount = later();
    let asked = 0;
    global.fetch = mockFetch({
      videos: () => [],
      proposalsGet: () => {
        asked += 1;
        return asked === 1 ? mount.promise : reply({ ok: true, proposals: [note('z', 'vid-z')] });
      },
      poseDrafts: drafts([list(row('d1'))], { d1: readOf('vid-x') }),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await screen.findByText('Note z');
    await act(async () => { mount.answer(reply({ error: 'Internal server error' }, 500)); });
    await settle();
    expect(screen.queryByText('Unable to load the Film Study review queue')).toBeNull();
    expect(drawn('z')).toBe(true);
    expect(lines(HELD)).toBe(2);
  });

  test('a proposals answer that lands before the drafts are known draws nothing until they are', async () => {
    const first = later();
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: drafts([first.promise], { d1: readOf('vid-x') }),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(proposalReads()).toBe(1));
    await settle();
    expect(lines(CHECKING)).toBe(2);
    expect(drawn('x') || drawn('z')).toBe(false);
    expect(screen.queryByText(EMPTY_QUEUE_TEXT)).toBeNull();
    expect(screen.queryByText('No accepted notes yet for athletes you can see.')).toBeNull();
    await act(async () => { first.answer(list(row('d1'))); });
    await screen.findByText('Note z');
    expect(drawn('x')).toBe(false);
    expect(lines(CHECKING)).toBe(0);
  });

  test('a refresh that finds a new open draft holds the notes back until its slow read answers', async () => {
    const slowRead = later();
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: drafts([reply({ ok: true }), list(row('d1'))], { d1: () => slowRead.promise }),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(lines(UNCHECKED)).toBe(2));
    expect(drawn('x')).toBe(true);
    fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
    await waitFor(() => expect(draftReads('d1')).toBe(1));
    await settle();
    expect(lines(CHECKING)).toBe(2);
    expect(drawn('x') || drawn('z')).toBe(false);
    await act(async () => { slowRead.answer(readOf('vid-x')()); });
    await screen.findByText('Note z');
    expect(drawn('x')).toBe(false);
  });

  test('an older proposals answer that lands after a newer one is dropped', async () => {
    const mount = later();
    let asked = 0;
    global.fetch = mockFetch({
      videos: () => [],
      proposalsGet: () => {
        asked += 1;
        return asked === 1 ? mount.promise : reply({ ok: true, proposals: [note('z', 'vid-z')] });
      },
      poseDrafts: drafts([list(row('d1'))], { d1: readOf('vid-x') }),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await screen.findByText('Note z');
    await act(async () => { mount.answer(reply({ ok: true, proposals: [note('w', 'vid-w')] })); });
    await settle();
    expect(drawn('w')).toBe(false);
    expect(drawn('z')).toBe(true);
  });

  test('a note on a held video stays off when a finished Film Study job reads the queue again', async () => {
    jest.useFakeTimers();
    try {
      global.fetch = mockFetch({
        videos: () => [video({ status: 'ready', video_session_id: 'vid-x' })],
        proposals: () => NOTES,
        poseDrafts: drafts([list(row('d1'))], { d1: readOf('vid-x') }),
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await settle();
      await settle();
      expect(drawn('z')).toBe(true);
      const before = proposalReads();
      fireEvent.click(screen.getByRole('button', { name: 'Request Film Study' }));
      await settle();
      await act(async () => { jest.advanceTimersByTime(3_000); });
      await settle();
      expect(screen.getByText('Film Study: Video analysis job completed.')).toBeTruthy();
      expect(proposalReads()).toBeGreaterThan(before);
      expect(drawn('x')).toBe(false);
      expect(drawn('z')).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a draft read that fails shows no notes and says so, and Read pose drafts again recovers', async () => {
    let failing = true;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: drafts([list(row('d1'))], { d1: () => (failing ? reply({ error: 'Internal server error' }, 500) : readOf('vid-x')()) }),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(lines(FAILED)).toBe(2));
    expect(drawn('x') || drawn('z')).toBe(false);
    expect(screen.queryByText(EMPTY_QUEUE_TEXT)).toBeNull();
    failing = false;
    fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
    await screen.findByText('Note z');
    expect(drawn('x')).toBe(false);
    expect(lines(FAILED)).toBe(0);
  });

  test('an unresolved hold stays through a failed list retry, and only a read that succeeds lets the notes back', async () => {
    let yFails = true;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: drafts(
        [list(row('d1'), row('d2')), reply({ error: 'Internal server error' }, 500), list(row('d1'), row('d2'))],
        { d1: readOf('vid-x'), d2: () => (yFails ? reply({ error: 'Internal server error' }, 500) : readOf('vid-y')()) },
      ),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(lines(FAILED)).toBe(2));
    expect(drawn('y') || drawn('z')).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
    await settle();
    expect(lines(FAILED)).toBe(2);
    expect(drawn('y') || drawn('z') || drawn('x')).toBe(false);
    yFails = false;
    fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
    await screen.findByText('Note z');
    expect(drawn('x') || drawn('y')).toBe(false);
    expect(draftReads('d1')).toBe(1);
  });

  test('a delayed proposals answer carrying a held video\'s note lands after the list: not drawn', async () => {
    const slow = later();
    global.fetch = mockFetch({
      videos: () => [],
      proposalsGet: () => slow.promise,
      poseDrafts: drafts([list(row('d1'))], { d1: readOf('vid-x') }),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(draftReads('d1')).toBe(1));
    await settle();
    await act(async () => { slow.answer(reply({ ok: true, proposals: NOTES })); });
    await screen.findByText('Note z');
    expect(drawn('x')).toBe(false);
  });

  test('a held draft whose athlete leaves reach stays held, with no draft read for it (S5R-10)', async () => {
    let yFails = true;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: drafts(
        [list(row('d1'), row('d2')), list(row('d1', { athleteId: null, mayTap: false, canTapNow: false }), row('d2'))],
        { d1: readOf('vid-x'), d2: () => (yFails ? reply({ error: 'Internal server error' }, 500) : readOf('vid-y')()) },
      ),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(lines(FAILED)).toBe(2));
    yFails = false;
    fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
    await screen.findByText('Note z');
    expect(drawn('x')).toBe(false);
    expect(drawn('y')).toBe(false);
    expect(draftReads('d1')).toBe(1);
  });

  test('a superseded list read never lets go a draft that a newer read holds', async () => {
    const slowY = later();
    let yReads = 0;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => [...NOTES, note('v3', 'vid-3')],
      poseDrafts: drafts(
        [list(row('d1'), row('d4')), list(row('d1'), row('d4', { athleteId: null }), row('d2')), list(row('d1'), row('d2'), row('d3'))],
        {
          d1: readOf('vid-x'),
          d4: () => reply({ error: 'Internal server error' }, 500),
          d2: () => { yReads += 1; return yReads === 1 ? slowY.promise : readOf('vid-y')(); },
          d3: readOf('vid-3'),
        },
      ),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(lines(FAILED)).toBe(2));
    fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
    await waitFor(() => expect(yReads).toBe(1));
    fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
    await screen.findByText('Note z');
    // The second list read's slow answer lands last: its open set is old, and must let go of nothing.
    await act(async () => { slowY.answer(readOf('vid-y')()); });
    await settle();
    expect(drawn('z')).toBe(true);
    expect(drawn('v3') || drawn('x') || drawn('y')).toBe(false);
  });

  test.each([
    ['answers', () => reply({ ok: true, draft: { videoSessionId: 'vid-x' } })],
    ['fails', () => reply({ error: 'Internal server error' }, 500)],
  ])('a stale draft read that %s after its draft was let go takes nothing back', async (_name, late) => {
    const slowX = later();
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: drafts(
        [list(row('d1'), row('d2')), list(row('d1', { state: 'closed' }), row('d2', { state: 'closed' }))],
        { d1: () => slowX.promise, d2: () => reply({ error: 'Internal server error' }, 500) },
      ),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(lines(FAILED)).toBe(2));
    fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
    await screen.findByText('Note x');
    await act(async () => { slowX.answer(late()); });
    await settle();
    expect(drawn('x')).toBe(true);
    expect(lines(FAILED) + lines(CHECKING) + lines(HELD)).toBe(0);
  });

  test('a draft whose video was never learned, once closed, brings a fresh proposals read', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: drafts([list(row('d1')), list(row('d1', { state: 'closed' }))], { d1: () => reply({ error: 'Internal server error' }, 500) }),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(lines(FAILED)).toBe(2));
    const before = proposalReads();
    fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
    await screen.findByText('Note x');
    expect(proposalReads()).toBeGreaterThan(before);
  });

  test('an out-of-reach open row the page never met holds nothing back and gets no draft read', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: drafts([list(row('d9', { athleteId: null, mayTap: false, canTapNow: false }))]),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await screen.findByText('Note x');
    expect(drawn('z')).toBe(true);
    expect(draftReads('d9')).toBe(0);
    expect(lines(HELD) + lines(FAILED) + lines(CHECKING)).toBe(0);
  });

  test('an answer from a superseded list read is dropped', async () => {
    const slow = later();
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: drafts([reply({ ok: true }), slow.promise, list()], { d1: readOf('vid-x') }),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(lines(UNCHECKED)).toBe(2));
    fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
    await settle();
    fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
    await waitFor(() => expect(lines(UNCHECKED)).toBe(0));
    await act(async () => { slow.answer(list(row('d1'))); });
    await settle();
    expect(draftReads('d1')).toBe(0);
    expect(lines(HELD)).toBe(0);
    expect(drawn('x')).toBe(true);
  });

  test('once its draft is no longer open, a held video\'s notes come back, read afresh, and the lines go', async () => {
    let lists = 0;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: (url) => {
        if (url.endsWith('/behaviour-drafts/d1')) return readOf('vid-x')();
        if (url.endsWith('/behaviour-drafts/d2')) return reply({ error: 'Internal server error' }, 500);
        lists += 1;
        return lists === 1 ? list(row('d1'), row('d2')) : list(row('d1', { state: 'closed' }), row('d2', { state: 'stopped' }));
      },
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await waitFor(() => expect(lines(FAILED)).toBe(2));
    const before = proposalReads();
    fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
    await screen.findByText('Note x');
    expect(proposalReads()).toBeGreaterThan(before);
    expect(lines(HELD) + lines(FAILED) + lines(UNCHECKED)).toBe(0);
  });

  test('a platform owner makes no drafts read and gets no line', async () => {
    global.fetch = mockFetch({ videos: () => [], role: 'platform_owner', proposals: () => NOTES }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await screen.findByText('Note x');
    expect(urls().some((url) => url.includes('/behaviour-drafts'))).toBe(false);
    expect(lines(UNCHECKED) + lines(HELD) + lines(CHECKING)).toBe(0);
  });

  test('the reader shows above the review queue on a list, and not at all on lock 1', async () => {
    global.fetch = mockFetch({ videos: () => [], proposals: () => NOTES, poseDrafts: drafts([list(row('d1'))], { d1: readOf('vid-x') }) }) as unknown as typeof fetch;
    const first = render(<CoachVideoAnalysisPage />);
    const reader = await screen.findByRole('heading', { name: 'Pose drafts' });
    const queue = screen.getByRole('heading', { name: 'Film Study Review Queue' });
    expect(reader.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    first.unmount();
    global.fetch = mockFetch({ videos: () => [], proposals: () => NOTES }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await screen.findByText('Note x');
    expect(screen.queryByRole('heading', { name: 'Pose drafts' })).toBeNull();
  });

  test('the reader names an athlete from the page\'s roster, and one the roster lacks never by id', async () => {
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      athletes: () => [{ athlete_id: 'ath-1', full_name: 'Roster Athlete One' }],
      poseDrafts: drafts([list(row('d1'), row('d2', { athleteId: 'ath-off-roster' }))], { d1: readOf('vid-x'), d2: readOf('vid-y') }),
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    const reader = await screen.findByRole('region', { name: 'Pose drafts' });
    expect(await within(reader).findByText(/^Roster Athlete One · /)).toBeTruthy();
    expect(within(reader).getByText(/^An athlete whose name could not be read · /)).toBeTruthy();
    expect(within(reader).queryByText(/ath-off-roster/)).toBeNull();
  });

  test('closing the last open draft brings its note back, and the lines go, once a list read shows it closed (S5-04)', async () => {
    let closed = false;
    const closedState = () => (closed ? { state: 'closed', mayTap: false, canTapNow: false } : {});
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: (url, init) => {
        if (init?.method === 'PATCH') {
          closed = true;
          return reply({ ok: true, closed: true, stopped: false });
        }
        if (url.endsWith('/behaviour-drafts/d1')) {
          return reply({ ok: true, draft: { ...row('d1', closedState()), videoSessionId: 'vid-x', taskContextKey: 'film_study', taskConstraint: 'controlled',
            chances: [{ chance: 1, startMs: 0, middleMs: 500, endMs: 1000, mine: null, taps: null, reading: null }] } });
        }
        return list(row('d1', closedState()));
      },
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await screen.findByText('Note z');
    expect(lines(HELD)).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Close this draft' }));
    expect(drawn('x')).toBe(false);
    const before = proposalReads();
    fireEvent.click(screen.getByRole('button', { name: 'Close it' }));
    await screen.findByText('Note x');
    expect(lines(HELD)).toBe(0);
    expect(proposalReads()).toBeGreaterThan(before);
  });

  test('a re-read after Open finds a new open draft: every note waits for its read, then both stay held through two failed re-reads', async () => {
    const slowY = later();
    let lists = 0;
    global.fetch = mockFetch({
      videos: () => [],
      proposals: () => NOTES,
      poseDrafts: (url) => {
        if (url.endsWith('/behaviour-drafts/d1')) return readOf('vid-x')();
        if (url.endsWith('/behaviour-drafts/d2')) return slowY.promise;
        lists += 1;
        return lists === 1 ? list(row('d1')) : lists === 2 ? list(row('d1'), row('d2')) : reply({ error: 'Internal server error' }, 500);
      },
    }) as unknown as typeof fetch;
    render(<CoachVideoAnalysisPage />);
    await screen.findByText('Note z');
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(draftReads('d2')).toBe(1));
    await settle();
    expect(lines(CHECKING)).toBe(2);
    expect(drawn('x') || drawn('y') || drawn('z')).toBe(false);
    await act(async () => { slowY.answer(readOf('vid-y')()); });
    await screen.findByText('Note z');
    expect(drawn('x') || drawn('y')).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    await screen.findByText('Pose drafts could not be read.');
    fireEvent.click(screen.getByRole('button', { name: 'Read pose drafts again' }));
    await waitFor(() => expect(lists).toBe(4));
    await settle();
    expect(drawn('z')).toBe(true);
    expect(drawn('x') || drawn('y')).toBe(false);
    expect(lines(UNCHECKED)).toBe(2);
  });

  test('the page reads lock 1 by the server\'s own words', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const server = readFileSync(require.resolve('@/src/server/pilot/behaviourDrafts.ts'), 'utf8');
    const page = readFileSync(require.resolve('./page.tsx'), 'utf8');
    expect(server).toContain(`const NOT_OPEN = '${NOT_OPEN}';`);
    expect(page).toContain(`const POSE_DRAFTS_NOT_OPEN = '${NOT_OPEN}';`);
  });

  // 5-C: the make form and Withdraw, for a session whose role is exactly organization_admin; the server decides.
  describe('5-C: make and withdraw, for the organization admin alone', () => {
    const KEYS = () => reply({ ok: true, keys: [{ behaviour_key: 'jab-return', label: 'Jab return', status: 'active' }] });
    const LIBRARY = () => [video({ video_session_id: 'vid-x', title: 'Clip X', status: 'ready' })];
    const ROSTER = () => [{ athlete_id: 'ath-1', full_name: 'Roster Athlete One' }];
    const makeForm = () => screen.queryByRole('group', { name: 'Make a pose draft' });
    const MAYBE = 'It is not known whether a pose draft was made on a video here, so its Film Study notes are not listed until this page is opened again.';
    const SENDING = 'A pose draft is being made on a video here, so its Film Study notes are not listed for now.';
    const NOT_KNOWN = 'It is not known whether the draft was made, so that video\'s Film Study notes are not shown here until this page is opened again.';
    // Each of this page's own lines is in both notes sections, at the body size, inside the kiosk block.
    const ownLine = (text: string) => {
      const found = screen.queryAllByText(text);
      for (const each of found) {
        expect(each.className.split(' ')).toContain('t-body');
        expect(each.closest('[data-surface="kiosk"]')).not.toBeNull();
      }
      return found.length;
    };
    const listReads = () => (global.fetch as unknown as jest.Mock).mock.calls
      .filter(([url, init]) => String(url).endsWith('/api/pilot/coach/behaviour-drafts') && !(init as RequestInit | undefined)?.method).length;
    // POST answers the make, PATCH the withdraw; any other call goes to the list and draft reads.
    function routes(reads: ReturnType<typeof drafts>, post: () => Response | Promise<Response>, onPatch: () => Response = () => reply({ ok: true })) {
      return (url: string, init?: RequestInit) => (init?.method === 'POST' ? post() : init?.method === 'PATCH' ? onPatch() : reads(url));
    }
    // A list read runs past settle()'s few turns; this lets every answer in flight land.
    const drain = async () => {
      for (let i = 0; i < 4; i += 1) {
        await settle();
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      }
    };
    async function makeDraft() {
      const form = within(await screen.findByRole('group', { name: 'Make a pose draft' }));
      await form.findByRole('option', { name: 'Jab return' });
      await form.findByRole('option', { name: 'Roster Athlete One' });
      fireEvent.change(form.getByLabelText('Run file'), { target: { files: [new File(['{"synthetic":true}'], 'run.json', { type: 'application/json' })] } });
      fireEvent.change(form.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
      await form.findByRole('option', { name: 'Clip X' });
      fireEvent.change(form.getByLabelText('Released video'), { target: { value: 'vid-x' } });
      fireEvent.change(form.getByLabelText('Behaviour'), { target: { value: 'jab-return' } });
      fireEvent.change(form.getByLabelText('What they are doing'), { target: { value: 'film_study' } });
      fireEvent.change(form.getByLabelText('Task'), { target: { value: 'controlled' } });
      fireEvent.click(form.getByRole('button', { name: 'Make the draft' }));
    }

    test.each([
      ['a coach', 'coach', false],
      ['the old admin name', 'admin', false],
      ['an organization admin', 'organization_admin', true],
    ])('on a list, %s gets the form and Withdraw: %s', async (_name, role, shown) => {
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role, behaviourKeys: KEYS,
        poseDrafts: drafts([list(row('d1'))], { d1: readOf('vid-y') }),
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      const reader = await screen.findByRole('region', { name: 'Pose drafts' });
      await within(reader).findByText(/ · open$/);
      expect(Boolean(makeForm())).toBe(shown);
      expect(within(reader).queryAllByRole('button', { name: 'Withdraw this draft' })).toHaveLength(shown ? 1 : 0);
    });

    test.each([
      ['a 403 list', reply({ ok: false, error: 'Only staff of this gym can use a draft.' }, 403), true],
      ['a list it could not read', reply({ error: 'Internal server error' }, 500), true],
      ['lock 1', reply({ ok: false, error: NOT_OPEN }, 403), false],
    ])('after %s an organization admin gets no form', async (_name, answer, readerShown) => {
      global.fetch = mockFetch({ videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS, poseDrafts: drafts([answer]) }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note x');
      await settle();
      expect(Boolean(screen.queryByRole('region', { name: 'Pose drafts' }))).toBe(readerShown);
      expect(makeForm()).toBeNull();
      expect(screen.queryByRole('button', { name: 'Withdraw this draft' })).toBeNull();
    });

    test('a good make holds its video\'s notes at once, and its own draft read keeps them held', async () => {
      const reread = later();
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: routes(drafts([list(), reread.promise], { d9: readOf('vid-x') }), () => reply({ ok: true, draft: { draftId: 'd9', chances: 3 } }, 201)),
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note x');
      const before = { lists: listReads(), notes: proposalReads() };
      await makeDraft();
      await screen.findByText('The draft was made, with 3 chances.');
      expect(drawn('x')).toBe(false);
      expect(drawn('z')).toBe(true);
      expect(listReads()).toBe(before.lists + 1);
      // A make known to be made is not one whose answer was lost: its draft is open, so the held line says so.
      expect(lines(MAYBE)).toBe(0);
      expect(lines(HELD)).toBe(2);
      expect(lines(SENDING)).toBe(0);
      await act(async () => { reread.answer(list(row('d9'))); });
      await settle();
      expect(draftReads('d9')).toBe(1);
      expect(proposalReads()).toBeGreaterThan(before.notes);
      await screen.findByText('Note z');
      expect(drawn('x')).toBe(false);
    });

    test('a make whose answer is lost keeps the video held after a settled read without it: the draft may commit later', async () => {
      // The server may still be committing when that read runs; the next make of the clip is then refused, and reads nothing.
      let posted = 0;
      const reread = later();
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: routes(drafts([list(), reread.promise]), () => (posted++ === 0
          ? Promise.reject(new Error('offline'))
          : reply({ ok: false, error: 'This clip already has a draft for that behaviour.' }, 409))),
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note x');
      await makeDraft();
      await screen.findByText(NOT_KNOWN);
      expect(drawn('x')).toBe(false);
      // Gone with the answer, not at the next list read, which may never settle.
      expect(lines(SENDING)).toBe(0);
      const notes = proposalReads();
      await act(async () => { reread.answer(list()); });
      await settle();
      expect(drawn('x')).toBe(false);
      expect(proposalReads()).toBe(notes);
      // Not a quiet empty queue: both notes sections say a note may be held.
      expect(ownLine(MAYBE)).toBe(2);
      expect(lines(SENDING)).toBe(0);
      await makeDraft();
      await screen.findByText('This clip already has a draft for that behaviour.');
      await settle();
      expect(drawn('x')).toBe(false);
      expect(drawn('z')).toBe(true);
    });

    test('a make whose answer is lost keeps its video held for the page\'s life, even once a draft on it is listed and withdrawn', async () => {
      // The draft listed may be another's; the lost make may still commit once that one is withdrawn.
      let withdrawn = false;
      let listed = 0;
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: (url, init) => {
          if (init?.method === 'POST') return Promise.reject(new Error('offline'));
          if (init?.method === 'PATCH') { withdrawn = true; return reply({ ok: true }); }
          if (url.endsWith('/behaviour-drafts/d9')) return readOf('vid-x')();
          listed += 1;
          return listed === 1 || withdrawn ? list() : list(row('d9'));
        },
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note x');
      await makeDraft();
      await screen.findByText(NOT_KNOWN);
      fireEvent.click(await screen.findByRole('button', { name: 'Withdraw this draft' }));
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }));
      await screen.findByText('The draft was withdrawn.');
      await drain();
      expect(drawn('x')).toBe(false);
      expect(drawn('z')).toBe(true);
      expect(ownLine(MAYBE)).toBe(2);
    });

    test('a lost make is not let go by this page\'s own next make on the clip, even once that draft is withdrawn', async () => {
      let posted = 0;
      let withdrawn = false;
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: (url, init) => {
          if (init?.method === 'POST') return posted++ === 0 ? Promise.reject(new Error('offline')) : reply({ ok: true, draft: { draftId: 'd9', chances: 3 } }, 201);
          if (init?.method === 'PATCH') { withdrawn = true; return reply({ ok: true }); }
          if (url.endsWith('/behaviour-drafts/d9')) return readOf('vid-x')();
          return posted < 2 || withdrawn ? list() : list(row('d9'));
        },
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note x');
      await makeDraft();
      await screen.findByText(NOT_KNOWN);
      await drain();
      await makeDraft();
      await screen.findByText('The draft was made, with 3 chances.');
      fireEvent.click(await screen.findByRole('button', { name: 'Withdraw this draft' }));
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }));
      await screen.findByText('The draft was withdrawn.');
      await drain();
      expect(drawn('x')).toBe(false);
      expect(ownLine(MAYBE)).toBe(2);
    });

    test('this page\'s own lines are not drawn while the notes could not be read at all', async () => {
      let posted = 0;
      let lose!: (error: Error) => void;
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => { throw new Error('offline'); }, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: routes(drafts([list()]), () => { posted += 1; return new Promise<Response>((_resolve, reject) => { lose = reject; }); }),
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await makeDraft();
      await waitFor(() => expect(posted).toBe(1));
      await drain();
      expect(lines(SENDING)).toBe(0);
      await act(async () => { lose(new Error('offline')); });
      await screen.findByText(NOT_KNOWN);
      await drain();
      expect(lines(MAYBE)).toBe(0);
      expect(lines(SENDING)).toBe(0);
    });

    test('a good make\'s draft, once withdrawn, brings its video\'s note back', async () => {
      let made = false;
      let withdrawn = false;
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: (url, init) => {
          if (init?.method === 'POST') { made = true; return reply({ ok: true, draft: { draftId: 'd9', chances: 3 } }, 201); }
          if (init?.method === 'PATCH') { withdrawn = true; return reply({ ok: true }); }
          if (url.endsWith('/behaviour-drafts/d9')) return readOf('vid-x')();
          return made && !withdrawn ? list(row('d9')) : list();
        },
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note x');
      await makeDraft();
      await screen.findByText('The draft was made, with 3 chances.');
      await drain();
      expect(drawn('x')).toBe(false);
      fireEvent.click(await screen.findByRole('button', { name: 'Withdraw this draft' }));
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }));
      await screen.findByText('The draft was withdrawn.');
      await drain();
      expect(drawn('x')).toBe(true);
      expect(lines(HELD)).toBe(0);
      expect(lines(SENDING)).toBe(0);
    });

    test('a draft first listed on the make\'s video while the make is out is not taken for it once the answer is lost', async () => {
      // It may be another admin's: once it is withdrawn, the lost make may still commit.
      let posted = 0;
      let patched = 0;
      let lose!: (error: Error) => void;
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: (url, init) => {
          if (init?.method === 'POST') { posted += 1; return new Promise<Response>((_resolve, reject) => { lose = reject; }); }
          if (init?.method === 'PATCH') { patched += 1; return reply({ ok: true }); }
          if (url.endsWith('/behaviour-drafts/d2')) return readOf('vid-z')();
          if (url.endsWith('/behaviour-drafts/d1')) return readOf('vid-x')();
          return patched === 0 ? list(row('d2')) : patched === 1 ? list(row('d1')) : list();
        },
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText(/ · open$/);
      await drain();
      await makeDraft();
      await waitFor(() => expect(posted).toBe(1));
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw this draft' }));
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }));
      await waitFor(() => expect(patched).toBe(1));
      await drain();
      // d1 is first listed now, while the make is still out.
      expect(draftReads('d1')).toBeGreaterThan(0);
      expect(posted).toBe(1);
      expect(ownLine(SENDING)).toBe(2);
      expect(screen.getAllByText(/ · open$/)).toHaveLength(1);
      expect(lines(HELD)).toBe(2);
      await act(async () => { lose(new Error('offline')); });
      await screen.findByText(NOT_KNOWN);
      await drain();
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw this draft' }));
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }));
      await waitFor(() => expect(patched).toBe(2));
      await drain();
      expect(screen.queryByRole('button', { name: 'Withdraw this draft' })).toBeNull();
      expect(drawn('x')).toBe(false);
      expect(ownLine(MAYBE)).toBe(2);
    });

    test('after a good make, a list re-read that fails keeps the video held', async () => {
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: routes(drafts([list(), reply({ error: 'Internal server error' }, 500)]), () => reply({ ok: true, draft: { draftId: 'd9', chances: 3 } }, 201)),
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note x');
      await makeDraft();
      await screen.findByText('Pose drafts could not be read.');
      await settle();
      expect(drawn('x')).toBe(false);
      expect(drawn('z')).toBe(true);
    });

    // A 409 is not this: it may mean an open draft holds the clip (R3149-C01, below).
    test('a make refused but not with a 409 holds nothing, reads no list again, and draws its video\'s notes after a fresh read', async () => {
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: routes(drafts([list()]), () => reply({ ok: false, error: 'The run file does not say synthetic.' }, 422)),
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note x');
      const lists = listReads();
      const notes = proposalReads();
      await makeDraft();
      await screen.findByText('The run file does not say synthetic.');
      await drain();
      expect(drawn('x')).toBe(true);
      expect(listReads()).toBe(lists);
      expect(proposalReads()).toBe(notes + 1);
    });

    test.each([
      ['shows an open draft on that video', () => list(row('d7')), false],
      ['fails', () => reply({ error: 'Internal server error' }, 500), false],
      ['shows no open draft on that video', () => list(), true],
    ])('R3149-C01 a make refused with 409 keeps its video held and reads the list again; that read %s', async (_name, second, back) => {
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: routes(drafts([list(), second()], { d7: readOf('vid-x') }), () => reply({ ok: false, error: 'This clip already has a draft, and another would show the same readings.' }, 409)),
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note x');
      const lists = listReads();
      await makeDraft();
      await screen.findByText('This clip already has a draft, and another would show the same readings.');
      await drain();
      expect(listReads()).toBe(lists + 1);
      expect(drawn('x')).toBe(back);
      expect(drawn('z')).toBe(true);
    });

    test.each(['slow', 'failed'] as const)('R3149-C02 a video let go waits for a fresh proposals read: while it is %s, that video\'s notes stay off', async (mode) => {
      let withdrawn = false;
      const fresh = later();
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        proposalsGet: () => (!withdrawn ? reply({ proposals: NOTES }) : mode === 'slow' ? fresh.promise : reply({ error: 'Internal server error' }, 500)),
        poseDrafts: (url, init) => {
          if (init?.method === 'PATCH') { withdrawn = true; return reply({ ok: true }); }
          if (url.endsWith('/behaviour-drafts/d1')) return readOf('vid-x')();
          return withdrawn ? list() : list(row('d1'));
        },
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note z');
      expect(drawn('x')).toBe(false);
      const before = proposalReads();
      fireEvent.click(await screen.findByRole('button', { name: 'Withdraw this draft' }));
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }));
      await screen.findByText('The draft was withdrawn.');
      await waitFor(() => expect(proposalReads()).toBeGreaterThan(before));
      await drain();
      expect(drawn('x')).toBe(false);
      // Slow: nothing is drawn, under the checking line, not a quiet empty queue. Failed: the others, under the error.
      expect(drawn('z')).toBe(mode === 'failed');
      expect(lines(CHECKING)).toBe(mode === 'slow' ? 2 : 0);
      if (mode === 'slow') {
        await act(async () => { fresh.answer(reply({ proposals: NOTES })); });
        await screen.findByText('Note x');
      }
    });

    // After the first let-go two notes reads go out: the list read's own (some draft is still open), then the let-go's.
    test.each([
      ['the read the list sends before its let-go', 1],
      ['the let-go\'s own read', 2],
    ])('R3149-C02-T01 two videos let go at once: after the first, %s lands late and the newest read fails, so both stay off', async (_name, hold) => {
      const withdrawn = new Set<string>();
      const older = later();
      let notes = 0;
      let afterFirst = 0;
      let held = false;
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        // Before any let-go the notes are read; after it, one read is held and every other one fails.
        proposalsGet: () => {
          notes += 1;
          if (withdrawn.size === 0) return reply({ proposals: NOTES });
          if (withdrawn.size === 1 && ++afterFirst === hold) { held = true; return older.promise; }
          return reply({ error: 'Internal server error' }, 500);
        },
        poseDrafts: (url, init) => {
          const id = url.split('/').pop() ?? '';
          if (init?.method === 'PATCH') { withdrawn.add(id); return reply({ ok: true }); }
          if (id === 'd1') return readOf('vid-x')();
          if (id === 'd2') return readOf('vid-y')();
          return list(...['d1', 'd2'].filter((each) => !withdrawn.has(each)).map((each) => row(each)));
        },
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note z');
      expect(drawn('x')).toBe(false);
      expect(drawn('y')).toBe(false);
      fireEvent.click((await screen.findAllByRole('button', { name: 'Withdraw this draft' }))[0]!);
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }));
      await waitFor(() => expect(held).toBe(true));
      await drain();
      expect(afterFirst).toBe(2);
      expect(withdrawn).toEqual(new Set(['d1']));
      expect(drawn('x')).toBe(false);
      const before = notes;
      fireEvent.click(await screen.findByRole('button', { name: 'Withdraw this draft' }));
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }));
      await waitFor(() => expect(notes).toBeGreaterThan(before));
      await drain();
      expect(withdrawn).toEqual(new Set(['d1', 'd2']));
      expect(drawn('y')).toBe(false);
      await act(async () => { older.answer(reply({ proposals: NOTES })); });
      await drain();
      expect(drawn('x')).toBe(false);
      expect(drawn('y')).toBe(false);
      expect(drawn('z')).toBe(true);
    });

    test.each(['slow', 'failed'] as const)('R3149-C02 a draft whose video was never learned, once let go, draws no note at all while the fresh read is %s', async (mode) => {
      let lists = 0;
      let notes = 0;
      const fresh = later();
      global.fetch = mockFetch({
        videos: () => [],
        proposals: () => NOTES,
        proposalsGet: () => { notes += 1; return notes === 1 ? reply({ proposals: NOTES }) : mode === 'slow' ? fresh.promise : reply({ error: 'Internal server error' }, 500); },
        poseDrafts: (url) => {
          if (url.endsWith('/behaviour-drafts/d2')) return reply({ error: 'Internal server error' }, 500);
          lists += 1;
          return lists === 1 ? list(row('d2')) : list(row('d2', { state: 'closed', mayTap: false, canTapNow: false }));
        },
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await waitFor(() => expect(lines(FAILED)).toBe(2));
      fireEvent.click(screen.getAllByRole('button', { name: 'Read pose drafts again' })[0]!);
      await waitFor(() => expect(notes).toBe(2));
      await drain();
      for (const id of ['x', 'y', 'z', 'z2']) expect(drawn(id)).toBe(false);
      expect(lines(FAILED)).toBe(0);
      expect(lines(CHECKING)).toBe(mode === 'slow' ? 2 : 0);
      if (mode === 'slow') {
        await act(async () => { fresh.answer(reply({ proposals: NOTES })); });
        await screen.findByText('Note x');
      }
    });

    test('withdrawing the open draft brings its note back once a list read shows it gone', async () => {
      let withdrawn = false;
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: (url, init) => {
          if (init?.method === 'PATCH') { withdrawn = true; return reply({ ok: true }); }
          if (url.endsWith('/behaviour-drafts/d1')) return readOf('vid-x')();
          return withdrawn ? list() : list(row('d1'));
        },
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note z');
      expect(drawn('x')).toBe(false);
      fireEvent.click(await screen.findByRole('button', { name: 'Withdraw this draft' }));
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }));
      await screen.findByText('The draft was withdrawn.');
      await screen.findByText('Note x');
      expect(lines(HELD)).toBe(0);
    });

    test('while a make is out its video is held, and a refusal but a 409 gives it back without reading the list again', async () => {
      const answer = later();
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: routes(drafts([list()]), () => answer.promise),
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText('Note x');
      const lists = listReads();
      await makeDraft();
      await waitFor(() => expect(drawn('x')).toBe(false));
      expect(drawn('z')).toBe(true);
      // Not a quiet empty queue while the make is out either.
      expect(ownLine(SENDING)).toBe(2);
      await act(async () => { answer.answer(reply({ ok: false, error: 'That video is not in this gym.' }, 404)); });
      await screen.findByText('That video is not in this gym.');
      await screen.findByText('Note x');
      expect(lines(SENDING)).toBe(0);
      expect(listReads()).toBe(lists);
    });

    test('a make not known on a video another open draft holds is not let go by that draft, nor by one on another video', async () => {
      let withdrawn = false;
      let listed = 0;
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: (url, init) => {
          if (init?.method === 'POST') return Promise.reject(new Error('offline'));
          if (init?.method === 'PATCH') { withdrawn = true; return reply({ ok: true }); }
          if (url.endsWith('/behaviour-drafts/d1')) return readOf('vid-x')();
          if (url.endsWith('/behaviour-drafts/d2')) return readOf('vid-z')();
          listed += 1;
          // d1 holds vid-x before the make; after it, d2 opens on another video; d1 is withdrawn.
          return withdrawn ? list(row('d2')) : listed === 1 ? list(row('d1')) : list(row('d1'), row('d2'));
        },
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText(/ · open$/);
      await settle();
      expect(drawn('x')).toBe(false);
      await makeDraft();
      await screen.findByText(NOT_KNOWN);
      await waitFor(() => expect(draftReads('d2')).toBe(1));
      await settle();
      const withdraws = screen.getAllByRole('button', { name: 'Withdraw this draft' });
      fireEvent.click(withdraws[0]!);
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }));
      await screen.findByText('The draft was withdrawn.');
      await settle();
      expect(drawn('x')).toBe(false);
      expect(drawn('z')).toBe(false);
      expect(lines(MAYBE)).toBe(2);
    });

    test('a list read that settles while a make is out keeps the make\'s video held', async () => {
      const answer = later();
      let withdrawn = false;
      let posted = 0;
      global.fetch = mockFetch({
        videos: LIBRARY, athletes: ROSTER, proposals: () => NOTES, role: 'organization_admin', behaviourKeys: KEYS,
        poseDrafts: (url, init) => {
          if (init?.method === 'POST') { posted += 1; return answer.promise; }
          if (init?.method === 'PATCH') { withdrawn = true; return reply({ ok: true }); }
          if (url.endsWith('/behaviour-drafts/d2')) return readOf('vid-z')();
          return withdrawn ? list() : list(row('d2'));
        },
      }) as unknown as typeof fetch;
      render(<CoachVideoAnalysisPage />);
      await screen.findByText(/ · open$/);
      await drain();
      await makeDraft();
      await waitFor(() => expect(posted).toBe(1));
      expect(drawn('x')).toBe(false);
      const lists = listReads();
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw this draft' }));
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }));
      await screen.findByText('The draft was withdrawn.');
      await drain();
      expect(listReads()).toBe(lists + 1);
      await screen.findByText('Note z');
      expect(drawn('x')).toBe(false);
      await act(async () => { answer.answer(reply({ ok: false, error: 'This clip already has a draft for that behaviour.' }, 409)); });
      await screen.findByText('Note x');
    });
  });
});
