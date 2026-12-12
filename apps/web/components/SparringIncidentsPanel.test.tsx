/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { StrictMode } from 'react';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import SparringIncidentsPanel, { BODY_AREA_WORDS, INCIDENT_TYPE_WORDS, type IncidentSegment } from './SparringIncidentsPanel';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

/*
 * The staff panel for sparring hard incidents (P20, BB2-7). The route decides
 * everything (sparringIncidents.pg.test.ts); this asserts what the SURFACE
 * promises: days lost read in words and never as 0 when unknown, whose days
 * they are, the notes with the one report tap, each form sends what it was
 * given, one write at a time, and a coach is not offered the void.
 */

const SEGMENTS: IncidentSegment[] = [
  { exposure_id: 'e1', sparring_day: '2026-10-02', segment_number: 1 },
  { exposure_id: 'e2', sparring_day: '2026-10-02', segment_number: 2 },
];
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

let calls: Array<{ url: string; method: string; body?: Record<string, unknown> }>;

function serve(incidents: unknown[] | 'fail', post: { status?: number; error?: string; hold?: boolean; answer?: unknown; stall?: boolean } = {}) {
  calls = [];
  global.fetch = jest.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (String(url).includes('/api/pilot/coach/app-notes')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, event: { seen_at: '2026-10-02T19:00:00.000000Z' } }) } as Response);
    }
    if (method === 'POST') {
      if (post.hold) return new Promise<Response>(() => {});
      const status = post.status ?? 200;
      if (post.stall) return Promise.resolve({ ok: true, status, json: () => new Promise(() => {}) } as unknown as Response);
      return Promise.resolve({ ok: status < 300, status, json: async () => (status < 300 ? post.answer ?? { ok: true } : { error: post.error }) } as Response);
    }
    if (incidents === 'fail') return Promise.resolve({ ok: false, status: 500, json: async () => ({}) } as Response);
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, today: '2026-10-09', incidents }) } as Response);
  }) as unknown as typeof fetch;
}

async function show(incidents: unknown[] | 'fail', post?: Parameters<typeof serve>[1], onBusy?: (busy: boolean) => void) {
  serve(incidents, post);
  await act(async () => {
    render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} onBusy={onBusy} />);
  });
}

const posts = () => calls.filter((c) => c.method === 'POST').map((c) => c.body);

afterEach(() => {
  clearRoleSession();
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

test('reads the member through the route', async () => {
  await show([]);
  expect(calls[0].url).toContain('/api/pilot/coach/sparring-incidents?athlete_id=ath-1');
  expect(screen.getByText('No hard incident on file for this member.')).toBeTruthy();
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

test('notes with their sources; the report tap until a date is on file; none on a voided record', async () => {
  await show([
    incident({ incident_id: 'a', incident_type: 'H3_stopped_head_or_suspected_concussion', notes: [USAB, CRT] }),
    incident({ incident_id: 'b', incident_type: 'H2_knockdown_or_count', notes: [USAB], usab_report_filed_on: '2026-10-03' }),
    incident({ incident_id: 'c', incident_type: 'H4_first_aid_injury', notes: [USAB], voided_at: '2026-10-04T00:00:00Z', days_lost: { status: 'voided' } }),
  ]);
  const [h3, h2, voided] = screen.getAllByTestId('spar-incident');
  expect(within(h3).getByTestId('spar-note-usab_incident_report').textContent).toContain('Sources: Jason 2026-10-25; EXT-USAB-2026');
  expect(within(h3).getByTestId('spar-note-concussion_information').textContent).toContain('Concussion information: test text.');
  expect(within(h2).queryByRole('button', { name: 'Report filed today' })).toBeNull();
  expect(within(h2).getByText(/^Report filed /)).toBeTruthy();
  expect(within(voided).queryByTestId('spar-note-usab_incident_report')).toBeNull();
  await act(async () => {
    fireEvent.click(within(h3).getByRole('button', { name: 'Report filed today' }));
  });
  expect(posts()).toEqual([{ action: 'usab_report', incident_id: 'a' }]);
});

describe('P14 showings on the record answer (BB2-13)', () => {
  const H3 = incident({ incident_id: 'a', exposure_id: 'e1', incident_type: 'H3_stopped_head_or_suspected_concussion', notes: [USAB, CRT] });
  const EVENT = '33333333-3333-4333-8333-333333333333';
  const recordIt = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
    fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'e1' } });
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'H3_stopped_head_or_suspected_concussion' } });
    fireEvent.change(screen.getByLabelText('Who was involved'), { target: { value: 'partner' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save incident' })); });
  };

  test("the answer's badge or full note, the seen tap, and the report tap still offered on a badge", async () => {
    await show([H3], { status: 201, answer: { ok: true, incident: { ...H3, notes: [
      { ...USAB, athlete_id: 'ath-2', display: 'badge', event_id: EVENT },
      { ...CRT, athlete_id: 'ath-2', display: 'full', event_id: null },
    ] } } });
    await recordIt();
    const row = screen.getByTestId('spar-incident');
    const report = within(row).getByTestId('spar-note-usab_incident_report');
    expect(report.textContent).not.toContain('USA Boxing reports: test text.');
    expect(report.textContent).toContain('About Marcus Webb.');
    expect(within(report).getByRole('button', { name: 'Report filed today' })).toBeTruthy();
    fireEvent.click(within(report).getByRole('button', { name: 'Read the note' }));
    expect(report.textContent).toContain('USA Boxing reports: test text.');
    const crt = within(row).getByTestId('spar-note-concussion_information');
    expect(crt.textContent).toContain('Concussion information: test text.');
    expect(crt.textContent).toContain('This showing was not recorded, so it cannot be marked seen.');
    expect(within(crt).queryByRole('button', { name: 'Seen' })).toBeNull();
    await act(async () => { fireEvent.click(within(report).getByRole('button', { name: 'Seen' })); });
    const seen = calls.filter((c) => c.url.includes('/api/pilot/coach/app-notes'));
    expect(seen.map((c) => c.body)).toEqual([{ event_id: EVENT }]);
    expect(report.textContent).toContain('Seen October 2, 2026 at 3:00 PM.');
  });

  test('an answer whose notes carry no showing draws them as the list does: full, no tap', async () => {
    await show([H3], { status: 201, answer: { ok: true, incident: H3 } });
    await recordIt();
    for (const note of within(screen.getByTestId('spar-incident')).getAllByTestId(/^spar-note-/)) {
      expect(within(note).queryByRole('button', { name: /Seen|Read the note/ })).toBeNull();
      expect(note.textContent).not.toMatch(/not recorded, so it cannot be marked seen/);
    }
    expect(screen.getByTestId('spar-note-concussion_information').textContent).toContain('Concussion information: test text.');
  });

  test('a save whose answer body never arrives holds nothing: saved, controls free, the page told', async () => {
    const busy: boolean[] = [];
    await show([], { status: 201, stall: true }, (b) => busy.push(b));
    await recordIt();
    expect(screen.getByRole('status').textContent).toBe('Incident saved.');
    expect((screen.getByRole('button', { name: 'Record a hard incident' }) as HTMLButtonElement).disabled).toBe(false);
    expect(busy[busy.length - 1]).toBe(false);
  });

  test('a showing attaches only to its own incident', async () => {
    const H2 = incident({ incident_id: 'b', exposure_id: 'e2', incident_type: 'H2_knockdown_or_count', notes: [USAB] });
    await show([H3, H2], { status: 201, answer: { ok: true, incident: { ...H3, notes: [
      { ...USAB, athlete_id: 'ath-1', display: 'badge', event_id: EVENT },
    ] } } });
    await recordIt();
    const [a, b] = screen.getAllByTestId('spar-incident');
    expect(within(a).getByTestId('spar-note-usab_incident_report').getAttribute('data-display')).toBe('badge');
    const other = within(b).getByTestId('spar-note-usab_incident_report');
    expect(other.textContent).toContain('USA Boxing reports: test text.');
    expect(within(other).queryByRole('button', { name: /Seen|Read the note/ })).toBeNull();
  });

  test.each(['athlete', 'both'])("an '%s' incident's note, about the member on screen, names no one", async (involved) => {
    await show([{ ...H3, involved }], { status: 201, answer: { ok: true, incident: { ...H3, involved, notes: [
      { ...USAB, athlete_id: 'ath-1', display: 'full', event_id: EVENT },
    ] } } });
    await recordIt();
    const note = screen.getByTestId('spar-note-usab_incident_report');
    expect(note.textContent).toContain('USA Boxing reports: test text.');
    expect(note.textContent).not.toContain('About');
  });

  test('every text element in a note card wears a type class', async () => {
    await show([H3], { status: 201, answer: { ok: true, incident: { ...H3, notes: [
      { ...USAB, athlete_id: 'ath-2', display: 'badge', event_id: EVENT }, { ...CRT, athlete_id: 'ath-2', display: 'full', event_id: null },
    ] } } });
    await recordIt();
    const untyped = screen.getAllByTestId(/^spar-note-/).flatMap((card) => [...card.querySelectorAll('*')]
      .filter((el) => el.tagName !== 'BUTTON' && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()))
      .filter((el) => !['t-body', 't-label', 't-eyebrow'].some((name) => el.classList.contains(name))));
    expect(untyped.map((el) => el.outerHTML)).toEqual([]);
  });
});

test('record sends what was chosen, and the list is read again', async () => {
  await show([]);
  fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
  fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'e2' } });
  fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'H2_knockdown_or_count' } });
  fireEvent.change(screen.getByLabelText('Who was involved'), { target: { value: 'partner' } });
  fireEvent.change(screen.getByLabelText('Body area (optional)'), { target: { value: 'head' } });
  fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: ' Dropped in round 2. ' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
  });
  expect(posts()).toEqual([{
    action: 'record', exposure_id: 'e2', incident_type: 'H2_knockdown_or_count', involved: 'partner', body_area: 'head',
    coach_note: 'Dropped in round 2.',
  }]);
  expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
  expect(screen.getByRole('status').textContent).toBe('Incident saved.');
});

test('record without a body area or note leaves them out; a missing choice sends nothing', async () => {
  await show([]);
  fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
  fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'e1' } });
  fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'H1_harder_than_agreed' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
  });
  expect(posts()).toEqual([]);
  expect(screen.getByRole('alert').textContent).toContain('Save needs all three.');
  fireEvent.change(screen.getByLabelText('Who was involved'), { target: { value: 'both' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
  });
  expect(posts()).toEqual([{ action: 'record', exposure_id: 'e1', incident_type: 'H1_harder_than_agreed', involved: 'both' }]);
});

test('one write at a time: a second tap while saving sends nothing, and the page is told', async () => {
  const busy: boolean[] = [];
  await show([], { hold: true }, (b) => busy.push(b));
  fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
  fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'e1' } });
  fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'H6_gear_failure' } });
  fireEvent.change(screen.getByLabelText('Who was involved'), { target: { value: 'athlete' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
  });
  const saving = screen.getByRole('button', { name: 'Saving…' });
  expect((saving.closest('fieldset') as HTMLFieldSetElement).disabled).toBe(true);
  await act(async () => {
    fireEvent.click(saving);
  });
  expect(posts()).toHaveLength(1);
  expect(busy).toContain(true);
});

test('follow-up sends only what was entered; nothing entered sends nothing', async () => {
  await show([incident()]);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save follow-up' }));
  });
  expect(posts()).toEqual([]);
  expect(screen.getByRole('alert').textContent).toContain('Enter a date or a follow-up note first.');
  fireEvent.change(screen.getByLabelText('First day unable to train'), { target: { value: '2026-10-03' } });
  fireEvent.change(screen.getByLabelText('Back to full training on'), { target: { value: '2026-10-10' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save follow-up' }));
  });
  expect(posts()).toEqual([{
    action: 'follow_up', incident_id: incident().incident_id, time_loss_from: '2026-10-03', fully_available_on: '2026-10-10',
  }]);
});

test('a fact on file is not offered again', async () => {
  await show([incident({ time_loss_from: '2026-10-03', days_lost: { status: 'still_out', first_day_lost: '2026-10-03', days_so_far: 7 } }),
    incident({ incident_id: 'b', time_loss_from: '2026-10-03', fully_available_on: '2026-10-10', follow_up_note: 'Back.',
      days_lost: { status: 'returned', days: 7, ioc_band: '1-7' } })]);
  const [out, back] = screen.getAllByTestId('spar-incident');
  expect(within(out).queryByLabelText('First day unable to train')).toBeNull();
  expect(within(out).getByLabelText('Back to full training on')).toBeTruthy();
  expect(within(back).queryByRole('button', { name: 'Save follow-up' })).toBeNull();
  expect(within(back).getByText('Follow-up: Back.')).toBeTruthy();
});

test('a coach is not offered the void; a gym admin voids with a reason', async () => {
  createPersistentRoleSession('coach');
  await show([incident()]);
  expect(screen.queryByRole('button', { name: 'Mark entered in error' })).toBeNull();
  cleanup();
  clearRoleSession();
  createPersistentRoleSession('admin');
  await show([incident()]);
  const row = screen.getByTestId('spar-incident');
  await act(async () => {
    fireEvent.click(within(row).getByRole('button', { name: 'Mark entered in error' }));
  });
  expect(posts()).toEqual([]);
  fireEvent.change(within(row).getByLabelText('Entered in error? Say why (gym admin only)'), { target: { value: 'Wrong member' } });
  await act(async () => {
    fireEvent.click(within(row).getByRole('button', { name: 'Mark entered in error' }));
  });
  expect(posts()).toEqual([{ action: 'void', incident_id: incident().incident_id, reason: 'Wrong member' }]);
});

test("a refused write shows the server's words, is not reported as saved, and the list is read again", async () => {
  await show([incident()], { status: 409, error: 'SPARRING_INCIDENT_SET_ONCE: time_loss_from is already on file' });
  fireEvent.change(screen.getByLabelText('Follow-up note'), { target: { value: 'Seen by the doctor.' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save follow-up' }));
  });
  expect(screen.getByRole('alert').textContent).toContain('Not saved');
  expect(screen.queryByRole('status')).toBeNull();
  expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
});

test('a failed read is never "none on file"; a row the screen cannot show is counted', async () => {
  await show('fail');
  expect(screen.getByRole('alert').textContent).toContain('Not read');
  expect(screen.queryByText('No hard incident on file for this member.')).toBeNull();
  cleanup();
  await show([{ incident_id: 'broken' }]);
  expect(screen.getByTestId('spar-incidents-hidden').textContent).toContain('1 incident record could not be shown.');
  expect(screen.queryAllByText('No hard incident on file for this member.')).toHaveLength(0);
});

describe('review A: state and integrity', () => {
  /** GETs answer from `reads` in turn (the last repeats); a read may be a promise the test settles. */
  function serveSeq(reads: Array<unknown[] | Promise<unknown[]>>, post: 'ok' | 'reject' | number = 'ok') {
    calls = [];
    let n = 0;
    global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url: String(url), method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (method === 'POST') {
        if (post === 'reject') throw new TypeError('Failed to fetch');
        const status = post === 'ok' ? 200 : post;
        return { ok: status < 300, status, json: async () => (status < 300 ? { ok: true } : { error: 'already on file' }) } as Response;
      }
      const incidents = await reads[Math.min(n++, reads.length - 1)];
      return { ok: true, status: 200, json: async () => ({ ok: true, today: '2026-10-09', incidents }) } as Response;
    }) as unknown as typeof fetch;
  }

  async function recordOn(exposure = 'e1') {
    fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
    fireEvent.change(screen.getByLabelText('Segment'), { target: { value: exposure } });
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'H6_gear_failure' } });
    fireEvent.change(screen.getByLabelText('Who was involved'), { target: { value: 'athlete' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
  }

  test('under StrictMode the list loads and a write lets go of the athlete pick', async () => {
    const busy: boolean[] = [];
    // StrictMode runs the read effect twice: the list is empty until the record is saved.
    serveSeq([[], [], [incident()]]);
    await act(async () => {
      render(<StrictMode><SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]}
        onBusy={(b) => busy.push(b)} /></StrictMode>);
    });
    expect(screen.getByText('No hard incident on file for this member.')).toBeTruthy();
    await recordOn();
    expect(screen.getAllByTestId('spar-incident')).toHaveLength(1);
    expect(busy.at(-1)).toBe(false);
  });

  test('a field another member of staff has since filled is not sent again', async () => {
    serveSeq([[incident()], [incident({ follow_up_note: 'Seen by the doctor.' })]], 409);
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    fireEvent.change(screen.getByLabelText('First day unable to train'), { target: { value: '2026-10-03' } });
    fireEvent.change(screen.getByLabelText('Follow-up note'), { target: { value: 'Mine.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save follow-up' }));
    });
    expect(screen.queryByLabelText('Follow-up note')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save follow-up' }));
    });
    expect(posts()[1]).toEqual({ action: 'follow_up', incident_id: incident().incident_id, time_loss_from: '2026-10-03' });
  });

  test('a slow first read cannot paint over the read after a write', async () => {
    let settleFirst: (rows: unknown[]) => void = () => {};
    serveSeq([new Promise<unknown[]>((resolve) => { settleFirst = resolve; }), [incident()]]);
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    await recordOn();
    expect(screen.getAllByTestId('spar-incident')).toHaveLength(1);
    await act(async () => {
      settleFirst([]);
    });
    expect(screen.getAllByTestId('spar-incident')).toHaveLength(1);
    expect(screen.queryByText('No hard incident on file for this member.')).toBeNull();
  });

  test('a segment the list no longer shows is not sent', async () => {
    serveSeq([[]]);
    const { rerender } = render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
    fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'e2' } });
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'H6_gear_failure' } });
    fireEvent.change(screen.getByLabelText('Who was involved'), { target: { value: 'athlete' } });
    rerender(<SparringIncidentsPanel athleteId="ath-1" segments={[SEGMENTS[0]]} nameOf={(id) => NAMES[id]} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    expect(posts()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('Save needs all three.');
  });

  // HALFSAVE-1, 5B-F4: an unknown save keeps what was typed until the list shows it saved.
  test('no answer: not called unsaved, the list is read again, and the form stays when the list does not show it', async () => {
    serveSeq([[], [incident()]], 'reject');
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    await recordOn();
    expect(screen.getByRole('alert').textContent).toContain('Check what the screen shows before trying again.');
    expect(screen.getByRole('button', { name: 'Save incident' })).toBeTruthy();
    expect(screen.getAllByTestId('spar-incident')).toHaveLength(1);
  });

  const SAVED_ID = '22222222-2222-4222-8222-222222222222';
  const thisRecord = (overrides: Record<string, unknown> = {}) =>
    incident({ incident_id: SAVED_ID, incident_type: 'H6_gear_failure', involved: 'athlete', exposure_id: 'e1', ...overrides });

  test('an unknown save keeps the typed text', async () => {
    serveSeq([[]], 504);
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
    fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'e2' } });
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'H2_knockdown_or_count' } });
    fireEvent.change(screen.getByLabelText('Who was involved'), { target: { value: 'partner' } });
    fireEvent.change(screen.getByLabelText('Body area (optional)'), { target: { value: 'head' } });
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Dropped in round 2.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    expect(screen.getByRole('alert').textContent).toContain('Not known if saved');
    expect((screen.getByLabelText('Segment') as HTMLSelectElement).value).toBe('e2');
    expect((screen.getByLabelText('What happened') as HTMLSelectElement).value).toBe('H2_knockdown_or_count');
    expect((screen.getByLabelText('Who was involved') as HTMLSelectElement).value).toBe('partner');
    expect((screen.getByLabelText('Body area (optional)') as HTMLSelectElement).value).toBe('head');
    expect((screen.getByLabelText('Note (optional)') as HTMLTextAreaElement).value).toBe('Dropped in round 2.');
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('an unknown save the re-read shows closes the form as saved', async () => {
    serveSeq([[], [thisRecord()]], 'reject');
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    await recordOn();
    expect(screen.queryByRole('button', { name: 'Save incident' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Incident saved.');
    expect(posts()).toHaveLength(1);
  });

  test('a second Save after an unknown save the re-read shows sends nothing', async () => {
    // Read on load, read after the lost save (not there yet), read before the second Save (there).
    serveSeq([[], [], [thisRecord()]], 'reject');
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    await recordOn();
    expect(screen.getByRole('button', { name: 'Save incident' })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    expect(posts()).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Save incident' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Incident saved.');
  });

  // Codex on #2635 (P2), carried in PR b: a list that does not show it yet is not proof the first
  // save failed (it may still be running), so Save never sends it again by itself.
  test('a second Save when the list still does not show it sends nothing and stays not known', async () => {
    serveSeq([[]], 'reject');
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    await recordOn();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    expect(posts()).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(3);
    expect(screen.getByRole('alert').textContent).toContain('Not known if saved');
    expect(screen.getByRole('button', { name: 'Save incident' })).toBeTruthy();
  });

  test('"Save again anyway" is the coach\'s own choice, and sends it once', async () => {
    serveSeq([[]], 'reject');
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    expect(screen.queryByRole('button', { name: 'Save again anyway' })).toBeNull();
    await recordOn();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save again anyway' }));
    });
    expect(posts()).toHaveLength(2);
    expect(posts()[1]).toEqual(posts()[0]);
  });

  test('a saved "Save again anyway" closes the form and takes the button away', async () => {
    let post = 0;
    calls = [];
    global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url: String(url), method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (method === 'POST') {
        if (post++ === 0) throw new TypeError('Failed to fetch');
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, today: '2026-10-09', incidents: [] }) } as Response;
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    await recordOn();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save again anyway' }));
    });
    expect(posts()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Save incident' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save again anyway' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Incident saved.');
  });

  // Codex on #2635 (P2), carried in PR b: with no list read before the save, an older matching
  // incident is not proof this one saved.
  test('with no list read before the save, an older matching incident is not taken for it', async () => {
    let gets = 0;
    calls = [];
    global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url: String(url), method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (method === 'POST') throw new TypeError('Failed to fetch');
      if (gets++ === 0) return { ok: false, status: 500, json: async () => ({}) } as Response;
      return { ok: true, status: 200, json: async () => ({ ok: true, today: '2026-10-09', incidents: [thisRecord()] }) } as Response;
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    await recordOn();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getAllByRole('alert').map((a) => a.textContent).join(' ')).toContain('Not known if saved');
    expect(screen.getByRole('button', { name: 'Save incident' })).toBeTruthy();
  });

  test('a second Save whose list read fails sends nothing and stays not known', async () => {
    // Read on load, then every later read fails: the lost save may have saved, so it is not sent again.
    calls = [];
    let gets = 0;
    global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url: String(url), method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (method === 'POST') throw new TypeError('Failed to fetch');
      if (gets++ === 0) return { ok: true, status: 200, json: async () => ({ ok: true, today: '2026-10-09', incidents: [] }) } as Response;
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    await recordOn();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    expect(posts()).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Save incident' })).toBeTruthy();
    expect(screen.getAllByRole('alert').map((a) => a.textContent).join(' ')).toContain('Not known if saved');
  });

  test('a form changed after an unknown save whose earlier save is on the list sends nothing', async () => {
    serveSeq([[], [], [thisRecord()]], 'reject');
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    await recordOn();
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Strap snapped.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    expect(posts()).toHaveLength(1);
    expect((screen.getByLabelText('Note (optional)') as HTMLTextAreaElement).value).toBe('Strap snapped.');
    expect(screen.getByRole('status').textContent).toBe('The earlier save is on the list. Save again only to record a second incident.');
    expect(screen.queryByRole('alert')).toBeNull();
    // A deliberate Save after it records the changed one.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    expect(posts()).toHaveLength(2);
    expect(posts()[1]).toMatchObject({ coach_note: 'Strap snapped.' });
  });

  test('a form changed after an unknown save that the list does not show is not sent by Save either', async () => {
    serveSeq([[]], 'reject');
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    await recordOn();
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Strap snapped.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    expect(posts()).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('Not known if saved');
    // Sending the changed one is the coach's own choice.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save again anyway' }));
    });
    expect(posts()).toHaveLength(2);
    expect(posts()[1]).toMatchObject({ coach_note: 'Strap snapped.' });
  });

  test('Cancel after an unknown save clears the form and what was pending', async () => {
    serveSeq([[]], 'reject');
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    await recordOn();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Save incident' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
    expect((screen.getByLabelText('What happened') as HTMLSelectElement).value).toBe('');
  });

  test('the same incident already on the list before the save is not taken for it', async () => {
    serveSeq([[thisRecord()]], 'reject');
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    await recordOn();
    expect(screen.getByRole('button', { name: 'Save incident' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Check what the screen shows before trying again.');
    expect(screen.queryByRole('status')).toBeNull();
  });

  test.each([
    ['a gym admin', 'admin', 'partner', true, "These days count toward this member's days lost."],
    ['a gym admin', 'admin', 'both', false, 'Both were involved: these days are not counted against one person.'],
    ['a coach', 'coach', 'partner', true, "These days count toward this member's days lost."],
  ] as const)(
    "%s, on a deleted athlete's round where the partner was hurt (%s), is offered the follow-up and the report tap, never the void",
    async (_who, role, involved, counts, whose) => {
      createPersistentRoleSession(role);
      const id = '22222222-2222-4222-8222-222222222222';
      await show([incident({
        incident_id: id, athlete_id: null, member_side: 'partner', involved, days_lost_count_for_member: counts,
        incident_type: 'H2_knockdown_or_count', notes: [USAB],
      })]);
      const row = screen.getByTestId('spar-incident');
      expect(row.textContent).toContain(
        "That segment's athlete was deleted. Its follow-up can still be recorded here; it can no longer be marked entered in error.",
      );
      expect(row.textContent).toContain(whose);
      expect(row.textContent).not.toContain("the partner's follow-up");
      expect(within(row).queryByRole('button', { name: 'Mark entered in error' })).toBeNull();
      expect(within(row).queryByLabelText(/Entered in error\?/)).toBeNull();
      await act(async () => {
        fireEvent.click(within(row).getByRole('button', { name: 'Report filed today' }));
      });
      fireEvent.change(screen.getByLabelText('Follow-up note'), { target: { value: 'Checked in.' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Save follow-up' }));
      });
      expect(posts()).toEqual([
        { action: 'usab_report', incident_id: id },
        { action: 'follow_up', incident_id: id, follow_up_note: 'Checked in.' },
      ]);
    },
  );

  test('a voided record offers nothing to a gym admin, a deleted athlete\'s round included, and has no deleted line', async () => {
    createPersistentRoleSession('admin');
    const voided = { voided_at: '2026-10-04T00:00:00Z', void_reason: 'Wrong member', days_lost: { status: 'voided' }, notes: [USAB] };
    await show([
      incident({ incident_id: 'a', ...voided, incident_type: 'H2_knockdown_or_count' }),
      incident({ incident_id: 'b', ...voided, incident_type: 'H2_knockdown_or_count', athlete_id: null, member_side: 'partner', involved: 'partner' }),
    ]);
    const rows = screen.getAllByTestId('spar-incident');
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(within(row).queryAllByRole('button')).toHaveLength(0);
      expect(within(row).queryAllByRole('textbox')).toHaveLength(0);
      expect(row.textContent).not.toContain('was deleted');
    }
  });

  // The list sends a partner-side row only when the partner was hurt; this guards the panel if one ever came.
  test("a deleted athlete's round where only that athlete was hurt is read, and nothing is offered to change it", async () => {
    createPersistentRoleSession('admin');
    await show([incident({ athlete_id: null, member_side: 'partner', involved: 'athlete', incident_type: 'H2_knockdown_or_count', notes: [USAB] })]);
    const row = screen.getByTestId('spar-incident');
    expect(row.textContent).toContain("That segment's athlete was deleted: this record can be read, not changed.");
    expect(within(row).getByTestId('spar-note-usab_incident_report')).toBeTruthy();
    expect(within(row).queryAllByRole('button')).toHaveLength(0);
  });

  test("a partner-side round whose athlete is on file still offers the void to a gym admin, with no deleted line", async () => {
    createPersistentRoleSession('admin');
    await show([incident({ athlete_id: 'ath-2', member_side: 'partner', involved: 'partner' })]);
    const row = screen.getByTestId('spar-incident');
    expect(within(row).getByRole('button', { name: 'Mark entered in error' })).toBeTruthy();
    expect(row.textContent).not.toContain('was deleted');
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
});

describe('review B: words, outcomes and who is offered what', () => {
  test('a 5xx or no answer is "not known if saved", never "not saved", and the record form keeps what was typed', async () => {
    await show([], { status: 504 });
    fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
    fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'e1' } });
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'H2_knockdown_or_count' } });
    fireEvent.change(screen.getByLabelText('Who was involved'), { target: { value: 'athlete' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Not known if saved');
    expect(alert.textContent).not.toContain('Not saved');
    expect((screen.getByLabelText('What happened') as HTMLSelectElement).value).toBe('H2_knockdown_or_count');
    // A known refusal after it is "Not saved" again.
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: '' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    expect(screen.getByRole('alert').textContent).toContain('Not saved');
    expect(screen.getByRole('alert').textContent).not.toContain('Not known');
  });

  test('a read that throws is "not read", never "none on file"', async () => {
    calls = [];
    global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={SEGMENTS} nameOf={(id) => NAMES[id]} />);
    });
    expect(screen.getByRole('alert').textContent).toContain('Nothing is shown as none because of it.');
    expect(screen.queryByText('No hard incident on file for this member.')).toBeNull();
  });

  test.each([['no session', null], ['an athlete', 'athlete'], ['a parent', 'parent']])(
    'void is not offered to %s', async (_who, role) => {
      if (role) createPersistentRoleSession(role as 'athlete' | 'parent');
      await show([incident()]);
      expect(screen.queryByRole('button', { name: 'Mark entered in error' })).toBeNull();
    },
  );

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

  test('the multiple-regions hint is on the form', async () => {
    await show([]);
    fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
    expect(screen.getByText('Multiple regions is one injury that crosses regions. Separate injuries are separate records.')).toBeTruthy();
  });

  test("a filed report date shows in place of the tap, also on a deleted athlete's round", async () => {
    await show([incident({ athlete_id: null, member_side: 'partner', involved: 'partner', notes: [USAB], usab_report_filed_on: '2026-10-03' })]);
    expect(screen.getByText(/^Report filed /)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Report filed today' })).toBeNull();
  });

  test('the report tap waits while another write is out', async () => {
    await show([incident({ incident_type: 'H2_knockdown_or_count', notes: [USAB] })], { hold: true });
    fireEvent.change(screen.getByLabelText('Follow-up note'), { target: { value: 'Checked in.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save follow-up' }));
    });
    expect((screen.getByRole('button', { name: 'Report filed today' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('SPARREC-1: the sparring day on each incident, and a segment older than the list', () => {
  test('5B-F7: each incident names the day sparred, so two segment-1 incidents on different days differ', async () => {
    await show([
      incident({ incident_id: 'a', sparring_day: '2026-10-02' }),
      incident({ incident_id: 'b', sparring_day: '2026-09-18' }),
      // An older server that sends no day keeps the words it had.
      incident({ incident_id: 'c' }),
    ]);
    const [a, b, c] = screen.getAllByTestId('spar-incident').map((row) => row.querySelector('p')?.textContent ?? '');
    expect(a).toMatch(/^Etiquette breach · sparred .*2.* · segment 1 · recorded /);
    expect(a).not.toBe(b);
    expect(b).toContain('sparred');
    expect(c).toMatch(/^Etiquette breach · segment 1 · recorded /);
  });

  /** The incident read as serve() answers it, and the sparring list's day read for the athlete. */
  function serveWithDays(days: Record<string, unknown[] | 'fail'>, truncated = false) {
    serve([]);
    const inner = global.fetch as jest.Mock;
    global.fetch = jest.fn((url: RequestInfo | URL, init?: RequestInit) => {
      const text = String(url);
      if (text.includes('/api/pilot/coach/sparring-exposure?')) {
        calls.push({ url: text, method: 'GET' });
        const day = new URL(text, 'http://x').searchParams.get('day') ?? '';
        const entries = days[day] ?? [];
        if (entries === 'fail') return Promise.resolve({ ok: false, status: 500, json: async () => ({}) } as Response);
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ day, entries, entries_truncated: truncated }) } as Response);
      }
      return inner(url, init);
    }) as unknown as typeof fetch;
  }

  async function open(segments: IncidentSegment[] | null, segmentsCutOff = false) {
    await act(async () => {
      render(<SparringIncidentsPanel athleteId="ath-1" segments={segments} segmentsCutOff={segmentsCutOff} nameOf={(id) => NAMES[id]} />);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
  }

  test('5B-F2: the page list is cut off: the panel says so, not "widen the window", and a picked day reaches an older segment', async () => {
    serveWithDays({ '2026-03-02': [
      { exposure_id: 'old-1', sparring_day: '2026-03-02', segment_number: 1, voided_at: null },
      { exposure_id: 'old-void', sparring_day: '2026-03-02', segment_number: 2, voided_at: '2026-03-03T00:00:00Z' },
    ] });
    await open(SEGMENTS, true);
    expect(screen.queryByText(/Widen the window/)).toBeNull();
    expect(screen.getByText('This list stops at the latest segments. For an older one, pick its day below.')).toBeTruthy();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Or a segment from another day'), { target: { value: '2026-03-02' } });
    });
    const dayRead = calls.find((c) => c.url.includes('/api/pilot/coach/sparring-exposure?'));
    expect(dayRead?.url).toContain('athlete_id=ath-1&day=2026-03-02');
    // That day's segments replace the list's; a voided one is not offered.
    const options = [...(screen.getByLabelText('Segment') as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toEqual(['', 'old-1']);
    fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'old-1' } });
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'H4_first_aid_injury' } });
    fireEvent.change(screen.getByLabelText('Who was involved'), { target: { value: 'athlete' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    expect(posts()).toEqual([{ action: 'record', exposure_id: 'old-1', incident_type: 'H4_first_aid_injury', involved: 'athlete' }]);
  });

  test('5B-F2: a segment of the list is not sent once another day is picked; clearing the day brings the list back', async () => {
    serveWithDays({ '2026-03-02': [] });
    await open(SEGMENTS);
    fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'e1' } });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Or a segment from another day'), { target: { value: '2026-03-02' } });
    });
    expect(screen.getByText('No segment on that day.')).toBeTruthy();
    expect((screen.getByLabelText('Segment') as HTMLSelectElement).value).toBe('');
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'H4_first_aid_injury' } });
    fireEvent.change(screen.getByLabelText('Who was involved'), { target: { value: 'athlete' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    expect(posts()).toEqual([]);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Or a segment from another day'), { target: { value: '' } });
    });
    expect([...(screen.getByLabelText('Segment') as HTMLSelectElement).options].map((o) => o.value)).toEqual(['', 'e1', 'e2']);
  });

  test('5B-F2: a closed and reopened form starts from the page list, not the last day picked', async () => {
    serveWithDays({ '2026-03-02': [{ exposure_id: 'old-1', sparring_day: '2026-03-02', segment_number: 1 }] });
    await open(SEGMENTS);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Or a segment from another day'), { target: { value: '2026-03-02' } });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
    expect((screen.getByLabelText('Or a segment from another day') as HTMLInputElement).value).toBe('');
    expect([...(screen.getByLabelText('Segment') as HTMLSelectElement).options].map((o) => o.value)).toEqual(['', 'e1', 'e2']);
  });

  test('5B-F2: a day read that fails never reads as "no segment"', async () => {
    serveWithDays({ '2026-03-02': 'fail' });
    await open(SEGMENTS);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Or a segment from another day'), { target: { value: '2026-03-02' } });
    });
    expect(screen.getByText("That day's segments could not be read. This does not mean there were none.")).toBeTruthy();
    expect(screen.queryByText('No segment on that day.')).toBeNull();
  });

  test('5B-F2: an empty window that is not cut off still points to the wider window, and to a day', async () => {
    serveWithDays({});
    await open([]);
    expect(screen.getByText('No segment in this window. Widen the window under Recent sparring, or pick a day below.')).toBeTruthy();
  });
});
