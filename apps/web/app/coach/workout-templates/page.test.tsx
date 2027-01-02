/**
 * @jest-environment jsdom
 */

// The workout-template catalog: the first UI consumer of the read-only
// GET /api/pilot/workout-templates route. What these pin: the page sits
// behind the coach gate; the list renders from `templates`, the key the
// route actually sends; opening a template shows its ordered items; an
// empty catalog is honest about being empty; a failed read admits templates
// may exist; and the page's writes are issuing an open template to an
// athlete, after the coach confirms (second describe), and the Edit form's
// save (lane ED-UI PR2, last describe).

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import CoachWorkoutTemplatesPage from './page';
import { AI_DRAFT_MARK } from '@/src/lib/sessionScriptWords';
import type { ClubRole } from '@/components/roleRoutes';

const capturedRoles: ClubRole[][] = [];

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { readonly allowedRoles: ClubRole[]; readonly children: ReactNode }) => {
    capturedRoles.push(allowedRoles);
    return children;
  },
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

const BOXING_FUNDAMENTALS = {
  organization_id: 'org-1',
  template_id: 'wt-1',
  lineage_id: 'lin-1',
  version: 1,
  supersedes_template_id: null,
  superseded_at: null,
  name: 'Boxing Fundamentals 60',
  session_type: 'group_class',
  difficulty: 'beginner',
  age_band: '11-14',
  duration_minutes: 60,
  intent: 'Stance, guard, and the first two punches.',
  coach_notes: 'Keep the room moving between blocks.',
  requires_coach_authorization: false,
  active: true,
  created_by_account_id: null,
  created_by_role: null,
  created_at: '2026-08-01T00:00:00.000Z',
  updated_at: '2026-08-01T00:00:00.000Z',
};

const CONDITIONING_ADV = {
  ...BOXING_FUNDAMENTALS,
  template_id: 'wt-2',
  lineage_id: 'lin-2',
  name: 'Conditioning Circuit 45',
  session_type: 'conditioning',
  difficulty: 'advanced',
  duration_minutes: 45,
  intent: 'Engine work under fatigue.',
};

function item(overrides: Record<string, unknown> = {}) {
  return {
    organization_id: 'org-1',
    item_id: 'wti-1',
    template_id: 'wt-1',
    ordinal: 1,
    block: 'warmup',
    drill_id: null,
    free_text_drill: 'Rope intervals',
    scale_level: 'B',
    duration_minutes: 10,
    rep_count: null,
    contact_level: 'none',
    coach_note: 'Feet quiet, breathing loud.',
    details: {},
    created_at: '2026-08-01T00:00:00.000Z',
    ...overrides,
  };
}

function mockFetch(handler: (url: string, init?: RequestInit) => Response) {
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init));
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

beforeEach(() => {
  capturedRoles.length = 0;
  jest.clearAllMocks();
  window.sessionStorage.clear();
});

describe('coach workout templates page', () => {
  it('sits behind the coach gate, matching the session-scripts page', async () => {
    mockFetch(() => jsonResponse({ templates: [] }));

    render(<CoachWorkoutTemplatesPage />);
    await screen.findByText(/No workout templates are loaded/i);

    expect(capturedRoles[0]).toEqual(['coach', 'admin']);
  });

  it('lists the templates returned by the route', async () => {
    mockFetch(() => jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV] }));

    render(<CoachWorkoutTemplatesPage />);

    expect(await screen.findByText('Boxing Fundamentals 60')).toBeInTheDocument();
    expect(screen.getByText('Conditioning Circuit 45')).toBeInTheDocument();
    expect(screen.getByText(/Engine work under fatigue/)).toBeInTheDocument();
  });

  it('reads the list from `templates`, the key the route actually sends', async () => {
    // The drill library shipped broken for exactly this reason: the page read
    // a key the route never sent, so it rendered empty while tests passed.
    mockFetch(() => jsonResponse({ items: [BOXING_FUNDAMENTALS] }));

    render(<CoachWorkoutTemplatesPage />);

    expect(await screen.findByText(/No workout templates are loaded/i)).toBeInTheDocument();
  });

  it('opening a template shows its items from the detail read', async () => {
    mockFetch((url) => (url.includes('template_id')
      ? jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] })
      : jsonResponse({ templates: [BOXING_FUNDAMENTALS] })));

    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));

    expect(await screen.findByText('Rope intervals')).toBeInTheDocument();
    // The block is named where it changes (RH-1 PR b, a named UI change: it was a plaque on each step).
    expect(screen.getByRole('heading', { level: 4, name: 'Warm-up' })).toBeInTheDocument();
    expect(screen.getByText('10 min')).toBeInTheDocument();
    // The scale and the step note are under "Do it" (RH-1 PR b): the step starts closed.
    expect(screen.queryByText('Scale B')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Do it: Step 1, Rope intervals' }));
    expect(screen.getByText('Scale B')).toBeInTheDocument();
    expect(screen.getByText(/Feet quiet, breathing loud/)).toBeInTheDocument();
    // The step note is labelled for who reads it: coaches (STEPNOTE-1, 31E-F1).
    expect(screen.getByText(/Feet quiet, breathing loud/)).toHaveTextContent(/^Note for coaches: Feet quiet, breathing loud\.$/);
    expect(screen.getByText(/Keep the room moving between blocks/)).toBeInTheDocument();
  });

  it('opens the template named in ?template= on arrival (a Class plans day), and does nothing without it', async () => {
    const fetchMock = mockFetch((url) => (url.includes('template_id')
      ? jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] })
      : jsonResponse({ templates: [BOXING_FUNDAMENTALS] })));
    window.history.pushState({}, '', '/coach/workout-templates?template=wt-1');
    const { unmount } = render(<CoachWorkoutTemplatesPage />);
    expect(await screen.findByText('Rope intervals')).toBeInTheDocument();
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toContain('/api/pilot/workout-templates?template_id=wt-1');
    unmount();

    window.history.pushState({}, '', '/coach/workout-templates');
    const plain = mockFetch(() => jsonResponse({ templates: [BOXING_FUNDAMENTALS] }));
    render(<CoachWorkoutTemplatesPage />);
    await screen.findByRole('button', { name: /open template/i });
    expect(plain.mock.calls.some((call) => String(call[0]).includes('template_id'))).toBe(false);
  });

  it('shows the minutes a sheet gives a sparring item as information beside it, never as its prescription (OD-2026-11-17-002)', async () => {
    mockFetch((url) => (url.includes('template_id')
      ? jsonResponse({
        template: BOXING_FUNDAMENTALS,
        items: [
          item({ item_id: 'wti-spar', block: 'sparring', free_text_drill: 'Technical sparring', duration_minutes: null, contact_level: 'controlled_sparring', details: { duration_minutes: 20, phase: 'Constrained live' } }),
          item({ item_id: 'wti-rope', ordinal: 2 }),
        ],
      })
      : jsonResponse({ templates: [BOXING_FUNDAMENTALS] })));

    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));

    const spar = (await screen.findByText('Technical sparring')).closest('li') as HTMLElement;
    // Under "Fix it, scale it" (RH-1 PR b): the step starts closed.
    expect(spar).not.toHaveTextContent('Sheet says');
    fireEvent.click(within(spar).getByRole('button', { name: /^Fix it, scale it:/ }));
    expect(spar).toHaveTextContent('Sheet says 20 min (information; not timed or issued)');
    // Not shown as the item's own minutes, and not as an alert.
    expect(spar).not.toHaveTextContent(/(^|[^s] )20 min,/);
    expect(within(spar).queryByRole('alert')).toBeNull();
    // An item without sheet minutes shows its own prescription only.
    const rope = screen.getByText('Rope intervals').closest('li') as HTMLElement;
    expect(rope).toHaveTextContent('10 min');
    expect(rope).not.toHaveTextContent(/Sheet says/);
  });

  it('names an item kept only in its sheet fields by the sheet title, shows a drill with its text, and lists the sheet fields as information', async () => {
    mockFetch((url) => (url.includes('template_id')
      ? jsonResponse({
        template: BOXING_FUNDAMENTALS,
        items: [
          item({ item_id: 'wti-sheet', free_text_drill: null, duration_minutes: null, details: { block_title: '4:00–4:05 Jump Rope / Boxer Bounce', parts: { Drill: ['Jump rope or boxer bounce.'] } } }),
          item({ item_id: 'wti-both', ordinal: 2, drill_id: 'drl-sit', head_drill_name: 'Sprint Interval Drill', free_text_drill: '4–6 × 30 s maximal' }),
          item({ item_id: 'wti-bare', ordinal: 3, free_text_drill: null, duration_minutes: null, details: {} }),
        ],
      })
      // The athletes are read beside the template now (lane TPLSPEED-1), so they answer before this case looks.
      : url.includes('/api/pilot/coach/athletes') ? jsonResponse({ ok: true, items: [] })
        : jsonResponse({ templates: [BOXING_FUNDAMENTALS] })));

    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));

    const sheet = (await screen.findByRole('heading', { name: '4:00–4:05 Jump Rope / Boxer Bounce' })).closest('li') as HTMLElement;
    // The sheet's fields are under "Fix it, scale it", the drill's text under "Do it" (RH-1 PR b).
    fireEvent.click(within(sheet).getByRole('button', { name: /^Fix it, scale it:/ }));
    expect(within(sheet).getByText('From the sheet')).toBeInTheDocument();
    expect(sheet).toHaveTextContent('Jump rope or boxer bounce.');
    const both = screen.getByRole('heading', { name: 'Sprint Interval Drill' }).closest('li') as HTMLElement;
    fireEvent.click(within(both).getByRole('button', { name: /^Do it:/ }));
    expect(both).toHaveTextContent('4–6 × 30 s maximal');
    // Nothing to name it by: still shown, never dropped.
    expect(screen.getByRole('heading', { name: 'Unnamed drill' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lists a nested step where it will be issued and planned, straight after the step it sits inside (STEPWORDS-1, 3A-F6)', async () => {
    mockFetch((url) => (url.includes('template_id')
      ? jsonResponse({
        template: BOXING_FUNDAMENTALS,
        // The detail read sends ordinal order; step 3 sits inside step 1, as D-PK73-3's checks do.
        items: [
          item({ item_id: 'wti-a', ordinal: 1, free_text_drill: 'Warm-up rounds' }),
          item({ item_id: 'wti-b', ordinal: 2, free_text_drill: 'Main set' }),
          item({ item_id: 'wti-c', ordinal: 3, free_text_drill: 'Fresh technical check', details: { within_item_id: 'wti-a' } }),
        ],
      })
      : jsonResponse({ templates: [BOXING_FUNDAMENTALS] })));

    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));
    await screen.findByRole('heading', { name: 'Main set' });

    const list = screen.getByRole('heading', { name: 'Warm-up rounds' }).closest('ol') as HTMLElement;
    expect(within(list).getAllByRole('heading', { level: 5 }).map((heading) => heading.textContent))
      .toEqual(['Warm-up rounds', 'Fresh technical check', 'Main set']);
    // Each card keeps the template's own step number, the number a refused step and the edit form use.
    expect(within(list).getAllByText(/^Step \d+$/).map((label) => label.textContent)).toEqual(['Step 1', 'Step 3', 'Step 2']);
  });

  it('says when an item uses an older drill version, and only on that item', async () => {
    mockFetch((url) => (url.includes('template_id')
      ? jsonResponse({
        template: BOXING_FUNDAMENTALS,
        items: [
          item({
            item_id: 'wti-old',
            drill_id: 'drl-jab-v1',
            free_text_drill: null,
            head_drill_id: 'drl-jab-v2',
            uses_older_drill_version: true,
          }),
          item({
            item_id: 'wti-current',
            ordinal: 2,
            drill_id: 'drl-solo',
            free_text_drill: null,
            head_drill_id: 'drl-solo',
            uses_older_drill_version: false,
          }),
        ],
      })
      : jsonResponse({ templates: [BOXING_FUNDAMENTALS] })));

    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));

    await screen.findByText('drl-jab-v1');
    expect(screen.getAllByText(/uses an older drill version/i)).toHaveLength(1);
    const oldItem = screen.getByText('drl-jab-v1').closest('li');
    expect(oldItem).toHaveTextContent(/uses an older drill version/i);
    expect(screen.getByText('drl-solo').closest('li')).not.toHaveTextContent(/older drill version/i);
  });

  it('a linked item shows its drill name, and the raw drill_id only when no name resolved', async () => {
    // Seeded template items all carry a drill_id, which is a key, not
    // something a coach can read off a tablet.
    mockFetch((url) => (url.includes('template_id')
      ? jsonResponse({
        template: BOXING_FUNDAMENTALS,
        items: [
          item({
            item_id: 'wti-named',
            drill_id: 'drl_dbb0347500e7eb',
            free_text_drill: null,
            head_drill_id: 'drl_dbb0347500e7eb',
            head_drill_name: 'Touch to Reposition',
            uses_older_drill_version: false,
          }),
          item({
            item_id: 'wti-unresolved',
            ordinal: 2,
            drill_id: 'drl_missing',
            free_text_drill: null,
            head_drill_id: null,
            head_drill_name: null,
            uses_older_drill_version: false,
          }),
        ],
      })
      : jsonResponse({ templates: [BOXING_FUNDAMENTALS] })));

    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));

    expect(await screen.findByRole('heading', { name: 'Touch to Reposition' })).toBeInTheDocument();
    expect(screen.queryByText('drl_dbb0347500e7eb')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'drl_missing' })).toBeInTheDocument();
  });

  it('an empty catalog says so honestly', async () => {
    mockFetch(() => jsonResponse({ templates: [] }));

    render(<CoachWorkoutTemplatesPage />);

    expect(await screen.findByText('No workout templates are loaded in this environment yet.')).toBeInTheDocument();
  });

  it('distinguishes a failed load from an empty catalog', async () => {
    mockFetch(() => jsonResponse({}, false));

    render(<CoachWorkoutTemplatesPage />);

    expect(await screen.findByText(/could not be loaded/i)).toBeInTheDocument();
    expect(screen.getByText(/not an empty catalog/i)).toBeInTheDocument();
    expect(screen.queryByText(/No workout templates are loaded/i)).not.toBeInTheDocument();
  });

  it('a failed detail read is its own alert, not silently empty items', async () => {
    mockFetch((url) => (url.includes('template_id')
      ? jsonResponse({}, false)
      : jsonResponse({ templates: [BOXING_FUNDAMENTALS] })));

    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be opened/i);
  });

  it('browsing and opening a template sends only reads: nothing is written until an issue is confirmed', async () => {
    const fetchMock = mockFetch((url) => {
      if (url.includes('/api/pilot/coach/athletes')) return jsonResponse({ ok: true, items: [] });
      return url.includes('template_id')
        ? jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] })
        : jsonResponse({ templates: [BOXING_FUNDAMENTALS] });
    });

    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));
    await screen.findByText('Rope intervals');
    await screen.findByText(/no athletes you can issue this to/i);

    const writes = fetchMock.mock.calls.filter((call) => {
      const method = ((call[1] as RequestInit | undefined)?.method ?? 'GET').toUpperCase();
      return method !== 'GET';
    });
    expect(writes).toHaveLength(0);
  });

  it('no longer calls itself read-only, and says where issuing happens', async () => {
    mockFetch(() => jsonResponse({ templates: [] }));

    render(<CoachWorkoutTemplatesPage />);
    await screen.findByText(/No workout templates are loaded/i);

    expect(screen.queryByText(/read-only/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Open one to issue it to an athlete/i)).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// ISSUE TO ATHLETE (lane P7, #1401): the page's one write.
// ---------------------------------------------------------------------------

const ISSUE_URL = '/api/pilot/workout-templates/issue';
const ATHLETES_URL = '/api/pilot/coach/athletes';

const ATHLETES = [
  { athlete_id: 'ath-1', full_name: 'Dana Reyes' },
  { athlete_id: 'ath-2', full_name: 'Sam Okafor' },
];

function statusResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const ISSUED_BODY = {
  ok: true,
  athlete_id: 'ath-1',
  template: { template_id: 'wt-1', name: 'Boxing Fundamentals 60', version: 1 },
  created: { assignments: 2, adopted_drills: 0 },
  steps: [
    { step: 1, item_id: 'wti-1', assignment: { assignment_id: 'a-1' } },
    { step: 2, item_id: 'wti-2', assignment: { assignment_id: 'a-2' } },
  ],
  adopted_drills: [],
  issue_id: '0b0e3f0c-6a53-4d0e-9d0b-3a8f5a1c2d4e',
};

const REFUSED_BODY = {
  error: 'Nothing was issued. Cannot be assigned as they stand: Slip Rope Shuffle, Jab Ladder.',
  code: 'WORKOUT_TEMPLATE_ISSUE_REFUSED',
  drills: [
    {
      steps: [2],
      drill_id: 'ref-2',
      name: 'Slip Rope Shuffle',
      reason: 'It has no stop rules.',
    },
    {
      steps: [3, 5],
      drill_id: 'ref-3',
      name: 'Jab Ladder',
      reason: 'This gym already has a drill named "Jab Ladder", so this one cannot be adopted under that name.',
    },
  ],
};

/**
 * The page with one template open. `issue` answers the POST; `athletes` is the
 * picker read's answer (a Response, so a failed read can be given too).
 */
function mockIssuePage(opts: {
  issue?: () => Response;
  athletes?: Response;
  templates?: unknown[];
  items?: unknown[];
  /** The detail read's untested_drills, when the case wants one sent. */
  untested?: unknown;
  /** The detail read's refused_drills (lane U1, U1-ISSUE), when the case wants one sent. */
  refused?: unknown;
} = {}) {
  return mockFetch((url) => {
    if (url.includes(ISSUE_URL)) {
      if (!opts.issue) throw new Error('test bug: an issue was sent that this case did not expect');
      return opts.issue();
    }
    if (url.includes(ATHLETES_URL)) return opts.athletes ?? jsonResponse({ ok: true, items: ATHLETES });
    if (url.includes('template_id=wt-2')) return jsonResponse({ template: CONDITIONING_ADV, items: [item({ template_id: 'wt-2' })] });
    if (url.includes('template_id')) {
      return jsonResponse({
        template: BOXING_FUNDAMENTALS,
        items: opts.items ?? [item(), item({ item_id: 'wti-2', ordinal: 2 })],
        ...(opts.untested === undefined ? {} : { untested_drills: opts.untested }),
        ...(opts.refused === undefined ? {} : { refused_drills: opts.refused }),
      });
    }
    return jsonResponse({ templates: opts.templates ?? [BOXING_FUNDAMENTALS] });
  });
}

// The one sentence said when the issue's plan could not run (lane TPLSPEED-1, Overwatch point 1).
const NOT_CHECKED = 'Whether every step can be issued, and which drills have not been floor-tested by a coach of this gym, '
  + 'could not be checked. Issuing will check again and name them.';

const issuePosts = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter((call) => String(call[0]).includes(ISSUE_URL));

/** Opens the first template and waits for the picker. */
async function openTemplate() {
  render(<CoachWorkoutTemplatesPage />);
  fireEvent.click((await screen.findAllByRole('button', { name: /open template/i }))[0]);
  return screen.findByLabelText('Athlete');
}

/** Picks an athlete and goes to the confirm step. */
async function chooseAndAsk(athleteId = 'ath-1') {
  const picker = await openTemplate();
  fireEvent.change(picker, { target: { value: athleteId } });
  fireEvent.click(screen.getByRole('button', { name: 'Issue to athlete' }));
}

/** The whole action: pick, ask, confirm. */
async function issueTo(athleteId = 'ath-1') {
  await chooseAndAsk(athleteId);
  // Inside act, so the state the answer sets is flushed before the case reads
  // the screen -- an issue that fails at once would otherwise update outside it.
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Confirm issue' }));
  });
}

/** The status region once an issue has been announced in it (it is always mounted, empty until then). */
async function issuedStatus() {
  await screen.findByText(/^Issued to /);
  return screen.getByRole('status');
}

const UNKNOWN_SENTENCE =
  "This screen could not tell whether the template was issued. Check the athlete's Coach Cards before trying again.";

describe('issue to athlete', () => {
  describe('the picker', () => {
    it('is filled from the athletes this coach can reach, not from the whole gym list', async () => {
      const fetchMock = mockIssuePage();

      const picker = await openTemplate();

      expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual([
        'Choose an athlete',
        'Dana Reyes',
        'Sam Okafor',
      ]);
      const urls = fetchMock.mock.calls.map((call) => String(call[0]));
      expect(urls.filter((url) => url.endsWith(ATHLETES_URL))).toHaveLength(1);
      expect(urls.some((url) => url.includes('/api/pilot/athletes/list'))).toBe(false);
    });

    it('is sorted by name, whatever order the roster came in', async () => {
      mockIssuePage({
        athletes: jsonResponse({
          ok: true,
          items: [
            { athlete_id: 'ath-3', full_name: 'Zoe Park' },
            { athlete_id: 'ath-1', full_name: 'Dana Reyes' },
            { athlete_id: 'ath-2', full_name: 'Sam Okafor' },
          ],
        }),
      });

      const picker = await openTemplate();

      expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual([
        'Choose an athlete',
        'Dana Reyes',
        'Sam Okafor',
        'Zoe Park',
      ]);
    });

    const FAILED_READS: Array<[string, () => Response]> = [
      ['a refused read', () => jsonResponse({}, false)],
      ['an answer with no list in it (the wrong key)', () => jsonResponse({ ok: true, athletes: ATHLETES })],
      ['an answer whose list is not a list', () => jsonResponse({ ok: true, items: 'none' })],
      ['a list with an entry that cannot be read (it would silently leave the picker)', () => jsonResponse({ ok: true, items: [ATHLETES[0], { athlete_id: 'ath-9' }] })],
      ['a list where no entry can be read', () => jsonResponse({ ok: true, items: [{ name: 'Dana' }, null] })],
      ['no answer at all', () => {
        throw new TypeError('Failed to fetch');
      }],
    ];

    it.each(FAILED_READS)('%s says the athletes could not be loaded, never that there are none', async (_label, answer) => {
      mockFetch((url) => {
        if (url.includes(ATHLETES_URL)) return answer();
        if (url.includes('template_id')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS] });
      });

      render(<CoachWorkoutTemplatesPage />);
      fireEvent.click(await screen.findByRole('button', { name: /open template/i }));

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(
        'The athletes could not be loaded. This is a failure to load, not an empty list of athletes.',
      );
      // The browser's own error text is not put on a coach's screen.
      expect(alert).not.toHaveTextContent(/Failed to fetch/);
      expect(screen.queryByText(/no athletes you can issue this to/i)).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Athlete')).not.toBeInTheDocument();
    });

    it('Try again reads the athletes again, and the picker appears when that read answers', async () => {
      let reads = 0;
      mockFetch((url) => {
        if (url.includes(ATHLETES_URL)) {
          reads += 1;
          return reads === 1 ? jsonResponse({}, false) : jsonResponse({ ok: true, items: ATHLETES });
        }
        if (url.includes('template_id')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS] });
      });

      render(<CoachWorkoutTemplatesPage />);
      fireEvent.click(await screen.findByRole('button', { name: /open template/i }));
      const retry = await screen.findByRole('button', { name: 'Try again' });
      expect(retry).toHaveClass('btn', 'btn--kiosk');
      fireEvent.click(retry);

      expect(await screen.findByLabelText('Athlete')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(reads).toBe(2);
    });

    it('a coach who reaches nobody is told so, and is offered no picker and no button', async () => {
      mockIssuePage({ athletes: jsonResponse({ ok: true, items: [] }) });

      render(<CoachWorkoutTemplatesPage />);
      fireEvent.click(await screen.findByRole('button', { name: /open template/i }));

      expect(await screen.findByText('You have no athletes you can issue this to.')).toBeInTheDocument();
      expect(screen.queryByLabelText('Athlete')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Issue to athlete' })).not.toBeInTheDocument();
    });

    it('the athletes read starts with the template read, not after the template has arrived (lane TPLSPEED-1)', async () => {
      let answerDetail: (response: Response) => void = () => {};
      const fetchMock = mockFetch((url) => {
        if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
        if (url.includes('template_id')) return new Promise<Response>((resolve) => { answerDetail = resolve; }) as unknown as Response;
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS] });
      });

      render(<CoachWorkoutTemplatesPage />);
      fireEvent.click(await screen.findByRole('button', { name: /open template/i }));

      // The template has not answered, and the athletes have already been asked for.
      await waitFor(() => expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith(ATHLETES_URL))).toBe(true));
      expect(screen.queryByLabelText('Athlete')).not.toBeInTheDocument();
      await act(async () => {
        answerDetail(jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] }));
      });
      expect(await screen.findByLabelText('Athlete')).toBeInTheDocument();
    });

    it('every open, Check again included, sets the athletes back to loading: an old list never stands in for a read that runs or failed', async () => {
      let reads = 0;
      let answerSecond: (response: Response) => void = () => {};
      mockFetch((url) => {
        if (url.includes(ATHLETES_URL)) {
          reads += 1;
          if (reads === 1) return jsonResponse({ ok: true, items: ATHLETES });
          if (reads === 2) return new Promise<Response>((resolve) => { answerSecond = resolve; }) as unknown as Response;
          return jsonResponse({ ok: true, items: ATHLETES });
        }
        if (url.includes('template_id')) {
          return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()], refused_drills: [{ name: 'Wrap', steps: [1], reason: 'It has no coaching cue.' }] });
        }
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS] });
      });

      render(<CoachWorkoutTemplatesPage />);
      fireEvent.click(await screen.findByRole('button', { name: /open template/i }));
      expect(await screen.findByLabelText('Athlete')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      // The template is back, its athletes are not: loading, not the list read for the open before.
      expect(await screen.findByText('Loading athletes...')).toBeInTheDocument();
      expect(screen.queryByLabelText('Athlete')).not.toBeInTheDocument();

      await act(async () => {
        answerSecond(jsonResponse({}, false));
      });
      // Failed: said as a failure, with the way to try again it always had.
      expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
      expect(screen.queryByLabelText('Athlete')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByLabelText('Athlete')).toBeInTheDocument();
      expect(reads).toBe(3);
    });

    it('a late answer to an earlier open\'s athletes read never replaces the answer to the latest one', async () => {
      const answers: Array<(response: Response) => void> = [];
      mockFetch((url) => {
        if (url.includes(ATHLETES_URL)) {
          return new Promise<Response>((resolve) => { answers.push(resolve); }) as unknown as Response;
        }
        if (url.includes('template_id=wt-2')) return jsonResponse({ template: CONDITIONING_ADV, items: [item({ template_id: 'wt-2' })] });
        if (url.includes('template_id')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
      });

      render(<CoachWorkoutTemplatesPage />);
      fireEvent.click((await screen.findAllByRole('button', { name: /open template/i }))[0]);
      await waitFor(() => expect(answers).toHaveLength(1));
      // The open template's own button now names it as open; the other one is the one still offered.
      const others = await screen.findAllByRole('button', { name: /open template/i });
      fireEvent.click(others[others.length - 1]);
      await waitFor(() => expect(answers).toHaveLength(2));

      // The latest read answers first; the earlier one answers late, with another list.
      await act(async () => {
        answers[1](jsonResponse({ ok: true, items: [ATHLETES[1]] }));
      });
      const picker = await screen.findByLabelText('Athlete');
      await act(async () => {
        answers[0](jsonResponse({ ok: true, items: ATHLETES }));
      });

      expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['Choose an athlete', 'Sam Okafor']);
    });

    it('a template with no steps offers nothing to issue', async () => {
      mockIssuePage({ items: [] });

      render(<CoachWorkoutTemplatesPage />);
      fireEvent.click(await screen.findByRole('button', { name: /open template/i }));
      await screen.findByText('This template has no items yet.');

      expect(screen.queryByRole('heading', { name: 'Issue to athlete' })).not.toBeInTheDocument();
    });
  });

  /* Lane U1, U1-ISSUE (dry run 2026-11-19; Overwatch Q-ISSUE A). The steps
     an issue would refuse are said BEFORE Issue, in the issue's own words,
     and Issue stays off while any would be refused: every refusal stops the
     whole issue, so the press could only fail. */
  describe('steps that would be refused are said before Issue', () => {
    const WRAP = { name: 'Wrap Under Supervision', steps: [6], reason: 'It has no coaching cue. A technique drill needs at least one.' };

    it('lists each refused drill with its step and reason, says nothing would be issued, and keeps Issue off', async () => {
      const fetchMock = mockIssuePage({ refused: [WRAP] });

      const picker = await openTemplate();
      fireEvent.change(picker, { target: { value: 'ath-1' } });

      expect(screen.getByText('These steps would be refused if you issue now:')).toBeInTheDocument();
      expect(screen.getByText('Wrap Under Supervision')).toBeInTheDocument();
      expect(screen.getByText(/\(step 6\): It has no coaching cue\. A technique drill needs at least one\./)).toBeInTheDocument();
      expect(screen.getByText('Fix the steps above first; nothing would be issued.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Issue to athlete' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Issue to athlete' }));
      expect(screen.queryByRole('button', { name: 'Confirm issue' })).not.toBeInTheDocument();
      expect(issuePosts(fetchMock)).toHaveLength(0);
    });

    it('Check again reads the template again, and a step fixed meanwhile turns Issue back on', async () => {
      let refused: unknown = [WRAP];
      mockFetch((url) => {
        if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
        if (url.includes('template_id')) {
          return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item(), item({ item_id: 'wti-2', ordinal: 2 })], refused_drills: refused });
        }
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS] });
      });

      await openTemplate();
      expect(screen.getByText('These steps would be refused if you issue now:')).toBeInTheDocument();

      refused = []; // the coach added the cue in another tab
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      const picker = await screen.findByLabelText('Athlete');
      await waitFor(() => expect(screen.queryByText(/would be refused/)).not.toBeInTheDocument());
      fireEvent.change(picker, { target: { value: 'ath-1' } });
      expect(screen.getByRole('button', { name: 'Issue to athlete' })).toBeEnabled();
    });

    it('Check again waits while a session plan is being made, so that answer is not lost', async () => {
      let finishMaking: (response: Response) => void = () => {};
      mockFetch((url) => {
        if (url.includes('/api/pilot/session-scripts')) {
          return new Promise<Response>((resolve) => { finishMaking = resolve; }) as unknown as Response;
        }
        if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
        if (url.includes('template_id')) {
          return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()], refused_drills: [WRAP] });
        }
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS] });
      });

      await openTemplate();
      expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Make a session plan' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Check again' })).toBeDisabled());

      await act(async () => {
        finishMaking({ ok: true, status: 201, json: async () => ({ script: { script_id: 'scr-9', name: 'Plan', blocks: [{}] } }) } as Response);
      });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled());
    });

    it('a refusal list this screen cannot read says "could not be checked", not "none refused"', async () => {
      mockIssuePage({ refused: { unexpected: true } });

      const picker = await openTemplate();
      fireEvent.change(picker, { target: { value: 'ath-1' } });

      expect(screen.getByText(NOT_CHECKED)).toBeInTheDocument();
    });

    it('with nothing refused there is no list and Issue works as before', async () => {
      mockIssuePage({ refused: [] });

      const picker = await openTemplate();
      fireEvent.change(picker, { target: { value: 'ath-1' } });

      expect(screen.queryByText(/would be refused/)).not.toBeInTheDocument();
      expect(screen.queryByText(/could not be checked/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Issue to athlete' })).toBeEnabled();
    });

    it('untested drills not checked (the plan could not run): the one sentence says so, also in the confirm step, and names none', async () => {
      mockIssuePage({ refused: null, untested: null });

      await chooseAndAsk('ath-1');

      expect(screen.getByText('Issue Boxing Fundamentals 60 to Dana Reyes as one workout?')).toBeInTheDocument();
      expect(screen.getAllByText(NOT_CHECKED)).toHaveLength(1);
      expect(screen.queryByText(/has not been floor-tested by a coach of this gym:|have not been floor-tested by a coach of this gym:/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Confirm issue' })).toBeEnabled();
    });

    it('an untested list that was read and is empty says nothing; one that was not read is never taken for empty', async () => {
      mockIssuePage({ refused: [], untested: [] });
      const picker = await openTemplate();
      fireEvent.change(picker, { target: { value: 'ath-1' } });
      expect(screen.queryByText(NOT_CHECKED)).not.toBeInTheDocument();
      cleanup();

      mockIssuePage({ refused: [], untested: { unexpected: true } });
      const again = await openTemplate();
      fireEvent.change(again, { target: { value: 'ath-1' } });
      expect(screen.getByText(NOT_CHECKED)).toBeInTheDocument();
    });

    it('a check that could not run says so and leaves Issue to the server', async () => {
      mockIssuePage({ refused: null });

      const picker = await openTemplate();
      fireEvent.change(picker, { target: { value: 'ath-1' } });

      expect(screen.getByText(NOT_CHECKED)).toBeInTheDocument();
      expect(screen.queryByText(/would be refused/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Issue to athlete' })).toBeEnabled();
    });
  });

  describe('nothing is sent before the coach confirms', () => {
    it('the Issue button is disabled until an athlete is chosen', async () => {
      mockIssuePage();

      const picker = await openTemplate();
      expect(screen.getByRole('button', { name: 'Issue to athlete' })).toBeDisabled();

      fireEvent.change(picker, { target: { value: 'ath-2' } });
      expect(screen.getByRole('button', { name: 'Issue to athlete' })).toBeEnabled();
    });

    it('choosing an athlete and tapping Issue asks first: it names the template and the athlete, and sends nothing', async () => {
      const fetchMock = mockIssuePage();

      await chooseAndAsk('ath-2');

      expect(
        screen.getByText('Issue Boxing Fundamentals 60 to Sam Okafor as one workout?'),
      ).toBeInTheDocument();
      expect(issuePosts(fetchMock)).toHaveLength(0);
    });

    it('during the confirm step the Issue button stays in its place, disabled: a double tap cannot land on Confirm', async () => {
      const fetchMock = mockIssuePage();

      await chooseAndAsk();

      const issueButton = screen.getByRole('button', { name: 'Issue to athlete' });
      expect(issueButton).toBeDisabled();
      // It comes before Confirm in the document, where it was a moment ago.
      const confirm = screen.getByRole('button', { name: 'Confirm issue' });
      expect(issueButton.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(issueButton);
      expect(issuePosts(fetchMock)).toHaveLength(0);
    });

    it('Cancel sends nothing and goes back to the first step', async () => {
      const fetchMock = mockIssuePage();

      await chooseAndAsk();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(issuePosts(fetchMock)).toHaveLength(0);
      expect(screen.queryByRole('button', { name: 'Confirm issue' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Issue to athlete' })).toBeEnabled();
    });
  });

  describe('confirming', () => {
    it('sends ONE POST naming the open template and the chosen athlete, with the session cookie', async () => {
      const fetchMock = mockIssuePage({ issue: () => statusResponse(201, ISSUED_BODY) });

      await issueTo('ath-1');
      await screen.findByText(/Issued to Dana Reyes/);

      const posts = issuePosts(fetchMock);
      expect(posts).toHaveLength(1);
      const init = posts[0][1] as RequestInit;
      expect(init.method).toBe('POST');
      expect(init.credentials).toBe('include');
      expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
      expect(JSON.parse(String(init.body))).toEqual({ template_id: 'wt-1', athlete_id: 'ath-1', request_key: expect.any(String) });
    });

    it('while the issue is running every control is disabled, and a second tap sends nothing more', async () => {
      let answer: (response: Response) => void = () => {};
      const pending = new Promise<Response>((resolve) => {
        answer = resolve;
      });
      const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(ISSUE_URL)) return pending;
        if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
        if (url.includes('template_id')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS] });
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      await issueTo();

      const running = await screen.findByRole('button', { name: 'Issuing...' });
      expect(running).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
      expect(screen.getByLabelText('Athlete')).toBeDisabled();
      expect(running).toHaveAttribute('aria-busy', 'true');
      fireEvent.click(running);
      fireEvent.click(running);
      expect(issuePosts(fetchMock)).toHaveLength(1);

      await act(async () => {
        answer(statusResponse(201, ISSUED_BODY));
        await pending;
      });
      expect(await screen.findByText(/Issued to Dana Reyes/)).toBeInTheDocument();
      expect(issuePosts(fetchMock)).toHaveLength(1);
    });
  });

  describe('an issue that is running keeps its screen until it answers', () => {
    it('no template can be opened while an issue runs, so its answer always has somewhere to land', async () => {
      let answer: (response: Response) => void = () => {};
      const pending = new Promise<Response>((resolve) => {
        answer = resolve;
      });
      const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(ISSUE_URL)) return pending;
        if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
        if (url.includes('template_id')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      await issueTo();
      await screen.findByRole('button', { name: 'Issuing...' });
      // Edit too: the form would take the place of the issue and its answer (ED-UI PR2).
      expect(screen.getByRole('button', { name: 'Edit: Boxing Fundamentals 60' })).toBeDisabled();

      const openButtons = () => [
        screen.getByRole('button', { name: 'Showing template' }),
        screen.getByRole('button', { name: 'Open template' }),
      ];
      for (const button of openButtons()) expect(button).toBeDisabled();
      const detailReads = () => fetchMock.mock.calls.filter((call) => String(call[0]).includes('template_id')).length;
      const before = detailReads();
      for (const button of openButtons()) fireEvent.click(button);
      expect(detailReads()).toBe(before);

      await act(async () => {
        answer(statusResponse(201, ISSUED_BODY));
        await pending;
      });

      // The answer is on screen, and the other template can be opened again.
      expect(await issuedStatus()).toHaveTextContent('Issued to Dana Reyes: 2 Coach Cards.');
      expect(screen.getByRole('button', { name: 'Open template' })).toBeEnabled();
    });

    it('two template reads that overlap: a late answer to the first never swaps the template under the issue control', async () => {
      // Tap A (slow), tap B (answers), pick an athlete and reach the confirm
      // step on B. Then A's answer arrives late. The screen must still be B's.
      let answerFirst: (response: Response) => void = () => {};
      const first = new Promise<Response>((resolve) => {
        answerFirst = resolve;
      });
      const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(ISSUE_URL)) return statusResponse(201, ISSUED_BODY);
        if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
        if (url.includes('template_id=wt-1')) return first;
        if (url.includes('template_id=wt-2')) return jsonResponse({ template: CONDITIONING_ADV, items: [item({ template_id: 'wt-2' })] });
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      render(<CoachWorkoutTemplatesPage />);
      const openButtons = await screen.findAllByRole('button', { name: 'Open template' });
      fireEvent.click(openButtons[0]);
      fireEvent.click(screen.getByRole('button', { name: 'Open template' }));
      fireEvent.change(await screen.findByLabelText('Athlete'), { target: { value: 'ath-1' } });
      fireEvent.click(screen.getByRole('button', { name: 'Issue to athlete' }));
      const sentence = 'Issue Conditioning Circuit 45 to Dana Reyes as one workout?';
      expect(screen.getByText(sentence)).toBeInTheDocument();

      await act(async () => {
        answerFirst(jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] }));
        await first;
      });

      // Still the second template: heading, confirm sentence, and what Confirm sends.
      expect(screen.getByRole('heading', { level: 2, name: 'Conditioning Circuit 45' })).toBeInTheDocument();
      expect(screen.getByText(sentence)).toBeInTheDocument();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Confirm issue' }));
      });
      await issuedStatus();
      const posts = issuePosts(fetchMock);
      expect(posts).toHaveLength(1);
      expect(JSON.parse(String((posts[0] as unknown as [unknown, RequestInit])[1].body))).toEqual({ template_id: 'wt-2', athlete_id: 'ath-1', request_key: expect.any(String) });
    });

    it('a late FAILED answer to an earlier read does not close the template that is open', async () => {
      let answerFirst: (response: Response) => void = () => {};
      const first = new Promise<Response>((resolve) => {
        answerFirst = resolve;
      });
      const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
        if (url.includes('template_id=wt-1')) return first;
        if (url.includes('template_id=wt-2')) return jsonResponse({ template: CONDITIONING_ADV, items: [item({ template_id: 'wt-2' })] });
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      render(<CoachWorkoutTemplatesPage />);
      fireEvent.click((await screen.findAllByRole('button', { name: 'Open template' }))[0]);
      fireEvent.click(screen.getByRole('button', { name: 'Open template' }));
      await screen.findByLabelText('Athlete');

      await act(async () => {
        answerFirst(jsonResponse({}, false));
        await first;
      });

      expect(screen.getByRole('heading', { level: 2, name: 'Conditioning Circuit 45' })).toBeInTheDocument();
      expect(screen.getByLabelText('Athlete')).toBeInTheDocument();
      expect(screen.queryByText(/could not be opened/i)).not.toBeInTheDocument();
    });

    it('a showing template with no steps has no control to protect, so it can still be re-read', async () => {
      const fetchMock = mockIssuePage({ items: [] });

      render(<CoachWorkoutTemplatesPage />);
      fireEvent.click(await screen.findByRole('button', { name: /open template/i }));
      await screen.findByText('This template has no items yet.');
      const showing = screen.getByRole('button', { name: 'Showing template' });
      expect(showing).toBeEnabled();
      const reads = () => fetchMock.mock.calls.filter((call) => String(call[0]).includes('template_id')).length;
      const before = reads();
      fireEvent.click(showing);

      await waitFor(() => expect(reads()).toBe(before + 1));
    });

    it('the template already showing cannot be re-opened by a stray tap, which would wipe the result being read', async () => {
      const fetchMock = mockIssuePage({ issue: () => statusResponse(201, ISSUED_BODY) });

      await issueTo();
      await issuedStatus();
      const showing = screen.getByRole('button', { name: 'Showing template' });
      expect(showing).toBeDisabled();
      const detailReads = fetchMock.mock.calls.filter((call) => String(call[0]).includes('template_id')).length;
      fireEvent.click(showing);

      expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes('template_id'))).toHaveLength(detailReads);
      expect(screen.getByRole('status')).toHaveTextContent('Issued to Dana Reyes: 2 Coach Cards.');
    });
  });

  describe('what came back', () => {
    it('issued: how many Coach Cards, and that the athlete sees one workout', async () => {
      mockIssuePage({ issue: () => statusResponse(201, ISSUED_BODY) });

      await issueTo();

      const status = await issuedStatus();
      expect(status).toHaveTextContent('Issued to Dana Reyes: 2 Coach Cards.');
      expect(status).toHaveTextContent(
        'The athlete sees this as one workout: each step in your order, with its block and contact level, and scale level when set. Step notes are not sent to the athlete.',
      );
      // STEPNOTE-1: the athlete is never sent a step note, so the result never says they get one.
      expect(status).not.toHaveTextContent(/contact level and note/);
      // Nothing about the Coach Cards screen: an admin can issue here, and an
      // admin's issue is on nobody's Coach Cards screen.
      expect(status).not.toHaveTextContent(/not carried|separate card|Coach Cards screen/);
      // Nothing adopted and nobody held: neither line is drawn.
      expect(status).not.toHaveTextContent(/Adopted for this gym/);
      expect(status).not.toHaveTextContent(/training hold/i);
      // The confirm step is over.
      expect(screen.queryByRole('button', { name: 'Confirm issue' })).not.toBeInTheDocument();
    });

    it('one step is one Coach Card, in the singular', async () => {
      mockIssuePage({ issue: () => statusResponse(201, { ...ISSUED_BODY, steps: [ISSUED_BODY.steps[0]] }) });

      await issueTo();

      expect(await issuedStatus()).toHaveTextContent('Issued to Dana Reyes: 1 Coach Card.');
    });

    it('with no step list in the answer the count comes from what the server says it created', async () => {
      const withoutSteps: Record<string, unknown> = { ...ISSUED_BODY, created: { assignments: 3, adopted_drills: 0 } };
      delete withoutSteps.steps;
      mockIssuePage({ issue: () => statusResponse(201, withoutSteps) });

      await issueTo();

      expect(await issuedStatus()).toHaveTextContent('Issued to Dana Reyes: 3 Coach Cards.');
    });

    it('an answer that gives no count is still an issue, and says the count could not be read rather than 0', async () => {
      mockIssuePage({ issue: () => statusResponse(201, { ok: true }) });

      await issueTo();

      const status = await issuedStatus();
      expect(status).toHaveTextContent('Issued to Dana Reyes. The number of Coach Cards could not be read.');
      expect(status).not.toHaveTextContent(/0 Coach Cards/);
    });

    it('a 201 whose body cannot be read IS an issue: said as issued, details unread, and not to issue it again', async () => {
      // The route answers 201 only after its transaction commits. Reading this
      // as "nothing was issued" is how an athlete ends up with every card twice.
      mockIssuePage({
        issue: () => ({ ok: true, status: 201, json: async () => { throw new Error('not json'); } }) as unknown as Response,
      });

      await issueTo();

      const status = await issuedStatus();
      expect(status).toHaveTextContent(
        "Issued to Dana Reyes, but the details could not be read here. Check the athlete's Coach Cards rather than issuing it again.",
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByText(/Nothing was issued/)).not.toBeInTheDocument();
    });

    it('names the drills the gym adopted on the way', async () => {
      mockIssuePage({
        issue: () => statusResponse(201, {
          ...ISSUED_BODY,
          adopted_drills: [
            { drill_id: 'op-1', reference_drill_id: 'ref-1', name: 'Touch to Reposition' },
            { drill_id: 'op-2', reference_drill_id: 'ref-2', name: 'Pivot Out' },
          ],
        }),
      });

      await issueTo();

      expect(await issuedStatus()).toHaveTextContent('Adopted for this gym: Touch to Reposition, Pivot Out.');
    });

    it('names a drill moved to the newer version on its own line, never as adopted (OD-2026-10-08-008 D1)', async () => {
      mockIssuePage({
        issue: () => statusResponse(201, {
          ...ISSUED_BODY,
          adopted_drills: [],
          updated_drills: [
            { drill_id: 'op-1-v2', reference_drill_id: 'ref-1-v2', name: 'Touch to Reposition', updated_from_drill_id: 'op-1' },
          ],
        }),
      });

      await issueTo();

      const status = await issuedStatus();
      expect(status).toHaveTextContent('Moved to the newer version: Touch to Reposition.');
      expect(status).not.toHaveTextContent(/Adopted for this gym/);
    });

    it('a training hold is said beside the result, and says the issue was NOT blocked', async () => {
      mockIssuePage({
        issue: () => statusResponse(201, {
          ...ISSUED_BODY,
          hold_warning: {
            hold_id: 'hold-1',
            scope: 'contact_only',
            reason_category: 'medical',
            athlete_explanation: 'Resting this week.',
            lift_condition_text: 'Cleared by the coach.',
            expires_at: null,
          },
        }),
      });

      await issueTo();

      const status = await issuedStatus();
      // Issued all the same.
      expect(status).toHaveTextContent('Issued to Dana Reyes: 2 Coach Cards.');
      expect(status).toHaveTextContent(
        "This athlete has an active training hold (CONTACT WORK). Issuing was NOT blocked; confirm the hold's scope covers these drills.",
      );
      // The category and the staff-facing texts are not repeated here.
      expect(status).not.toHaveTextContent(/medical|Resting this week|Cleared by the coach/);
    });

    it.each([
      ['the server could not read the hold', 'unreadable'],
      ['a hold this screen cannot read', { scope: 'something_new' }],
      ['a hold answer that is not an object', 7],
    ] as Array<[string, unknown]>)('%s is shown as unknown, never as no hold', async (_label, holdWarning) => {
      mockIssuePage({ issue: () => statusResponse(201, { ...ISSUED_BODY, hold_warning: holdWarning }) });

      await issueTo();

      const status = await issuedStatus();
      expect(status).toHaveTextContent(
        'Whether this athlete is under a training hold could not be read; check the training holds record.',
      );
      expect(status).not.toHaveTextContent(/has an active training hold/);
    });

    it('refused: the server sentence, then every named drill with its steps and reason, and nothing claimed issued', async () => {
      mockIssuePage({ issue: () => statusResponse(409, REFUSED_BODY) });

      await issueTo();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(REFUSED_BODY.error);
      const rows = within(alert).getAllByRole('listitem');
      expect(rows.map((row) => row.textContent)).toEqual([
        'Slip Rope Shuffle (step 2): It has no stop rules.',
        'Jab Ladder (steps 3, 5): This gym already has a drill named "Jab Ladder", so this one cannot be adopted under that name.',
      ]);
      expect(screen.queryByText(/Issued to/)).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
    });

    it('a refusal with a typed step, and with entries this screen cannot read, is still drawn: nothing crashes the page', async () => {
      mockIssuePage({
        issue: () => statusResponse(409, {
          error: 'Nothing was issued. Cannot be assigned as they stand: Jump rope, easy.',
          code: 'WORKOUT_TEMPLATE_ISSUE_REFUSED',
          drills: [
            { steps: [2], drill_id: null, name: 'Jump rope, easy', reason: 'This step is typed text, not a drill from the library, so it cannot be assigned.' },
            null,
            { name: 'No Steps Listed', reason: 'It has no stop rules.' },
            { steps: [4], name: '   ' },
            'not an object',
          ],
        }),
      });

      await issueTo();

      const alert = await screen.findByRole('alert');
      expect(within(alert).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
        'Jump rope, easy (step 2): This step is typed text, not a drill from the library, so it cannot be assigned.',
        'No Steps Listed: It has no stop rules.',
        'A step with no name (step 4)',
      ]);
    });

    it('a refusal with no drill list still shows the server sentence', async () => {
      mockIssuePage({
        issue: () => statusResponse(409, { error: 'Nothing was issued.', code: 'WORKOUT_TEMPLATE_ISSUE_REFUSED' }),
      });

      await issueTo();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Nothing was issued.');
      expect(within(alert).queryAllByRole('listitem')).toHaveLength(0);
    });

    // The server refused before or inside the write: nothing exists, and the screen may say so.
    const NOT_ISSUED: Array<[string, () => Response, string]> = [
      [
        'an athlete or template the server will not name (404)',
        () => statusResponse(404, { error: 'Not found' }),
        'That athlete or template could not be found, or you can no longer reach that athlete. Nothing was issued.',
      ],
      [
        'a conflict that already says nothing was issued keeps the words the server used',
        () => statusResponse(409, {
          error: 'The drill library changed while this template was being issued. Nothing was issued; try again.',
          code: 'WORKOUT_TEMPLATE_ISSUE_STATE_CHANGED',
        }),
        'The drill library changed while this template was being issued. Nothing was issued; try again.',
      ],
      [
        'a conflict that does not say so has it added',
        () => statusResponse(409, { error: 'This workout template has no steps to issue.', code: 'WORKOUT_TEMPLATE_EMPTY' }),
        'This workout template has no steps to issue. Nothing was issued.',
      ],
      [
        'a drill retired in the meantime (400), in the words the server used',
        () => statusResponse(400, {
          error: 'That drill is not an active drill in this gym, so it cannot be assigned.',
          code: 'DRILL_NOT_ASSIGNABLE',
        }),
        'That drill is not an active drill in this gym, so it cannot be assigned. Nothing was issued.',
      ],
      [
        'a 400 whose sentence has no full stop still reads as two sentences',
        () => statusResponse(400, { error: 'Missing athlete_id' }),
        'Missing athlete_id. Nothing was issued.',
      ],
      [
        'a 400 with nothing to read',
        () => ({ ok: false, status: 400, json: async () => { throw new Error('not json'); } }) as unknown as Response,
        'The template could not be issued. Nothing was issued.',
      ],
      [
        'a session that has ended (401)',
        () => statusResponse(401, { error: 'Unauthorized' }),
        'You are signed out, so nothing was issued. Sign in again.',
      ],
      [
        'a role that may not issue (403)',
        () => statusResponse(403, { error: 'Forbidden' }),
        'This account may not issue templates. Nothing was issued.',
      ],
    ];

    it.each(NOT_ISSUED)('not issued -- %s', async (_label, issue, message) => {
      mockIssuePage({ issue });

      await issueTo();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(message);
      expect(alert.textContent).toBe(message);
      expect(screen.queryByText(/Issued to/)).not.toBeInTheDocument();
    });

    // The answer does not say which way it went. The write may have landed, so
    // the screen must not say it did not -- and must not repeat a server error.
    const CANNOT_TELL: Array<[string, () => Response]> = [
      ['a server error (500)', () => statusResponse(500, { error: 'relation "pilot.drills" does not exist' })],
      ['a gateway error with no JSON (502)', () => ({ ok: false, status: 502, json: async () => { throw new Error('<html>'); } }) as unknown as Response],
      ['too many requests (429)', () => statusResponse(429, { error: 'Too many requests' })],
      ['a 200 that is not the route\'s own 201 (a sign-in page, a proxy)', () => ({ ok: true, status: 200, json: async () => { throw new Error('<html>'); } }) as unknown as Response],
      ['a 200 with a JSON body that is still not a 201', () => statusResponse(200, ISSUED_BODY)],
    ];

    it.each(CANNOT_TELL)('cannot tell -- %s: said as unknown, never as issued and never as nothing issued', async (_label, issue) => {
      mockIssuePage({ issue });

      await issueTo();

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(UNKNOWN_SENTENCE);
      expect(screen.queryByText(/Nothing was issued/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Issued to/)).not.toBeInTheDocument();
      expect(screen.queryByText(/does not exist|Too many requests/)).not.toBeInTheDocument();
    });

    it('no answer at all: says it may or may not have been issued, and to check before trying again', async () => {
      mockIssuePage({
        issue: () => {
          throw new TypeError('Failed to fetch');
        },
      });

      await issueTo();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(
        "No answer came back, so this template may or may not have been issued. Check the athlete's Coach Cards before trying again.",
      );
      expect(alert).not.toHaveTextContent(/Nothing was issued/);
      // The controls come back; the coach is not left on a dead screen.
      await waitFor(() => expect(screen.getByRole('button', { name: 'Issue to athlete' })).toBeEnabled());
    });
  });

  describe('focus follows the step, so each one is read out and nobody is dropped at the top of the page', () => {
    it('tapping Issue moves focus to the confirm sentence; Cancel returns it to the Issue button', async () => {
      mockIssuePage();

      await chooseAndAsk();
      expect(
        screen.getByText('Issue Boxing Fundamentals 60 to Dana Reyes as one workout?'),
      ).toHaveFocus();

      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByRole('button', { name: 'Issue to athlete' })).toHaveFocus();
    });

    it('asking again for another athlete moves focus to the NEW confirm sentence', async () => {
      mockIssuePage();

      await chooseAndAsk('ath-1');
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-2' } });
      fireEvent.click(screen.getByRole('button', { name: 'Issue to athlete' }));

      expect(
        screen.getByText('Issue Boxing Fundamentals 60 to Sam Okafor as one workout?'),
      ).toHaveFocus();
    });

    it.each([
      ['an issue', () => statusResponse(201, ISSUED_BODY)],
      ['a refusal', () => statusResponse(409, REFUSED_BODY)],
      ['an answer that cannot be told', () => statusResponse(500, {})],
    ] as Array<[string, () => Response]>)('when %s lands, focus is on the result', async (_label, issue) => {
      mockIssuePage({ issue });

      await issueTo();
      await waitFor(() => expect(screen.getByRole('status').parentElement).toHaveFocus());
    });
  });

  describe('a refusal or failure is boxed and bold, not the body ink, and not the medical-stop colour', () => {
    // `.t-body` sets its own colour in the unlayered sheet, which outranks a
    // Tailwind colour utility. So the error text must NOT wear t-body, or it
    // renders exactly like a success. And it must not wear --locked, which
    // means a medical stop and nothing else (AGENT_KERNEL.md): an ordinary
    // refusal is brass-boxed and bold, and its words say what happened.
    it.each([
      ['a refusal', () => statusResponse(409, REFUSED_BODY), REFUSED_BODY.error],
      ['a failure', () => statusResponse(404, {}), 'That athlete or template could not be found, or you can no longer reach that athlete. Nothing was issued.'],
    ] as Array<[string, () => Response, string]>)('%s', async (_label, issue, sentence) => {
      mockIssuePage({ issue });

      await issueTo();

      const text = await screen.findByText(sentence);
      expect(text).toHaveClass('border-[color:var(--brass-300)]', 'font-semibold', 'text-[length:var(--t-md)]');
      expect(text).not.toHaveClass('t-body');
      expect(text.className).not.toMatch(/locked/);
    });
  });

  describe('a result belongs to the question that was asked', () => {
    it('a stray tap on Issue, then Cancel, does not erase the result: it goes only when a new issue is sent', async () => {
      const fetchMock = mockIssuePage({ issue: () => statusResponse(201, ISSUED_BODY) });

      await issueTo('ath-1');
      await issuedStatus();
      fireEvent.click(screen.getByRole('button', { name: 'Issue to athlete' }));
      expect(screen.getByRole('status')).toHaveTextContent('Issued to Dana Reyes: 2 Coach Cards.');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(screen.getByRole('status')).toHaveTextContent('Issued to Dana Reyes: 2 Coach Cards.');
      expect(issuePosts(fetchMock)).toHaveLength(1);
    });

    it('when a second issue is sent, the first result leaves the screen at once: it is not left standing as the answer to the new one', async () => {
      let sends = 0;
      let answer: (response: Response) => void = () => {};
      const pending = new Promise<Response>((resolve) => {
        answer = resolve;
      });
      const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(ISSUE_URL)) {
          sends += 1;
          return sends === 1 ? statusResponse(201, ISSUED_BODY) : pending;
        }
        if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
        if (url.includes('template_id')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS] });
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      await issueTo('ath-1');
      await issuedStatus();
      fireEvent.click(screen.getByRole('button', { name: 'Issue to athlete' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Confirm issue' }));
      });

      await screen.findByRole('button', { name: 'Issuing...' });
      expect(screen.getByRole('status')).toBeEmptyDOMElement();

      await act(async () => {
        answer(statusResponse(409, REFUSED_BODY));
        await pending;
      });
      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED_BODY.error);
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
    });

    it('choosing a different athlete closes the confirm step, so Confirm can never send the athlete picked before', async () => {
      const fetchMock = mockIssuePage();

      await chooseAndAsk('ath-1');
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-2' } });

      expect(screen.queryByRole('button', { name: 'Confirm issue' })).not.toBeInTheDocument();
      expect(screen.queryByText(/to Dana Reyes\?/)).not.toBeInTheDocument();
      expect(issuePosts(fetchMock)).toHaveLength(0);
    });

    it('choosing a different athlete clears the result', async () => {
      mockIssuePage({ issue: () => statusResponse(201, ISSUED_BODY) });

      await issueTo('ath-1');
      await screen.findByText(/Issued to Dana Reyes/);
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-2' } });

      expect(screen.queryByText(/Issued to/)).not.toBeInTheDocument();
    });

    it('opening another template starts clean: no athlete chosen, no result from the last one', async () => {
      mockIssuePage({
        templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV],
        issue: () => statusResponse(409, REFUSED_BODY),
      });

      await issueTo('ath-1');
      await screen.findByRole('alert');
      fireEvent.click(screen.getByRole('button', { name: 'Open template' }));

      const picker = await screen.findByLabelText('Athlete');
      await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Conditioning Circuit 45' })).toBeInTheDocument());
      expect(picker).toHaveValue('');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Issue to athlete' })).toBeDisabled();
    });
  });

  describe('gym-floor sizes (Law 5), by the classes that carry them', () => {
    // What this can prove: the control sits on the kiosk surface and every
    // control wears the 55px classes; no text inside steps below the 19.1px
    // voice. What it cannot: the rendered pixels on a tablet. That needs eyes.
    it('the whole control is on the kiosk surface, the picker and every button on the 55px classes', async () => {
      mockIssuePage({ issue: () => statusResponse(409, REFUSED_BODY) });

      await chooseAndAsk();

      const surface = screen.getByRole('heading', { name: 'Issue to athlete' }).closest('[data-surface="kiosk"]');
      expect(surface).not.toBeNull();
      const control = surface as HTMLElement;
      expect(within(control).getByLabelText('Athlete')).toHaveClass('select', 'input--kiosk');
      const buttons = within(control).getAllByRole('button');
      expect(buttons.map((button) => button.textContent)).toEqual(['Issue to athlete', 'Confirm issue', 'Cancel']);
      for (const button of buttons) expect(button).toHaveClass('btn', 'btn--kiosk');

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Confirm issue' }));
      });
      await screen.findByRole('alert');
      expect(within(control).getByRole('button', { name: 'Issue to athlete' })).toHaveClass('btn', 'btn--kiosk');

      // No element in the control pins a size under the kiosk floor: not a
      // small rung of the ladder, not a pixel size, not an inline style.
      const smaller = Array.from(control.querySelectorAll('*')).filter((element) =>
        /--t-(xs|sm)\b|\btext-(xs|sm)\b|text-\[[\d.]/.test(element.getAttribute('class') ?? '')
        || (element.getAttribute('style') ?? '').includes('font-size'));
      expect(smaller).toHaveLength(0);
      // And every piece of text in it sits in an element that carries a floored voice or the floor itself.
      const textHolders = Array.from(control.querySelectorAll('p, li, label, h3'));
      expect(textHolders.length).toBeGreaterThan(0);
      for (const holder of textHolders) {
        expect(holder.getAttribute('class') ?? '').toMatch(/\bt-(body|label)\b|text-\[length:var\(--t-md\)\]/);
      }
    });
  });

  // P14 notes on a sparring-level workout (lane BB2-FU, FU-7; plan PR #2379 Q2 A).
  describe('the notes a sparring-level workout answers with', () => {
    const NOTE = {
      key: 'not_covered_usab', athlete_id: 'ath-1', text: 'No USA Boxing membership is recorded.', sources: ['Test source'],
      display: 'full', event_id: '00000000-0000-4000-8000-000000000003',
    };

    it('the notes show after the issue, on the floor surface, the seen tap on the 55px class and the text on floored voices', async () => {
      mockIssuePage({ issue: () => statusResponse(201, { ...ISSUED_BODY, app_notes: { notes: [NOTE], unchecked: [] } }) });

      await issueTo();

      await issuedStatus();
      const notes = await screen.findByTestId('issue-app-notes');
      expect(within(notes).getByText('No USA Boxing membership is recorded.')).toBeInTheDocument();
      // Information beside the result, never inside the status region (the cards are not read out twice).
      expect(within(screen.getByRole('status')).queryByText('No USA Boxing membership is recorded.')).toBeNull();
      expect(notes.closest('[data-surface="kiosk"]')).not.toBeNull();
      expect(within(notes).getByRole('button', { name: /seen/i })).toHaveClass('btn');
      const textHolders = Array.from(notes.querySelectorAll('p, li, label, h3'));
      expect(textHolders.length).toBeGreaterThan(0);
      // .t-eyebrow, .t-label and .t-body are each raised to 19.1px on the kiosk surface (src/design/kioskTypeFloor.test.ts).
      for (const holder of textHolders) expect(holder.getAttribute('class') ?? '').toMatch(/\bt-(body|label|eyebrow)\b/);
    });

    it('below sparring the answer has no app_notes, and nothing is shown', async () => {
      mockIssuePage({ issue: () => statusResponse(201, ISSUED_BODY) });

      await issueTo();

      await issuedStatus();
      expect(screen.queryByTestId('issue-app-notes')).toBeNull();
    });

    it('app_notes null says the notes could not be checked, never none', async () => {
      mockIssuePage({ issue: () => statusResponse(201, { ...ISSUED_BODY, app_notes: null }) });

      await issueTo();

      await issuedStatus();
      expect(within(screen.getByTestId('issue-app-notes')).getByTestId('app-notes-not-checked')).toBeInTheDocument();
    });

    it('a repeat (its first answer may never have arrived) says the notes could not be checked', async () => {
      mockIssuePage({
        issue: () => statusResponse(200, {
          ok: true, already_issued: true, athlete_id: 'ath-1', issue_id: ISSUED_BODY.issue_id,
          template: ISSUED_BODY.template, step_count: 2, app_notes: null,
        }),
      });

      await issueTo();

      await issuedStatus();
      expect(within(screen.getByTestId('issue-app-notes')).getByTestId('app-notes-not-checked')).toBeInTheDocument();
    });

    it('a 201 whose body cannot be read says the notes could not be checked', async () => {
      mockIssuePage({
        issue: () => ({ ok: true, status: 201, json: async () => { throw new Error('not json'); } }) as unknown as Response,
      });

      await issueTo();

      await issuedStatus();
      expect(within(screen.getByTestId('issue-app-notes')).getByTestId('app-notes-not-checked')).toBeInTheDocument();
    });
  });
  // ONE PRESS, ONE ISSUE (lane P7c, PR F). Every issue goes out with a request
  // key. The key is kept until the server says what became of THAT request
  // (issued, already issued, or the key refused as another workout's), so
  // pressing again sends the SAME key and the server answers with the first
  // issue. A refusal given before the server looked at the key keeps it too:
  // it says nothing about an earlier press that may have landed.
  describe('the request key: pressing again after no answer cannot issue the workout twice', () => {
    const ALREADY_BODY = {
      ok: true,
      already_issued: true,
      athlete_id: 'ath-1',
      issue_id: ISSUED_BODY.issue_id,
      template: ISSUED_BODY.template,
      step_count: 2,
    };
    const NO_ANSWER = (): Response => {
      throw new TypeError('Failed to fetch');
    };

    /** The page with the issue POST answered by each of `answers` in turn. */
    function mockIssues(answers: Array<() => Response>) {
      let sends = 0;
      return mockIssuePage({
        issue: () => {
          const answer = answers[sends];
          sends += 1;
          if (!answer) throw new Error('test bug: more issues were sent than this case answers');
          return answer();
        },
      });
    }

    const keysSent = (fetchMock: jest.Mock): unknown[] =>
      issuePosts(fetchMock).map((call) => (JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>).request_key);

    /** Presses Issue and Confirm again for the athlete already chosen. */
    async function issueAgain() {
      await waitFor(() => expect(screen.getByRole('button', { name: 'Issue to athlete' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: 'Issue to athlete' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Confirm issue' }));
      });
    }

    it('an issue is sent with a key: text, not blank, at most 200 characters', async () => {
      const fetchMock = mockIssues([() => statusResponse(201, ISSUED_BODY)]);

      await issueTo();
      await issuedStatus();

      const [key] = keysSent(fetchMock);
      expect(typeof key).toBe('string');
      expect((key as string).trim().length).toBeGreaterThan(0);
      expect((key as string).length).toBeLessThanOrEqual(200);
    });

    it('no answer, then pressed again: the same key goes out, and the answer says it was issued once', async () => {
      const fetchMock = mockIssues([NO_ANSWER, () => statusResponse(200, ALREADY_BODY)]);

      await issueTo();
      await screen.findByRole('alert');
      await issueAgain();

      const status = await issuedStatus();
      const [first, second] = keysSent(fetchMock);
      expect(second).toBe(first);
      expect(status).toHaveTextContent('Issued to Dana Reyes: 2 Coach Cards.');
      expect(status).toHaveTextContent('Your earlier try had gone through. This press did not issue it again.');
      // Still said: what the athlete sees. Not said: anything adopted (this press adopted nothing).
      expect(status).toHaveTextContent('The athlete sees this as one workout');
      expect(status).not.toHaveTextContent(/Adopted for this gym/);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('an ordinary issue does not say anything about an earlier try', async () => {
      mockIssues([() => statusResponse(201, ISSUED_BODY)]);

      await issueTo();

      expect(await issuedStatus()).not.toHaveTextContent(/earlier try|issue it again/);
    });

    const KEPT: Array<[string, () => Response]> = [
      ['no answer', NO_ANSWER],
      ['a server error', () => statusResponse(500, { error: 'Internal server error' })],
      ['a status this screen does not know', () => statusResponse(302, {})],
      ['a 200 that does not say it was already issued', () => statusResponse(200, { ok: true })],
      ['a 200 whose body cannot be read', () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }) as unknown as Response],
    ];

    it.each(KEPT)('after %s the key is kept: the next press sends it again', async (_label, unknownAnswer) => {
      const fetchMock = mockIssues([unknownAnswer, () => statusResponse(201, ISSUED_BODY)]);

      await issueTo();
      // Not read as issued, and not read as "nothing was issued".
      const alert = await screen.findByRole('alert');
      expect(alert).not.toHaveTextContent(/Nothing was issued/);
      expect(screen.queryByText(/^Issued to /)).not.toBeInTheDocument();
      await issueAgain();
      await issuedStatus();

      const [first, second] = keysSent(fetchMock);
      expect(typeof first).toBe('string');
      expect(second).toBe(first);
    });

    // Answers that refuse THIS press and say nothing about an earlier one
    // that may have landed.
    const REFUSALS: Array<[string, () => Response]> = [
      ['a refusal that names drills (409)', () => statusResponse(409, REFUSED_BODY)],
      ['a template no longer in use (409)', () => statusResponse(409, { error: 'This workout template is no longer in use, so it cannot be issued.', code: 'WORKOUT_TEMPLATE_NOT_CURRENT' })],
      ['a drill library that changed (409)', () => statusResponse(409, { error: 'The drill library changed while this template was being issued. Nothing was issued; try again.', code: 'WORKOUT_TEMPLATE_ISSUE_STATE_CHANGED' })],
      ['a 409 with no code', () => statusResponse(409, {})],
      ['a 400', () => statusResponse(400, { error: 'Missing athlete_id' })],
      ['a 401 (signed out)', () => statusResponse(401, {})],
      ['a 403', () => statusResponse(403, {})],
      ['a 404 (the athlete can no longer be reached)', () => statusResponse(404, {})],
    ];

    it.each(REFUSALS)('after %s the key is kept: if the press before it had landed, the next press is answered with that issue', async (_label, refusal) => {
      const fetchMock = mockIssues([NO_ANSWER, refusal, () => statusResponse(200, ALREADY_BODY)]);

      await issueTo();
      await screen.findByRole('alert');
      await issueAgain();
      // The refusal is said as it always was.
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/nothing was issued/i));
      await issueAgain();

      const status = await issuedStatus();
      const [first, second, third] = keysSent(fetchMock);
      expect(typeof first).toBe('string');
      expect(second).toBe(first);
      expect(third).toBe(first);
      expect(status).toHaveTextContent('Your earlier try had gone through. This press did not issue it again.');
    });

    const SETTLED: Array<[string, () => Response]> = [
      ['an issue (201)', () => statusResponse(201, ISSUED_BODY)],
      ['an "already issued" (200)', () => statusResponse(200, ALREADY_BODY)],
      ['the key refused as another workout\'s (409)', () => statusResponse(409, { error: 'This request was already used to issue a different workout.', code: 'WORKOUT_ISSUE_REQUEST_KEY_REUSED' })],
    ];

    it.each(SETTLED)('%s says what became of this request: the next press is a new issue with a new key', async (_label, settledAnswer) => {
      const fetchMock = mockIssues([settledAnswer, () => statusResponse(201, ISSUED_BODY)]);

      await issueTo();
      await waitFor(() => expect(screen.getByRole('status').textContent !== '' || screen.queryByRole('alert') !== null).toBe(true));
      await issueAgain();
      await issuedStatus();

      const [first, second] = keysSent(fetchMock);
      expect(typeof first).toBe('string');
      expect(typeof second).toBe('string');
      expect(second).not.toBe(first);
    });

    it('issuing the same template twice on purpose is still two issues: two presses after "issued" are two keys, and neither is called a repeat', async () => {
      const fetchMock = mockIssues([() => statusResponse(201, ISSUED_BODY), () => statusResponse(201, ISSUED_BODY)]);

      await issueTo();
      await issuedStatus();
      await issueAgain();

      const status = await issuedStatus();
      const [first, second] = keysSent(fetchMock);
      expect(second).not.toBe(first);
      expect(status).toHaveTextContent('Issued to Dana Reyes: 2 Coach Cards.');
      expect(status).not.toHaveTextContent(/earlier try|issue it again/);
    });

    it('the key refused as another workout\'s is said in the server\'s words, as nothing issued', async () => {
      mockIssues([() => statusResponse(409, { error: 'This request was already used to issue a different workout.', code: 'WORKOUT_ISSUE_REQUEST_KEY_REUSED' })]);

      await issueTo();

      expect(await screen.findByRole('alert')).toHaveTextContent('This request was already used to issue a different workout. Nothing was issued.');
    });

    it('a key belongs to the open template: the same athlete under another template is sent a different key', async () => {
      const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(ISSUE_URL)) throw new TypeError('Failed to fetch');
        if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
        if (url.includes('template_id=wt-2')) return jsonResponse({ template: CONDITIONING_ADV, items: [item({ template_id: 'wt-2' })] });
        if (url.includes('template_id')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
      });
      global.fetch = fetchMock as unknown as typeof fetch;
      const pressIssue = async () => {
        fireEvent.change(await screen.findByLabelText('Athlete'), { target: { value: 'ath-1' } });
        fireEvent.click(screen.getByRole('button', { name: 'Issue to athlete' }));
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Confirm issue' }));
        });
        await screen.findByRole('alert');
      };

      render(<CoachWorkoutTemplatesPage />);
      fireEvent.click((await screen.findAllByRole('button', { name: 'Open template' }))[0]);
      await pressIssue();
      // The other template: the issue control is taken down and put up again.
      fireEvent.click(screen.getByRole('button', { name: 'Open template' }));
      await screen.findByRole('heading', { level: 2, name: 'Conditioning Circuit 45' });
      await pressIssue();

      const bodies = issuePosts(fetchMock).map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>);
      expect(bodies.map((body) => body.template_id)).toEqual(['wt-1', 'wt-2']);
      expect(typeof bodies[0].request_key).toBe('string');
      expect(typeof bodies[1].request_key).toBe('string');
      expect(bodies[1].request_key).not.toBe(bodies[0].request_key);
    });

    it('opening another template and coming back sends the SAME key: the press that got no answer is still the one being retried', async () => {
      // The issue control is taken down when another template opens. The keys
      // are the page's, so they are still there when the coach comes back.
      let sends = 0;
      const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(ISSUE_URL)) {
          sends += 1;
          if (sends === 1) throw new TypeError('Failed to fetch');
          return sends === 2 ? statusResponse(200, ALREADY_BODY) : statusResponse(201, ISSUED_BODY);
        }
        if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
        if (url.includes('template_id=wt-2')) return jsonResponse({ template: CONDITIONING_ADV, items: [item({ template_id: 'wt-2' })] });
        if (url.includes('template_id')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
        return jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
      });
      global.fetch = fetchMock as unknown as typeof fetch;
      const pressIssue = async () => {
        fireEvent.change(await screen.findByLabelText('Athlete'), { target: { value: 'ath-1' } });
        fireEvent.click(screen.getByRole('button', { name: 'Issue to athlete' }));
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Confirm issue' }));
        });
      };

      render(<CoachWorkoutTemplatesPage />);
      fireEvent.click((await screen.findAllByRole('button', { name: 'Open template' }))[0]);
      await pressIssue();
      await screen.findByRole('alert');

      // Away to the other template: the first one's issue control is gone.
      fireEvent.click(screen.getByRole('button', { name: 'Open template' }));
      await screen.findByRole('heading', { level: 2, name: 'Conditioning Circuit 45' });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      // And back.
      fireEvent.click(screen.getByRole('button', { name: 'Open template' }));
      await screen.findByRole('heading', { level: 2, name: 'Boxing Fundamentals 60' });
      await pressIssue();

      const status = await issuedStatus();
      expect(status).toHaveTextContent('Your earlier try had gone through. This press did not issue it again.');
      const bodies = () => issuePosts(fetchMock).map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>);
      expect(bodies().map((body) => body.template_id)).toEqual(['wt-1', 'wt-1']);
      expect(typeof bodies()[0].request_key).toBe('string');
      expect(bodies()[1].request_key).toBe(bodies()[0].request_key);

      // That answer settled it: the next press is a new issue with a new key.
      await issueAgain();
      await waitFor(() => expect(bodies()).toHaveLength(3));
      expect(bodies()[2].request_key).not.toBe(bodies()[0].request_key);
    });

    it('each athlete has its own key, and an unanswered one is still that athlete\'s after choosing someone else and coming back', async () => {
      const fetchMock = mockIssues([NO_ANSWER, NO_ANSWER, () => statusResponse(200, ALREADY_BODY)]);

      await issueTo('ath-1');
      await screen.findByRole('alert');
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-2' } });
      await issueAgain();
      await screen.findByRole('alert');
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
      await issueAgain();
      await issuedStatus();

      const bodies = issuePosts(fetchMock).map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>);
      expect(bodies.map((body) => body.athlete_id)).toEqual(['ath-1', 'ath-2', 'ath-1']);
      expect(bodies[1].request_key).not.toBe(bodies[0].request_key);
      expect(bodies[2].request_key).toBe(bodies[0].request_key);
    });

    it('an answer that settles one issue ends only that issue\'s key: another athlete\'s unanswered press is still retried with its own', async () => {
      const fetchMock = mockIssues([NO_ANSWER, () => statusResponse(201, ISSUED_BODY), () => statusResponse(200, ALREADY_BODY)]);

      // Dana's press gets no answer; Sam's is issued; then back to Dana.
      await issueTo('ath-1');
      await screen.findByRole('alert');
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-2' } });
      await issueAgain();
      await screen.findByText(/^Issued to Sam Okafor/);
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
      await issueAgain();
      await screen.findByText(/^Issued to Dana Reyes/);

      const bodies = issuePosts(fetchMock).map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>);
      expect(bodies.map((body) => body.athlete_id)).toEqual(['ath-1', 'ath-2', 'ath-1']);
      expect(typeof bodies[0].request_key).toBe('string');
      // Sam's answer did not take Dana's key with it.
      expect(bodies[2].request_key).toBe(bodies[0].request_key);
      expect(bodies[1].request_key).not.toBe(bodies[0].request_key);
    });

    it('"already issued" with no step count says the count could not be read, never 0', async () => {
      const withoutCount: Record<string, unknown> = { ...ALREADY_BODY };
      delete withoutCount.step_count;
      mockIssues([() => statusResponse(200, withoutCount)]);

      await issueTo();

      const status = await issuedStatus();
      expect(status).toHaveTextContent('Issued to Dana Reyes. The number of Coach Cards could not be read.');
      expect(status).toHaveTextContent('Your earlier try had gone through. This press did not issue it again.');
      expect(status).not.toHaveTextContent(/0 Coach Cards/);
    });

    it('"already issued" still says the training hold: the first answer may never have arrived', async () => {
      mockIssues([() => statusResponse(200, { ...ALREADY_BODY, hold_warning: { hold_id: 'hold-1', scope: 'contact_only' } })]);

      await issueTo();

      const status = await issuedStatus();
      expect(status).toHaveTextContent('This athlete has an active training hold (CONTACT WORK). Issuing was NOT blocked');
    });

    describe('pending issue key survives a reload', () => {
      it('no answer, the page is reloaded, the retry sends the same key', async () => {
        const fetchMock = mockIssues([NO_ANSWER, () => statusResponse(200, ALREADY_BODY)]);

        await issueTo();
        await screen.findByRole('alert');
        expect(window.sessionStorage.length).toBe(1);
        cleanup(); // the reload: the old page and its in-memory keys are gone

        // A reload: a fresh page, a fresh in-memory Map, the same tab.
        await issueTo();
        await issuedStatus();

        const [one, two] = keysSent(fetchMock);
        expect(typeof one).toBe('string');
        expect(two).toBe(one);
      });

      it('a settled answer removes the stored key, so the next press is a new issue', async () => {
        const fetchMock = mockIssues([() => statusResponse(201, ISSUED_BODY), () => statusResponse(201, ISSUED_BODY)]);

        await issueTo();
        await issuedStatus();
        expect(window.sessionStorage.length).toBe(0);
        cleanup(); // the reload: the old page and its in-memory keys are gone

        await issueTo();
        await issuedStatus();
        const [one, two] = keysSent(fetchMock);
        expect(two).not.toBe(one);
      });

      it('storage that throws falls back to the key held in memory', async () => {
        const getItem = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
        try {
          const fetchMock = mockIssues([NO_ANSWER, () => statusResponse(200, ALREADY_BODY)]);
          await issueTo();
          await screen.findByRole('alert');
          await issueAgain();
          await issuedStatus();
          const [one, two] = keysSent(fetchMock);
          expect(typeof one).toBe('string');
          expect(two).toBe(one);
        } finally {
          getItem.mockRestore();
          setItem.mockRestore();
        }
      });

      it('an already-issued answer removes the stored key too', async () => {
        mockIssues([NO_ANSWER, () => statusResponse(200, ALREADY_BODY)]);

        await issueTo();
        await screen.findByRole('alert');
        expect(window.sessionStorage.length).toBe(1);
        await issueAgain();
        await issuedStatus();

        expect(window.sessionStorage.length).toBe(0);
      });

      it('a blank stored key, or one of another template, is not sent', async () => {
        window.sessionStorage.setItem('ppbf.workoutIssueKey:' + JSON.stringify(['wt-1', 'ath-1']), '   ');
        window.sessionStorage.setItem('ppbf.workoutIssueKey:' + JSON.stringify(['wt-2', 'ath-1']), 'other-templates-key');
        const fetchMock = mockIssues([() => statusResponse(201, ISSUED_BODY)]);

        await issueTo('ath-1');
        await issuedStatus();

        const [key] = keysSent(fetchMock) as string[];
        expect(key.trim()).not.toBe('');
        expect(key).not.toBe('other-templates-key');
      });

      it('a stored key of another athlete is not reused, and a blank or over-long one is ignored', async () => {
        window.sessionStorage.setItem('ppbf.workoutIssueKey:' + JSON.stringify(['wt-1', 'ath-2']), 'other-athletes-key');
        window.sessionStorage.setItem('ppbf.workoutIssueKey:' + JSON.stringify(['wt-1', 'ath-1']), 'x'.repeat(201));
        const fetchMock = mockIssues([() => statusResponse(201, ISSUED_BODY)]);

        await issueTo('ath-1');
        await issuedStatus();

        const [key] = keysSent(fetchMock) as string[];
        expect(key).not.toBe('other-athletes-key');
        expect(key.length).toBeLessThanOrEqual(200);
      });
    });

    it('where the browser cannot make a random id no key is sent, and the issue goes out as it always did', async () => {
      // Shadowed on the object for this case only; deleting the shadow gives the real one back.
      const cryptoObject = globalThis.crypto as unknown as Record<string, unknown>;
      Object.defineProperty(cryptoObject, 'randomUUID', { value: undefined, configurable: true });
      try {
        const fetchMock = mockIssues([() => statusResponse(201, ISSUED_BODY)]);

        await issueTo();
        await issuedStatus();

        const [post] = issuePosts(fetchMock);
        expect(JSON.parse(String((post[1] as RequestInit).body))).toEqual({ template_id: 'wt-1', athlete_id: 'ath-1' });
      } finally {
        delete cryptoObject.randomUUID;
      }
      expect(typeof globalThis.crypto.randomUUID).toBe('function');
    });
  });
});

// Jason, 2026-10-11: "B" (issue #1473). A workout issues with untested drills,
// and the coach is told which, twice: in the confirm step before issuing and in
// the result after. Plain body text: no alert, no alarm colour, no new control.
describe('drills no coach of this gym has floor-tested', () => {
  const TWO = [
    { reference_drill_id: 'ref-2', name: 'Slip Rope Shuffle', steps: [2] },
    { reference_drill_id: 'ref-5', name: 'Catch and Return', steps: [1, 3] },
  ];
  const TWO_SENTENCE = 'These drills have not been floor-tested by a coach of this gym: Slip Rope Shuffle, Catch and Return.';

  it('are named in the confirm step, before issuing, as plain text beside the same two buttons', async () => {
    const fetchMock = mockIssuePage({ untested: TWO });

    await chooseAndAsk();

    const sentence = screen.getByText(TWO_SENTENCE);
    expect(sentence.tagName).toBe('P');
    expect(sentence).toHaveClass('t-body');
    expect(sentence).not.toHaveClass('font-semibold');
    expect(sentence.closest('[role="alert"]')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // Confirm issue is still the next press: no extra control, no box to tick.
    const control = screen.getByRole('heading', { name: 'Issue to athlete' }).closest('[data-surface="kiosk"]') as HTMLElement;
    expect(within(control).getAllByRole('button').map((button) => button.textContent))
      .toEqual(['Issue to athlete', 'Confirm issue', 'Cancel']);
    expect(within(control).queryByRole('checkbox')).toBeNull();
    // Named before anything was sent.
    expect(issuePosts(fetchMock)).toHaveLength(0);
  });

  it('one drill is named in the singular', async () => {
    mockIssuePage({ untested: [TWO[0]] });

    await chooseAndAsk();

    expect(screen.getByText('This drill has not been floor-tested by a coach of this gym: Slip Rope Shuffle.')).toBeTruthy();
  });

  it('says nothing when every drill is floor-tested, or when the read sent no list', async () => {
    mockIssuePage({ untested: [] });
    await chooseAndAsk();
    expect(screen.queryByText(/floor-tested/)).toBeNull();
  });

  it('a reader whose answer carries no list (the field is absent) is shown no sentence', async () => {
    mockIssuePage();
    await chooseAndAsk();
    expect(screen.queryByText(/floor-tested/)).toBeNull();
  });

  it('are named again in the issued result, from the server answer', async () => {
    mockIssuePage({
      untested: TWO,
      issue: () => statusResponse(201, { ...ISSUED_BODY, untested_drills: TWO }),
    });

    await issueTo();

    const status = await issuedStatus();
    const sentence = within(status).getByText(TWO_SENTENCE);
    expect(sentence).toHaveClass('t-body');
    expect(sentence).not.toHaveClass('font-semibold');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the result names what the server says, not what the confirm step showed', async () => {
    mockIssuePage({
      untested: TWO,
      issue: () => statusResponse(201, { ...ISSUED_BODY, untested_drills: [] }),
    });

    await issueTo();

    const status = await issuedStatus();
    expect(within(status).queryByText(/floor-tested/)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// MAKE A SESSION SCRIPT (lane L1): the page's second write. The control's own
// answers are in MakeSessionScript.test.tsx; these pin where the page puts it.
// ---------------------------------------------------------------------------
describe('make a session plan from an open template', () => {
  function templateFetch(items: unknown[]) {
    const posts: Array<Record<string, unknown>> = [];
    mockFetch((url, init) => {
      if (url.includes('/api/pilot/coach/athletes')) return jsonResponse({ ok: true, items: [] });
      if (url.includes('/api/pilot/session-scripts')) {
        posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return {
          ok: true,
          status: 201,
          json: async () => ({ script: { script_id: 'scr-9', name: 'Boxing Fundamentals 60', blocks: [{}] } }),
        } as Response;
      }
      return url.includes('template_id')
        ? jsonResponse({ template: BOXING_FUNDAMENTALS, items })
        : jsonResponse({ templates: [BOXING_FUNDAMENTALS] });
    });
    return posts;
  }

  it('is offered on an open template with blocks, and makes the script from THAT template', async () => {
    const posts = templateFetch([item()]);
    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));

    fireEvent.click(await screen.findByRole('button', { name: 'Make a session plan' }));

    expect(await screen.findByText('Made the session plan Boxing Fundamentals 60: 1 block.')).toBeInTheDocument();
    expect(posts).toEqual([{ template_id: 'wt-1' }]);
    expect(screen.getByRole('link', { name: 'Open it in Session Plans' }))
      .toHaveAttribute('href', '/coach/session-scripts?script=scr-9');
  });

  it('is not offered on a template with no blocks, which could not be delivered', async () => {
    templateFetch([]);
    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));

    await screen.findByText('This template has no items yet.');
    expect(screen.queryByRole('button', { name: 'Make a session plan' })).toBeNull();
  });

  it('keeps the other templates closed while a script is being made, so its answer has somewhere to land', async () => {
    let finish: ((value: Response) => void) | null = null;
    mockFetch((url) => {
      if (url.includes('/api/pilot/coach/athletes')) return jsonResponse({ ok: true, items: [] });
      if (url.includes('/api/pilot/session-scripts')) {
        return new Promise<Response>((resolve) => { finish = resolve; }) as unknown as Response;
      }
      return url.includes('template_id')
        ? jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] })
        : jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
    });
    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: /open template/i }))[0]);

    fireEvent.click(await screen.findByRole('button', { name: 'Make a session plan' }));

    await screen.findByRole('button', { name: 'Making...' });
    for (const open of screen.getAllByRole('button', { name: /open template|showing template/i })) {
      expect(open).toBeDisabled();
    }
    expect(screen.getByRole('button', { name: 'Edit: Boxing Fundamentals 60' })).toBeDisabled();
    await act(async () => {
      finish?.({ ok: true, status: 201, json: async () => ({ script: { script_id: 'scr-9', name: 'X', blocks: [] } }) } as Response);
    });
    expect(await screen.findByText(/Made the session plan X/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /open template/i }).some((open) => !(open as HTMLButtonElement).disabled)).toBe(true);
  });

  it('says in the header that a session plan can be made from a template', async () => {
    mockFetch(() => jsonResponse({ templates: [] }));
    render(<CoachWorkoutTemplatesPage />);

    expect(await screen.findByText(/or to make a session plan from\s+it/i)).toBeInTheDocument();
  });
});

// LC-09. "FOOTWORK -- YOUTH_AND_ADULT -- 45 MIN".
describe('the age group on a template row', () => {
  it('reads in words, not in code form', async () => {
    mockFetch(() => jsonResponse({ templates: [{ ...BOXING_FUNDAMENTALS, age_band: 'YOUTH_AND_ADULT' }] }));

    render(<CoachWorkoutTemplatesPage />);

    expect(await screen.findByText(/youth and adult/)).toBeTruthy();
    expect(screen.queryByText(/YOUTH_AND_ADULT/)).toBeNull();
  });
});

// A template's difficulty and length may be "not set" (Jason, 2026-12-04: "showing "not set" for length and
// difficulty"; lane NOTSET). The page says so in those words, and never "null", "undefined", "0 min" or
// "Not written yet" for either. session_type and intent stay NOT NULL (OD-2026-11-17-001); a reader that met
// an empty one must still show a clean line and open.
describe('a template row with fields left empty', () => {
  const NOT_SET_TEMPLATE = { ...BOXING_FUNDAMENTALS, difficulty: null, duration_minutes: null };
  const cardOf = async (name: string) => (await screen.findByText(name)).closest('article') as HTMLElement;

  it('the card says "difficulty not set" and "length not set", and still opens', async () => {
    mockFetch(() => jsonResponse({ templates: [NOT_SET_TEMPLATE] }));

    render(<CoachWorkoutTemplatesPage />);

    const card = await cardOf('Boxing Fundamentals 60');
    expect(within(card).getByText('difficulty not set')).toHaveClass('plaque');
    expect(within(card).getByText('group class -- 11-14 -- length not set')).toBeInTheDocument();
    expect(card.textContent).not.toMatch(/null|undefined|0 min|Not written yet/);
    expect(within(card).getByRole('button', { name: 'Open template' })).toBeEnabled();
  });

  it('one set and one not: each says what it is', async () => {
    mockFetch(() => jsonResponse({ templates: [
      { ...BOXING_FUNDAMENTALS, difficulty: 'elite', duration_minutes: null },
      { ...BOXING_FUNDAMENTALS, template_id: 'wt-2', lineage_id: 'lin-2', name: 'Open rounds', difficulty: null, duration_minutes: 45 },
    ] }));

    render(<CoachWorkoutTemplatesPage />);

    const elite = await cardOf('Boxing Fundamentals 60');
    expect(within(elite).getByText('elite')).toHaveClass('plaque');
    expect(within(elite).getByText('group class -- 11-14 -- length not set')).toBeInTheDocument();
    const open = await cardOf('Open rounds');
    expect(within(open).getByText('difficulty not set')).toHaveClass('plaque');
    expect(within(open).getByText('group class -- 11-14 -- 45 min')).toBeInTheDocument();
  });

  it('the opened template lists Difficulty and Minutes as "not set"; an empty intent still reads "Not written yet"', async () => {
    mockFetch((url) => (url.includes('template_id')
      ? jsonResponse({ template: { ...NOT_SET_TEMPLATE, intent: '' }, items: [item()] })
      : jsonResponse({ templates: [NOT_SET_TEMPLATE] })));

    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));
    await screen.findByText('Rope intervals');

    const fact = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling as HTMLElement;
    expect(fact('Difficulty')).toHaveTextContent(/^not set$/);
    expect(fact('Minutes')).toHaveTextContent(/^not set$/);
    expect(fact('Intent')).toHaveTextContent(/^Not written yet$/);
  });

  it('shows no stray separators when the session type is blank, and an empty intent says so', async () => {
    mockFetch(() => jsonResponse({ templates: [{ ...NOT_SET_TEMPLATE, session_type: '', intent: '' }] }));

    render(<CoachWorkoutTemplatesPage />);

    const card = await cardOf('Boxing Fundamentals 60');
    expect(card.textContent).not.toMatch(/null|undefined/);
    expect(within(card).getByText('11-14 -- length not set')).toBeInTheDocument();
    // The blank intent says so rather than leaving the card looking complete.
    expect(within(card).getByText('Not written yet')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Open template' })).toBeEnabled();
  });

  it('keeps the full line when every field is there', async () => {
    mockFetch(() => jsonResponse({ templates: [BOXING_FUNDAMENTALS] }));

    render(<CoachWorkoutTemplatesPage />);

    expect(await screen.findByText('group class -- 11-14 -- 60 min')).toBeInTheDocument();
    expect(screen.getByText('beginner')).toHaveClass('plaque');
  });
});

// The medical-stop colour (--locked) means a medical stop and nothing else
// (AGENT_KERNEL.md, OD-2026-09-29-001). Nothing on this page is one.
describe('ordinary errors on this page', () => {
  it('a failed load is said in a plain boxed alert, not the medical-stop colour', async () => {
    mockFetch(() => jsonResponse({ error: 'boom' }, false));
    render(<CoachWorkoutTemplatesPage />);

    const message = await screen.findByText('The workout templates could not be loaded.');
    expect(message.className).not.toMatch(/locked/);
    expect(message.parentElement?.className).toMatch(/border-\[color:var\(--brass-300\)\]/);
  });

  it('no part of the page or its Make control names the medical-stop token', () => {
    // A source check on purpose: it covers the alerts no case here renders.
    const fs = jest.requireActual('node:fs') as typeof import('node:fs');
    const path = jest.requireActual('node:path') as typeof import('node:path');
    for (const file of ['page.tsx', 'MakeSessionScript.tsx']) {
      expect(fs.readFileSync(path.join(__dirname, file), 'utf8')).not.toMatch(/var\(--locked/);
    }
  });
});

// Staging dry run, 2026-11-19 (lane U2, PR 4f): about 130 templates in one
// list with no way to look one up, and an opened template drawn below the
// whole list while its button only changed its words.
describe('finding a template, and the open one drawn under its own card', () => {
  const YOUTH_FOOTWORK = {
    ...BOXING_FUNDAMENTALS,
    template_id: 'wt-3',
    lineage_id: 'lin-3',
    name: 'Youth Footwork 30',
    age_band: '8-10',
    duration_minutes: 30,
    intent: 'Ladders and pivots.',
  };

  function listAndDetail() {
    return mockFetch((url) => {
      if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
      if (url.includes('template_id=wt-2')) return jsonResponse({ template: CONDITIONING_ADV, items: [item({ template_id: 'wt-2' })] });
      if (url.includes('template_id')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
      return jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV, YOUTH_FOOTWORK] });
    });
  }

  const cardNames = () => Array.from(document.querySelectorAll('article h3')).map((heading) => heading.textContent);
  const cardFor = (name: string) => screen.getByText(name, { selector: 'article h3' }).closest('article') as HTMLElement;
  const findBox = () => screen.getByLabelText('Find a template');
  const type = (value: string) => fireEvent.change(findBox(), { target: { value } });

  it('every word typed must appear, in any order and any case; the count says how many match', async () => {
    listAndDetail();
    render(<CoachWorkoutTemplatesPage />);
    await screen.findByText('Youth Footwork 30');
    expect(screen.getByText('3 templates.')).toBeInTheDocument();

    type('CONDITIONING');
    expect(cardNames()).toEqual(['Conditioning Circuit 45']);
    expect(screen.getByText('1 of 3 templates match.')).toBeInTheDocument();

    type('8-10 beginner');
    expect(cardNames()).toEqual(['Youth Footwork 30']);

    // The session type's underscores read as spaces, as the card prints it.
    type('group class');
    expect(cardNames()).toEqual(['Boxing Fundamentals 60', 'Youth Footwork 30']);
  });

  it('no match is said as no match, never as an empty catalog, and clearing the box brings every card back', async () => {
    listAndDetail();
    render(<CoachWorkoutTemplatesPage />);
    await screen.findByText('Youth Footwork 30');

    type('zzz');
    expect(cardNames()).toEqual([]);
    expect(screen.getByText('No template matches "zzz". Clear the box to see them all.')).toBeInTheDocument();
    expect(screen.queryByText(/No workout templates are loaded/i)).not.toBeInTheDocument();

    type('');
    expect(cardNames()).toHaveLength(3);
  });

  it('the opened template is drawn right under its own card, before the next card', async () => {
    listAndDetail();
    render(<CoachWorkoutTemplatesPage />);
    await screen.findByText('Youth Footwork 30');

    fireEvent.click(within(cardFor('Conditioning Circuit 45')).getByRole('button', { name: 'Open template' }));
    await screen.findByText('Rope intervals');
    const detail = screen.getByRole('region', { name: 'Conditioning Circuit 45' });
    expect(cardFor('Conditioning Circuit 45').nextElementSibling).toBe(detail);
    expect(detail.nextElementSibling).toBe(cardFor('Youth Footwork 30'));
  });

  it("focus moves to the opened template's heading, so the coach is taken to it", async () => {
    listAndDetail();
    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open template' }))[0]);

    const heading = await screen.findByRole('heading', { level: 2, name: 'Boxing Fundamentals 60' });
    expect(heading).toHaveFocus();
  });

  it('narrowing the list never takes the open template off the screen, and its issue control is not rebuilt', async () => {
    listAndDetail();
    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open template' }))[0]);
    const picker = (await screen.findByLabelText('Athlete')) as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: 'ath-1' } });

    type('conditioning');
    expect(cardNames()).toEqual(['Boxing Fundamentals 60', 'Conditioning Circuit 45']);
    expect(screen.getByText('1 of 3 templates match. The open template stays in the list.')).toBeInTheDocument();
    // The same picker, still holding the choice: the block was moved, not remounted.
    expect(screen.getByLabelText('Athlete')).toBe(picker);
    expect(picker.value).toBe('ath-1');
  });

  it('a template opened from the address keeps its issue result when the list arrives afterwards', async () => {
    // Review finding, 2026-11-19: the block used to sit in its own slot until
    // the list arrived and then move into the list, which rebuilt it -- the
    // "Issued to" result vanished and the request key was already spent, so a
    // second press was a second real issue to the athlete.
    let releaseList: () => void = () => {};
    const listGate = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(ISSUE_URL)) return statusResponse(201, ISSUED_BODY);
      if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
      if (url.includes('template_id')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
      await listGate;
      return jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
    }) as unknown as typeof fetch;
    window.history.pushState({}, '', '/coach/workout-templates?template=wt-1');
    try {
      render(<CoachWorkoutTemplatesPage />);
      const picker = (await screen.findByLabelText('Athlete')) as HTMLSelectElement;
      fireEvent.change(picker, { target: { value: 'ath-1' } });
      fireEvent.click(screen.getByRole('button', { name: 'Issue to athlete' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Confirm issue' }));
      });
      expect(await issuedStatus()).toHaveTextContent('Issued to Dana Reyes');

      await act(async () => {
        releaseList();
        await listGate;
      });
      await screen.findByText('Conditioning Circuit 45', { selector: 'article h3' });

      expect(screen.getByLabelText('Athlete')).toBe(picker);
      expect(screen.getByRole('status')).toHaveTextContent('Issued to Dana Reyes');
      // And it now sits under its own card.
      expect(cardFor('Boxing Fundamentals 60').nextElementSibling).toBe(
        screen.getByRole('region', { name: 'Boxing Fundamentals 60' }),
      );
    } finally {
      window.history.pushState({}, '', '/coach/workout-templates');
    }
  });

  it('opened from the address before the list, the template is brought back into view when the list moves it under its card', async () => {
    let releaseList: () => void = () => {};
    const listGate = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(ATHLETES_URL)) return jsonResponse({ ok: true, items: ATHLETES });
      if (url.includes('template_id')) return jsonResponse({ template: CONDITIONING_ADV, items: [item({ template_id: 'wt-2' })] });
      await listGate;
      return jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
    }) as unknown as typeof fetch;
    const scrolled: Element[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) {
      scrolled.push(this);
    };
    window.history.pushState({}, '', '/coach/workout-templates?template=wt-2');
    try {
      render(<CoachWorkoutTemplatesPage />);
      const heading = await screen.findByRole('heading', { level: 2, name: 'Conditioning Circuit 45' });
      expect(heading).toHaveFocus();
      scrolled.length = 0;

      await act(async () => {
        releaseList();
        await listGate;
      });
      await screen.findByText('Boxing Fundamentals 60', { selector: 'article h3' });
      expect(scrolled).toContain(heading);
      expect(heading).toHaveFocus();
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
      window.history.pushState({}, '', '/coach/workout-templates');
    }
  });

  it('a one-template catalog says "1 template.", not "1 templates."', async () => {
    mockFetch(() => jsonResponse({ templates: [BOXING_FUNDAMENTALS] }));
    render(<CoachWorkoutTemplatesPage />);
    expect(await screen.findByText('1 template.')).toBeInTheDocument();
    type('boxing');
    expect(screen.getByText('1 of 1 template matches.')).toBeInTheDocument();
  });

  it('with a template open and nothing else matching, the line says the open one is held, not that nothing matches', async () => {
    listAndDetail();
    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open template' }))[0]);
    await screen.findByText('Rope intervals');

    type('zzz');
    expect(cardNames()).toEqual(['Boxing Fundamentals 60']);
    expect(screen.getByText('0 of 3 templates match. The open template stays in the list.')).toBeInTheDocument();
    expect(screen.queryByText(/No template matches/)).not.toBeInTheDocument();
  });

  it('a template the list does not hold, opened from the address, is still shown, first', async () => {
    const ELSEWHERE = { ...BOXING_FUNDAMENTALS, template_id: 'wt-9', lineage_id: 'lin-9', name: 'Old Plan 20' };
    mockFetch((url) => (url.includes('template_id')
      ? jsonResponse({ template: ELSEWHERE, items: [item({ template_id: 'wt-9' })] })
      : jsonResponse({ templates: [BOXING_FUNDAMENTALS] })));
    window.history.pushState({}, '', '/coach/workout-templates?template=wt-9');
    try {
      render(<CoachWorkoutTemplatesPage />);
      await screen.findByText('Rope intervals');
      await screen.findByText('Boxing Fundamentals 60', { selector: 'article h3' });
      const detail = screen.getByRole('region', { name: 'Old Plan 20' });
      expect(detail.nextElementSibling).toBe(cardFor('Boxing Fundamentals 60'));
    } finally {
      window.history.pushState({}, '', '/coach/workout-templates');
    }
  });
});

// THE EDIT BUTTON (OD-2026-11-19-005, OW25-51; lane ED-UI PR2). The opened
// template offers Edit; a save is PATCH /api/pilot/workout-templates, which
// writes the next version, and the page then opens that version as the
// server answers it.
describe('Edit (lane ED-UI PR2)', () => {
  const V2 = { ...BOXING_FUNDAMENTALS, template_id: 'wt-1-v2', version: 2, supersedes_template_id: 'wt-1', intent: 'Stance and guard.' };
  // Another lineage with the same name, listed first: the current version is found by lineage, not by place or name.
  const TWIN = { ...CONDITIONING_ADV, template_id: 'wt-9', lineage_id: 'lin-9', name: BOXING_FUNDAMENTALS.name };

  /** The routes the edit touches, answering as the server does: a save makes v2, which replaces v1 in the list. */
  function editRoutes(patch?: () => Response, options: { savedAnyway?: boolean } = {}) {
    let saved = false;
    return mockFetch((url, init) => {
      if ((init?.method ?? 'GET') === 'PATCH') {
        if (patch) {
          saved = options.savedAnyway ?? false;
          return patch();
        }
        saved = true;
        return jsonResponse({ ok: true, changed: true, template_id: 'wt-1-v2', version: 2, previous_template_id: 'wt-1', edited: ['intent'] });
      }
      if (url.includes('template_id=wt-1-v2')) return jsonResponse({ template: V2, items: [item({ template_id: 'wt-1-v2' })] });
      if (url.includes('template_id=wt-1')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
      if (saved && options.savedAnyway) return jsonResponse({ templates: [TWIN, CONDITIONING_ADV, V2] });
      return jsonResponse({ templates: [saved ? V2 : BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
    });
  }
  const writesOf = (fetchMock: jest.Mock) => fetchMock.mock.calls
    .filter((call) => ((call[1] as RequestInit | undefined)?.method ?? 'GET') !== 'GET')
    .map((call) => ({ url: String(call[0]), body: JSON.parse(String((call[1] as RequestInit).body)) as unknown }));
  const openAndEdit = async () => {
    fireEvent.click((await screen.findAllByRole('button', { name: /open template/i }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: Boxing Fundamentals 60' }));
    return screen.getByRole('region', { name: 'Edit Boxing Fundamentals 60' });
  };

  it('offers Edit on the opened template; the form takes the blocks\' place, and nothing else can open meanwhile', async () => {
    editRoutes();
    render(<CoachWorkoutTemplatesPage />);
    const form = await openAndEdit();
    expect(within(form).getByLabelText('Intent')).toHaveValue('Stance, guard, and the first two punches.');
    expect(screen.queryByRole('heading', { name: 'Issue to athlete' })).not.toBeInTheDocument();
    // The other template's card too: opening it would drop the form and what was typed.
    const cards = screen.getAllByRole('button', { name: /open template|showing template/i });
    expect(cards).toHaveLength(2);
    for (const button of cards) expect(button).toBeDisabled();
  });

  it('saves the change as the next version, opens that version from the server, and says so', async () => {
    const fetchMock = editRoutes();
    render(<CoachWorkoutTemplatesPage />);
    const form = await openAndEdit();
    fireEvent.change(within(form).getByLabelText('Intent'), { target: { value: 'Stance and guard.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    const notice = await screen.findByText('Saved as version 2.');
    expect(notice).toHaveAttribute('role', 'status');
    // On the kiosk floor (55px, 19.1px), as the Issue control is.
    expect(notice.closest('[data-surface="kiosk"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Edit: Boxing Fundamentals 60' }).closest('[data-surface="kiosk"]')).not.toBeNull();
    expect(writesOf(fetchMock)).toEqual([{ url: '/api/pilot/workout-templates', body: { template_id: 'wt-1', intent: 'Stance and guard.' } }]);
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toContain('/api/pilot/workout-templates?template_id=wt-1-v2');
    expect(await screen.findByText('Stance and guard.', { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Edit Boxing Fundamentals 60' })).not.toBeInTheDocument();
  });

  it('keeps the form, locked, until the new version opens: the old version and its Issue and plan never come back meanwhile', async () => {
    let releaseList: () => void = () => {};
    let releaseDetail: () => void = () => {};
    let saved = false;
    mockFetch((url, init) => {
      if ((init?.method ?? 'GET') === 'PATCH') {
        saved = true;
        return jsonResponse({ ok: true, changed: true, template_id: 'wt-1-v2', version: 2 });
      }
      if (url.includes('template_id=wt-1-v2')) {
        const read = jsonResponse({ template: V2, items: [item({ template_id: 'wt-1-v2' })] });
        return new Promise<Response>((resolve) => { releaseDetail = () => resolve(read); }) as unknown as Response;
      }
      if (url.includes('template_id=wt-1')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
      const list = jsonResponse({ templates: [saved ? V2 : BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
      return (saved ? new Promise<Response>((resolve) => { releaseList = () => resolve(list); }) : list) as unknown as Response;
    });
    render(<CoachWorkoutTemplatesPage />);
    const form = await openAndEdit();
    fireEvent.change(within(form).getByLabelText('Intent'), { target: { value: 'Stance and guard.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(within(form).getByRole('button', { name: 'Saving…' })).toBeDisabled());
    await waitFor(() => expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled());
    expect(within(form).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('region', { name: 'Edit Boxing Fundamentals 60' })).toBe(form);
    expect(screen.queryByRole('button', { name: 'Edit: Boxing Fundamentals 60' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make a session plan' })).not.toBeInTheDocument();
    for (const open of screen.getAllByRole('button', { name: /open template|showing template/i })) expect(open).toBeDisabled();

    await act(async () => { releaseList(); });
    // The new version is being read: no form and no detail yet, and still nothing else may open (its answer would land under it).
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Edit Boxing Fundamentals 60' })).not.toBeInTheDocument());
    for (const open of screen.getAllByRole('button', { name: /open template|showing template/i })) expect(open).toBeDisabled();
    await act(async () => { releaseDetail(); });
    expect(await screen.findByText('Saved as version 2.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Edit Boxing Fundamentals 60' })).not.toBeInTheDocument();
    // The form closed with the new version, so the other template can be opened again.
    await waitFor(() => expect(screen.getAllByRole('button', { name: /open template/i }).some((open) => !(open as HTMLButtonElement).disabled)).toBe(true));
  });

  it('after an unknown outcome, a save with nothing left to send reads the template again and never says nothing changed', async () => {
    const fetchMock = editRoutes(() => ({ ok: false, status: 500, json: async () => ({ error: 'Something failed.' }) }) as Response, { savedAnyway: true });
    render(<CoachWorkoutTemplatesPage />);
    const form = await openAndEdit();
    // The unknown save did write: the list read again holds v2, and v2 is what opens.
    const detailReads = () => fetchMock.mock.calls
      .filter((call) => String(call[0]) === '/api/pilot/workout-templates?template_id=wt-1-v2' && ((call[1] as RequestInit | undefined)?.method ?? 'GET') === 'GET').length;
    fireEvent.change(within(form).getByLabelText('Intent'), { target: { value: 'Stance and guard.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await within(form).findByRole('alert');
    await waitFor(() => expect(within(form).getByRole('button', { name: 'Save' })).toBeEnabled());
    const before = detailReads();
    fireEvent.change(within(form).getByLabelText('Intent'), { target: { value: 'Stance, guard, and the first two punches.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(detailReads()).toBe(before + 1));
    expect(screen.queryByText('Nothing changed. No new version was written.')).not.toBeInTheDocument();
    expect(writesOf(fetchMock)).toHaveLength(1);
  });

  it('after an unknown outcome, a server answer of no change still reads the current version and says nothing certain', async () => {
    const answers = [
      () => ({ ok: false, status: 500, json: async () => ({ error: 'Something failed.' }) }) as Response,
      () => jsonResponse({ ok: true, changed: false, template_id: 'wt-1' }),
    ];
    const fetchMock = editRoutes(() => (answers.shift() as () => Response)(), { savedAnyway: true });
    render(<CoachWorkoutTemplatesPage />);
    const form = await openAndEdit();
    const v2Reads = () => fetchMock.mock.calls
      .filter((call) => String(call[0]) === '/api/pilot/workout-templates?template_id=wt-1-v2' && ((call[1] as RequestInit | undefined)?.method ?? 'GET') === 'GET').length;
    fireEvent.change(within(form).getByLabelText('Intent'), { target: { value: 'Stance and guard.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await within(form).findByRole('alert');
    await waitFor(() => expect(within(form).getByRole('button', { name: 'Save' })).toBeEnabled());
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(v2Reads()).toBe(1));
    expect(writesOf(fetchMock)).toHaveLength(2);
    expect(screen.queryByText('Nothing changed. No new version was written.')).not.toBeInTheDocument();
    // Not left locked: the current version can be edited, and another template opened.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit: Boxing Fundamentals 60' })).toBeEnabled());
    expect(screen.getAllByRole('button', { name: /open template/i }).some((open) => !(open as HTMLButtonElement).disabled)).toBe(true);
  });

  it('after a 409, keeps the form locked until the list read again has landed', async () => {
    let releaseList: () => void = () => {};
    let failed = false;
    mockFetch((url, init) => {
      if ((init?.method ?? 'GET') === 'PATCH') {
        failed = true;
        return { ok: false, status: 409, json: async () => ({ error: 'This template changed while it was being edited. Reload it and try again.' }) } as Response;
      }
      if (url.includes('template_id=wt-1')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()] });
      const list = jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
      return (failed ? new Promise<Response>((resolve) => { releaseList = () => resolve(list); }) : list) as unknown as Response;
    });
    render(<CoachWorkoutTemplatesPage />);
    const form = await openAndEdit();
    fireEvent.change(within(form).getByLabelText('Intent'), { target: { value: 'Stance and guard.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await within(form).findByRole('alert');
    expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(form).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await act(async () => { releaseList(); });
    await waitFor(() => expect(within(form).getByRole('button', { name: 'Cancel' })).toBeEnabled());
  });

  it('writes nothing when nothing changed, and says so; Cancel writes nothing either; focus goes back to Edit', async () => {
    const fetchMock = editRoutes();
    render(<CoachWorkoutTemplatesPage />);
    const form = await openAndEdit();
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Nothing changed. No new version was written.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit: Boxing Fundamentals 60' })).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Edit: Boxing Fundamentals 60' }));
    expect(screen.getByRole('heading', { name: 'Edit Boxing Fundamentals 60' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Rope intervals')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit: Boxing Fundamentals 60' })).toHaveFocus());
    expect(writesOf(fetchMock)).toEqual([]);
  });

  it('keeps the Issue and plan controls, and what they answered, through Edit and Cancel', async () => {
    editRoutes();
    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: /open template/i }))[0]);
    const issue = await screen.findByRole('heading', { name: 'Issue to athlete' });
    const plan = screen.getByRole('region', { name: 'Make a session plan' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit: Boxing Fundamentals 60' }));
    expect(issue).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    // The same nodes, not rebuilt: a component rebuilt starts again with no answer.
    expect(screen.getByRole('heading', { name: 'Issue to athlete' })).toBe(issue);
    expect(screen.getByRole('region', { name: 'Make a session plan' })).toBe(plan);
  });

  it('offers no Edit on a superseded version, which the route refuses to edit', async () => {
    mockFetch((url) => (url.includes('template_id')
      ? jsonResponse({ template: { ...BOXING_FUNDAMENTALS, superseded_at: '2026-11-20T00:00:00.000Z' }, items: [item()] })
      : jsonResponse({ templates: [BOXING_FUNDAMENTALS] })));
    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));
    await screen.findByText('Rope intervals');
    expect(screen.queryByRole('button', { name: 'Edit: Boxing Fundamentals 60' })).not.toBeInTheDocument();
  });

  const stale = 'This is not the current version of the template. Reload it and edit the current version.';
  it.each([
    ['a 409', 409, { error: stale, code: 'TEMPLATE_VERSION_STALE' }, stale, false],
    // A fault after the write: the list read again holds v2, not the open v1, so the open block moves to the top.
    ['a fault whose outcome is not known', 500, { error: 'Something failed.' }, 'It is not known whether this change was saved.', true],
    ['a lost answer', 0, {}, 'It is not known whether this change was saved.', false],
  ])('after %s, reads the list again, keeps what was typed, and Cancel opens the template again from the server', async (_case, status, answer, shown, savedAnyway) => {
    const fetchMock = editRoutes(() => {
      if (status === 0) throw new TypeError('Failed to fetch');
      return { ok: false, status, json: async () => answer } as Response;
    }, { savedAnyway });
    render(<CoachWorkoutTemplatesPage />);
    const form = await openAndEdit();
    const reads = (match: string) => fetchMock.mock.calls
      .filter((call) => String(call[0]) === match && ((call[1] as RequestInit | undefined)?.method ?? 'GET') === 'GET').length;
    const listReadsBefore = reads('/api/pilot/workout-templates');
    fireEvent.change(within(form).getByLabelText('Intent'), { target: { value: 'Stance and guard.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    expect(await within(form).findByRole('alert')).toHaveTextContent(shown);
    await waitFor(() => expect(reads('/api/pilot/workout-templates')).toBe(listReadsBefore + 1));
    // v1 no longer has a card of its own ("Showing template"); the form is the same one, not rebuilt.
    if (savedAnyway) await waitFor(() => expect(screen.queryByRole('button', { name: /showing template/i })).not.toBeInTheDocument());
    else expect(screen.getByRole('button', { name: /showing template/i })).toBeDisabled();
    expect(screen.getByRole('region', { name: 'Edit Boxing Fundamentals 60' })).toBe(form);
    expect(within(form).getByLabelText('Intent')).toHaveValue('Stance and guard.');
    await waitFor(() => expect(within(form).getByRole('button', { name: 'Cancel' })).toBeEnabled());
    // The current version of this template opens: v2 when the unknown save did write, else v1 (the route's "edit the current version").
    const current = `/api/pilot/workout-templates?template_id=${savedAnyway ? 'wt-1-v2' : 'wt-1'}`;
    const detailReadsBefore = reads(current);
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(reads(current)).toBe(detailReadsBefore + 1));
    if (savedAnyway) expect(await screen.findByText('Stance and guard.', { selector: 'p' })).toBeInTheDocument();
  });
});

// THE STAFF AI-DRAFT MARK ON THE OPENED TEMPLATE (lane ED-UI PR3; OW25-57,
// OD-2026-11-19-012: coaches and admins only). Q5 = A: the opened template
// shows its fields as a short list, each drafted one with the 6e mark; the name
// is the heading; coach notes and the blocks carry theirs where they are shown.
// Q4 = A: a labelled field nobody checked says so beside it; a version with no
// label row says so once. The route sends field_drafts to coaches and
// organization admins alone (route.test.ts); without it, nothing is marked.
describe('the AI-draft mark (lane ED-UI PR3)', () => {
  const MARK = 'DRAFT, FOR COACH REVIEW';
  const NOT_CHECKED = '(draft status not checked)';
  const DRAFTS = {
    name: true, session_type: true, difficulty: false, age_band: null, duration_minutes: false, intent: false,
    requires_coach_authorization: false, coach_notes: true, items: true, labelled: true,
  };

  function openWith(fieldDrafts: unknown) {
    mockFetch((url) => (url.includes('template_id')
      ? jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()], ...(fieldDrafts === undefined ? {} : { field_drafts: fieldDrafts }) })
      : jsonResponse({ templates: [BOXING_FUNDAMENTALS] })));
    render(<CoachWorkoutTemplatesPage />);
  }
  const open = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));
    return screen.findByText('Rope intervals');
  };
  const fact = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling as HTMLElement;

  it('lists the template\'s fields, and marks each drafted one where it is shown', async () => {
    openWith(DRAFTS);
    await open();
    expect(fact('Session type')).toHaveTextContent(`group class◉${MARK}`);
    expect(fact('Difficulty')).toHaveTextContent(/^beginner$/);
    expect(fact('Age group')).toHaveTextContent(`11-14${NOT_CHECKED}`);
    expect(fact('Minutes')).toHaveTextContent(/^60$/);
    expect(fact('Intent')).toHaveTextContent(/^Stance, guard, and the first two punches\.$/);
    expect(fact('Coach authorization')).toHaveTextContent(/^Not required$/);
    expect(screen.getByRole('heading', { level: 2, name: 'Boxing Fundamentals 60' }).parentElement).toHaveTextContent(MARK);
    expect(screen.getByText(/^Coach notes/)).toHaveTextContent(`Coach notes◉${MARK}`);
    expect(screen.getByRole('heading', { name: 'The blocks' }).parentElement).toHaveTextContent(MARK);
    // Name, session type, coach notes and the blocks; nothing else.
    expect(screen.getAllByText(MARK)).toHaveLength(4);
    expect(screen.getAllByText(NOT_CHECKED)).toHaveLength(1);
  });

  // One field drafted, every other field not: its mark is the only one, at its own place.
  const PLACE: Record<string, () => HTMLElement> = {
    name: () => screen.getByRole('heading', { level: 2, name: 'Boxing Fundamentals 60' }).parentElement as HTMLElement,
    session_type: () => fact('Session type'),
    difficulty: () => fact('Difficulty'),
    age_band: () => fact('Age group'),
    duration_minutes: () => fact('Minutes'),
    intent: () => fact('Intent'),
    requires_coach_authorization: () => fact('Coach authorization'),
    coach_notes: () => screen.getByText(/^Coach notes/),
    items: () => screen.getByRole('heading', { name: 'The blocks' }).parentElement as HTMLElement,
  };
  const NONE = Object.fromEntries(Object.keys(PLACE).map((field) => [field, false]));

  it.each(Object.keys(PLACE))('only %s drafted: its mark alone, at its own place', async (field) => {
    openWith({ ...NONE, [field]: true, labelled: true });
    await open();
    const marks = screen.getAllByText(MARK);
    expect(marks).toHaveLength(1);
    expect(PLACE[field]().contains(marks[0])).toBe(true);
    // No other field's place holds it.
    for (const other of Object.keys(PLACE).filter((key) => key !== field)) {
      expect(PLACE[other]()).not.toHaveTextContent(MARK);
    }
  });

  it.each([
    ['no label row', false],
    ['a read that failed', null],
  ])('a version with %s says so once, in the list, and marks nothing', async (_case, labelled) => {
    openWith({ ...DRAFTS, labelled });
    await open();
    expect(screen.queryAllByText(MARK)).toHaveLength(0);
    expect(screen.getAllByText(NOT_CHECKED)).toHaveLength(1);
  });

  it('without field_drafts (not sent to this reader) nothing is marked and nothing is said', async () => {
    openWith(undefined);
    await open();
    expect(fact('Session type')).toHaveTextContent(/^group class$/);
    expect(screen.queryAllByText(MARK)).toHaveLength(0);
    expect(screen.queryByText(NOT_CHECKED)).not.toBeInTheDocument();
  });
});

// "LOOKS RIGHT" (OD-2026-11-19-007, OW25-55; lane ED-UI PR4): beside each drafted field of the opened current
// template. A press is PATCH /api/pilot/workout-templates with looks_right alone; the version the server
// answered with then opens, as after a save.
describe('Looks right on the opened template (lane ED-UI PR4)', () => {
  const DRAFTS = {
    name: false, session_type: false, difficulty: false, age_band: false, duration_minutes: false, intent: true,
    requires_coach_authorization: false, coach_notes: false, items: true, labelled: true,
  };
  const V2 = { ...BOXING_FUNDAMENTALS, template_id: 'wt-v2', version: 2 };
  const pressFor = (name: string) => screen.queryByRole('button', { name: `Looks right: ${name}` });

  function stub(answer: (body: Record<string, unknown>) => Response | Promise<Response>, template: Record<string, unknown> = BOXING_FUNDAMENTALS) {
    const sent: Record<string, unknown>[] = [];
    const fetchMock = mockFetch((url, init) => {
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        sent.push(body);
        return answer(body) as Response;
      }
      if (url.includes('template_id=wt-v2')) return jsonResponse({ template: V2, items: [item()], field_drafts: { ...DRAFTS, intent: false } });
      if (url.includes('template_id')) return jsonResponse({ template, items: [item()], field_drafts: DRAFTS });
      return jsonResponse({ templates: [template] });
    });
    render(<CoachWorkoutTemplatesPage />);
    return { sent, fetchMock };
  }
  const open = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /open template/i }));
    return screen.findByText('Rope intervals');
  };

  it('is offered beside each drafted field, named for it, and nowhere else', async () => {
    stub(() => jsonResponse({}));
    await open();
    expect(pressFor('Intent')).toHaveTextContent(/^Looks right$/);
    expect(pressFor('The blocks')).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: /^Looks right: / })).toHaveLength(2);
  });

  it('is not offered on a superseded version', async () => {
    stub(() => jsonResponse({}), { ...BOXING_FUNDAMENTALS, superseded_at: '2026-11-01T00:00:00.000Z' });
    await open();
    expect(screen.queryAllByRole('button', { name: /^Looks right: / })).toHaveLength(0);
  });

  it('sends looks_right alone, opens the version the server answered with, and says so', async () => {
    const { sent } = stub(() => jsonResponse({ ok: true, changed: true, template_id: 'wt-v2', version: 2, edited: [], looks_right: 'intent' }));
    await open();
    fireEvent.click(pressFor('Intent')!);
    expect(await screen.findByText('Recorded as looks right. Saved as version 2.')).toHaveAttribute('role', 'status');
    expect(sent).toEqual([{ template_id: BOXING_FUNDAMENTALS.template_id, looks_right: 'intent' }]);
    await waitFor(() => expect(pressFor('Intent')).not.toBeInTheDocument());
  });

  it("shows a refusal in the server's words", async () => {
    stub(() => ({ ok: false, status: 409, json: async () => ({ error: 'This field is not marked as an AI draft on the current version. Reload the template.' }) }) as unknown as Response);
    await open();
    fireEvent.click(pressFor('Intent')!);
    const alert = (await screen.findByText(/This field is not marked as an AI draft on the current version/)).closest('[role="alert"]');
    expect(screen.queryByText(/Recorded as looks right/)).not.toBeInTheDocument();
    await waitFor(() => expect(alert).toHaveFocus());
  });

  it('leaves no alert on the next template opened', async () => {
    const other = { ...BOXING_FUNDAMENTALS, template_id: 'wt-other', lineage_id: 'lin-other', name: 'Bag Rounds 45' };
    mockFetch((url, init) => {
      if (init?.method === 'PATCH') return { ok: false, status: 400, json: async () => ({ error: 'Refused.' }) } as unknown as Response;
      if (url.includes('template_id=wt-other')) return jsonResponse({ template: other, items: [item()], field_drafts: DRAFTS });
      if (url.includes('template_id')) return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [item()], field_drafts: DRAFTS });
      return jsonResponse({ templates: [BOXING_FUNDAMENTALS, other] });
    });
    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open template' }))[0]);
    await screen.findByText('Rope intervals');
    fireEvent.click(pressFor('Intent')!);
    expect(await screen.findByText(/Refused\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open template' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Open template' }));
    await screen.findByRole('heading', { name: 'Bag Rounds 45', level: 2 });
    expect(screen.queryByText(/Refused\./)).not.toBeInTheDocument();
  });

  it('after a lost answer says only that it is not known whether the change was saved', async () => {
    stub(() => Promise.reject(new Error('network')) as unknown as Response);
    await open();
    fireEvent.click(pressFor('Intent')!);
    expect(await screen.findByText(/It is not known whether this change was saved\./)).toBeInTheDocument();
  });
});

// Lane RH-1 PR b: each step starts closed and opens in place, level by level, as on the Floor. The closed
// lines come with the detail read (closed_cards, coach and organization admin only); "Do it" reads the item's
// own drill version once, from the coach's drill read.
describe('RH-1 PR b: the steps open level by level', () => {
  const JAB = {
    organization_id: 'org-1', drill_id: 'dl-jab-v1', lineage_id: 'lin-jab', version: 1, supersedes_drill_id: null, superseded_at: null,
    name: 'Jab return v1', discipline: 'boxing', category: 'striking', difficulty: 'fundamentals', skill_id: 'SK-JAB-01',
    target_behavior: '', purpose: 'Return the hand to guard.', standard_setup: 'Partners at technical distance.',
    execution: 'Jab at the mitt.\n\nReturn the hand to the chin.', what_good_looks_like: 'Hand back before the next beat',
    what_bad_looks_like: 'Hand drops on the way back', common_errors: 'Pawing the jab', corrections: '', transfer: '',
    exit_condition: '', correction_path: '', contact_level: 'light_technical', equipment_needed: 'focus mitts',
    requires_coach_authorization: true, content_class: 'COACHING CRAFT', source_ref: null, grounding_claim_ids: [],
    field_provenance: 'PPBF source manual v3', active: true, created_by_account_id: null, created_by_role: null,
    created_at: '2026-09-16T00:00:00.000Z', updated_at: '2026-09-16T00:00:00.000Z',
    scale_levels: [], cues: [], secondary_skills: [],
    universal_stop_rules: [{ organization_id: 'org-1', universal_rule_id: 'u-1', lineage_id: 'u-1', version: 1, ordinal: 1, condition_text: 'Gym re-warm before sparring.', rule_kind: 'warmup_decay', applies_to_contact_levels: null, origin: 'universal' }],
    stop_rules: [
      { organization_id: 'org-1', stop_rule_id: 'st-1', drill_id: 'dl-jab-v1', ordinal: 1, condition_text: '[A2-070] Stop when the hand stops coming home.', scope: 'drill_specific', rule_kind: 'technique_degradation', origin: 'drill' },
      { organization_id: 'org-1', stop_rule_id: 'st-2', drill_id: 'dl-jab-v1', ordinal: 2, condition_text: 'Stop the set when the jab stops sharpening.', scope: 'drill_specific', rule_kind: 'warmup_decay', origin: 'drill' },
    ],
    field_drafts: { purpose: true, stop_rules: true, labelled: true, scale_levels: {} },
  };
  const DRILL_ITEM = item({
    item_id: 'wti-jab', ordinal: 1, block: 'skill_work', drill_id: 'dl-jab-v1', head_drill_id: 'dl-jab-v2', head_drill_name: 'Jab return',
    drill_name: 'Jab return v1', uses_older_drill_version: true, free_text_drill: '3 x 2 min', scale_level: null,
    duration_minutes: 6, contact_level: 'light_technical', coach_note: 'Call the return.', details: { duration_minutes: 8 },
  });
  const TYPED_ITEM = item({ item_id: 'wti-rope', ordinal: 2, block: 'skill_work', contact_level: 'none', coach_note: null, scale_level: null, details: {} });
  const CLOSED = {
    cards: { 'dl-jab-v1': { contact_level: 'light_technical', requires_coach_authorization: true, stop_rules: ['[A2-070] Stop when the hand stops coming home.', 'Stop the set when the jab stops sharpening.'], readiness_at_top: false, scale_levels: [], level_three_text: true, stop_rules_draft: true } },
    top: { every_drill: [{ text: 'Stop on any sign of a head injury.', contact_levels: null }], before_contact: [] },
  };

  function serve(options: { closed?: unknown; drill?: () => Response; step?: object } = {}) {
    return mockFetch((url) => {
      if (url.includes('/api/pilot/drill-library')) return options.drill ? options.drill() : jsonResponse({ drill: JAB });
      if (url.includes('template_id=wt-2')) return jsonResponse({ template: CONDITIONING_ADV, items: [], closed_cards: CLOSED });
      if (url.includes('template_id')) {
        return jsonResponse({ template: BOXING_FUNDAMENTALS, items: [{ ...DRILL_ITEM, ...options.step }, TYPED_ITEM], closed_cards: 'closed' in options ? options.closed : CLOSED });
      }
      if (url.includes('/api/pilot/coach/athletes')) return jsonResponse({ ok: true, items: [] });
      return jsonResponse({ templates: [BOXING_FUNDAMENTALS, CONDITIONING_ADV] });
    });
  }
  const drillReads = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/pilot/drill-library'));
  async function openTemplate() {
    render(<CoachWorkoutTemplatesPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: /open template/i }))[0]);
    return (await screen.findByRole('heading', { level: 5, name: 'Jab return' })).closest('li') as HTMLElement;
  }

  it('starts closed: the closed lines, the gym rules once above the list, and nothing read', async () => {
    const fetchMock = serve();
    const jab = await openTemplate();

    expect(jab).toHaveTextContent('Step 1');
    expect(jab).toHaveTextContent('6 min');
    expect(jab).toHaveTextContent('Contact: Light technical');
    expect(jab).toHaveTextContent('Uses an older drill version.');
    expect(within(jab).getByText('Coach authorization required')).toBeInTheDocument();
    // As the coach's drill read gives them: claim tags kept (Overwatch answer 1), with the AI-draft mark.
    expect(jab).toHaveTextContent('[A2-070] Stop when the hand stops coming home.');
    expect(jab).toHaveTextContent('Stop the set when the jab stops sharpening.');
    expect(jab).toHaveTextContent(`Stop rules◉${AI_DRAFT_MARK}`);
    // Level 2 and 3 lines are not on the card face.
    expect(jab).not.toHaveTextContent('3 x 2 min');
    expect(jab).not.toHaveTextContent('Call the return.');
    expect(jab).not.toHaveTextContent('Sheet says');
    expect(screen.getAllByText('Stop on any sign of a head injury.')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 4, name: 'Skill work' })).toBeInTheDocument();
    expect(drillReads(fetchMock)).toHaveLength(0);
  });

  it('a step\'s level says its block chose it', async () => {
    const level = { scale_level: 'B', is_starting_point: true, demand_description: 'Full pace.', constraint_applied: '', contact_level: 'light_technical', coach_watch_point: '' };
    serve({ step: { scale_level: 'B' }, drill: () => jsonResponse({ drill: { ...JAB, scale_levels: [level] } }) });
    const jab = await openTemplate();
    fireEvent.click(within(jab).getByRole('button', { name: 'Do it: Step 1, Jab return' }));
    const opened = (await within(jab).findByText('Full pace.')).closest('details') as HTMLDetailsElement;
    expect(opened.querySelector('summary')).toHaveTextContent('chosen for this block');
    expect(opened.querySelector('summary')).not.toHaveTextContent('set for this drill');
  });

  it('a typed step says "Contact level: not set", not its stored level', async () => {
    serve();
    await openTemplate();
    const rope = screen.getByRole('heading', { level: 5, name: 'Rope intervals' }).closest('li') as HTMLElement;
    expect(rope).toHaveTextContent('Contact level: not set');
    expect(rope).not.toHaveTextContent('Contact: None');
  });

  it('"Do it" reads the item\'s own drill version once and says which version the step opens', async () => {
    const fetchMock = serve();
    const jab = await openTemplate();

    fireEvent.click(within(jab).getByRole('button', { name: 'Do it: Step 1, Jab return' }));
    expect(await within(jab).findByText('Jab at the mitt.')).toBeInTheDocument();
    expect(String(drillReads(fetchMock)[0][0])).toContain('drill_id=dl-jab-v1');
    expect(jab).toHaveTextContent('6 min: 3 x 2 min');
    expect(jab).toHaveTextContent('Note for coaches: Call the return.');
    expect(jab).toHaveTextContent('This step opens Jab return v1, the version it was written against. '
      + 'Issuing gives the newest version when the gym runs it or can adopt it, and the workout is not issued, with this step named, when the gym retired it. '
      + 'If the newest version is withdrawn or not ready, issuing gives an older version of it that the gym runs and this workout names, '
      + 'and the workout is not issued, with this step named, when there is none.');
    // The coach's draft marks ride along in level 2: the readiness lines do not: they are said once, above the
    // steps or on the closed card (WorkoutTopRules, ClosedSafety).
    expect(within(jab).getAllByText(AI_DRAFT_MARK).length).toBeGreaterThan(1);
    expect(within(jab).queryByText('Before contact or maximal effort')).toBeNull();
    expect(within(jab).queryByText('Gym re-warm before sparring.')).toBeNull();

    fireEvent.click(within(jab).getByRole('button', { name: 'Do it: Step 1, Jab return' }));
    fireEvent.click(within(jab).getByRole('button', { name: 'Do it: Step 1, Jab return' }));
    expect(drillReads(fetchMock)).toHaveLength(1);
  });

  it('a read that fails says so, and "Try again" reads again', async () => {
    let fail = true;
    const fetchMock = serve({ drill: () => (fail ? jsonResponse({}, false) : jsonResponse({ drill: JAB })) });
    const jab = await openTemplate();

    fireEvent.click(within(jab).getByRole('button', { name: 'Do it: Step 1, Jab return' }));
    expect(await within(jab).findByText(/The drill did not load/)).toBeInTheDocument();
    fail = false;
    fireEvent.click(within(jab).getByRole('button', { name: 'Try again' }));
    expect(await within(jab).findByText('Jab at the mitt.')).toBeInTheDocument();
    expect(drillReads(fetchMock)).toHaveLength(2);
  });

  it('"Fix it, scale it" opens the drill\'s errors and the sheet\'s fields', async () => {
    serve();
    const jab = await openTemplate();

    fireEvent.click(within(jab).getByRole('button', { name: 'Fix it, scale it: Step 1, Jab return' }));
    expect(await within(jab).findByText('Pawing the jab')).toBeInTheDocument();
    expect(jab).toHaveTextContent('Sheet says 8 min (information; not timed or issued)');
  });

  it('closed lines not read: each drill step and the top say so', async () => {
    serve({ closed: null });
    const jab = await openTemplate();
    expect(jab).toHaveTextContent('The stop rules for this drill, and whether it needs coach authorization, could not be read.');
    expect(jab).not.toHaveTextContent('Ask your coach');
    expect(screen.getByText('The stop rules for every drill could not be read.')).toBeInTheDocument();
  });

  it('an open step stays open across a re-open of the same template and an edit\'s Cancel', async () => {
    const fetchMock = serve();
    let jab = await openTemplate();
    fireEvent.click(within(jab).getByRole('button', { name: 'Do it: Step 1, Jab return' }));
    await within(jab).findByText('Jab at the mitt.');

    fireEvent.click(screen.getByRole('button', { name: 'Edit: Boxing Fundamentals 60' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    jab = (await screen.findByRole('heading', { level: 5, name: 'Jab return' })).closest('li') as HTMLElement;
    expect(within(jab).getByText('Jab at the mitt.')).toBeInTheDocument();

    // Another template, then this one again: the list unmounts in between.
    fireEvent.click(screen.getByRole('button', { name: 'Open template' }));
    await screen.findByText('This template has no items yet.');
    expect(screen.queryByText('Jab at the mitt.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open template' }));
    jab = (await screen.findByRole('heading', { level: 5, name: 'Jab return' })).closest('li') as HTMLElement;
    expect(within(jab).getByText('Jab at the mitt.')).toBeInTheDocument();
    expect(drillReads(fetchMock)).toHaveLength(1);
  });
});
