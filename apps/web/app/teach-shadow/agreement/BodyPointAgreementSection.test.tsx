/**
 * @jest-environment jsdom
 */

// BODY POINTS ON THE LABEL AGREEMENT PAGE (lane PUNCH-1, item 6).
//
// What this suite pins: the two kinds of pair are never shown as one; each
// sentence names every kind of disagreement found, in one fixed order, with no
// counts; below the clip minimum only counts show, in the page's own words;
// nothing measured reads "Not measured yet", never 0; the section sits on the
// kiosk surface; and a late answer for another study is dropped.

import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import BodyPointAgreementSection from './BodyPointAgreementSection';

const URL_FOR = (id: string) => `/api/pilot/calibration/body-points/agreement?calibration_project_id=${id}`;

function cell(momentSlot: string, pointCode: string, overrides: Record<string, unknown> = {}) {
  return {
    momentSlot,
    pointCode,
    pointPairs: 6,
    measured: 6,
    clipsMeasured: 6,
    agreedNotVisible: 0,
    visibilityDisagreements: 0,
    notMeasured: 0,
    medianError: 0.025,
    p90Error: 0.04,
    ...overrides,
  };
}

function kind(overrides: Record<string, unknown> = {}) {
  return {
    clipsCompared: 6,
    readingPairs: 6,
    matchedEvents: 12,
    middleReadDifferently: 0,
    markedAtDifferentTimes: 0,
    momentsOnOneSideOnly: 0,
    cells: [cell('middle', 'left_glove')],
    ...overrides,
  };
}

function payload(kinds: { same?: Record<string, unknown>; two?: Record<string, unknown> } = {}) {
  return {
    ok: true,
    project_name: 'Jab study',
    ontology_version: 'boxing-ontology-0.4',
    agreement: {
      minimumClips: 5,
      matchingPolicyVersion: 'policy-v1',
      momentToleranceMs: 100,
      kinds: { same_coach_remarked: kind(kinds.same), two_coaches: kind(kinds.two) },
    },
  };
}

function answer(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function mockFetch(byStudy: Record<string, { status?: number; body: unknown }>) {
  const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [id, entry] of Object.entries(byStudy)) {
      if (url.endsWith(URL_FOR(id))) return answer(entry.status ?? 200, entry.body);
    }
    throw new Error(`unexpected request ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

test('the two kinds of pair are two blocks, the re-mark first, each with its own sentence', async () => {
  mockFetch({ 'proj-1': { body: payload({ same: { clipsCompared: 7 }, two: { clipsCompared: 6 } }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  const same = await screen.findByTestId('block-same_coach_remarked');
  const two = screen.getByTestId('block-two_coaches');
  expect(same).toHaveTextContent('Same coach, re-marked');
  expect(two).toHaveTextContent('Two coaches');
  expect(same.compareDocumentPosition(two) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByTestId('sentence-same_coach_remarked')).toHaveTextContent('7 clips compared. No disagreements were recorded on them.');
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent('6 clips compared. No disagreements were recorded on them.');
});

test('the sentence names every kind found, in one fixed order, with no count and no ranking', async () => {
  mockFetch({ 'proj-1': { body: payload({ two: {
    // The largest count is last in the sentence: it is not sorted.
    middleReadDifferently: 1,
    markedAtDifferentTimes: 2,
    momentsOnOneSideOnly: 3,
    cells: [cell('end', 'right_knee', { visibilityDisagreements: 9 })],
  } }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  const sentence = await screen.findByTestId('sentence-two_coaches');
  expect(sentence).toHaveTextContent(
    '6 clips compared. The two coaches differed on: what the middle moment was, when a moment was marked, whether a moment was marked at all, whether a point could be seen.',
  );
  expect(sentence.textContent?.replace('6 clips', '')).not.toMatch(/\d/);
});

test('each kind is named only when it was found', async () => {
  mockFetch({ 'proj-1': { body: payload({
    same: { markedAtDifferentTimes: 1 },
    two: { cells: [cell('start', 'nose', { visibilityDisagreements: 1 })] },
  }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  expect(await screen.findByTestId('sentence-same_coach_remarked')).toHaveTextContent(
    '6 clips compared. The two passes differed on: when a moment was marked.',
  );
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent(
    '6 clips compared. The two coaches differed on: whether a point could be seen.',
  );
});

test('below the minimum it says so in the page\'s words, and shows no percentage anywhere', async () => {
  mockFetch({ 'proj-1': { body: payload({
    two: {
      clipsCompared: 3,
      cells: [cell('middle', 'left_glove', { measured: 3, clipsMeasured: 3, medianError: null, p90Error: null })],
    },
  }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  expect(await screen.findByTestId('below-minimum-two_coaches')).toHaveTextContent(
    'Not enough clips yet for percentages: 3 of the 5 needed.',
  );
  expect(screen.queryByTestId('below-minimum-same_coach_remarked')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show body-point detail' }));
  const detail = screen.getByTestId('detail-two_coaches');
  expect(screen.getByTestId('cell-two_coaches-middle-left_glove')).toHaveTextContent(
    'Left glove: Not enough clips yet for percentages: 3 of the 5 needed.',
  );
  expect(detail.textContent).not.toMatch(/%/);
});

test('a study with no clip compared says why, and has no detail to open', async () => {
  mockFetch({ 'proj-1': { body: payload({
    same: { clipsCompared: 0, readingPairs: 0, matchedEvents: 0, cells: [] },
    two: { clipsCompared: 0, readingPairs: 0, matchedEvents: 0, cells: [] },
  }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  expect(await screen.findByTestId('sentence-same_coach_remarked')).toHaveTextContent(
    'No clips can be compared yet. A clip is compared once a coach has re-marked it without looking, and nothing on it is still being labelled.',
  );
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent(
    'No clips can be compared yet. A clip is compared once two coaches have both finished labelling it, and nothing on it is still being labelled.',
  );
  expect(screen.queryByTestId(/^below-minimum-/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

test('the detail gives each point at each moment, and nothing measured reads "Not measured yet", never 0', async () => {
  mockFetch({ 'proj-1': { body: payload({ two: { cells: [
    cell('start', 'nose', { measured: 12, medianError: 0.025, p90Error: 0.04 }),
    cell('middle', 'left_glove', { measured: 6, medianError: 0.031, p90Error: 0.062 }),
    cell('end', 'right_knee', { measured: 0, clipsMeasured: 0, agreedNotVisible: 4, visibilityDisagreements: 2, medianError: null, p90Error: null }),
    cell('end', 'left_knee', { pointPairs: 0, measured: 0, clipsMeasured: 0, medianError: null, p90Error: null }),
  ] } }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  fireEvent.click(await screen.findByRole('button', { name: 'Show body-point detail' }));
  expect(screen.getByTestId('detail-two_coaches')).toHaveTextContent('Actions matched: 12.');
  expect(screen.getByTestId('detail-two_coaches')).toHaveTextContent('A moment marked more than 100 ms apart: 0.');
  // Ten values or more: the 90th percentile.
  expect(screen.getByTestId('cell-two_coaches-start-nose')).toHaveTextContent(
    "Nose: typically 2.5% of the body's size apart; 9 in 10 within 4%. Placed by both 12;",
  );
  // Fewer than ten: the 90th percentile is the largest value, and says so.
  expect(screen.getByTestId('cell-two_coaches-middle-left_glove')).toHaveTextContent(
    "Left glove: typically 3.1% of the body's size apart; the widest 6.2%.",
  );
  expect(screen.getByTestId('cell-two_coaches-end-right_knee')).toHaveTextContent(
    'Right knee: Not measured yet. Placed by both 0; seen by one only 2; seen by neither 4; could not be measured 0.',
  );
  // A point no pair looked at is not listed at all.
  expect(screen.queryByTestId('cell-two_coaches-end-left_knee')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Hide body-point detail' }));
  expect(screen.queryByTestId('detail-two_coaches')).not.toBeInTheDocument();
});

test('a study whose labels have no body points says so, with no blocks', async () => {
  mockFetch({ 'proj-1': { body: { ok: true, project_name: 'Jab study', ontology_version: 'boxing-ontology-0.1', agreement: null } } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  expect(await screen.findByTestId('no-body-points')).toHaveTextContent(
    'This study’s labels have no body points, so there is nothing to compare here.',
  );
  expect(screen.queryByTestId(/^block-/)).not.toBeInTheDocument();
});

test('a refusal is shown as the route sent it, and half-formed figures are an error, not a crash', async () => {
  mockFetch({ 'proj-1': { status: 403, body: { error: 'Forbidden: role not allowed' } } });
  const refused = render(<BodyPointAgreementSection studyId="proj-1" />);
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Forbidden: role not allowed'));
  refused.unmount();

  mockFetch({ 'proj-1': { body: { ok: true, project_name: 'Jab study', agreement: { minimumClips: 5, kinds: {} } } } });
  render(<BodyPointAgreementSection studyId="proj-1" />);
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The body-point figures could not be read.'));
  expect(screen.queryByTestId(/^block-/)).not.toBeInTheDocument();
});

test('a late answer for the study before is not shown under the one now chosen', async () => {
  let releaseFirst: (value: unknown) => void = () => {};
  global.fetch = jest.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(URL_FOR('proj-1'))) {
      return new Promise((resolve) => { releaseFirst = resolve; });
    }
    return Promise.resolve(answer(200, payload({ two: { clipsCompared: 8 } })));
  }) as unknown as typeof fetch;
  const view = render(<BodyPointAgreementSection studyId="proj-1" />);
  view.rerender(<BodyPointAgreementSection studyId="proj-2" />);

  expect(await screen.findByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');
  releaseFirst(answer(200, payload({ two: { clipsCompared: 1 } })));
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');
});

test('the section is on the kiosk surface, so its text and button meet the floor sizes', async () => {
  mockFetch({ 'proj-1': { body: payload() } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  const button = await screen.findByRole('button', { name: 'Show body-point detail' });
  expect(button.closest('[data-surface="kiosk"]')).not.toBeNull();
  expect(screen.getByTestId('body-points').closest('[data-surface="kiosk"]')).not.toBeNull();
});

test('nothing names a coach, a boxer, a clip or a reading', async () => {
  mockFetch({ 'proj-1': { body: payload({ two: { cells: [cell('middle', 'left_glove', { visibilityDisagreements: 1 })] } }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  fireEvent.click(await screen.findByRole('button', { name: 'Show body-point detail' }));
  const text = screen.getByTestId('body-points').textContent ?? '';
  for (const word of ['annotator', 'account', 'athlete', 'boxer', 'clip-', 'set-']) {
    expect(text.toLowerCase()).not.toContain(word);
  }
});
