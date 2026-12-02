/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { StrictMode } from 'react';

import { act, cleanup, render, screen, within } from '@testing-library/react';

import SparringIncidentsPanel, { BODY_AREA_WORDS, INCIDENT_TYPE_WORDS } from './SparringIncidentsPanel';

/*
 * The staff panel for sparring hard incidents (P20), read side (BB2-7a). The
 * route decides everything (sparringIncidents.pg.test.ts); this asserts what
 * the SURFACE promises: days lost read in words and never as 0 when unknown,
 * whose days they are, the notes with their sources, and a read that failed or
 * a row it cannot draw is never shown as none.
 */

const NAMES: Record<string, string> = { 'ath-1': 'Rosa Delgado', 'ath-2': 'Marcus Webb' };
const USAB = { key: 'usab_incident_report', text: 'USA Boxing reports: test text.', sources: ['Jason 2026-10-25', 'EXT-USAB-2026'] };
const CRT = { key: 'concussion_information', text: 'Concussion information: test text.', sources: ['EXT-CRT6-2023'] };

function incident(overrides: Record<string, unknown> = {}) {
  return {
    incident_id: '11111111-1111-4111-8111-111111111111',
    exposure_id: 'e1',
    athlete_id: 'ath-1',
    segment_number: 1,
    incident_type: 'H5_etiquette_breach',
    involved: 'athlete',
    body_area: null,
    coach_note: '',
    follow_up_note: '',
    time_loss_from: null,
    fully_available_on: null,
    usab_report_filed_on: null,
    recorded_at: '2026-10-02T18:00:00Z',
    voided_at: null,
    void_reason: null,
    member_side: 'athlete',
    days_lost: { status: 'not_recorded' },
    days_lost_count_for_member: true,
    notes: [],
    ...overrides,
  };
}

let calls: string[];

function serve(incidents: unknown[] | 'fail' | 'throw') {
  calls = [];
  global.fetch = jest.fn(async (url: RequestInfo | URL) => {
    calls.push(String(url));
    if (incidents === 'throw') throw new TypeError('Failed to fetch');
    if (incidents === 'fail') return { ok: false, status: 500, json: async () => ({}) } as Response;
    return { ok: true, status: 200, json: async () => ({ ok: true, today: '2026-10-09', incidents }) } as Response;
  }) as unknown as typeof fetch;
}

async function show(incidents: unknown[] | 'fail' | 'throw') {
  serve(incidents);
  await act(async () => {
    render(<SparringIncidentsPanel athleteId="ath-1" nameOf={(id) => NAMES[id]} />);
  });
}

afterEach(() => {
  jest.restoreAllMocks();
});

test("the type and body-area lists are the server's, in its order", () => {
  const source = readFileSync(path.join(__dirname, '../src/server/pilot/sparringIncidents.ts'), 'utf8');
  const list = (name: string) => [...(source.match(new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const`))?.[1] ?? '')
    .matchAll(/'([a-z0-9_]+)'/gi)].map((m) => m[1]);
  expect(INCIDENT_TYPE_WORDS.map(([key]) => key)).toEqual(list('INCIDENT_TYPES'));
  expect(BODY_AREA_WORDS.map(([key]) => key)).toEqual(list('BODY_AREAS'));
  expect(list('BODY_AREAS')).toHaveLength(20);
});

test('reads the member through the route, and writes nothing', async () => {
  await show([]);
  expect(calls).toEqual([expect.stringContaining('/api/pilot/coach/sparring-incidents?athlete_id=ath-1')]);
  expect(screen.getByText('No hard incident on file for this member.')).toBeTruthy();
  expect(screen.queryAllByRole('button')).toHaveLength(0);
});

test('under StrictMode the list still loads', async () => {
  serve([incident()]);
  await act(async () => {
    render(<StrictMode><SparringIncidentsPanel athleteId="ath-1" nameOf={(id) => NAMES[id]} /></StrictMode>);
  });
  expect(screen.getAllByTestId('spar-incident')).toHaveLength(1);
});

test('days lost read in words: returned with the band, 0, still out, not recorded, voided', async () => {
  await show([
    incident({ incident_id: 'a', days_lost: { status: 'returned', days: 7, ioc_band: '1-7' } }),
    incident({ incident_id: 'b', days_lost: { status: 'returned', days: 0, ioc_band: '0' } }),
    incident({ incident_id: 'c', days_lost: { status: 'still_out', first_day_lost: '2026-10-03', days_so_far: 7 } }),
    incident({ incident_id: 'd' }),
    incident({ incident_id: 'e', voided_at: '2026-10-04T00:00:00Z', void_reason: 'Wrong member', days_lost: { status: 'voided' } }),
  ]);
  expect(screen.getByText('Days lost: 7 (IOC band 1-7 days).')).toBeTruthy();
  expect(screen.getByText('Days lost: 0 (back the same or the next day).')).toBeTruthy();
  expect(screen.getByText(/^Still out: 7 days so far, from /)).toBeTruthy();
  expect(screen.getByText('Days lost: not recorded.')).toBeTruthy();
  expect(screen.getByText('Marked entered in error: Wrong member.')).toBeTruthy();
  // Unknown is never 0.
  const unknown = screen.getAllByTestId('spar-incident')[3].textContent ?? '';
  expect(unknown).not.toMatch(/Days lost: 0/);
});

test('every band in words; out from a day not reached yet; no whose-days line on a voided record', async () => {
  await show([
    incident({ incident_id: 'a', days_lost: { status: 'returned', days: 28, ioc_band: '8-28' } }),
    incident({ incident_id: 'b', days_lost: { status: 'returned', days: 29, ioc_band: 'over_28' } }),
    incident({ incident_id: 'c', days_lost: { status: 'still_out', first_day_lost: '2026-10-10', days_so_far: 0 } }),
    incident({ incident_id: 'd', voided_at: '2026-10-04T00:00:00Z', days_lost: { status: 'voided' } }),
  ]);
  expect(screen.getByText('Days lost: 28 (IOC band 8-28 days).')).toBeTruthy();
  expect(screen.getByText('Days lost: 29 (IOC band over 28 days).')).toBeTruthy();
  expect(screen.getByText(/^Out from .*: no day lost yet\.$/)).toBeTruthy();
  expect(screen.getAllByTestId('spar-incident')[3].textContent).not.toMatch(/These days|count/);
});

test('whose days, and a round seen from the partner side', async () => {
  await show([
    incident({ incident_id: 'a', involved: 'partner', days_lost_count_for_member: false }),
    incident({ incident_id: 'b', involved: 'both', days_lost_count_for_member: false }),
    incident({ incident_id: 'c', athlete_id: 'ath-2', involved: 'partner', member_side: 'partner' }),
    incident({ incident_id: 'd', athlete_id: null, involved: 'partner', member_side: 'partner' }),
  ]);
  const [own, both, asPartner, deleted] = screen.getAllByTestId('spar-incident');
  expect(own.textContent).toContain("These days are the partner's.");
  expect(both.textContent).toContain('Both were involved: these days are not counted against one person.');
  expect(asPartner.textContent).toContain("As the partner, in Marcus Webb's segment.");
  expect(asPartner.textContent).toContain("These days count toward this member's days lost.");
  expect(asPartner.textContent).toContain('Involved: the partner');
  expect(deleted.textContent).toContain("As the partner, in another member's segment.");
});

test('notes with their sources and a filed report date; none on a voided record', async () => {
  await show([
    incident({ incident_id: 'a', incident_type: 'H3_stopped_head_or_suspected_concussion', notes: [USAB, CRT] }),
    incident({ incident_id: 'b', incident_type: 'H2_knockdown_or_count', notes: [USAB], usab_report_filed_on: '2026-10-03' }),
    incident({ incident_id: 'c', incident_type: 'H4_first_aid_injury', notes: [USAB], voided_at: '2026-10-04T00:00:00Z', days_lost: { status: 'voided' } }),
  ]);
  const [h3, h2, voided] = screen.getAllByTestId('spar-incident');
  expect(within(h3).getByTestId('spar-note-usab_incident_report').textContent).toContain('Sources: Jason 2026-10-25; EXT-USAB-2026');
  expect(within(h3).getByTestId('spar-note-concussion_information').textContent).toContain('Concussion information: test text.');
  expect(within(h3).queryByText(/^Report filed /)).toBeNull();
  expect(within(h2).getByText(/^Report filed /)).toBeTruthy();
  expect(within(voided).queryByTestId('spar-note-usab_incident_report')).toBeNull();
});

test('a failed read is never "none on file"; a row the screen cannot show is counted', async () => {
  await show('fail');
  expect(screen.getByRole('alert').textContent).toContain('Not read');
  expect(screen.queryByText('No hard incident on file for this member.')).toBeNull();
  cleanup();
  await show('throw');
  expect(screen.getByRole('alert').textContent).toContain('Nothing is shown as none because of it.');
  expect(screen.queryByText('No hard incident on file for this member.')).toBeNull();
  cleanup();
  await show([{ incident_id: 'broken' }]);
  expect(screen.getByTestId('spar-incidents-hidden').textContent).toContain('1 incident record could not be shown.');
  expect(screen.queryAllByText('No hard incident on file for this member.')).toHaveLength(0);
});

test('a malformed note or days-lost reading is counted, never drawn', async () => {
  await show([
    incident({ incident_id: 'a', notes: [{ ...USAB, sources: 'EXT-USAB-2026' }] }),
    incident({ incident_id: 'b', days_lost: { status: 'returned' } }),
    incident({ incident_id: 'c' }),
  ]);
  expect(screen.getAllByTestId('spar-incident')).toHaveLength(1);
  expect(screen.getByTestId('spar-incidents-hidden').textContent).toContain('2 incident records could not be shown.');
});
