import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { listFamilyInjuries } from '@/src/server/pilot/athleteInjuries';
import { queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import { listReturnToTrainingPlans, listReturnToTrainingSteps } from '@/src/server/pilot/safetyFlags';

jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActorCanAccessAthlete: jest.fn(),
}));

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));

jest.mock('@/src/server/pilot/athleteInjuries', () => ({
  ...jest.requireActual('@/src/server/pilot/athleteInjuries'),
  listFamilyInjuries: jest.fn(),
}));

// The adult check's date-of-birth read and the plan reads (RETURN-1 PR b).
jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('@/src/server/pilot/safetyFlags', () => ({
  ...jest.requireActual('@/src/server/pilot/safetyFlags'),
  listReturnToTrainingPlans: jest.fn(),
  listReturnToTrainingSteps: jest.fn(),
}));

const mockQueryOne = queryOne as jest.Mock;
const mockPlans = listReturnToTrainingPlans as jest.Mock;
const mockSteps = listReturnToTrainingSteps as jest.Mock;
const mockPrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockList = listFamilyInjuries as jest.Mock;

const ORG = 'org-1';
const FAMILY_FIELDS = [
  'body_area',
  'context',
  'expected_return_date',
  'injury_date',
  'injury_id',
  'injury_type',
  'reported_by',
  'returned_on',
];

// A data-layer row WIDER than the projection, as a regression there would
// produce: the route must still send none of the staff fields.
const WIDE_ROW = {
  injury_id: 'inj-1',
  injury_date: '2026-09-01',
  body_area: 'wrist',
  injury_type: 'sprain_strain',
  context: 'training',
  reported_by: 'athlete',
  expected_return_date: '2026-09-10',
  returned_on: null,
  staff_note: 'Coach thinks he exaggerates.',
  recorded_by_account_id: 'acct-coach-1',
  updated_by_account_id: 'acct-coach-1',
  linked_hold_id: 'hold-1',
  organization_id: ORG,
};

function as(role: string, athleteId: string | null = null) {
  mockPrincipal.mockResolvedValue({ accountId: `acct-${role}`, role, organizationId: ORG, athleteId });
}

function req(query = '') {
  return new NextRequest(`http://localhost/api/pilot/athlete/injuries${query}`);
}

beforeEach(() => {
  jest.resetAllMocks();
  mockAccess.mockResolvedValue(undefined);
  mockList.mockResolvedValue([WIDE_ROW]);
  // No date of birth on file unless a test says otherwise: a minor.
  mockQueryOne.mockResolvedValue({ dob: null });
  mockPlans.mockResolvedValue([]);
  mockSteps.mockResolvedValue([]);
});

describe.each(['coach', 'organization_admin', 'admin', 'platform_owner', 'board', 'volunteer', 'staff'])(
  'role %s',
  (role) => {
    test('is refused before anything is read', async () => {
      as(role);
      const res = await GET(req('?athlete_id=ATH-1'));
      expect(res.status).toBe(403);
      expect(mockAccess).not.toHaveBeenCalled();
      expect(mockList).not.toHaveBeenCalled();
    });
  },
);

describe('an athlete', () => {
  test('reads only their own record, whatever athlete_id the URL names, with no staff field', async () => {
    as('athlete', 'ATH-SELF');
    const res = await GET(req('?athlete_id=ATH-OTHER'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(mockAccess).toHaveBeenCalledWith(expect.objectContaining({ role: 'athlete' }), 'ATH-SELF');
    expect(mockList).toHaveBeenCalledWith(ORG, 'ATH-SELF');
    const body = await res.json();
    expect(Object.keys(body.injuries[0]).sort()).toEqual(FAMILY_FIELDS);
    expect(JSON.stringify(body)).not.toContain('exaggerates');
  });

  test('an account with no athlete record is a 400 and nothing is read', async () => {
    as('athlete', null);
    expect((await GET(req())).status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('a refused athlete (record deleted) gets 403, not an empty list', async () => {
    as('athlete', 'ATH-SELF');
    mockAccess.mockRejectedValue(new Error('Forbidden: athlete does not belong to organization'));
    expect((await GET(req())).status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe('a parent', () => {
  test('reads a linked child with no staff field', async () => {
    as('parent');
    const res = await GET(req('?athlete_id=ATH-CHILD'));
    expect(res.status).toBe(200);
    expect(mockAccess).toHaveBeenCalledWith(expect.objectContaining({ role: 'parent' }), 'ATH-CHILD');
    const body = await res.json();
    expect(Object.keys(body.injuries[0]).sort()).toEqual(FAMILY_FIELDS);
    expect(JSON.stringify(body)).not.toContain('exaggerates');
    expect(JSON.stringify(body)).not.toContain('acct-coach-1');
  });

  test('is refused a child they are not linked to, and nothing is read', async () => {
    as('parent');
    mockAccess.mockRejectedValue(new Error('Forbidden: parent not linked to athlete'));
    const res = await GET(req('?athlete_id=ATH-NOT-MINE'));
    expect(res.status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('must name the child', async () => {
    as('parent');
    expect((await GET(req())).status).toBe(400);
    expect(mockAccess).not.toHaveBeenCalled();
  });
});

// RETURN-1 PR b (25E-F1; Overwatch ruling in the lane brief, Q1 A on #2664): an
// adult athlete reads their own return-to-training plans, by allowlist.
describe('an adult athlete\'s own return-to-training plans', () => {
  const ADULT_DOB = '1990-04-02';
  // Rows WIDER than what may leave, with every staff field planted.
  const PLAN = {
    organization_id: ORG, plan_id: 'plan-1', athlete_id: 'ATH-SELF', triggering_event: 'confirmed_concussion',
    event_date: '2026-09-01', authority_source: 'Dr. Reyes, sports medicine', rest_period_days: 14,
    earliest_return_date: '2026-09-15', medical_clearance_on_file: true, entered_by_account_id: 'acct-coach-1',
    entered_by_role: 'coach', entered_at: new Date('2026-09-01T15:00:00Z'), status: 'active',
    note: 'Staff only: parent worried about school.',
  };
  const STEP = {
    organization_id: ORG, plan_id: 'plan-1', permitted_scale_level: null, advanced_by_account_id: null,
    advanced_at: null, advancement_note: null,
  };
  const WEEK1 = {
    ...STEP, step_id: 'step-1', week_number: 1, intensity_label: 'Walking and light bike', permitted_contact: 'none',
    planned_note: 'Staff only: watch for headaches.',
    // 01:30 UTC on 9/9 is the evening of 9/8 at the gym.
    advanced_at: new Date('2026-09-09T01:30:00Z'), advanced_by_account_id: 'acct-coach-1',
    advancement_note: 'Staff only: no symptoms reported.',
  };
  const WEEK2 = {
    ...STEP, step_id: 'step-2', week_number: 2, intensity_label: 'Bag work only', permitted_contact: 'light_technical',
    permitted_scale_level: 'B', planned_note: '',
  };
  const WEEK3 = { ...STEP, step_id: 'step-3', week_number: 3, intensity_label: 'Pads', permitted_contact: 'conditioned', planned_note: '' };
  const TODAY_BODY = {
    ok: true,
    injuries: [{
      injury_id: 'inj-1', injury_date: '2026-09-01', body_area: 'wrist', injury_type: 'sprain_strain', context: 'training',
      reported_by: 'athlete', expected_return_date: '2026-09-10', returned_on: null,
    }],
  };

  function adult() {
    as('athlete', 'ATH-SELF');
    mockQueryOne.mockResolvedValue({ dob: ADULT_DOB });
  }

  test('an adult gets their plans with only the allowlisted fields: weeks, the coach\'s ceiling words, contact, scale, done day and this week', async () => {
    adult();
    mockPlans.mockResolvedValue([PLAN, { ...PLAN, plan_id: 'plan-0', triggering_event: 'injury', event_date: '2026-05-01', status: 'completed' }]);
    mockSteps.mockImplementation(async (_org: string, planId: string) =>
      (planId === 'plan-1' ? [WEEK3, WEEK1, WEEK2] : [{ ...WEEK1, plan_id: 'plan-0' }]));

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(mockQueryOne.mock.calls[0][1]).toEqual([ORG, 'ATH-SELF']);
    expect(mockPlans).toHaveBeenCalledWith(ORG, { athleteId: 'ATH-SELF' });
    expect(body.injuries).toEqual(TODAY_BODY.injuries);
    expect(body.return_plans).toEqual([
      {
        triggering_event: 'confirmed_concussion', event_date: '2026-09-01', status: 'active',
        stages: [
          { week_number: 1, intensity_label: 'Walking and light bike', permitted_contact: 'none', permitted_scale_level: null, done_on: '2026-09-08', current: false },
          { week_number: 2, intensity_label: 'Bag work only', permitted_contact: 'light_technical', permitted_scale_level: 'B', done_on: null, current: true },
          { week_number: 3, intensity_label: 'Pads', permitted_contact: 'conditioned', permitted_scale_level: null, done_on: null, current: false },
        ],
      },
      {
        // A finished plan is on no week.
        triggering_event: 'injury', event_date: '2026-05-01', status: 'completed',
        stages: [{ week_number: 1, intensity_label: 'Walking and light bike', permitted_contact: 'none', permitted_scale_level: null, done_on: '2026-09-08', current: false }],
      },
    ]);
    expect(body).not.toHaveProperty('return_plans_unavailable');
    const text = JSON.stringify(body);
    for (const staffOnly of ['Staff only', 'Dr. Reyes', 'acct-', 'plan-', 'step-', 'rest_period', 'clearance', 'authority', '"note"', 'planned_note', 'advancement_note', 'dob', ADULT_DOB]) {
      expect(text).not.toContain(staffOnly);
    }
  });

  test('an adult with no plan gets an empty list', async () => {
    adult();
    expect(await (await GET(req())).json()).toEqual({ ...TODAY_BODY, return_plans: [] });
  });

  // Overwatch's check (2) on #2664: return_plans_unavailable goes to an adult only.
  test('a plan read that fails for an adult sends return_plans_unavailable, with the injuries intact', async () => {
    adult();
    mockPlans.mockRejectedValue(new Error('connection reset'));
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...TODAY_BODY, return_plans_unavailable: true });

    mockPlans.mockResolvedValue([PLAN]);
    mockSteps.mockRejectedValue(new Error('connection reset'));
    expect(await (await GET(req())).json()).toEqual({ ...TODAY_BODY, return_plans_unavailable: true });
  });

  test('for a minor no plan is read, so a failing plan read can never send return_plans_unavailable', async () => {
    as('athlete', 'ATH-SELF');
    mockQueryOne.mockResolvedValue({ dob: '2009-06-01' });
    mockPlans.mockRejectedValue(new Error('connection reset'));
    expect(await (await GET(req())).json()).toEqual(TODAY_BODY);
    expect(mockPlans).not.toHaveBeenCalled();
  });

  test('an age read that fails sends today\'s answer: nothing says adult, nothing says unavailable', async () => {
    as('athlete', 'ATH-SELF');
    mockQueryOne.mockRejectedValue(new Error('connection reset'));
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(TODAY_BODY);
    expect(mockPlans).not.toHaveBeenCalled();
  });

  // Overwatch's check (1) on #2664: exactly today's answer, with ?past=1 or without
  // (this route reads no past parameter; the loop proves sending it changes nothing).
  test.each([
    ['a minor (17)', { dob: '2009-06-01' }],
    ['a child', { dob: '2016-03-04' }],
    ['an athlete with no date of birth on file', { dob: null }],
    ['an unreadable date of birth', { dob: 'not-a-date' }],
    ['no live athlete row', null],
  ])('%s gets exactly today\'s answer, and no plan is read', async (_name, row) => {
    for (const query of ['', '?past=1']) {
      as('athlete', 'ATH-SELF');
      mockQueryOne.mockResolvedValue(row);
      mockPlans.mockResolvedValue([PLAN]);
      expect(await (await GET(req(query))).json()).toEqual(TODAY_BODY);
    }
    expect(mockPlans).not.toHaveBeenCalled();
  });

  test('a parent gets exactly today\'s answer for an adult child and a minor child alike; no age or plan is read', async () => {
    mockQueryOne.mockResolvedValue({ dob: ADULT_DOB });
    mockPlans.mockResolvedValue([PLAN]);
    for (const query of ['?athlete_id=ATH-ADULT', '?athlete_id=ATH-ADULT&past=1', '?athlete_id=ATH-MINOR&past=1']) {
      as('parent');
      expect(await (await GET(req(query))).json()).toEqual(TODAY_BODY);
    }
    expect(mockQueryOne).not.toHaveBeenCalled();
    expect(mockPlans).not.toHaveBeenCalled();
  });
});
