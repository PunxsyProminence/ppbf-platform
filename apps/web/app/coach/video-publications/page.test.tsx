/**
 * @jest-environment jsdom
 */

// The Publish control is the coach's only signal that a publication is cleared.
// Offering it on an uncleared publication produces a refusal the coach cannot
// act on; withholding the reason for a refusal is just as unusable.

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import CoachVideoPublicationsPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

const SESSION_PATH = '/api/pilot/auth/session';

const publication = (overrides: Record<string, unknown> = {}) => ({
  publication_id: 'pub-1',
  video_session_id: 'vid-1',
  athlete_id: 'ath-1',
  submitted_by_account_id: 'coach-1',
  publication_type: 'research_library',
  title: 'Jab mechanics',
  description: 'Session review',
  status: 'approved',
  compliance_check_status: 'passed',
  created_at: '2026-07-30T00:00:00.000Z',
  ...overrides,
});

function mockFetch(publications: Array<Record<string, unknown>>, publishResponse?: () => Response) {
  return jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(SESSION_PATH)) {
      return {
        ok: true,
        json: async () => ({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' }),
      } as Response;
    }
    if (url.includes('/publications/publish')) {
      return publishResponse
        ? publishResponse()
        : ({ ok: true, json: async () => ({ ok: true, library_id: 'lib-1' }) } as Response);
    }
    if (url.includes('/publications/create')) {
      return { ok: true, json: async () => ({ items: publications }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  });
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('coach publication workflow', () => {
  test('a publication awaiting a compliance check says who has to act, and offers no Publish', async () => {
    global.fetch = mockFetch([
      publication({ status: 'pending_review', compliance_check_status: 'pending' }),
    ]) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    await screen.findByText('Waiting on an organization admin to record a compliance check.');
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit for review' })).toBeNull();
  });

  test('a draft this coach created offers Submit for review, and no Publish', async () => {
    global.fetch = mockFetch([
      publication({ status: 'draft', compliance_check_status: 'pending' }),
    ]) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    await screen.findByText('A draft. Submit it for compliance review when it is ready.');
    expect(screen.getByRole('button', { name: 'Submit for review' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  });

  test("a draft another coach created offers no Submit and says why", async () => {
    global.fetch = mockFetch([
      publication({ status: 'draft', compliance_check_status: 'pending', submitted_by_account_id: 'coach-2' }),
    ]) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    await screen.findByText(/Another coach created this draft/);
    expect(screen.queryByRole('button', { name: 'Submit for review' })).toBeNull();
  });

  test('a successful submit reloads the list into the review queue state', async () => {
    let submitted = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return {
          ok: true,
          json: async () => ({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' }),
        } as Response;
      }
      if (url.includes('/publications/submit')) {
        submitted = true;
        return { ok: true, json: async () => ({ ok: true, status: 'pending_review' }) } as Response;
      }
      if (url.includes('/publications/create')) {
        return {
          ok: true,
          json: async () => ({
            items: [
              submitted
                ? publication({ status: 'pending_review', compliance_check_status: 'pending' })
                : publication({ status: 'draft', compliance_check_status: 'pending' }),
            ],
          }),
        } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Submit for review' }));

    await screen.findByText('Waiting on an organization admin to record a compliance check.');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Submit for review' })).toBeNull());
  });

  test("a refused submit shows the server's reason rather than a generic failure", async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return {
          ok: true,
          json: async () => ({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' }),
        } as Response;
      }
      if (url.includes('/publications/submit')) {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: 'Only a draft can be submitted for review.' }),
        } as Response;
      }
      if (url.includes('/publications/create')) {
        return {
          ok: true,
          json: async () => ({ items: [publication({ status: 'draft', compliance_check_status: 'pending' })] }),
        } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Submit for review' }));

    await screen.findByText('Only a draft can be submitted for review.');
    expect(screen.queryByText('Failed to submit for review')).toBeNull();
  });

  test('a rejected publication says so and offers no Publish', async () => {
    global.fetch = mockFetch([
      publication({ status: 'rejected', compliance_check_status: 'failed' }),
    ]) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    await screen.findByText(/A compliance check failed/);
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  });

  /* OW25-48 A (lane U1, SC2-2): a rejected or retracted publication and a
     failed check are outcomes, not medical stops: the restricted rung and ▲. */
  test.each([
    ['rejected', 'failed'],
    ['retracted', 'passed'],
  ] as const)('a %s publication (check %s) is on the restricted rung, never the medical-stop mark', async (status, check) => {
    global.fetch = mockFetch([publication({ status, compliance_check_status: check })]) as unknown as typeof fetch;

    const { container } = render(<CoachVideoPublicationsPage />);

    await screen.findByText(status);
    expect(container.querySelector('.badge--locked')).toBeNull();
    const badge = screen.getByText(status).closest('.badge');
    expect(badge?.className).toContain('badge--restricted');
    expect(badge?.textContent).toContain('▲');
  });

  test('a cleared publication this coach submitted offers Publish', async () => {
    global.fetch = mockFetch([publication()]) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    await screen.findByRole('button', { name: 'Publish' });
    expect(screen.getByText('Compliance checks passed. Ready for you to publish.')).toBeTruthy();
  });

  test('a cleared publication another coach submitted offers no Publish and says why', async () => {
    global.fetch = mockFetch([
      publication({ submitted_by_account_id: 'coach-2' }),
    ]) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    await screen.findByText(/Another coach submitted this one/);
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  });

  test("a refused publish shows the server's reason rather than a generic failure", async () => {
    global.fetch = mockFetch(
      [publication()],
      () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'This publication is not cleared for the research library yet.' }),
      }) as Response,
    ) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));

    await screen.findByText('This publication is not cleared for the research library yet.');
    expect(screen.queryByText('Failed to publish')).toBeNull();
  });

  test('a successful publish reloads the list and shows the published state', async () => {
    let published = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return {
          ok: true,
          json: async () => ({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' }),
        } as Response;
      }
      if (url.includes('/publications/publish')) {
        published = true;
        return { ok: true, json: async () => ({ ok: true, library_id: 'lib-1' }) } as Response;
      }
      if (url.includes('/publications/create')) {
        return {
          ok: true,
          json: async () => ({
            items: [published ? publication({ status: 'published' }) : publication()],
          }),
        } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));

    await screen.findByText('Published to the research library.');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull());
  });
});

test('a retracted publication says why it is gone and offers no actions', async () => {
  // compliance stays 'passed' on purpose: this is the exact state a sweep
  // leaves behind (published -> retracted), and it proves the retracted
  // status ALONE hides the Publish button -- not the compliance value.
  global.fetch = mockFetch([
    publication({ status: 'retracted', compliance_check_status: 'passed' }),
  ]) as unknown as typeof fetch;

  render(<CoachVideoPublicationsPage />);

  await screen.findByText(/Retracted from distribution/);
  expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Submit for review' })).toBeNull();
});

// CONSENTFIX-1 16G-F1: a retraction's reason covers every cause that retracts
// (a guardian's or an adult athlete's own withdrawal or narrowing to photos
// only, or an admin), and names nobody.
test('a retracted publication gives a reason that covers every cause, not only a guardian', async () => {
  global.fetch = mockFetch([
    publication({ status: 'retracted', compliance_check_status: 'passed' }),
  ]) as unknown as typeof fetch;

  render(<CoachVideoPublicationsPage />);

  const line = await screen.findByText(/Retracted from distribution/);
  expect(line.textContent).toContain("the athlete's media consent was withdrawn or narrowed to photos only");
  expect(line.textContent).toContain('or an organization admin retracted it');
  expect(line.textContent).not.toMatch(/guardian/i);
});

// CONSENTFIX-1 10E-F2: approved but unpublished, consent withdrawn since. The
// takedown leaves it approved; publish refuses it. The row says so, no button.
test('an approved publication whose consent was withdrawn says so, and offers no Publish', async () => {
  global.fetch = mockFetch([publication({ consent_withdrawn: true })]) as unknown as typeof fetch;

  render(<CoachVideoPublicationsPage />);

  await screen.findByText("This athlete's media consent has been withdrawn, so this cannot be published.");
  expect(screen.queryByText('Compliance checks passed. Ready for you to publish.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  expect(screen.queryByText(/Another coach submitted this one/)).toBeNull();
});

// CONSENTFIX-1 16G-F3: a refused publish re-reads the list, so a stale
// "approved" row does not keep its Publish button.
test('a refused publish reads the list again, so the row shows why and loses its Publish button', async () => {
  let refused = false;
  const reads: string[] = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(SESSION_PATH)) {
      return {
        ok: true,
        json: async () => ({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' }),
      } as Response;
    }
    if (url.includes('/publications/publish')) {
      refused = true;
      return {
        ok: false,
        status: 409,
        json: async () => ({ error: 'Blocked: a guardian of this athlete has withdrawn media consent.', code: 'GUARDIAN_CONSENT_WITHDRAWN' }),
      } as Response;
    }
    if (url.includes('/publications/create')) {
      reads.push(url);
      return {
        ok: true,
        json: async () => ({ items: [publication({ consent_withdrawn: refused })] }),
      } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;

  render(<CoachVideoPublicationsPage />);

  fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));

  await screen.findByText("This athlete's media consent has been withdrawn, so this cannot be published.");
  expect(reads).toHaveLength(2);
  expect(screen.getByText('Blocked: a guardian of this athlete has withdrawn media consent.')).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull());
});

// Review finding on #2539: two publishes in flight each re-read the list; the
// older read landing last must not put a withdrawn row back to "Ready" or a
// published one back to Publish.
test('of two list reads in flight, only the newer one is applied', async () => {
  const releases: Array<() => void> = [];
  let listReads = 0;
  const pubA = publication({ publication_id: 'pub-a', title: 'A clip' });
  const pubB = publication({ publication_id: 'pub-b', title: 'B clip', video_session_id: 'vid-b' });
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith(SESSION_PATH)) {
      return { ok: true, json: async () => ({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' }) } as Response;
    }
    if (url.includes('/publications/publish')) {
      const which = JSON.parse(String(init?.body)).publication_id;
      return which === 'pub-a'
        ? ({ ok: false, status: 409, json: async () => ({ error: 'Blocked: withdrawn.' }) } as Response)
        : ({ ok: true, json: async () => ({ ok: true, library_id: 'lib-1' }) } as Response);
    }
    if (url.includes('/publications/create')) {
      listReads += 1;
      if (listReads === 1) return { ok: true, json: async () => ({ items: [pubA, pubB] }) } as Response;
      // Reads after the publishes: the first is the stale one, the second current.
      const items = listReads === 2
        ? [pubA, pubB]
        : [{ ...pubA, consent_withdrawn: true }, { ...pubB, status: 'published' }];
      await new Promise<void>((resolve) => { releases.push(resolve); });
      return { ok: true, json: async () => ({ items }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;

  render(<CoachVideoPublicationsPage />);
  const [publishA, publishB] = await screen.findAllByRole('button', { name: 'Publish' });
  fireEvent.click(publishA);
  await waitFor(() => expect(releases).toHaveLength(1));
  fireEvent.click(publishB);
  await waitFor(() => expect(releases).toHaveLength(2));

  // The newer read lands first, then the stale one.
  await act(async () => { releases[1](); });
  await screen.findByText("This athlete's media consent has been withdrawn, so this cannot be published.");
  await act(async () => { releases[0](); });

  expect(screen.getByText("This athlete's media consent has been withdrawn, so this cannot be published.")).toBeTruthy();
  expect(screen.getByText('Published to the research library.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  expect(screen.queryByText('Compliance checks passed. Ready for you to publish.')).toBeNull();
});

/*
 * A FAILED READ IS NOT AN EMPTY SHELF.
 *
 * This list previously swallowed a non-ok response -- `if (pubRes.ok)` with no
 * else -- and then cleared the error state unconditionally, so a 403 or a 500
 * left the coach looking at "Publications (0)" and "No publications yet." with
 * nothing on screen to say otherwise. The natural response to that sentence is
 * to publish a minor's footage that may already be published.
 */
describe('a publications read that failed says so', () => {
  function failingCreateFetch() {
    return jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return {
          ok: true,
          json: async () => ({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' }),
        } as Response;
      }
      if (url.includes('/publications/create')) {
        return { ok: false, status: 403, json: async () => ({ error: 'forbidden' }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }

  test('a refused read is reported, and never as "you have published none"', async () => {
    global.fetch = failingCreateFetch() as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    await screen.findByText(/Your publications could not be read/);
    // The half that is the actual defect: the asserting sentence must be gone.
    expect(screen.queryByText('No publications yet.')).toBeNull();
    // And a count of a list that failed to load is not a count.
    expect(screen.queryByText('Publications (0)')).toBeNull();
    expect(screen.getByText('Publications (unavailable)')).toBeTruthy();
  });

  test('a reload that fails after a write is reported too, not left showing stale success', async () => {
    /* The RELOAD path, which is a second read and was a second silent
       swallow. It runs right after a coach submits, which is the worst moment
       to go quiet: the page has just told them the write worked, so an empty
       list reads as confirmation rather than as a read nobody could make. */
    let submitted = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return {
          ok: true,
          json: async () => ({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' }),
        } as Response;
      }
      if (url.includes('/publications/submit')) {
        submitted = true;
        return { ok: true, json: async () => ({ ok: true, status: 'pending_review' }) } as Response;
      }
      if (url.includes('/publications/create')) {
        // Mount succeeds; the reload that follows the submit does not.
        return submitted
          ? ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) } as Response)
          : ({ ok: true, json: async () => ({ items: [publication({ status: 'draft', compliance_check_status: 'pending' })] }) } as Response);
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Submit for review' }));

    await screen.findByText(/Your publications could not be read/);
    expect(screen.queryByText('No publications yet.')).toBeNull();
  });

  test('a coach who really has published nothing still reads that plainly', async () => {
    /* The other direction, and without it the test above would pass for a
       page that claimed failure permanently. An empty shelf is a real and
       ordinary state, and it must keep its own plain words. */
    global.fetch = mockFetch([]) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);

    await screen.findByText('No publications yet.');
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(screen.getByText('Publications (0)')).toBeTruthy();
  });
});

describe('a video list read that failed says so', () => {
  test('a refused video read is reported in the picker, never as "No videos linked to an athlete yet"', async () => {
    const base = mockFetch([]);
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/api/pilot/video/list')) {
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }
      return base(input);
    }) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);
    await screen.findByText('No publications yet.');
    fireEvent.click(screen.getByRole('button', { name: '+ New Publication' }));

    expect(await screen.findByTestId('videos-unreadable')).toBeTruthy();
    expect(screen.queryByText(/No videos linked to an athlete yet/)).toBeNull();
  });

  test('a reload that never comes back after a create is reported as unreadable, not as a failed create', async () => {
    let created = false;
    const base = mockFetch([]);
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/pilot/video/list')) {
        return {
          ok: true,
          json: async () => ({ items: [{ video_session_id: 'vid-1', title: 'Pads', athlete_id: 'ath-1', status: 'ready' }] }),
        } as Response;
      }
      if (url.includes('/publications/create') && init?.method === 'POST') {
        created = true;
        return { ok: true, json: async () => ({ ok: true }) } as Response;
      }
      if (url.includes('/publications/create') && created) {
        throw new TypeError('Failed to fetch');
      }
      return base(input);
    }) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);
    await screen.findByText('No publications yet.');
    fireEvent.click(screen.getByRole('button', { name: '+ New Publication' }));
    fireEvent.change(await screen.findByDisplayValue('-- Choose Video --'), { target: { value: 'vid-1' } });
    fireEvent.change(screen.getByPlaceholderText('Publication title...'), { target: { value: 'Pads' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Publication' }));

    await screen.findByText(/Your publications could not be read/);
    expect(screen.queryByText('No publications yet.')).toBeNull();
    expect(screen.queryByText(/Failed to create publication/)).toBeNull();
  });
});

// REREAD-1 (20I-F3): the open page reads again when the screen comes back into view, so a consent
// an adult withdrew after it loaded stops reading "published".
describe('re-reads on return (REREAD-1)', () => {
  async function comeBack() {
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }

  test('a publication retracted after the adult withdrew consent no longer says it is published', async () => {
    let items = [publication({ status: 'published', compliance_check_status: 'passed' })];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' }) } as Response;
      }
      if (url.includes('/publications/create')) return { ok: true, json: async () => ({ items }) } as Response;
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);
    await waitFor(() => expect(screen.queryByText(/Retracted from distribution/)).toBeNull());
    expect(screen.queryAllByText(/published/i).length).toBeGreaterThan(0);

    items = [publication({ status: 'retracted', compliance_check_status: 'passed' })];
    await comeBack();
    expect(await screen.findByText(/Retracted from distribution/)).toBeTruthy();
  });

  test("a write's failure words are not wiped when the screen comes back and the re-read succeeds", async () => {
    global.fetch = mockFetch(
      [publication()],
      () => ({ ok: false, status: 400, json: async () => ({ error: 'Not cleared to publish yet.' }) }) as Response,
    ) as unknown as typeof fetch;
    render(<CoachVideoPublicationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Not cleared to publish yet.')).toBeTruthy();
    await comeBack();
    expect(screen.getByText('Not cleared to publish yet.')).toBeTruthy();
  });

  test('a list that cannot be read on return says so, and never says nothing is published', async () => {
    let fail = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' }) } as Response;
      }
      if (url.includes('/publications/create')) {
        return fail ? ({ ok: false, status: 500, json: async () => ({}) } as Response) : ({ ok: true, json: async () => ({ items: [publication()] }) } as Response);
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<CoachVideoPublicationsPage />);
    await screen.findByText('Jab mechanics');
    fail = true;
    await comeBack();
    expect(await screen.findByText(/Your publications could not be read/)).toBeTruthy();
    expect(screen.getByText('Publications (unavailable)')).toBeTruthy();
    expect(screen.queryByText(/No publications yet/)).toBeNull();
  });
});

// VIDPRIV-1 10E-F1: a Private Archive never goes on the research library, so
// the page never offers to put it there, and never says it is there.
test('a cleared Private Archive offers no Publish and says it stays off the research library', async () => {
  global.fetch = mockFetch([publication({ publication_type: 'private_archive' })]) as unknown as typeof fetch;

  render(<CoachVideoPublicationsPage />);

  await screen.findByText('A Private Archive. It stays off the research library, so there is nothing to publish.');
  expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  expect(screen.queryByText('Compliance checks passed. Ready for you to publish.')).toBeNull();
});

test('a Private Archive published before the fix does not claim to be on the research library', async () => {
  global.fetch = mockFetch([publication({ publication_type: 'private_archive', status: 'published' })]) as unknown as typeof fetch;

  render(<CoachVideoPublicationsPage />);

  await screen.findByText('A Private Archive. It stays off the research library, so there is nothing to publish.');
  expect(screen.queryByText('Published to the research library.')).toBeNull();
});
