/**
 * @jest-environment jsdom
 */

// Intervention comparison (CAP-G-016, lane ICOMP-1). What these pin: the
// panel reads the lineage from the protocols GET and the runs from the review
// GET; each field is marked changed or same in words; each side lists only
// the runs started under its own version, with the coach's recorded result;
// a side with no run this coach can open says so in a plain line (not an
// error); nothing is counted, ranked or scored; the panel sends no write;
// and the protocols page keeps its RoleSessionGate as it was.

import { act, fireEvent, render, screen, within } from '@testing-library/react';

import InterventionComparePanel from './InterventionComparePanel';
import InterventionProtocolsPage from '@/app/coach/intervention-protocols/page';

const gateRoles: unknown[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: React.ReactNode; allowedRoles: unknown }) => {
    gateRoles.push(allowedRoles);
    return <>{children}</>;
  },
}));

const V1 = {
  protocol_id: 'p-1',
  lineage_id: 'p-1',
  version: 1,
  athlete_name: 'Jordan P.',
  title: 'Jab return',
  target_problem: 'jab stays out',
  hypothesis: 'it is a habit',
  intervention_description: 'cue on every jab',
  intended_task_context: '',
  intended_exposure: { rounds: 6 },
  expected_outcome: 'jab returns unprompted',
  contradicting_evidence: '',
  alternative_explanations: '',
  evaluation_plan: '',
  status: 'superseded',
  supersedes_protocol_id: null as string | null,
  created_at: '2026-11-01T15:00:00.000Z',
};

const V2 = {
  ...V1,
  protocol_id: 'p-2',
  version: 2,
  hypothesis: 'it is a timing problem',
  intended_exposure: { rounds: 6, cue_exposures: 40 },
  // Trailing space only: the screen shows the same words, so it reads "same".
  expected_outcome: 'jab returns unprompted  ',
  supersedes_protocol_id: 'p-1',
  status: 'active',
  created_at: '2026-11-20T15:00:00.000Z',
};

const run = (
  executionId: string,
  protocolId: string,
  review: Record<string, string> | null,
  evidence: Array<{ link_id: string; evidence_role: string; status: string }> = [],
) => ({
  execution: {
    execution_id: executionId,
    athlete_id: 'ath-1',
    athlete_name: 'Jordan P.',
    protocol_id: protocolId,
    status: 'completed',
    planned_exposure: { rounds: 6 },
    actual_exposure: { rounds: 5 },
    adherence: 'under_delivered',
    deviations: '',
    stop_change_reason: '',
    created_at: '2026-11-05T15:00:00.000Z',
  },
  evidence,
  review,
  review_history: [],
});

const RUNS = [
  run('x-1', 'p-1', {
    performance_result: 'unchanged',
    performance_notes: 'jab still out late',
    hypothesis_result: 'contradicted',
    learning_signal: 'prior_belief_weakened',
    learning_notes: '',
  }, [
    { link_id: 'l-1', evidence_role: 'adverse_response', status: 'active' },
    { link_id: 'l-2', evidence_role: 'baseline', status: 'removed' },
  ]),
  run('x-2', 'p-1', null),
  // A run under another protocol: the review GET answers it, the panel leaves it out.
  run('x-other', 'p-elsewhere', {
    performance_result: 'improved',
    performance_notes: 'belongs to another protocol',
    hypothesis_result: 'supported',
    learning_signal: 'prior_belief_strengthened',
    learning_notes: '',
  }),
];

function mockFetch(calls: Array<{ url: string; method: string }>, runs = RUNS) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url.includes('/intervention-protocols?lineage_id=')) {
      return { ok: true, json: async () => ({ items: [V1, V2] }) } as Response;
    }
    if (url.includes('/intervention-protocols')) {
      return { ok: true, json: async () => ({ items: [V2] }) } as Response;
    }
    if (url.includes('/intervention-review')) {
      return { ok: true, json: async () => ({ items: runs }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  jest.restoreAllMocks();
  gateRoles.length = 0;
});

const behaviourName = (key: string | null | undefined) => (key ? `name of ${key}` : 'not named');

async function renderPanel(calls: Array<{ url: string; method: string }>, runs = RUNS) {
  global.fetch = mockFetch(calls, runs);
  await act(async () => {
    render(<InterventionComparePanel lineageId="p-1" behaviourName={behaviourName} onClose={() => undefined} />);
  });
  await screen.findByText('What changed');
}

test('the previous version is on the left, the newest on the right, and each field says changed or same', async () => {
  const calls: Array<{ url: string; method: string }> = [];
  await renderPanel(calls);

  expect((screen.getByLabelText('Left side') as HTMLSelectElement).value).toBe('p-1');
  expect((screen.getByLabelText('Right side') as HTMLSelectElement).value).toBe('p-2');

  const hypothesis = screen.getByText('Hypothesis', { selector: 'dt' });
  expect(within(hypothesis).getByText('changed')).toBeTruthy();
  expect(screen.getByText('it is a habit')).toBeTruthy();
  expect(screen.getByText('it is a timing problem')).toBeTruthy();
  expect(within(screen.getByText('Title', { selector: 'dt' })).getByText('same')).toBeTruthy();
  // An exposure dimension only one side has is "not set" on the other, never zero.
  expect(screen.getByText('not set')).toBeTruthy();

  expect(calls.map((call) => call.url)).toEqual(expect.arrayContaining([
    expect.stringContaining('/api/pilot/coach/intervention-protocols?lineage_id=p-1'),
    expect.stringContaining('/api/pilot/coach/intervention-review'),
  ]));
  // Read-only: the panel sends no write.
  expect(calls.every((call) => call.method === 'GET')).toBe(true);
});

test('each side lists only the runs started under its version, with the result the coach recorded', async () => {
  await renderPanel([]);

  const left = document.querySelector('[data-side="left"]') as HTMLElement;
  const right = document.querySelector('[data-side="right"]') as HTMLElement;
  expect(within(left).getByText(/jab still out late/)).toBeTruthy();
  expect(within(left).getByText(/Not yet reviewed by a human\./)).toBeTruthy();
  expect(within(left).getAllByRole('listitem')).toHaveLength(2);
  // A run under another protocol shows on neither side.
  expect(screen.queryByText(/belongs to another protocol/)).toBeNull();
  // A side with no run this coach can open says so in a plain line, not an error.
  expect(within(right).getByText('No recorded runs of this version that you can open.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a side whose runs were all filtered out by the review GET says so, and is not an error', async () => {
  await renderPanel([], []);

  for (const side of ['left', 'right']) {
    const element = document.querySelector(`[data-side="${side}"]`) as HTMLElement;
    expect(within(element).getByText('No recorded runs of this version that you can open.')).toBeTruthy();
  }
  expect(screen.queryByRole('alert')).toBeNull();
});

test('nothing is counted, ranked, scored or picked', async () => {
  await renderPanel([]);

  const text = document.body.textContent ?? '';
  expect(text).not.toMatch(/\b(better|best|worse|worst|winner|wins|rank(ed|ing)?|scored?|scores|total|tally)\b/i);
  expect(text).not.toMatch(/%/);
  expect(text).not.toMatch(/\b\d+\s+(runs?|executions?|improved|unchanged|declined|reviewed)\b/i);
});

test('picking another version changes the side it is picked for', async () => {
  await renderPanel([]);

  await act(async () => {
    fireEvent.change(screen.getByLabelText('Right side'), { target: { value: 'p-1' } });
  });

  expect(within(screen.getByText('Hypothesis', { selector: 'dt' })).getByText('same')).toBeTruthy();
  const right = document.querySelector('[data-side="right"]') as HTMLElement;
  expect(within(right).getByText(/jab still out late/)).toBeTruthy();
});

describe('on the protocols page', () => {
  test('Compare versions opens the panel on that lineage, and the page gate is unchanged', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    global.fetch = mockFetch(calls);

    await act(async () => {
      render(<InterventionProtocolsPage />);
    });
    await screen.findByText('Jab return');

    expect(gateRoles.length).toBeGreaterThan(0);
    expect(gateRoles.every((roles) => JSON.stringify(roles) === JSON.stringify(['coach', 'admin']))).toBe(true);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Compare versions' }));
    });
    expect(await screen.findByText('What changed')).toBeTruthy();
    expect(calls.some((call) => call.url.includes('lineage_id=p-1'))).toBe(true);
    // Open, the button gives way to the panel's own Close.
    expect(screen.queryByRole('button', { name: 'Compare versions' })).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    });
    expect(screen.queryByText('What changed')).toBeNull();
  });

  test('a protocol with one version offers no Compare versions', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/intervention-protocols')) {
        return { ok: true, json: async () => ({ items: [{ ...V1, status: 'active' }] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<InterventionProtocolsPage />);
    });
    await screen.findByText('Jab return');
    expect(screen.queryByRole('button', { name: 'Compare versions' })).toBeNull();
  });
});

test('a run shows the roles of its evidence still linked, adverse ones included, beside its result', async () => {
  await renderPanel([]);

  const left = document.querySelector('[data-side="left"]') as HTMLElement;
  const [reviewed, unreviewed] = within(left).getAllByRole('listitem');
  expect(within(reviewed).getByText('adverse response')).toBeTruthy();
  // A removed link is not listed as linked.
  expect(within(reviewed).queryByText('baseline')).toBeNull();
  expect(within(unreviewed).getByText(/Evidence linked:/).parentElement?.textContent).toMatch(/none\./);
});

test('spacing at the ends of a field is not a change', async () => {
  await renderPanel([]);

  expect(within(screen.getByText('Expected outcome', { selector: 'dt' })).getByText('same')).toBeTruthy();
});

test('the default left side follows supersedes, past a stray row between them', async () => {
  const stray = { ...V1, protocol_id: 'p-stray', version: 2, supersedes_protocol_id: 'p-1' };
  const head = { ...V2, version: 3, supersedes_protocol_id: 'p-1' };
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('lineage_id=')) return { ok: true, json: async () => ({ items: [V1, stray, head] }) } as Response;
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<InterventionComparePanel lineageId="p-1" behaviourName={behaviourName} onClose={() => undefined} />);
  });
  await screen.findByText('What changed');

  expect((screen.getByLabelText('Left side') as HTMLSelectElement).value).toBe('p-1');
  expect((screen.getByLabelText('Right side') as HTMLSelectElement).value).toBe('p-2');
});

test('the same version on both sides is said in words', async () => {
  await renderPanel([]);
  expect(screen.queryByText('Both sides show the same version.')).toBeNull();

  await act(async () => {
    fireEvent.change(screen.getByLabelText('Left side'), { target: { value: 'p-2' } });
  });
  expect(screen.getByText('Both sides show the same version.')).toBeTruthy();
});

test('the behaviour each version targets is shown in the gym\'s words, and said to be changed only when it is', async () => {
  const fetchFor = (left: string | null, right: string | null) => jest.fn(async (input: RequestInfo | URL) => ({
    ok: true,
    json: async () => ({
      items: String(input).includes('lineage_id=') ? [{ ...V1, behaviour_key: left }, { ...V2, behaviour_key: right }] : [],
    }),
  } as Response)) as unknown as typeof fetch;
  const mark = () => within(screen.getByText('Behaviour', { selector: 'dt' }));

  global.fetch = fetchFor(null, 'hands_drop');
  const view = render(<InterventionComparePanel lineageId="p-1" behaviourName={behaviourName} onClose={() => undefined} />);
  await screen.findByText('What changed');
  expect(mark().getByText('changed')).toBeTruthy();
  expect(screen.getByText('not named')).toBeTruthy();
  expect(screen.getByText('name of hands_drop')).toBeTruthy();
  view.unmount();

  global.fetch = fetchFor('hands_drop', 'hands_drop');
  render(<InterventionComparePanel lineageId="p-1" behaviourName={behaviourName} onClose={() => undefined} />);
  await screen.findByText('What changed');
  expect(mark().getByText('same')).toBeTruthy();
});
