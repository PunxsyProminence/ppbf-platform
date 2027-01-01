/**
 * @jest-environment jsdom
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import CoachDrillLibraryPage from './page';
import { DESIGN_SYSTEM_ENTRY, readDesignSystemCss } from '@/src/design/readDesignSystemCss';
import type { PilotSessionRole } from '@/components/usePilotSession';
import type { DrillLineageResponse } from '@/app/api/pilot/drills/lineage/route';
import type { DrillChangeProposalListResponse } from '@/app/api/pilot/drills/proposals/route';
import type { DrillChangeProposalListing, PilotDrillVersionRow } from '@/src/server/pilot/drillVersioning';
import type { GroundingEvidence } from '@/src/server/pilot/drillGroundingEvidence';
import { fullForm } from '@/src/testing/fullDrillForm';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

// The session's raw pilot role, for who is offered Adopt and Decline (#1471).
// Mocked so the session read is not one more POST in every test's writes().
let mockSessionRole: PilotSessionRole | null = 'coach';
jest.mock('@/components/usePilotSession', () => ({
  ...jest.requireActual('@/components/usePilotSession'),
  usePilotSession: () => ({ loading: false, role: mockSessionRole, organizationId: 'org-1', authProvider: null, accountId: 'acct-hidden', mustChangePin: false }),
}));

// Each read gets its own copy, as a real response would: a test that changes
// a payload later cannot reach into what the page already holds.
function jsonResponse(body: unknown, ok = true, status = 200) {
  const text = JSON.stringify(body);
  return { ok, status, json: async () => JSON.parse(text) as unknown } as Response;
}

const authored = {
  drill_id: 'authored-1',
  reference_drill_id: null,
  name: 'Corner exit',
  category: 'Footwork',
  focus: 'Leave the ropes safely.',
  difficulty: 'beginner',
  cues: ['Turn first'],
};

const reference = {
  drill_id: 'reference-1',
  name: 'Seeded jab return',
  discipline: 'boxing',
  category: 'striking',
  difficulty: 'fundamentals',
  purpose: 'Return the hand to guard.',
  standard_setup: 'Partners at technical distance.',
  equipment_needed: 'focus mitts',
  contact_level: 'light_technical',
  requires_coach_authorization: true,
};

// The coach detail shape (getDrillWithDetail): every reference column plus the
// three child sets. What the detail surface is for is showing THIS before a
// coach adopts anything.
const referenceDetail = {
  ...reference,
  organization_id: 'org-1',
  lineage_id: 'reference-1',
  version: 1,
  supersedes_drill_id: null,
  superseded_at: null,
  skill_id: 'SK-JAB-01',
  target_behavior: 'Return the hand to guard.',
  execution: 'Jab at the mitt.\n\nReturn the hand to the chin.\n\nReset the stance.',
  what_good_looks_like: 'Hand back before the next beat\nChin stays down',
  what_bad_looks_like: 'Hand drops on the way back',
  common_errors: 'Pawing the jab',
  corrections: 'Coach calls "home" on every return',
  transfer: 'Protects the chin in exchanges [A2-070]',
  content_class: 'COACHING CRAFT - PPBF source manual v3',
  source_ref: 'Punxsy_Drill_Library_Source_v3.docx',
  grounding_claim_ids: ['A2-070'],
  field_provenance: 'PPBF source manual v3',
  active: true,
  created_by_account_id: null,
  created_by_role: null,
  created_at: '2026-09-16T00:00:00.000Z',
  updated_at: '2026-09-16T00:00:00.000Z',
  scale_levels: [
    { organization_id: 'org-1', scale_id: 's-a', drill_id: 'reference-1', scale_level: 'A', is_starting_point: false, demand_description: 'Slow the pace.', constraint_applied: '', contact_level: 'light_technical', coach_watch_point: 'Is the athlete repeating it unprompted?', authoring_state: 'authored' },
    { organization_id: 'org-1', scale_id: 's-b', drill_id: 'reference-1', scale_level: 'B', is_starting_point: true, demand_description: 'The drill as designed.', constraint_applied: '', contact_level: 'light_technical', coach_watch_point: 'Can the athlete respond to one cue?', authoring_state: 'authored' },
    { organization_id: 'org-1', scale_id: 's-c', drill_id: 'reference-1', scale_level: 'C', is_starting_point: false, demand_description: 'Add a partner counter.', constraint_applied: '', contact_level: 'light_technical', coach_watch_point: 'Does the lesson survive?', authoring_state: 'authored' },
  ],
  stop_rules: [
    { organization_id: 'org-1', stop_rule_id: 'st-1', drill_id: 'reference-1', ordinal: 1, condition_text: 'Stop when fatigue breaks decision quality.', scope: 'universal', rule_kind: 'fatigue' },
    { organization_id: 'org-1', stop_rule_id: 'st-2', drill_id: 'reference-1', ordinal: 2, condition_text: 'Stop when the hand stops coming home.', scope: 'drill_specific', rule_kind: 'technique_degradation' },
  ],
  cues: [
    { organization_id: 'org-1', cue_id: 'c-1', drill_id: 'reference-1', cue_text: 'Hand home first', cue_family: 'Jab', focus_type: 'external', evidence_note: 'Coaching craft.', source_ref: null },
  ],
  secondary_skills: [],
};

const promoted = {
  drill_id: 'authored-2',
  reference_drill_id: 'reference-1',
  name: 'Seeded jab return',
  category: 'striking',
  focus: 'Return the hand to guard.',
  difficulty: 'intermediate',
  cues: ['Hand home first'],
};

// W-D4C: where a reference drill stands in this gym, as the drill-library
// route derives it and sends it beside the list.
type LifecycleState =
  | 'available'
  | 'operational'
  | 'retired'
  | 'superseded'
  | 'unavailable'
  | 'newer_version_available'
  | 'newer_version_retired';
interface Lifecycle { state: LifecycleState; operational_drill_id: string | null }
type LifecycleMap = Record<string, Lifecycle>;

const NOT_ADOPTED: Lifecycle = { state: 'available', operational_drill_id: null };
// The adopted lineage's HEAD. Deliberately not the id of any row the page can
// see, so a Retire or Restore that sends anything else is caught.
const OPERATIONAL_HEAD = 'operational-head-7';
// The gym's own drill a newer-version card names; it is in the operational list while it runs.
const operationalHead = { ...authored, drill_id: OPERATIONAL_HEAD, name: 'Seeded jab return (gym copy)', active: true };

type ReferenceRow = typeof reference;

interface RouteOptions {
  operational?: unknown[];
  references?: ReferenceRow[];
  /** Coach detail payloads by reference drill id; reference-1 is always there. */
  details?: Record<string, unknown>;
  /** The list payload's lifecycle map. `null` sends a list with no lifecycle at all. */
  lifecycle?: LifecycleMap | null;
  /** This gym's floor-tested marks by reference drill id (OD-2026-10-06-026 ruling 3). */
  floorTested?: Record<string, FloorMark>;
  onMarkFloorTested?: (body: { reference_drill_id: string }) => void;
  /** The mark LANDS and then this is the answer the page gets (see answerAfterCommit). */
  markAnswerAfterCommit?: () => Response;
  promote?: () => Response;
  onPromote?: () => void;
  patch?: (body: { drill_id: string; active: boolean; cues?: string[] }) => Response;
  /**
   * The write LANDS -- the lifecycle changes as it would -- and then this is
   * the answer the page gets: the fault or dropped connection that hides a
   * committed change.
   */
  answerAfterCommit?: () => Response;
  /** Answers the Nth read of the library list (1-based) instead, when it returns a response. */
  libraryRead?: (readNumber: number) => Response | undefined;
  /**
   * Another coach acted after the list was read: the server's lifecycle is this
   * by the time the drill's detail is read, so the detail carries the newer
   * answer, and so does every list read after it.
   */
  changedBeforeDetail?: LifecycleMap;
  /** The detail answers with the drill alone, without a lifecycle. */
  detailWithoutLifecycle?: boolean;
  /** What the detail says the drill's grounding claim ids point at (audit 2026-10-17 item 11). */
  groundingEvidence?: GroundingEvidence[];
  /** Answers the Nth read of a drill's detail (1-based) instead, when it returns a response. */
  detailRead?: (readNumber: number) => Response | undefined;
  /** Every change proposal in the gym (#1471); the queue and lineage reads filter it. */
  proposals?: DrillChangeProposalListing[];
  /** The versions the lineage route answers with, for any drill id. */
  versions?: PilotDrillVersionRow[];
  /** Answers PATCH /api/pilot/drill-library (the Edit form) instead of the default next-version write. */
  editLibrary?: (body: Record<string, unknown>) => Response | Promise<Response>;
  /**
   * The detail's home-safe mark (lane HOME-1); absent from the detail when
   * undefined. A function answers from the drill's lifecycle at that read, as
   * the server does: null until the gym runs a drill for it.
   */
  homeSafe?: boolean | null | ((entry: LifecycleMap[string] | undefined) => boolean | null);
  /** Answers POST /api/pilot/drill-library/withdraw (lane DRILLOUT-1) instead of the default withdrawal. */
  withdraw?: (body: { drill_id: string }) => Response;
}

/**
 * One stub for every route the page reads, so each test only states what is
 * different about it. It answers like the server: a promotion or a successful
 * Retire / Restore changes the lifecycle the NEXT list read returns, so the
 * page can only show the new state by reloading it. The detail read is matched
 * on its query string: a stub that answered it with the list would let a
 * broken detail pass. Anything the page was not built to call gets a 500.
 */
function routes(options: RouteOptions = {}) {
  let operational = options.operational ?? [authored];
  let references = options.references ?? [reference];
  const details: Record<string, unknown> = { [reference.drill_id]: referenceDetail, ...options.details };
  let lifecycle: LifecycleMap | null = options.lifecycle === undefined
    ? { [reference.drill_id]: NOT_ADOPTED }
    : options.lifecycle;
  let changedBeforeDetail = options.changedBeforeDetail;
  let floorTested: Record<string, FloorMark> = { ...options.floorTested };
  let libraryReads = 0;
  let detailReads = 0;

  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';

    if (url === '/api/pilot/drills/promote' && method === 'POST') {
      options.onPromote?.();
      if (options.promote) return options.promote();
      const { reference_drill_id: referenceDrillId } = JSON.parse(String(init?.body)) as { reference_drill_id: string };
      const earlier = lifecycle?.[referenceDrillId];
      if (earlier?.state === 'newer_version_available') {
        lifecycle = { ...lifecycle, [referenceDrillId]: { state: 'operational', operational_drill_id: earlier.operational_drill_id } };
        if (options.answerAfterCommit) return options.answerAfterCommit();
        return jsonResponse({ ok: true, drill: promoted, updated_from_drill_id: earlier.operational_drill_id }, true, 200);
      }
      operational = [...operational, promoted];
      lifecycle = { ...lifecycle, [referenceDrillId]: { state: 'operational', operational_drill_id: promoted.drill_id } };
      if (options.answerAfterCommit) return options.answerAfterCommit();
      return jsonResponse({ ok: true, drill: promoted }, true, 201);
    }

    if (url === '/api/pilot/drills/floor-tested' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { reference_drill_id: string };
      options.onMarkFloorTested?.(body);
      const mark: FloorMark = {
        validation_id: `dfv-${body.reference_drill_id}`,
        drill_id: body.reference_drill_id,
        validated_by_account_id: 'coach-1',
        validated_at: '2026-10-07T00:00:00.000Z',
      };
      floorTested = { ...floorTested, [body.reference_drill_id]: mark };
      if (options.markAnswerAfterCommit) return options.markAnswerAfterCommit();
      return jsonResponse({ ok: true, floor_tested: mark }, true, 201);
    }

    if (url === '/api/pilot/drills' && method === 'PATCH') {
      const body = JSON.parse(String(init?.body)) as { drill_id: string; active: boolean };
      if (options.patch) return options.patch(body);
      const next: LifecycleMap = {};
      for (const [id, entry] of Object.entries(lifecycle ?? {})) {
        // A newer version's card names the gym's drill for an earlier version,
        // so the server moves it between the two newer-version states.
        const newerVersion = entry.state === 'newer_version_available' || entry.state === 'newer_version_retired';
        const state: LifecycleState = newerVersion
          ? (body.active ? 'newer_version_available' : 'newer_version_retired')
          : (body.active ? 'operational' : 'retired');
        next[id] = entry.operational_drill_id === body.drill_id ? { ...entry, state } : entry;
      }
      lifecycle = next;
      // The operational list carries the gym's running drills, as the route does.
      operational = body.active
        ? (operational.some((d) => (d as { drill_id: string }).drill_id === body.drill_id) ? operational : [...operational, { ...operationalHead, drill_id: body.drill_id }])
        : operational.filter((d) => (d as { drill_id: string }).drill_id !== body.drill_id);
      if (options.answerAfterCommit) return options.answerAfterCommit();
      return jsonResponse({ item: { ...promoted, drill_id: body.drill_id, active: body.active } });
    }

    // The Edit form's save (ED-1's route): by default it writes the next
    // version as the server does -- the edited fields laid over a copy of the
    // head under a new id, the head superseded -- so the page can only show
    // the new version by reading it.
    if (url === '/api/pilot/drill-library' && method === 'PATCH') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (options.editLibrary) return options.editLibrary(body);
      const headId = body.drill_id as string;
      const head = details[headId] as typeof referenceDetail;
      const { drill_id: _headId, ...edited } = body;
      void _headId;
      const nextId = `${headId}-v${head.version + 1}`;
      details[headId] = { ...head, superseded_at: '2026-11-20T00:00:00.000Z' };
      details[nextId] = { ...head, ...edited, drill_id: nextId, version: head.version + 1, supersedes_drill_id: headId };
      return jsonResponse({
        ok: true, organization_id: 'org-1', changed: true, drill_id: nextId, lineage_id: head.lineage_id,
        version: head.version + 1, previous_drill_id: headId, edited: Object.keys(edited),
      });
    }

    // Withdraw (lane DRILLOUT-1): by default the server withdraws it -- the
    // detail reads inactive, the browse drops it, the lifecycle reads unavailable.
    if (url === '/api/pilot/drill-library/withdraw' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { drill_id: string };
      if (options.withdraw) return options.withdraw(body);
      details[body.drill_id] = { ...(details[body.drill_id] as typeof referenceDetail), active: false };
      references = references.filter((row) => row.drill_id !== body.drill_id);
      lifecycle = { ...lifecycle, [body.drill_id]: { state: 'unavailable', operational_drill_id: null } };
      return jsonResponse({ ok: true, drill_id: body.drill_id, lineage_id: body.drill_id, name: 'Seeded jab return', withdrawn_drill_ids: [body.drill_id] });
    }

    if (method !== 'GET') return jsonResponse({ error: 'unexpected write' }, false, 500);

    if (url.startsWith('/api/pilot/drill-library?drill_id=')) {
      const id = decodeURIComponent(url.slice(url.indexOf('drill_id=') + 'drill_id='.length));
      if (changedBeforeDetail) {
        lifecycle = { ...lifecycle, ...changedBeforeDetail };
        changedBeforeDetail = undefined;
      }
      detailReads += 1;
      const heldOrFailed = options.detailRead?.(detailReads);
      if (heldOrFailed) return heldOrFailed;
      if (!details[id]) return jsonResponse({ error: 'DRILL_NOT_FOUND' }, false, 404);
      return jsonResponse(options.detailWithoutLifecycle
        ? { drill: details[id] }
        : {
          drill: details[id],
          lifecycle: lifecycle?.[id] ?? null,
          floor_tested: floorTested[id] ?? null,
          ...(options.homeSafe !== undefined
            ? { home_safe: typeof options.homeSafe === 'function' ? options.homeSafe(lifecycle?.[id]) : options.homeSafe }
            : {}),
          ...(options.groundingEvidence ? { grounding_evidence: options.groundingEvidence } : {}),
        });
    }
    if (url === '/api/pilot/drill-library') {
      libraryReads += 1;
      const answer = options.libraryRead?.(libraryReads);
      if (answer) return answer;
      return jsonResponse(lifecycle === null ? { drills: references } : { drills: references, lifecycle, floor_tested: floorTested });
    }
    if (url === '/api/pilot/drills') return jsonResponse({ items: operational });
    if (url.startsWith('/api/pilot/drills/proposals?')) {
      const params = new URLSearchParams(url.slice(url.indexOf('?') + 1));
      const items = (options.proposals ?? []).filter((row) =>
        (!params.get('review_state') || row.review_state === params.get('review_state'))
        && (!params.get('lineage_id') || row.lineage_id === params.get('lineage_id')));
      const body: DrillChangeProposalListResponse = { ok: true, organization_id: 'org-1', items };
      return jsonResponse(body);
    }
    if (url.startsWith('/api/pilot/drills/lineage?drill_id=')) {
      const versions = options.versions ?? [];
      const body: DrillLineageResponse = { ok: true, organization_id: 'org-1', lineage_id: versions[0]?.lineage_id ?? null, versions };
      return jsonResponse(body);
    }
    return jsonResponse({ error: 'unexpected read' }, false, 500);
  });
}

type FetchMock = ReturnType<typeof routes>;

type FloorMark = { validation_id: string; drill_id: string; validated_by_account_id: string; validated_at: string };
const LITERATURE_DRAFT =
  'LITERATURE-GROUNDED DRAFT — generated from cited registry claims; REQUIRES FLOOR VALIDATION';

/** Every non-GET call, as the server would receive it. */
function writes(fetchMock: FetchMock) {
  return fetchMock.mock.calls
    .filter(([, init]) => ((init as RequestInit | undefined)?.method ?? 'GET') !== 'GET')
    .map(([url, init]) => ({
      method: (init as RequestInit).method,
      url: String(url),
      body: JSON.parse(String((init as RequestInit).body)) as unknown,
    }));
}

/** How many times one exact URL was read. */
function readsOf(fetchMock: FetchMock, url: string) {
  return fetchMock.mock.calls.filter(
    ([called, init]) => String(called) === url && ((init as RequestInit | undefined)?.method ?? 'GET') === 'GET',
  ).length;
}

/** Opens a REFERENCE card's detail in its full form (the first "View drill" of that name in document order). */
async function openReference(name = 'Seeded jab return') {
  const [referenceCardButton] = await screen.findAllByRole('button', { name: `View drill: ${name}` });
  fireEvent.click(referenceCardButton);
  return fullForm(await screen.findByRole('article', { name }));
}

/** A reference card: the article holding that drill's "View drill" control. */
function referenceCard(name: string) {
  return screen.getByRole('button', { name: `View drill: ${name}` }).closest('article') as HTMLElement;
}

/** The reference cards currently listed, by name, in the order shown. */
function listedReferenceNames() {
  return screen
    .queryAllByRole('button', { name: /^View drill: / })
    .map((button) => (button.getAttribute('aria-label') ?? '').replace('View drill: ', ''));
}

/** The discovery panel: the search box and the filters beside it. */
function discoveryPanel() {
  return screen.getByRole('searchbox', { name: 'Search by name' }).closest('div.mat-leather') as HTMLElement;
}

/**
 * A discovery filter by its label. Scoped to the panel because "Category" and
 * "Difficulty" also label the Add a drill form's controls.
 */
function filterSelect(label: string) {
  return within(discoveryPanel()).getByRole('combobox', { name: label }) as HTMLSelectElement;
}

function optionTexts(select: HTMLElement) {
  return within(select).getAllByRole('option').map((option) => option.textContent);
}

const LIFECYCLE_ACTIONS = ['Promote', 'Retire', 'Restore'];

function expectNoLifecycleAction(container: HTMLElement) {
  for (const name of LIFECYCLE_ACTIONS) {
    expect(within(container).queryByRole('button', { name })).not.toBeInTheDocument();
  }
}

// The page's own sentences, written out once so a test cannot pass on a near miss.
const STATUS_UNREAD = "This drill's status in this gym could not be read.";
const RETIRE_CONSEQUENCE =
  'Retiring stops new assignments and takes it out of Learn. Assigned work that is still open keeps its instructions.';
const RESTORE_CONSEQUENCE =
  'Restoring brings back this same drill: coaches can assign it again, and athletes can read it in Learn.';
const CANNOT_RESTORE = 'Its reference has been withdrawn, so it cannot be restored.';
const RETIRED_NOTICE =
  'Retired. It can no longer be newly assigned, and athletes no longer find it in Learn. Assigned work that is still open keeps its instructions.';
const RESTORE_PROMISE = ' Restore brings the same drill back.';
const OUTCOME_UNKNOWN =
  "It is not known whether this change was saved. This drill's status in this gym was read again; check it before trying again.";
const UNKNOWN_UNREAD =
  "It is not known whether this change was saved, and this drill's status in this gym could not be read again. Reload the page before trying again.";
const REREAD_FAILED =
  "Nothing was changed, but this drill's status in this gym could not be read again. Reload the page before trying again.";
const NOTHING_CHANGED = 'Nothing was changed. This drill is as it was.';
const CONFLICT_REREAD = "Nothing was changed. This drill's status in this gym was read again.";
const DETAIL_URL = '/api/pilot/drill-library?drill_id=reference-1';
const RETIRED_WITHDRAWN_NOTICE =
  'Retired. It can no longer be newly assigned. Its reference has been withdrawn, so it cannot be restored.';
const NEWER_VERSION_LABEL = "Newer version of this gym's drill";
const NEWER_VERSION_EXPLANATION =
  "This gym runs an earlier version of this drill. Updating moves the gym's drill to this version; its earlier versions are kept in its history.";
// The sentence that stood in for the Update button before it was built (#1471 P10-04B).
const BUTTON_NOT_BUILT = "The gym's drill moves to this version when a workout template that uses this version is issued.";
const UPDATE_NAME = 'Update to newer version: Seeded jab return';
const UPDATED_NOTICE = "Updated. The gym's drill now runs this version; its earlier versions are kept in its history.";
const NEWER_VERSION_RETIRED_LABEL = 'Newer version of a drill this gym retired';
const NEWER_VERSION_RESTORE_CONSEQUENCE =
  'This gym retired an earlier version of this drill. Restoring brings back that same drill, at the version this gym adopted: coaches can assign it again, and athletes can read it in Learn. Once it is back, it moves to this version when a workout template that uses this version is issued.';
const RETIRE_WITHDRAWN_CONSEQUENCE =
  'Retiring stops new assignments. Its reference has been withdrawn, so athletes already cannot read it, and once retired it cannot be restored.';

const operationalAt = (operationalDrillId: string): Lifecycle => ({ state: 'operational', operational_drill_id: operationalDrillId });
const retiredAt = (operationalDrillId: string): Lifecycle => ({ state: 'retired', operational_drill_id: operationalDrillId });

/**
 * Holds every animation frame the page asks for until the test runs them, so
 * "focus moves on the next frame" is asserted as exactly that: not before the
 * frame, and on it. Restored after each test.
 */
function holdAnimationFrames() {
  const pending: FrameRequestCallback[] = [];
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    pending.push(callback);
    return pending.length;
  });
  return {
    /** Runs the frames asked for so far; returns how many there were. */
    run() {
      const frames = pending.splice(0);
      act(() => {
        for (const frame of frames) frame(performance.now());
      });
      return frames.length;
    },
  };
}

beforeEach(() => {
  // This file is the old look's, which a device can keep. The new one's is DrillCabinet.test.tsx.
  window.localStorage.setItem('ppbf.look', 'old');
  jest.clearAllMocks();
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('shows reference drills separately from the operational drills assignments point at', async () => {
  global.fetch = routes() as unknown as typeof fetch;

  render(<CoachDrillLibraryPage />);

  expect(await screen.findByText('Seeded jab return')).toBeInTheDocument();
  expect(screen.getByText('Corner exit')).toBeInTheDocument();
  // Not since the Edit button (OD-2026-11-19-005): a coach or admin edits a reference drill as its next version.
  expect(screen.queryByText(/reference source stays read-only/i)).not.toBeInTheDocument();
  expect(screen.getByText(/does not assign the drill to any athlete/i)).toBeInTheDocument();
  expect(screen.getByText('Coach authorization required')).toBeInTheDocument();
});

// P5 (OD-2026-11-17-009, OW25-34 A): --locked means a medical stop and nothing
// else. A form error, a load error and "Coach authorization required" are
// neutral ink with the caution triangle and words.
it('never paints with the medical-stop token; authorization reads as ▲ and words', async () => {
  const fs = jest.requireActual('node:fs') as typeof import('node:fs');
  const path = jest.requireActual('node:path') as typeof import('node:path');
  const source = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
  expect(source).not.toMatch(/--locked/);
  // P3: nothing on the page asks for less than the kiosk text floor.
  expect(source).not.toMatch(/var\(--t-(sm|xs)\)/);

  global.fetch = routes() as unknown as typeof fetch;
  render(<CoachDrillLibraryPage />);
  const words = await screen.findByText('Coach authorization required');
  const line = words.parentElement!;
  expect(line.textContent).toBe('▲ Coach authorization required');
  expect(line.querySelector('[aria-hidden="true"]')?.textContent).toBe('▲');
  expect(line.className).not.toMatch(/locked/);
  // On the parchment card only .t-body takes the card's dark ink; a bone colour there is unreadable.
  expect(line.className).toContain('t-body');
  expect(line.className).not.toMatch(/bone-/);
});

it('reference load errors are neutral ink with ▲ and words, never the restricted orange (P5)', async () => {
  const fs = jest.requireActual('node:fs') as typeof import('node:fs');
  const path = jest.requireActual('node:path') as typeof import('node:path');
  const source = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
  for (const name of ['promoteError', 'referenceLoadError', 'waitingError', 'loadError', 'formError']) {
    const line = source.split('\n').find((text) => text.includes(`<span>{${name}}</span>`));
    expect(line ? name : `${name}: no ▲ line`).toBe(name);
    expect(line).toContain('<span aria-hidden="true">▲</span>');
    expect(line).not.toMatch(/restricted/);
  }
  expect(screen.queryByText('nothing')).toBeNull();
});

it('every text control wears the kiosk size, so it reaches 55px on the gym floor (P3)', async () => {
  global.fetch = routes() as unknown as typeof fetch;
  render(<CoachDrillLibraryPage />);
  await screen.findByText('Seeded jab return');
  const controls = document.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]), select, textarea');
  expect(controls.length).toBeGreaterThan(0);
  for (const control of controls) expect(control.className).toContain('input--kiosk');
});

it('keeps drill creation on the operational drills endpoint', async () => {
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') return jsonResponse({ item: authored }, true, 201);
    return url.endsWith('/drill-library')
      ? jsonResponse({ drills: [reference], lifecycle: { [reference.drill_id]: NOT_ADOPTED } })
      : jsonResponse({ items: [authored] });
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<CoachDrillLibraryPage />);
  await screen.findByText('Seeded jab return');

  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Slip line' } });
  // The reference filters have a "Category" too; this is the form's text field.
  fireEvent.change(screen.getByRole('textbox', { name: 'Category' }), { target: { value: 'Defense' } });
  fireEvent.change(screen.getByLabelText('What it is for'), { target: { value: 'Head movement' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add drill' }));

  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/pilot/drills', expect.objectContaining({ method: 'POST' })));
  expect(fetchMock).not.toHaveBeenCalledWith('/api/pilot/drill-library', expect.objectContaining({ method: 'POST' }));
});

it('reports a malformed successful response instead of calling it empty', async () => {
  global.fetch = jest.fn(async () => jsonResponse({ items: [] })) as unknown as typeof fetch;

  render(<CoachDrillLibraryPage />);

  expect(await screen.findByText(/reference drill library returned an invalid response/i)).toBeInTheDocument();
  expect(screen.getByText(/not an empty reference library/i)).toBeInTheDocument();
});

it('lets the operational drills load even when the reference endpoint fails', async () => {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => String(input).endsWith('/drill-library')
    ? jsonResponse({}, false, 500)
    : jsonResponse({ items: [authored] })) as unknown as typeof fetch;

  render(<CoachDrillLibraryPage />);

  expect(await screen.findByText('Corner exit')).toBeInTheDocument();
  expect(screen.getByText(/reference drill library could not be loaded/i)).toBeInTheDocument();
});

// W-D4A, OD-2026-09-19-001: the card is LEVEL 1, concise and truthful.
describe('the reference card', () => {
  it('labels equipment as equipment, not as setup, and carries no Promote of its own', async () => {
    global.fetch = routes() as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findByText('Seeded jab return');
    // Scoped to the card: the Contact filter offers the same words as an option.
    const card = referenceCard('Seeded jab return');

    // "Setup:" printed the equipment word for most of the corpus.
    expect(within(card).queryByText(/^Setup:/)).not.toBeInTheDocument();
    expect(within(card).getByText('focus mitts')).toBeInTheDocument();
    expect(within(card).getByText('Light technical contact')).toBeInTheDocument();
    // Adoption is consequential, so it is not on the one-line card.
    expect(screen.queryByRole('button', { name: 'Promote' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View drill: Seeded jab return' })).toBeInTheDocument();
  });
});

// LEVEL 2: the informed decision surface.
describe('the reference drill detail', () => {
  it('opens the full drill: safety first, ordered steps, scaling, stop rules and its source', async () => {
    const fetchMock = routes();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/pilot/drill-library?drill_id=reference-1',
      expect.objectContaining({ method: 'GET' }),
    );

    const safety = within(detail).getByRole('region', { name: 'Safety' });
    expect(within(safety).getByText(/Light technical contact/)).toBeInTheDocument();
    expect(within(safety).getByText(/Only run this drill with a coach who has approved it/)).toBeInTheDocument();
    expect(within(safety).getByText('Stop when the hand stops coming home.')).toBeInTheDocument();
    expect(within(safety).getByText('Stop when fatigue breaks decision quality.')).toBeInTheDocument();

    // Execution as the three steps the author wrote, in order.
    const steps = within(detail).getAllByRole('listitem').map((item) => item.textContent);
    const first = steps.indexOf('Jab at the mitt.');
    expect(first).toBeGreaterThanOrEqual(0);
    expect(steps.slice(first, first + 3)).toEqual([
      'Jab at the mitt.',
      'Return the hand to the chin.',
      'Reset the stance.',
    ]);

    expect(within(detail).getByText('Hand back before the next beat')).toBeInTheDocument();
    expect(within(detail).getByText('Pawing the jab')).toBeInTheDocument();
    expect(within(detail).getByText('Partners at technical distance.')).toBeInTheDocument();
    expect(within(detail).getByText(/Standard \(B\) · where to start/)).toBeInTheDocument();
    // Coach-only context is there for the coach.
    expect(within(detail).getByText('Can the athlete respond to one cue?')).toBeInTheDocument();
    expect(within(detail).getByText('PPBF source manual v3')).toBeInTheDocument();
  });

  it('opens each cited claim to its evidence, and says in words when an id resolves to nothing', async () => {
    // Audit 2026-10-17 item 11. The ids used to be one comma-separated line
    // that opened nothing. Each now opens what the Library holds for it, with
    // who was studied and the limitations beside the claim.
    global.fetch = routes({
      details: { [reference.drill_id]: { ...referenceDetail, grounding_claim_ids: ['A2-070', 'A9-404', 'A5-777'] } },
      groundingEvidence: [
        {
          claimId: 'A2-070',
          status: 'found',
          record: {
            claim: 'Boxers who returned the lead hand faster were hit less often.',
            effect: 'Fewer counters landed (p=0.03)',
            ppbfImplication: 'Coach the hand home on every jab.',
            evidenceClass: 'VERIFIED EVIDENCE',
            evidenceTier: 'EMERGING',
            confidence: 'moderate',
            population: 'Elite male amateur boxers',
            competitiveLevel: 'elite amateur',
            sex: 'male',
            ageRange: 'adult',
            studyDesign: 'Notational analysis',
            sampleSize: '39',
            limitations: 'Single tournament; association, not cause.',
            transferStatus: 'BOXING-SPECIFIC',
            boxingSpecificity: 'boxing_specific',
            doiOrPmid: 'PMID 12345',
            sourceTitle: 'Guard return and counters in amateur boxing',
            sourcePublisher: 'J Sports Sci',
            sourceType: 'peer_reviewed',
            publicationDate: '2019-01-01',
            sourceUrl: 'https://doi.org/10.1000/example',
            authorityTier: 3,
          },
        },
        { claimId: 'A9-404', status: 'not_found' },
        { claimId: 'A5-777', status: 'not_cleared' },
      ],
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    fireEvent.click(within(detail).getByText('Cited evidence (3)'));
    fireEvent.click(within(detail).getByText('A2-070: Guard return and counters in amateur boxing'));
    expect(within(detail).getByText('Boxers who returned the lead hand faster were hit less often.')).toBeInTheDocument();
    expect(within(detail).getByText('Coach the hand home on every jab.')).toBeInTheDocument();
    expect(within(detail).getByText('Elite male amateur boxers · elite amateur · male · age adult')).toBeInTheDocument();
    expect(within(detail).getByText('Single tournament; association, not cause.')).toBeInTheDocument();
    expect(within(detail).getByRole('link', { name: 'Open the source for A2-070' })).toHaveAttribute('href', 'https://doi.org/10.1000/example');
    expect(within(detail).getByText('A9-404: reference not found in the Library.')).toBeInTheDocument();
    expect(within(detail).getByText(/^A5-777: in the Library but not cleared for use/)).toBeInTheDocument();
    // Never the bare id list.
    expect(within(detail).queryByText('A2-070, A9-404, A5-777')).not.toBeInTheDocument();
    expect(within(detail).queryByText('Grounding claims')).not.toBeInTheDocument();
  });

  it('says the evidence could not be loaded when the detail carries none, rather than showing bare ids', async () => {
    global.fetch = routes() as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByText('A2-070: the evidence for this reference could not be loaded.')).toBeInTheDocument();
    expect(within(detail).queryByText('A2-070')).not.toBeInTheDocument();
  });

  it('puts Promote on the detail, and promotes through the promote endpoint only', async () => {
    const fetchMock = routes();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    const listReadsBefore = readsOf(fetchMock, '/api/pilot/drill-library');

    fireEvent.click(within(detail).getByRole('button', { name: 'Promote' }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/pilot/drills/promote', expect.objectContaining({ method: 'POST' })),
    );
    // The one write, and only to the promote endpoint.
    expect(writes(fetchMock)).toEqual([
      { method: 'POST', url: '/api/pilot/drills/promote', body: { reference_drill_id: 'reference-1' } },
    ]);

    // The server's lifecycle, reloaded with the library list, is what turns
    // Promote into the operational state and its Retire.
    expect(await within(detail).findByText('Operational in this gym')).toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: 'Promote' })).not.toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Retire' })).toBeInTheDocument();
    expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(listReadsBefore + 1);
    // And the coach is told what that did, including that athletes can now read it.
    const notice = screen.getByText(/^Promoted\./);
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent(/athletes in this gym can read it in Learn/);
  });

  it('writes nothing just by being opened', async () => {
    const fetchMock = routes();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await openReference();

    expect(writes(fetchMock)).toEqual([]);
  });

  it('goes back to the library, un-hiding the card grid it hid', async () => {
    global.fetch = routes() as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await openReference();
    // jsdom loads no CSS, so visibility is asserted on the class that hides it.
    const grid = screen.getByRole('button', { name: 'View drill: Seeded jab return' }).closest('div.grid');
    expect(grid?.classList.contains('hidden')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Back to the reference library' }));

    expect(screen.queryByRole('article', { name: 'Seeded jab return' })).not.toBeInTheDocument();
    expect(grid?.classList.contains('hidden')).toBe(false);
  });

  it('shows an equipment-only setup as equipment, never as setup instructions', async () => {
    // The corpus case: 114 of 119 reference drills store the equipment word in
    // standard_setup as well. Printed under "Setup" it reads as instructions.
    const equipmentOnly = { ...referenceDetail, standard_setup: 'focus mitt', equipment_needed: 'focus mitt' };
    global.fetch = routes({
      references: [{ ...reference, standard_setup: 'focus mitt', equipment_needed: 'focus mitt' }],
      details: { [reference.drill_id]: equipmentOnly },
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).queryByRole('heading', { name: 'Setup' })).not.toBeInTheDocument();
    expect(within(detail).getByRole('heading', { name: 'Equipment' })).toBeInTheDocument();
    expect(within(detail).getByText('focus mitt')).toBeInTheDocument();
  });

  it('says what content it is and whether it is current, next to the Promote it informs', async () => {
    global.fetch = routes() as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByText('Content: PPBF source manual v3. Current version.')).toBeInTheDocument();
  });
});

// Promotion state, per OD-2026-09-16-001, now per W-D4C: the SERVER derives
// where each reference stands from durable rows and sends it with the library
// list. The page keeps no census of its own and infers nothing from names.
describe('promotion state', () => {
  it('offers Promote on the detail of a reference this gym has not adopted', async () => {
    global.fetch = routes() as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByRole('button', { name: 'Promote' })).toBeEnabled();
    expect(within(detail).queryByText('Not ready to adopt')).not.toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: 'Retire' })).not.toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: 'Restore' })).not.toBeInTheDocument();
  });

  // OD-2026-10-06-026 ruling 3: a draft stays a draft for this gym until a
  // coach marks it floor-tested; the mark is the one control the rule adds.
  it('a draft this gym has not floor-tested offers Mark floor-tested instead of Promote, and says why', async () => {
    global.fetch = routes({
      details: { [reference.drill_id]: { ...referenceDetail, field_provenance: LITERATURE_DRAFT } },
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByText('Not ready to adopt')).toBeInTheDocument();
    expect(within(detail).getByText('It is a draft that requires floor validation, and no coach of this gym has marked it floor-tested.')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Mark floor-tested' })).toBeEnabled();
    expect(within(detail).queryByRole('button', { name: 'Promote' })).not.toBeInTheDocument();
  });

  it('marking it floor-tested posts the reference id, re-reads, and then offers Promote', async () => {
    const marked: { reference_drill_id: string }[] = [];
    const fetchMock = routes({
      details: { [reference.drill_id]: { ...referenceDetail, field_provenance: LITERATURE_DRAFT } },
      onMarkFloorTested: (body) => marked.push(body),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Mark floor-tested' }));

    expect(await within(detail).findByRole('button', { name: 'Promote' })).toBeEnabled();
    expect(marked).toEqual([{ reference_drill_id: reference.drill_id }]);
    expect(within(detail).queryByText('Not ready to adopt')).not.toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: 'Mark floor-tested' })).not.toBeInTheDocument();
  });

  it('a mark whose answer was lost after it landed is read again, not reported as unchanged', async () => {
    global.fetch = routes({
      details: { [reference.drill_id]: { ...referenceDetail, field_provenance: LITERATURE_DRAFT } },
      markAnswerAfterCommit: () => jsonResponse({ error: 'upstream timeout' }, false, 500),
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Mark floor-tested' }));

    // The server's re-read shows the mark landed: Promote is offered and the
    // page does not claim nothing changed.
    expect(await within(detail).findByRole('button', { name: 'Promote' })).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent('upstream timeout');
    expect(screen.getByRole('alert')).not.toHaveTextContent('Nothing was changed');
    expect(within(detail).queryByRole('button', { name: 'Mark floor-tested' })).not.toBeInTheDocument();
  });

  it('a drill that is not a draft never offers Mark floor-tested', async () => {
    global.fetch = routes() as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByRole('button', { name: 'Promote' })).toBeEnabled();
    expect(within(detail).queryByRole('button', { name: 'Mark floor-tested' })).not.toBeInTheDocument();
  });

  it('reads where each reference stands from the library list, and never asks for the retired census', async () => {
    const fetchMock = routes();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Promote' }));
    await within(detail).findByRole('button', { name: 'Retire' });

    // The census it replaced read every retired drill to reconstruct this; a
    // failure of that read silently re-offered Promote on reserved references.
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.filter((url) => url.includes('include_retired'))).toEqual([]);
    expect(urls.filter((url) => url.startsWith('/api/pilot/drills?'))).toEqual([]);
  });

  it('shows a reference drill as operational when the server says an active drill points at it', async () => {
    global.fetch = routes({
      operational: [authored, promoted],
      lifecycle: { [reference.drill_id]: { state: 'operational', operational_drill_id: promoted.drill_id } },
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);

    expect(await screen.findAllByText('Seeded jab return')).toHaveLength(2);
    expect(within(referenceCard('Seeded jab return')).getByText('Operational in this gym')).toBeInTheDocument();
    const detail = await openReference();
    expect(within(detail).queryByRole('button', { name: 'Promote' })).not.toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Retire' })).toBeInTheDocument();
  });

  it('takes adoption from the server lifecycle, not from operational pointers it could count itself', async () => {
    // An operational drill points at reference-1, but the server's answer is
    // what the page shows: it no longer derives adoption on the client.
    global.fetch = routes({ operational: [authored, promoted] }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findByText('Corner exit');

    expect(within(referenceCard('Seeded jab return')).queryByText('Operational in this gym')).not.toBeInTheDocument();
    const detail = await openReference();
    expect(within(detail).getByRole('button', { name: 'Promote' })).toBeEnabled();
  });

  it('shows a retired adoption as retired in this gym without reading any retired drill', async () => {
    const fetchMock = routes({
      operational: [authored],
      lifecycle: { [reference.drill_id]: { state: 'retired', operational_drill_id: OPERATIONAL_HEAD } },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findByText('Corner exit');

    // Reserved, but not live: "operational" would tell a coach athletes can
    // read it, and they cannot.
    const card = referenceCard('Seeded jab return');
    expect(within(card).getByText('Retired in this gym')).toBeInTheDocument();
    expect(within(card).queryByText('Operational in this gym')).not.toBeInTheDocument();
    // The retired drill is not smuggled into the active list to get that answer.
    expect(screen.getByText('Corner exit')).toBeInTheDocument();
    expect(screen.queryAllByRole('heading', { name: 'Seeded jab return' })).toHaveLength(1);
    expect(fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('include_retired'))).toEqual([]);
  });

  it('does not treat a same-named operational drill as a promotion', async () => {
    const sameName = { ...authored, drill_id: 'authored-3', name: 'Seeded jab return' };
    global.fetch = routes({ operational: [sameName] }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByRole('button', { name: 'Promote' })).toBeInTheDocument();
    expect(within(detail).queryByText('Operational in this gym')).not.toBeInTheDocument();
  });

  it('reports a failed promotion as a promotion failure, not as an empty library', async () => {
    global.fetch = routes({
      promote: () => jsonResponse({ error: 'This reference drill has already been promoted.' }, false, 409),
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Promote' }));

    expect(await screen.findByText(/already been promoted/i)).toBeInTheDocument();
    expect(screen.queryByText('No reference drills are available.')).not.toBeInTheDocument();
  });

  it('shows the server\'s own list of what is missing when it refuses a promotion as not ready', async () => {
    const fetchMock = routes({
      promote: () => jsonResponse({
        error: 'This reference drill is not ready to adopt.',
        code: 'NOT_READY_TO_ADOPT',
        missing: ['It has no setup.', 'It has no stop rules.'],
      }, false, 409),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Promote' }));

    expect(await screen.findByText('This reference drill is not ready to adopt. It has no setup. It has no stop rules.'))
      .toBeInTheDocument();
    expect(screen.queryByText(/^Promoted\./)).not.toBeInTheDocument();
  });
});

// W-D4C LIFECYCLE: the opened reference offers the one action its state allows.
describe('reference lifecycle', () => {
  it('labels each card with where the drill stands in this gym, and leaves a not-adopted card unlabelled', async () => {
    const references: ReferenceRow[] = [
      reference,
      { ...reference, drill_id: 'reference-2', name: 'Slip and counter' },
      { ...reference, drill_id: 'reference-3', name: 'Sprawl reset' },
      { ...reference, drill_id: 'reference-4', name: 'Heavy bag rounds' },
      { ...reference, drill_id: 'reference-5', name: 'Clinch break' },
      { ...reference, drill_id: 'reference-6', name: 'Pivot out' },
    ];
    global.fetch = routes({
      references,
      lifecycle: {
        'reference-1': NOT_ADOPTED,
        'reference-2': { state: 'operational', operational_drill_id: 'operational-2' },
        'reference-3': { state: 'retired', operational_drill_id: 'operational-3' },
        'reference-4': { state: 'superseded', operational_drill_id: null },
        'reference-5': { state: 'unavailable', operational_drill_id: null },
        // reference-6: no entry at all.
      },
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findByText('Pivot out');

    const labels = ['Not adopted', 'Operational in this gym', 'Retired in this gym', 'A newer version exists', 'Withdrawn'];
    const expected: Record<string, string | null> = {
      'Seeded jab return': null,
      'Slip and counter': 'Operational in this gym',
      'Sprawl reset': 'Retired in this gym',
      'Heavy bag rounds': 'A newer version exists',
      'Clinch break': 'Withdrawn',
      'Pivot out': null,
    };
    for (const [name, label] of Object.entries(expected)) {
      const shown = labels.filter((candidate) => within(referenceCard(name)).queryByText(candidate));
      expect({ name, shown }).toEqual({ name, shown: label ? [label] : [] });
    }
  });

  it("labels the current version of a drill this gym adopted earlier, and offers Update rather than Promote on it", async () => {
    // Owner ruling R2: a revised drill is v2 and the gym's drill keeps pointing
    // at v1. The browse lists current versions only, so v2 is the card the
    // coach sees; it offers the update the promote route makes (D1), and no
    // Promote, Retire or Restore.
    const fetchMock = routes({
      lifecycle: { [reference.drill_id]: { state: 'newer_version_available', operational_drill_id: OPERATIONAL_HEAD } },
      operational: [authored, operationalHead],
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findAllByRole('button', { name: 'View drill: Seeded jab return' });
    expect(within(referenceCard('Seeded jab return')).getByText(NEWER_VERSION_LABEL)).toBeInTheDocument();

    const detail = await openReference();
    expect(within(detail).getByText(NEWER_VERSION_LABEL)).toBeInTheDocument();
    expect(within(detail).getByText(NEWER_VERSION_EXPLANATION)).toBeInTheDocument();
    expect(detail).not.toHaveTextContent(BUTTON_NOT_BUILT);
    expect(within(detail).getByRole('button', { name: UPDATE_NAME })).toHaveTextContent('Update to newer version');
    expectNoLifecycleAction(detail);
    expect(writes(fetchMock)).toEqual([]);
  });

  it('updates the gym drill to the newer version through the promote route, and reads the library again', async () => {
    const fetchMock = routes({
      lifecycle: { [reference.drill_id]: { state: 'newer_version_available', operational_drill_id: OPERATIONAL_HEAD } },
      operational: [authored, operationalHead],
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    const libraryReadsBefore = readsOf(fetchMock, '/api/pilot/drill-library');
    const update = within(detail).getByRole('button', { name: UPDATE_NAME });
    fireEvent.click(update);
    expect(update).toBeDisabled();

    expect(await screen.findByText(UPDATED_NOTICE)).toHaveAttribute('role', 'status');
    expect(writes(fetchMock)).toEqual([
      { method: 'POST', url: '/api/pilot/drills/promote', body: { reference_drill_id: reference.drill_id } },
    ]);
    expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(libraryReadsBefore + 1);
    // The re-read is the server's answer: the gym's drill now runs this version.
    expect(within(detail).getByText('Operational in this gym')).toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: UPDATE_NAME })).not.toBeInTheDocument();
  });

  it('a newer version that is a draft this gym has not floor-tested offers the mark, not Update', async () => {
    // The promote route checks adoption readiness before it updates in place.
    global.fetch = routes({
      lifecycle: { [reference.drill_id]: { state: 'newer_version_available', operational_drill_id: OPERATIONAL_HEAD } },
      operational: [authored, operationalHead],
      details: { [reference.drill_id]: { ...referenceDetail, field_provenance: LITERATURE_DRAFT } },
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByText(NEWER_VERSION_LABEL)).toBeInTheDocument();
    expect(within(detail).getByText('Not ready to adopt')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Mark floor-tested' })).toBeEnabled();
    expect(within(detail).queryByRole('button', { name: UPDATE_NAME })).not.toBeInTheDocument();
  });

  it('offers no Update when the gym no longer runs its drill (retired, its pinned reference withdrawn)', async () => {
    // The server refuses the update on a retired drill (D3); the gym's drill is not in the operational list.
    global.fetch = routes({
      lifecycle: { [reference.drill_id]: { state: 'newer_version_available', operational_drill_id: OPERATIONAL_HEAD } },
      operational: [authored],
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByText(NEWER_VERSION_LABEL)).toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: UPDATE_NAME })).not.toBeInTheDocument();
    expect(within(detail).queryByText(NEWER_VERSION_EXPLANATION)).not.toBeInTheDocument();
  });

  it("shows the page's outcome wording when the update is refused", async () => {
    const fetchMock = routes({
      lifecycle: { [reference.drill_id]: { state: 'newer_version_available', operational_drill_id: OPERATIONAL_HEAD } },
      operational: [authored, operationalHead],
      promote: () => jsonResponse({ error: 'This drill already has a newer version.', code: 'DRILL_VERSION_CONFLICT' }, false, 409),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: UPDATE_NAME }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This drill already has a newer version.');
    expect(alert).toHaveTextContent(CONFLICT_REREAD);
  });

  it.each([
    ['available', NOT_ADOPTED],
    ['operational', { state: 'operational', operational_drill_id: OPERATIONAL_HEAD }],
    ['retired', { state: 'retired', operational_drill_id: OPERATIONAL_HEAD }],
    ['newer_version_retired', { state: 'newer_version_retired', operational_drill_id: OPERATIONAL_HEAD }],
  ] as const)('offers no Update on a %s card', async (_state, entry) => {
    global.fetch = routes({ lifecycle: { [reference.drill_id]: entry as Lifecycle } }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    await within(detail).findByRole('button', { name: /^(Promote|Retire|Restore)$/ });
    expect(within(detail).queryByRole('button', { name: /newer version/i })).not.toBeInTheDocument();
  });

  it("restores the gym's retired drill from the current version's card, by the drill the server named", async () => {
    // A revision landed after this gym retired its drill. The browse lists the
    // head only and the operational list leaves retired drills out, so this
    // card is the one way back to that drill: it must offer Restore -- on the
    // gym's drill, never the reference on screen -- and still no Promote.
    const fetchMock = routes({
      lifecycle: { [reference.drill_id]: { state: 'newer_version_retired', operational_drill_id: OPERATIONAL_HEAD } },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findAllByRole('button', { name: 'View drill: Seeded jab return' });
    expect(within(referenceCard('Seeded jab return')).getByText(NEWER_VERSION_RETIRED_LABEL)).toBeInTheDocument();

    const detail = await openReference();
    expect(within(detail).getByText(NEWER_VERSION_RETIRED_LABEL)).toBeInTheDocument();
    expect(within(detail).getByText(NEWER_VERSION_RESTORE_CONSEQUENCE)).toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: 'Promote' })).not.toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: 'Retire' })).not.toBeInTheDocument();
    const restore = within(detail).getByRole('button', { name: 'Restore' });
    expect(restore).toHaveAttribute('id', 'lifecycle-reference-1');

    fireEvent.click(restore);

    const notice = await screen.findByText(/^Restored\./);
    expect(notice).toHaveAttribute('role', 'status');
    expect(writes(fetchMock)).toEqual([
      { method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: OPERATIONAL_HEAD, active: true } },
    ]);
    // Running again, the gym's drill is still not this version: the reloaded
    // state says so and offers the update to it, nothing else.
    expect(within(detail).getByText(NEWER_VERSION_LABEL)).toBeInTheDocument();
    expect(within(detail).getByText(NEWER_VERSION_EXPLANATION)).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: UPDATE_NAME })).toBeInTheDocument();
    expectNoLifecycleAction(detail);
  });

  it('offers no Promote on a reference that is not ready to adopt, and says what it lacks', async () => {
    const unready = { ...referenceDetail, standard_setup: '  ', stop_rules: [] };
    const fetchMock = routes({ details: { [reference.drill_id]: unready } });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    const heading = within(detail).getByText('Not ready to adopt');
    // The same sentences the promote route would refuse with, in its order.
    expect(within(heading.parentElement as HTMLElement).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'It has no setup.',
      'It has no stop rules.',
    ]);
    expectNoLifecycleAction(detail);
    expect(writes(fetchMock)).toEqual([]);
  });

  it('retires an operational drill by its adopted identity, then shows the reloaded state', async () => {
    const fetchMock = routes({
      operational: [authored, promoted],
      lifecycle: { [reference.drill_id]: { state: 'operational', operational_drill_id: OPERATIONAL_HEAD } },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByText('Operational in this gym')).toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: 'Promote' })).not.toBeInTheDocument();
    const retire = within(detail).getByRole('button', { name: 'Retire' });
    expect(retire).toHaveAttribute('id', 'lifecycle-reference-1');

    const libraryReads = readsOf(fetchMock, '/api/pilot/drill-library');
    const operationalReads = readsOf(fetchMock, '/api/pilot/drills');
    fireEvent.click(retire);

    const notice = await screen.findByText(/^Retired\./);
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent('Assigned work that is still open keeps its instructions.');
    // Exactly one write: the drills route's PATCH, on the lineage head the
    // server named -- not the reference id, not a row the page listed.
    expect(writes(fetchMock)).toEqual([
      { method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: OPERATIONAL_HEAD, active: false } },
    ]);
    // Both lists were read again, and the new state is the server's answer.
    expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(libraryReads + 1);
    expect(readsOf(fetchMock, '/api/pilot/drills')).toBe(operationalReads + 1);
    expect(within(detail).getByText('Retired in this gym')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Restore' })).toBeEnabled();
    expect(within(detail).queryByRole('button', { name: 'Retire' })).not.toBeInTheDocument();
  });

  it('restores a retired drill as the same identity, then shows it operational again', async () => {
    const fetchMock = routes({
      lifecycle: { [reference.drill_id]: { state: 'retired', operational_drill_id: OPERATIONAL_HEAD } },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByText('Retired in this gym')).toBeInTheDocument();
    // Promoting again after a retirement is refused; Restore is the way back.
    expect(within(detail).queryByRole('button', { name: 'Promote' })).not.toBeInTheDocument();
    const restore = within(detail).getByRole('button', { name: 'Restore' });
    expect(restore).toHaveAttribute('id', 'lifecycle-reference-1');

    const libraryReads = readsOf(fetchMock, '/api/pilot/drill-library');
    fireEvent.click(restore);

    const notice = await screen.findByText(/^Restored\./);
    expect(notice).toHaveAttribute('role', 'status');
    expect(writes(fetchMock)).toEqual([
      { method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: OPERATIONAL_HEAD, active: true } },
    ]);
    expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(libraryReads + 1);
    expect(within(detail).getByText('Operational in this gym')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Retire' })).toBeEnabled();
  });

  it('lets the coach add a cue while restoring a retired drill the server refused for want of one (F-068)', async () => {
    const refusal = 'This drill has no coaching cue. A technique drill needs at least one coaching cue before it can be used; only a conditioning drill may go without. Add a cue first.';
    let attempts = 0;
    const fetchMock = routes({
      lifecycle: { [reference.drill_id]: { state: 'retired', operational_drill_id: OPERATIONAL_HEAD } },
      patch: (body) => {
        attempts += 1;
        return body.cues ? jsonResponse({ ok: true }) : jsonResponse({ error: refusal }, false, 409);
      },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    // No cue box until the server says one is missing.
    expect(within(detail).queryByLabelText(/Coaching cues to restore with/)).not.toBeInTheDocument();

    fireEvent.click(within(detail).getByRole('button', { name: 'Restore' }));
    const box = await within(detail).findByLabelText(/Coaching cues to restore with/);
    expect(attempts).toBe(1);

    fireEvent.change(box, { target: { value: 'Keep the chin down\n\n Rotate the hip ' } });
    fireEvent.click(within(detail).getByRole('button', { name: 'Restore' }));

    await screen.findByText(/^Restored\./);
    expect(writes(fetchMock)).toEqual([
      { method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: OPERATIONAL_HEAD, active: true } },
      { method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: OPERATIONAL_HEAD, active: true, cues: ['Keep the chin down', 'Rotate the hip'] } },
    ]);
  });

  it.each([
    ['reference_withdrawn', "This drill's reference has been withdrawn, so it cannot be restored.", true],
    ['another_version_active', 'Another version of this drill is already active.', false],
  ] as const)('shows a refused restore (%s) as the server words it, reads the drill again, and offers what it then allows', async (code, refusal, withdrawnMeanwhile) => {
    // The reference may have been withdrawn after the drill was opened: the
    // detail the page read then is stale, and only reading it again shows it.
    const liveDetail: Record<string, unknown> = { ...referenceDetail };
    const fetchMock = routes({
      details: { [reference.drill_id]: liveDetail },
      lifecycle: { [reference.drill_id]: { state: 'retired', operational_drill_id: OPERATIONAL_HEAD } },
      patch: () => {
        if (withdrawnMeanwhile) liveDetail.active = false;
        return jsonResponse({ error: refusal, code }, false, 409);
      },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    const libraryReads = readsOf(fetchMock, '/api/pilot/drill-library');
    const detailReads = readsOf(fetchMock, DETAIL_URL);

    fireEvent.click(within(detail).getByRole('button', { name: 'Restore' }));

    const alert = await screen.findByRole('alert');
    // Shown only once the re-read has settled: the list and the drill were
    // both read again, once each, before the alert said so.
    expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(libraryReads + 1);
    expect(readsOf(fetchMock, DETAIL_URL)).toBe(detailReads + 1);
    expect(within(alert).getByText(refusal)).toBeInTheDocument();
    expect(within(alert).getByText(CONFLICT_REREAD)).toBeInTheDocument();
    expect(screen.queryByText(/^Restored\./)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Retired\./)).not.toBeInTheDocument();
    expect(within(detail).getByText('Retired in this gym')).toBeInTheDocument();
    if (withdrawnMeanwhile) {
      // The page's own rule, from the fresh detail: no Restore, and why.
      expect(await within(detail).findByText(CANNOT_RESTORE)).toBeInTheDocument();
      expectNoLifecycleAction(detail);
      expect(within(detail).queryByText(RESTORE_CONSEQUENCE)).not.toBeInTheDocument();
    } else {
      await waitFor(() => expect(within(detail).getByRole('button', { name: 'Restore' })).toBeEnabled());
      expect(within(detail).queryByText(CANNOT_RESTORE)).not.toBeInTheDocument();
    }
    expect(writes(fetchMock)).toHaveLength(1);
  });

  it('explains a name-collision refusal of Promote without claiming the drill changed', async () => {
    const refusal = 'This gym already has a drill named "Seeded jab return".';
    const fetchMock = routes({ promote: () => jsonResponse({ error: refusal }, false, 409) });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    fireEvent.click(within(detail).getByRole('button', { name: 'Promote' }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(refusal)).toBeInTheDocument();
    expect(within(alert).getByText(CONFLICT_REREAD)).toBeInTheDocument();
    // Nothing about this drill changed anywhere: the alert must not say so.
    expect(alert.textContent).not.toMatch(/changed elsewhere|out of date/);
    // The same drill, the same state, the same action: what is true.
    await waitFor(() => expect(within(detail).getByRole('button', { name: 'Promote' })).toBeEnabled());
    expect(writes(fetchMock)).toHaveLength(1);
  });

  it('shows what a refused Promote was missing when the re-read drill is no longer ready to adopt', async () => {
    const liveDetail: Record<string, unknown> = { ...referenceDetail };
    const fetchMock = routes({
      details: { [reference.drill_id]: liveDetail },
      promote: () => {
        liveDetail.stop_rules = [];
        return jsonResponse({ error: 'This reference drill is not ready to adopt.', code: 'NOT_READY_TO_ADOPT', missing: ['It has no stop rules.'] }, false, 409);
      },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Promote' }));

    await screen.findByRole('alert');
    // From the fresh detail: the not-ready list, and no Promote to press again.
    expect(await within(detail).findByText('Not ready to adopt')).toBeInTheDocument();
    expect(within(detail).getByText('It has no stop rules.')).toBeInTheDocument();
    expectNoLifecycleAction(detail);
    expect(writes(fetchMock)).toHaveLength(1);
  });

  it('shows the alert only once the re-read after a 409 has answered', async () => {
    let answerReread: (response: Response) => void = () => {};
    const heldReread = new Promise<Response>((resolve) => { answerReread = resolve; });
    const fetchMock = routes({
      lifecycle: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) },
      patch: () => jsonResponse({ error: 'The server refused this change.' }, false, 409),
      // The re-read after the refusal is held open until the test answers it.
      libraryRead: (readNumber) => (readNumber > 1 ? (heldReread as unknown as Response) : undefined),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Retire' }));

    // The re-read is in flight: no alert describes it yet, and the action is
    // still saving.
    await waitFor(() => expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(2));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Saving…' })).toBeDisabled();

    await act(async () => {
      answerReread(jsonResponse({ drills: [reference], lifecycle: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) } }));
    });
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(CONFLICT_REREAD)).toBeInTheDocument();
    await waitFor(() => expect(within(detail).getByRole('button', { name: 'Retire' })).toBeEnabled());
  });

  it('says the status could not be read again when the re-read after a 409 fails', async () => {
    const fetchMock = routes({
      lifecycle: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) },
      patch: () => jsonResponse({ error: 'The server refused this change.' }, false, 409),
      libraryRead: (readNumber) => (readNumber > 1 ? jsonResponse({ error: 'unavailable' }, false, 503) : undefined),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    const detailReads = readsOf(fetchMock, DETAIL_URL);
    fireEvent.click(within(detail).getByRole('button', { name: 'Retire' }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(REREAD_FAILED)).toBeInTheDocument();
    expect(within(alert).queryByText(CONFLICT_REREAD)).not.toBeInTheDocument();
    // Nothing current to offer, and the drill is not read on a failed list.
    expect(await within(detail).findByText(STATUS_UNREAD)).toBeInTheDocument();
    expectNoLifecycleAction(detail);
    expect(readsOf(fetchMock, DETAIL_URL)).toBe(detailReads);
    expect(writes(fetchMock)).toHaveLength(1);
  });

  it.each([
    ['superseded', 'A newer version exists', { superseded_at: '2026-09-18T00:00:00.000Z' }],
    ['unavailable', 'Withdrawn', { active: false }],
  ] as const)('shows the %s state as its label and no action', async (state, label, detailOverrides) => {
    const fetchMock = routes({
      details: { [reference.drill_id]: { ...referenceDetail, ...detailOverrides } },
      lifecycle: { [reference.drill_id]: { state, operational_drill_id: null } },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByText(label)).toBeInTheDocument();
    expectNoLifecycleAction(detail);
    // A label, not the readiness verdict: readiness decides only between
    // Promote and not-ready for a drill that could be adopted at all.
    expect(within(detail).queryByText('Not ready to adopt')).not.toBeInTheDocument();
    expect(writes(fetchMock)).toEqual([]);
  });

  it('offers no Retire or Restore when the server names no operational drill to act on', async () => {
    global.fetch = routes({
      lifecycle: { [reference.drill_id]: { state: 'operational', operational_drill_id: null } },
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByText('Operational in this gym')).toBeInTheDocument();
    expectNoLifecycleAction(detail);
  });

  it.each([
    ['the list carries no lifecycle at all', null],
    ['the lifecycle has no entry for this drill', {}],
  ] as const)('says the status could not be read, and offers no action, when %s', async (_case, lifecycle) => {
    global.fetch = routes({ lifecycle }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findByText('Corner exit');
    expect(within(referenceCard('Seeded jab return')).queryByText(/in this gym|Not adopted|Withdrawn|newer version/))
      .not.toBeInTheDocument();

    const detail = await openReference();

    // The census this replaced fell back to "never adopted" and offered
    // Promote on references the server would refuse.
    expect(within(detail).getByText("This drill's status in this gym could not be read.")).toBeInTheDocument();
    expectNoLifecycleAction(detail);
  });
});

// W-D4C repair: the opened drill acts on the freshest status the page has, and
// on none at all rather than a stale one.
describe('the opened drill\'s status', () => {
  it('takes the status its own detail read carries over the older list entry', async () => {
    // The list was read while the drill was not adopted; another coach promoted
    // it before this one opened it, so the detail -- read later -- says so.
    const fetchMock = routes({
      lifecycle: { [reference.drill_id]: NOT_ADOPTED },
      changedBeforeDetail: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findByText('Corner exit');
    // The list's answer, on the card: not adopted, so unlabelled.
    expect(within(referenceCard('Seeded jab return')).queryByText('Operational in this gym')).not.toBeInTheDocument();

    const detail = await openReference();

    expect(within(detail).getByText('Operational in this gym')).toBeInTheDocument();
    // Promote here would be refused by the server: the drill is already adopted.
    expect(within(detail).queryByRole('button', { name: 'Promote' })).not.toBeInTheDocument();
    const retire = within(detail).getByRole('button', { name: 'Retire' });
    expect(retire).toHaveAttribute('id', 'lifecycle-reference-1');

    // And the action acts on the identity the detail named.
    fireEvent.click(retire);
    await screen.findByText(/^Retired\./);
    expect(writes(fetchMock)).toEqual([
      { method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: OPERATIONAL_HEAD, active: false } },
    ]);
    expect(await within(detail).findByRole('button', { name: 'Restore' })).toBeEnabled();
  });

  it('keeps the list entry when the detail carries no status of its own', async () => {
    global.fetch = routes({
      lifecycle: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) },
      detailWithoutLifecycle: true,
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByText('Operational in this gym')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Retire' })).toBeEnabled();
    expect(within(detail).queryByText(STATUS_UNREAD)).not.toBeInTheDocument();
  });

  it.each([
    ['succeeds', undefined, /^Retired\./],
    ['fails with a server fault', () => jsonResponse({ error: 'The server could not finish this change.' }, false, 500), UNKNOWN_UNREAD],
  ] as const)('stops offering an action when the library cannot be read again after a Retire that %s', async (_case, patch, shown) => {
    const fetchMock = routes({
      operational: [authored, promoted],
      lifecycle: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) },
      patch,
      // The first list read (on load) succeeds; every one after it fails.
      libraryRead: (readNumber) => (readNumber > 1 ? jsonResponse({ error: 'unavailable' }, false, 503) : undefined),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    expect(within(detail).getByRole('button', { name: 'Retire' })).toBeEnabled();

    fireEvent.click(within(detail).getByRole('button', { name: 'Retire' }));

    await screen.findByText(shown);
    // The status read before the change is no longer shown as current: it
    // would keep offering the action from before it. Nothing is offered.
    expect(await within(detail).findByText(STATUS_UNREAD)).toBeInTheDocument();
    expectNoLifecycleAction(detail);
    expect(within(detail).queryByText('Operational in this gym')).not.toBeInTheDocument();
    expect(within(detail).queryByText(RETIRE_CONSEQUENCE)).not.toBeInTheDocument();
    expect(screen.getByText('The reference drill library could not be loaded.')).toBeInTheDocument();
    expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(2);
    // The one PATCH, never retried.
    expect(writes(fetchMock)).toHaveLength(1);
  });
});

// W-D4C repair: what an action does is said before it is taken, and the page
// never offers or promises an action the server would refuse.
describe('before a lifecycle action', () => {
  it.each([
    ['Retire', 'operational', RETIRE_CONSEQUENCE, RESTORE_CONSEQUENCE],
    ['Restore', 'retired', RESTORE_CONSEQUENCE, RETIRE_CONSEQUENCE],
  ] as const)('says beside %s what it will do, before anything is pressed', async (action, state, line, otherLine) => {
    const fetchMock = routes({
      lifecycle: { [reference.drill_id]: { state, operational_drill_id: OPERATIONAL_HEAD } },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    const button = within(detail).getByRole('button', { name: action });
    const consequence = within(detail).getByText(line);
    // Beside the button it describes: the same row of actions.
    expect(consequence.parentElement).toBe(button.parentElement);
    expect(within(detail).queryByText(otherLine)).not.toBeInTheDocument();
    expect(writes(fetchMock)).toEqual([]);
  });

  it('says neither consequence beside Promote', async () => {
    global.fetch = routes() as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).getByRole('button', { name: 'Promote' })).toBeEnabled();
    expect(within(detail).queryByText(RETIRE_CONSEQUENCE)).not.toBeInTheDocument();
    expect(within(detail).queryByText(RESTORE_CONSEQUENCE)).not.toBeInTheDocument();
  });

  it('offers no Restore when the retired drill\'s reference has been withdrawn, and says why', async () => {
    const fetchMock = routes({
      details: { [reference.drill_id]: { ...referenceDetail, active: false } },
      lifecycle: { [reference.drill_id]: retiredAt(OPERATIONAL_HEAD) },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    // Still retired in this gym -- that is what it is -- but it cannot come back.
    expect(within(detail).getByText('Retired in this gym')).toBeInTheDocument();
    expect(within(detail).getByText(CANNOT_RESTORE)).toBeInTheDocument();
    expectNoLifecycleAction(detail);
    expect(within(detail).queryByText(RESTORE_CONSEQUENCE)).not.toBeInTheDocument();
    expect(writes(fetchMock)).toEqual([]);
  });

  it('says what Retire does when the adopted drill\'s reference has been withdrawn', async () => {
    const fetchMock = routes({
      details: { [reference.drill_id]: { ...referenceDetail, active: false } },
      lifecycle: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    // Athletes already read nothing of a withdrawn reference, so the usual
    // consequence (out of Learn, open work keeps it) would be false.
    const retire = within(detail).getByRole('button', { name: 'Retire' });
    const consequence = within(detail).getByText(RETIRE_WITHDRAWN_CONSEQUENCE);
    expect(consequence.parentElement).toBe(retire.parentElement);
    expect(within(detail).queryByText(RETIRE_CONSEQUENCE)).not.toBeInTheDocument();
    expect(writes(fetchMock)).toEqual([]);
  });

  it.each([
    ['is still in the reference library', true, `${RETIRED_NOTICE}${RESTORE_PROMISE}`],
    ['has been withdrawn', false, RETIRED_WITHDRAWN_NOTICE],
  ] as const)('promises Restore after a Retire only when the reference %s', async (_case, active, expected) => {
    global.fetch = routes({
      details: { [reference.drill_id]: { ...referenceDetail, active } },
      lifecycle: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) },
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Retire' }));

    const notice = await screen.findByText(/^Retired\./);
    expect(notice.textContent).toBe(expected);
    expect(notice).toHaveAttribute('role', 'status');
    // What the page then offers agrees with what the notice promised.
    if (active) {
      expect(await within(detail).findByRole('button', { name: 'Restore' })).toBeEnabled();
      expect(within(detail).queryByText(CANNOT_RESTORE)).not.toBeInTheDocument();
    } else {
      expect(await within(detail).findByText(CANNOT_RESTORE)).toBeInTheDocument();
      expectNoLifecycleAction(detail);
    }
  });
});

// W-D4C repair: after a lifecycle action, where focus goes and what the coach
// is told about an outcome the page cannot know.
describe('after a lifecycle action', () => {
  it.each([
    ['Promote', NOT_ADOPTED, /^Promoted\./, 'Retire'],
    ['Retire', operationalAt(OPERATIONAL_HEAD), /^Retired\./, 'Restore'],
    ['Restore', retiredAt(OPERATIONAL_HEAD), /^Restored\./, 'Retire'],
  ] as const)('moves focus to the drill\'s lifecycle control on the next frame after a successful %s', async (action, state, notice, next) => {
    const frames = holdAnimationFrames();
    global.fetch = routes({ lifecycle: { [reference.drill_id]: state } }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    frames.run();

    fireEvent.click(within(detail).getByRole('button', { name: action }));
    await screen.findByText(notice);
    const control = await within(detail).findByRole('button', { name: next });
    await waitFor(() => expect(control).toBeEnabled());
    expect(control).toHaveAttribute('id', 'lifecycle-reference-1');

    // Not before the frame: the control was just re-rendered under its id.
    expect(document.activeElement).not.toBe(control);
    expect(frames.run()).toBeGreaterThan(0);
    expect(document.activeElement).toBe(control);
  });

  it.each([
    ['Promote', NOT_ADOPTED],
    ['Retire', operationalAt(OPERATIONAL_HEAD)],
    ['Restore', retiredAt(OPERATIONAL_HEAD)],
  ] as const)('returns focus to the %s control on the next frame when it is refused', async (action, state) => {
    const frames = holdAnimationFrames();
    global.fetch = routes({
      lifecycle: { [reference.drill_id]: state },
      promote: () => jsonResponse({ error: 'Refused.' }, false, 403),
      patch: () => jsonResponse({ error: 'Refused.' }, false, 403),
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    frames.run();

    fireEvent.click(within(detail).getByRole('button', { name: action }));
    await screen.findByRole('alert');
    const control = within(detail).getByRole('button', { name: action });
    await waitFor(() => expect(control).toBeEnabled());
    expect(control).toHaveAttribute('id', 'lifecycle-reference-1');

    // Not before the frame, and not to the page body after it.
    expect(document.activeElement).not.toBe(control);
    await waitFor(() => expect(frames.run()).toBeGreaterThan(0));
    expect(document.activeElement).toBe(control);
  });

  it('leaves focus where the coach moved it while the action was saving', async () => {
    const frames = holdAnimationFrames();
    global.fetch = routes({ lifecycle: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) } }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    frames.run();

    fireEvent.click(within(detail).getByRole('button', { name: 'Retire' }));
    // Before the answer: the coach goes to the Add a drill form and types.
    const nameField = screen.getByLabelText('Name') as HTMLInputElement;
    nameField.focus();
    await screen.findByText(/^Retired\./);
    await waitFor(() => expect(within(detail).getByRole('button', { name: 'Restore' })).toBeEnabled());

    await waitFor(() => expect(frames.run()).toBeGreaterThan(0));
    expect(document.activeElement).toBe(nameField);
  });

  it('moves focus to the drill\'s heading when the new state offers no action', async () => {
    const frames = holdAnimationFrames();
    global.fetch = routes({
      details: { [reference.drill_id]: { ...referenceDetail, active: false } },
      lifecycle: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) },
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    frames.run();

    // Retiring a drill whose reference was withdrawn leaves nothing to press.
    // Focus is on the button, as a real click or keypress leaves it.
    const retire = within(detail).getByRole('button', { name: 'Retire' });
    retire.focus();
    expect(document.activeElement).toBe(retire);
    fireEvent.click(retire);
    expect(await within(detail).findByText(CANNOT_RESTORE)).toBeInTheDocument();
    expectNoLifecycleAction(detail);
    // The button it was on is gone; until the frame, focus is nowhere useful.
    expect(document.activeElement).not.toBe(within(detail).getByRole('heading', { name: 'Seeded jab return' }));

    await waitFor(() => expect(frames.run()).toBeGreaterThan(0));
    expect(document.activeElement).toBe(within(detail).getByRole('heading', { name: 'Seeded jab return' }));
  });

  const ACTIONS = [
    ['Promote', NOT_ADOPTED],
    ['Retire', operationalAt(OPERATIONAL_HEAD)],
    ['Restore', retiredAt(OPERATIONAL_HEAD)],
  ] as const;
  const FAILURES = [
    ['a 500', () => jsonResponse({ error: 'The server could not finish this change.' }, false, 500), 'The server could not finish this change.', 'unknown'],
    ['a 503', () => jsonResponse({ error: 'The server is unavailable.' }, false, 503), 'The server is unavailable.', 'unknown'],
    ['a dropped connection', () => { throw new TypeError('Failed to fetch'); }, 'Failed to fetch', 'unknown'],
    ['a 409 conflict', () => jsonResponse({ error: 'The server refused this change.' }, false, 409), 'The server refused this change.', 'conflict'],
    ['a 403 refusal', () => jsonResponse({ error: 'You cannot change this drill.' }, false, 403), 'You cannot change this drill.', 'refused'],
  ] as const;
  const CASES = ACTIONS.flatMap(([action, state]) =>
    FAILURES.map(([failure, answer, message, outcome]) => [action, failure, state, answer, message, outcome] as const));
  // Every explanation the page has; exactly the expected one may appear.
  const OUTCOME_TEXT = {
    unknown: OUTCOME_UNKNOWN,
    conflict: CONFLICT_REREAD,
    refused: NOTHING_CHANGED,
    reread_failed: REREAD_FAILED,
    unknown_unread: UNKNOWN_UNREAD,
  } as const;

  it.each(CASES)('when %s fails with %s, says what is known about it', async (action, _failure, state, answer, message, outcome) => {
    const fetchMock = routes({
      operational: [authored, promoted],
      lifecycle: { [reference.drill_id]: state },
      promote: answer,
      patch: answer,
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    const libraryReads = readsOf(fetchMock, '/api/pilot/drill-library');
    const operationalReads = readsOf(fetchMock, '/api/pilot/drills');

    fireEvent.click(within(detail).getByRole('button', { name: action }));

    // Settled: the action's own button is back, which it is only once every
    // read the failure started has finished.
    expect(await within(detail).findByRole('button', { name: action })).toBeEnabled();

    // One alert, announced: the server's words, then what they mean.
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText(message)).toBeInTheDocument();
    // Exactly one of the page's explanations, and none of the others.
    for (const [kind, text] of Object.entries(OUTCOME_TEXT)) {
      if (kind === outcome) expect(within(alert).getByText(text)).toBeInTheDocument();
      else expect(within(alert).queryByText(text)).not.toBeInTheDocument();
    }
    if (outcome === 'refused') {
      // A plain refusal changed nothing and left the page current: no reads.
      expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(libraryReads);
      expect(readsOf(fetchMock, '/api/pilot/drills')).toBe(operationalReads);
    } else {
      // Unknown or out of date: both lists were read again, once each, as the alert says.
      await waitFor(() => expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(libraryReads + 1));
      expect(readsOf(fetchMock, '/api/pilot/drills')).toBe(operationalReads + 1);
    }
    expect(screen.queryByText(/^(Promoted|Retired|Restored)\./)).not.toBeInTheDocument();
    expect(writes(fetchMock)).toHaveLength(1);
  });

  it.each([
    ['Promote', NOT_ADOPTED, 'Operational in this gym', 'Retire'],
    ['Retire', operationalAt(OPERATIONAL_HEAD), 'Retired in this gym', 'Restore'],
  ] as const)('shows what the server saved when a %s landed but its answer was lost', async (action, state, label, next) => {
    const fetchMock = routes({
      operational: [authored],
      lifecycle: { [reference.drill_id]: state },
      answerAfterCommit: () => { throw new TypeError('Failed to fetch'); },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    fireEvent.click(within(detail).getByRole('button', { name: action }));

    expect(await screen.findByText(OUTCOME_UNKNOWN)).toBeInTheDocument();
    // The re-read is what shows the change that did land.
    expect(await within(detail).findByText(label)).toBeInTheDocument();
    expect(await within(detail).findByRole('button', { name: next })).toBeEnabled();
    expect(within(detail).queryByRole('button', { name: action })).not.toBeInTheDocument();
  });
});

// W-D4C DISCOVERY: name search and filters on durable, structured fields only.
describe('reference discovery', () => {
  // Each filter below selects a DIFFERENT set of these drills, so a filter
  // reading any field but its own shows the wrong cards. Purposes carry the
  // filter and search words ("jab", "boxing", "defense") on drills whose own
  // fields do not, so prose matching shows up as well.
  const discoveryReferences: ReferenceRow[] = [
    {
      ...reference,
      requires_coach_authorization: false,
    },
    {
      ...reference,
      drill_id: 'reference-2',
      name: 'Slip and counter',
      discipline: 'boxing',
      category: 'defense',
      difficulty: 'intermediate',
      purpose: 'Slip the jab and counter over it.',
      contact_level: 'none',
      requires_coach_authorization: true,
    },
    {
      ...reference,
      drill_id: 'reference-3',
      name: 'Sprawl reset',
      discipline: 'wrestling',
      category: 'defense',
      difficulty: 'fundamentals',
      purpose: 'Defend the shot and reset to a boxing stance.',
      contact_level: 'conditioned',
      requires_coach_authorization: false,
    },
    {
      ...reference,
      drill_id: 'reference-4',
      name: 'Heavy bag rounds',
      discipline: 'conditioning',
      category: 'conditioning',
      difficulty: 'advanced',
      purpose: 'Rounds that hold defense together under fatigue.',
      contact_level: 'light_technical',
      requires_coach_authorization: true,
    },
  ];
  const discoveryLifecycle: LifecycleMap = {
    'reference-1': NOT_ADOPTED,
    'reference-2': { state: 'operational', operational_drill_id: 'operational-2' },
    'reference-3': { state: 'retired', operational_drill_id: 'operational-3' },
    'reference-4': { state: 'superseded', operational_drill_id: null },
    // The server derives a state for every reference in the gym, including a
    // withdrawn one the list leaves out. It is not listed, so it is not an option.
    'reference-9': { state: 'unavailable', operational_drill_id: null },
  };
  const ALL = ['Seeded jab return', 'Slip and counter', 'Sprawl reset', 'Heavy bag rounds'];

  async function renderDiscovery(options: RouteOptions = {}) {
    const fetchMock = routes({
      operational: [authored, promoted],
      references: discoveryReferences,
      details: Object.fromEntries(
        discoveryReferences.map((row) => [row.drill_id, { ...referenceDetail, ...row, lineage_id: row.drill_id }]),
      ),
      lifecycle: discoveryLifecycle,
      ...options,
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await screen.findByText('Heavy bag rounds');
    return fetchMock;
  }

  it('lists every reference drill and says how many it is showing', async () => {
    await renderDiscovery();

    expect(listedReferenceNames()).toEqual(ALL);
    expect(screen.getByText('Showing 4 of 4 reference drills')).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search by name' })).toHaveValue('');
  });

  it('searches names case-insensitively, and never matches purpose text', async () => {
    await renderDiscovery();
    const search = screen.getByRole('searchbox', { name: 'Search by name' });

    // "Slip and counter" says "jab" in its purpose; only the NAME counts.
    fireEvent.change(search, { target: { value: 'JAB' } });
    expect(listedReferenceNames()).toEqual(['Seeded jab return']);
    expect(screen.getByText('Showing 1 of 4 reference drills')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: '  sPrAwL ' } });
    expect(listedReferenceNames()).toEqual(['Sprawl reset']);

    // A word only a purpose carries matches nothing.
    fireEvent.change(search, { target: { value: 'fatigue' } });
    expect(listedReferenceNames()).toEqual([]);
    expect(screen.getByText('Showing 0 of 4 reference drills')).toBeInTheDocument();
  });

  it.each([
    ['Discipline', 'boxing', ['Seeded jab return', 'Slip and counter']],
    ['Category', 'defense', ['Slip and counter', 'Sprawl reset']],
    ['Difficulty', 'fundamentals', ['Seeded jab return', 'Sprawl reset']],
    ['Contact', 'light_technical', ['Seeded jab return', 'Heavy bag rounds']],
    ['Coach authorization', 'required', ['Slip and counter', 'Heavy bag rounds']],
    ['In this gym', 'retired', ['Sprawl reset']],
  ])('narrows by %s = %s on that field alone', async (label, value, expected) => {
    await renderDiscovery();

    fireEvent.change(filterSelect(label), { target: { value } });

    expect(filterSelect(label)).toHaveValue(value);
    expect(listedReferenceNames()).toEqual(expected);
    expect(screen.getByText(`Showing ${expected.length} of 4 reference drills`)).toHaveAttribute('role', 'status');
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
  });

  it('combines the search with the filters', async () => {
    await renderDiscovery();

    fireEvent.change(filterSelect('Discipline'), { target: { value: 'boxing' } });
    fireEvent.change(filterSelect('Category'), { target: { value: 'defense' } });
    expect(listedReferenceNames()).toEqual(['Slip and counter']);

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search by name' }), { target: { value: 'jab' } });
    expect(listedReferenceNames()).toEqual([]);
  });

  it('offers only the values the listed drills actually have', async () => {
    await renderDiscovery();

    expect(optionTexts(filterSelect('Discipline'))).toEqual(['Any', 'boxing', 'conditioning', 'wrestling']);
    expect(optionTexts(filterSelect('Category'))).toEqual(['Any', 'conditioning', 'defense', 'striking']);
    expect(optionTexts(filterSelect('Difficulty'))).toEqual(['Any', 'advanced', 'fundamentals', 'intermediate']);
    expect(optionTexts(filterSelect('Contact'))).toEqual(['Any', 'Conditioned contact', 'Light technical contact', 'No contact']);
    expect(optionTexts(filterSelect('Coach authorization'))).toEqual(['Any', 'Not required', 'Required']);
    // No "Withdrawn": the only withdrawn reference is not in the list.
    expect(optionTexts(filterSelect('In this gym'))).toEqual([
      'Any',
      'Not adopted',
      'Operational in this gym',
      'Retired in this gym',
      'A newer version exists',
    ]);
  });

  it('clears the search and every filter at once', async () => {
    await renderDiscovery();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search by name' }), { target: { value: 'slip' } });
    fireEvent.change(filterSelect('Discipline'), { target: { value: 'boxing' } });
    fireEvent.change(filterSelect('In this gym'), { target: { value: 'operational' } });
    expect(listedReferenceNames()).toEqual(['Slip and counter']);

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));

    expect(listedReferenceNames()).toEqual(ALL);
    expect(screen.getByText('Showing 4 of 4 reference drills')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search by name' })).toHaveValue('');
    for (const label of ['Discipline', 'Category', 'Difficulty', 'Contact', 'Coach authorization', 'In this gym']) {
      expect(filterSelect(label)).toHaveValue('');
    }
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
  });

  it('puts focus in the search box when the filters are cleared, not on the page body', async () => {
    await renderDiscovery();
    const search = screen.getByRole('searchbox', { name: 'Search by name' });
    fireEvent.change(search, { target: { value: 'slip' } });
    fireEvent.change(filterSelect('Discipline'), { target: { value: 'boxing' } });

    // Where focus is as the button is pressed, by keyboard or pointer.
    const clear = screen.getByRole('button', { name: 'Clear filters' });
    clear.focus();
    expect(document.activeElement).toBe(clear);

    fireEvent.click(clear);

    // The button that held focus is gone with the filters it cleared.
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(search);
    expect(search).toHaveValue('');
  });

  it('says when nothing matches, and does not call the library empty', async () => {
    await renderDiscovery();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search by name' }), { target: { value: 'guard' } });

    expect(screen.getByText('No reference drills match this search and these filters.')).toBeInTheDocument();
    expect(screen.getByText('Showing 0 of 4 reference drills')).toBeInTheDocument();
    expect(listedReferenceNames()).toEqual([]);
    expect(screen.queryByText('No reference drills are available.')).not.toBeInTheDocument();
  });

  it('hides the search and filters while a drill is open, and brings them back', async () => {
    await renderDiscovery();
    // Filter down to nothing, then open a drill from its operational card.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search by name' }), { target: { value: 'zzz' } });
    expect(screen.getByText('No reference drills match this search and these filters.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'View instructions: Seeded jab return' }));
    await screen.findByRole('article', { name: 'Seeded jab return' });

    // jsdom loads no CSS, so visibility is asserted on the class that hides it.
    expect(discoveryPanel().classList.contains('hidden')).toBe(true);
    expect(screen.queryByText('No reference drills match this search and these filters.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Back to the reference library' }));

    expect(discoveryPanel().classList.contains('hidden')).toBe(false);
    expect(screen.getByRole('searchbox', { name: 'Search by name' })).toHaveValue('zzz');
  });

  it('writes nothing, and reads nothing new, while opening, searching and filtering', async () => {
    const fetchMock = await renderDiscovery();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search by name' }), { target: { value: 'slip' } });
    for (const [label, value] of [
      ['Discipline', 'boxing'],
      ['Category', 'defense'],
      ['Difficulty', 'intermediate'],
      ['Contact', 'none'],
      ['Coach authorization', 'required'],
      ['In this gym', 'operational'],
    ]) {
      fireEvent.change(filterSelect(label), { target: { value } });
    }
    expect(listedReferenceNames()).toEqual(['Slip and counter']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await openReference('Slip and counter');
    fireEvent.click(screen.getByRole('button', { name: 'Back to the reference library' }));
    await openReference('Sprawl reset');

    expect(writes(fetchMock)).toEqual([]);
    // Filtering narrows the list the server already sent; it is not a query.
    expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(1);
    expect(readsOf(fetchMock, '/api/pilot/drills')).toBe(1);
  });
});

// "Gym-authored" was false for every promoted drill (OD-2026-09-19-001).
describe('the operational drills section', () => {
  it('is called Operational drills and says where each drill came from', async () => {
    global.fetch = routes({ operational: [authored, promoted] }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findByText('Corner exit');

    expect(screen.getByRole('heading', { name: 'Operational drills' })).toBeInTheDocument();
    expect(screen.queryByText(/Gym-authored/i)).not.toBeInTheDocument();
    expect(screen.getByText('Footwork · Written by this gym')).toBeInTheDocument();
    expect(screen.getByText('striking · From the reference library')).toBeInTheDocument();
  });

  it('opens a promoted drill\'s exact reference by its pointer; a hand-written drill has nothing to open', async () => {
    const fetchMock = routes({
      operational: [authored, promoted],
      lifecycle: { [reference.drill_id]: { state: 'operational', operational_drill_id: promoted.drill_id } },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findByText('Corner exit');

    // The operational card's control is named for what it opens -- the drill's
    // instructions -- so it is not a second "View drill" with the same name.
    expect(screen.getAllByRole('button', { name: 'View drill: Seeded jab return' })).toHaveLength(1);
    const instructions = screen.getByRole('button', { name: 'View instructions: Seeded jab return' });
    expect(screen.queryByRole('button', { name: 'View instructions: Corner exit' })).not.toBeInTheDocument();

    fireEvent.click(instructions);
    expect(await screen.findByRole('article', { name: 'Seeded jab return' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/pilot/drill-library?drill_id=reference-1',
      expect.objectContaining({ method: 'GET' }),
    );
  });
});

// W-D4C round-2 repair: a filter whose chosen value an action has just emptied
// must go on showing that value -- it is still what narrows the list -- rather
// than show "Any" while filtering everything out.
describe('discovery after a lifecycle action', () => {
  it('keeps showing the chosen "In this gym" filter after Restore empties it, and "Any" then lists the drill', async () => {
    const fetchMock = routes({ lifecycle: { [reference.drill_id]: retiredAt(OPERATIONAL_HEAD) } });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findAllByRole('button', { name: 'View drill: Seeded jab return' });
    fireEvent.change(filterSelect('In this gym'), { target: { value: 'retired' } });
    expect(listedReferenceNames()).toEqual(['Seeded jab return']);

    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Restore' }));
    await screen.findByText(/^Restored\./);
    fireEvent.click(screen.getByRole('button', { name: 'Back to the reference library' }));

    const select = filterSelect('In this gym');
    expect(select.value).toBe('retired');
    expect(select.selectedOptions[0]?.textContent).toBe('Retired in this gym');
    expect(listedReferenceNames()).toEqual([]);
    expect(screen.getByText('Showing 0 of 1 reference drills')).toBeInTheDocument();
    expect(screen.getByText('No reference drills match this search and these filters.')).toBeInTheDocument();

    fireEvent.change(select, { target: { value: '' } });
    expect(listedReferenceNames()).toEqual(['Seeded jab return']);
    // Once no longer chosen, the emptied state is no longer offered.
    expect(optionTexts(filterSelect('In this gym'))).toEqual(['Any', 'Operational in this gym']);
    expect(writes(fetchMock)).toHaveLength(1);
  });
});

describe('Back after the opening card is gone', () => {
  it('focuses the search box when the card that opened the drill is filtered out', async () => {
    const frames = holdAnimationFrames();
    global.fetch = routes({ lifecycle: { [reference.drill_id]: retiredAt(OPERATIONAL_HEAD) } }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findAllByRole('button', { name: 'View drill: Seeded jab return' });
    fireEvent.change(filterSelect('In this gym'), { target: { value: 'retired' } });
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Restore' }));
    await screen.findByText(/^Restored\./);
    await waitFor(() => expect(frames.run()).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole('button', { name: 'Back to the reference library' }));
    // The restored drill no longer matches "Retired in this gym": no card.
    expect(listedReferenceNames()).toEqual([]);
    expect(frames.run()).toBeGreaterThan(0);
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search by name' }));
  });
});

// W-D4C round-4/5 repair: an action binds the coach to its drill until it has
// finished -- its request AND every re-read after it -- and nothing else can
// start meanwhile, so nothing it reports can land on another drill or be
// mixed up with a second action.
describe('while an action is running', () => {
  const otherReference = { ...reference, drill_id: 'reference-2', name: 'Other reference drill' };
  const otherOperational = { ...promoted, drill_id: 'authored-3', reference_drill_id: 'reference-2', name: 'Other promoted drill' };
  const ACTION_NAMES = ['Promote', 'Retire', 'Restore', 'Saving…', 'Promoting...'];

  /** The Add a drill form -- every field and its button -- is never part of the lock. */
  function expectAddDrillFormUsable() {
    for (const id of ['drill-name', 'drill-category', 'drill-focus', 'drill-cues', 'drill-difficulty']) {
      expect(document.getElementById(id)).toBeEnabled();
    }
    expect(screen.getByRole('button', { name: 'Add drill' })).toBeEnabled();
  }

  /** Every navigation and action control the lock covers, by the name it has now. */
  function lockedControls(detail: HTMLElement) {
    const own = within(detail).queryAllByRole('button').filter((button) => ACTION_NAMES.includes(button.textContent ?? ''));
    expect(own.length).toBeGreaterThan(0);
    return [
      screen.getByRole('button', { name: 'Back to the reference library' }),
      screen.getByRole('button', { name: 'View instructions: Other promoted drill' }),
      screen.getByRole('button', { name: 'View drill: Other reference drill' }),
      ...own,
    ];
  }

  const PHASES = ['the save request', 'the list re-read', 'the drill re-read'] as const;
  const CASES = (['Retire', 'Promote'] as const).flatMap((action) => PHASES.map((phase) => [action, phase] as const));

  it.each(CASES)('keeps the coach on the drill, starting nothing, while %s waits on %s', async (action, phase) => {
    let answer: (response: Response) => void = () => {};
    const held = new Promise<Response>((resolve) => { answer = resolve; });
    const state = action === 'Retire' ? operationalAt(OPERATIONAL_HEAD) : NOT_ADOPTED;
    const lifecycle = { [reference.drill_id]: state, [otherReference.drill_id]: NOT_ADOPTED };
    const write = phase === 'the save request'
      ? () => held as unknown as Response
      : () => jsonResponse({ error: 'The server refused this change.' }, false, 409);
    const fetchMock = routes({
      operational: [authored, otherOperational],
      references: [reference, otherReference],
      details: { [otherReference.drill_id]: { ...referenceDetail, ...otherReference } },
      lifecycle,
      patch: write,
      promote: write,
      libraryRead: (n) => (phase === 'the list re-read' && n === 2 ? (held as unknown as Response) : undefined),
      detailRead: (n) => (phase === 'the drill re-read' && n === 2 ? (held as unknown as Response) : undefined),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: action }));

    // Wait until the held phase is the one running.
    if (phase === 'the list re-read') await waitFor(() => expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(2));
    if (phase === 'the drill re-read') await waitFor(() => expect(readsOf(fetchMock, DETAIL_URL)).toBe(2));

    // Held: nothing that leaves the drill or starts an action is enabled, and
    // pressing them does nothing. The Add a drill form is not locked.
    const locked = lockedControls(detail);
    for (const control of locked) expect(control).toBeDisabled();
    for (const control of locked) fireEvent.click(control);
    expect(readsOf(fetchMock, '/api/pilot/drill-library?drill_id=reference-2')).toBe(0);
    expect(writes(fetchMock)).toHaveLength(1);
    expectAddDrillFormUsable();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await act(async () => {
      answer(phase === 'the save request'
        ? jsonResponse({ error: 'The server refused this change.' }, false, 409)
        : phase === 'the list re-read'
          ? jsonResponse({ drills: [reference, otherReference], lifecycle })
          : jsonResponse({ drill: referenceDetail, lifecycle: state }));
    });
    await screen.findByRole('alert');
    // Finished: the same drill is still the one open, and everything is enabled again.
    expect(screen.getByRole('article', { name: 'Seeded jab return' })).toBeInTheDocument();
    await waitFor(() => {
      for (const control of lockedControls(detail)) expect(control).toBeEnabled();
    });
    expect(writes(fetchMock)).toHaveLength(1);
  });

  it.each([
    ['Retire', operationalAt(OPERATIONAL_HEAD), retiredAt(OPERATIONAL_HEAD), /^Retired\./],
    ['Promote', NOT_ADOPTED, operationalAt(promoted.drill_id), /^Promoted\./],
  ] as const)('keeps the coach on the drill, starting nothing, while a successful %s re-reads the lists', async (action, before, after, notice) => {
    let answer: (response: Response) => void = () => {};
    const held = new Promise<Response>((resolve) => { answer = resolve; });
    const fetchMock = routes({
      operational: [authored, otherOperational],
      references: [reference, otherReference],
      details: { [otherReference.drill_id]: { ...referenceDetail, ...otherReference } },
      lifecycle: { [reference.drill_id]: before, [otherReference.drill_id]: NOT_ADOPTED },
      // The write succeeds; the list re-read after it is held.
      libraryRead: (n) => (n === 2 ? (held as unknown as Response) : undefined),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: action }));
    await waitFor(() => expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(2));

    const locked = lockedControls(detail);
    for (const control of locked) expect(control).toBeDisabled();
    for (const control of locked) fireEvent.click(control);
    expect(readsOf(fetchMock, '/api/pilot/drill-library?drill_id=reference-2')).toBe(0);
    expect(writes(fetchMock)).toHaveLength(1);
    expectAddDrillFormUsable();
    // The notice speaks of this drill's new state: not before it is read.
    expect(screen.queryByText(notice)).not.toBeInTheDocument();

    await act(async () => {
      answer(jsonResponse({ drills: [reference, otherReference], lifecycle: { [reference.drill_id]: after, [otherReference.drill_id]: NOT_ADOPTED } }));
    });
    expect(await screen.findByText(notice)).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Seeded jab return' })).toBeInTheDocument();
    await waitFor(() => {
      for (const control of lockedControls(detail)) expect(control).toBeEnabled();
    });
    expect(writes(fetchMock)).toHaveLength(1);
  });

  it('offers the next action only once a refused Promote\'s re-reads have finished', async () => {
    // Promoted elsewhere: the list re-read shows the drill operational while
    // the drill's own re-read is still held. Retire appears -- disabled.
    let answerDetail: (response: Response) => void = () => {};
    const heldDetail = new Promise<Response>((resolve) => { answerDetail = resolve; });
    const fetchMock = routes({
      promote: () => jsonResponse({ error: 'This drill is already promoted in this gym.' }, false, 409),
      libraryRead: (n) => (n === 2
        ? jsonResponse({ drills: [reference], lifecycle: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) } })
        : undefined),
      detailRead: (n) => (n === 2 ? (heldDetail as unknown as Response) : undefined),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Promote' }));

    const retire = await within(detail).findByRole('button', { name: 'Retire' });
    expect(retire).toBeDisabled();
    fireEvent.click(retire);
    expect(writes(fetchMock)).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await act(async () => {
      answerDetail(jsonResponse({ drill: referenceDetail, lifecycle: operationalAt(OPERATIONAL_HEAD) }));
    });
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('This drill is already promoted in this gym.')).toBeInTheDocument();
    await waitFor(() => expect(within(detail).getByRole('button', { name: 'Retire' })).toBeEnabled());
    expect(writes(fetchMock)).toHaveLength(1);
  });

  it('shows the alert only once the drill\'s own re-read has answered', async () => {
    let answerDetail: (response: Response) => void = () => {};
    const heldDetail = new Promise<Response>((resolve) => { answerDetail = resolve; });
    const fetchMock = routes({
      promote: () => jsonResponse({ error: 'This gym already has a drill named "Seeded jab return".' }, false, 409),
      // The first detail read opens the drill; the second -- the re-read after
      // the refusal -- is held open until the test answers it.
      detailRead: (readNumber) => (readNumber === 2 ? (heldDetail as unknown as Response) : undefined),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Promote' }));

    await waitFor(() => expect(readsOf(fetchMock, DETAIL_URL)).toBe(2));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Promoting...' })).toBeDisabled();

    await act(async () => {
      answerDetail(jsonResponse({ drill: referenceDetail, lifecycle: NOT_ADOPTED }));
    });
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(CONFLICT_REREAD)).toBeInTheDocument();
  });
});

describe('Back', () => {
  it('returns focus to the card that opened the drill when it is still there', async () => {
    const frames = holdAnimationFrames();
    global.fetch = routes() as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await openReference();
    frames.run();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the reference library' }));
    expect(frames.run()).toBeGreaterThan(0);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'View drill: Seeded jab return' }));
  });

  it('focuses the Reference library heading when the library could not be read again', async () => {
    const frames = holdAnimationFrames();
    global.fetch = routes({
      lifecycle: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) },
      patch: () => jsonResponse({ error: 'The server refused this change.' }, false, 409),
      libraryRead: (readNumber) => (readNumber > 1 ? jsonResponse({ error: 'unavailable' }, false, 503) : undefined),
    }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Retire' }));
    await screen.findByText(REREAD_FAILED);
    const back = screen.getByRole('button', { name: 'Back to the reference library' });
    await waitFor(() => expect(back).toBeEnabled());
    frames.run();

    fireEvent.click(back);
    // No card and no search box: the library did not load.
    expect(screen.queryByRole('searchbox', { name: 'Search by name' })).not.toBeInTheDocument();
    expect(frames.run()).toBeGreaterThan(0);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Reference library' }));
  });
});

describe('the notice after an action', () => {
  it('goes when the coach goes Back, since it speaks of the drill being left', async () => {
    global.fetch = routes({ lifecycle: { [reference.drill_id]: operationalAt(OPERATIONAL_HEAD) } }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Retire' }));
    await screen.findByText(/^Retired\./);
    const back = screen.getByRole('button', { name: 'Back to the reference library' });
    await waitFor(() => expect(back).toBeEnabled());

    fireEvent.click(back);
    expect(screen.queryByText(/^Retired\./)).not.toBeInTheDocument();
  });
});

// #1471 P10-04A: each operational drill's versions and the proposals on it,
// and the queue of proposals waiting for review.
describe('versions and proposals', () => {
  const v1: PilotDrillVersionRow = {
    organization_id: 'org-1', drill_id: 'corner-v1', name: 'Corner exit', category: 'Footwork',
    focus: 'Leave the ropes.', cues: ['Turn first'], difficulty: 'beginner', active: false, version: 1,
    lineage_id: 'corner-v1', supersedes_drill_id: null, superseded_at: null, superseded_by_drill_id: 'authored-1',
    reference_drill_id: null, created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z',
  };
  const v2: PilotDrillVersionRow = { ...v1, drill_id: 'authored-1', focus: 'Leave the ropes safely.', active: true, version: 2, supersedes_drill_id: 'corner-v1', superseded_by_drill_id: null };
  const waitingProposal = (id: string, state: 'proposed' | 'under_review'): DrillChangeProposalListing => ({
    proposal_id: id, organization_id: 'org-1', lineage_id: 'corner-v1', based_on_drill_id: 'authored-1',
    proposed_by_account_id: 'acct-hidden', proposed_by_role: 'coach', rationale: `Why ${id}.`,
    proposed_change: { focus: 'Pivot off the ropes.' }, observation_note_ids: [], review_state: state,
    reviewed_by_account_id: null, reviewed_at: null, review_note: null, resulting_drill_id: null,
    created_at: '2026-10-03T00:00:00.000Z', updated_at: '2026-10-03T00:00:00.000Z',
    current_drill_id: 'authored-1', base_is_current: true, lineage_retired: false,
  });
  const proposals = [waitingProposal('p-review', 'under_review'), waitingProposal('p-new', 'proposed')];

  afterEach(() => {
    mockSessionRole = 'coach';
  });

  it('lists proposals waiting, proposed before under review, and opens the panel from one', async () => {
    global.fetch = routes({ proposals, versions: [v1, v2] }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await screen.findByRole('heading', { name: 'Proposals waiting' });
    const reviews = await screen.findAllByRole('button', { name: 'Review proposal: Corner exit' });
    const queue = reviews[0].closest('ul') as HTMLElement;
    expect(within(queue).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('Why p-new.'),
      expect.stringContaining('Why p-review.'),
    ]);

    fireEvent.click(reviews[0]);
    const panel = await screen.findByRole('region', { name: 'Versions and proposals: Corner exit' });
    expect(await within(panel).findByText('Why p-new.')).toBeInTheDocument();
    expect(within(panel).getByText('Version 2: Corner exit').parentElement).toHaveTextContent('Current');
  });

  it('opens from the operational card; a coach sees the proposals without Adopt or Decline', async () => {
    mockSessionRole = 'coach';
    global.fetch = routes({ proposals, versions: [v1, v2] }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Versions and proposals: Corner exit' }));
    const panel = await screen.findByRole('region', { name: 'Versions and proposals: Corner exit' });
    await within(panel).findByText('Why p-new.');

    expect(within(panel).queryByRole('button', { name: /^Adopt the proposal/ })).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /^Decline the proposal/ })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('acct-hidden');
  });

  it.each(['organization_admin', 'admin'] as const)('offers %s Adopt and Decline', async (role) => {
    mockSessionRole = role;
    global.fetch = routes({ proposals, versions: [v1, v2] }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Versions and proposals: Corner exit' }));
    const panel = await screen.findByRole('region', { name: 'Versions and proposals: Corner exit' });
    await within(panel).findByText('Why p-new.');

    expect(within(panel).getAllByRole('button', { name: /^Adopt the proposal/ })).toHaveLength(2);
    expect(within(panel).getAllByRole('button', { name: /^Decline the proposal/ })).toHaveLength(2);
  });

  it.each(['coach', 'organization_admin', 'admin'] as const)('offers %s Reinstate on an earlier version, never on the current one', async (role) => {
    mockSessionRole = role;
    global.fetch = routes({ proposals, versions: [v1, v2] }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Versions and proposals: Corner exit' }));
    const panel = await screen.findByRole('region', { name: 'Versions and proposals: Corner exit' });
    await within(panel).findByText('Why p-new.');

    expect(within(panel).getAllByRole('button', { name: /^Reinstate/ }).map((button) => button.textContent)).toEqual(['Reinstate version 1']);
  });

  it.each(['athlete', 'platform_owner'] as const)('offers %s no Reinstate', async (role) => {
    mockSessionRole = role;
    global.fetch = routes({ proposals, versions: [v1, v2] }) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Versions and proposals: Corner exit' }));
    const panel = await screen.findByRole('region', { name: 'Versions and proposals: Corner exit' });
    await within(panel).findByText('Why p-new.');

    expect(within(panel).queryByRole('button', { name: /^Reinstate/ })).not.toBeInTheDocument();
  });

  it('reinstates that version by its own drill id, then reads the panel and the drills again', async () => {
    mockSessionRole = 'coach';
    const fetchMock = routes({
      proposals,
      versions: [v1, v2],
      patch: () => jsonResponse({ ok: true, organization_id: 'org-1', drill: v2, reinstated_from_drill_id: 'corner-v1', previous_drill_id: 'authored-1' }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Versions and proposals: Corner exit' }));
    const panel = await screen.findByRole('region', { name: 'Versions and proposals: Corner exit' });
    await within(panel).findByText('Why p-new.');
    const drillReadsBefore = readsOf(fetchMock, '/api/pilot/drills');

    fireEvent.click(within(panel).getByRole('button', { name: 'Reinstate version 1' }));

    expect(await within(panel).findByText(/^Reinstated version 1 as /)).toBeInTheDocument();
    expect(writes(fetchMock)).toEqual([
      { method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: 'corner-v1', reinstate: true } },
    ]);
    await waitFor(() => expect(readsOf(fetchMock, '/api/pilot/drills')).toBe(drillReadsBefore + 1));
  });

  it('says an empty queue is empty, and a failed queue read is a failure', async () => {
    global.fetch = routes() as unknown as typeof fetch;
    const { unmount } = render(<CoachDrillLibraryPage />);
    expect(await screen.findByText('No proposed changes are waiting for review.')).toBeInTheDocument();
    unmount();

    const failing = routes();
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith('/api/pilot/drills/proposals?')
        ? jsonResponse({ error: 'down' }, false, 500)
        : failing(input, init)) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    expect(await screen.findByText(/could not be loaded. This is a failure to load, not an empty queue./)).toBeInTheDocument();
  });
});

describe('What to score (OD-2026-11-16-003 ruling 1; lane CAT-d)', () => {
  const KPI_LISTS = [
    {
      listKey: 'drill', title: 'Core Drill KPIs Worth Scoring', sourceDoc: 'DOC-041',
      scoringRuleText: 'Use simple counts, yes-no marks, or three-level ratings when possible.',
      kpis: [
        { ordinal: 1, name: 'Clean exits.', scoringKind: 'count', levelAnchors: null, draft: true },
        { ordinal: 2, name: 'Reset quality.', scoringKind: 'three_level', levelAnchors: { 3: 'Restores without a cue.', 1: 'Starts broken.', 2: 'Restores some.' }, draft: true },
      ],
    },
    {
      listKey: 'room', title: 'Core Behavioral KPIs', sourceDoc: 'DOC-027',
      scoringRuleText: 'Use simple counts or simple quality ratings.',
      kpis: [{ ordinal: 1, name: 'Chasing instances.', scoringKind: null, levelAnchors: null, draft: false }],
    },
  ];
  const withKpis = (answer: () => Response) => {
    const base = routes();
    return (async (input: RequestInfo | URL, init?: RequestInit) =>
      (String(input) === '/api/pilot/coach/behavior-kpis' ? answer() : base(input, init))) as unknown as typeof fetch;
  };

  it('shows the two lists side by side, each in its own order with its own scoring line, drafts marked', async () => {
    global.fetch = withKpis(() => jsonResponse({ lists: KPI_LISTS }));
    render(<CoachDrillLibraryPage />);
    const drill = await screen.findByRole('article', { name: 'Core Drill KPIs Worth Scoring' });
    const panel = screen.getByRole('region', { name: 'What to score' });
    expect(panel).toContainElement(drill);
    const room = within(panel).getByRole('article', { name: 'Core Behavioral KPIs' });
    // Once read, the loading line is gone.
    expect(within(panel).queryByText('Loading what to score…')).not.toBeInTheDocument();
    expect(within(drill).getByText('Clean exits.')).toBeInTheDocument();
    expect(within(drill).getAllByText(/DRAFT, FOR COACH REVIEW/)).toHaveLength(2);
    expect(within(drill).getByText('Use simple counts, yes-no marks, or three-level ratings when possible.')).toBeInTheDocument();
    expect(within(drill).getAllByText(/^\d: /).map((item) => item.textContent)).toEqual(['1: Starts broken.', '2: Restores some.', '3: Restores without a cue.']);
    expect(within(room).getByText('Chasing instances.')).toBeInTheDocument();
    expect(within(room).queryByText(/DRAFT/)).not.toBeInTheDocument();
    expect(within(room).getByText('Use simple counts or simple quality ratings.')).toBeInTheDocument();
    expect(await screen.findByText('Seeded jab return')).toBeInTheDocument();
  });

  it('a malformed answer (a list with no KPIs) shows the failure line and leaves the drill library standing', async () => {
    global.fetch = withKpis(() => jsonResponse({ lists: [{ listKey: 'drill', title: 'x', sourceDoc: 'DOC-041', scoringRuleText: null }] }));
    render(<CoachDrillLibraryPage />);
    expect(await screen.findByText('The KPI lists could not be loaded.')).toBeInTheDocument();
    expect(await screen.findByText('Seeded jab return')).toBeInTheDocument();
  });

  // P7 (OD-2026-11-17-009, OW25-34 A): while the lists are being read the panel
  // says so, instead of showing nothing and then appearing.
  it('says it is loading while the lists are being read', async () => {
    let answer: (response: Response) => void = () => {};
    global.fetch = withKpis(() => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response);
    render(<CoachDrillLibraryPage />);
    const panel = await screen.findByRole('region', { name: 'What to score' });
    expect(within(panel).getByRole('status')).toHaveTextContent('Loading what to score…');
    await act(async () => {
      answer(jsonResponse({ lists: KPI_LISTS }));
    });
    expect(await screen.findByRole('article', { name: 'Core Behavioral KPIs' })).toBeInTheDocument();
    expect(screen.queryByText('Loading what to score…')).not.toBeInTheDocument();
  });

  it('says so when the lists cannot be loaded, and the drill library still loads', async () => {
    global.fetch = withKpis(() => jsonResponse({ error: 'boom' }, false, 500));
    render(<CoachDrillLibraryPage />);
    expect(await screen.findByText('The KPI lists could not be loaded.')).toBeInTheDocument();
    expect(await screen.findByText('Seeded jab return')).toBeInTheDocument();
  });
});

// THE EDIT BUTTON (OD-2026-11-19-005, OW25-51; lane ED-UI PR1). It opens a form
// over the opened reference drill; a save is PATCH /api/pilot/drill-library,
// which writes the drill's next version, and the page then opens that version
// as the server answers it.
describe('Edit (lane ED-UI)', () => {
  afterEach(() => {
    mockSessionRole = 'coach';
  });

  const editButton = () => screen.queryByRole('button', { name: 'Edit: Seeded jab return' });

  it.each(['coach', 'organization_admin', 'admin'] as const)('is offered to %s, the roles the edit route admits', async (role) => {
    mockSessionRole = role;
    global.fetch = routes() as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    const drill = await openReference();
    expect(within(drill).getByRole('button', { name: 'Edit: Seeded jab return' })).toHaveTextContent('Edit');
  });

  it.each(['platform_owner', 'volunteer', 'staff', 'athlete', 'parent', 'board'] as const)(
    'is not offered to %s, whom the edit route refuses',
    async (role) => {
      mockSessionRole = role;
      global.fetch = routes() as unknown as typeof fetch;
      render(<CoachDrillLibraryPage />);
      await openReference();
      expect(editButton()).not.toBeInTheDocument();
    },
  );

  it('is not offered while the session role is still unread', async () => {
    mockSessionRole = null;
    global.fetch = routes() as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    expect(editButton()).not.toBeInTheDocument();
  });

  it('is not offered on a superseded version, which the route refuses to edit', async () => {
    global.fetch = routes({ details: { [reference.drill_id]: { ...referenceDetail, superseded_at: '2026-11-01T00:00:00.000Z' } } }) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    const drill = await openReference();
    expect(within(drill).getByText(/Superseded by a newer version\./)).toBeInTheDocument();
    expect(editButton()).not.toBeInTheDocument();
  });

  it('saves the change as the next version, opens that version from the server, and says so', async () => {
    const fetchMock = routes();
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    fireEvent.click(editButton()!);

    const form = screen.getByRole('region', { name: 'Edit Seeded jab return' });
    expect(screen.queryByRole('article', { name: 'Seeded jab return' })).not.toBeInTheDocument();
    fireEvent.change(within(form).getByLabelText('What it is for'), { target: { value: 'Bring the hand home.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Saved as version 2.')).toHaveAttribute('role', 'status');
    expect(writes(fetchMock)).toEqual([
      { method: 'PATCH', url: '/api/pilot/drill-library', body: { drill_id: 'reference-1', purpose: 'Bring the hand home.' } },
    ]);
    // The version shown is the server's: read by the id it answered with.
    expect(readsOf(fetchMock, '/api/pilot/drill-library?drill_id=reference-1-v2')).toBe(1);
    const drill = await screen.findByRole('article', { name: 'Seeded jab return' });
    expect(within(drill).getByText('Bring the hand home.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Edit Seeded jab return' })).not.toBeInTheDocument();
  });

  it('holds Back through the re-reads after a save, until the new version is shown', async () => {
    let release: (response: Response) => void = () => {};
    global.fetch = routes({
      // The second detail read is the new version's: held, to look at the page while it is in flight.
      detailRead: (read) => (read === 2 ? (new Promise<Response>((resolve) => { release = resolve; }) as unknown as Response) : undefined),
    }) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    fireEvent.click(editButton()!);
    fireEvent.change(within(screen.getByRole('region', { name: 'Edit Seeded jab return' })).getByLabelText('What it is for'), { target: { value: 'Bring the hand home.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Loading the drill...')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Edit Seeded jab return' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to the reference library' })).toBeDisabled();
    await act(async () => {
      release(jsonResponse({ drill: { ...referenceDetail, drill_id: 'reference-1-v2', version: 2 }, lifecycle: NOT_ADOPTED, floor_tested: null }));
    });
    expect(await screen.findByText('Saved as version 2.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to the reference library' })).toBeEnabled();
  });

  it('writes nothing when nothing changed, and says so', async () => {
    const fetchMock = routes();
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    fireEvent.click(editButton()!);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Nothing changed. No new version was written.')).toBeInTheDocument();
    expect(writes(fetchMock)).toEqual([]);
    expect(await screen.findByRole('article', { name: 'Seeded jab return' })).toBeInTheDocument();
  });

  it('Cancel goes back to the drill and writes nothing', async () => {
    const fetchMock = routes();
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    fireEvent.click(editButton()!);
    fireEvent.change(within(screen.getByRole('region', { name: 'Edit Seeded jab return' })).getByLabelText('What it is for'), { target: { value: 'Not this.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    const drill = await screen.findByRole('article', { name: 'Seeded jab return' });
    expect(within(drill).getByText('Return the hand to guard.')).toBeInTheDocument();
    expect(writes(fetchMock)).toEqual([]);
  });

  it('while the form is open, Cancel is the one way out: nothing else can close it and drop what was typed', async () => {
    global.fetch = routes({ operational: [authored, promoted], lifecycle: { [reference.drill_id]: { state: 'operational', operational_drill_id: promoted.drill_id } } }) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    fireEvent.click(editButton()!);
    expect(screen.getByRole('button', { name: 'Back to the reference library' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'View instructions: Seeded jab return' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Back to the reference library' })).toBeEnabled();
  });

  it('after a 409, reads the drill again, so Cancel shows it as it now is', async () => {
    let answer: (response: Response) => void = () => {};
    const stale = 'This is not the current version of the drill. Reload it and edit the current version.';
    const fetchMock = routes({
      editLibrary: () => new Promise<Response>((resolve) => { answer = resolve; }),
      // Another coach's edit landed first: the re-read finds this version superseded.
      detailRead: (read) => (read >= 2
        ? jsonResponse({ drill: { ...referenceDetail, superseded_at: '2026-11-20T00:00:00.000Z' }, lifecycle: NOT_ADOPTED, floor_tested: null })
        : undefined),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    fireEvent.click(editButton()!);
    fireEvent.change(within(screen.getByRole('region', { name: 'Edit Seeded jab return' })).getByLabelText('What it is for'), { target: { value: 'Bring the hand home.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await act(async () => {
      answer(jsonResponse({ error: stale, code: 'DRILL_VERSION_STALE' }, false, 409));
    });

    expect(within(screen.getByRole('region', { name: 'Edit Seeded jab return' })).getByRole('alert')).toHaveTextContent(stale);
    await waitFor(() => expect(readsOf(fetchMock, '/api/pilot/drill-library?drill_id=reference-1')).toBe(2));
    // What was typed is still there to copy; Cancel then shows the drill as the server now has it.
    expect(screen.getByLabelText('What it is for', { selector: 'textarea[id^="edit-drill-"]' })).toHaveValue('Bring the hand home.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const drill = await screen.findByRole('article', { name: 'Seeded jab return' });
    expect(within(drill).getByText(/Superseded by a newer version\./)).toBeInTheDocument();
    expect(editButton()).not.toBeInTheDocument();
  });

  it('keeps Save and Cancel off until the re-read after a refusal has ended', async () => {
    let release: (response: Response) => void = () => {};
    global.fetch = routes({
      editLibrary: () => jsonResponse({ error: 'Taken.', code: 'DRILL_NAME_TAKEN' }, false, 409),
      detailRead: (read) => (read === 2 ? (new Promise<Response>((resolve) => { release = resolve; }) as unknown as Response) : undefined),
    }) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    fireEvent.click(editButton()!);
    fireEvent.change(within(screen.getByRole('region', { name: 'Edit Seeded jab return' })).getByLabelText('What it is for'), { target: { value: 'Bring the hand home.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Taken.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await act(async () => {
      release(jsonResponse({ drill: referenceDetail, lifecycle: NOT_ADOPTED, floor_tested: null }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('after an answer that never came, reads the library and the drill again', async () => {
    const fetchMock = routes({ editLibrary: async () => { throw new TypeError('Failed to fetch'); } });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    const libraryReadsBefore = readsOf(fetchMock, '/api/pilot/drill-library');
    fireEvent.click(editButton()!);
    fireEvent.change(within(screen.getByRole('region', { name: 'Edit Seeded jab return' })).getByLabelText('What it is for'), { target: { value: 'Bring the hand home.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('It is not known whether this change was saved.')).toBeInTheDocument();
    await waitFor(() => expect(readsOf(fetchMock, '/api/pilot/drill-library?drill_id=reference-1')).toBe(2));
    expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(libraryReadsBefore + 1);
  });
});

/*
 * THE OPENED DRILL'S HEADER STANDS ON THE CARD (readable-and-usable, AGENT_KERNEL
 * "UI and visual work" item 2). In the drill case the card is light parchment
 * and every voice in it takes dark card ink. `.ge-drillcase header`, written for
 * the page's own header plaque, also caught the <header> inside the card, so the
 * drill's name, its status line and the "Not ready to adopt" list were dark ink
 * on near-black lacquer (seen at 1024x768, 2026-11-20). This reads every author
 * rule the browser loads and asks which ones reach the real header of the real
 * opened card; none may paint a ground there. Conditional rules (@media) count
 * too, and state pseudo-classes and ::before/::after are stripped before
 * matching, so a plaque that only appears on hover or at one width is caught.
 */
describe('the opened drill\'s header stands on the card', () => {
  const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const SHEETS = `${readDesignSystemCss(DESIGN_SYSTEM_ENTRY)}\n${readFileSync(path.resolve(__dirname, '../../globals.css'), 'utf8')}`;

  /**
   * Every style rule, flat. Rules under @media, @supports or @layer count (a
   * plaque at one width is still a plaque); rules under @media print do not,
   * since paper is not the screen, and @keyframes steps are not selectors.
   */
  const RULES = (() => {
    const text = stripComments(SHEETS);
    const rules: { selector: string; body: string }[] = [];
    const atRules: string[] = [];
    let prelude = '';
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '{') {
        const head = prelude.trim();
        prelude = '';
        if (head.startsWith('@')) {
          atRules.push(head);
          continue;
        }
        const close = text.indexOf('}', i);
        const body = text.slice(i + 1, close);
        // These sheets use no CSS nesting; a nested block would mis-parse here.
        expect(body).not.toContain('{');
        const skipped = atRules.some((at) => /^@media\s+print\b/.test(at) || /^@(?:-\w+-)?keyframes\b/.test(at));
        if (!skipped) rules.push({ selector: head, body });
        i = close;
        continue;
      }
      if (ch === '}') {
        prelude = '';
        atRules.pop();
        continue;
      }
      if (ch === ';') {
        // A statement at-rule (`@import`, `@layer a, b;`) or a declaration
        // inside an at-rule block such as @theme ends here.
        prelude = '';
        continue;
      }
      prelude += ch;
    }
    return rules;
  })();

  /** A declaration that puts something behind the text. */
  const GROUND = /(?:^|;)\s*background(?:-color|-image)?\s*:(?!\s*(?:none|transparent|initial|unset|revert)\s*(?:!important\s*)?(?:;|$))[^;]+/;

  /** State and pseudo-element suffixes, so `header:hover` or `header::before` is judged as `header`. */
  const asElement = (selector: string) =>
    selector.replace(/::?(?:before|after)\b/g, '').replace(/:(?:hover|focus|focus-visible|focus-within|active)\b/g, '');

  /** A selector list's parts, split only on commas outside (), [] and quotes. */
  function selectorParts(list: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let quote = '';
    let current = '';
    for (const ch of list) {
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === '\'') {
        quote = ch;
      } else if (ch === '(' || ch === '[') {
        depth += 1;
      } else if (ch === ')' || ch === ']') {
        depth -= 1;
      } else if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
      current += ch;
    }
    parts.push(current.trim());
    return parts.filter(Boolean);
  }

  /** Every selector in the sheets that reaches `element` and paints a ground on it. */
  function groundsOn(element: Element) {
    const hits: string[] = [];
    const unread: string[] = [];
    for (const rule of RULES) {
      if (!GROUND.test(rule.body)) continue;
      for (const part of selectorParts(rule.selector)) {
        try {
          if (element.matches(asElement(part))) hits.push(part);
        } catch {
          unread.push(part);
        }
      }
    }
    return { hits, unread };
  }

  async function openDraftDrill() {
    global.fetch = routes({
      details: { [reference.drill_id]: { ...referenceDetail, field_provenance: LITERATURE_DRAFT } },
    }) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    const card = await openReference();
    const cardHeader = card.querySelector(':scope > header') as HTMLElement;
    // The header the defect hid: the drill's name, and the readiness list a
    // coach lands on after saving a draft as a new version.
    expect(within(cardHeader).getByRole('heading', { name: 'Seeded jab return' })).toBeInTheDocument();
    expect(within(cardHeader).getByText('Not ready to adopt')).toBeInTheDocument();
    return { card, cardHeader };
  }

  it('reads the sheets, and every selector that paints a ground is one jsdom can evaluate', () => {
    expect(RULES.length).toBeGreaterThan(500);
    const probe = document.createElement('div');
    expect(groundsOn(probe).unread).toEqual([]);
  });

  it('no author rule paints a ground on the card\'s header', async () => {
    const { card, cardHeader } = await openDraftDrill();
    // Non-vacuity: the card's own parchment IS found on this markup, so the
    // matcher is reading these selectors against the page as rendered. If the
    // card stops having a light ground of its own, this test goes with it.
    expect(card.closest('.ge-drillcase')).not.toBeNull();
    expect(groundsOn(card).hits).toContain('.ge-drillcase .mat-leather--raised');
    expect(groundsOn(cardHeader).hits).toEqual([]);
  });

  it('the page\'s own header keeps its plaque', async () => {
    // Pins a look the defect report asked to keep; a redesign of the page
    // header deletes this case with it (OD-2026-10-02-004).
    await openDraftDrill();
    const pageHeader = screen.getByRole('heading', { level: 1, name: 'Drill Library' }).closest('header') as HTMLElement;
    expect(groundsOn(pageHeader).hits).toEqual(['.ge-drillcase > div > header']);
  });
});

// "LOOKS RIGHT" (OD-2026-11-19-007, OW25-55; lane ED-UI PR4): beside each drafted field of the opened
// current reference drill, for the roles that may edit it. A press is PATCH /api/pilot/drill-library
// with looks_right alone; the page then opens the version the server answered with, as after a save.
describe('Looks right (lane ED-UI PR4)', () => {
  afterEach(() => {
    mockSessionRole = 'coach';
  });

  const DRAFTED = { purpose: true, discipline: true, execution: false, labelled: true };
  const drafted = { ...referenceDetail, field_drafts: DRAFTED };
  const nextVersion = { ...referenceDetail, drill_id: 'reference-1-v2', version: 2, supersedes_drill_id: 'reference-1', field_drafts: { ...DRAFTED, purpose: false } };
  const pressFor = (name: string) => screen.queryByRole('button', { name: `Looks right: ${name}` });

  it('is offered beside a drafted field to a coach, never for a field the form cannot change', async () => {
    global.fetch = routes({ details: { [reference.drill_id]: drafted } }) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    expect(pressFor('What it is for')).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: /^Looks right: / })).toHaveLength(1);
  });

  it('says beside the stop-rule press what that one press covers (Q-PR4-4 = A)', async () => {
    global.fetch = routes({ details: { [reference.drill_id]: { ...referenceDetail, field_drafts: { stop_rules: true, labelled: true } } } }) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    expect(pressFor('Stop rules')).toHaveAccessibleDescription(
      "Confirms all of this drill's own stop rules and their kinds, including those under Before contact or maximal effort.",
    );
  });

  it.each(['volunteer', 'staff', 'platform_owner'] as const)('is not offered to %s, whom the edit route refuses', async (role) => {
    mockSessionRole = role;
    global.fetch = routes({ details: { [reference.drill_id]: drafted } }) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    expect(pressFor('What it is for')).not.toBeInTheDocument();
  });

  it('is not offered on a superseded version', async () => {
    global.fetch = routes({ details: { [reference.drill_id]: { ...drafted, superseded_at: '2026-11-01T00:00:00.000Z' } } }) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    expect(pressFor('What it is for')).not.toBeInTheDocument();
  });

  it('sends looks_right alone, opens the version the server answered with, and says so', async () => {
    const fetchMock = routes({
      details: { [reference.drill_id]: drafted, 'reference-1-v2': nextVersion },
      editLibrary: () => jsonResponse({ ok: true, changed: true, drill_id: 'reference-1-v2', lineage_id: 'reference-1', version: 2, edited: [], looks_right: 'purpose' }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    fireEvent.click(pressFor('What it is for')!);

    expect(await screen.findByText('Recorded as looks right. Saved as version 2.')).toHaveAttribute('role', 'status');
    expect(writes(fetchMock)).toEqual([
      { method: 'PATCH', url: '/api/pilot/drill-library', body: { drill_id: 'reference-1', looks_right: 'purpose' } },
    ]);
    expect(readsOf(fetchMock, '/api/pilot/drill-library?drill_id=reference-1-v2')).toBe(1);
    // The new version's field is no longer a draft: no mark, no press.
    await waitFor(() => expect(pressFor('What it is for')).not.toBeInTheDocument());
  });

  it("shows a refusal in the server's words, and reads the drill again after a 409", async () => {
    const fetchMock = routes({
      details: { [reference.drill_id]: drafted },
      editLibrary: () => jsonResponse({ error: 'This field is not marked as an AI draft on the current version. Reload the drill.', code: 'FIELD_NOT_DRAFT' }, false, 409),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    const before = readsOf(fetchMock, '/api/pilot/drill-library?drill_id=reference-1');
    fireEvent.click(pressFor('What it is for')!);
    expect(await screen.findByText('This field is not marked as an AI draft on the current version. Reload the drill.')).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('This field is not marked as an AI draft');
    // Beside the opened drill, and focused: a coach sees it where they pressed.
    expect(alert.previousElementSibling).toHaveTextContent('Back to the reference library');
    await waitFor(() => expect(alert).toHaveFocus());
    await waitFor(() => expect(readsOf(fetchMock, '/api/pilot/drill-library?drill_id=reference-1')).toBeGreaterThan(before));
    expect(screen.queryByText(/Recorded as looks right/)).not.toBeInTheDocument();
  });

  it.each([
    ['a server fault', () => jsonResponse({ error: 'boom' }, false, 500)],
    ['a lost answer', () => Promise.reject(new Error('network'))],
    ['a 2xx that does not say what it wrote', () => jsonResponse({ ok: true })],
  ])('after %s says only that it is not known whether the change was saved', async (_case, answer) => {
    global.fetch = routes({ details: { [reference.drill_id]: drafted }, editLibrary: answer as () => Response }) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    fireEvent.click(pressFor('What it is for')!);
    expect(await screen.findByText('It is not known whether this change was saved.')).toBeInTheDocument();
    expect(screen.queryByText(/Recorded as looks right/)).not.toBeInTheDocument();
  });

  it('holds every press, Edit and Back while a press is in flight, and sends one PATCH', async () => {
    let answer: (response: Response) => void = () => {};
    const held = new Promise<Response>((resolve) => { answer = resolve; });
    const fetchMock = routes({ details: { [reference.drill_id]: { ...referenceDetail, field_drafts: { ...DRAFTED, execution: true } } }, editLibrary: () => held });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    fireEvent.click(pressFor('What it is for')!);
    await waitFor(() => expect(pressFor('How it runs')).toBeDisabled());
    expect(pressFor('What it is for')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Edit: Seeded jab return' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Back to the reference library' })).toBeDisabled();
    fireEvent.click(pressFor('How it runs')!);
    expect(writes(fetchMock)).toHaveLength(1);
    answer(jsonResponse({ error: 'Refused.' }, false, 400));
    expect(await screen.findByText('Refused.')).toBeInTheDocument();
  });

  it('leaves no alert behind when the coach goes back to the library', async () => {
    global.fetch = routes({ details: { [reference.drill_id]: drafted }, editLibrary: () => jsonResponse({ error: 'Refused.' }, false, 400) }) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    await openReference();
    fireEvent.click(pressFor('What it is for')!);
    expect(await screen.findByText('Refused.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the reference library' }));
    expect(screen.queryByText('Refused.')).not.toBeInTheDocument();
    // Opened again, the drill starts clean.
    await openReference();
    expect(screen.queryByText('Refused.')).not.toBeInTheDocument();
  });
});

// Lane AS-11 (app scrub CF-23; Q6 = A): a link that names one drill opens it.
// The Cue Library links here with ?drill_id=<reference drill id>; a drill id
// is gym content, not a person, so it may sit in the address.
describe('arriving with a drill named in the address (lane AS-11)', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  const detailReads = (fetchMock: FetchMock) =>
    fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/pilot/drill-library?drill_id=')).length;

  it('opens the reference drill ?drill_id= names', async () => {
    window.history.replaceState(null, '', '/coach/drills?drill_id=reference-1');
    const fetchMock = routes();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);

    const detail = await screen.findByRole('article', { name: 'Seeded jab return' });
    // The short card: the drill's own stop rules are on it, and nothing but the switch is offered.
    expect(within(detail).getByRole('region', { name: 'Stop rules' })).toBeInTheDocument();
    expect(within(detail).getAllByRole('button').map((button) => button.textContent)).toEqual(['Full details and review']);
    expect(readsOf(fetchMock, DETAIL_URL)).toBe(1);
  });

  it("says a drill this gym's library does not hold is not there, not that it failed to load", async () => {
    window.history.replaceState(null, '', '/coach/drills?drill_id=no-such-drill');
    const fetchMock = routes();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);

    expect(await screen.findByText("This reference drill is not in this gym's library.")).toBeInTheDocument();
    expect(screen.queryByText(/This is a failure to load, not a missing drill/)).not.toBeInTheDocument();
    expect(readsOf(fetchMock, '/api/pilot/drill-library?drill_id=no-such-drill')).toBe(1);
  });

  it('opens the drill only after the library\'s own read has answered, so a failed list read cannot clear its status', async () => {
    window.history.replaceState(null, '', '/coach/drills?drill_id=reference-1');
    let releaseLibrary: () => void = () => {};
    const libraryAnswer = new Promise<Response>((resolve) => {
      releaseLibrary = () => resolve(jsonResponse({ error: 'unavailable' }, false, 500));
    });
    // Held open: the route answers with whatever this returns, and a promise
    // is awaited like a response.
    const fetchMock = routes({ libraryRead: () => libraryAnswer as unknown as Response });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    await act(async () => {});

    // While the library's read is out, the named drill is not read yet.
    expect(readsOf(fetchMock, DETAIL_URL)).toBe(0);

    await act(async () => {
      releaseLibrary();
    });

    await screen.findByRole('article', { name: 'Seeded jab return' });
    expect(readsOf(fetchMock, DETAIL_URL)).toBe(1);
    // The drill's status is the one its own read returned, not wiped by the
    // list read that failed before it.
    expect(screen.queryByText("This drill's status in this gym could not be read.")).not.toBeInTheDocument();
  });

  it('with no drill named, no drill is opened', async () => {
    window.history.replaceState(null, '', '/coach/drills');
    const fetchMock = routes();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);

    await screen.findAllByRole('button', { name: 'View drill: Seeded jab return' });
    expect(detailReads(fetchMock)).toBe(0);
  });
});

// Lane HOME-1 (CAP-L-014): the gym marks a drill it runs safe to do at home,
// on the drill's own detail, through the drills route's PATCH and nothing else.
describe('safe to do at home (lane HOME-1)', () => {
  const RUNNING = { [reference.drill_id]: { state: 'operational' as const, operational_drill_id: OPERATIONAL_HEAD } };

  it('marks a drill the gym runs, sending the gym\'s drill id and home_safe only', async () => {
    const fetchMock = routes({
      operational: [authored, promoted],
      lifecycle: RUNNING,
      homeSafe: false,
      patch: (body) => jsonResponse({ ok: true, organization_id: 'org-1', drill_id: body.drill_id, home_safe: (body as { home_safe?: boolean }).home_safe }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    expect(within(detail).getByText('Not marked safe to do at home')).toBeInTheDocument();
    fireEvent.click(within(detail).getByRole('button', { name: 'Mark safe to do at home' }));

    expect(await within(detail).findByText('Marked safe to do at home')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Take off the home list' })).toBeEnabled();
    expect(writes(fetchMock)).toEqual([
      { method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: OPERATIONAL_HEAD, home_safe: true } },
    ]);
  });

  it('clears the mark, and says so when the server refuses', async () => {
    const fetchMock = routes({
      operational: [authored, promoted],
      lifecycle: RUNNING,
      homeSafe: true,
      patch: () => jsonResponse({ error: 'Only a drill adopted from the library can be shown to families.' }, false, 409),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Take off the home list' }));

    expect(await within(detail).findByRole('alert')).toHaveTextContent('Only a drill adopted from the library can be shown to families.');
    // A refusal changes nothing on the page: the mark still reads as it was.
    expect(within(detail).getByText('Marked safe to do at home')).toBeInTheDocument();
    expect(writes(fetchMock)).toEqual([
      { method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: OPERATIONAL_HEAD, home_safe: false } },
    ]);
  });

  it('offers the control on a drill just promoted, without reopening it', async () => {
    const fetchMock = routes({
      homeSafe: (entry) => (entry?.state === 'operational' ? false : null),
      patch: (body) => jsonResponse({ ok: true, organization_id: 'org-1', drill_id: body.drill_id, home_safe: true }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    expect(within(detail).queryByRole('button', { name: /home/i })).not.toBeInTheDocument();

    fireEvent.click(within(detail).getByRole('button', { name: 'Promote' }));
    fireEvent.click(await within(detail).findByRole('button', { name: 'Mark safe to do at home' }));

    expect(await within(detail).findByText('Marked safe to do at home')).toBeInTheDocument();
    expect(writes(fetchMock)).toEqual([
      { method: 'POST', url: '/api/pilot/drills/promote', body: { reference_drill_id: 'reference-1' } },
      { method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: promoted.drill_id, home_safe: true } },
    ]);
  });

  it('offers the control on a retired drill, so a kept mark can be cleared', async () => {
    const fetchMock = routes({
      operational: [authored],
      lifecycle: { [reference.drill_id]: { state: 'retired', operational_drill_id: OPERATIONAL_HEAD } },
      homeSafe: true,
      patch: (body) => jsonResponse({ ok: true, organization_id: 'org-1', drill_id: body.drill_id, home_safe: false }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    expect(within(detail).getByText(/Retired drills are not on the families' home list/)).toBeInTheDocument();
    fireEvent.click(within(detail).getByRole('button', { name: 'Take off the home list' }));

    expect(await within(detail).findByText('Not marked safe to do at home')).toBeInTheDocument();
    expect(writes(fetchMock)).toEqual([
      { method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: OPERATIONAL_HEAD, home_safe: false } },
    ]);
  });

  it.each<[string, Parameters<typeof routes>[0]]>([
    ['a reference the gym has not adopted', { homeSafe: null }],
    ['a detail that carries no mark', { operational: [authored, promoted], lifecycle: RUNNING }],
  ])('offers no home-list control for %s', async (_label, options) => {
    global.fetch = routes(options) as unknown as typeof fetch;

    render(<CoachDrillLibraryPage />);
    const detail = await openReference();

    expect(within(detail).queryByRole('button', { name: /home/i })).not.toBeInTheDocument();
    expect(within(detail).queryByText(/safe to do at home/i)).not.toBeInTheDocument();
  });
});

// TRAIN-1, 17A-F1: adopting a proposal from the lineage panel retires the old version and starts a
// new live one. The reference library (which names the drill Retire acts on) must be read again,
// or Retire is sent for the old, already-inactive id and the page says "Retired." over a live drill.
describe('retire after an adopt from the lineage panel', () => {
  const NEW_HEAD = 'operational-head-8';
  const v1: PilotDrillVersionRow = {
    organization_id: 'org-1', drill_id: 'corner-v1', name: 'Corner exit', category: 'Footwork',
    focus: 'Leave the ropes.', cues: ['Turn first'], difficulty: 'beginner', active: false, version: 1,
    lineage_id: 'corner-v1', supersedes_drill_id: null, superseded_at: null, superseded_by_drill_id: 'authored-1',
    reference_drill_id: null, created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z',
  };
  const v2: PilotDrillVersionRow = { ...v1, drill_id: 'authored-1', active: true, version: 2, supersedes_drill_id: 'corner-v1', superseded_by_drill_id: null };
  const proposal: DrillChangeProposalListing = {
    proposal_id: 'p-adopt', organization_id: 'org-1', lineage_id: 'corner-v1', based_on_drill_id: 'authored-1',
    proposed_by_account_id: 'acct-hidden', proposed_by_role: 'coach', rationale: 'Why p-adopt.',
    proposed_change: { focus: 'Pivot off the ropes.' }, observation_note_ids: [], review_state: 'proposed',
    reviewed_by_account_id: null, reviewed_at: null, review_note: null, resulting_drill_id: null,
    created_at: '2026-10-03T00:00:00.000Z', updated_at: '2026-10-03T00:00:00.000Z',
    current_drill_id: 'authored-1', base_is_current: true, lineage_retired: false,
  };

  afterEach(() => {
    mockSessionRole = 'coach';
  });

  // The fake server with one extra behaviour: the review POST adopts, after which the library
  // names the NEW head as the operational drill; and the drills PATCH either works or refuses.
  function serverThatAdopts(patch: (body: Record<string, unknown>) => Response) {
    let adopted = false;
    const base = routes({
      proposals: [proposal],
      versions: [v1, v2],
      lifecycle: { [reference.drill_id]: { state: 'operational', operational_drill_id: OPERATIONAL_HEAD } },
      libraryRead: () => (adopted
        ? jsonResponse({
          drills: [reference],
          lifecycle: { [reference.drill_id]: { state: 'operational', operational_drill_id: NEW_HEAD } },
          floor_tested: {},
        })
        : undefined),
    });
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/pilot/drills/proposals/review' && init?.method === 'POST') {
        adopted = true;
        return jsonResponse({ ok: true });
      }
      if (url === '/api/pilot/drills' && init?.method === 'PATCH') {
        return patch(JSON.parse(String(init.body)) as Record<string, unknown>);
      }
      const answer = await base(input, init);
      if (adopted && url.startsWith('/api/pilot/drill-library?drill_id=')) {
        // The drill's own read tells the truth too: the lineage head is the new version.
        const detail = (await answer.json()) as Record<string, unknown>;
        return jsonResponse({
          ...detail,
          lifecycle: { state: 'operational', operational_drill_id: NEW_HEAD },
        });
      }
      return answer;
    });
    return fetchMock;
  }

  async function adoptFromPanel() {
    mockSessionRole = 'organization_admin';
    const detail = await openReference();
    fireEvent.click(await screen.findByRole('button', { name: 'Versions and proposals: Corner exit' }));
    const panel = await screen.findByRole('region', { name: 'Versions and proposals: Corner exit' });
    await within(panel).findByText('Why p-adopt.');
    fireEvent.click(within(panel).getAllByRole('button', { name: /^Adopt the proposal/ })[0]);
    await within(panel).findByText('Adopted.');
    return detail;
  }

  it('reads the library again after an adopt, so Retire is sent for the new live version', async () => {
    const fetchMock = serverThatAdopts(() => jsonResponse({ ok: true }));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    const detail = await adoptFromPanel();

    fireEvent.click(await within(detail).findByRole('button', { name: 'Retire' }));
    await screen.findByText(/^Retired\./);
    expect(writes(fetchMock as unknown as FetchMock).filter((w) => w.url === '/api/pilot/drills')).toEqual([
      { method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: NEW_HEAD, active: false } },
    ]);
  });

  it('says the server refused a retire of an earlier version and never says "Retired."', async () => {
    const refusal = 'Another version of this drill is the one in use now. Reload the page; retire that version instead.';
    global.fetch = serverThatAdopts(() => jsonResponse({ error: refusal, code: 'superseded_version' }, false, 409)) as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: 'Retire' }));

    expect(await screen.findByText(refusal)).toBeInTheDocument();
    expect(screen.queryByText(/^Retired\./)).not.toBeInTheDocument();
  });
});

// DRILLSCREEN-1 (26A-F3): a gym-written drill's Edit, Propose a change and Retire,
// through the routes that already accept them (drills PATCH, proposals POST).
describe('gym-written drill controls', () => {
  const inForm = () => within(screen.getByRole('form', { name: /form: Corner exit/ }));

  /** routes() with the two write routes answered; every other call is routes()'s own. */
  function withDrillWrites(refuse?: { status: number; error: string }) {
    const base = routes({ operational: [authored, { ...authored, drill_id: 'promoted-1', name: 'Promoted copy', reference_drill_id: 'reference-1' }] });
    const calls: { method: string; url: string; body: Record<string, unknown> }[] = [];
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if ((url === '/api/pilot/drills' && method === 'PATCH') || (url === '/api/pilot/drills/proposals' && method === 'POST')) {
        calls.push({ method, url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        return refuse ? jsonResponse({ error: refuse.error }, false, refuse.status) : jsonResponse({ ok: true }, true, method === 'POST' ? 201 : 200);
      }
      return base(input, init);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return { calls, fetchMock };
  }

  it.each(['coach', 'organization_admin', 'admin'] as const)('offers all three to %s, only on a drill with no reference', async (role) => {
    mockSessionRole = role;
    withDrillWrites();
    render(<CoachDrillLibraryPage />);
    expect(await screen.findByRole('button', { name: 'Edit: Corner exit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Propose a change: Corner exit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retire: Corner exit' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit: Promoted copy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retire: Promoted copy' })).not.toBeInTheDocument();
    mockSessionRole = 'coach';
  });

  it('offers nothing while the role is unknown', async () => {
    mockSessionRole = null;
    withDrillWrites();
    render(<CoachDrillLibraryPage />);
    await screen.findByText('Corner exit');
    expect(screen.queryByRole('button', { name: 'Edit: Corner exit' })).not.toBeInTheDocument();
    mockSessionRole = 'coach';
  });

  it('Edit sends only what changed, and re-reads the list', async () => {
    const { calls, fetchMock } = withDrillWrites();
    render(<CoachDrillLibraryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: Corner exit' }));
    fireEvent.change(inForm().getByLabelText('Name'), { target: { value: 'Corner escape' } });
    fireEvent.change(inForm().getByLabelText('Coaching cues, one per line'), { target: { value: 'Turn first\nHands up' } });
    const before = readsOf(fetchMock, '/api/pilot/drills');
    fireEvent.click(inForm().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: 'authored-1', name: 'Corner escape', cues: ['Turn first', 'Hands up'] } });
    await waitFor(() => expect(readsOf(fetchMock, '/api/pilot/drills')).toBeGreaterThan(before));
  });

  it('Edit with nothing changed sends nothing', async () => {
    const { calls } = withDrillWrites();
    render(<CoachDrillLibraryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: Corner exit' }));
    fireEvent.click(inForm().getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Nothing was changed.')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('Propose sends the reason and the changed fields, and refuses a missing reason', async () => {
    const { calls } = withDrillWrites();
    render(<CoachDrillLibraryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Propose a change: Corner exit' }));
    fireEvent.change(inForm().getByLabelText('Difficulty'), { target: { value: 'advanced' } });
    fireEvent.click(inForm().getByRole('button', { name: 'Send proposal' }));
    expect(await screen.findByText('A proposal needs a reason.')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
    fireEvent.change(inForm().getByLabelText('Why this change'), { target: { value: 'Too easy for the group.' } });
    fireEvent.click(inForm().getByRole('button', { name: 'Send proposal' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      method: 'POST', url: '/api/pilot/drills/proposals',
      body: { based_on_drill_id: 'authored-1', rationale: 'Too easy for the group.', proposed_change: { difficulty: 'advanced' } },
    });
    expect(await screen.findByText('Proposed. It is waiting for review.')).toBeInTheDocument();
  });

  it('Retire sends active: false', async () => {
    const { calls } = withDrillWrites();
    render(<CoachDrillLibraryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retire: Corner exit' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ method: 'PATCH', url: '/api/pilot/drills', body: { drill_id: 'authored-1', active: false } });
  });

  it("shows the server's words when it refuses", async () => {
    withDrillWrites({ status: 400, error: 'A drill named "Corner escape" already exists.' });
    render(<CoachDrillLibraryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: Corner exit' }));
    fireEvent.change(inForm().getByLabelText('Name'), { target: { value: 'Corner escape' } });
    fireEvent.click(inForm().getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('A drill named "Corner escape" already exists.')).toBeInTheDocument();
  });

  it('puts a missing drill in words, and moves focus into the form and back', async () => {
    withDrillWrites({ status: 404, error: 'DRILL_NOT_FOUND' });
    render(<CoachDrillLibraryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Propose a change: Corner exit' }));
    expect(inForm().getByLabelText('Name')).toHaveFocus();
    fireEvent.change(inForm().getByLabelText('Difficulty'), { target: { value: 'elite' } });
    fireEvent.change(inForm().getByLabelText('Why this change'), { target: { value: 'Harder.' } });
    fireEvent.click(inForm().getByRole('button', { name: 'Send proposal' }));
    expect(await screen.findByText('This drill is no longer in the library. Reload the page.')).toBeInTheDocument();
    expect(screen.queryByText('DRILL_NOT_FOUND')).not.toBeInTheDocument();
  });

  it('keeps the buttons locked until the list has been read again after a save', async () => {
    const { fetchMock } = withDrillWrites();
    render(<CoachDrillLibraryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retire: Corner exit' }));
    // Between the write and the end of the re-read the card is still locked.
    expect(screen.getByRole('button', { name: 'Retire: Corner exit' })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retire: Corner exit' })).not.toBeDisabled());
    expect(readsOf(fetchMock, '/api/pilot/drills')).toBeGreaterThan(1);
  });
});

// Lane DRILLOUT-1 (D26, an AI decision under Jason's words of 2026-12-11): the
// organization admin withdraws a catalog drill, after one confirm (App Overwatch
// GO item 1: the action has no undo on any screen). Coaches are offered nothing.
describe('withdrawing a drill from the library', () => {
  const WITHDRAW = 'Withdraw from the library: Seeded jab return';
  const CONFIRM = /^Withdraw “Seeded jab return” from this gym's library\?/;

  afterEach(() => {
    mockSessionRole = 'coach';
  });

  it('is not offered to a coach', async () => {
    mockSessionRole = 'coach';
    global.fetch = routes() as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    expect(within(detail).getByRole('button', { name: 'Promote' })).toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: WITHDRAW })).not.toBeInTheDocument();
  });

  it.each(['organization_admin', 'admin'] as const)('asks %s once, saying what it does, and Keep it writes nothing', async (role) => {
    mockSessionRole = role;
    const fetchMock = routes();
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: WITHDRAW }));

    const confirm = within(detail).getByRole('group', { name: CONFIRM });
    expect(confirm).toHaveTextContent('Withdraw “Seeded jab return” from this gym\'s library?');
    expect(confirm).toHaveTextContent('athletes can no longer open its instructions, open work included');
    expect(confirm).toHaveTextContent('Issued and completed work keep their record.');
    expect(confirm).toHaveTextContent('Workout templates that use it can no longer be given out.');
    expect(confirm).toHaveTextContent('Class plans that already use it keep it, marked “withdrawn”, and still run.');
    expect(confirm).toHaveTextContent('It cannot be put back from the app.');
    await waitFor(() => expect(document.getElementById('withdraw-what-reference-1')).toHaveFocus());
    expect(writes(fetchMock)).toEqual([]);

    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep it' }));
    expect(within(detail).queryByRole('group', { name: CONFIRM })).not.toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: WITHDRAW })).toBeInTheDocument();
    expect(writes(fetchMock)).toEqual([]);
  });

  it('withdraws through the withdraw route only, then shows the server\'s answer', async () => {
    mockSessionRole = 'organization_admin';
    const fetchMock = routes();
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    const libraryReads = readsOf(fetchMock, '/api/pilot/drill-library');
    fireEvent.click(within(detail).getByRole('button', { name: WITHDRAW }));
    fireEvent.click(within(within(detail).getByRole('group', { name: CONFIRM })).getByRole('button', { name: 'Withdraw' }));

    const notice = await screen.findByText(/^Withdrawn\./);
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent('Issued and completed work keep their record.');
    expect(writes(fetchMock)).toEqual([
      { method: 'POST', url: '/api/pilot/drill-library/withdraw', body: { drill_id: 'reference-1' } },
    ]);
    expect(readsOf(fetchMock, '/api/pilot/drill-library')).toBe(libraryReads + 1);
    // The re-read drill is withdrawn: nothing to withdraw, promote or confirm.
    await waitFor(() => expect(within(detail).queryByRole('button', { name: WITHDRAW })).not.toBeInTheDocument());
    expect(within(detail).queryByRole('group', { name: CONFIRM })).not.toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: 'Promote' })).not.toBeInTheDocument();
  });

  it('is not offered while the gym runs the drill, and says to retire it first', async () => {
    mockSessionRole = 'organization_admin';
    const fetchMock = routes({
      operational: [authored, promoted],
      lifecycle: { [reference.drill_id]: { state: 'operational', operational_drill_id: OPERATIONAL_HEAD } },
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    expect(within(detail).queryByRole('button', { name: WITHDRAW })).not.toBeInTheDocument();
    expect(within(detail).getByText("To withdraw this drill from the library, retire the gym's drill first.")).toBeInTheDocument();
  });

  it("shows a refusal in the server's words", async () => {
    mockSessionRole = 'organization_admin';
    const fetchMock = routes({
      withdraw: () => jsonResponse({ error: 'This gym runs this drill as "Jab". Retire the gym\'s drill first, then withdraw it.' }, false, 409),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<CoachDrillLibraryPage />);
    const detail = await openReference();
    fireEvent.click(within(detail).getByRole('button', { name: WITHDRAW }));
    fireEvent.click(within(within(detail).getByRole('group', { name: CONFIRM })).getByRole('button', { name: 'Withdraw' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Retire the gym\'s drill first, then withdraw it.');
  });
});
