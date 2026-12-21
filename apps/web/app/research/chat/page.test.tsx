/**
 * @jest-environment jsdom
 */

// The notes box answered every submission with a confirmation that the note
// had been captured and counted, and then dropped it. There is no notes table
// behind this panel and no write, so the confirmation has to say so.

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

import ResearchQAChatPage from './page';

// The Library is gated now (it was reachable signed-out). The note tests below
// are about the transcript, not the gate, so the shell is stubbed for them --
// the same stub /research/review's suite uses. The last test flips it off and
// runs the real shell, because a stubbed shell cannot prove a gate.
let mockBypassShell = true;

jest.mock('@/components/RoleStandaloneView', () => {
  const React = jest.requireActual('react');
  const actual = jest.requireActual('@/components/RoleStandaloneView');
  return {
    __esModule: true,
    default: (props: { readonly children: ReactNode }) =>
      mockBypassShell
        ? React.createElement('div', null, props.children)
        : React.createElement(actual.default, props),
  };
});

const mockReplace = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: React.ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const originalFetch = global.fetch;

beforeEach(() => {
  // jsdom implements no layout, so the transcript's auto-scroll has nothing to
  // call. The page depends on it existing, not on it doing anything.
  Element.prototype.scrollIntoView = jest.fn();
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ items: [] }) } as Response)) as unknown as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
  mockBypassShell = true;
  mockReplace.mockReset();
  jest.clearAllMocks();
});

async function renderPage() {
  await act(async () => {
    render(<ResearchQAChatPage />);
  });
}

test('a note is confirmed as session-local, not as stored', async () => {
  await renderPage();

  fireEvent.change(screen.getByPlaceholderText('Write your findings...'), {
    target: { value: 'Southpaw drill worked better after the footwork block.' },
  });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add Note To Transcript' }));
  });

  expect(screen.getByText(/stays in this browser session only/i)).toBeTruthy();
  expect(screen.getByText(/It is not stored anywhere/i)).toBeTruthy();
  expect(screen.queryByText(/Research note captured/i)).toBeNull();
  expect(screen.queryByText(/characters logged/i)).toBeNull();
});

test('the note itself is kept in the transcript it claims to live in', async () => {
  await renderPage();

  fireEvent.change(screen.getByPlaceholderText('Write your findings...'), {
    target: { value: 'Southpaw drill worked better after the footwork block.' },
  });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add Note To Transcript' }));
  });

  expect(screen.getByText(/Note: Southpaw drill worked better after the footwork block\./)).toBeTruthy();
  expect((screen.getByPlaceholderText('Write your findings...') as HTMLTextAreaElement).value).toBe('');
});

test('an empty note produces no confirmation at all', async () => {
  await renderPage();

  fireEvent.change(screen.getByPlaceholderText('Write your findings...'), { target: { value: '   ' } });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add Note To Transcript' }));
  });

  expect(screen.queryByText(/stays in this browser session only/i)).toBeNull();
});

// Release 11 walk-through: a signed-in parent saw a "SHADOW (Admin)" link in
// the Library's navigation. /admin/shadow is for administrators and the
// platform owner, so anyone else was offered a door that bounces them.
describe('the SHADOW Admin Console link', () => {
  afterEach(() => {
    act(() => clearRoleSession());
  });

  test.each(['parent', 'athlete', 'coach', 'volunteer', 'staff'] as const)('is not offered to a %s', async (role) => {
    createPersistentRoleSession(role);
    await renderPage();

    expect(screen.queryByRole('link', { name: 'SHADOW Admin Console' })).toBeNull();
    // The rest of the navigation is untouched (Evidence Review has its own
    // door check, below).
    expect(screen.getByRole('link', { name: 'Research Inbox' })).toBeTruthy();
  });

  test('is not offered before the session is known', async () => {
    clearRoleSession();
    await renderPage();

    expect(screen.queryByRole('link', { name: 'SHADOW Admin Console' })).toBeNull();
  });

  test.each(['admin', 'platform_owner'] as const)('is still offered to a %s', async (role) => {
    createPersistentRoleSession(role);
    await renderPage();

    expect(screen.getByRole('link', { name: 'SHADOW Admin Console' }).getAttribute('href')).toBe('/admin/shadow');
  });
});

// Lane AS4-4D4E (app scrub BOA-09): /evidence admits administrators and the
// platform owner only, so its link is offered by its door, as SHADOW (Admin)
// is above. Display only: /evidence keeps its own gate.
describe('the Evidence Review link', () => {
  afterEach(() => {
    act(() => clearRoleSession());
  });

  test.each(['parent', 'athlete', 'coach', 'volunteer', 'staff'] as const)('is not offered to a %s', async (role) => {
    createPersistentRoleSession(role);
    await renderPage();

    expect(screen.queryByRole('link', { name: 'Evidence Review Queue' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Research Inbox' })).toBeTruthy();
  });

  test('is not offered before the session is known', async () => {
    clearRoleSession();
    await renderPage();

    expect(screen.queryByRole('link', { name: 'Evidence Review Queue' })).toBeNull();
  });

  test.each(['admin', 'platform_owner'] as const)('is offered to a %s', async (role) => {
    createPersistentRoleSession(role);
    await renderPage();

    expect(screen.getByRole('link', { name: 'Evidence Review Queue' }).getAttribute('href')).toBe('/evidence');
  });
});

// The guard. /research/chat shipped with no gate: an unauthenticated visitor
// got the whole Library surface -- transcript, ask box and note box -- even
// though library/claims answers 401. A chat surface rendering to an anonymous
// visitor is worse than an inert shell, so this is pinned here too.
test('an unauthenticated visitor gets no Library surface, only the bounce', async () => {
  mockBypassShell = false;

  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/pilot/auth/session')) {
      return { ok: false, status: 401, json: async () => ({ authenticated: false }) } as Response;
    }
    return { ok: false, status: 401, json: async () => ({}) } as Response;
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<ResearchQAChatPage />);
  });

  expect(screen.queryByRole('heading', { name: 'The Library' })).toBeNull();
  expect(screen.queryByPlaceholderText('Write your findings...')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Add Note To Transcript' })).toBeNull();
  expect(screen.queryByRole('log')).toBeNull();

  expect(screen.getByText('Checking access')).toBeTruthy();
  expect(mockReplace).toHaveBeenCalledWith('/login');
});

// U2 finished (OD-2026-12-20-004 D24, label only): a Library answer's sources say who each study was about and
// whether a reviewer confirmed it fits our athletes, in the same words as the SHADOW answer screen.
test('each source under a Library answer shows its population label; a source sent without labels shows none', async () => {
  global.fetch = jest.fn(async (url: string) => {
    if (String(url).includes('/api/pilot/shadow/library/claims')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          claim: {
            answer: 'Library answer.',
            status: 'supported',
            confidence: 78,
            evidence: [
              { source_title: 'Teen Footwork Study', document_name: 'Paper', authority_tier: 2, text_content: 'Pivot off the lead foot.', study_population: 'adolescents', population_applicability: 'does_not_apply' },
              { source_title: 'Older Server Source', document_name: 'Chapter 1', authority_tier: 3, text_content: 'Keep the guard up.' },
            ],
            researchRequirementId: null,
          },
        }),
      } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;
  await renderPage();

  fireEvent.change(screen.getByPlaceholderText(/Ask the Library/), { target: { value: 'How do I pivot?' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
  });

  const teen = (await screen.findByText(/Teen Footwork Study/)).closest('li') as HTMLElement;
  expect(teen.textContent).toContain('The study was done on adolescents.');
  expect(teen.textContent).toContain('A reviewer found it does not fit our athletes.');
  const older = screen.getByText(/Older Server Source/).closest('li') as HTMLElement;
  expect(older.textContent).not.toMatch(/The study was done|fits our athletes|Who the study was done on/);
});
