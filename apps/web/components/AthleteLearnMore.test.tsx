/**
 * @jest-environment jsdom
 */

/*
 * The athlete's "Learn more" part of the Food and supplements card (NUTRI-1 PR 9, lane S2c screen; docs/current/NUTRI1_PLAN.md 4.3). Pinned: collapsed by default behind a
 * button with aria-expanded and NO read until it is opened; then, in the plan's order, the track's readings (heading, source and blocks as stored, consecutive bullets one
 * list), the chart with the evidence note above it and every supplement as five labelled lines with the source named, and the anti-doping text once with its source;
 * each part failing on its own with one line (the chart with its own), a failed read saying so with a way to try again, a malformed part never shown in part, and nothing
 * added: no warning, no disclaimer, no number from the athlete.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import {
  ANTI_DOPING_HEADING,
  CHART_HEADING,
  CHART_UNAVAILABLE_LINE,
  SECTION_UNAVAILABLE_LINE,
} from '@/src/shared/nutritionLogLines';

import AthleteLearnMore from './AthleteLearnMore';

const COLUMNS = ['Supplement', 'Evidence', 'Boxing relevance', 'Dosing', 'Practical notes'];
const INFO = {
  supplement_table: {
    available: true,
    columns: COLUMNS,
    source: 'LR-160',
    rows: [
      { supplement: 'Creatine monohydrate', evidence: 'Strong', boxing_relevance: 'High', dosing: '3–5 g/day', practical_notes: 'Take with food' },
      { supplement: 'Caffeine', evidence: 'Strong', boxing_relevance: 'High', dosing: '3–6 mg/kg', practical_notes: 'Not late' },
    ],
  },
  nutrition_readings: {
    available: true,
    sections: [
      { heading: '2.1 Energy availability', source: 'LR-154 (The Long Road, Part 7)', blocks: [{ kind: 'text', text: 'Are you eating enough?' }, { kind: 'subheading', text: 'A subheading' }, { kind: 'text', text: 'More words.' }] },
      { heading: '2.4 Hydration', source: 'LR-157 (The Long Road, Part 7)', blocks: [{ kind: 'bullet', text: 'Pale straw urine' }, { kind: 'bullet', text: 'Replace fluid losses' }, { kind: 'text', text: 'Sodium matters.' }] },
    ],
  },
  evidence_note: { available: true, lines: ['The IOC consensus identified a short list.'], source: 'LR-160' },
  anti_doping: { available: true, lines: ['Inadvertent ingestion is a real risk.', '1. Use batch-certified products'], source: 'LR-160' },
};

const respond = (status: number, body: unknown): Response => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});
const info = (patch: Record<string, unknown> = {}) => ({ ...INFO, ...patch });
const serve = (body: unknown) => fetchMock.mockImplementation(async () => respond(200, body));
async function open() {
  render(<AthleteLearnMore />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Learn more' })); });
  return screen.findByTestId('learn-more-body');
}

test('collapsed by default: a button with aria-expanded false, nothing shown, and NO read yet', () => {
  serve(INFO);
  render(<AthleteLearnMore />);
  const button = screen.getByRole('button', { name: 'Learn more' });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByTestId('learn-more-body')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('opened: one read of the information route with the cookie; the button now reads Hide and closes it again', async () => {
  serve(INFO);
  await open();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(String(fetchMock.mock.calls[0][0])).toContain('/api/pilot/nutrition-information');
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'GET', credentials: 'include' });
  const hide = screen.getByRole('button', { name: 'Hide' });
  expect(hide.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(hide);
  expect(screen.queryByTestId('learn-more-body')).toBeNull();
  expect(screen.getByRole('button', { name: 'Learn more' }).getAttribute('aria-expanded')).toBe('false');
});

test('the readings: each group\'s heading and source as stored, its blocks in order, consecutive bullets one list', async () => {
  serve(INFO);
  await open();
  const readings = within(screen.getByTestId('learn-more-readings'));
  expect(readings.getAllByRole('heading', { level: 5 }).map((heading) => heading.textContent)).toEqual(['2.1 Energy availability', '2.4 Hydration']);
  expect(readings.getByText('Source: LR-154 (The Long Road, Part 7)')).toBeTruthy();
  expect(readings.getByText('Source: LR-157 (The Long Road, Part 7)')).toBeTruthy();
  expect(readings.getByRole('heading', { level: 6 }).textContent).toBe('A subheading');
  const lists = readings.getAllByRole('list');
  expect(lists).toHaveLength(1);
  expect(within(lists[0]).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Pale straw urine', 'Replace fluid losses']);
  expect(readings.getByText('Sodium matters.')).toBeTruthy();
});

test('the chart: its heading, the evidence note above it, each supplement as five lines labelled with the column headings, and the source named', async () => {
  serve(INFO);
  await open();
  const chart = within(screen.getByTestId('learn-more-chart'));
  expect(chart.getByRole('heading', { level: 5 }).textContent).toBe(CHART_HEADING);
  const note = chart.getByText('The IOC consensus identified a short list.');
  const firstRow = chart.getAllByTestId('chart-row')[0];
  expect(note.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const rows = chart.getAllByTestId('chart-row');
  expect(rows).toHaveLength(2);
  expect([...rows[0].querySelectorAll('p')].map((line) => line.textContent)).toEqual([
    'Supplement: Creatine monohydrate', 'Evidence: Strong', 'Boxing relevance: High', 'Dosing: 3–5 g/day', 'Practical notes: Take with food',
  ]);
  expect(chart.getByText('Source: LR-160')).toBeTruthy();
});

test('the anti-doping text once, under its heading, with its source', async () => {
  serve(INFO);
  await open();
  const part = within(screen.getByTestId('learn-more-anti-doping'));
  expect(part.getByRole('heading', { level: 5 }).textContent).toBe(ANTI_DOPING_HEADING);
  expect(part.getByText('Inadvertent ingestion is a real risk.')).toBeTruthy();
  expect(part.getByText('Source: LR-160')).toBeTruthy();
  expect(screen.getAllByText('Inadvertent ingestion is a real risk.')).toHaveLength(1);
});

test('the parts come in the plan\'s order: readings, then the chart, then the anti-doping text', async () => {
  serve(INFO);
  const body = await open();
  const order = [...body.querySelectorAll('[data-testid]')].map((node) => node.getAttribute('data-testid')).filter((id) => ['learn-more-readings', 'learn-more-chart', 'learn-more-anti-doping'].includes(id as string));
  expect(order).toEqual(['learn-more-readings', 'learn-more-chart', 'learn-more-anti-doping']);
});

test('each part fails on its own with one line: the chart with its own, the others with "This section isn\'t available right now."; the rest still shows', async () => {
  serve(info({
    supplement_table: { available: false, reason: 'no_current_track' },
    nutrition_readings: { available: false, reason: 'ambiguous_track' },
    evidence_note: { available: false, reason: 'not_found' },
    anti_doping: { available: false, reason: 'ambiguous' },
  }));
  const body = await open();
  expect(within(body).getByText(CHART_UNAVAILABLE_LINE)).toBeTruthy();
  expect(within(body).getAllByText(SECTION_UNAVAILABLE_LINE)).toHaveLength(3);
  expect(body.textContent).not.toMatch(/no_current_track|ambiguous|not_found/);
  expect(within(body).getByText(CHART_HEADING)).toBeTruthy();
  expect(within(body).getByText(ANTI_DOPING_HEADING)).toBeTruthy();
});

test('a part that is malformed is never shown in part: an unknown block kind, a five-column table with a missing cell', async () => {
  serve(info({
    nutrition_readings: { available: true, sections: [{ heading: 'H', source: 'S', blocks: [{ kind: 'text', text: 'ok' }, { kind: 'image', text: 'x' }] }] },
    supplement_table: { ...INFO.supplement_table, rows: [{ supplement: 'Creatine', evidence: 'x', boxing_relevance: 'x', dosing: 'x' }] },
  }));
  const body = await open();
  expect(within(body).queryByText('ok')).toBeNull();
  expect(within(body).queryByText(/Creatine/)).toBeNull();
  expect(within(body).getByText(CHART_UNAVAILABLE_LINE)).toBeTruthy();
});

test('a read that fails says so with a way to try again; trying again loads it', async () => {
  fetchMock.mockImplementationOnce(async () => respond(500, {}));
  render(<AthleteLearnMore />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Learn more' })); });
  expect(await screen.findByText(SECTION_UNAVAILABLE_LINE)).toBeTruthy();
  serve(INFO);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again: Learn more' })); });
  expect(await screen.findByTestId('learn-more-body')).toBeTruthy();
});

test('the chart is accepted ONLY when the route\'s columns equal the five expected headings in order: a reordered or renamed list hides the chart, never labels a cell with the wrong heading', async () => {
  serve(info({ supplement_table: { ...INFO.supplement_table, columns: ['Supplement', 'Evidence', 'Dosing', 'Boxing relevance', 'Practical notes'] } }));
  const view = await open();
  expect(within(view).getByText(CHART_UNAVAILABLE_LINE)).toBeTruthy();
  expect(within(view).queryByText(/Dosing: /)).toBeNull();
  expect(within(view).queryByText(/Creatine/)).toBeNull();
});

test('the fold button names what it controls once open (aria-controls points at an element that exists, in the loading state too) and not before; the loading state is in words', async () => {
  let release: (value: Response) => void = () => undefined;
  fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { release = resolve; }));
  render(<AthleteLearnMore />);
  const button = screen.getByRole('button', { name: 'Learn more' });
  expect(button.getAttribute('aria-controls')).toBeNull();
  await act(async () => { fireEvent.click(button); });
  const controlled = screen.getByRole('button', { name: 'Hide' }).getAttribute('aria-controls');
  expect(controlled).toBeTruthy();
  expect(document.getElementById(controlled as string)).toBeTruthy();
  expect(screen.getByText('Loading…')).toBeTruthy();
  await act(async () => { release(respond(200, INFO)); });
  expect(await screen.findByTestId('learn-more-body')).toBeTruthy();
  expect(document.getElementById(controlled as string)).toBeTruthy();
});

test('it is library text only: no warning, disclaimer, score, ready or athlete number is added to what the library says', async () => {
  serve(info({
    nutrition_readings: { available: true, sections: [{ heading: 'Plain', source: 'S', blocks: [{ kind: 'text', text: 'Plain words.' }] }] },
    evidence_note: { available: true, lines: ['Plain note.'], source: 'LR-160' },
    anti_doping: { available: true, lines: ['Plain anti-doping.'], source: 'LR-160' },
    supplement_table: { available: true, columns: COLUMNS, source: 'LR-160', rows: [{ supplement: 'Plain', evidence: 'Plain', boxing_relevance: 'Plain', dosing: 'Plain', practical_notes: 'Plain' }] },
  }));
  const body = await open();
  expect(body.textContent).not.toMatch(/warning|disclaimer|not medical|consult|score|ready|your weight|for you/i);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
});
