/**
 * @jest-environment jsdom
 */

/**
 * WHAT THE DENY PATH ASKS FOR.
 *
 * A role outside SHADOW_CHAT_ROLES gets a static refusal here rather than a
 * composer that can only 403 — that part was already right. What was not: the
 * page went on fetching /api/pilot/shadow/capabilities and listing the
 * session's saved SHADOW conversations, both gated only on the auth check
 * having finished. So a board member — a role whose room DNA lists "Ask SHADOW
 * chat" first under FORBIDDEN — was sent crossOrganizationRead,
 * canAccessProtectedHealthInformation, canReviewChatSafetyTelemetry,
 * canExportConversationHistory and the tier in `mode`, on requests this page
 * made on their behalf while showing them a refusal.
 *
 * Nothing rendered any of it. That is exactly why this is a test about which
 * REQUESTS are made, not about what is on the screen.
 */

import '@testing-library/jest-dom';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import ShadowChatPage from './page';
import { listOwnedShadowSessions, ShadowSessionsRequestError } from '@/client/shadowSessions';
import { clearRoleSession } from '@/components/roleSession';
import { leaveForLogin, SIGN_OUT_WORDS } from '@/src/lib/signOut';

const replace = jest.fn();
/* ONE router object and ONE search-params object for the life of the file. The
   page's auth effect depends on [router]: a mock that builds a fresh object per
   render re-runs it on every render, which re-checks the session forever and
   makes the test hang with nothing wrong with the page. */
const router = { replace, push: jest.fn() };
const mockEntry: Record<string, string> = {};
const searchParams = { get: (key: string) => mockEntry[key] ?? null };

jest.mock('next/navigation', () => ({
  useRouter: () => router,
  useSearchParams: () => searchParams,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

jest.mock('@/components/roleSession', () => ({
  readRoleSession: () => ({ role: 'board', expiresAt: 8.64e15 }),
  clearRoleSession: jest.fn(),
}));

/* The shared sign-out runs for real (src/lib/signOut.ts); only the full
   document load at the end is replaced, which jsdom cannot perform. */
jest.mock('@/src/lib/signOut', () => ({
  ...jest.requireActual('@/src/lib/signOut'),
  leaveForLogin: jest.fn(),
}));

jest.mock('@/client/shadowSessions', () => {
  const actual = jest.requireActual('@/client/shadowSessions');
  return { ...actual, listOwnedShadowSessions: jest.fn() };
});

const mockListSessions = listOwnedShadowSessions as jest.MockedFunction<typeof listOwnedShadowSessions>;

const originalFetch = global.fetch;

/** Every URL the page asked for, in order. */
function requestedUrls(fetchMock: jest.Mock): string[] {
  return fetchMock.mock.calls.map((call) => String(call[0]));
}

function mockServerSaying(role: string) {
  const fetchMock = jest.fn(async (url: string) => {
    if (String(url).includes('/api/pilot/auth/session')) {
      return { ok: true, json: async () => ({ authenticated: true, role }) };
    }
    if (String(url).includes('/api/pilot/shadow/capabilities')) {
      return {
        ok: true,
        json: async () => ({
          success: true,
          capabilities: { allowedSessionTypes: ['quick_round'], mode: 'scoped' },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockEntry)) delete mockEntry[key];
  mockListSessions.mockResolvedValue([]);
  // jsdom implements no scrollIntoView, and the message list scrolls itself on
  // every render of the allowed surface.
  Element.prototype.scrollIntoView = jest.fn();
});

afterEach(() => {
  global.fetch = originalFetch;
});

describe('a role SHADOW chat refuses', () => {
  test('is shown the refusal', async () => {
    mockServerSaying('board');

    await act(async () => { render(<ShadowChatPage />); });

    expect(screen.getByText(/cannot use SHADOW chat/i)).toBeTruthy();
  });

  test('is never sent the capability names or the tier', async () => {
    const fetchMock = mockServerSaying('board');

    await act(async () => { render(<ShadowChatPage />); });

    expect(requestedUrls(fetchMock).some((url) => url.includes('/shadow/capabilities'))).toBe(false);
  });

  test('has no saved conversations listed on its behalf', async () => {
    mockServerSaying('board');

    await act(async () => { render(<ShadowChatPage />); });

    expect(mockListSessions).not.toHaveBeenCalled();
  });

  test('is not signed out for it — the refusal is not a session death', async () => {
    mockServerSaying('board');

    await act(async () => { render(<ShadowChatPage />); });

    expect(replace).not.toHaveBeenCalled();
  });
});

/* The other half. Guarding the deny path must not have taken the surface away
   from the roles it belongs to: without these, deleting both fetches entirely
   would pass every test above. */
/* 10F-F10 (REVIEW-3P; SHADOWFIX-1 PR a). The refusal screen's Logout left for
   /login and cleared the role cache in a `finally`, whatever the server said,
   so on a shared tablet a sign-out that did not end the session looked done
   and /login sent the next person straight back in. It now waits for the
   shared sign-out's answer (src/lib/signOut.ts), as the session bar does. */
describe('Logout on the refusal screen', () => {
  type LogoutAnswer = { status: number } | 'dropped';

  function serverAnswering(...answers: LogoutAnswer[]) {
    const fetchMock = mockServerSaying('board');
    const roleAnswers = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('/api/pilot/auth/logout')) {
        const answer = answers.shift() ?? { status: 200 };
        if (answer === 'dropped') throw new TypeError('Failed to fetch');
        return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, json: async () => ({}) };
      }
      return roleAnswers(url);
    });
    return fetchMock;
  }

  const logoutCalls = (fetchMock: jest.Mock) => requestedUrls(fetchMock).filter((url) => url.includes('/auth/logout')).length;

  async function pressLogout() {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Logout' })); });
  }

  function expectStillHere() {
    expect(leaveForLogin).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalledWith('/login');
    expect(clearRoleSession).not.toHaveBeenCalled();
  }

  test('a refused sign-out (500) stays, keeps the session cache and says it did not sign out', async () => {
    const fetchMock = serverAnswering({ status: 500 });
    await act(async () => { render(<ShadowChatPage />); });
    await pressLogout();

    expect(logoutCalls(fetchMock)).toBe(1);
    expectStillHere();
    expect(screen.getByRole('alert')).toHaveTextContent(SIGN_OUT_WORDS.refused);
  });

  test.each<[string, LogoutAnswer]>([
    ['a dropped connection', 'dropped'],
    ['a gateway 502', { status: 502 }],
  ])('%s stays and says the sign-out could not be confirmed', async (_kind, answer) => {
    serverAnswering(answer);
    await act(async () => { render(<ShadowChatPage />); });
    await pressLogout();

    expectStillHere();
    expect(screen.getByRole('alert')).toHaveTextContent(SIGN_OUT_WORDS.unanswered);
  });

  test('Logout can be pressed again, and an ended session clears the cache and leaves by a full load', async () => {
    const fetchMock = serverAnswering({ status: 500 }, { status: 200 });
    await act(async () => { render(<ShadowChatPage />); });
    await pressLogout();
    expectStillHere();

    await pressLogout();
    expect(logoutCalls(fetchMock)).toBe(2);
    expect(clearRoleSession).toHaveBeenCalledTimes(1);
    expect(leaveForLogin).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalledWith('/login');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a 401 counts as signed out: no session was left to end', async () => {
    serverAnswering({ status: 401 });
    await act(async () => { render(<ShadowChatPage />); });
    await pressLogout();

    expect(clearRoleSession).toHaveBeenCalledTimes(1);
    expect(leaveForLogin).toHaveBeenCalledTimes(1);
  });
});

describe('a role SHADOW chat admits', () => {
  test('still asks what it is allowed to do', async () => {
    const fetchMock = mockServerSaying('coach');

    await act(async () => { render(<ShadowChatPage />); });

    expect(requestedUrls(fetchMock).some((url) => url.includes('/shadow/capabilities'))).toBe(true);
  });

  test('still gets its saved conversations listed', async () => {
    mockServerSaying('coach');

    await act(async () => { render(<ShadowChatPage />); });

    expect(mockListSessions).toHaveBeenCalled();
  });
});

/* #991 class (Lane 14 batch 8, C7). A failed saved-sessions read set only
   sessionNotice, and "New chat" clears that notice -- leaving "No saved
   sessions yet." alone over a list that was never read. */
describe('a saved-sessions read that failed', () => {
  test('never says there are no saved sessions, even after New chat clears the notice', async () => {
    mockServerSaying('coach');
    mockListSessions.mockRejectedValue(new ShadowSessionsRequestError(503, 'unavailable'));

    await act(async () => { render(<ShadowChatPage />); });

    expect(screen.getByText(/Saved sessions are temporarily unavailable/)).toBeTruthy();
    expect(screen.queryByText('No saved sessions yet.')).toBeNull();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /New chat/ })); });

    expect(screen.queryByText(/Saved sessions are temporarily unavailable/)).toBeNull();
    expect(screen.queryByText('No saved sessions yet.')).toBeNull();
    expect(screen.getByText('Saved sessions could not be loaded.')).toBeTruthy();
  });

  test('a read that answered empty still says there are none yet', async () => {
    mockServerSaying('coach');
    mockListSessions.mockResolvedValue([]);

    await act(async () => { render(<ShadowChatPage />); });

    expect(screen.getByText('No saved sessions yet.')).toBeTruthy();
  });
});

/* F-053. An athlete read "Scoped role-aware SHADOW conversation", "Authority
   Boundary" and "Context: athlete workspace /athlete/dashboard" above a
   question about their jab. That is staff wording; the athlete and the parent
   get one plain sentence and staff keep theirs. */
describe('what sits at the top of the room', () => {
  const PLAIN = 'Ask a question about your training: SHADOW explains, and your coach makes the call.';

  test.each(['athlete', 'parent'])('a %s reads one plain sentence, not the system wording', async (role) => {
    mockEntry.context = 'athlete workspace /athlete/dashboard';
    mockServerSaying(role);

    await act(async () => { render(<ShadowChatPage />); });

    // Once under the heading; the first bubble is only the invitation.
    expect(screen.getAllByText(PLAIN)).toHaveLength(1);
    expect(screen.getByText('What would you like to ask?')).toBeTruthy();
    expect(screen.queryByText(/Scoped role-aware/)).toBeNull();
    expect(screen.queryByText('Authority Boundary')).toBeNull();
    expect(screen.queryByText(/Context:/)).toBeNull();
    expect(screen.queryByText(/SCOUT ONLINE/)).toBeNull();
    expect(screen.queryByText(/Role-scoped view/)).toBeNull();
  });

  test('a coach keeps the staff header', async () => {
    mockEntry.context = 'coach floor';
    mockServerSaying('coach');

    await act(async () => { render(<ShadowChatPage />); });

    expect(screen.getByText('Scoped role-aware SHADOW conversation.')).toBeTruthy();
    expect(screen.getByText('Authority Boundary')).toBeTruthy();
    expect(screen.getByText(/Context: coach floor/)).toBeTruthy();
    expect(screen.queryByText(PLAIN)).toBeNull();
    // AS-13 CS-16a/b: the welcome opens with the page heading, no role code,
    // and the weak-evidence line names the two pages by their door names
    // (as text: page.dna.test.tsx keeps doors off this page).
    expect(document.body.textContent).toMatch(/SHADOW\. Role-scoped view\./);
    expect(document.body.textContent).not.toMatch(/SCOUT ONLINE/);
    expect(document.body.textContent).toContain('Use The Library and Research Inbox.');
    expect(document.body.textContent).not.toMatch(/Research Intake/);
  });
});

/* F-122 / F-118 (LIVE-AUDIT 2026-10-17): the staff header read
   "ROLE: PLATFORM_OWNER" and a saved session was dated 10/12/2026. */
describe('the staff header and the saved-session list speak in words', () => {
  test('names the role in plain words, never the raw role', async () => {
    mockServerSaying('platform_owner');

    await act(async () => { render(<ShadowChatPage />); });

    expect(screen.getByText(/Role: PLATFORM OWNER/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/platform_owner/i);
  });

  test('dates a saved session in words, in gym time', async () => {
    mockServerSaying('coach');
    mockListSessions.mockResolvedValue([
      {
        conversationId: 'c-1',
        title: 'Footwork questions',
        athleteId: null,
        sessionType: 'quick_round',
        createdAt: '2026-10-12T15:00:00.000Z',
        updatedAt: '2026-10-12T15:00:00.000Z',
      },
    ]);

    await act(async () => { render(<ShadowChatPage />); });

    expect(await screen.findByText(/Oct 12, 2026/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\d{1,2}\/\d{1,2}\/\d{4}/);
  });
});

/* SHADOW-1 17E-F6. "Quick answer" sent no tier, so the classifier still moved
   a complex question up to Heavy Bag. With the choice on screen, Quick is now
   an explicit quick_round, which the classifier honours; with no choice on
   screen (athletes, parents) the request carries no tier, as before. */
describe('the Quick answer / Full session choice', () => {
  function chatServer(role: string, allowedSessionTypes: string[]) {
    const fetchMock = jest.fn(async (url: string) => {
      const target = String(url);
      if (target.includes('/api/pilot/auth/session')) {
        return { ok: true, json: async () => ({ authenticated: true, role }) };
      }
      if (target.includes('/api/pilot/shadow/capabilities')) {
        return { ok: true, json: async () => ({ success: true, capabilities: { allowedSessionTypes, mode: 'scoped' } }) };
      }
      if (target.includes('/api/pilot/shadow/chat')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            state: 'ok',
            response: 'Answer text.',
            messageId: '11111111-2222-4333-8444-555555555555',
            conversationId: 'conv-1',
            tier: 'quick_round',
            evidenceTier: 'EMERGING',
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  async function ask(fetchMock: jest.Mock, choose?: 'Quick answer' | 'Full session') {
    await act(async () => { render(<ShadowChatPage />); });
    if (choose) fireEvent.click(await screen.findByRole('button', { name: choose }));
    fireEvent.change(await screen.findByLabelText('Your question'), {
      target: { value: 'Compare the trade-offs of three southpaw game plans over a twelve-week block.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask SHADOW' }));
    await screen.findByText('Answer text.');
    const chat = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/api/pilot/shadow/chat'));
    expect(chat).toHaveLength(1);
    return JSON.parse(String((chat[0][1] as RequestInit).body)) as Record<string, unknown>;
  }

  test('a coach who picks Quick answer sends an explicit quick_round', async () => {
    const body = await ask(chatServer('coach', ['quick_round', 'heavy_bag']), 'Quick answer');
    expect(body.tier).toBe('quick_round');
  });

  test('a coach who never touches the choice is on Quick, and sends quick_round too', async () => {
    const body = await ask(chatServer('coach', ['quick_round', 'heavy_bag']));
    expect(body.tier).toBe('quick_round');
  });

  test('a coach who picks Full session still sends heavy_bag', async () => {
    const body = await ask(chatServer('coach', ['quick_round', 'heavy_bag']), 'Full session');
    expect(body.tier).toBe('heavy_bag');
  });

  test('an athlete, shown no choice, sends no tier at all', async () => {
    const fetchMock = chatServer('athlete', ['quick_round']);
    const body = await ask(fetchMock);
    expect(screen.queryByRole('button', { name: 'Quick answer' })).toBeNull();
    expect('tier' in body).toBe(false);
  });
});
