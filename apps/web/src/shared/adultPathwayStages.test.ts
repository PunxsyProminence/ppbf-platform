import {
  ADULT_PATHWAY_CAVEAT,
  ADULT_PATHWAY_STAGES,
  ADULT_PATHWAY_STAGE_KEYS,
  NO_REASON_STAGE_KEYS,
  PLACEMENT_LANES,
  SPINE_STAGE_FOR_GOAL_SET,
  adultPathwayStage,
  goalSetForStage,
  isAdultPathwayStageKey,
  isPlacementLane,
  placementReasonNeeded,
  spineStageKey,
} from './adultPathwayStages';

describe('adult pathway stages', () => {
  it('holds the four owner-approved stages in order', () => {
    expect(ADULT_PATHWAY_STAGES.map((s) => s.name)).toEqual(['Foundation', 'Intermediate', 'Advanced', 'Elite']);
    expect(ADULT_PATHWAY_STAGES.map((s) => s.key)).toEqual([...ADULT_PATHWAY_STAGE_KEYS]);
  });

  it('carries the owner-approved caveat word for word', () => {
    expect(ADULT_PATHWAY_CAVEAT).toBe(
      'These time ranges are rough estimates, not research-backed. Everyone moves at their own pace; '
        + 'a coach decides when a stage is reached.',
    );
  });

  // Pinned as literals: the ranges come from the synthesis ([AI-H]) and the
  // goals are owner-approved wording, so a drift in either is a regression.
  it('gives every stage its range in words, never a single figure', () => {
    expect(ADULT_PATHWAY_STAGES.map((s) => s.typicalRange)).toEqual([
      'About the first 12 to 18 months',
      'About 1.5 to 3 or more years',
      'About 3 to 6 or more years',
      'About 6 to 10 or more years, and not guaranteed',
    ]);
  });

  it('holds the owner-approved goals word for word', () => {
    expect(ADULT_PATHWAY_STAGES.map((s) => s.goals.map((g) => g.text))).toEqual([
      [
        'Stance and guard',
        'Footwork',
        'Straight punches',
        'Basic defence (block, parry, slip, roll)',
        'Aerobic base',
        'Controlled touch sparring after defence is solid',
      ],
      [
        'Hooks, uppercuts, combinations',
        'Distance and timing',
        'Strength then power blocks',
        'Hard sparring kept to about once a week',
      ],
      ['Own style', 'Film study', 'Planned strength and conditioning'],
      ['Competing at elite level — not guaranteed for anyone'],
    ]);
  });

  it('says Elite is not guaranteed, in the range and in its goal', () => {
    const elite = adultPathwayStage('elite');
    expect(elite.typicalRange).toMatch(/not guaranteed/);
    expect(elite.goals.some((g) => /not guaranteed/.test(g.text))).toBe(true);
  });

  // Rule 2 of the header: nothing here can promote anyone. A stage or goal that
  // grows an hours, sessions, level, date or threshold field is the first step
  // towards computing a stage, so the allowed shape is pinned.
  it('holds nothing a stage could be computed from', () => {
    for (const stage of ADULT_PATHWAY_STAGES) {
      expect(Object.keys(stage).sort()).toEqual(['goals', 'key', 'name', 'typicalRange']);
      for (const goal of stage.goals) {
        expect(Object.keys(goal).sort()).toEqual(['key', 'text']);
      }
    }
  });

  it('keeps goal keys unique across the whole pathway', () => {
    const keys = ADULT_PATHWAY_STAGES.flatMap((s) => s.goals.map((g) => g.key));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('recognises only the four stage keys', () => {
    expect(isAdultPathwayStageKey('foundation')).toBe(true);
    expect(isAdultPathwayStageKey('youth')).toBe(false);
    expect(isAdultPathwayStageKey(undefined)).toBe(false);
  });
});

describe('the four goal sets on the spine (D2, Jason 2026-10-24)', () => {
  it('maps each old stage to its spine stage, word for word as ruled', () => {
    expect(SPINE_STAGE_FOR_GOAL_SET).toEqual({ foundation: 'T1', intermediate: 'T2', advanced: 'AM1', elite: 'AM2' });
  });

  it('reads an old key as its spine key and leaves a spine key alone', () => {
    expect(ADULT_PATHWAY_STAGE_KEYS.map(spineStageKey)).toEqual(['T1', 'T2', 'AM1', 'AM2']);
    for (const key of ['Y1', 'T1', 'AM3', 'PR5', 'RC1', 'FT1', 'EX1']) expect(spineStageKey(key)).toBe(key);
  });

  it('shows a goal set under T1, T2, AM1 and AM2 only; every other stage has none', () => {
    expect(goalSetForStage('T1')?.key).toBe('foundation');
    expect(goalSetForStage('T2')?.key).toBe('intermediate');
    expect(goalSetForStage('AM1')?.key).toBe('advanced');
    expect(goalSetForStage('AM2')?.key).toBe('elite');
    expect(goalSetForStage('foundation')?.key).toBe('foundation');
    for (const key of ['Y1', 'Y5', 'AM3', 'PR1', 'RC1', 'FT1', 'EX1', '']) expect(goalSetForStage(key)).toBeNull();
  });
});

describe('when placing asks for a reason (D3, Jason 2026-10-24)', () => {
  it("holds D3's own list of stages that need no reason", () => {
    expect([...NO_REASON_STAGE_KEYS]).toEqual(['Y1', 'Y2', 'Y3', 'Y4', 'Y5', 'FT1', 'RC1']);
  });

  it('asks for an under-18 or an unknown date of birth outside that list, never for an adult', () => {
    for (const stage of ['T1', 'T2', 'AM1', 'AM2', 'AM3', 'PR1', 'PR5', 'EX1', 'foundation']) {
      expect(placementReasonNeeded('under_18', stage)).toBe(true);
      expect(placementReasonNeeded('no_date_of_birth', stage)).toBe(true);
      expect(placementReasonNeeded('adult', stage)).toBe(false);
    }
    for (const stage of NO_REASON_STAGE_KEYS) {
      expect(placementReasonNeeded('under_18', stage)).toBe(false);
      expect(placementReasonNeeded('no_date_of_birth', stage)).toBe(false);
    }
  });
});

describe('the placement lane (P3)', () => {
  it('is standard or non_contact, nothing else', () => {
    expect([...PLACEMENT_LANES]).toEqual(['standard', 'non_contact']);
    expect(isPlacementLane('non_contact')).toBe(true);
    for (const value of ['', 'Standard', 'contact', 'none', undefined, null]) expect(isPlacementLane(value)).toBe(false);
  });
});
