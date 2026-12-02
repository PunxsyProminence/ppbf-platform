/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { render, screen, waitFor, within } from '@testing-library/react';

import CoachAdultPathwayPage from './page';
import { ADULT_PATHWAY_STAGES } from '@/src/shared/adultPathwayStages';

const gateRoles: string[][] = [];

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { readonly children: React.ReactNode; readonly allowedRoles: string[] }) => {
    gateRoles.push(allowedRoles);
    return <>{children}</>;
  },
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: React.ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

jest.mock('@/components/AdultPathwayPanel', () => {
  const actual = jest.requireActual('@/components/AdultPathwayPanel');
  return {
    ...actual,
    __esModule: true,
    default: ({ athleteId }: { athleteId: string }) => <div data-panel-for={athleteId} />,
  };
});

const ROSTER = [
  { athlete_id: 'ath-1', full_name: 'Ana Adult' },
  { athlete_id: 'ath-2', full_name: 'Not Mine' },
];

const STAGES = [
  { stage_key: 'Y1', segment: 'youth', ordinal: 1, name: 'Introduction / Movement & Coordination', ppbf_name: 'AURORA' },
  { stage_key: 'T1', segment: 'trunk', ordinal: 6, name: 'Foundation', ppbf_name: 'RADIX' },
  { stage_key: 'T2', segment: 'trunk', ordinal: 7, name: 'Competitive Amateur', ppbf_name: 'SURGENS' },
  { stage_key: 'AM1', segment: 'amateur', ordinal: 8, name: 'National Amateur', ppbf_name: 'EMINENS' },
  { stage_key: 'AM2', segment: 'amateur', ordinal: 9, name: 'International Amateur', ppbf_name: 'EXCELSIOR' },
  { stage_key: 'AM3', segment: 'amateur', ordinal: 10, name: 'Masters', ppbf_name: 'PERENNIS' },
  { stage_key: 'FT1', segment: 'recreational', ordinal: 17, name: 'Fitness', ppbf_name: null },
];

const batches: string[][] = [];

function mockFetch(opts: {
  rosterOk?: boolean;
  allowedOk?: boolean;
  roster?: typeof ROSTER;
  stagesOk?: boolean;
  stages?: typeof STAGES;
} = {}) {
  batches.length = 0;
  const roster = opts.roster ?? ROSTER;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/pilot/athletes/list')) {
      return { ok: opts.rosterOk ?? true, json: async () => ({ items: roster }) } as Response;
    }
    if (init?.method === 'GET') {
      expect(url.endsWith('/api/pilot/coach/adult-pathway')).toBe(true);
      return { ok: opts.stagesOk ?? true, json: async () => ({ ok: true, stages: opts.stages ?? STAGES }) } as Response;
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { action: string; athlete_ids: string[] };
    expect(body.action).toBe('accessible_athletes');
    batches.push(body.athlete_ids);
    // The server opens ath-1 and every 'mine-' athlete.
    const allowed = body.athlete_ids.filter((id) => id === 'ath-1' || id.startsWith('mine-'));
    return { ok: opts.allowedOk ?? true, json: async () => ({ athlete_ids: allowed }) } as Response;
  }) as unknown as typeof fetch;
}

beforeEach(() => mockFetch());

/** Renders and waits for the roster and stage fetches to settle, so no state update lands after the test. */
async function renderSettled() {
  const result = render(<CoachAdultPathwayPage />);
  await screen.findByText('Ana Adult');
  await waitFor(() => expect(result.container.querySelector('[data-pathway-ladder]')).not.toBeNull());
  return result;
}

describe('/coach/adult-pathway', () => {
  it('is headed Pathway, with no adults-only line and no time-range caveat (D1)', async () => {
    await renderSettled();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Pathway');
    expect(screen.queryByText(/written for adults/)).toBeNull();
    expect(screen.queryByText(/rough estimates/)).toBeNull();
  });

  it("shows the gym's stages by segment, PPBF name and English name", async () => {
    const { container } = await renderSettled();
    const ladder = container.querySelector('[data-pathway-ladder]') as HTMLElement;
    expect(within(ladder).getAllByRole('heading', { level: 3 }).map((h) => h.textContent))
      .toEqual(['Youth', 'Trunk', 'Amateur', 'Recreational']);
    expect(within(ladder).getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual([
      'AURORA — Introduction / Movement & Coordination', 'RADIX — Foundation', 'SURGENS — Competitive Amateur',
      'EMINENS — National Amateur', 'EXCELSIOR — International Amateur', 'PERENNIS — Masters', 'Fitness',
    ]);
  });

  it('lists the four goal sets under T1, T2, AM1 and AM2 only, as coach-confirmed checkpoints', async () => {
    const { container } = await renderSettled();
    const ladder = container.querySelector('[data-pathway-ladder]') as HTMLElement;
    expect(within(ladder).getAllByText('Checkpoints a coach confirms')).toHaveLength(4);
    const items = within(ladder).getAllByRole('heading', { level: 4 }).map((h) => h.closest('li') as HTMLElement);
    const [y1, t1, t2, am1, am2, am3, ft1] = items;
    ADULT_PATHWAY_STAGES.forEach((stage, i) => {
      const item = within([t1, t2, am1, am2][i]);
      for (const goal of stage.goals) expect(item.getByText(goal.text)).toBeInTheDocument();
    });
    for (const item of [y1, am3, ft1]) expect(within(item).queryByText('Checkpoints a coach confirms')).toBeNull();
  });

  it('says the stage list is not loaded, or could not be loaded, in words', async () => {
    mockFetch({ stages: [] });
    render(<CoachAdultPathwayPage />);
    expect(await screen.findByText("This gym's stage list is not loaded yet.")).toBeInTheDocument();
    mockFetch({ stagesOk: false });
    render(<CoachAdultPathwayPage />);
    expect(await screen.findByText('The stage list could not be loaded. Reload to try again.')).toBeInTheDocument();
    await screen.findAllByText('Ana Adult');
  });

  it('is gated to coaches and admins only', async () => {
    gateRoles.length = 0;
    await renderSettled();
    expect(gateRoles).toEqual([['coach', 'admin']]);
  });

  it('lists only the athletes the pathway route will open, each with a panel', async () => {
    const { container } = await renderSettled();
    expect(screen.getByText('Ana Adult')).toBeInTheDocument();
    expect(screen.queryByText('Not Mine')).toBeNull();
    expect(container.querySelector('[data-panel-for="ath-1"]')).not.toBeNull();
    expect(container.querySelector('[data-panel-for="ath-2"]')).toBeNull();
  });

  it.each([{ rosterOk: false }, { allowedOk: false }])('says a roster that failed to load failed, never "no athletes" (%o)', async (opts) => {
    mockFetch(opts);
    const { container } = render(<CoachAdultPathwayPage />);
    expect(await screen.findByText('Your roster could not be loaded. Reload to try again.')).toBeInTheDocument();
    expect(screen.queryByText('No athletes you can open.')).toBeNull();
    await waitFor(() => expect(container.querySelector('[data-pathway-ladder]')).not.toBeNull());
  });

  it('asks about a large gym in batches the route accepts', async () => {
    const big = Array.from({ length: 2300 }, (_, i) => ({ athlete_id: `mine-${i}`, full_name: `Athlete ${i}` }));
    mockFetch({ roster: big });
    const { container } = render(<CoachAdultPathwayPage />);
    await waitFor(() => expect(container.querySelector('[data-pathway-roster]')).not.toBeNull());
    expect(batches.map((b) => b.length)).toEqual([1000, 1000, 300]);
    expect(container.querySelectorAll('[data-panel-for]')).toHaveLength(2300);
  });
});
