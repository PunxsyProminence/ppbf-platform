/**
 * @jest-environment jsdom
 */

// Today's floor page. What these pin: the day is labelled from what is
// actually there (stations = circuit, none = small groups) rather than
// assuming one shape; placing an athlete posts a session-scoped placement;
// and already-placed athletes are marked so a coach does not lose track of
// who is standing where.

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import FloorGroupsPage from './page';

/** Every sound asked for, in order. A sound goes with an answer that it went through, never with the tap. */
const mockSounds: string[] = [];
jest.mock('@/components/useGymSound', () => ({
  ...jest.requireActual('@/components/useGymSound'),
  playGymSound: (voice: string) => { mockSounds.push(voice); return true; },
}));
beforeEach(() => { mockSounds.length = 0; });

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const PLANS = [{ plan_id: 'p-1', plan_on: '2026-08-16', title: 'Tuesday night', rotation_minutes: 6, notes: '' }];

const SMALL_GROUPS = [
  { group_id: 'g-1', group_name: 'Beginners', station_name: null, focus: 'stance', rotation_order: null,
    members: [{ athlete_id: 'ath-1', athlete_name: 'Jordan P.' }] },
];

const CIRCUIT_GROUPS = [
  { group_id: 'g-bags', group_name: 'Group A', station_name: 'Bags', focus: '', rotation_order: 1, members: [] },
  { group_id: 'g-pads', group_name: 'Group B', station_name: 'Pads', focus: '', rotation_order: 2, members: [] },
];

function mockFetch(options: { groups: unknown[]; capture?: { posts: unknown[] } }) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      options.capture?.posts.push(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ item: { plan_id: 'p-new' }, groups: options.groups }) } as Response;
    }
    if (url.includes('plan_id=')) {
      return { ok: true, json: async () => ({ groups: options.groups }) } as Response;
    }
    if (url.includes('/floor-groups')) {
      return { ok: true, json: async () => ({ plans: PLANS }) } as Response;
    }
    if (url.includes('/athletes/list')) {
      return { ok: true, json: async () => ({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }, { athlete_id: 'ath-2', full_name: 'Casey S.' }] }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('a day with no stations reads as a small-group day, not a broken circuit', async () => {
  global.fetch = mockFetch({ groups: SMALL_GROUPS });

  await act(async () => {
    render(<FloorGroupsPage />);
  });
  await act(async () => {
    fireEvent.change(await screen.findByLabelText('Floor plan'), { target: { value: 'p-1' } });
  });

  expect(await screen.findByText('Small-group day (no stations)')).toBeTruthy();
  expect(screen.getByText('small group')).toBeTruthy();
  // The placed athlete appears in their group, and the picker marks them
  // as already standing somewhere.
  expect(screen.getAllByText(/Jordan P\./).length).toBeGreaterThan(1);
  expect(screen.getByRole('option', { name: /Jordan P\. \(placed\)/ })).toBeTruthy();
});

test('a day with stations reads as a circuit and shows rotation order', async () => {
  global.fetch = mockFetch({ groups: CIRCUIT_GROUPS });

  await act(async () => {
    render(<FloorGroupsPage />);
  });
  await act(async () => {
    fireEvent.change(await screen.findByLabelText('Floor plan'), { target: { value: 'p-1' } });
  });

  expect(await screen.findByText('Circuit day (stations set)')).toBeTruthy();
  expect(screen.getByText('1. Bags')).toBeTruthy();
  expect(screen.getByText('2. Pads')).toBeTruthy();
});

test('placing an athlete posts a session-scoped placement', async () => {
  const capture = { posts: [] as unknown[] };
  global.fetch = mockFetch({ groups: CIRCUIT_GROUPS, capture });

  await act(async () => {
    render(<FloorGroupsPage />);
  });
  await act(async () => {
    fireEvent.change(await screen.findByLabelText('Floor plan'), { target: { value: 'p-1' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete to place'), { target: { value: 'ath-2' } });
  });
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: 'Place here' })[0]);
  });

  expect(capture.posts).toHaveLength(1);
  expect(capture.posts[0]).toMatchObject({
    action: 'place', plan_id: 'p-1', group_id: 'g-bags', athlete_id: 'ath-2',
  });
  expect(mockSounds).toEqual(['chalk']);
});

test('a failed groups read says so, never "No groups yet", and holds back the add-group form', async () => {
  const base = mockFetch({ groups: [] });
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('plan_id=')) {
      return { ok: false, status: 500, json: async () => ({}) } as Response;
    }
    return base(input, init);
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<FloorGroupsPage />);
  });
  await act(async () => {
    fireEvent.change(await screen.findByLabelText('Floor plan'), { target: { value: 'p-1' } });
  });

  expect(await screen.findByTestId('groups-unreadable')).toBeTruthy();
  expect(screen.queryByText(/No groups yet/i)).toBeNull();
  expect(screen.queryByLabelText('Group name')).toBeNull();
});

// LC-06. The day picker listed a saved plan as "2026-08-16".
test('the day picker names a saved plan by its date, not in computer form', async () => {
  global.fetch = mockFetch({ groups: SMALL_GROUPS });

  await act(async () => {
    render(<FloorGroupsPage />);
  });

  expect(await screen.findByRole('option', { name: 'Aug 16, 2026 — Tuesday night' })).toBeTruthy();
  expect(screen.queryByRole('option', { name: /2026-08-16/ })).toBeNull();
});

// The new-plan day defaulted to the UTC day: after 8 PM at the gym it offered
// tomorrow.
test('a new plan defaults to the gym day, not the UTC day', async () => {
  jest.useFakeTimers({ now: new Date('2026-10-13T01:00:00Z'), advanceTimers: true });
  try {
    global.fetch = mockFetch({ groups: SMALL_GROUPS });

    await act(async () => {
      render(<FloorGroupsPage />);
    });

    expect((screen.getByLabelText('Day') as HTMLInputElement).value).toBe('2026-10-12');
  } finally {
    jest.useRealTimers();
  }
});

// WRONGREC-1 (13F-F1): one plan's groups never stand, and are never acted on,
// under another plan.
describe('WRONGREC-1 PR b one day\'s groups never stand under another', () => {
  const TWO_PLANS = [
    { plan_id: 'p-1', plan_on: '2026-08-16', title: 'Tuesday night', rotation_minutes: 6, notes: '' },
    { plan_id: 'p-2', plan_on: '2026-08-18', title: 'Thursday night', rotation_minutes: 6, notes: '' },
  ];
  const PLAN_1_GROUPS = [
    { group_id: 'g-1a', group_name: 'Tuesday Bags', station_name: 'Bags', focus: '', rotation_order: 1,
      members: [{ athlete_id: 'ath-1', athlete_name: 'Jordan P.' }] },
    { group_id: 'g-1b', group_name: 'Tuesday Pads', station_name: 'Pads', focus: '', rotation_order: 2, members: [] },
    { group_id: 'g-1c', group_name: 'Tuesday Ropes', station_name: 'Ropes', focus: '', rotation_order: 3, members: [] },
  ];
  const PLAN_2_GROUPS = [
    { group_id: 'g-2a', group_name: 'Thursday Bags', station_name: 'Bags', focus: '', rotation_order: 1,
      members: [{ athlete_id: 'ath-2', athlete_name: 'Casey S.' }] },
  ];
  type Answer = { ok: boolean; body: unknown };

  function install(options: { holdPlan1?: boolean; holdPost?: boolean } = {}) {
    let releasePlan1: (answer: Answer) => void = () => undefined;
    const plan1Held = new Promise<Answer>((resolve) => { releasePlan1 = resolve; });
    let releasePost: (answer: Answer) => void = () => undefined;
    const postHeld = new Promise<Answer>((resolve) => { releasePost = resolve; });
    const posts: Array<Record<string, unknown>> = [];
    const respond = (answer: Answer) => ({ ok: answer.ok, status: answer.ok ? 200 : 500, json: async () => answer.body }) as Response;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        posts.push(body);
        const groups = body.plan_id === 'p-1' ? PLAN_1_GROUPS : PLAN_2_GROUPS;
        return respond(options.holdPost ? await postHeld : { ok: true, body: { groups } });
      }
      if (url.includes('plan_id=p-1')) {
        return respond(options.holdPlan1 ? await plan1Held : { ok: true, body: { groups: PLAN_1_GROUPS } });
      }
      if (url.includes('plan_id=p-2')) return respond({ ok: true, body: { groups: PLAN_2_GROUPS } });
      if (url.includes('/floor-groups')) return respond({ ok: true, body: { plans: TWO_PLANS } });
      if (url.includes('/athletes/list')) {
        return respond({ ok: true, body: { items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }, { athlete_id: 'ath-2', full_name: 'Casey S.' }] } });
      }
      return respond({ ok: true, body: { items: [] } });
    }) as unknown as typeof fetch;
    return { posts, releasePlan1, releasePost };
  }

  async function pick(planId: string) {
    await act(async () => {
      fireEvent.change(await screen.findByLabelText('Floor plan'), { target: { value: planId } });
    });
  }

  test('WRONGREC-1 PR b a late read for the plan before never shows under the plan picked now, and nothing acts on it', async () => {
    const plan = install({ holdPlan1: true });
    await act(async () => {
      render(<FloorGroupsPage />);
    });
    await pick('p-1');
    await pick('p-2');
    expect(await screen.findByText('Thursday Bags')).toBeTruthy();
    await act(async () => {
      plan.releasePlan1({ ok: true, body: { groups: PLAN_1_GROUPS } });
    });

    expect(screen.queryByText('Tuesday Bags')).toBeNull();
    // Jordan stands only in the late plan, so the picker does not call them placed.
    expect(screen.queryByRole('option', { name: /Jordan P\. \(placed\)/ })).toBeNull();

    // Add group counts the plan picked now (one group), not the late three.
    fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Thursday Pads' } });
    fireEvent.change(screen.getByLabelText('Station (leave blank for a small group)'), { target: { value: 'Pads' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add group' }));
    });
    expect(plan.posts[0]).toMatchObject({ action: 'add_group', plan_id: 'p-2', rotation_order: 2 });

    // Remove names the plan and the group the athlete is shown in.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'remove' }));
    });
    expect(plan.posts[1]).toEqual({ action: 'remove', plan_id: 'p-2', group_id: 'g-2a', athlete_id: 'ath-2' });
  });

  test('WRONGREC-1 PR b a late failed read for the plan before is not shown under the plan picked now', async () => {
    const plan = install({ holdPlan1: true });
    await act(async () => {
      render(<FloorGroupsPage />);
    });
    await pick('p-1');
    await pick('p-2');
    expect(await screen.findByText('Thursday Bags')).toBeTruthy();
    await act(async () => {
      plan.releasePlan1({ ok: false, body: {} });
    });

    expect(screen.queryByTestId('groups-unreadable')).toBeNull();
    expect(screen.getByText('Thursday Bags')).toBeTruthy();
  });

  test('WRONGREC-1 PR b the plan cannot be changed while a write is out, and a group typed for one plan is not added to another', async () => {
    const plan = install({ holdPost: true });
    await act(async () => {
      render(<FloorGroupsPage />);
    });
    await pick('p-1');
    expect(await screen.findByText('Tuesday Bags')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Typed for Tuesday' } });
    await pick('p-2');
    expect(await screen.findByText('Thursday Bags')).toBeTruthy();
    expect((screen.getByLabelText('Group name') as HTMLInputElement).value).toBe('');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'remove' }));
    });
    expect((screen.getByLabelText('Floor plan') as HTMLSelectElement).disabled).toBe(true);
    await act(async () => {
      plan.releasePost({ ok: true, body: { groups: PLAN_2_GROUPS } });
    });
    expect((screen.getByLabelText('Floor plan') as HTMLSelectElement).disabled).toBe(false);
    expect(plan.posts).toEqual([{ action: 'remove', plan_id: 'p-2', group_id: 'g-2a', athlete_id: 'ath-2' }]);
  });

  test('WRONGREC-1 PR b a refused remove reads the list again, and the picked athlete does not carry to another day', async () => {
    const posts: Array<Record<string, unknown>> = [];
    let plan2Reads = 0;
    const moved = [{ ...PLAN_2_GROUPS[0], members: [] }];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { ok: false, status: 404, json: async () => ({ error: 'Not found' }) } as Response;
      }
      if (url.includes('plan_id=p-2')) {
        plan2Reads += 1;
        return ok({ groups: plan2Reads === 1 ? PLAN_2_GROUPS : moved });
      }
      if (url.includes('plan_id=p-1')) return ok({ groups: PLAN_1_GROUPS });
      if (url.includes('/floor-groups')) return ok({ plans: TWO_PLANS });
      if (url.includes('/athletes/list')) return ok({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }, { athlete_id: 'ath-2', full_name: 'Casey S.' }] });
      return ok({ items: [] });
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<FloorGroupsPage />);
    });
    await pick('p-2');
    expect(await screen.findByText('Casey S.')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'remove' }));
    });
    expect(posts[0]).toMatchObject({ action: 'remove', plan_id: 'p-2', group_id: 'g-2a', athlete_id: 'ath-2' });
    expect(plan2Reads).toBe(2);
    expect(screen.queryByRole('button', { name: 'remove' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Athlete to place'), { target: { value: 'ath-1' } });
    await pick('p-1');
    expect((screen.getByLabelText('Athlete to place') as HTMLSelectElement).value).toBe('');
  });

  test('WRONGREC-1 PR b an older read for the same day never replaces a newer one', async () => {
    let releaseFirst: (body: unknown) => void = () => undefined;
    const firstHeld = new Promise<unknown>((resolve) => { releaseFirst = resolve; });
    let reads = 0;
    const withNew = [...PLAN_2_GROUPS, { group_id: 'g-2b', group_name: 'Thursday Pads', station_name: 'Pads', focus: '', rotation_order: 2, members: [] }];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
      if (init?.method === 'POST') return ok({ item: { group_id: 'g-2b' } });
      if (url.includes('plan_id=p-2')) {
        reads += 1;
        return ok(reads === 1 ? await firstHeld : { groups: withNew });
      }
      if (url.includes('/floor-groups')) return ok({ plans: TWO_PLANS });
      return ok({ items: [] });
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<FloorGroupsPage />);
    });
    await pick('p-2');
    fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Thursday Pads' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add group' }));
    });
    expect(await screen.findByText('Thursday Pads')).toBeTruthy();
    await act(async () => {
      releaseFirst({ groups: PLAN_2_GROUPS });
    });
    expect(screen.getByText('Thursday Pads')).toBeTruthy();
  });
});

// PICKERS-1 (18C-F8): a placement picker that could not be read is not empty.
describe('PICKERS-1 a failed roster read says so and offers a retry', () => {
  function failAthletes(mode: 'refuse' | 'reject') {
    const state = { failing: true, posts: [] as unknown[] };
    const base = mockFetch({ groups: CIRCUIT_GROUPS, capture: state });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/athletes/list') && state.failing) {
        if (mode === 'reject') throw new TypeError('network down');
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    return state;
  }
  const openPlan = async () => {
    await act(async () => {
      render(<FloorGroupsPage />);
    });
    await act(async () => {
      fireEvent.change(await screen.findByLabelText('Floor plan'), { target: { value: 'p-1' } });
    });
  };

  test.each(['refuse', 'reject'] as const)('a roster read that %ss says it could not be read, nothing is placed, and the plans still load', async (how) => {
    const state = failAthletes(how);
    await openPlan();

    expect(await screen.findByText(/The athlete list could not be read\./)).toBeTruthy();
    expect(screen.getByLabelText('Floor plan')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(state.posts).toHaveLength(0);
  });

  test('Try again reads the roster again and fills the picker', async () => {
    const state = failAthletes('refuse');
    await openPlan();
    await screen.findByText(/The athlete list could not be read\./);
    state.failing = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });

    await waitFor(() => expect(screen.queryByText(/The athlete list could not be read\./)).toBeNull());
    expect(screen.getByRole('option', { name: 'Casey S.' })).toBeTruthy();
  });

  test('a readable roster claims no failure', async () => {
    global.fetch = mockFetch({ groups: CIRCUIT_GROUPS });
    await openPlan();
    await screen.findByLabelText('Athlete to place');
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });
});

// PICKERS-1 (R2 B-F14): rotation minutes typed as text are refused, not dropped.
describe('PICKERS-1 rotation minutes that are not a whole number are refused with a message', () => {
  const startPlan = async (rotation: string) => {
    const capture = { posts: [] as unknown[] };
    global.fetch = mockFetch({ groups: SMALL_GROUPS, capture });
    await act(async () => {
      render(<FloorGroupsPage />);
    });
    await screen.findByLabelText('Floor plan');
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Night' } });
    fireEvent.change(screen.getByLabelText(/Rotation minutes/), { target: { value: rotation } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start plan' }));
    });
    return capture;
  };

  test.each(['abc', '1.5', '1e2', '-5', '12 min'])('"%s" is refused: a message, no plan, the text kept', async (text) => {
    const capture = await startPlan(text);
    expect(screen.getByText('Rotation minutes must be a whole number, or left blank.')).toBeTruthy();
    expect(capture.posts).toHaveLength(0);
    expect((screen.getByLabelText(/Rotation minutes/) as HTMLInputElement).value).toBe(text);
  });

  // Whole numbers outside 1 to 120 are the server's rule and the server's message.
  test.each(['0', '121'])('"%s" is a whole number, so it is sent and the server answers with its own range message', async (text) => {
    const capture = await startPlan(text);
    expect(capture.posts).toHaveLength(1);
    expect(screen.queryByText('Rotation minutes must be a whole number, or left blank.')).toBeNull();
  });

  test.each([['', undefined], ['20', 20], [' 20 ', 20]])('"%s" still makes the plan', async (text, expected) => {
    const capture = await startPlan(text);
    expect(capture.posts).toHaveLength(1);
    expect(capture.posts[0]).toMatchObject({ action: 'create_plan' });
    expect((capture.posts[0] as { rotation_minutes?: number }).rotation_minutes).toBe(expected);
  });
});
