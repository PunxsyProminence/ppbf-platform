// Unit tests for the rules the owner decisions hang on, run without a
// database so they can be mutation-proved anywhere:
//
//   WHICH STAGES (D1, P3): an active stage of this gym's catalog, read inside
//   the write; an old adult key goes through D2 first.
//   WHEN A REASON IS NEEDED (D3): an under-18, or no date of birth
//   (OD-2026-10-04-010), placed outside Y1-Y5, FT1 and RC1.
//   THE LANE (P3): standard or non_contact; the same stage in another lane is
//   a new placement.
//   WHO MAY WRITE (OD-2026-10-04-019): an active coach, organization_admin or
//   admin membership HERE, then the athlete chokepoint with that role.
//
// ./db and ./access are replaced by small fakes that answer the module's own
// queries; the real-database behaviour is in adultPathway.pg.test.ts.

type Row = Record<string, unknown>;

const CATALOG = ['Y1', 'Y2', 'Y3', 'Y4', 'Y5', 'T1', 'T2', 'AM1', 'AM2', 'AM3', 'PR1', 'PR2', 'PR3', 'PR4', 'PR5', 'RC1', 'FT1', 'EX1'];

const memberships = new Map<string, string>(); // accountId -> membership role here
const dobs = new Map<string, string | null>(); // athleteId -> dob text
const catalog = new Set<string>(); // active stage keys of the organization
const placements = new Map<string, { placement_id: string; stage_key: string; lane: string; coach_note?: string }>();
const gateRows: Row[] = []; // pathway_gates rows, any organization
const criterionRows: Row[] = []; // pathway_gate_criteria rows, any organization
const scorecardNames = new Map<string, string>(); // scorecard_item_id -> name
const executed: string[] = [];
const insertParams: unknown[][] = [];

jest.mock('./db', () => ({
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    executed.push(text);
    if (text.includes('pilot.organization_memberships')) {
      const role = memberships.get(params[0] as string);
      return role && (params[2] as string[]).includes(role) ? { role } : null;
    }
    if (text.includes('from pilot.athletes')) {
      const athleteId = params[1] as string;
      return dobs.has(athleteId) ? { dob: dobs.get(athleteId) ?? null } : null;
    }
    if (text.includes('from pilot.athlete_pathway_stages')) {
      const p = placements.get(params[1] as string);
      return p ? { ...p, coach_note: '' } : null;
    }
    if (text.includes('update pilot.athlete_pathway_checkpoints')) return { confirmation_id: 'c1' };
    return null;
  }),
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    executed.push(text);
    if (text.includes('from pilot.pathway_stages')) {
      return [...catalog].map((stage_key, i) => ({ stage_key, segment: 'trunk', ordinal: i + 1, name: stage_key, ppbf_name: null }));
    }
    if (text.includes('from pilot.pathway_gates')) {
      return gateRows.filter((g) => g.organization_id === params[0] && g.stage_key === params[1] && g.active_flag);
    }
    if (text.includes('from pilot.pathway_gate_criteria')) {
      return criterionRows.filter(
        (c) => c.organization_id === params[0] && (params[1] as string[]).includes(c.gate_id as string) && c.active_flag,
      );
    }
    if (text.includes('from pilot.scorecard_items')) {
      return (params[1] as string[]).filter((id) => scorecardNames.has(id)).map((id) => ({ scorecard_item_id: id, name: scorecardNames.get(id) }));
    }
    if (text.includes('from pilot.athlete_pathway_stages')) {
      const p = placements.get(params[1] as string);
      return p ? [{ ...p, coach_note: '' }] : [];
    }
    return [];
  }),
  withTransaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
    const tx = {
      query: async (text: string, params: unknown[] = []): Promise<{ rows: Row[] }> => {
        executed.push(text);
        const athleteId = params[1] as string;
        if (text.includes('from pilot.athletes')) {
          return { rows: dobs.has(athleteId) ? [{ dob: dobs.get(athleteId) ?? null }] : [] };
        }
        if (text.includes('from pilot.pathway_stages')) {
          return { rows: catalog.has(params[1] as string) ? [{ stage_key: params[1] }] : [] };
        }
        if (text.includes('select placement_id, stage_key, lane')) {
          const p = placements.get(athleteId);
          return { rows: p ? [{ coach_note: '', ...p }] : [] };
        }
        if (text.includes('select 1 from pilot.athlete_pathway_checkpoints')) return { rows: [] };
        if (text.trim().startsWith('insert')) {
          insertParams.push(params);
          return { rows: [{ inserted: true }] };
        }
        return { rows: [{}] };
      },
    };
    return fn(tx);
  }),
}));

jest.mock('./access', () => ({
  assertActorCanAccessAthlete: jest.fn(async (_actor: unknown, athleteId: string) => {
    if (athleteId === 'ath-not-theirs') throw new Error('Forbidden: not this coach\'s athlete');
  }),
  accessibleAthleteIds: jest.fn(async () => new Set<string>()),
}));

import * as adultPathway from './adultPathway';
import {
  confirmPathwayCheckpoint,
  getAthletePathway,
  listPathwayStages,
  pathwayAgeBasis,
  placeAthleteOnStage,
} from './adultPathway';

// Noon UTC on 2026-10-04 is the morning of 2026-10-04 at the gym.
const NOW = new Date('2026-10-04T16:00:00Z');
const ORG = 'org-1';

function actor(accountId: string, role: string) {
  return { accountId, role, organizationId: ORG } as never;
}

const coach = actor('acct-coach', 'coach');

beforeEach(() => {
  memberships.clear();
  dobs.clear();
  catalog.clear();
  placements.clear();
  gateRows.length = 0;
  criterionRows.length = 0;
  scorecardNames.clear();
  executed.length = 0;
  insertParams.length = 0;
  for (const key of CATALOG) catalog.add(key);
  memberships.set('acct-coach', 'coach');
  dobs.set('ath-adult', '1990-05-01');
  dobs.set('ath-minor', '2012-05-01');
  dobs.set('ath-no-dob', null);
  dobs.set('ath-not-theirs', '1990-05-01');
});

const inserts = () => executed.filter((t) => t.trim().startsWith('insert'));
// Insert params: org, placement id, athlete, stage, lane, note, account, role.
const placed = (i = 0) => ({ stage: insertParams[i][3], lane: insertParams[i][4], note: insertParams[i][5] });

describe('pathwayAgeBasis (OD-2026-10-04-010)', () => {
  it('an adult, an under-18, and an unknown or unreadable dob, each named', () => {
    expect(pathwayAgeBasis('1990-05-01', NOW)).toBe('adult');
    expect(pathwayAgeBasis('2012-05-01', NOW)).toBe('under_18');
    expect(pathwayAgeBasis(null, NOW)).toBe('no_date_of_birth');
    expect(pathwayAgeBasis('not a date', NOW)).toBe('no_date_of_birth');
  });

  it('turns adult on the 18th birthday in the gym timezone, not before', () => {
    expect(pathwayAgeBasis('2008-10-04', NOW)).toBe('adult');
    expect(pathwayAgeBasis('2008-10-05', NOW)).toBe('under_18');
  });

  it('uses the gym-local day, not the UTC day, near midnight', () => {
    // 02:00 UTC on 5 October is still the evening of 4 October in the gym.
    const lateEvening = new Date('2026-10-05T02:00:00Z');
    expect(pathwayAgeBasis('2008-10-05', lateEvening)).toBe('under_18');
    expect(pathwayAgeBasis('2008-10-04', lateEvening)).toBe('adult');
  });
});

describe('which stages (D1, P3)', () => {
  it("places on an active stage of this gym's catalog, read inside the write", async () => {
    await placeAthleteOnStage({ actor: coach, athleteId: 'ath-adult', stageKey: 'AM3', now: NOW });
    expect(placed()).toEqual({ stage: 'AM3', lane: 'standard', note: '' });
  });

  it('refuses a stage the catalog does not hold, and writes nothing', async () => {
    catalog.delete('PR5');
    await expect(placeAthleteOnStage({ actor: coach, athleteId: 'ath-adult', stageKey: 'PR5', now: NOW }))
      .rejects.toMatchObject({ code: 'PATHWAY_INVALID' });
    expect(inserts()).toHaveLength(0);
  });

  it('refuses a malformed key before touching the database', async () => {
    for (const stageKey of ['', 'youth', 't1', 'T', 'T1; drop', 'ABCDEFGHI1']) {
      await expect(placeAthleteOnStage({ actor: coach, athleteId: 'ath-adult', stageKey, now: NOW }))
        .rejects.toMatchObject({ code: 'PATHWAY_INVALID' });
    }
    expect(executed).toHaveLength(0);
  });

  it('takes an old adult key through D2', async () => {
    await placeAthleteOnStage({ actor: coach, athleteId: 'ath-adult', stageKey: 'intermediate', now: NOW });
    expect(placed().stage).toBe('T2');
  });

  it('reads a placement as stored, with the age basis and the stage list', async () => {
    placements.set('ath-minor', { placement_id: 'pl-1', stage_key: 'AM2', lane: 'standard' });
    const reading = await getAthletePathway(coach, 'ath-minor', NOW);
    expect(reading.current?.stage_key).toBe('AM2');
    expect(reading.history.map((p) => p.stage_key)).toEqual(['AM2']);
    expect(reading.ageBasis).toBe('under_18');
    expect(reading.stages.map((s) => s.stage_key)).toEqual(CATALOG);
  });

  it('the stage list is for staff with a membership here only', async () => {
    await expect(listPathwayStages(coach)).resolves.toHaveLength(CATALOG.length);
    memberships.set('acct-p', 'parent');
    await expect(listPathwayStages(actor('acct-p', 'parent'))).rejects.toMatchObject({ code: 'PATHWAY_NOT_PERMITTED' });
    await expect(listPathwayStages(actor('acct-elsewhere', 'coach'))).rejects.toMatchObject({ code: 'PATHWAY_NOT_PERMITTED' });
  });
});

describe('the lane (P3)', () => {
  it('defaults to standard and takes non_contact', async () => {
    await placeAthleteOnStage({ actor: coach, athleteId: 'ath-adult', stageKey: 'T1', lane: 'non_contact', now: NOW });
    expect(placed().lane).toBe('non_contact');
  });

  it('refuses any other lane before touching the database', async () => {
    for (const lane of ['contact', 'Standard', 'none']) {
      await expect(placeAthleteOnStage({ actor: coach, athleteId: 'ath-adult', stageKey: 'T1', lane, now: NOW }))
        .rejects.toMatchObject({ code: 'PATHWAY_INVALID' });
    }
    expect(executed).toHaveLength(0);
  });

  it('the same stage in the same lane is refused; in the other lane it replaces', async () => {
    placements.set('ath-adult', { placement_id: 'pl-1', stage_key: 'T1', lane: 'standard' });
    await expect(placeAthleteOnStage({ actor: coach, athleteId: 'ath-adult', stageKey: 'T1', now: NOW }))
      .rejects.toMatchObject({ code: 'PATHWAY_ALREADY_PLACED' });
    expect(inserts()).toHaveLength(0);
    await placeAthleteOnStage({ actor: coach, athleteId: 'ath-adult', stageKey: 'T1', lane: 'non_contact', now: NOW });
    expect(executed.some((t) => t.includes("end_reason = 'replaced'"))).toBe(true);
    expect(placed()).toMatchObject({ stage: 'T1', lane: 'non_contact' });
  });

  it('an old placement counts as its spine stage when deciding "already placed"', async () => {
    placements.set('ath-adult', { placement_id: 'pl-1', stage_key: 'foundation', lane: 'standard' });
    await expect(placeAthleteOnStage({ actor: coach, athleteId: 'ath-adult', stageKey: 'T1', now: NOW }))
      .rejects.toMatchObject({ code: 'PATHWAY_ALREADY_PLACED' });
  });
});

describe('the reason D3 asks for', () => {
  it.each(['ath-minor', 'ath-no-dob'])('%s on a stage outside the list: refused without a reason, saved with one', async (athleteId) => {
    for (const note of [undefined, '', '   ']) {
      await expect(placeAthleteOnStage({ actor: coach, athleteId, stageKey: 'T1', note, now: NOW }))
        .rejects.toMatchObject({ code: 'PATHWAY_REASON_REQUIRED' });
    }
    expect(inserts()).toHaveLength(0);
    await placeAthleteOnStage({ actor: coach, athleteId, stageKey: 'T1', note: '  Spars with adults; guardian agreed.  ', now: NOW });
    expect(placed().note).toBe('Spars with adults; guardian agreed.');
  });

  it.each(['Y1', 'Y3', 'Y5', 'FT1', 'RC1'])('an under-18 on %s needs no reason', async (stageKey) => {
    await placeAthleteOnStage({ actor: coach, athleteId: 'ath-minor', stageKey, now: NOW });
    expect(inserts()).toHaveLength(1);
  });

  it('an adult needs no reason on any stage', async () => {
    await placeAthleteOnStage({ actor: coach, athleteId: 'ath-adult', stageKey: 'PR5', now: NOW });
    expect(inserts()).toHaveLength(1);
  });

  it('reads the date of birth inside the write, with the athlete row locked', async () => {
    await placeAthleteOnStage({ actor: coach, athleteId: 'ath-adult', stageKey: 'T2', now: NOW });
    const athleteRead = executed.find((t) => t.includes('from pilot.athletes'));
    expect(athleteRead).toMatch(/for update/);
  });

  it('a lane change on the same stage keeps the reason on file; a new one replaces it', async () => {
    placements.set('ath-minor', { placement_id: 'pl-1', stage_key: 'T2', lane: 'standard', coach_note: 'Spars with adults.' });
    await placeAthleteOnStage({ actor: coach, athleteId: 'ath-minor', stageKey: 'T2', lane: 'non_contact', now: NOW });
    expect(placed(0)).toMatchObject({ stage: 'T2', lane: 'non_contact', note: 'Spars with adults.' });
    await placeAthleteOnStage({ actor: coach, athleteId: 'ath-minor', stageKey: 'T2', lane: 'non_contact', note: 'Hand injury.', now: NOW });
    expect(placed(1).note).toBe('Hand injury.');
  });

  it('a lane change asks for the reason when none is on file, and a move to another stage never carries it', async () => {
    placements.set('ath-minor', { placement_id: 'pl-1', stage_key: 'T2', lane: 'standard', coach_note: '' });
    await expect(placeAthleteOnStage({ actor: coach, athleteId: 'ath-minor', stageKey: 'T2', lane: 'non_contact', now: NOW }))
      .rejects.toMatchObject({ code: 'PATHWAY_REASON_REQUIRED' });
    placements.set('ath-minor', { placement_id: 'pl-1', stage_key: 'T1', lane: 'standard', coach_note: 'Spars with adults.' });
    await expect(placeAthleteOnStage({ actor: coach, athleteId: 'ath-minor', stageKey: 'T2', now: NOW }))
      .rejects.toMatchObject({ code: 'PATHWAY_REASON_REQUIRED' });
    expect(inserts()).toHaveLength(0);
  });

  it('holds the catalog stage row until the placement commits', async () => {
    await placeAthleteOnStage({ actor: coach, athleteId: 'ath-adult', stageKey: 'T2', now: NOW });
    const stageRead = executed.find((t) => t.includes('from pilot.pathway_stages'));
    expect(stageRead).toMatch(/for share/);
  });
});

describe('goals (D2; no age rule)', () => {
  it('a goal ticked under a spine stage is stored under its goal set', async () => {
    await confirmPathwayCheckpoint({ actor: coach, athleteId: 'ath-adult', stageKey: 'T1', goalKey: 'footwork' });
    expect(insertParams[0][3]).toBe('foundation');
    await confirmPathwayCheckpoint({ actor: coach, athleteId: 'ath-adult', stageKey: 'AM2', goalKey: 'elite_competition' });
    expect(insertParams[1][3]).toBe('elite');
  });

  it('a minor or an athlete with no date of birth may have a goal ticked', async () => {
    await confirmPathwayCheckpoint({ actor: coach, athleteId: 'ath-minor', stageKey: 'T1', goalKey: 'footwork' });
    await confirmPathwayCheckpoint({ actor: coach, athleteId: 'ath-no-dob', stageKey: 'foundation', goalKey: 'stance_guard' });
    expect(inserts()).toHaveLength(2);
  });

  it('refuses a goal under the wrong stage, or a stage with no goals, before touching the database', async () => {
    for (const [stageKey, goalKey] of [['T1', 'own_style'], ['Y1', 'footwork'], ['AM3', 'film_study']]) {
      await expect(confirmPathwayCheckpoint({ actor: coach, athleteId: 'ath-adult', stageKey, goalKey }))
        .rejects.toMatchObject({ code: 'PATHWAY_INVALID' });
    }
    expect(executed).toHaveLength(0);
  });
});

describe('the minor allowance is gone (D3; Overwatch Q3 on PR #2308)', () => {
  it('no allowance function is left, and no call reads or writes the allowance table', async () => {
    expect(Object.keys(adultPathway)).not.toEqual(expect.arrayContaining(['grantMinorAllowance']));
    expect(Object.keys(adultPathway)).not.toEqual(expect.arrayContaining(['withdrawMinorAllowance']));
    await placeAthleteOnStage({ actor: coach, athleteId: 'ath-minor', stageKey: 'Y2', now: NOW });
    await confirmPathwayCheckpoint({ actor: coach, athleteId: 'ath-minor', stageKey: 'T1', goalKey: 'footwork' });
    await getAthletePathway(coach, 'ath-minor', NOW);
    expect(executed.length).toBeGreaterThan(0);
    expect(executed.some((t) => t.includes('athlete_pathway_minor_allowances'))).toBe(false);
  });
});

describe('who may write (OD-2026-10-04-019)', () => {
  const place = (a: never, athleteId = 'ath-adult') =>
    placeAthleteOnStage({ actor: a, athleteId, stageKey: 'T1', now: NOW });

  it.each(['coach', 'organization_admin', 'admin'])('a %s membership here may write, recorded under that role', async (role) => {
    memberships.set('acct-x', role);
    await place(actor('acct-x', role));
    expect(insertParams).toHaveLength(1);
    expect(insertParams[0].at(-1)).toBe(role);
  });

  it.each(['athlete', 'parent', 'volunteer', 'board', 'platform_owner'])('a %s may not, and nothing is written', async (role) => {
    memberships.set('acct-y', role);
    await expect(place(actor('acct-y', role))).rejects.toMatchObject({ code: 'PATHWAY_NOT_PERMITTED' });
    await expect(confirmPathwayCheckpoint({ actor: actor('acct-y', role), athleteId: 'ath-adult', stageKey: 'T1', goalKey: 'footwork' }))
      .rejects.toMatchObject({ code: 'PATHWAY_NOT_PERMITTED' });
    expect(inserts()).toHaveLength(0);
  });

  it('a coach by home role with no active membership here may not', async () => {
    await expect(place(actor('acct-elsewhere', 'coach'))).rejects.toMatchObject({ code: 'PATHWAY_NOT_PERMITTED' });
  });

  it('records the membership role here, not the home role', async () => {
    // An organization_admin of another gym holding only a coach membership here.
    memberships.set('acct-z', 'coach');
    await place(actor('acct-z', 'organization_admin'));
    expect(insertParams[0].at(-1)).toBe('coach');
  });

  it("a coach may not write for an athlete who is not theirs", async () => {
    await expect(place(coach, 'ath-not-theirs')).rejects.toMatchObject({ code: 'PATHWAY_NOT_PERMITTED' });
    expect(inserts()).toHaveLength(0);
  });
});

describe('the current stage\'s gates and criteria (28A-F4; read only)', () => {
  const gate = (org: string, id: string, stage: string, kind: string, active = true) =>
    gateRows.push({ organization_id: org, gate_id: id, stage_key: stage, gate_kind: kind, active_flag: active });
  const criterion = (org: string, gateId: string, id: string, extra: Row = {}) =>
    criterionRows.push({ organization_id: org, gate_id: gateId, criterion_id: id, ordinal: 1, kind: 'text', active_flag: true, ...extra });

  beforeEach(() => {
    placements.set('ath-adult', { placement_id: 'pl-1', stage_key: 'T1', lane: 'standard' });
    gate(ORG, 'pgt_a', 'T1', 'exit');
    gate(ORG, 'pgt_b', 'T2', 'entry');
    gate('org-2', 'pgt_c', 'T1', 'exit');
    gate(ORG, 'pgt_d', 'T1', 'entry', false);
    criterion(ORG, 'pgt_a', 'pgc_1', { criterion_text: 'Keeps a guard' });
    criterion('org-2', 'pgt_c', 'pgc_2', { criterion_text: 'Another gym only' });
    criterion(ORG, 'pgt_a', 'pgc_3', { ordinal: 2, kind: 'scorecard_min', scorecard_item_ids: ['sci_1', 'sci_gone'], min_score: 3, contexts: ['drill'] });
    scorecardNames.set('sci_1', 'Footwork');
  });

  it('returns only this organization\'s active gates of the current stage, with their criteria', async () => {
    const reading = await getAthletePathway(coach, 'ath-adult', NOW);
    expect(reading.gates.map((g) => g.gate_id)).toEqual(['pgt_a']);
    expect(reading.gates[0].criteria.map((c) => c.criterion_id)).toEqual(['pgc_1', 'pgc_3']);
    expect(reading.gates[0].criteria[0].criterion_text).toBe('Keeps a guard');
  });

  it('names scorecard items from the catalog and skips one that is missing instead of inventing it', async () => {
    const reading = await getAthletePathway(coach, 'ath-adult', NOW);
    expect(reading.gates[0].criteria[1].scorecard_item_names).toEqual(['Footwork']);
    expect(reading.gates[0].criteria[1].scorecard_items_unnamed).toBe(1);
  });

  it('an old adult key reads through D2 (foundation is T1)', async () => {
    placements.set('ath-adult', { placement_id: 'pl-1', stage_key: 'foundation', lane: 'standard' });
    const reading = await getAthletePathway(coach, 'ath-adult', NOW);
    expect(reading.gates.map((g) => g.gate_id)).toEqual(['pgt_a']);
  });

  it('no placement gives no gates, and no gate query runs', async () => {
    placements.clear();
    executed.length = 0;
    const reading = await getAthletePathway(coach, 'ath-adult', NOW);
    expect(reading.gates).toEqual([]);
    expect(executed.some((t) => t.includes('pathway_gates'))).toBe(false);
  });

  it('a stage with no gate rows gives an empty list', async () => {
    placements.set('ath-adult', { placement_id: 'pl-1', stage_key: 'AM3', lane: 'standard' });
    expect((await getAthletePathway(coach, 'ath-adult', NOW)).gates).toEqual([]);
  });

  it('reads only: no insert, update or delete runs, and access is still refused first', async () => {
    executed.length = 0;
    await getAthletePathway(coach, 'ath-adult', NOW);
    expect(executed.filter((t) => /^\s*(insert|update|delete)/i.test(t))).toEqual([]);
    executed.length = 0;
    await expect(getAthletePathway(coach, 'ath-not-theirs', NOW)).rejects.toThrow();
    expect(executed.some((t) => t.includes('pathway_gates'))).toBe(false);
  });
});
