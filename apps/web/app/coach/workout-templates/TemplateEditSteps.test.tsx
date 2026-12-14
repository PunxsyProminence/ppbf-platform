/**
 * @jest-environment jsdom
 */

// TPLSTEPS-1 PR a (D7, an AI decision under Jason's words of 2026-12-11): a coach adds, removes, moves and
// re-picks a template's steps on screen, over the PATCH the form already uses.

import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import TemplateEditForm from './TemplateEditForm';
import { parseWorkoutTemplateEdit } from '@/src/server/pilot/workoutTemplateEdit';
import type { WorkoutTemplateItemWithDrillHead, WorkoutTemplateRow } from '@/src/server/pilot/workoutTemplates';

jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));
jest.mock('@/src/server/pilot/db', () => ({}));
jest.mock('@/src/server/pilot/audit', () => ({}));

const template = {
  organization_id: 'org-1', template_id: 'wt-1', lineage_id: 'lin-1', version: 1, supersedes_template_id: null, superseded_at: null,
  name: 'Boxing Fundamentals 60', session_type: 'group_class', difficulty: 'beginner', age_band: '11-14', duration_minutes: 60,
  intent: 'Stance.', coach_notes: null, requires_coach_authorization: false, active: true, created_by_account_id: null,
  created_by_role: null, created_at: '2026-08-01T00:00:00.000Z', updated_at: '2026-08-01T00:00:00.000Z',
} as WorkoutTemplateRow;

const item = (overrides: Record<string, unknown>) => ({
  organization_id: 'org-1', item_id: 'wti-1', template_id: 'wt-1', ordinal: 1, block: 'warm_up', drill_id: null, free_text_drill: 'Rope intervals',
  scale_level: 'B', duration_minutes: 10, rep_count: null, contact_level: 'none', coach_note: 'Feet quiet.', details: {},
  created_at: '2026-08-01T00:00:00.000Z', head_drill_id: null, head_drill_name: null, drill_name: null, uses_older_drill_version: false,
  ...overrides,
}) as unknown as WorkoutTemplateItemWithDrillHead;

const items = [
  item({}),
  item({ item_id: 'wti-2', ordinal: 2, block: 'technical', drill_id: 'drl-1', head_drill_id: 'drl-1', head_drill_name: 'Jab return', drill_name: 'Jab return', free_text_drill: null, scale_level: null, duration_minutes: 8, coach_note: null, contact_level: 'light_technical' }),
  item({ item_id: 'wti-3', ordinal: 3, block: 'cooldown', free_text_drill: null, scale_level: null, duration_minutes: null, coach_note: null }),
];
const names = ['1. Rope intervals', '2. Jab return', '3. Cool down'];

const json = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body }) as Response;
const DRILLS = { drills: [
  { drill_id: 'drl-1', name: 'Jab return', active: true },
  { drill_id: 'drl-2', name: 'Slip and counter', active: true },
  { drill_id: 'drl-3', name: 'Retired drill', active: false },
] };

function setup(drillsAnswer: () => Promise<Response> = async () => json(DRILLS)) {
  const fetchMock = jest.fn(async (url: string, _init?: RequestInit) => (url.includes('/api/pilot/drill-library') ? drillsAnswer() : json({ ok: true, changed: true, template_id: 'wt-1-v2', version: 2 })));
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<TemplateEditForm template={template} items={items} itemNames={names} onSaved={jest.fn()} onCancel={jest.fn()} onSaving={jest.fn()} onFailed={jest.fn()} busy={false} />);
  return fetchMock;
}

/** The PATCH body, run through the route's own parser as well. */
function patchBody(fetchMock: jest.Mock) {
  const calls = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH');
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String((calls[0][1] as RequestInit).body)) as Record<string, unknown>;
  expect(() => parseWorkoutTemplateEdit(body)).not.toThrow();
  return body;
}
const save = async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()); };

describe('TPLSTEPS-1: steps built on screen', () => {
  it('sends nothing when no step was touched', async () => {
    const fetchMock = setup();
    await save();
    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')).toHaveLength(0);
  });

  it('a step that only moved sends its item_id alone, so the server carries every stored field (words, sets, labels, AI-draft mark)', async () => {
    const fetchMock = setup();
    fireEvent.click(screen.getAllByRole('button', { name: 'Move up' })[2]);
    await save();
    const body = patchBody(fetchMock);
    expect(body.items).toEqual([{ item_id: 'wti-1' }, { item_id: 'wti-3' }, { item_id: 'wti-2' }]);
    // The parser reads an id-only entry as no change of content (the pg suite proves the stored row, details and labels survive: workoutTemplateEdit.pg.test.ts).
    expect(parseWorkoutTemplateEdit(body).items?.map((entry) => entry.content)).toEqual([{}, {}, {}]);
  });

  it('removes a step by leaving it out, and never the last one', async () => {
    const fetchMock = setup();
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove step' })[1]);
    await save();
    expect(patchBody(fetchMock).items).toEqual([{ item_id: 'wti-1' }, { item_id: 'wti-3' }]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove step' })[0]);
    expect(screen.getByRole('button', { name: 'Remove step' })).toBeDisabled();
  });

  it('adds a step with no item_id, its block and contact level, and what was filled in', async () => {
    const fetchMock = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add a step' }));
    expect(screen.getByLabelText('4. New step Block')).toHaveFocus();
    fireEvent.change(screen.getByLabelText('4. New step Block'), { target: { value: 'conditioning' } });
    fireEvent.change(screen.getByLabelText('4. New step Words'), { target: { value: 'Shadow rounds' } });
    fireEvent.change(screen.getByLabelText('4. New step Minutes'), { target: { value: '6' } });
    await save();
    expect(patchBody(fetchMock).items).toEqual([
      { item_id: 'wti-1' }, { item_id: 'wti-2' }, { item_id: 'wti-3' },
      { block: 'conditioning', contact_level: 'none', free_text_drill: 'Shadow rounds', duration_minutes: 6 },
    ]);
  });

  it('picks a drill from the gym list (active drills only) and sends drill_id for that step alone', async () => {
    const fetchMock = setup();
    fireEvent.click(screen.getAllByRole('button', { name: 'Choose from the gym’s drills' })[0]);
    await waitFor(() => expect(screen.getAllByRole('option', { name: 'Slip and counter' }).length).toBeGreaterThan(0));
    expect(screen.queryByRole('option', { name: 'Retired drill' })).not.toBeInTheDocument();
    // The library the save checks (pilot.drill_library), not the operational list whose ids the save refuses.
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/drill-library')).map(([url]) => url)).toEqual(['/api/pilot/drill-library']);
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/pilot/drills')).toBe(false);
    fireEvent.change(screen.getByLabelText('3. Cool down Library drill'), { target: { value: 'drl-2' } });
    await save();
    expect(patchBody(fetchMock).items).toEqual([{ item_id: 'wti-1' }, { item_id: 'wti-2' }, { item_id: 'wti-3', drill_id: 'drl-2' }]);
  });

  it('a held drill the list does not carry still reads as that drill, never as "no library drill"; a failed list says so', async () => {
    setup(async () => json({ error: 'down' }, 500));
    const held = screen.getByLabelText('2. Jab return Library drill') as HTMLSelectElement;
    expect(held).toHaveValue('drl-1');
    expect(held.selectedOptions[0]).toHaveTextContent('Jab return');
    fireEvent.click(screen.getAllByRole('button', { name: 'Choose from the gym’s drills' })[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent('The drill list could not be loaded');
    expect(held).toHaveValue('drl-1');
    expect(screen.getAllByRole('button', { name: 'Try loading the drills again' }).length).toBeGreaterThan(0);
  });

  it('choosing no library drill clears it (null), and a server refusal is named by the step\'s place now', async () => {
    const fetchMock = setup();
    fetchMock.mockImplementation(async (url: string, _init?: RequestInit) => (url.includes('/api/pilot/drill-library') ? json(DRILLS) : json({ error: 'Missing items[0].block: it cannot be blank' }, 400)));
    fireEvent.change(screen.getByLabelText('2. Jab return Library drill'), { target: { value: '' } });
    await save();
    expect(patchBody(fetchMock).items).toEqual([{ item_id: 'wti-1' }, { item_id: 'wti-2', drill_id: null }, { item_id: 'wti-3' }]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Missing 1. Rope intervals Block: it cannot be blank');
  });

  it('a refused drill is named in the form\'s words, by the step\'s place now', async () => {
    const fetchMock = setup();
    fetchMock.mockImplementation(async (url: string, _init?: RequestInit) => (url.includes('/api/pilot/drill-library') ? json(DRILLS) : json({ error: 'Unsupported items[2].drill_id: this gym has withdrawn that drill' }, 400)));
    fireEvent.click(screen.getAllByRole('button', { name: 'Move up' })[2]);
    fireEvent.change(screen.getByLabelText('2. Cool down Library drill'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Unsupported 3. Jab return Library drill: this gym has withdrawn that drill');
  });
});
