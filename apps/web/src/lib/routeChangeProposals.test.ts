import {
  deriveRouteChangeProposals,
  type ProposalBlock,
  type ProposalGap,
  type ProposalObjective,
} from './routeChangeProposals';

// ROUTE-1's named pass/fail test (CAP-C-006, plan docs/current/ROUTE1_PLAN.md).
// Every rule is a date comparison, so each is pinned on its boundary and one
// day either side.

function block(overrides: Partial<ProposalBlock> = {}): ProposalBlock {
  return {
    block_id: 'blk-1',
    starts_on: '2026-11-01',
    ends_on: '2026-11-30',
    status: 'active',
    target: null,
    ...overrides,
  };
}

function target(date: string, status: 'planned' | 'completed' | 'cancelled' = 'planned') {
  return { kind: 'competition' as const, name: 'Winter Open', date, status };
}

function gap(overrides: Partial<ProposalGap> = {}): ProposalGap {
  return {
    gap_id: 'gap-1',
    gap_type: 'technique',
    gap_description: 'Drops the right hand after the jab.',
    severity: 'medium',
    status: 'identified',
    // Noon UTC is 07:00 at the gym (America/New_York): the gym day is 11-10.
    created_at: '2026-11-10T12:00:00.000Z',
    ...overrides,
  };
}

function objective(created_at: string): ProposalObjective {
  return { block_id: 'blk-1', created_at };
}

const NO_OBJECTIVES: Record<string, ProposalObjective[]> = { 'blk-1': [] };

describe('RC-1 extend_to_target and RC-2 shorten_to_target', () => {
  it('extends when a planned target falls after the block ends, to exactly the target date', () => {
    const [proposal] = deriveRouteChangeProposals([block({ target: target('2026-12-01') })], {}, []);
    expect(proposal).toMatchObject({
      block_id: 'blk-1',
      rule: 'extend_to_target',
      change: { kind: 'set_ends_on', from: '2026-11-30', to: '2026-12-01' },
      evidence: { target_name: 'Winter Open', target_date: '2026-12-01', target_status: 'planned', block_ends_on: '2026-11-30' },
    });
  });

  it('says nothing when the target is the end day', () => {
    expect(deriveRouteChangeProposals([block({ target: target('2026-11-30') })], {}, [])).toEqual([]);
  });

  it('shortens when the target falls inside the block, one day before the end', () => {
    const [proposal] = deriveRouteChangeProposals([block({ target: target('2026-11-29') })], {}, []);
    expect(proposal).toMatchObject({
      rule: 'shorten_to_target',
      change: { kind: 'set_ends_on', from: '2026-11-30', to: '2026-11-29' },
    });
  });

  it('shortens on the start day itself, and says nothing for a target before the block starts', () => {
    expect(deriveRouteChangeProposals([block({ target: target('2026-11-01') })], {}, [])[0]?.rule)
      .toBe('shorten_to_target');
    expect(deriveRouteChangeProposals([block({ target: target('2026-10-31') })], {}, [])).toEqual([]);
  });

  it('never treats a cancelled or completed target as live', () => {
    for (const status of ['cancelled', 'completed'] as const) {
      expect(deriveRouteChangeProposals([block({ target: target('2026-12-15', status) })], {}, [])).toEqual([]);
      expect(deriveRouteChangeProposals([block({ target: target('2026-11-15', status) })], {}, [])).toEqual([]);
    }
  });

  it('proposes nothing for a block without a target', () => {
    expect(deriveRouteChangeProposals([block()], {}, [])).toEqual([]);
  });

  it('proposes nothing for a block that is not active', () => {
    for (const status of ['draft', 'completed', 'cancelled'] as const) {
      expect(
        deriveRouteChangeProposals(
          [block({ status, target: target('2026-12-15') })],
          NO_OBJECTIVES,
          [gap()],
        ),
      ).toEqual([]);
    }
  });

  it('ignores a target date that is not a calendar day string', () => {
    expect(deriveRouteChangeProposals([block({ target: target('soon') })], {}, [])).toEqual([]);
  });
});

describe('RC-3 add_objective_for_gap', () => {
  it('proposes a gap recorded during the block, with the gap text and its evidence', () => {
    const [proposal] = deriveRouteChangeProposals([block()], NO_OBJECTIVES, [gap()]);
    expect(proposal).toEqual({
      key: 'blk-1:add_objective_for_gap:gap-1',
      block_id: 'blk-1',
      rule: 'add_objective_for_gap',
      change: { kind: 'add_objective', gap_id: 'gap-1', objective_text: 'Drops the right hand after the jab.' },
      evidence: {
        gap_type: 'technique',
        severity: 'medium',
        gap_description: 'Drops the right hand after the jab.',
        recorded_on: '2026-11-10',
        block_starts_on: '2026-11-01',
      },
    });
  });

  it('counts the gym day, not the UTC day: 02:00 UTC on Nov 1 is still Oct 31 at the gym', () => {
    expect(
      deriveRouteChangeProposals([block()], NO_OBJECTIVES, [gap({ created_at: '2026-11-01T02:00:00.000Z' })]),
    ).toEqual([]);
    expect(
      deriveRouteChangeProposals([block()], NO_OBJECTIVES, [gap({ created_at: '2026-11-01T05:00:00.000Z' })]),
    ).toHaveLength(1);
  });

  it('says nothing for a gap recorded the day before the block starts', () => {
    expect(
      deriveRouteChangeProposals([block()], NO_OBJECTIVES, [gap({ created_at: '2026-10-31T16:00:00.000Z' })]),
    ).toEqual([]);
  });

  it('goes quiet once any objective on the block was written at or after the gap, and not before', () => {
    const at = '2026-11-10T12:00:00.000Z';
    expect(deriveRouteChangeProposals([block()], { 'blk-1': [objective(at)] }, [gap()])).toEqual([]);
    expect(
      deriveRouteChangeProposals([block()], { 'blk-1': [objective('2026-11-12T00:00:00.000Z')] }, [gap()]),
    ).toEqual([]);
    expect(
      deriveRouteChangeProposals([block()], { 'blk-1': [objective('2026-11-10T11:59:59.000Z')] }, [gap()]),
    ).toHaveLength(1);
  });

  it('quiet when the LATEST of several objectives is after the gap, even if an older one is before it', () => {
    const objectives = [objective('2026-11-02T00:00:00.000Z'), objective('2026-11-12T00:00:00.000Z')];
    expect(deriveRouteChangeProposals([block()], { 'blk-1': objectives }, [gap()])).toEqual([]);
    expect(deriveRouteChangeProposals([block()], { 'blk-1': [...objectives].reverse() }, [gap()])).toEqual([]);
  });

  it('skips a block whose own dates are not calendar days', () => {
    expect(deriveRouteChangeProposals([block({ starts_on: '', target: target('2026-12-01') })], NO_OBJECTIVES, [gap()]))
      .toEqual([]);
  });

  it('stays silent when the block objectives were not read, or one has an unreadable time', () => {
    expect(deriveRouteChangeProposals([block()], {}, [gap()])).toEqual([]);
    expect(deriveRouteChangeProposals([block()], { 'blk-1': [objective('not a time')] }, [gap()])).toEqual([]);
  });

  it('reads only open gaps', () => {
    for (const status of ['identified', 'assigned', 'in_progress']) {
      expect(deriveRouteChangeProposals([block()], NO_OBJECTIVES, [gap({ status })])).toHaveLength(1);
    }
    // The other two values of pilot.progression_gaps.status (progression migration :48).
    for (const status of ['completed', 'deferred']) {
      expect(deriveRouteChangeProposals([block()], NO_OBJECTIVES, [gap({ status })])).toEqual([]);
    }
  });

  it('starts the objective text blank for endurance and recovery gaps (load-ratio wording, OD-2026-11-17-004)', () => {
    const ratioText = 'Training load jumped: 2400 over the last 7 days against a usual week of 1000 (2.4x, ...).';
    for (const gap_type of ['endurance', 'recovery']) {
      const [proposal] = deriveRouteChangeProposals(
        [block()],
        NO_OBJECTIVES,
        [gap({ gap_type, gap_description: ratioText })],
      );
      expect(proposal.change).toEqual({ kind: 'add_objective', gap_id: 'gap-1', objective_text: '' });
    }
    for (const gap_type of ['technique', 'skill', 'mental', 'strength', 'tactical']) {
      const [proposal] = deriveRouteChangeProposals([block()], NO_OBJECTIVES, [gap({ gap_type })]);
      expect(proposal.change).toMatchObject({ objective_text: 'Drops the right hand after the jab.' });
    }
  });

  it('never names a domain: the coach picks it (Q1 = A)', () => {
    const [proposal] = deriveRouteChangeProposals([block()], NO_OBJECTIVES, [gap()]);
    expect(JSON.stringify(proposal)).not.toMatch(/domain/);
  });
});

describe('several rules and blocks together', () => {
  it('gives each active block its own proposals with distinct keys', () => {
    const proposals = deriveRouteChangeProposals(
      [
        block({ target: target('2026-12-05') }),
        block({ block_id: 'blk-2', status: 'draft', target: target('2026-12-05') }),
        block({ block_id: 'blk-3', starts_on: '2026-11-05', ends_on: '2026-12-20', target: target('2026-12-05') }),
      ],
      { 'blk-1': [], 'blk-3': [] },
      [gap()],
    );
    expect(proposals.map((p) => p.key)).toEqual([
      'blk-1:extend_to_target:2026-12-05',
      'blk-1:add_objective_for_gap:gap-1',
      'blk-3:shorten_to_target:2026-12-05',
      'blk-3:add_objective_for_gap:gap-1',
    ]);
  });
});
