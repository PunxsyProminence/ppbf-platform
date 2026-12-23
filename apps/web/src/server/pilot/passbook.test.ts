import type { PilotRole } from './contracts';
import { NO_ATHLETE_NOTE_PLACEHOLDER } from '../../shared/sessionNoteSemantics';
import { query, queryOne } from './db';
import {
  getAthletePassbook,
  getCoachPassbookGapQueue,
  getGuardianPassbook,
  passbookObservationNoteTypes,
  PASSBOOK_ATHLETE_NOTE_TYPES,
  PASSBOOK_ATTENDANCE_STATUSES,
  PASSBOOK_GUARDIAN_NOTE_TYPES,
  PASSBOOK_GYM_STATUSES,
  PASSBOOK_STAFF_NOTE_TYPES,
} from './passbook';

jest.mock('./db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

describe('getAthletePassbook', () => {
  test('returns null without reading child tables when the athlete does not exist in the organization', async () => {
    mockQueryOne.mockResolvedValueOnce(null);

    await expect(getAthletePassbook('org-1', 'ath-missing', 'coach')).resolves.toBeNull();

    expect(mockQueryOne).toHaveBeenCalledWith(expect.stringContaining('organization_id = $1 and athlete_id = $2'), ['org-1', 'ath-missing']);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('fails closed when the athlete lookup returns a row from another organization', async () => {
    mockQueryOne.mockResolvedValueOnce({
      organization_id: 'org-2',
      athlete_id: 'ath-1',
      full_name: 'Wrong Organization',
      dob: '2010-05-01',
      weight_class: '125',
      gym_status: 'active',
      active_flag: true,
      coach_id: 'coach-1',
      created_at: '2026-01-01T00:00:00.000Z',
    });

    await expect(getAthletePassbook('org-1', 'ath-1', 'coach')).resolves.toBeNull();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('assembles the existing athlete tables and makes status-domain drift explicit', async () => {
    mockQueryOne.mockResolvedValueOnce({
      organization_id: 'org-1',
      athlete_id: 'ath-1',
      full_name: 'Avery Boxer',
      dob: '2010-05-01',
      weight_class: '125',
      gym_status: ' Active ',
      active_flag: true,
      coach_id: 'coach-1',
      created_at: '2026-01-01T00:00:00.000Z',
      emergency_contact: 'must not leave the data layer',
      pin_hash: 'must not leave the data layer',
    });
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('from pilot.sessions')) return Promise.resolve([
        { organization_id: 'org-1', session_id: 'session-1', date: '2026-08-01', rpe: 7, notes: '', completed_flag: true, medical_private: 'excluded' },
        { organization_id: 'org-2', session_id: 'session-cross-org', date: '2026-08-01', rpe: 1, notes: 'cross-org', completed_flag: true },
      ]);
      if (sql.includes('from pilot.attendance_reconciled')) return Promise.resolve([
        { organization_id: 'org-1', attendance_date: '2026-08-01', status: 'present', source: 'scheduler_attendance' },
        { organization_id: 'org-1', attendance_date: '2026-07-30', status: 'excused', source: 'attendance' },
        { organization_id: 'org-2', attendance_date: '2026-08-02', status: 'present', source: 'attendance' },
      ]);
      if (sql.includes('from pilot.attendance')) return Promise.resolve([
        { organization_id: 'org-1', attendance_date: '2026-07-30', status: 'excused', notes: 'school event' },
      ]);
      if (sql.includes('from pilot.readiness')) return Promise.resolve([{ organization_id: 'org-1', readiness_id: 'ready-1', score: 8, category: 'ready', measured_at: '2026-08-01T12:00:00.000Z', medical_detail: 'excluded' }]);
      if (sql.includes('from pilot.goals')) return Promise.resolve([{ organization_id: 'org-1', goal_id: 'goal-1', title: 'Footwork', target_date: '2026-09-01', metric: 'rounds', status: 'open', private_metadata: 'excluded' }]);
      // note_type 'coach_observation' is intake/domain-upsert's real default
      // for entity_type 'coach_note', not an invented label -- the fixture
      // has to match a writer for the allow-list assertions below to mean
      // anything. The home_barrier row is the guardian-authored one this
      // athlete-audience read must drop even though the mocked query ignores
      // the SQL filter, which is what makes the in-process filter observable.
      if (sql.includes('from pilot.coach_observations')) return Promise.resolve([
        { organization_id: 'org-1', note_id: 'note-1', coach_account_id: 'coach-1', note_type: 'coach_observation', note_text: 'Keep the lead hand home.', created_at: '2026-08-01T12:00:00.000Z', audit_internal: 'excluded' },
        { organization_id: 'org-1', note_id: 'note-home-barrier', coach_account_id: 'parent-account-1', note_type: 'home_barrier', note_text: 'must not appear', created_at: '2026-08-01T12:00:00.000Z' },
        { organization_id: 'org-2', note_id: 'note-cross-org', coach_account_id: 'coach-2', note_type: 'coach_observation', note_text: 'must not appear', created_at: '2026-08-01T12:00:00.000Z' },
      ]);
      if (sql.includes('from pilot.guardian_links')) return Promise.resolve([
        { organization_id: 'org-1', parent_id: 'parent-1', full_name: 'Jordan Boxer', relationship_to_athlete: 'guardian', phone: '555-0100', email: 'private@example.com', account_id: 'parent-account-1' },
        { organization_id: 'org-2', parent_id: 'parent-cross-org', full_name: 'Wrong Guardian', relationship_to_athlete: 'guardian' },
      ]);
      if (sql.includes('from pilot.progression_gaps')) return Promise.resolve([
        { organization_id: 'org-1', gap_id: 'gap-1', gap_type: 'technique', gap_description: 'Drops lead hand', severity: 'medium', detected_from: 'coach_observation', status: 'identified', created_at: '2026-08-01T12:00:00.000Z', detection_data: { private: true } },
        { organization_id: 'org-2', gap_id: 'gap-cross-org', gap_type: 'technique', gap_description: 'must not appear', severity: 'high', detected_from: 'coach_observation', status: 'identified', created_at: '2026-08-01T12:00:00.000Z' },
      ]);
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const result = await getAthletePassbook('org-1', 'ath-1', 'athlete');

    expect(result?.pages.attendance).toEqual([
      expect.objectContaining({ canonical_status: 'present', stamp_code: 'PRESENT', domain_status: 'canonical' }),
      expect.objectContaining({ status: 'excused', canonical_status: null, stamp_code: null, domain_status: 'unsupported' }),
    ]);
    expect(result?.pages.corner).toEqual({
      // Empty, not { account_id: null }. An account_id on this platform is a
      // staff login email unless an admin typed a different one
      // (staffProvisioning.ts:316), and the athlete is not the audience for
      // one. `null` would read as "no coach assigned", which is a different
      // fact and a false one.
      coach: {},
      // #1558: the athlete reads their guardians by name, with no record id
      // (parent_id is `par-` plus an email-shaped account id) -- although the
      // mocked row carries one, which is what makes the projection observable.
      guardians: [{ full_name: 'Jordan Boxer', relationship_to_athlete: 'guardian' }],
      observations: [expect.objectContaining({ note_id: 'note-1', note_text: 'Keep the lead hand home.' })],
    });
    expect(result?.pages.sessions).toHaveLength(1);
    expect(result?.pages.readiness).toHaveLength(1);
    expect(result?.pages.goals).toHaveLength(1);
    expect(result?.pages.progression_gaps).toHaveLength(1);
    expect(Object.keys(result ?? {}).sort()).toEqual(['athlete', 'pages', 'status_domains']);
    expect(Object.keys(result?.athlete ?? {}).sort()).toEqual([
      'active_flag',
      'athlete_id',
      'canonical_gym_status',
      'created_at',
      'dob',
      'full_name',
      'gym_status',
      'gym_status_domain',
      'weight_class',
    ]);
    expect(Object.keys(result?.pages ?? {}).sort()).toEqual([
      'attendance',
      'corner',
      'goals',
      'progression_gaps',
      'readiness',
      'sessions',
    ]);
    expect(Object.keys(result?.pages.corner.guardians[0] ?? {}).sort()).toEqual([
      'full_name',
      'relationship_to_athlete',
    ]);
    expect(JSON.stringify(result)).not.toContain('parent-1');
    expect(Object.keys(result?.pages.sessions[0] ?? {}).sort()).toEqual([
      'completed_flag',
      'date',
      'notes',
      'rpe',
      'session_id',
    ]);
    // No 'notes'. pilot.attendance.notes is already staff-only on both of
    // this column's other readers (attendanceColumnsForReader, used by the
    // domain-get route and getIntakeCaseAggregate); this book was the third
    // reader and never got the split.
    expect(Object.keys(result?.pages.attendance[0] ?? {}).sort()).toEqual([
      'attendance_date',
      'attendance_id',
      'canonical_status',
      'domain_status',
      'stamp_code',
      'status',
    ]);
    expect(Object.keys(result?.pages.readiness[0] ?? {}).sort()).toEqual([
      'category',
      'measured_at',
      'readiness_id',
      'score',
    ]);
    expect(Object.keys(result?.pages.goals[0] ?? {}).sort()).toEqual([
      'goal_id',
      'metric',
      'status',
      'target_date',
      'title',
    ]);
    expect(Object.keys(result?.pages.corner.observations[0] ?? {}).sort()).toEqual([
      'created_at',
      'note_id',
      'note_text',
      'note_type',
    ]);
    // No detected_from: an internal rule name is not family wording (R4).
    expect(Object.keys(result?.pages.progression_gaps[0] ?? {}).sort()).toEqual([
      'created_at',
      'gap_description',
      'gap_id',
      'gap_type',
      'severity',
      'status',
    ]);
    const serialized = JSON.stringify(result);
    for (const excludedKey of [
      'organization_id',
      'emergency_contact',
      'phone',
      'email',
      'pin_hash',
      'login_email',
      'audit_id',
      'audit_internal',
      'medical_private',
      'medical_detail',
      'private_metadata',
      'detection_data',
    ]) {
      expect(serialized).not.toContain(`"${excludedKey}"`);
    }
    expect(serialized).not.toContain('cross-org');
    expect(serialized).not.toContain('must not appear');
    expect(result?.status_domains).toEqual({
      attendance: {
        canonical_values: PASSBOOK_ATTENDANCE_STATUSES,
        unsupported_values: ['excused'],
      },
      gym_status: {
        canonical_values: PASSBOOK_GYM_STATUSES,
        unsupported_value: null,
        note: 'gym_status is a roster membership state, not a stamp code',
      },
    });
    expect(result?.athlete.gym_status_domain).toBe('canonical');
    expect(result?.athlete.canonical_gym_status).toBe('active');
    // Seven reads, plus the separate legacy read for the one legacy-won day (ATTEND-1).
    expect(mockQuery).toHaveBeenCalledTimes(8);
    for (const call of mockQuery.mock.calls) {
      expect(call[0]).toContain('organization_id');
      // Every child read is organization- and athlete-scoped. The
      // coach_observations read carries one parameter more -- the audience's
      // note_type allow-list -- and nothing else may.
      expect(call[1]).toEqual(
        (call[0] as string).includes('from pilot.coach_observations')
          ? ['org-1', 'ath-1', [...PASSBOOK_ATHLETE_NOTE_TYPES]]
          : /from pilot\.attendance\s/.test(call[0] as string)
            ? ['org-1', 'ath-1', ['2026-07-30']]
            : ['org-1', 'ath-1'],
      );
    }
    const childSql = mockQuery.mock.calls.map((call) => call[0] as string);
    for (const table of ['sessions', 'attendance', 'readiness', 'goals', 'coach_observations', 'progression_gaps']) {
      const sql = childSql.find((candidate) => candidate.includes(`from pilot.${table}`));
      expect(sql).toContain('where organization_id = $1 and athlete_id = $2');
    }
    const guardianSql = childSql.find((candidate) => candidate.includes('from pilot.guardian_links')) ?? '';
    expect(guardianSql).toContain('p.organization_id = g.organization_id');
    expect(guardianSql).toContain('where g.organization_id = $1 and g.athlete_id = $2');
  });

  test('reports an unsupported gym membership value without coercing it', async () => {
    mockQueryOne.mockResolvedValueOnce({
      organization_id: 'org-1',
      athlete_id: 'ath-1',
      full_name: 'Avery Boxer',
      dob: '2010-05-01',
      weight_class: '125',
      gym_status: 'paused',
      active_flag: true,
      coach_id: 'coach-1',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    mockQuery.mockResolvedValue([]);

    const result = await getAthletePassbook('org-1', 'ath-1', 'coach');

    expect(result?.athlete.gym_status).toBe('paused');
    expect(result?.athlete.canonical_gym_status).toBeNull();
    expect(result?.athlete.gym_status_domain).toBe('unsupported');
    expect(result?.status_domains.gym_status.unsupported_value).toBe('paused');
  });
});

/*
 * pilot.coach_observations is shared, and this book is readable by the
 * athlete themselves and by every linked guardian. These tests pin who may
 * read which note_type out of it. The mocked `query` returns its rows
 * regardless of the SQL it is handed, so the row-level assertions here
 * exercise the in-process filter, and the separate SQL/parameter assertions
 * pin the database-side one. Both filters have to be present for this block
 * to pass; removing either one turns tests red.
 */
describe('passbook coach_observations note_type scope', () => {
  // Every note_type a writer in this codebase actually files, with its
  // writer named. Grown deliberately: adding a writer means adding a row
  // here and deciding its audience in passbook.ts.
  const EVERY_WRITTEN_NOTE_TYPE = [
    'coach_observation',      // intake/domain-upsert default for 'coach_note'
    'intake_observation',     // intake/review-action promotion default
    'onboarding_observation', // scripts/pilot-shadow-intake-gate.mjs
    'behavior_standard',      // coach/decision-loop, Behavior Note panel
    'parent_message',         // coach/decision-loop, Message Home panel
    'home_barrier',           // parent/barrier-report, GUARDIAN-authored
    'transportation_barrier', // parent/barrier-report, GUARDIAN-authored
  ] as const;

  const BARRIER_TEXT = 'cannot get him there, and things at home are bad';

  function arrangeOneNoteOfEveryType(): void {
    mockQueryOne.mockResolvedValueOnce({
      organization_id: 'org-1',
      athlete_id: 'ath-1',
      full_name: 'Avery Boxer',
      dob: '2010-05-01',
      weight_class: '125',
      gym_status: 'active',
      active_flag: true,
      coach_id: 'coach-1',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    mockQuery.mockImplementation((sql: string) => Promise.resolve(
      sql.includes('from pilot.coach_observations')
        ? EVERY_WRITTEN_NOTE_TYPE.map((noteType, index) => ({
          organization_id: 'org-1',
          note_id: `note-${index}`,
          coach_account_id: noteType.endsWith('_barrier') ? 'parent-account-1' : 'coach-1',
          note_type: noteType,
          note_text: noteType.endsWith('_barrier') ? BARRIER_TEXT : `text for ${noteType}`,
          created_at: '2026-08-01T12:00:00.000Z',
        }))
        : [],
    ));
  }

  function observationSqlCall(): [string, unknown[]] {
    const call = mockQuery.mock.calls.find((entry) => (entry[0] as string).includes('from pilot.coach_observations'));
    if (!call) throw new Error('coach_observations was never queried');
    return [call[0] as string, call[1] as unknown[]];
  }

  test.each([
    ['athlete', ['coach_observation']],
    ['parent', ['coach_observation', 'parent_message']],
    ['coach', [...EVERY_WRITTEN_NOTE_TYPE]],
    ['organization_admin', [...EVERY_WRITTEN_NOTE_TYPE]],
    ['admin', [...EVERY_WRITTEN_NOTE_TYPE]],
    ['volunteer', []],
    ['staff', []],
    ['board', []],
    ['platform_owner', []],
  ] as Array<[PilotRole, string[]]>)('a %s reads exactly its allowed note types out of the shared table', async (role, expected) => {
    arrangeOneNoteOfEveryType();

    const result = await getAthletePassbook('org-1', 'ath-1', role);

    expect((result?.pages.corner.observations ?? []).map((note) => note.note_type).sort())
      .toEqual([...expected].sort());
  });

  test.each(['athlete', 'parent'] as PilotRole[])(
    'a guardian-authored barrier report never reaches a %s, text or label',
    async (role) => {
      arrangeOneNoteOfEveryType();

      const result = await getAthletePassbook('org-1', 'ath-1', role);
      const serialized = JSON.stringify(result);

      expect(serialized).not.toContain(BARRIER_TEXT);
      expect(serialized).not.toContain('home_barrier');
      expect(serialized).not.toContain('transportation_barrier');
    },
  );

  test('a behavior note and a coach-to-guardian message stay off the athlete page', async () => {
    arrangeOneNoteOfEveryType();

    const result = await getAthletePassbook('org-1', 'ath-1', 'athlete');
    const noteTypes = (result?.pages.corner.observations ?? []).map((note) => note.note_type);

    expect(noteTypes).not.toContain('behavior_standard');
    expect(noteTypes).not.toContain('parent_message');
    expect(noteTypes).not.toContain('intake_observation');
    expect(noteTypes).not.toContain('onboarding_observation');
  });

  test.each([
    ['athlete', PASSBOOK_ATHLETE_NOTE_TYPES],
    ['parent', PASSBOOK_GUARDIAN_NOTE_TYPES],
    ['coach', PASSBOOK_STAFF_NOTE_TYPES],
    ['volunteer', []],
  ] as Array<[PilotRole, readonly string[]]>)(
    'the %s read is scoped in the database too, not only in process',
    async (role, allowed) => {
      arrangeOneNoteOfEveryType();

      await getAthletePassbook('org-1', 'ath-1', role);
      const [sql, params] = observationSqlCall();

      expect(sql).toContain('and note_type = any($3::text[])');
      expect(params).toEqual(['org-1', 'ath-1', [...allowed]]);
    },
  );

  test('a note filed under an unrecognized label reaches nobody, including staff', async () => {
    mockQueryOne.mockResolvedValueOnce({
      organization_id: 'org-1',
      athlete_id: 'ath-1',
      full_name: 'Avery Boxer',
      dob: '2010-05-01',
      weight_class: '125',
      gym_status: 'active',
      active_flag: true,
      coach_id: 'coach-1',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    mockQuery.mockImplementation((sql: string) => Promise.resolve(
      sql.includes('from pilot.coach_observations')
        ? [
          // Free text: intake/domain-upsert stores whatever note_type the
          // caller sends, and '' survives `not null`. Neither is on a list.
          { organization_id: 'org-1', note_id: 'note-invented', coach_account_id: 'coach-1', note_type: 'safeguarding_concern', note_text: 'must not appear', created_at: '2026-08-01T12:00:00.000Z' },
          { organization_id: 'org-1', note_id: 'note-unlabelled', coach_account_id: 'coach-1', note_type: '', note_text: 'must not appear', created_at: '2026-08-01T12:00:00.000Z' },
        ]
        : [],
    ));

    const result = await getAthletePassbook('org-1', 'ath-1', 'coach');

    expect(result?.pages.corner.observations).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('must not appear');
  });
});

describe('passbookObservationNoteTypes', () => {
  test('the athlete list is exactly the coaching note about their own training', () => {
    expect([...PASSBOOK_ATHLETE_NOTE_TYPES]).toEqual(['coach_observation']);
  });

  test('the guardian list adds only the message addressed to them', () => {
    expect([...PASSBOOK_GUARDIAN_NOTE_TYPES].sort()).toEqual(['coach_observation', 'parent_message']);
  });

  test('neither the athlete nor the guardian list carries a guardian-authored barrier type', () => {
    for (const barrierType of ['home_barrier', 'transportation_barrier']) {
      expect(PASSBOOK_ATHLETE_NOTE_TYPES).not.toContain(barrierType);
      // A guardian read here is EVERY linked guardian, not the author, so a
      // read-back of one guardian's report would disclose it to the other.
      expect(PASSBOOK_GUARDIAN_NOTE_TYPES).not.toContain(barrierType);
      expect(PASSBOOK_STAFF_NOTE_TYPES).toContain(barrierType);
    }
  });

  test('a message to the athlete (FC-06) is on the staff list only, not the athlete or guardian list', () => {
    // Staff already read these through /api/pilot/coach/athlete-messages; the
    // athlete and guardians read them through their own inboxes, not here.
    expect(PASSBOOK_STAFF_NOTE_TYPES).toContain('athlete_message');
    expect(PASSBOOK_ATHLETE_NOTE_TYPES).not.toContain('athlete_message');
    expect(PASSBOOK_GUARDIAN_NOTE_TYPES).not.toContain('athlete_message');
  });

  test('an unrecognized role resolves to no note types rather than to the widest list', () => {
    for (const role of ['board', 'platform_owner', 'volunteer', 'staff'] as PilotRole[]) {
      expect(passbookObservationNoteTypes(role)).toEqual([]);
    }
  });

  test("the legacy 'admin' alias resolves to the same list as organization_admin", () => {
    expect(passbookObservationNoteTypes('admin')).toEqual(passbookObservationNoteTypes('organization_admin'));
  });
});

describe('getCoachPassbookGapQueue', () => {
  test('scopes a coach queue to the athletes the coach reaches and includes attendance context', async () => {
    mockQuery.mockResolvedValueOnce([
      {
        organization_id: 'org-1', gap_id: 'gap-assigned', gap_type: 'technique', gap_description: 'assigned',
        severity: 'high', detected_from: 'attendance', status: 'identified', created_at: '2026-08-01T00:00:00.000Z',
        athlete_id: 'ath-1', athlete_name: 'Assigned Athlete', coach_id: 'coach-1', last_attended_on: '2026-07-01',
        recorded_absences_since_last_visit: 3, detection_data: { private: true },
      },
      {
        organization_id: 'org-1', gap_id: 'gap-unassigned', gap_type: 'technique', gap_description: 'unassigned',
        severity: 'high', detected_from: 'attendance', status: 'identified', created_at: '2026-08-01T00:00:00.000Z',
        athlete_id: 'ath-2', athlete_name: 'Unassigned Athlete', coach_id: 'coach-2', last_attended_on: null,
        recorded_absences_since_last_visit: 4,
      },
      {
        organization_id: 'org-2', gap_id: 'gap-cross-org', gap_type: 'technique', gap_description: 'cross-org',
        severity: 'critical', detected_from: 'attendance', status: 'identified', created_at: '2026-08-01T00:00:00.000Z',
        athlete_id: 'ath-3', athlete_name: 'Other Organization', coach_id: 'coach-1', last_attended_on: null,
        recorded_absences_since_last_visit: 9,
      },
    ]);

    const result = await getCoachPassbookGapQueue('org-1', ['ath-1', 'ath-3']);

    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining('and ($2::text[] is null or a.athlete_id = any($2::text[]))'),
      ['org-1', ['ath-1', 'ath-3']],
    );
    const sql = mockQuery.mock.calls[0][0] as string;
    expect(sql).toContain("g.status not in ('completed', 'deferred')");
    expect(sql).toContain('join pilot.athletes a');
    expect(sql).toContain('a.organization_id = g.organization_id');
    expect(sql).toContain('where g.organization_id = $1');
    expect(sql).toContain('from pilot.attendance_reconciled');
    expect(sql).toContain("status = 'present'");
    expect(sql).toContain("status = 'absent'");
    expect(sql.match(/organization_id = g\.organization_id/g)).toHaveLength(3);
    expect(result).toEqual([
      {
        gap_id: 'gap-assigned', gap_type: 'technique', gap_description: 'assigned', severity: 'high',
        detected_from: 'attendance', status: 'identified', created_at: '2026-08-01T00:00:00.000Z',
        athlete_id: 'ath-1', athlete_name: 'Assigned Athlete', coach_id: 'coach-1',
        last_attended_on: '2026-07-01', recorded_absences_since_last_visit: 3,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('organization_id');
    expect(JSON.stringify(result)).not.toContain('detection_data');
  });

  test('uses null coach scope for an organization-wide admin queue while retaining organization isolation', async () => {
    mockQuery.mockResolvedValueOnce([
      {
        organization_id: 'org-1', gap_id: 'gap-org-1', gap_type: 'technique', gap_description: 'same org',
        severity: 'medium', detected_from: 'attendance', status: 'identified', created_at: '2026-08-01T00:00:00.000Z',
        athlete_id: 'ath-1', athlete_name: 'Same Organization', coach_id: 'coach-2', last_attended_on: null,
        recorded_absences_since_last_visit: 2,
      },
      {
        organization_id: 'org-2', gap_id: 'gap-org-2', gap_type: 'technique', gap_description: 'other org',
        severity: 'critical', detected_from: 'attendance', status: 'identified', created_at: '2026-08-01T00:00:00.000Z',
        athlete_id: 'ath-2', athlete_name: 'Other Organization', coach_id: 'coach-2', last_attended_on: null,
        recorded_absences_since_last_visit: 9,
      },
    ]);

    const result = await getCoachPassbookGapQueue('org-1', null);

    expect(mockQuery).toHaveBeenCalledWith(expect.any(String), ['org-1', null]);
    expect(result.map((item) => item.gap_id)).toEqual(['gap-org-1']);
  });
});

/**
 * THE THIRD READER OF TWO STAFF-ONLY FIELDS.
 *
 * The note_type work above answers which ROWS belong in this book. It has
 * never answered which COLUMNS, and this book is opened by the athlete
 * themself and by every linked guardian.
 *
 * pilot.attendance.notes is already staff-only on both of its other readers
 * -- the domain-get route and getIntakeCaseAggregate, through
 * attendanceColumnsForReader. This book was the third and never got it.
 *
 * The account identifiers are the sharper half. staffProvisioning.ts:316
 * resolves an account_id as `existing?.account_id || accountIdHint ||
 * loginEmail`, and the admin invite route supplies the hint only when an
 * admin typed one, so on this platform an account_id IS a staff member's
 * login email unless somebody chose otherwise. This book handed one to a
 * family three times over: on every observation, on the athlete row, and
 * again under corner.coach.
 */
describe('the passbook withholds staff-only fields from a family reader', () => {
  const FAMILY_READERS: PilotRole[] = ['athlete', 'parent'];
  const STAFF_READERS: PilotRole[] = ['coach', 'organization_admin', 'admin'];
  /** Free text a child wrote for their coach. Distinctive so it can be hunted
   *  for in the serialized response, which is how it would actually escape. */
  const HUMAN_SESSION_NOTE = 'My wrist hurts when I jab.';

  function arrange(): void {
    mockQueryOne.mockResolvedValueOnce({
      organization_id: 'org-1',
      athlete_id: 'ath-1',
      full_name: 'Avery Boxer',
      dob: '2010-05-01',
      weight_class: '125',
      gym_status: 'active',
      active_flag: true,
      coach_id: 'coach@example.com',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    // The mocked query ignores the SQL, which is what makes the in-process
    // half of each guard observable: every row below carries the staff field
    // whether or not the real query would have selected it.
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('from pilot.attendance_reconciled')) return Promise.resolve([
        { organization_id: 'org-1', attendance_date: '2026-08-01', status: 'present', source: 'attendance' },
      ]);
      if (sql.includes('from pilot.attendance')) return Promise.resolve([
        {
          organization_id: 'org-1',
          attendance_date: '2026-08-01',
          status: 'present',
          notes: 'Arrived upset; welfare lead spoke to them.',
        },
      ]);
      if (sql.includes('from pilot.coach_observations')) return Promise.resolve([
        {
          organization_id: 'org-1',
          note_id: 'note-1',
          coach_account_id: 'coach@example.com',
          note_type: 'coach_observation',
          note_text: 'Keep the lead hand home.',
          created_at: '2026-08-01T12:00:00.000Z',
        },
      ]);
      if (sql.includes('from pilot.sessions')) return Promise.resolve([
        {
          organization_id: 'org-1', session_id: 'session-human', date: '2026-08-03',
          rpe: 6, notes: HUMAN_SESSION_NOTE, completed_flag: true,
        },
        {
          organization_id: 'org-1', session_id: 'session-placeholder', date: '2026-08-02',
          rpe: null, notes: NO_ATHLETE_NOTE_PLACEHOLDER, completed_flag: true,
        },
        {
          organization_id: 'org-1', session_id: 'session-auto', date: '2026-08-01',
          rpe: 4, notes: 'Auto check-in readiness GREEN', completed_flag: false,
        },
        {
          organization_id: 'org-1', session_id: 'session-blank', date: '2026-07-31',
          rpe: 3, notes: '   ', completed_flag: true,
        },
      ]);
      return Promise.resolve([]);
    });
  }

  const sessionSql = () => String(
    mockQuery.mock.calls.find(([sql]) => String(sql).includes('from pilot.sessions'))?.[0] ?? '',
  );
  const sessionById = (result: Awaited<ReturnType<typeof getAthletePassbook>>, id: string) =>
    result?.pages.sessions.find((entry) => entry.session_id === id);

  /* REACH A REAL ENTRY BEFORE ASSERTING ABOUT ITS KEYS.
     sessionById returns undefined for a session that is not in the book, and
     expect(undefined).not.toHaveProperty('notes') PASSES. So an assertion
     about an absent key, taken on its own, also passes for a book that lost
     every session -- a regression that empties the sessions page would leave
     the system-text cases below green while telling a coach nothing happened
     at the gym. This pins the entry down first: the page has rows, this
     session is one of them, and it is recognisable by the fields a reader
     would identify it by. Only then is the key assertion worth anything. */
  function presentSession(
    result: Awaited<ReturnType<typeof getAthletePassbook>>,
    id: string,
    identity: { date: string },
  ) {
    const sessions = result?.pages.sessions;
    expect(Array.isArray(sessions)).toBe(true);
    expect(sessions?.length ?? 0).toBeGreaterThan(0);
    const entry = sessionById(result, id);
    expect(entry).toBeDefined();
    expect(entry).toMatchObject(identity);
    return entry;
  }

  test('the reader tables are not empty', () => {
    expect(FAMILY_READERS.length).toBeGreaterThan(0);
    expect(STAFF_READERS.length).toBeGreaterThan(0);
  });

  test.each(FAMILY_READERS)('%s receives the attendance row without the staff note', async (role) => {
    arrange();

    const result = await getAthletePassbook('org-1', 'ath-1', role);

    // Still a real attendance row: the date and whether they were there.
    expect(result?.pages.attendance[0]).toMatchObject({ attendance_date: '2026-08-01', status: 'present' });
    expect(Object.keys(result?.pages.attendance[0] ?? {})).not.toContain('notes');
    // Said as a value too, because that is how it actually escapes.
    expect(JSON.stringify(result?.pages.attendance)).not.toContain('welfare lead');
  });

  test.each(FAMILY_READERS)('%s receives no staff account identifier anywhere in the book', async (role) => {
    arrange();

    const result = await getAthletePassbook('org-1', 'ath-1', role);

    expect(Object.keys(result?.athlete ?? {})).not.toContain('coach_id');
    expect(result?.pages.corner.coach).toEqual({});
    expect(Object.keys(result?.pages.corner.observations[0] ?? {})).not.toContain('coach_account_id');
    // The whole response body, not three separate key checks: an account_id
    // is a login email here, and one surviving path is the whole disclosure.
    expect(JSON.stringify(result)).not.toContain('coach@example.com');
  });

  test.each(FAMILY_READERS)('%s still receives the observation itself', async (role) => {
    // The control against over-narrowing. The note is the point of the
    // corner page; only the author's identifier moves.
    arrange();

    const result = await getAthletePassbook('org-1', 'ath-1', role);

    expect(result?.pages.corner.observations[0]).toMatchObject({
      note_id: 'note-1',
      note_text: 'Keep the lead hand home.',
    });
  });

  test.each(STAFF_READERS)('%s keeps every one of them', async (role) => {
    arrange();

    const result = await getAthletePassbook('org-1', 'ath-1', role);

    expect(result?.pages.attendance[0].notes).toContain('welfare lead');
    expect(result?.athlete.coach_id).toBe('coach@example.com');
    expect(result?.pages.corner.coach).toEqual({ account_id: 'coach@example.com' });
    expect(result?.pages.corner.observations[0].coach_account_id).toBe('coach@example.com');
  });

  test.each(FAMILY_READERS)('for %s the columns never leave the database at all', async (role) => {
    // The in-process guard above is the second gate. This is the first one:
    // the withheld columns are not in the SELECT list, so they are never on
    // the wire between the database and this process either.
    arrange();

    await getAthletePassbook('org-1', 'ath-1', role);

    const attendanceSql = String(
      mockQuery.mock.calls.find(([sql]) => /from pilot\.attendance\s/.test(String(sql)))?.[0] ?? '',
    );
    const observationSql = String(
      mockQuery.mock.calls.find(([sql]) => String(sql).includes('from pilot.coach_observations'))?.[0] ?? '',
    );

    expect(attendanceSql).toContain('from pilot.attendance');
    expect(attendanceSql).not.toContain('notes');
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes('from pilot.attendance_reconciled'))).toBe(true);
    expect(observationSql).toContain('from pilot.coach_observations');
    expect(observationSql).not.toContain('coach_account_id');
  });

  test.each(STAFF_READERS)('for %s the columns are selected', async (role) => {
    arrange();

    await getAthletePassbook('org-1', 'ath-1', role);

    const attendanceSql = String(
      mockQuery.mock.calls.find(([sql]) => /from pilot\.attendance\s/.test(String(sql)))?.[0] ?? '',
    );
    const observationSql = String(
      mockQuery.mock.calls.find(([sql]) => String(sql).includes('from pilot.coach_observations'))?.[0] ?? '',
    );

    expect(attendanceSql).toContain('notes');
    expect(observationSql).toContain('coach_account_id');
  });

  /* A-FIN-08 guardian closure. pilot.sessions.notes is free text a child wrote
     for their coach, and until this slice every linked guardian received it
     through this book. Jason's decision on 2026-09-25 was to "close it in this
     slice" -- which is about the GUARDIAN, not about taking an athlete's own
     note away from them. So the three readers below are deliberately three
     different answers. */
  describe('session notes reach the reader they were written for, and stop there', () => {
    test('a linked guardian is never sent the column at all', async () => {
      arrange();

      const result = await getAthletePassbook('org-1', 'ath-1', 'parent');
      const entry = presentSession(result, 'session-human', { date: '2026-08-03' });

      // Both halves: the query does not ask for it, and the projection does
      // not map it even though the mocked row carries it anyway.
      expect(sessionSql()).not.toContain('notes');
      // `?? {}` here is type narrowing only. presentSession has already
      // failed the test if there is no entry -- which matters, because
      // Object.keys({}) contains nothing either, so this line on its own
      // would have read as a pass for a book that lost every session.
      expect(Object.keys(entry ?? {})).not.toContain('notes');
      expect(JSON.stringify(result?.pages.sessions)).not.toContain('wrist hurts');
    });

    test('a guardian still receives the session itself', async () => {
      arrange();

      const result = await getAthletePassbook('org-1', 'ath-1', 'parent');

      // Closing the note did not close the page: date, effort and completion
      // are still a guardian's to see.
      expect(sessionById(result, 'session-human')).toMatchObject({
        date: '2026-08-03', rpe: 6, completed_flag: true,
      });
    });

    // ABSENT, NOT NULL. `notes: null` asserts "no note was written on this
    // session", which is a different fact from "one was, and it is not yours
    // to read" -- and the first is a lie whenever the second is true.
    test('the guardian entry omits the key rather than nulling it', async () => {
      arrange();

      const result = await getAthletePassbook('org-1', 'ath-1', 'parent');
      const entry = sessionById(result, 'session-human');

      expect(entry).not.toHaveProperty('notes');
      expect(JSON.stringify(entry)).not.toContain('"notes":null');
    });

    test('the athlete still reads their own words', async () => {
      arrange();

      const result = await getAthletePassbook('org-1', 'ath-1', 'athlete');

      expect(sessionSql()).toContain('notes');
      expect(sessionById(result, 'session-human')?.notes).toBe(HUMAN_SESSION_NOTE);
    });

    test.each(STAFF_READERS)('%s still reads a real note', async (role) => {
      arrange();

      const result = await getAthletePassbook('org-1', 'ath-1', role);

      expect(sessionSql()).toContain('notes');
      expect(sessionById(result, 'session-human')?.notes).toBe(HUMAN_SESSION_NOTE);
    });

    /* System text is not a human note for ANYBODY, including the athlete whose
       session it is. The check-in form wrote both of these, not a person. */
    test.each<[PilotRole]>([['athlete'], ['parent'], ['coach'], ['organization_admin'], ['admin']])(
      'the no-note placeholder never reaches %s as written text',
      async (role) => {
        arrange();

        const result = await getAthletePassbook('org-1', 'ath-1', role);
        // The session the placeholder was stored on is really in the book, and
        // it is the note that is missing from it -- not the session.
        const entry = presentSession(result, 'session-placeholder', { date: '2026-08-02' });

        expect(entry).not.toHaveProperty('notes');
        expect(JSON.stringify(result?.pages.sessions)).not.toContain('No athlete note provided');
      },
    );

    test.each<[PilotRole]>([['athlete'], ['parent'], ['coach'], ['organization_admin'], ['admin']])(
      'the historical Auto check-in readiness text never reaches %s',
      async (role) => {
        arrange();

        const result = await getAthletePassbook('org-1', 'ath-1', role);
        // Same discipline: a real session from 2026-08-01, with the readiness
        // marker filtered off it rather than the session filtered away.
        const entry = presentSession(result, 'session-auto', { date: '2026-08-01' });

        expect(entry).not.toHaveProperty('notes');
        expect(JSON.stringify(result?.pages.sessions)).not.toContain('Auto check-in readiness');
      },
    );

    /* A BLANK note is treated differently here than on the coach read, and
       the difference is deliberate. The coach endpoint returns
       { note: string | null } and maps an empty note to null, which states
       plainly that nothing was written. This book has no null to use: the
       only way to say "nothing" is to omit the key, and omission already
       means "not in your audience". Collapsing the two would give a guardian
       and an athlete the same shape for opposite reasons, so an in-audience
       reader still receives the empty string. */
    test.each<[PilotRole]>([['athlete'], ['coach'], ['organization_admin'], ['admin']])(
      'a blank note still reaches %s as an empty string, not as an absent key',
      async (role) => {
        arrange();

        const entry = sessionById(await getAthletePassbook('org-1', 'ath-1', role), 'session-blank');

        expect(entry).toHaveProperty('notes');
        expect(entry?.notes?.trim()).toBe('');
      },
    );

    test('a guardian gets no key for the blank note either, for the usual reason', async () => {
      arrange();

      const entry = sessionById(await getAthletePassbook('org-1', 'ath-1', 'parent'), 'session-blank');

      expect(entry).not.toHaveProperty('notes');
      expect(entry).toMatchObject({ date: '2026-07-31', rpe: 3 });
    });
  });
});

/* OD-2026-09-30-004 d3 (owner chose A): the guardian's book matches
   ParentDigest -- name and completed-session count, no dated rows. */
describe('getGuardianPassbook', () => {
  test('returns only the name and the completed-session count', async () => {
    mockQueryOne
      .mockResolvedValueOnce({ organization_id: 'org-1', athlete_id: 'ath-1', full_name: 'Avery Boxer' })
      .mockResolvedValueOnce({ completed: '12' });

    await expect(getGuardianPassbook('org-1', 'ath-1')).resolves.toEqual({
      athlete: { athlete_id: 'ath-1', full_name: 'Avery Boxer' },
      completed_sessions: 12,
    });
  });

  test('reads no row-returning table and touches sessions only through a completed count', async () => {
    mockQueryOne
      .mockResolvedValueOnce({ organization_id: 'org-1', athlete_id: 'ath-1', full_name: 'Avery Boxer' })
      .mockResolvedValueOnce({ completed: '0' });

    await getGuardianPassbook('org-1', 'ath-1');

    expect(mockQuery).not.toHaveBeenCalled();
    const sqls = mockQueryOne.mock.calls.map(([sql]) => String(sql));
    expect(sqls).toHaveLength(2);
    expect(sqls[0]).toMatch(/select organization_id, athlete_id, full_name\s+from pilot\.athletes/);
    expect(sqls[1]).toMatch(/select count\(\*\)::text as completed\s+from pilot\.sessions[\s\S]*completed_flag = true/);
    for (const [, params] of mockQueryOne.mock.calls) {
      expect(params).toEqual(['org-1', 'ath-1']);
    }
  });

  test('returns null without counting when the athlete is missing', async () => {
    mockQueryOne.mockResolvedValueOnce(null);

    await expect(getGuardianPassbook('org-1', 'ath-missing')).resolves.toBeNull();
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });

  test('fails closed when the athlete row belongs to another organization', async () => {
    mockQueryOne.mockResolvedValueOnce({ organization_id: 'org-2', athlete_id: 'ath-1', full_name: 'Wrong Organization' });

    await expect(getGuardianPassbook('org-1', 'ath-1')).resolves.toBeNull();
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });
});

/* Deletion scope B (OD-2026-09-29-002 item 10): a deleted athlete's book is
   marked deleted with them. The db is mocked here, so what these pin is that
   the lookup which opens each book reads the mark and that nothing further is
   read when it finds no live row; deletionScopeB.pg.test.ts runs both readers
   against a real database before and after a deletion. */
describe('a deleted athlete has no passbook', () => {
  test.each<[string, () => Promise<unknown>]>([
    ['getAthletePassbook', () => getAthletePassbook('org-1', 'ath-gone', 'coach')],
    ['getGuardianPassbook', () => getGuardianPassbook('org-1', 'ath-gone')],
  ])('%s looks up only a live athlete row and reads nothing else without one', async (_name, read) => {
    mockQueryOne.mockResolvedValueOnce(null);

    await expect(read()).resolves.toBeNull();

    expect(mockQueryOne).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQueryOne.mock.calls[0];
    expect(String(sql)).toMatch(
      /from pilot\.athletes\s+where organization_id = \$1 and athlete_id = \$2 and deleted_at is null/,
    );
    expect(params).toEqual(['org-1', 'ath-gone']);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test.each<PilotRole>(['athlete', 'coach', 'organization_admin', 'admin', 'parent'])(
    'getAthletePassbook reads the mark for a %s reader too',
    async (role) => {
      mockQueryOne.mockResolvedValueOnce(null);

      await expect(getAthletePassbook('org-1', 'ath-gone', role)).resolves.toBeNull();

      expect(String(mockQueryOne.mock.calls[0][0])).toContain('deleted_at is null');
      expect(mockQuery).not.toHaveBeenCalled();
    },
  );
});

// Jason 2026-10-05 ("A: Plain text"): the athlete reads one plain sentence for
// a confirmed load jump; staff keep the stored coach text.
describe('passbook: a confirmed load jump in the family wording', () => {
  const COACH_TEXT = 'Training load jumped: 2400 over the last 7 days against a usual week of 1000 (2.4x, averaged over 4 of the 4 weeks before; session RPE x minutes, unvalidated). Worth a look.';
  const FAMILY_TEXT = 'Your training this week was about 2.4 times your usual week. Your coach is keeping an eye on it.';

  // An adult unless told otherwise (OD-2026-11-17-004: adults unchanged).
  function arrange(dob: string | null = '1990-05-01', weekly: Record<string, unknown>[] = []): void {
    mockQueryOne.mockResolvedValueOnce({
      organization_id: 'org-1', athlete_id: 'ath-1', full_name: 'Avery Boxer', dob,
      weight_class: '125', gym_status: 'active', active_flag: true, coach_id: 'coach-1',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    mockQuery.mockImplementation((sql: string) => Promise.resolve(
      sql.includes('from pilot.progression_gaps')
        ? [
          {
            organization_id: 'org-1', gap_id: 'gap-load', gap_type: 'endurance', gap_description: COACH_TEXT,
            severity: 'medium', detected_from: 'deterministic_rule:load_jumped', status: 'identified',
            created_at: '2026-10-05T12:00:00.000Z',
            detection_data: { acute_load: 2400, usual_weekly_load: 1000, ratio: 2.4, ratio_shown: '2.4', prior_weeks_with_load: 4 },
          },
          {
            organization_id: 'org-1', gap_id: 'gap-manual', gap_type: 'technique', gap_description: 'Drops lead hand',
            severity: 'medium', detected_from: 'coach_observation', status: 'identified',
            created_at: '2026-10-05T11:00:00.000Z', detection_data: {},
          },
        ]
        : sql.includes('as week_minutes') ? weekly : [],
    ));
  }

  test('the SQL reads detection_data', async () => {
    arrange();
    await getAthletePassbook('org-1', 'ath-1', 'athlete');
    const call = mockQuery.mock.calls.find((entry) => (entry[0] as string).includes('from pilot.progression_gaps'));
    expect(call?.[0]).toMatch(/\bdetection_data\b/);
  });

  test('the athlete reads the plain sentence, other gaps unchanged, and detection_data is not sent', async () => {
    arrange();
    const result = await getAthletePassbook('org-1', 'ath-1', 'athlete');
    expect(result?.pages.progression_gaps.map((g) => g.gap_description)).toEqual([FAMILY_TEXT, 'Drops lead hand']);
    expect(JSON.stringify(result)).not.toContain('ratio_shown');
  });

  // OD-2026-11-17-004 (OW25-31 A): under-18 family readers read plain numbers.
  test.each(['athlete', 'parent'] as PilotRole[])('an under-18 book read by the %s shows plain numbers, no ratio', async (role) => {
    arrange('2010-05-01', [
      { athlete_id: 'ath-1', week_index: 0, week_load: 2400, session_count: 6, week_minutes: 410 },
      { athlete_id: 'ath-1', week_index: 1, week_load: 1000, session_count: 3, week_minutes: 180 },
      { athlete_id: 'ath-1', week_index: 2, week_load: 1000, session_count: 4, week_minutes: 240 },
      { athlete_id: 'ath-1', week_index: 3, week_load: 1000, session_count: 3, week_minutes: 200 },
    ]);
    const result = await getAthletePassbook('org-1', 'ath-1', role);
    expect(result?.pages.progression_gaps.map((g) => g.gap_description)).toEqual([
      'In the 7 days to Oct 5: 6 logged sessions, 410 minutes. '
        + 'A usual week before that: 3 to 4 logged sessions, 180 to 240 minutes. Your coach is looking at it.',
      'Drops lead hand',
    ]);
    const weekly = mockQuery.mock.calls.find((entry) => (entry[0] as string).includes('as week_minutes'));
    expect(weekly?.[1]).toEqual(['org-1', ['ath-1'], 5, '2026-10-05T12:00:00.000Z']);
  });

  test('an under-18 book with no usable numbers shows the no-number line', async () => {
    arrange('2010-05-01');
    const result = await getAthletePassbook('org-1', 'ath-1', 'athlete');
    expect(result?.pages.progression_gaps[0].gap_description).toBe('Your coach is looking at your recent training.');
  });

  // Overwatch 2026-11-19: a failed load read costs only that gap its numbers.
  test('an under-18 book whose load read fails still opens; the load gap reads the no-number line', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      arrange('2010-05-01');
      const base = mockQuery.getMockImplementation()!;
      mockQuery.mockImplementation((sql: string, params?: unknown[]) => (
        sql.includes('as week_minutes') ? Promise.reject(new Error('connection lost')) : base(sql, params)
      ));
      const result = await getAthletePassbook('org-1', 'ath-1', 'parent');
      expect(result?.pages.progression_gaps.map((g) => g.gap_description)).toEqual([
        'Your coach is looking at your recent training.',
        'Drops lead hand',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  // OD-2026-10-08-003 R4: a rule name is never family wording.
  test.each(['athlete', 'parent'] as PilotRole[])('the %s never receives a rule name, as a key or in the payload', async (role) => {
    arrange();
    const result = await getAthletePassbook('org-1', 'ath-1', role);
    for (const gap of result?.pages.progression_gaps ?? []) expect(gap).not.toHaveProperty('detected_from');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('detected_from');
    expect(serialized).not.toContain('deterministic_rule');
    expect(serialized).not.toContain('load_jumped');
  });

  test.each(['coach', 'organization_admin', 'admin'] as PilotRole[])('a %s still receives detected_from', async (role) => {
    arrange();
    const result = await getAthletePassbook('org-1', 'ath-1', role);
    expect(result?.pages.progression_gaps.map((g) => g.detected_from)).toEqual(['deterministic_rule:load_jumped', 'coach_observation']);
  });

  test.each(['coach', 'organization_admin', 'admin'] as PilotRole[])('a %s keeps the stored coach text', async (role) => {
    arrange('2010-05-01');
    const result = await getAthletePassbook('org-1', 'ath-1', role);
    expect(result?.pages.progression_gaps.map((g) => g.gap_description)).toEqual([COACH_TEXT, 'Drops lead hand']);
  });
});

// SHADOW build item 19 (D6): the passbook's family wording for Rules 1 and 7
// carries no check-in item or value, as GET /progression/gaps does.
describe('passbook: Rule 1 and Rule 7 gaps in the family wording', () => {
  const RULE1_TEXT = 'Readiness scores gym staff entered fell from an average of 7.3 to 5.1 across the recent window. Worth a recovery/conditioning look.';
  const RULE7_TEXT = 'Load up, wellness down: 2400 this week vs a usual 1000 (2.4x); energy 4.4 → 2.7; soreness 1.6 → 3.9. Session RPE x minutes, unvalidated. Consider whether a lighter week fits.';

  function arrange(dob: string): void {
    mockQueryOne.mockResolvedValueOnce({
      organization_id: 'org-1', athlete_id: 'ath-1', full_name: 'Avery Boxer', dob,
      weight_class: '125', gym_status: 'active', active_flag: true, coach_id: 'coach-1',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    mockQuery.mockImplementation((sql: string) => Promise.resolve(
      sql.includes('from pilot.progression_gaps')
        ? [
          {
            organization_id: 'org-1', gap_id: 'gap-r1', gap_type: 'endurance', gap_description: RULE1_TEXT,
            severity: 'medium', detected_from: 'deterministic_rule:readiness_falling', status: 'identified',
            created_at: '2026-10-05T12:00:00.000Z', detection_data: { readiness_early_avg: 7.3, readiness_late_avg: 5.1 },
          },
          {
            organization_id: 'org-1', gap_id: 'gap-r7', gap_type: 'recovery', gap_description: RULE7_TEXT,
            severity: 'medium', detected_from: 'deterministic_rule:load_up_wellness_down', status: 'identified',
            created_at: '2026-10-05T12:00:00.000Z',
            detection_data: { ratio: 2.4, energy_prior_avg: 4.4, energy_recent_avg: 2.7, soreness_prior_avg: 1.6, soreness_recent_avg: 3.9 },
          },
        ]
        : [],
    ));
  }

  test.each([
    ['an adult', '1990-05-01', 'Your training this week was about 2.4 times your usual week. Your coach is keeping an eye on it.'],
    ['an under-18', '2010-05-01', 'Your coach is looking at your recent training.'],
  ])('the athlete, %s, reads no check-in item or value', async (_who, dob, rule7Line) => {
    arrange(dob);
    const result = await getAthletePassbook('org-1', 'ath-1', 'athlete');
    const gaps = result?.pages.progression_gaps ?? [];
    expect(gaps.map((g) => g.gap_description)).toEqual([
      'Your coach is looking at how your training and recovery are going.',
      rule7Line,
    ]);
    expect(JSON.stringify(gaps)).not.toMatch(/check-?in|energy|soreness|readiness|wellness|4\.4|2\.7|1\.6|3\.9|7\.3|5\.1/i);
  });

  test('a coach keeps both stored texts', async () => {
    arrange('2010-05-01');
    const result = await getAthletePassbook('org-1', 'ath-1', 'coach');
    expect(result?.pages.progression_gaps.map((g) => g.gap_description)).toEqual([RULE1_TEXT, RULE7_TEXT]);
  });
});

/*
 * #1558: WHO READS WHAT OF A GUARDIAN ON THE CORNER PAGE.
 *
 * parent_id is `par-` plus an email-shaped account id, so for a family reader
 * it is neither selected nor returned. The mocked `query` hands back the id
 * whatever the SQL asked for, so the row assertions exercise the in-process
 * projection and the SQL assertions pin the database side; both must hold.
 */
describe('passbook guardians by reader', () => {
  function arrange(): void {
    mockQueryOne.mockResolvedValueOnce({
      organization_id: 'org-1', athlete_id: 'ath-1', full_name: 'Avery Boxer', dob: '2010-05-01',
      weight_class: '125', gym_status: 'active', active_flag: true, coach_id: 'coach-1',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    mockQuery.mockImplementation((sql: string) => Promise.resolve(
      sql.includes('from pilot.guardian_links')
        ? [
          { organization_id: 'org-1', parent_id: 'par-guardian.one@example.test', full_name: 'Guardian One', relationship_to_athlete: 'mother' },
          { organization_id: 'org-1', parent_id: 'par-guardian.two@example.test', full_name: 'Guardian Two', relationship_to_athlete: 'father' },
        ]
        : [],
    ));
  }

  const guardianSql = () =>
    (mockQuery.mock.calls.find((entry) => (entry[0] as string).includes('from pilot.guardian_links'))?.[0] ?? '') as string;
  const selectList = () => /select\s+([\s\S]*?)\s+from\s/i.exec(guardianSql())?.[1] ?? '';

  test.each(['coach', 'organization_admin', 'admin'] as PilotRole[])('a %s keeps the record id and the name, as before', async (role) => {
    arrange();
    const result = await getAthletePassbook('org-1', 'ath-1', role);

    expect(result?.pages.corner.guardians).toEqual([
      { parent_id: 'par-guardian.one@example.test', full_name: 'Guardian One', relationship_to_athlete: 'mother' },
      { parent_id: 'par-guardian.two@example.test', full_name: 'Guardian Two', relationship_to_athlete: 'father' },
    ]);
    expect(selectList()).toBe('g.organization_id, p.parent_id, p.full_name, g.relationship_to_athlete');
  });

  test('the athlete reads both guardians by name and no guardian id anywhere in the book', async () => {
    arrange();
    const result = await getAthletePassbook('org-1', 'ath-1', 'athlete');

    expect(result?.pages.corner.guardians).toEqual([
      { full_name: 'Guardian One', relationship_to_athlete: 'mother' },
      { full_name: 'Guardian Two', relationship_to_athlete: 'father' },
    ]);
    expect(JSON.stringify(result)).not.toContain('par-');
    expect(selectList()).toBe('g.organization_id, p.full_name, g.relationship_to_athlete');
  });

  // The route sends a guardian to getGuardianPassbook; this is the floor for
  // any caller that passes a non-staff, non-athlete role here anyway.
  test.each(['parent', 'volunteer', 'staff', 'board', 'platform_owner'] as PilotRole[])(
    'any other reader (%s) learns the relationship only -- no name, no id',
    async (role) => {
      arrange();
      const result = await getAthletePassbook('org-1', 'ath-1', role);

      expect(result?.pages.corner.guardians).toEqual([
        { relationship_to_athlete: 'mother' },
        { relationship_to_athlete: 'father' },
      ]);
      expect(JSON.stringify(result)).not.toContain('par-');
      expect(JSON.stringify(result)).not.toContain('Guardian One');
      expect(selectList()).not.toContain('parent_id');
    },
  );
});

describe('ATTEND-1: the Passbook attendance page follows ATTENDANCE_PRECEDENCE.md', () => {
  const read = async (role: 'coach' | 'athlete', reconciled: unknown[], legacy: unknown[]) => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue([]);
    mockQueryOne.mockResolvedValue({
      organization_id: 'org-1', athlete_id: 'ath-1', full_name: 'Avery Boxer', dob: '2010-05-01',
      weight_class: '125', gym_status: 'active', active_flag: true, coach_id: 'coach-1', created_at: '2026-01-01T00:00:00.000Z',
    });
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('from pilot.attendance_reconciled')) return Promise.resolve(reconciled);
      if (/from pilot\.attendance\s/.test(sql)) return Promise.resolve(legacy);
      return Promise.resolve([]);
    });
    return getAthletePassbook('org-1', 'ath-1', role);
  };

  test('ATTEND-1 a class check-in shows once and the legacy table is not read for it', async () => {
    const result = await read('coach', [
      { organization_id: 'org-1', attendance_date: '2026-08-01', status: 'present', source: 'scheduler_attendance' },
    ], []);
    expect(result?.pages.attendance).toHaveLength(1);
    expect(result?.pages.attendance[0]).toMatchObject({ attendance_date: '2026-08-01', stamp_code: 'PRESENT', notes: '' });
    expect(mockQuery.mock.calls.some(([sql]) => /from pilot\.attendance\s/.test(String(sql)))).toBe(false);
  });

  test('ATTEND-1 a legacy-won day keeps its LATE stamp and staff note, once', async () => {
    const result = await read('coach', [
      { organization_id: 'org-1', attendance_date: '2026-07-30', status: 'present', source: 'attendance' },
    ], [
      { organization_id: 'org-1', attendance_date: '2026-07-30', status: ' Late ', notes: 'bus' },
      { organization_id: 'org-1', attendance_date: '2026-07-30', status: 'late', notes: 'bus' },
    ]);
    expect(result?.pages.attendance).toHaveLength(1);
    expect(result?.pages.attendance[0]).toMatchObject({ stamp_code: 'LATE', notes: 'bus' });
  });

  test('ATTEND-1 a register-won day shows no legacy late or note, and the legacy table is not asked', async () => {
    const result = await read('coach', [
      { organization_id: 'org-1', attendance_date: '2026-08-02', status: 'present', source: 'scheduler_attendance' },
    ], [{ organization_id: 'org-1', attendance_date: '2026-08-02', status: 'late', notes: 'must not show' }]);
    expect(result?.pages.attendance[0]).toMatchObject({ stamp_code: 'PRESENT', notes: '' });
  });

  test('ATTEND-1 a family reader never gets a notes key, and the legacy select has no notes column', async () => {
    const result = await read('athlete', [
      { organization_id: 'org-1', attendance_date: '2026-07-30', status: 'present', source: 'attendance' },
    ], [{ organization_id: 'org-1', attendance_date: '2026-07-30', status: 'late', notes: 'staff only' }]);
    expect(Object.keys(result?.pages.attendance[0] ?? {})).not.toContain('notes');
    expect(JSON.stringify(result?.pages.attendance)).not.toContain('staff only');
    const legacySql = String(mockQuery.mock.calls.find(([sql]) => /from pilot\.attendance\s/.test(String(sql)))?.[0]);
    expect(legacySql).not.toContain('notes');
  });

  test('ATTEND-1 a legacy day with a plain present row stays PRESENT, and a legacy excused day is not turned into LATE', async () => {
    const mixed = await read('coach', [
      { organization_id: 'org-1', attendance_date: '2026-07-30', status: 'present', source: 'attendance' },
      { organization_id: 'org-1', attendance_date: '2026-07-29', status: 'excused', source: 'attendance' },
    ], [
      { organization_id: 'org-1', attendance_date: '2026-07-30', status: 'late', notes: '' },
      { organization_id: 'org-1', attendance_date: '2026-07-30', status: 'present', notes: '' },
      { organization_id: 'org-1', attendance_date: '2026-07-29', status: 'late', notes: '' },
    ]);
    expect(mixed?.pages.attendance[0]).toMatchObject({ attendance_date: '2026-07-30', stamp_code: 'PRESENT' });
    expect(mixed?.pages.attendance[1]).toMatchObject({ status: 'excused', canonical_status: null, domain_status: 'unsupported' });
  });

  test('ATTEND-1 a cross-organization legacy row is dropped, and an activity_log day gets no legacy detail', async () => {
    const result = await read('coach', [
      { organization_id: 'org-1', attendance_date: '2026-07-30', status: 'present', source: 'attendance' },
      { organization_id: 'org-1', attendance_date: '2026-07-28', status: 'present', source: 'activity_log' },
    ], [
      { organization_id: 'org-2', attendance_date: '2026-07-30', status: 'late', notes: 'cross-org' },
      { organization_id: 'org-1', attendance_date: '2026-07-28', status: 'late', notes: 'lower source' },
    ]);
    expect(result?.pages.attendance).toHaveLength(2);
    expect(result?.pages.attendance[0]).toMatchObject({ stamp_code: 'PRESENT', notes: '' });
    expect(result?.pages.attendance[1]).toMatchObject({ attendance_id: 'activity_log:2026-07-28', stamp_code: 'PRESENT', notes: '' });
    expect(JSON.stringify(result?.pages.attendance)).not.toContain('cross-org');
  });

  test('ATTEND-1 a legacy day whose only status is out-of-vocabulary text stays an unsupported value, not an absence', async () => {
    const result = await read('coach', [
      { organization_id: 'org-1', attendance_date: '2026-07-30', status: 'absent', source: 'attendance' },
    ], [{ organization_id: 'org-1', attendance_date: '2026-07-30', status: ' no-show ', notes: '' }]);
    expect(result?.pages.attendance[0]).toMatchObject({ status: 'no-show', canonical_status: null, domain_status: 'unsupported' });
  });
});
