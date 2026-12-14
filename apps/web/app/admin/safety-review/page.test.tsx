/**
 * @jest-environment jsdom
 */

import type { ReactNode } from 'react';
import { render, screen, within } from '@testing-library/react';

import SafetyReviewPage from './page';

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

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

// The fixture carries violationsTruncated because the route now always sends
// it, and the page fails closed on its absence: a response that will not say
// whether the violations feed was cut cannot buy an all-clear. The assertion
// below is unchanged -- an untruncated, genuinely empty review still renders
// the all-clear.
test('nothing open renders the all-clear empty state', async () => {
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({ ok: true, openHolds: [], failingGates: [], openEscalations: [], openViolations: [], openFlags: [], violationsReadLimit: 200, violationsTruncated: false }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  await screen.findByText('Nothing open right now');
});

test('an active hold renders in its own section with a count', async () => {
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({
      ok: true,
      openHolds: [{ hold_id: 'hold-1', athlete_id: 'ath-1', athlete_name: 'Jordan T.', scope: 'all_training', reason_category: 'medical', placed_by_role: 'coach', placed_at: '2026-08-01T00:00:00.000Z' }],
      failingGates: [],
      openEscalations: [],
      openViolations: [], openFlags: [],
    }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  await screen.findByText('Active Training Holds (1)');
  expect(screen.getByText('Jordan T.')).toBeDefined();
});

test('a failing gate renders in its own section', async () => {
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({
      ok: true,
      openHolds: [],
      failingGates: [{ athlete_id: 'ath-1', athlete_name: 'Jordan T.', gate_name: 'Contact Requires Medical Clearance', outcome: 'flagged', evaluated_at: '2026-08-01T00:00:00.000Z' }],
      openEscalations: [],
      openViolations: [], openFlags: [],
    }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  await screen.findByText('Failing Safety Gates (1)');
});

test('an open escalation renders with a severity badge and links to the full queue', async () => {
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({
      ok: true,
      openHolds: [],
      failingGates: [],
      openEscalations: [{ escalation_id: 'esc-1', athlete_id: 'ath-1', athlete_name: 'Jordan T.', source_type: 'near_miss', severity: 'critical', status: 'open', created_at: '2026-08-01T00:00:00.000Z' }],
      openViolations: [], openFlags: [],
    }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  await screen.findByText('Open Escalations (1)');
  expect(screen.getByText('critical')).toBeDefined();
  expect((screen.getByRole('link', { name: 'Open the full escalation queue' }) as HTMLAnchorElement).getAttribute('href')).toBe('/admin/escalations');
});

test('a failed load shows the error state, never a false all-clear', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ error: 'Database unavailable' }, false)) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  await screen.findByText('Database unavailable');
  expect(screen.queryByText('Nothing open right now')).toBeNull();
});

// #991 class, batch 9: the page defaulted every list to [] when a 2xx body
// did not parse or left a list out, and printed the all-clear over it.
test.each<[string, Response]>([
  ['an unparseable body', { ok: true, json: async () => { throw new SyntaxError('bad'); } } as unknown as Response],
  ['an empty body', jsonResponse({})],
  ...(['openHolds', 'failingGates', 'openEscalations', 'openViolations', 'openFlags'] as const).map((missing) => {
    const lists: Record<string, unknown> = { openHolds: [], failingGates: [], openEscalations: [], openViolations: [], openFlags: [] };
    delete lists[missing];
    return [`a body missing ${missing}`, jsonResponse({ ok: true, ...lists, violationsReadLimit: 200, violationsTruncated: false })] as [string, Response];
  }),
])('a 2xx with %s is a failed read, never a false all-clear', async (_name, response) => {
  global.fetch = jest.fn().mockResolvedValue(response) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  await screen.findByText('The safety review could not be read.');
  expect(screen.queryByText('Nothing open right now')).toBeNull();
  expect(screen.queryByText('Nothing open in what this page could read')).toBeNull();
});

test('a severity badge carries a glyph, not colour alone (Law 3)', async () => {
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({
      ok: true,
      openHolds: [],
      failingGates: [],
      openEscalations: [
        { escalation_id: 'esc-1', athlete_id: 'ath-1', athlete_name: 'Jordan T.', source_type: 'near_miss', severity: 'critical', status: 'open', created_at: '2026-08-01T00:00:00.000Z' },
        { escalation_id: 'esc-2', athlete_id: 'ath-2', athlete_name: 'Sam R.', source_type: 'near_miss', severity: 'moderate', status: 'open', created_at: '2026-08-01T00:00:00.000Z' },
      ],
      openViolations: [], openFlags: [],
    }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  // This page shipped a bare rung while both of its siblings -- the escalation
  // queue over the same four-value union and the compliance register -- supply
  // the glyphs, so severity here was carried by colour alone.
  // Critical carries ▲ on the restricted rung (OW25-48 A); ✕ is the medical stop.
  const critical = await screen.findByText('critical');
  expect(critical.textContent).toContain('▲');
  expect(screen.getByText('moderate').textContent).toContain('◉');
});

test('a failed load is not stamped as a medical emergency', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ error: 'Database unavailable' }, false)) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  const alert = await screen.findByRole('alert');
  expect(alert.className).toContain('alert--warning');
  expect(alert.className).not.toContain('alert--critical');
  expect(within(alert).getByText('Attention')).toBeTruthy();
});

// READ HONESTY (shapes 1 and 4). Three of this rollup's four feeds read the
// organization entire; the compliance-violations feed does not. safetyReview.ts
// reads VIOLATION_ROLLUP_READ_LIMIT rows `order by created_at desc` and only
// THEN filters them to the open statuses, so an open violation older than that
// window is dropped before the filter sees it.
//
// The page introduced all four with "Everything open, right now, across the
// four safety systems", and when the four lists came back empty it said
// "Nothing open right now -- No active holds, failing gate checks, open
// escalations, or open compliance violations."
//
// An admin doing the pre-session safety sweep reads that and stands the
// session up. On a gym past the cap there may be open violations the page
// never read.
//
// WATCHED TO FAIL: restore the word "Everything" in the header and the first
// test goes red naming it; drop the truncation notice and the second does.
test('the rollup header never calls a capped read everything open', async () => {
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({ ok: true, openHolds: [], failingGates: [], openEscalations: [], openViolations: [], openFlags: [], violationsReadLimit: 200, violationsTruncated: false }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  const heading = await screen.findByRole('heading', { name: 'Safety Review' });
  const header = heading.closest('header') as HTMLElement;
  // Not vacuous: this really is the page's own header.
  expect(header).toBeTruthy();
  expect(within(header).getByText(/five safety systems/i)).toBeTruthy();

  expect(header.textContent ?? '').not.toMatch(/everything open/i);
});

test('a truncated violations feed says so instead of claiming nothing is open', async () => {
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({ ok: true, openHolds: [], failingGates: [], openEscalations: [], openViolations: [], openFlags: [], violationsReadLimit: 200, violationsTruncated: true }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  // The window is named, with its number, and it speaks of OPEN violations
  // (CAPS-2): the register shows fewer than this page, so it is not pointed to.
  const notice = await screen.findByText(/more than 200 open compliance violations/i);
  expect(notice.textContent).toMatch(/older open ones show here as these are closed/i);
  expect(notice.textContent).not.toMatch(/compliance register/i);

  // And the all-clear does not get to speak for compliance violations while
  // the feed that backs it was cut short.
  expect(screen.queryByText('Nothing open right now')).toBeNull();
});

test('an untruncated all-clear still reads as an all-clear', async () => {
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({ ok: true, openHolds: [], failingGates: [], openEscalations: [], openViolations: [], openFlags: [], violationsReadLimit: 200, violationsTruncated: false }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  await screen.findByText('Nothing open right now');
  expect(screen.queryByText(/more than 200 open/i)).toBeNull();
});

test('a pain-report escalation badge reads "Pain report", keeps its colour, and a non-pain one keeps its word (#1528)', async () => {
  const escalation = { athlete_id: 'ath-1', source_type: 'near_miss', status: 'open', created_at: '2026-08-01T00:00:00.000Z' };
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({
      ok: true,
      openHolds: [],
      failingGates: [],
      openEscalations: [
        { ...escalation, escalation_id: 'esc-1', athlete_name: 'Jordan T.', severity: 'critical', metadata: { trigger: 'athlete_pain_report' } },
        { ...escalation, escalation_id: 'esc-2', athlete_name: 'Sam R.', severity: 'high', metadata: { trigger_key: 'athlete_pain_report' } },
        { ...escalation, escalation_id: 'esc-3', athlete_name: 'Alex P.', severity: 'moderate', metadata: null },
      ],
      openViolations: [], openFlags: [],
      violationsReadLimit: 200,
      violationsTruncated: false,
    }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  await screen.findByText('Open Escalations (3)');
  const badgeFor = (name: string) => (screen.getByText(name).closest('li') as HTMLElement).querySelector('.badge') as HTMLElement;
  const SEVERITY_WORD = /\b(low|moderate|high|critical)\b/i;

  // A critical pain report wears --restricted and ▲ (OW25-48 A): --locked is a
  // medical stop, and a pain report is not one at any severity.
  const fromNearMiss = badgeFor('Jordan T.');
  expect(fromNearMiss.textContent).toBe('▲Pain report');
  expect(fromNearMiss.className).toContain('badge--restricted');
  expect(fromNearMiss.className).not.toContain('badge--locked');
  expect((screen.getByText('Jordan T.').closest('li') as HTMLElement).textContent).not.toMatch(SEVERITY_WORD);

  const repeated = badgeFor('Sam R.');
  expect(repeated.textContent).toBe('▲Pain report');
  expect(repeated.className).toContain('badge--restricted');
  expect(repeated.textContent).not.toMatch(SEVERITY_WORD);

  const other = badgeFor('Alex P.');
  expect(other.textContent).toBe('◉moderate');
  expect(other.className).toContain('badge--monitor');
});

test('a critical escalation reads ▲ and its word on the restricted rung, never the medical-stop mark (OW25-48)', async () => {
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({
      ok: true,
      openHolds: [],
      failingGates: [],
      openEscalations: [
        { athlete_id: 'ath-1', source_type: 'incident', status: 'open', created_at: '2026-08-01T00:00:00.000Z', escalation_id: 'esc-1', athlete_name: 'Jordan T.', severity: 'critical', metadata: null },
      ],
      openViolations: [], openFlags: [],
      violationsReadLimit: 200,
      violationsTruncated: false,
    }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  await screen.findByText('Open Escalations (1)');
  const badge = (screen.getByText('Jordan T.').closest('li') as HTMLElement).querySelector('.badge') as HTMLElement;
  expect(badge.textContent).toBe('▲critical');
  expect(badge.className).toContain('badge--restricted');
  expect(badge.className).not.toContain('badge--locked');
});

// Lane U2 (audit UX-A A-2): open safety flags are the fifth feed. An open flag
// used to appear only on /admin/safety-flags, which nothing linked to.
test('open safety flags are listed, worst first, and lead to the flags queue', async () => {
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({
      ok: true, openHolds: [], failingGates: [], openEscalations: [], openViolations: [],
      openFlags: [
        { flag_id: 'f1', athlete_id: 'ath-1', athlete_name: 'Jordan T.', flag_code: 'medical_clearance_missing', severity: 'blocking_display', created_at: '2026-10-01T00:00:00.000Z' },
        { flag_id: 'f2', athlete_id: null, athlete_name: null, flag_code: 'credential_lapsed', severity: 'advisory', created_at: '2026-10-01T00:00:00.000Z' },
      ],
      violationsReadLimit: 200, violationsTruncated: false,
    }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  const heading = await screen.findByRole('heading', { name: 'Open Safety Flags (2)' });
  const section = heading.closest('section') as HTMLElement;
  expect(within(section).getByText('Jordan T.')).toBeTruthy();
  expect(within(section).getByText('An account (no athlete record)')).toBeTruthy();
  expect(within(section).getByText('blocking')).toBeTruthy();
  // medical_clearance_missing is paperwork, not a clinician's stop: restricted,
  // not the medical-stop mark (Q5 / OW25-48 A; lane U1, SC2-3).
  const blocking = within(section).getByText('blocking').closest('.badge') as HTMLElement;
  expect(blocking.className).toContain('badge--restricted');
  expect(blocking.className).not.toContain('badge--locked');
  expect(within(section).getByRole('link', { name: 'Open the safety flags queue' }).getAttribute('href')).toBe('/admin/safety-flags');
  expect(screen.queryByText('Nothing open right now')).toBeNull();
});

/* Overwatch Q5 (lane U1, SC2-3): a blocking flag that is a clinician's stop
   keeps the medical-stop mark here too, as on /admin/safety-flags. */
test.each(['concussion_rest_period', 'rtp_not_cleared'])('a blocking %s flag keeps the medical-stop mark', async (code) => {
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({
      ok: true, openHolds: [], failingGates: [], openEscalations: [], openViolations: [],
      openFlags: [
        { flag_id: 'f1', athlete_id: 'ath-1', athlete_name: 'Jordan T.', flag_code: code, severity: 'blocking_display', created_at: '2026-10-01T00:00:00.000Z' },
      ],
      violationsReadLimit: 200, violationsTruncated: false,
    }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  const heading = await screen.findByRole('heading', { name: 'Open Safety Flags (1)' });
  const section = heading.closest('section') as HTMLElement;
  const badge = within(section).getByText('blocking').closest('.badge') as HTMLElement;
  expect(badge.className).toContain('badge--locked');
  expect(badge.textContent).toContain('✕');
});

test('a review without the flags list is a failed read, never an all-clear', async () => {
  global.fetch = jest.fn().mockResolvedValue(
    jsonResponse({ ok: true, openHolds: [], failingGates: [], openEscalations: [], openViolations: [], violationsReadLimit: 200, violationsTruncated: false }),
  ) as unknown as typeof fetch;

  render(<SafetyReviewPage />);

  expect(await screen.findByText('The review could not be loaded')).toBeTruthy();
  expect(screen.queryByText('Nothing open right now')).toBeNull();
});

// Lane AS-10, AS10-5 (app scrub OFF-11; Overwatch Q10 A on #2018): holds link
// the Clearance Board, where a hold is placed and lifted; failing gate checks
// have no page that acts on them, so they link nowhere, and the header says
// which sections link instead of "each item links".
describe('which sections link (lane AS-10, OFF-11)', () => {
  const REVIEW = {
    ok: true,
    openHolds: [{ hold_id: 'hold-1', athlete_id: 'ath-1', athlete_name: 'Jordan T.', scope: 'all_training', reason_category: 'medical', placed_by_role: 'coach', placed_at: '2026-08-01T00:00:00.000Z' }],
    failingGates: [{ athlete_id: 'ath-2', athlete_name: 'Sam R.', gate_name: 'sparring_readiness', outcome: 'blocked', evaluated_at: '2026-08-01T00:00:00.000Z' }],
    openEscalations: [], openViolations: [], openFlags: [], violationsReadLimit: 200, violationsTruncated: false,
  };

  test('the holds section links the Clearance Board; the gates section links nothing', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse(REVIEW)) as unknown as typeof fetch;
    render(<SafetyReviewPage />);
    const holds = (await screen.findByRole('heading', { name: 'Active Training Holds (1)' })).closest('section') as HTMLElement;
    expect(within(holds).getByRole('link', { name: 'Clearance Board' }).getAttribute('href')).toBe('/coach/sports-medicine');
    const gates = screen.getByRole('heading', { name: 'Failing Safety Gates (1)' }).closest('section') as HTMLElement;
    expect(within(gates).queryAllByRole('link')).toEqual([]);
  });

  test('the header says which sections link, and no longer that every item does', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse(REVIEW)) as unknown as typeof fetch;
    const { container } = render(<SafetyReviewPage />);
    await screen.findByRole('heading', { name: 'Active Training Holds (1)' });
    const header = (container.querySelector('header') as HTMLElement).textContent?.replace(/\s+/g, ' ') ?? '';
    expect(header).toContain('Holds link to the Clearance Board, where a hold is placed and lifted;');
    expect(header).toContain('Failing gate checks are listed here only.');
    expect(header).not.toContain('Each item links to the page that can act on it');
  });
});
