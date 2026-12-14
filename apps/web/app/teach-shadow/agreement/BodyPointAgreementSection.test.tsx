/**
 * @jest-environment jsdom
 */

// BODY POINTS ON THE LABEL AGREEMENT PAGE (lane PUNCH-1, item 6).
//
// What this suite pins: the two kinds of pair are never shown as one; each
// sentence names every kind of disagreement found, in one fixed order, with no
// counts; nothing measured reads "Not measured yet", never 0 and never a clean
// pass; below the clip minimum only counts show, in the page's own words;
// figures that are not the route's shape are an error, not a crash; a new
// study starts from nothing; the section sits on the kiosk surface; and a late
// answer for another study, or for an earlier request for the same study, is
// dropped.

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import BodyPointAgreementSection from './BodyPointAgreementSection';

const URL_FOR = (id: string) => `/api/pilot/calibration/body-points/agreement?calibration_project_id=${id}`;
const UNREADABLE = 'The body-point figures could not be read.';
const DISTANCES = 'How far apart the placed points were is in the detail.';
const NO_KIND = 'No disagreements were recorded on which moments were marked or which points could be seen.';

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

/** A cell both readings looked at where nothing could be measured. */
function unmeasured(momentSlot: string, pointCode: string, overrides: Record<string, unknown> = {}) {
  return cell(momentSlot, pointCode, { measured: 0, clipsMeasured: 0, medianError: null, p90Error: null, ...overrides });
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

const EMPTY = { clipsCompared: 0, readingPairs: 0, matchedEvents: 0, cells: [] };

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

function withAgreement(overrides: Record<string, unknown>) {
  const body = payload();
  return { ...body, agreement: { ...body.agreement, ...overrides } };
}

function answer(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** A study is answered, refused, or (pending) never answered. */
function mockFetch(byStudy: Record<string, { status?: number; body?: unknown; pending?: boolean }>) {
  const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [id, entry] of Object.entries(byStudy)) {
      if (!url.endsWith(URL_FOR(id))) continue;
      if (entry.pending) return new Promise(() => {});
      return answer(entry.status ?? 200, entry.body);
    }
    throw new Error(`unexpected request ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function openDetail() {
  fireEvent.click(await screen.findByRole('button', { name: 'Show body-point detail' }));
}

test('the two kinds of pair are two blocks, the re-mark first, each with its own sentence', async () => {
  const fetchMock = mockFetch({ 'proj-1': { body: payload({ same: { clipsCompared: 7 }, two: { clipsCompared: 6 } }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  const same = await screen.findByTestId('block-same_coach_remarked');
  const two = screen.getByTestId('block-two_coaches');
  expect(same).toHaveTextContent('Same coach, re-marked');
  expect(two).toHaveTextContent('Two coaches');
  expect(same.compareDocumentPosition(two) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByTestId('sentence-same_coach_remarked')).toHaveTextContent(`7 clips compared. ${NO_KIND} ${DISTANCES}`);
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent(`6 clips compared. ${NO_KIND} ${DISTANCES}`);
  expect(screen.getByTestId('body-points')).not.toHaveTextContent(/agreed/);
  // Signed in, and never a cached answer.
  expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/proj-1$/), { credentials: 'include', cache: 'no-store' });
});

test('the sentence names every kind found, in one fixed order, with no count and no ranking', async () => {
  mockFetch({ 'proj-1': { body: payload({ two: {
    // Out of order both ways: a sort by count, up or down, would move them.
    middleReadDifferently: 9,
    markedAtDifferentTimes: 1,
    momentsOnOneSideOnly: 5,
    cells: [cell('end', 'right_knee', { visibilityDisagreements: 2 })],
  } }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  const sentence = await screen.findByTestId('sentence-two_coaches');
  expect(sentence).toHaveTextContent(new RegExp(
    '^6 clips compared\\. The two coaches differed on: what the middle moment was, when a moment was marked, '
    + 'whether a moment was marked at all, whether a point could be seen\\. How far apart the placed points were is in the detail\\.$',
  ));
  expect(sentence.textContent?.replace('6 clips', '')).not.toMatch(/\d/);
});

test('each kind is named only when it was found, from a single one', async () => {
  mockFetch({ 'proj-1': { body: payload({
    same: { markedAtDifferentTimes: 1, momentsOnOneSideOnly: 1 },
    // One point of two seen differently is enough to name it.
    two: { clipsCompared: 1, cells: [cell('start', 'nose', { visibilityDisagreements: 1 }), cell('start', 'chin')] },
  }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  expect(await screen.findByTestId('sentence-same_coach_remarked')).toHaveTextContent(
    `6 clips compared. The two passes differed on: when a moment was marked, whether a moment was marked at all. ${DISTANCES}`,
  );
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent(
    `1 clip compared. The two coaches differed on: whether a point could be seen. ${DISTANCES}`,
  );
});

test('below the minimum it says so in the page\'s words, and shows no percentage anywhere', async () => {
  mockFetch({ 'proj-1': { body: payload({
    // Exactly at the minimum: not below it.
    same: { clipsCompared: 5 },
    two: {
      clipsCompared: 3,
      // Four values from three clips: the minimum is on clips.
      cells: [cell('middle', 'left_glove', { measured: 4, clipsMeasured: 3, medianError: null, p90Error: null })],
    },
  }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  expect(await screen.findByTestId('below-minimum-two_coaches')).toHaveTextContent(
    'Not enough clips yet for percentages: 3 of the 5 needed.',
  );
  expect(screen.queryByTestId('below-minimum-same_coach_remarked')).not.toBeInTheDocument();
  // Distances were measured but are withheld, so the sentence does not point to them.
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent(new RegExp(`^3 clips compared\\. ${NO_KIND.replace(/\./g, '\\.')}$`));
  await openDetail();
  const detail = screen.getByTestId('detail-two_coaches');
  expect(screen.getByTestId('cell-two_coaches-middle-left_glove')).toHaveTextContent(
    'Left glove: Not enough clips yet for percentages: 3 of the 5 needed. Measured 4;',
  );
  expect(detail.textContent).not.toMatch(/%/);
});

test('a study with no clip compared reads "Not measured yet", says why, and has no detail to open', async () => {
  mockFetch({ 'proj-1': { body: payload({ same: EMPTY, two: EMPTY }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  expect(await screen.findByTestId('sentence-same_coach_remarked')).toHaveTextContent(
    /^Not measured yet\. A clip is compared once a coach has re-marked it without looking, both passes under this study’s version of the vocabulary, and nothing on it is still being labelled\.$/,
  );
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent(
    /^Not measured yet\. A clip is compared once two coaches have both finished labelling it under this study’s version of the vocabulary, nothing on it is still being labelled, and, where more than two coaches labelled it, the two to compare have been chosen\.$/,
  );
  expect(screen.queryByTestId(/^below-minimum-/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

test('one block with clips and one without: the button is there, and only the block with clips has detail', async () => {
  mockFetch({ 'proj-1': { body: payload({ same: EMPTY }) } });
  const first = render(<BodyPointAgreementSection studyId="proj-1" />);

  await openDetail();
  expect(screen.getByTestId('detail-two_coaches')).toBeInTheDocument();
  expect(screen.queryByTestId('detail-same_coach_remarked')).not.toBeInTheDocument();
  expect(screen.getByTestId('sentence-same_coach_remarked')).toHaveTextContent(/^Not measured yet\./);
  first.unmount();

  mockFetch({ 'proj-1': { body: payload({ two: EMPTY }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);
  await openDetail();
  expect(screen.getByTestId('detail-same_coach_remarked')).toBeInTheDocument();
  expect(screen.queryByTestId('detail-two_coaches')).not.toBeInTheDocument();
});

test('the detail gives each point at each moment, and nothing measured reads "Not measured yet", never 0', async () => {
  mockFetch({ 'proj-1': { body: payload({ two: {
    middleReadDifferently: 4,
    markedAtDifferentTimes: 7,
    momentsOnOneSideOnly: 2,
    cells: [
      cell('start', 'nose', { measured: 12, medianError: 0.0257, p90Error: 0.04 }),
      cell('start', 'chin', { measured: 10, medianError: 0.03, p90Error: 0.05 }),
      cell('start', 'neck', { measured: 9, medianError: 0.03, p90Error: 0.05 }),
      cell('middle', 'left_glove', { measured: 6, medianError: 0.031, p90Error: 0.062 }),
      unmeasured('end', 'right_knee', { agreedNotVisible: 4, visibilityDisagreements: 2 }),
      unmeasured('end', 'left_knee', { pointPairs: 0 }),
      cell('end', 'left_big_toe'),
    ],
  } }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  const button = await screen.findByRole('button', { name: 'Show body-point detail' });
  expect(button).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-expanded', 'true');
  const detail = screen.getByTestId('detail-two_coaches');
  expect(detail).toHaveTextContent('Actions matched: 12.');
  expect(detail).toHaveTextContent(
    'Middle moment read differently (contact against full extension, or against furthest point for a defense): 4.',
  );
  expect(detail).toHaveTextContent('A moment marked more than 100 ms apart: 7.');
  expect(detail).toHaveTextContent('A moment marked on one side only: 2.');
  expect(within(detail).getAllByRole('heading', { level: 4 }).map((heading) => heading.textContent)).toEqual([
    'Start of the action',
    'Middle of the action',
    'End of the action',
  ]);
  // Ten values or more: the 90th percentile. Rounded, not cut off.
  expect(screen.getByTestId('cell-two_coaches-start-nose')).toHaveTextContent(
    "Nose: typically 2.6% of the body's size apart; 9 in 10 within 4%. Measured 12; seen by one only 0; seen by neither 0; could not be measured 0.",
  );
  expect(screen.getByTestId('cell-two_coaches-start-chin')).toHaveTextContent("Chin: typically 3% of the body's size apart; 9 in 10 within 5%.");
  // Fewer than ten: the 90th percentile is the largest value, and says so.
  expect(screen.getByTestId('cell-two_coaches-start-neck')).toHaveTextContent("Neck: typically 3% of the body's size apart; the widest 5%.");
  expect(screen.getByTestId('cell-two_coaches-middle-left_glove')).toHaveTextContent(
    "Left glove: typically 3.1% of the body's size apart; the widest 6.2%.",
  );
  expect(screen.getByTestId('cell-two_coaches-end-right_knee')).toHaveTextContent(
    /^Right knee: Not measured yet\. Seen by one only 2; seen by neither 4; could not be measured 0\.$/,
  );
  expect(screen.getByTestId('cell-two_coaches-end-left_big_toe')).toHaveTextContent(/^Left big toe: /);
  // A point no pair looked at is not listed at all.
  expect(screen.queryByTestId('cell-two_coaches-end-left_knee')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Hide body-point detail' }));
  expect(screen.queryByTestId('detail-two_coaches')).not.toBeInTheDocument();
});

test('every moment keeps its heading, and one with nothing compared reads "Not measured yet"', async () => {
  mockFetch({ 'proj-1': { body: payload({ two: { cells: [cell('start', 'nose'), unmeasured('middle', 'nose', { pointPairs: 0 })] } }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  await openDetail();
  expect(screen.getByTestId('slot-two_coaches-start')).toHaveTextContent(/^Start of the actionNose: typically/);
  expect(screen.getByTestId('slot-two_coaches-middle')).toHaveTextContent(/^Middle of the actionNot measured yet\.$/);
  expect(screen.getByTestId('slot-two_coaches-end')).toHaveTextContent(/^End of the actionNot measured yet\.$/);
});

test('clips compared with no action matched read "Not measured yet", not a clean pass', async () => {
  mockFetch({ 'proj-1': { body: payload({ two: { matchedEvents: 0, cells: [unmeasured('middle', 'left_glove', { pointPairs: 0 })] } }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  expect(await screen.findByTestId('sentence-two_coaches')).toHaveTextContent(
    /^6 clips compared\. Not measured yet: no action was matched between the two readings\.$/,
  );
  await openDetail();
  expect(screen.getByTestId('detail-two_coaches')).toHaveTextContent('Actions matched: 0.');
  expect(within(screen.getByTestId('detail-two_coaches')).getAllByText('Not measured yet.')).toHaveLength(3);
});

test('actions matched with no point measurable read "Not measured yet", and a "Measured" count is never 0', async () => {
  mockFetch({ 'proj-1': { body: payload({
    // Both placed the point six times, with no frame or body size to measure it by.
    two: { cells: [unmeasured('middle', 'left_glove', { notMeasured: 6 })] },
    // A kind found with nothing measured: named, with no pointer to distances.
    same: { cells: [unmeasured('middle', 'left_glove', { visibilityDisagreements: 6 })] },
  }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  expect(await screen.findByTestId('sentence-two_coaches')).toHaveTextContent(
    /^6 clips compared\. Not measured yet: no body point could be measured on them\.$/,
  );
  expect(screen.getByTestId('sentence-same_coach_remarked')).toHaveTextContent(
    /^6 clips compared\. The two passes differed on: whether a point could be seen\.$/,
  );
  await openDetail();
  expect(screen.getByTestId('cell-two_coaches-middle-left_glove')).toHaveTextContent(
    /^Left glove: Not measured yet\. Seen by one only 0; seen by neither 0; could not be measured 6\.$/,
  );
  expect(screen.getByTestId('body-points')).not.toHaveTextContent(/Measured 0|Placed by both/);
});

test('a distance above 0 that rounds to nothing reads "under 0.1%"; a distance of 0 reads 0%', async () => {
  mockFetch({ 'proj-1': { body: payload({ two: { cells: [
    cell('start', 'nose', { medianError: 0.0004, p90Error: 0.0012 }),
    cell('start', 'chin', { medianError: 0, p90Error: 0.0004 }),
  ] } }) } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  await openDetail();
  expect(screen.getByTestId('cell-two_coaches-start-nose')).toHaveTextContent(
    "Nose: typically under 0.1% of the body's size apart; the widest 0.1%.",
  );
  expect(screen.getByTestId('cell-two_coaches-start-chin')).toHaveTextContent(
    "Chin: typically 0% of the body's size apart; the widest under 0.1%.",
  );
});

test('a study whose labels have no body points says so, with no blocks', async () => {
  mockFetch({ 'proj-1': { body: { ok: true, project_name: 'Jab study', ontology_version: 'boxing-ontology-0.1', agreement: null } } });
  render(<BodyPointAgreementSection studyId="proj-1" />);

  expect(await screen.findByTestId('no-body-points')).toHaveTextContent(
    'This study’s labels have no body points, so there is nothing to compare here.',
  );
  expect(screen.queryByTestId(/^block-/)).not.toBeInTheDocument();
  expect(screen.queryByText('Reading body points…')).not.toBeInTheDocument();
});

test('while it reads it says so, and a refusal replaces that line rather than sitting under it', async () => {
  mockFetch({ 'proj-1': { pending: true } });
  const reading = render(<BodyPointAgreementSection studyId="proj-1" />);
  expect(screen.getByText('Reading body points…')).toBeInTheDocument();
  expect(screen.queryByTestId('no-body-points')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  reading.unmount();

  mockFetch({ 'proj-1': { status: 403, body: { error: 'Forbidden: role not allowed' } } });
  render(<BodyPointAgreementSection studyId="proj-1" />);
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Forbidden: role not allowed'));
  expect(screen.queryByText('Reading body points…')).not.toBeInTheDocument();
  expect(screen.queryByTestId('no-body-points')).not.toBeInTheDocument();
});

test('figures that are not the route\'s shape are an error, never a crash or "undefined"', async () => {
  const unreadable: [string, unknown][] = [
    ['a null body', null],
    ['a body with no agreement', { ok: true, project_name: 'Jab study' }],
    ['an agreement that is not an object', { ok: true, project_name: 'Jab study', agreement: 'none' }],
    ['no kinds', withAgreement({ kinds: {} })],
    ['one kind only', withAgreement({ kinds: { two_coaches: kind() } })],
    ['no clip minimum', withAgreement({ minimumClips: undefined })],
    ['a tolerance that is not a number', withAgreement({ momentToleranceMs: '100' })],
    ['cells that are not a list', payload({ same: { cells: {} } })],
    ['no clip count', payload({ two: { clipsCompared: undefined } })],
    ['a count that is not a number', payload({ two: { matchedEvents: '12' } })],
    ['a cell that is not an object', payload({ two: { cells: [null] } })],
    ['a cell with no point', payload({ two: { cells: [cell('middle', 'left_glove', { pointCode: undefined })] } })],
    ['a cell with a slot that is not a word', payload({ two: { cells: [cell('middle', 'left_glove', { momentSlot: 2 })] } })],
    ['a cell with no measured count', payload({ two: { cells: [cell('middle', 'left_glove', { measured: undefined })] } })],
    ['a cell with no median', payload({ two: { cells: [cell('middle', 'left_glove', { medianError: undefined })] } })],
    ['a cell whose 90th percentile is not a number', payload({ two: { cells: [cell('middle', 'left_glove', { p90Error: '0.04' })] } })],
  ];
  for (const [what, body] of unreadable) {
    mockFetch({ 'proj-1': { body } });
    const view = render(<BodyPointAgreementSection studyId="proj-1" />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(UNREADABLE), { onTimeout: (e) => new Error(`${what}: ${e.message}`) });
    expect(screen.queryByTestId(/^block-|^no-body-points$/)).not.toBeInTheDocument();
    expect(view.container.textContent).not.toMatch(/undefined|null|NaN/);
    view.unmount();
  }
});

test('a refusal is shown as the route sent it; a body that is not JSON, or has no words, gets the page\'s own', async () => {
  mockFetch({ 'proj-1': { status: 403, body: { error: 'Forbidden: role not allowed' } } });
  const refused = render(<BodyPointAgreementSection studyId="proj-1" />);
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Forbidden: role not allowed'));
  refused.unmount();

  mockFetch({ 'proj-1': { status: 500, body: null } });
  const bare = render(<BodyPointAgreementSection studyId="proj-1" />);
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(UNREADABLE));
  bare.unmount();

  global.fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => { throw new SyntaxError('Unexpected token < in JSON at position 0'); },
  })) as unknown as typeof fetch;
  render(<BodyPointAgreementSection studyId="proj-1" />);
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(UNREADABLE));
  expect(screen.getByRole('alert')).not.toHaveTextContent('Unexpected token');
});

test('a new study starts from nothing: no figures, no error and no open detail from the one before', async () => {
  mockFetch({
    'proj-1': { body: payload({ two: { clipsCompared: 7 } }) },
    'proj-2': { pending: true },
    'proj-3': { status: 403, body: { error: 'Forbidden: role not allowed' } },
    'proj-4': { body: payload({ two: { clipsCompared: 8 } }) },
  });
  const view = render(<BodyPointAgreementSection studyId="proj-1" />);
  await openDetail();
  expect(screen.getByTestId('detail-two_coaches')).toBeInTheDocument();

  view.rerender(<BodyPointAgreementSection studyId="proj-2" />);
  expect(screen.getByText('Reading body points…')).toBeInTheDocument();
  expect(screen.queryByTestId(/^block-/)).not.toBeInTheDocument();

  view.rerender(<BodyPointAgreementSection studyId="proj-4" />);
  expect(await screen.findByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');
  expect(screen.queryByTestId('detail-two_coaches')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Show body-point detail' })).toHaveAttribute('aria-expanded', 'false');

  view.rerender(<BodyPointAgreementSection studyId="proj-3" />);
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Forbidden: role not allowed'));
  view.rerender(<BodyPointAgreementSection studyId="proj-2" />);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByText('Reading body points…')).toBeInTheDocument();
});

/** proj-1 answers only when released; every other study answers at once. */
function holdFirstStudy(now: unknown) {
  let release: (value: unknown) => void = () => {};
  global.fetch = jest.fn((input: RequestInfo | URL) => {
    if (String(input).endsWith(URL_FOR('proj-1'))) return new Promise((resolve) => { release = resolve; });
    return Promise.resolve(answer(200, now));
  }) as unknown as typeof fetch;
  return (late: unknown) => act(async () => {
    // Inside act, so a late answer that got through would be on screen
    // before the checks that follow.
    release(late);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  });
}

test('a late answer for the study before is not shown under the one now chosen', async () => {
  const releaseFirst = holdFirstStudy(payload({ two: { clipsCompared: 8 } }));
  const view = render(<BodyPointAgreementSection studyId="proj-1" />);
  view.rerender(<BodyPointAgreementSection studyId="proj-2" />);

  expect(await screen.findByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');
  await releaseFirst(answer(200, payload({ two: { clipsCompared: 1 } })));
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');
});

test('a late refusal for the study before is not shown under the one now chosen', async () => {
  const releaseFirst = holdFirstStudy(payload({ two: { clipsCompared: 8 } }));
  const view = render(<BodyPointAgreementSection studyId="proj-1" />);
  view.rerender(<BodyPointAgreementSection studyId="proj-2" />);

  expect(await screen.findByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');
  await releaseFirst(answer(403, { error: 'Forbidden: role not allowed' }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');
});

/** Only the FIRST request for proj-1 waits to be released; a later one for proj-1, and every other study, answers at once. */
function holdFirstRequestOnly(now: unknown) {
  let release: (value: unknown) => void = () => {};
  let held = false;
  global.fetch = jest.fn((input: RequestInfo | URL) => {
    if (!held && String(input).endsWith(URL_FOR('proj-1'))) {
      held = true;
      return new Promise((resolve) => { release = resolve; });
    }
    return Promise.resolve(answer(200, now));
  }) as unknown as typeof fetch;
  return (late: unknown) => act(async () => {
    release(late);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  });
}

test('A, then B, then A again: the first answer for A, arriving last, is not shown over the newer one', async () => {
  const releaseFirst = holdFirstRequestOnly(payload({ two: { clipsCompared: 8 } }));
  const view = render(<BodyPointAgreementSection studyId="proj-1" />);
  view.rerender(<BodyPointAgreementSection studyId="proj-2" />);
  expect(await screen.findByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');
  view.rerender(<BodyPointAgreementSection studyId="proj-1" />);
  expect(await screen.findByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');

  await releaseFirst(answer(200, payload({ two: { clipsCompared: 1 } })));
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');
});

test('A, then B, then A again: a late refusal of the first request for A is not shown over the newer answer', async () => {
  const releaseFirst = holdFirstRequestOnly(payload({ two: { clipsCompared: 8 } }));
  const view = render(<BodyPointAgreementSection studyId="proj-1" />);
  view.rerender(<BodyPointAgreementSection studyId="proj-2" />);
  expect(await screen.findByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');
  view.rerender(<BodyPointAgreementSection studyId="proj-1" />);
  expect(await screen.findByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');

  await releaseFirst(answer(403, { error: 'Forbidden: role not allowed' }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');
});

/** Every request waits until the test answers it, by its place in the order the requests were made. */
function holdEveryRequest() {
  const waiting: Array<(value: unknown) => void> = [];
  global.fetch = jest.fn(() => new Promise((resolve) => { waiting.push(resolve); })) as unknown as typeof fetch;
  return (index: number, value: unknown) => act(async () => {
    waiting[index](value);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  });
}

test('A, then B, then A again, with no answer yet: answers for B and for the first A, arriving early, are not shown', async () => {
  const answerRequest = holdEveryRequest();
  const view = render(<BodyPointAgreementSection studyId="proj-1" />);
  view.rerender(<BodyPointAgreementSection studyId="proj-2" />);
  view.rerender(<BodyPointAgreementSection studyId="proj-1" />);

  await answerRequest(1, answer(200, payload({ two: { clipsCompared: 3 } })));
  expect(screen.queryByTestId(/^block-/)).not.toBeInTheDocument();
  expect(screen.getByText('Reading body points…')).toBeInTheDocument();
  await answerRequest(0, answer(200, payload({ two: { clipsCompared: 1 } })));
  expect(screen.queryByTestId(/^block-/)).not.toBeInTheDocument();
  expect(screen.getByText('Reading body points…')).toBeInTheDocument();

  await answerRequest(2, answer(200, payload({ two: { clipsCompared: 8 } })));
  expect(screen.getByTestId('sentence-two_coaches')).toHaveTextContent('8 clips compared.');
});

test('A, then B, then A again: the first A answering early, then the newest A refused, shows the refusal alone', async () => {
  const answerRequest = holdEveryRequest();
  const view = render(<BodyPointAgreementSection studyId="proj-1" />);
  view.rerender(<BodyPointAgreementSection studyId="proj-2" />);
  view.rerender(<BodyPointAgreementSection studyId="proj-1" />);

  await answerRequest(0, answer(200, payload({ two: { clipsCompared: 1 } })));
  expect(screen.queryByTestId(/^block-/)).not.toBeInTheDocument();
  await answerRequest(2, answer(403, { error: 'Forbidden: role not allowed' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Forbidden: role not allowed');
  expect(screen.queryByTestId(/^block-/)).not.toBeInTheDocument();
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

  await openDetail();
  const text = screen.getByTestId('body-points').textContent ?? '';
  for (const word of ['annotator', 'account', 'athlete', 'boxer', 'clip-', 'set-']) {
    expect(text.toLowerCase()).not.toContain(word);
  }
});
