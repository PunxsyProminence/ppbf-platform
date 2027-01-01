/**
 * @jest-environment jsdom
 */

// LABEL AGREEMENT -- one sentence first, detail behind a button.
//
// What this suite pins: the sentence never states a percentage the report
// withheld, the page says where body points are, in every state a study is
// chosen, a gym with one study is not asked to pick it, a coach who is sent no
// progress sees none, and a late report for an earlier choice of study, the
// same study included, is dropped. The body-point section's own behaviour is
// BodyPointAgreementSection.test.tsx's.

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import LabelAgreementPage from './page';
import { LOOK_KEY } from '@/components/look/looks';
import { wearTheOldLook } from '@/src/testing/openDrawers';

// The tests of what the page from before the new look stands on ask for it by name. The bench is benchNewLook.test.tsx.
afterEach(() => window.localStorage.removeItem(LOOK_KEY));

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

const PROJECTS_URL = '/api/pilot/calibration/projects';
const REPORT_URL = (id: string) => `/api/pilot/calibration/qa-report?calibration_project_id=${id}`;
const BODY_POINTS_URL = (id: string) => `/api/pilot/calibration/body-points/agreement?calibration_project_id=${id}`;

// An unrecognised URL is recorded and fails the test, rather than answered
// ok:true and mistaken for a working page.
const unexpectedRequests: string[] = [];

const STUDY = { calibration_project_id: 'proj-1', name: 'Jab study' };
const OTHER_STUDY = { calibration_project_id: 'proj-2', name: 'Hook study' };

function rate(count: number, denominator: number, value: number | null, kind = 'matched pairs') {
  return { count, denominator, denominatorKind: kind, rate: value };
}

function report(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    project_name: 'Jab study',
    status: 'available',
    comparison_count: 6,
    minimum_comparisons: 5,
    report: {
      disagreementCounts: { PUNCH_TYPE: 4, BOUNDARY: 3, STANCE: 1, TARGET: 0 },
      disagreementRates: {
        PUNCH_TYPE: rate(4, 16, 0.25),
        BOUNDARY: rate(3, 16, 0.188),
        STANCE: rate(1, 16, 0.063),
        TARGET: rate(0, 16, 0),
      },
      boundaryDeltas: {
        start_ms: { count: 3, medianAbsoluteMs: 40 },
        contact_ms: { count: 0, medianAbsoluteMs: null },
        end_ms: { count: 0, medianAbsoluteMs: null },
      },
      unknownRate: rate(2, 80, 0.025, 'ontology values actually recorded'),
      hedgedCertaintyRate: rate(5, 32, 0.156, 'annotated events'),
      adjudicationRate: rate(1, 7, 0.143, 'pairings that raised a disagreement'),
    },
    clip_progress: { total_clips: 10, still_to_do_count: 3, left_out_count: 1 },
    ...overrides,
  };
}

function mockFetch(studies: unknown[], reports: Record<string, { status?: number; body: unknown }>) {
  const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const answer = (status: number, body: unknown) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    });
    if (url.endsWith(PROJECTS_URL)) return answer(200, { projects: studies });
    for (const [id, entry] of Object.entries(reports)) {
      if (url.endsWith(REPORT_URL(id))) return answer(entry.status ?? 200, entry.body);
      // The body-point section reads its own route; a study without body
      // points answers here, so this suite sees only the page's own lines.
      if (url.endsWith(BODY_POINTS_URL(id))) {
        return answer(200, { ok: true, project_name: 'Jab study', ontology_version: 'boxing-ontology-0.1', agreement: null });
      }
    }
    unexpectedRequests.push(url);
    return answer(500, { error: `unexpected request ${url}` });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

beforeEach(() => {
  unexpectedRequests.length = 0;
});

afterEach(() => {
  expect(unexpectedRequests).toEqual([]);
});

test('one study opens straight onto its sentence, with no picker', async () => {
  mockFetch([STUDY], { 'proj-1': { body: report() } });
  render(<LabelAgreementPage />);

  const headline = await screen.findByTestId('headline');
  expect(headline).toHaveTextContent(
    '6 clips compared. The two coaches differed on: which punch it was, the timing, the stance.',
  );
  expect(screen.queryByLabelText('Study')).not.toBeInTheDocument();
  expect(screen.queryByTestId('below-minimum')).not.toBeInTheDocument();
});

test('says body points have their own section, and that nobody is being scored', async () => {
  mockFetch([STUDY], { 'proj-1': { body: report() } });
  render(<LabelAgreementPage />);

  await screen.findByTestId('headline');
  const note = screen.getByTestId('scope-note');
  expect(note).toHaveTextContent(
    /^This measures the labelling, not a coach and not an athlete\. Body points have their own section below\.$/,
  );
  expect(note).not.toHaveTextContent('not included');
  // Between the two sections, so it reads as about both.
  expect(screen.getByTestId('headline').compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(note.compareDocumentPosition(screen.getByTestId('body-points')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('while the punch report is still being read, the scope note and the body points are already there', async () => {
  wearTheOldLook();
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const answer = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    if (url.endsWith(PROJECTS_URL)) return answer({ projects: [STUDY] });
    if (url.endsWith(BODY_POINTS_URL('proj-1'))) {
      return answer({ ok: true, project_name: 'Jab study', ontology_version: 'boxing-ontology-0.1', agreement: null });
    }
    return new Promise(() => {});
  }) as unknown as typeof fetch;
  const { container } = render(<LabelAgreementPage />);

  expect(await screen.findByTestId('no-body-points')).toBeInTheDocument();
  expect(screen.getByText('Reading…')).toBeInTheDocument();
  expect(screen.queryByTestId('headline')).not.toBeInTheDocument();
  expect(screen.getByTestId('scope-note')).toHaveTextContent('not a coach and not an athlete');
  expect(textOnTheWall(container)).toEqual([]);
});

test('when the punch report fails, the scope note and the body points still show', async () => {
  mockFetch([STUDY], { 'proj-1': { status: 403, body: { error: 'Forbidden: role not allowed' } } });
  render(<LabelAgreementPage />);

  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Forbidden: role not allowed'));
  expect(await screen.findByTestId('no-body-points')).toBeInTheDocument();
  expect(screen.getByTestId('scope-note')).toHaveTextContent('not a coach and not an athlete');
});

test('says what window counted as the same moment, when the server sends it (OD-2026-10-08-005 A-Q10c)', async () => {
  mockFetch([STUDY], { 'proj-1': { body: report({ matching_window_ms: 100 }) } });
  render(<LabelAgreementPage />);

  expect(await screen.findByTestId('matching-window')).toHaveTextContent(
    'Marks within 100 ms of each other count as the same moment',
  );
});

test('says nothing about a window when the server sends none, rather than guessing one', async () => {
  mockFetch([STUDY], { 'proj-1': { body: report() } });
  render(<LabelAgreementPage />);

  await screen.findByTestId('headline');
  expect(screen.queryByTestId('matching-window')).not.toBeInTheDocument();
});

test('with several studies it asks which, and reads only the one chosen', async () => {
  const fetchMock = mockFetch([STUDY, OTHER_STUDY], {
    'proj-2': { body: report({ project_name: 'Hook study', comparison_count: 0 }) },
  });
  render(<LabelAgreementPage />);

  fireEvent.change(await screen.findByLabelText('Study'), { target: { value: 'proj-2' } });

  expect(await screen.findByTestId('headline')).toHaveTextContent(
    'No clips can be compared yet. A clip is compared once two coaches have both finished labelling it.',
  );
  expect(fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes('qa-report')))
    .toEqual([expect.stringContaining('calibration_project_id=proj-2')]);
  // Nothing to open when nothing was compared.
  expect(screen.queryByRole('button', { name: 'Show detail' })).not.toBeInTheDocument();
});

test('below the minimum it shows counts, says so, and prints no percentage anywhere', async () => {
  const thin = report({ status: 'insufficient_data', comparison_count: 2 });
  for (const entry of Object.values(thin.report.disagreementRates)) entry.rate = null;
  thin.report.unknownRate.rate = null;
  thin.report.hedgedCertaintyRate.rate = null;
  mockFetch([STUDY], { 'proj-1': { body: thin } });
  render(<LabelAgreementPage />);

  expect(await screen.findByTestId('below-minimum')).toHaveTextContent(
    'Not enough clips yet for percentages: 2 of the 5 needed.',
  );
  expect(screen.getByTestId('headline')).toHaveTextContent('differed on: which punch it was, the timing, the stance.');

  fireEvent.click(screen.getByRole('button', { name: 'Show detail' }));
  expect(screen.getByTestId('detail')).toHaveTextContent('4 of 16 matched pairs');
  expect(document.body.textContent).not.toMatch(/\d\s*%/);
});

test('says what is left to do and what was not counted, when it is told', async () => {
  mockFetch([STUDY], { 'proj-1': { body: report() } });
  render(<LabelAgreementPage />);

  expect(await screen.findByTestId('whats-left')).toHaveTextContent(
    'Still to do: 3 of 10 clips not yet labelled by two coaches.',
  );
  expect(screen.getByTestId('left-out')).toHaveTextContent('1 clip not counted yet');
});

test('a coach who is sent no progress sees no progress line', async () => {
  mockFetch([STUDY], { 'proj-1': { body: report({ clip_progress: null }) } });
  render(<LabelAgreementPage />);

  await screen.findByTestId('headline');
  expect(screen.queryByTestId('whats-left')).not.toBeInTheDocument();
  expect(screen.queryByTestId('left-out')).not.toBeInTheDocument();
});

test('the detail lists only what was disagreed on, each with what it was counted out of', async () => {
  mockFetch([STUDY], { 'proj-1': { body: report() } });
  render(<LabelAgreementPage />);

  await screen.findByTestId('headline');
  expect(screen.queryByTestId('detail')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show detail' }));

  const detail = screen.getByTestId('detail');
  expect(detail).toHaveTextContent('which punch it was');
  expect(detail).toHaveTextContent('4 of 16 matched pairs');
  expect(detail).toHaveTextContent('25%');
  expect(detail).not.toHaveTextContent('where it was aimed');
  expect(detail).toHaveTextContent('When they differed on the start of an action (3 times), the typical gap was 40 ms.');
  expect(detail).toHaveTextContent('Actions with a disagreement: 7. Reviewed by an administrator so far: 1.');
  expect(detail).not.toHaveTextContent('contact of an action');
  expect(detail).toHaveTextContent('2 of 80 values (3%)');
});

test('timing differences are counted, never given as a share that could pass 100%', async () => {
  const busy = report();
  busy.report.disagreementCounts.BOUNDARY = 8;
  busy.report.disagreementRates.BOUNDARY = rate(8, 4, 2);
  busy.report.disagreementRates.STANCE = rate(1, 250, 0.004);
  mockFetch([STUDY], { 'proj-1': { body: busy } });
  render(<LabelAgreementPage />);

  fireEvent.click(await screen.findByRole('button', { name: 'Show detail' }));

  const detail = screen.getByTestId('detail');
  expect(detail).toHaveTextContent('8 differences across 4 matched pairs');
  expect(detail).not.toHaveTextContent('200%');
  expect(detail).toHaveTextContent('under 1%');
});

test('the sentence names every kind in the order it was sent, with no ranking and no count', async () => {
  const mixed = report();
  // Smallest first: a sentence that sorted by count would reverse these.
  mixed.report.disagreementCounts = { STANCE: 1, PUNCH_TYPE: 2, BOUNDARY: 9, TARGET: 0, HAND_ROLE: 3 } as never;
  mockFetch([STUDY], { 'proj-1': { body: mixed } });
  render(<LabelAgreementPage />);

  const headline = await screen.findByTestId('headline');
  expect(headline).toHaveTextContent(
    /^6 clips compared\. The two coaches differed on: the stance, which punch it was, the timing, lead or rear hand\.$/,
  );
  expect(headline).not.toHaveTextContent(/top|most|\d times|once/i);
});

test('no recorded disagreement is reported as that, not as agreement', async () => {
  const quiet = report();
  quiet.report.disagreementCounts = { PUNCH_TYPE: 0, BOUNDARY: 0, STANCE: 0, TARGET: 0 };
  for (const entry of Object.values(quiet.report.disagreementRates)) entry.count = 0;
  mockFetch([STUDY], { 'proj-1': { body: quiet } });
  render(<LabelAgreementPage />);

  expect(await screen.findByTestId('headline')).toHaveTextContent(
    /^6 clips compared\. No disagreements were recorded on them\.$/,
  );
  expect(screen.getByTestId('headline')).not.toHaveTextContent(/agreed/);
  expect(screen.getByTestId('scope-note')).toBeInTheDocument();
});

test('a slow answer for the first study is not shown under the second', async () => {
  let releaseFirst: (value: unknown) => void = () => {};
  const first = new Promise((resolve) => { releaseFirst = resolve; });
  const answer = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(PROJECTS_URL)) return answer({ projects: [STUDY, OTHER_STUDY] });
    if (url.endsWith(REPORT_URL('proj-1'))) {
      await first;
      return answer(report({ project_name: 'Jab study', comparison_count: 9 }));
    }
    if (url.includes('/body-points/')) return answer({ ok: true, project_name: 'Hook study', agreement: null });
    return answer(report({ project_name: 'Hook study', comparison_count: 0 }));
  }) as unknown as typeof fetch;
  render(<LabelAgreementPage />);

  const picker = await screen.findByLabelText('Study');
  fireEvent.change(picker, { target: { value: 'proj-1' } });
  fireEvent.change(picker, { target: { value: 'proj-2' } });
  await screen.findByText('Hook study', { selector: 'p' });
  // Inside act, so the late answer would be rendered before the check below
  // if the page let it through.
  await act(async () => {
    releaseFirst(undefined);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  });

  expect(screen.getByTestId('headline')).toHaveTextContent('No clips can be compared yet.');
  expect(screen.queryByText('Jab study', { selector: 'p' })).not.toBeInTheDocument();

  // Back to "choose a study" clears the figures rather than leaving them up.
  fireEvent.change(picker, { target: { value: '' } });
  await waitFor(() => expect(screen.queryByTestId('headline')).not.toBeInTheDocument());
});

/** The FIRST report for proj-1 waits to be released. Every other report answers at once: proj-2 with 3 clips, proj-1 again with 9. */
function holdFirstReportForA() {
  let release: (value: unknown) => void = () => {};
  let held = false;
  const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  global.fetch = jest.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(PROJECTS_URL)) return Promise.resolve(answer(200, { projects: [STUDY, OTHER_STUDY] }));
    if (url.includes('/body-points/')) return Promise.resolve(answer(200, { ok: true, project_name: 'Jab study', agreement: null }));
    if (url.endsWith(REPORT_URL('proj-2'))) return Promise.resolve(answer(200, report({ project_name: 'Hook study', comparison_count: 3 })));
    if (!held && url.endsWith(REPORT_URL('proj-1'))) {
      held = true;
      return new Promise((resolve) => { release = resolve; });
    }
    return Promise.resolve(answer(200, report({ comparison_count: 9 })));
  }) as unknown as typeof fetch;
  return {
    answer,
    // Inside act, so a late report that got through would be on screen before
    // the checks that follow.
    releaseFirst: (late: unknown) => act(async () => {
      release(late);
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    }),
  };
}

async function chooseAThenBThenA() {
  render(<LabelAgreementPage />);
  const picker = await screen.findByLabelText('Study');
  fireEvent.change(picker, { target: { value: 'proj-1' } });
  fireEvent.change(picker, { target: { value: 'proj-2' } });
  await waitFor(() => expect(screen.getByTestId('headline')).toHaveTextContent(/^3 clips compared\./));
  fireEvent.change(picker, { target: { value: 'proj-1' } });
  await waitFor(() => expect(screen.getByTestId('headline')).toHaveTextContent(/^9 clips compared\./));
}

test('A, then B, then A again: the first report for A, arriving last, is not shown over the newer one', async () => {
  const { answer, releaseFirst } = holdFirstReportForA();
  await chooseAThenBThenA();

  await releaseFirst(answer(200, report({ comparison_count: 1 })));
  expect(screen.getByTestId('headline')).toHaveTextContent(/^9 clips compared\./);
});

test('A, then B, then A again: a late refusal of the first report for A is not shown over the newer one', async () => {
  const { answer, releaseFirst } = holdFirstReportForA();
  await chooseAThenBThenA();

  await releaseFirst(answer(403, { error: 'Forbidden: role not allowed' }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByTestId('headline')).toHaveTextContent(/^9 clips compared\./);
});

test('a report still on its way when the choice goes back to "choose a study" is not shown', async () => {
  const { answer, releaseFirst } = holdFirstReportForA();
  render(<LabelAgreementPage />);
  const picker = await screen.findByLabelText('Study');
  fireEvent.change(picker, { target: { value: 'proj-1' } });
  fireEvent.change(picker, { target: { value: '' } });

  await releaseFirst(answer(200, report({ comparison_count: 1 })));
  expect(screen.queryByTestId('headline')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

/** Every report waits until the test answers it, by its place in the order the reports were asked for. */
function holdEveryReport() {
  const waiting: Array<(value: unknown) => void> = [];
  const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  global.fetch = jest.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(PROJECTS_URL)) return Promise.resolve(answer(200, { projects: [STUDY, OTHER_STUDY] }));
    if (url.includes('/body-points/')) return Promise.resolve(answer(200, { ok: true, project_name: 'Jab study', agreement: null }));
    return new Promise((resolve) => { waiting.push(resolve); });
  }) as unknown as typeof fetch;
  return {
    answer,
    answerReport: (index: number, value: unknown) => act(async () => {
      waiting[index](value);
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    }),
  };
}

async function chooseAThenBThenAWithNoAnswerYet() {
  render(<LabelAgreementPage />);
  const picker = await screen.findByLabelText('Study');
  fireEvent.change(picker, { target: { value: 'proj-1' } });
  fireEvent.change(picker, { target: { value: 'proj-2' } });
  fireEvent.change(picker, { target: { value: 'proj-1' } });
}

test('A, then B, then A again, with no answer yet: reports for B and for the first A, arriving early, are not shown', async () => {
  const { answer, answerReport } = holdEveryReport();
  await chooseAThenBThenAWithNoAnswerYet();

  await answerReport(1, answer(200, report({ project_name: 'Hook study', comparison_count: 3 })));
  expect(screen.queryByTestId('headline')).not.toBeInTheDocument();
  await answerReport(0, answer(200, report({ comparison_count: 1 })));
  expect(screen.queryByTestId('headline')).not.toBeInTheDocument();

  await answerReport(2, answer(200, report({ comparison_count: 9 })));
  expect(screen.getByTestId('headline')).toHaveTextContent(/^9 clips compared\./);
});

test('A, then B, then A again: the first A answering early, then the newest A refused, shows the refusal alone', async () => {
  const { answer, answerReport } = holdEveryReport();
  await chooseAThenBThenAWithNoAnswerYet();

  await answerReport(0, answer(200, report({ comparison_count: 1 })));
  expect(screen.queryByTestId('headline')).not.toBeInTheDocument();
  await answerReport(2, answer(403, { error: 'Forbidden: role not allowed' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Forbidden: role not allowed');
  expect(screen.queryByTestId('headline')).not.toBeInTheDocument();
});

test('figures that arrive half-formed are an error, not a crash', async () => {
  mockFetch([STUDY], { 'proj-1': { body: { comparison_count: 3, report: { disagreementCounts: {} } } } });
  render(<LabelAgreementPage />);

  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('could not be read'));
});

test('when the figures are withheld it still says how many clips were compared', async () => {
  mockFetch([STUDY], { 'proj-1': { body: report({ report: null, comparison_count: 2, status: 'insufficient_data' }) } });
  render(<LabelAgreementPage />);

  expect(await screen.findByTestId('headline')).toHaveTextContent(/^2 clips compared\.$/);
  expect(screen.queryByRole('button', { name: 'Show detail' })).not.toBeInTheDocument();
});

test('a refusal is shown as the alert, not as an empty study', async () => {
  mockFetch([STUDY], { 'proj-1': { status: 403, body: { error: 'Forbidden: role not allowed' } } });
  render(<LabelAgreementPage />);

  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Forbidden: role not allowed'));
  expect(screen.queryByTestId('headline')).not.toBeInTheDocument();
});

test('no study yet points at the cutter', async () => {
  mockFetch([], {});
  render(<LabelAgreementPage />);

  expect(await screen.findByRole('link', { name: 'Cut a study clip' })).toHaveAttribute(
    'href',
    '/teach-shadow/cut',
  );
});

// READABLE GROUND, IN EVERY STATE. Measured on staging 2026-10-02, this page's
// text sat straight on the cream page ground in type made for ink: the
// empty-state sentence at 1.03:1, the title at 1.12:1, the 11px eyebrow at
// 1.66:1. /teach-shadow reads because every word on it is inside a material
// (.mat-wood header, .mat-leather panels). jsdom cannot measure pixels, so
// this pins the structural cause: no element that carries text may sit outside
// a material, except the one link that is made for the page ground. The alert
// is not exempt: .alert--warning is a 12% tint with light type, so on the bare
// wall it is as unreadable as the lines around it.
const MATERIAL = '.mat-leather, .mat-wood';

function textOnTheWall(container: HTMLElement): string[] {
  const bare: string[] = [];
  for (const element of Array.from(container.querySelectorAll('*'))) {
    const ownText = Array.from(element.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent ?? '')
      .join('')
      .trim();
    if (!ownText) continue;
    if (element.closest(MATERIAL)) continue;
    if (element.matches('a[href="/teach-shadow"]')) continue;
    bare.push(`<${element.tagName.toLowerCase()}> ${ownText}`);
  }
  return bare;
}

test('the title and eyebrow are on the wood header, not the wall', async () => {
  wearTheOldLook();
  mockFetch([], {});
  render(<LabelAgreementPage />);

  await screen.findByRole('link', { name: 'Cut a study clip' });
  const header = screen.getByRole('heading', { level: 1, name: 'Label Agreement' }).closest('header');
  expect(header).toHaveClass('mat-wood');
  expect(header).toHaveTextContent('Teach Shadow');
});

test('no text sits on the wall while the studies are loading', () => {
  wearTheOldLook();
  global.fetch = jest.fn(() => new Promise(() => {})) as unknown as typeof fetch;
  const { container } = render(<LabelAgreementPage />);

  expect(screen.getByText('Reading studies…')).toBeInTheDocument();
  expect(textOnTheWall(container)).toEqual([]);
});

test('no text sits on the wall when there is no study yet', async () => {
  wearTheOldLook();
  mockFetch([], {});
  const { container } = render(<LabelAgreementPage />);

  await screen.findByRole('link', { name: 'Cut a study clip' });
  expect(screen.getByText(/There is no study yet\./).closest(MATERIAL)).toHaveClass('mat-leather');
  expect(textOnTheWall(container)).toEqual([]);
});

test('no text sits on the wall at the study picker, or while a chosen study is read', async () => {
  wearTheOldLook();
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(PROJECTS_URL)) return { ok: true, status: 200, json: async () => ({ projects: [STUDY, OTHER_STUDY] }) };
    return new Promise(() => {});
  }) as unknown as typeof fetch;
  const { container } = render(<LabelAgreementPage />);

  const picker = await screen.findByLabelText('Study');
  expect(textOnTheWall(container)).toEqual([]);

  fireEvent.change(picker, { target: { value: 'proj-1' } });
  expect(await screen.findByText('Reading…')).toBeInTheDocument();
  expect(textOnTheWall(container)).toEqual([]);
});

test('no text sits on the wall in the report, the thin report, or the open detail', async () => {
  wearTheOldLook();
  mockFetch([STUDY], { 'proj-1': { body: report() } });
  const view = render(<LabelAgreementPage />);

  await screen.findByTestId('headline');
  expect(textOnTheWall(view.container)).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Show detail' }));
  expect(screen.getByTestId('detail')).toBeInTheDocument();
  expect(textOnTheWall(view.container)).toEqual([]);
  view.unmount();

  mockFetch([STUDY], { 'proj-1': { body: report({ status: 'insufficient_data', comparison_count: 2 }) } });
  const thin = render(<LabelAgreementPage />);
  await screen.findByTestId('below-minimum');
  expect(textOnTheWall(thin.container)).toEqual([]);
  thin.unmount();

  mockFetch([STUDY], { 'proj-1': { body: report({ report: null, comparison_count: 0, status: 'insufficient_data' }) } });
  const empty = render(<LabelAgreementPage />);
  await screen.findByTestId('headline');
  expect(textOnTheWall(empty.container)).toEqual([]);
});

test('no text sits on the wall when a study is refused', async () => {
  wearTheOldLook();
  mockFetch([STUDY], { 'proj-1': { status: 403, body: { error: 'Forbidden: role not allowed' } } });
  const { container } = render(<LabelAgreementPage />);

  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Forbidden: role not allowed'));
  expect(screen.getByRole('alert').closest(MATERIAL)).toHaveClass('mat-leather');
  expect(textOnTheWall(container)).toEqual([]);
});

test('no text sits on the wall when the studies themselves cannot be read', async () => {
  wearTheOldLook();
  global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'The studies could not be read.' }) })) as unknown as typeof fetch;
  const { container } = render(<LabelAgreementPage />);

  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The studies could not be read.'));
  expect(screen.queryByText(/There is no study yet\./)).not.toBeInTheDocument();
  expect(textOnTheWall(container)).toEqual([]);
});

test('the body-point section reads the chosen study, and only once one is chosen', async () => {
  const fetchMock = mockFetch([STUDY, OTHER_STUDY], { 'proj-2': { body: report({ project_name: 'Hook study' }) } });
  render(<LabelAgreementPage />);

  const picker = await screen.findByLabelText('Study');
  expect(screen.queryByTestId('body-points')).not.toBeInTheDocument();

  fireEvent.change(picker, { target: { value: 'proj-2' } });
  expect(await screen.findByTestId('no-body-points')).toBeInTheDocument();
  const asked = fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => url.includes('/body-points/'));
  expect(asked).toEqual([expect.stringMatching(/\/api\/pilot\/calibration\/body-points\/agreement\?calibration_project_id=proj-2$/)]);
});
