/**
 * @jest-environment jsdom
 */

// RUNS-1 (REVIEW-3P 26C-F4): "A past run shows 'Plan version N' but nothing opens that version."
// A past run's version now opens in the plan panel, read only: the same GET any open plan uses,
// with no Start, Schedule, Edit, Mark reviewed or Retire. Opening a plan from the list still opens
// it with its actions. Pinned on the rendered DOM (jsdom).

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import CoachSessionScriptsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));
jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));
const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({ ...jest.requireActual('next/navigation'), useRouter: () => mockRouter }));
// The finished-sessions list stands in as one button that calls the prop the page passes it.
jest.mock('@/components/FinishedSessions', () => ({
  __esModule: true,
  default: ({ onOpenVersion, openVersionDisabled }: { onOpenVersion?: (scriptId: string, version: number) => void; openVersionDisabled?: boolean }) => (
    <button type="button" disabled={openVersionDisabled} onClick={() => onOpenVersion?.('scr-friday-v1', 1)}>finished list: open version 1</button>
  ),
}));

const HEAD = {
  script_id: 'scr-friday-v2',
  lineage_id: 'scr-friday-v1',
  version: 2,
  name: 'Friday sparring',
  discipline: 'boxing',
  theme: '',
  phase: 'sharpening',
  day_of_week: 'friday',
  total_minutes: 60,
  contact_structure: 'non_contact',
  authoring_state: 'in_use',
};
const V1 = { ...HEAD, script_id: 'scr-friday-v1', version: 1 };

const BLOCK = {
  block_id: 'blk-1',
  block_order: 1,
  start_offset_min: 0,
  end_offset_min: 10,
  block_label: 'Arrival and wraps',
  what_to_say: 'Wraps on, eyes up.',
  what_to_explain: '',
  what_to_watch: '',
  what_to_fix: '',
  block_kind: 'arrival',
  drill_id: null,
  scale_level: null,
  contact_level: 'none',
};

const DELIVERY = {
  run_id: 'run-1',
  script_id: 'scr-friday-v1',
  script_version: 1,
  delivered_on: '2026-08-10',
  run_state: 'completed',
  blocks_completed: null,
  athletes_present: null,
  reset_protocol_used: false,
  deviation_note: null,
  what_worked: null,
  what_did_not: null,
};

// Version 1's block reads differently, so the panel says which version it holds.
const detailOf = (script: typeof HEAD) => ({
  ...script,
  reset_protocol: '',
  coach_priorities: '',
  blocks: [script.version === 1 ? { ...BLOCK, block_label: 'Old arrival' } : BLOCK],
  renderings: [],
});
const json = (body: unknown) => ({ ok: true, json: async () => body }) as Response;

let reads: string[];
// A read of version 1 can be held open, to land after a later open (the review's late-answer case).
let holdV1: Promise<void> | null;
// The first history read can be held open, to land after a save took over the panel (fix 0).
let holdFirstHistory: Promise<void> | null;
let historyReads: number;
// The plan as served; a test can make it a draft so "Mark reviewed" is offered.
let headState: string;

beforeEach(() => {
  jest.clearAllMocks();
  reads = [];
  holdV1 = null;
  holdFirstHistory = null;
  historyReads = 0;
  headState = 'in_use';
  Element.prototype.scrollIntoView = function scrollIntoView() {} as typeof Element.prototype.scrollIntoView;
  window.history.replaceState({}, '', '/coach/session-scripts');
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'PATCH' && url === '/api/pilot/session-scripts') {
      // Mark reviewed: the stored plan comes back, reviewed.
      return json({ script: detailOf({ ...HEAD, authoring_state: 'reviewed' }) });
    }
    if (init?.method && init.method !== 'GET') throw new Error(`this suite writes nothing: ${init.method} ${url}`);
    reads.push(url);
    if (url.includes('/api/pilot/session-scripts/runs')) {
      if (url.includes('classes=today')) return json({ classes: [] });
      if (url.includes('script_id=')) {
        historyReads += 1;
        if (historyReads === 1 && holdFirstHistory) await holdFirstHistory;
        return json({ runs: [DELIVERY] });
      }
      return json({ run: null });
    }
    if (url.includes('script_id=scr-friday-v1')) {
      if (holdV1) await holdV1;
      return json({ script: detailOf(V1) });
    }
    if (url.includes('script_id=scr-friday-v2')) return json({ script: detailOf({ ...HEAD, authoring_state: headState }) });
    if (url.includes('/api/pilot/session-scripts')) return json({ scripts: [{ ...HEAD, authoring_state: headState }] });
    throw new Error(`Unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;
});

async function renderPage() {
  await act(async () => {
    render(<CoachSessionScriptsPage />);
  });
  await screen.findByRole('heading', { level: 3, name: 'Friday sparring' });
}

function planPanel(): HTMLElement {
  return screen.getByRole('heading', { level: 2, name: 'Friday sparring' }).closest('section') as HTMLElement;
}

const ACTIONS = [/Start live delivery/, /Schedule a class/, /Edit minutes and titles/, /Retire this plan/, /Mark reviewed/, /Bring this plan back/];

describe('a past run opens the plan version it ran, read only (26C-F4)', () => {
  test('from the finished sessions list: that version is read by its own id and shown with no actions', async () => {
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'finished list: open version 1' }));
    });
    await screen.findByRole('heading', { level: 2, name: 'Friday sparring' });
    expect(reads).toContain('/api/pilot/session-scripts?script_id=scr-friday-v1');
    const panel = planPanel();
    expect(within(panel).getByText('Version 1, as it was delivered. Read only: start, schedule or edit a plan from the list above.')).toBeInTheDocument();
    expect(within(panel).getByText('Old arrival', { exact: false })).toBeInTheDocument();
    for (const action of ACTIONS) expect(within(panel).queryByRole('button', { name: action })).toBeNull();
  });

  test("from the open plan's past deliveries: the version label is a button that opens it read only", async () => {
    await renderPage();
    const card = screen.getByRole('heading', { level: 3, name: 'Friday sparring' }).closest('article') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: /Open plan/ }));
    });
    await screen.findByRole('heading', { level: 2, name: 'Friday sparring' });
    // Opened from the list: the head, with its actions.
    expect(within(planPanel()).getByRole('button', { name: /Start live delivery/ })).toBeInTheDocument();
    expect(within(planPanel()).queryByText(/Read only/)).toBeNull();

    const open = await within(planPanel()).findByRole('button', { name: /^Open plan version 1, as delivered / });
    expect(open.textContent).toBe('Open plan version 1');
    await act(async () => {
      fireEvent.click(open);
    });
    await within(planPanel()).findByText(/^Version 1, as it was delivered/);
    expect(reads.filter((url) => url === '/api/pilot/session-scripts?script_id=scr-friday-v1')).toHaveLength(1);
    for (const action of ACTIONS) expect(within(planPanel()).queryByRole('button', { name: action })).toBeNull();

    // Opening from the list again brings the actions back.
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: /Open plan/ }));
    });
    expect(await within(planPanel()).findByRole('button', { name: /Start live delivery/ })).toBeInTheDocument();
    expect(within(planPanel()).queryByText(/Read only/)).toBeNull();
  });
});

describe('opening a past version never costs an edit or shows the wrong plan (RUNS-1 review)', () => {
  async function openHead() {
    const card = screen.getByRole('heading', { level: 3, name: 'Friday sparring' }).closest('article') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: /Open plan|Showing plan/ }));
    });
    await within(planPanel()).findByRole('button', { name: /Start live delivery/ });
  }

  test('while a plan is being edited, both version buttons are disabled', async () => {
    await renderPage();
    await openHead();
    await act(async () => {
      fireEvent.click(within(planPanel()).getByRole('button', { name: /Edit minutes and titles/ }));
    });
    expect(within(planPanel()).getByRole('button', { name: /^Open plan version 1/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'finished list: open version 1' })).toBeDisabled();
  });

  test('a slow past-version read that lands after the current plan was opened is dropped', async () => {
    await renderPage();
    let release: () => void = () => {};
    holdV1 = new Promise<void>((resolve) => { release = resolve; });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'finished list: open version 1' }));
    });
    await openHead();
    await act(async () => {
      release();
      await holdV1;
    });
    // Still the current plan, with its actions, and not marked as a past version.
    expect(within(planPanel()).getByText('Arrival and wraps', { exact: false })).toBeInTheDocument();
    expect(within(planPanel()).queryByText('Old arrival', { exact: false })).toBeNull();
    expect(within(planPanel()).getByRole('button', { name: /Start live delivery/ })).toBeInTheDocument();
    expect(within(planPanel()).queryByText(/Read only/)).toBeNull();
  });
});

// RUNS-1 PR b, fix 0 (Codex on #2647): a save, review or bring-back that takes over the panel while
// the plan's history is still being read must not leave "Past deliveries" loading for good.
describe('a takeover while the history is read still shows the history (fix 0)', () => {
  test('marking the plan reviewed while its first history read is in flight ends with the deliveries shown', async () => {
    headState = 'draft';
    let release: () => void = () => {};
    holdFirstHistory = new Promise<void>((resolve) => { release = resolve; });
    await renderPage();
    const card = screen.getByRole('heading', { level: 3, name: 'Friday sparring' }).closest('article') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: /Open plan/ }));
    });
    await within(planPanel()).findByRole('button', { name: /Mark reviewed/ });
    expect(within(planPanel()).getByText('Loading past deliveries...')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(within(planPanel()).getByRole('button', { name: /Mark reviewed/ }));
    });
    await within(planPanel()).findByText(/is marked coach reviewed/);
    await act(async () => {
      release();
      await holdFirstHistory;
    });

    expect(await within(planPanel()).findByRole('button', { name: /^Open plan version 1/ })).toBeInTheDocument();
    expect(within(planPanel()).queryByText('Loading past deliveries...')).toBeNull();
  });
});
