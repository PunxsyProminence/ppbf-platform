/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import AdultPathwayPanel from './AdultPathwayPanel';

// Written out here rather than imported, so an edit to the panel's text fails
// this file.
const NO_STAGES_LINE = "This gym's stage list is not loaded yet, so no stage can be set.";
// PROPOSED copy; names both under 18 and no date of birth (OD-2026-10-04-010).
const REASON_LABEL = 'Reason (needed for under 18, or no date of birth on file, on this stage)';

// The panel sends what the coach chose and shows what the server answers.
// The rules themselves are the server's (adultPathway.ts); here: the stage
// list is the gym's catalog, grouped by segment, with PPBF and English names;
// the lane is chosen beside it; the reason box appears only when D3 asks for
// it; the four goal sets sit under T1, T2, AM1 and AM2; refusals show.

type Reading = Record<string, unknown>;

const STAGES = [
  { stage_key: 'Y2', segment: 'youth', ordinal: 2, name: 'Foundations', ppbf_name: 'ORIENS' },
  { stage_key: 'T1', segment: 'trunk', ordinal: 6, name: 'Foundation', ppbf_name: 'RADIX' },
  { stage_key: 'T2', segment: 'trunk', ordinal: 7, name: 'Competitive Amateur', ppbf_name: 'SURGENS' },
  { stage_key: 'AM1', segment: 'amateur', ordinal: 8, name: 'National Amateur', ppbf_name: 'EMINENS' },
  { stage_key: 'AM2', segment: 'amateur', ordinal: 9, name: 'International Amateur', ppbf_name: 'EXCELSIOR' },
  { stage_key: 'FT1', segment: 'recreational', ordinal: 17, name: 'Fitness', ppbf_name: null },
];

const ADULT: Reading = {
  age_basis: 'adult',
  stages: STAGES,
  current: { placement_id: 'pl-1', stage_key: 'T1', lane: 'standard', coach_note: '', set_by_name: 'Coach A', set_at: '2026-10-01T15:00:00Z' },
  checkpoints: [{ stage_key: 'foundation', goal_key: 'footwork', confirmed_by_name: 'Coach A', confirmed_at: '2026-10-02T15:00:00Z' }],
};
const MINOR: Reading = { ...ADULT, age_basis: 'under_18', current: null, checkpoints: [] };

const posts: Record<string, unknown>[] = [];
const gets: string[] = [];
let holdPost: Promise<void> | null = null;

function serve(reading: Reading, postResponse: { ok: boolean; body?: unknown } = { ok: true }) {
  posts.length = 0;
  gets.length = 0;
  holdPost = null;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      if (holdPost) await holdPost;
      return { ok: postResponse.ok, json: async () => postResponse.body ?? { ok: true } } as Response;
    }
    gets.push(url);
    return { ok: true, json: async () => reading } as Response;
  }) as unknown as typeof fetch;
}

async function openPanel() {
  render(<AdultPathwayPanel athleteId="ath-1" athleteName="Ana" />);
  fireEvent.click(screen.getByRole('button', { name: 'Pathway' }));
  await screen.findByText(/^(Now: |Not placed on a stage yet\.)/);
}

const stageSelect = () => screen.getByLabelText('Set stage') as HTMLSelectElement;
const laneSelect = () => screen.getByLabelText('Lane') as HTMLSelectElement;
const setButton = () => screen.getByRole('button', { name: 'Set stage' });

describe('AdultPathwayPanel', () => {
  it('reads nothing until opened', () => {
    serve(ADULT);
    render(<AdultPathwayPanel athleteId="ath-1" athleteName="Ana" />);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each([['null', null], ['absent', undefined]])('a goal ticked by a writer the server could not name (%s) reads "a coach"', async (_label, name) => {
    const tick: Record<string, unknown> = { stage_key: 'foundation', goal_key: 'footwork', confirmed_by_name: name, confirmed_at: '2026-10-02T15:00:00Z' };
    if (name === undefined) delete tick.confirmed_by_name;
    serve({ ...ADULT, checkpoints: [tick] } as unknown as Reading);
    await openPanel();
    expect(screen.getByText(/Confirmed by a coach on/)).toBeInTheDocument();
    expect(screen.queryByText(/null|undefined/)).toBeNull();
  });

  it('reads this athlete, by id', async () => {
    serve(ADULT);
    await openPanel();
    expect(gets).toEqual(['/api/pilot/coach/adult-pathway?athlete_id=ath-1']);
    expect(screen.getByText('Pathway — Ana')).toBeInTheDocument();
  });

  it('shows the current stage and lane, the catalog by segment, and a ticked goal; no allowance section', async () => {
    serve(ADULT);
    await openPanel();
    expect(screen.getByText('Now: RADIX — Foundation, Standard lane')).toBeInTheDocument();
    expect(stageSelect().value).toBe('T1');
    expect(laneSelect().value).toBe('standard');
    const groups = [...stageSelect().querySelectorAll('optgroup')].map((g) => [
      g.label, [...g.querySelectorAll('option')].map((o) => o.textContent),
    ]);
    expect(groups).toEqual([
      ['Youth', ['ORIENS — Foundations']],
      ['Trunk', ['RADIX — Foundation', 'SURGENS — Competitive Amateur']],
      ['Amateur', ['EMINENS — National Amateur', 'EXCELSIOR — International Amateur']],
      ['Recreational', ['Fitness']],
    ]);
    expect([...laneSelect().options].map((o) => [o.value, o.textContent])).toEqual(
      [['standard', 'Standard'], ['non_contact', 'Non-contact']],
    );
    expect(screen.getByText(/^Confirmed by Coach A on /)).toBeInTheDocument();
    expect(screen.queryByText(/allowance/i)).toBeNull();
    expect(screen.queryByLabelText(REASON_LABEL)).toBeNull();
  });

  it('heads the four goal sets with their spine stages (D2)', async () => {
    serve(ADULT);
    await openPanel();
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual([
      'RADIX — Foundation', 'SURGENS — Competitive Amateur', 'EMINENS — National Amateur', 'EXCELSIOR — International Amateur',
    ]);
    const foundation = screen.getByRole('region', { name: 'RADIX — Foundation' });
    expect(within(foundation).getByText('Footwork')).toBeInTheDocument();
  });

  it('sets a stage and lane for an adult with no reason, and ticks a goal under its spine stage', async () => {
    serve(ADULT);
    await openPanel();
    expect(setButton()).toBeDisabled();
    fireEvent.change(stageSelect(), { target: { value: 'AM1' } });
    fireEvent.change(laneSelect(), { target: { value: 'non_contact' } });
    expect(screen.queryByLabelText(REASON_LABEL)).toBeNull();
    fireEvent.click(setButton());
    await waitFor(() => expect(posts[0]).toEqual(
      { athlete_id: 'ath-1', action: 'place', stage_key: 'AM1', lane: 'non_contact' },
    ));
    fireEvent.click(await screen.findByRole('button', { name: 'Tick: Aerobic base' }));
    await waitFor(() => expect(posts.at(-1)).toEqual(
      { athlete_id: 'ath-1', action: 'confirm', stage_key: 'T1', goal_key: 'aerobic_base' },
    ));
  });

  it('changing only the lane is a change; the same stage and lane is not', async () => {
    serve(ADULT);
    await openPanel();
    expect(setButton()).toBeDisabled();
    fireEvent.change(laneSelect(), { target: { value: 'non_contact' } });
    expect(setButton()).not.toBeDisabled();
    fireEvent.change(laneSelect(), { target: { value: 'standard' } });
    expect(setButton()).toBeDisabled();
  });

  it.each(['under_18', 'no_date_of_birth'])('%s: asks for a reason outside Y1-Y5, FT1 and RC1, then sends it (D3)', async (ageBasis) => {
    serve({ ...MINOR, age_basis: ageBasis });
    await openPanel();
    expect(screen.getByText('Not placed on a stage yet.')).toBeInTheDocument();
    fireEvent.change(stageSelect(), { target: { value: 'Y2' } });
    expect(screen.queryByLabelText(REASON_LABEL)).toBeNull();
    expect(setButton()).not.toBeDisabled();
    fireEvent.change(stageSelect(), { target: { value: 'T2' } });
    expect(screen.getByLabelText(REASON_LABEL)).toBeInTheDocument();
    expect(setButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText(REASON_LABEL), { target: { value: '   ' } });
    expect(setButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText(REASON_LABEL), { target: { value: 'Spars with adults; guardian agreed.' } });
    fireEvent.click(setButton());
    await waitFor(() => expect(posts).toEqual([{
      athlete_id: 'ath-1', action: 'place', stage_key: 'T2', lane: 'standard', note: 'Spars with adults; guardian agreed.',
    }]));
  });

  it('a minor already on a stage: shows the reason on file, asks nothing until something changes', async () => {
    const placed = { ...(ADULT.current as Reading), stage_key: 'T2', coach_note: 'Spars with adults.' };
    serve({ ...MINOR, current: placed });
    await openPanel();
    expect(screen.getByText('Reason: Spars with adults.')).toBeInTheDocument();
    expect(screen.queryByLabelText(REASON_LABEL)).toBeNull();
    expect(setButton()).toBeDisabled();
    // A lane change keeps the reason on file: no box, and no note is sent.
    fireEvent.change(laneSelect(), { target: { value: 'non_contact' } });
    expect(screen.queryByLabelText(REASON_LABEL)).toBeNull();
    expect(setButton()).not.toBeDisabled();
    // A new stage asks again.
    fireEvent.change(stageSelect(), { target: { value: 'AM1' } });
    expect(screen.getByLabelText(REASON_LABEL)).toBeInTheDocument();
    expect(setButton()).toBeDisabled();
    fireEvent.change(stageSelect(), { target: { value: 'T2' } });
    fireEvent.click(setButton());
    await waitFor(() => expect(posts).toEqual([{ athlete_id: 'ath-1', action: 'place', stage_key: 'T2', lane: 'non_contact' }]));
  });

  it('a minor on a stage with no reason on file: no box until the lane or stage changes', async () => {
    serve({ ...MINOR, current: { ...(ADULT.current as Reading), stage_key: 'T2' } });
    await openPanel();
    expect(screen.queryByText(/^Reason: /)).toBeNull();
    expect(screen.queryByLabelText(REASON_LABEL)).toBeNull();
    fireEvent.change(laneSelect(), { target: { value: 'non_contact' } });
    expect(screen.getByLabelText(REASON_LABEL)).toBeInTheDocument();
    expect(setButton()).toBeDisabled();
  });

  it("a minor's goals can be ticked: no age rule on ticking", async () => {
    serve(MINOR);
    await openPanel();
    for (const tick of screen.getAllByRole('button', { name: /^Tick: / })) expect(tick).not.toBeDisabled();
  });

  it('says so in words when the stage list is not loaded, and still lists the goals', async () => {
    serve({ ...ADULT, stages: [] });
    await openPanel();
    expect(screen.getByText(NO_STAGES_LINE)).toBeInTheDocument();
    expect(screen.queryByLabelText('Set stage')).toBeNull();
    expect(screen.getByText('Now: T1, Standard lane')).toBeInTheDocument();
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(['T1', 'T2', 'AM1', 'AM2']);
    fireEvent.click(screen.getByRole('button', { name: 'Tick: Aerobic base' }));
    await waitFor(() => expect(posts[0]).toMatchObject({ action: 'confirm', stage_key: 'T1' }));
  });

  it('keeps a current stage the list no longer holds selectable, under its key', async () => {
    serve({ ...ADULT, current: { ...(ADULT.current as Reading), stage_key: 'PR3' } });
    await openPanel();
    expect(screen.getByText('Now: PR3, Standard lane')).toBeInTheDocument();
    expect(stageSelect().value).toBe('PR3');
  });

  it('disables the controls while a save is in flight, and sends once', async () => {
    serve(ADULT);
    await openPanel();
    let release = () => {};
    holdPost = new Promise<void>((resolve) => { release = resolve; });
    const tick = screen.getByRole('button', { name: 'Tick: Aerobic base' });
    fireEvent.click(tick);
    fireEvent.click(tick);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Tick: Aerobic base' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Untick' })).toBeDisabled();
    expect(stageSelect()).toBeDisabled();
    expect(laneSelect()).toBeDisabled();
    expect(posts).toHaveLength(1);
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Untick' })).not.toBeDisabled());
  });

  it('forgets an old error and a typed reason when closed', async () => {
    serve(MINOR, { ok: false, body: { error: 'Refused.' } });
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Tick: Aerobic base' }));
    await screen.findByText('Refused.');
    fireEvent.change(stageSelect(), { target: { value: 'T1' } });
    fireEvent.change(screen.getByLabelText(REASON_LABEL), { target: { value: 'Half typed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hide pathway' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pathway' }));
    await screen.findByText('Not placed on a stage yet.');
    expect(screen.queryByText('Refused.')).toBeNull();
    fireEvent.change(stageSelect(), { target: { value: 'T1' } });
    expect((screen.getByLabelText(REASON_LABEL) as HTMLTextAreaElement).value).toBe('');
  });

  it('a failed refresh after a save shows "could not be read", not stale controls', async () => {
    serve(ADULT);
    await openPanel();
    (global.fetch as jest.Mock).mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return { ok: true, json: async () => ({ ok: true }) } as Response;
      return { ok: false, json: async () => ({}) } as Response;
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tick: Aerobic base' }));
    expect(await screen.findByText('This athlete’s pathway could not be read just now.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tick: Aerobic base' })).toBeNull();
  });

  it('a read that finishes after the panel is closed does not reopen it', async () => {
    serve(ADULT);
    let answer: (r: Response) => void = () => {};
    (global.fetch as jest.Mock).mockImplementation(() => new Promise<Response>((resolve) => { answer = resolve; }));
    render(<AdultPathwayPanel athleteId="ath-1" athleteName="Ana" />);
    fireEvent.click(screen.getByRole('button', { name: 'Pathway' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide pathway' }));
    // Let the late answer (and its json()) fully land before asserting.
    await act(async () => {
      answer({ ok: true, json: async () => ADULT } as Response);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByRole('button', { name: 'Pathway' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Set stage', { selector: 'label' })).toBeNull();
  });

  it('a save whose reply was lost re-reads, says what is saved, and a second press cannot send the same tick (16G-F6)', async () => {
    const saved = { ...ADULT, checkpoints: [...(ADULT.checkpoints as unknown[]), { stage_key: 'foundation', goal_key: 'aerobic_base', confirmed_by_name: 'Coach A', confirmed_at: '2026-10-03T15:00:00Z' }] };
    serve(ADULT);
    await openPanel();
    (global.fetch as jest.Mock).mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        throw new TypeError('connection lost');
      }
      gets.push(url);
      return { ok: true, json: async () => saved } as Response;
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tick: Aerobic base' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This is what is saved now.');
    expect(screen.getByRole('alert')).not.toHaveTextContent('That was not saved');
    await waitFor(() => expect(gets).toHaveLength(2));
    // The read shows the tick as saved: no Tick button left to press twice.
    expect(screen.queryByRole('button', { name: 'Tick: Aerobic base' })).toBeNull();
    expect(posts).toHaveLength(1);
  });

  it('a lost reply and a failed re-read: no claim that the saved state is shown', async () => {
    serve(ADULT);
    await openPanel();
    (global.fetch as jest.Mock).mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') throw new TypeError('connection lost');
      return { ok: false, json: async () => ({}) } as Response;
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tick: Aerobic base' }));
    expect(await screen.findByText('This athlete’s pathway could not be read just now.')).toBeInTheDocument();
    expect(screen.getByText('The reply was lost, so this may or may not have saved.')).toBeInTheDocument();
    expect(screen.queryByText(/This is what is saved now/)).toBeNull();
  });

  it("shows the server's refusal, and re-reads", async () => {
    serve(MINOR, { ok: false, body: { error: 'This athlete is under 18.', code: 'PATHWAY_REASON_REQUIRED' } });
    await openPanel();
    fireEvent.change(stageSelect(), { target: { value: 'Y2' } });
    fireEvent.change(laneSelect(), { target: { value: 'non_contact' } });
    fireEvent.click(setButton());
    expect(await screen.findByText('This athlete is under 18.')).toBeInTheDocument();
    await waitFor(() => expect(gets).toHaveLength(2));
    // The re-read after a refusal keeps the coach's choice, so the refusal still refers to it.
    expect(stageSelect().value).toBe('Y2');
    expect(laneSelect().value).toBe('non_contact');
  });

  describe('gates of the current stage (28A-F4; read only)', () => {
    const GATES = [
      {
        gate_id: 'pgt_a', stage_key: 'T1', gate_kind: 'contact_readiness',
        criteria: [
          { criterion_id: 'pgc_1', ordinal: 1, kind: 'text', criterion_text: 'Holds a guard under pressure', polarity: 'should_have', scorecard_item_names: [], min_score: null, contexts: null, combine: null, ref_stage_key: null, ref_gate_kind: null, bout_min: null, bout_max: null, bout_scope: null },
          { criterion_id: 'pgc_2', ordinal: 2, kind: 'scorecard_min', criterion_text: null, polarity: null, scorecard_item_names: ['Footwork'], min_score: 3, contexts: ['constrained_live'], combine: null, ref_stage_key: null, ref_gate_kind: null, bout_min: null, bout_max: null, bout_scope: null },
          { criterion_id: 'pgc_3', ordinal: 3, kind: 'stage_completed', criterion_text: null, polarity: null, scorecard_item_names: [], min_score: null, contexts: null, combine: null, ref_stage_key: 'Y2', ref_gate_kind: null, bout_min: null, bout_max: null, bout_scope: null },
          { criterion_id: 'pgc_4', ordinal: 4, kind: 'bout_count', criterion_text: null, polarity: null, scorecard_item_names: [], min_score: null, contexts: null, combine: null, ref_stage_key: null, ref_gate_kind: null, bout_min: 2, bout_max: null, bout_scope: null },
          { criterion_id: 'pgc_5', ordinal: 5, kind: 'text', criterion_text: null, polarity: null, scorecard_item_names: [], min_score: null, contexts: null, combine: null, ref_stage_key: null, ref_gate_kind: null, bout_min: null, bout_max: null, bout_scope: null },
        ],
      },
    ];

    it('shows each gate under its own kind name and each criterion as a plain line, with nothing to tick or save', async () => {
      serve({ ...ADULT, gates: GATES });
      await openPanel();
      const section = screen.getByRole('region', { name: 'Gates for this stage' });
      expect(within(section).getByText('Contact readiness gate')).toBeInTheDocument();
      expect(within(section).getByText('Should have: Holds a guard under pressure')).toBeInTheDocument();
      expect(within(section).getByText('Scorecard: Footwork, at least 3 in constrained live')).toBeInTheDocument();
      expect(within(section).getByText('Stage completed: ORIENS — Foundations')).toBeInTheDocument();
      expect(within(section).getByText('At least 2 bouts')).toBeInTheDocument();
      expect(within(section).getByText('Criterion could not be shown.')).toBeInTheDocument();
      expect(within(section).queryAllByRole('button')).toHaveLength(0);
      // The wording never says the athlete is cleared, met or not met.
      expect(section.textContent).not.toMatch(/cleared|not met|\bmet\b/i);
      expect(posts).toHaveLength(0);
    });

    it('a scorecard criterion with an unnamed item says so and keeps its combine word', async () => {
      const partial = [{ ...GATES[0], criteria: [{ ...GATES[0].criteria[1], scorecard_items_unnamed: 1, combine: 'all' }] }];
      serve({ ...ADULT, gates: partial });
      await openPanel();
      expect(screen.getByText('Scorecard: Footwork, plus 1 item not shown (every one), at least 3 in constrained live')).toBeInTheDocument();
    });

    it('says in words when the stage has no gates loaded', async () => {
      serve({ ...ADULT, gates: [] });
      await openPanel();
      expect(within(screen.getByRole('region', { name: 'Gates for this stage' })).getByText('No gates are loaded for this stage.')).toBeInTheDocument();
    });

    it('shows no gate section for an athlete with no placement', async () => {
      serve({ ...MINOR, gates: [] });
      await openPanel();
      expect(screen.queryByRole('region', { name: 'Gates for this stage' })).toBeNull();
    });
  });
});
