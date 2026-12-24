jest.mock('./db', () => ({
  query: jest.fn(async () => []),
  queryOne: jest.fn(async () => null),
}));

import {
  InvalidAchievementInput,
  MentorshipAlreadyOpenError,
  awardMilestone,
  countCompletedSessions,
  createMentorship,
  createPersonalGoal,
  createRecognition,
  createRecognitionOnce,
  deriveCoachDisplayName,
  getAthleteProgram,
  getCoachDisplayName,
  listRecognitionsForAthlete,
  markPersonalGoalReached,
  setAthleteProgram,
} from './achievements';
import { query, queryOne } from './db';
import { deriveStaffDisplayName } from '../../shared/coachDisplayName';

const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

/** The SQL of the most recent query, whitespace-collapsed for matching. */
function lastSql(): string {
  const calls = mockQuery.mock.calls;
  return String(calls[calls.length - 1]?.[0] ?? '').replace(/\s+/g, ' ');
}

describe('the name a recognition is signed with', () => {
  it("is not the signer's own account id, even when that is stored as their name", async () => {
    mockQueryOne.mockResolvedValueOnce({ login_email: 'dana.k@gym.example', staff_display_name: 'acct-coach-7' });

    await expect(getCoachDisplayName('org-1', 'acct-coach-7')).resolves.toBe('Coach Dana K');
  });
});

describe('recognition', () => {
  it('refuses anything outside the closed positive vocabulary', async () => {
    // Checked here as well as by the check constraint. The constraint is what
    // cannot be bypassed; this is what gives a coach a sentence rather than
    // SQLSTATE 23514 -- and what makes a negative value impossible to write
    // even from a caller that skips the route.
    for (const kind of ['concern', 'warning', 'needs_improvement', 'late_again', '']) {
      await expect(createRecognition({
        organizationId: 'org-1',
        athleteId: 'ath-1',
        coachAccountId: 'acc-1',
        coachDisplayName: 'Coach Jason',
        kind,
      })).rejects.toBeInstanceOf(InvalidAchievementInput);
    }

    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('writes a positive one, signed, and never returns the coach account id', async () => {
    mockQuery.mockResolvedValueOnce([{
      recognition_id: 'recog_1',
      athlete_id: 'ath-1',
      coach_display_name: 'Coach Jason',
      kind: 'helped_someone',
      note: '',
      created_at: '2026-08-03T12:00:00.000Z',
    }]);

    const recognition = await createRecognition({
      organizationId: 'org-1',
      athleteId: 'ath-1',
      coachAccountId: 'acc-1',
      coachDisplayName: 'Coach Jason',
      kind: 'helped_someone',
    });

    expect(recognition.kind).toBe('helped_someone');
    // The account behind the name has no reason to reach a client, and it is
    // the one field that would make a recognition feed joinable to anything.
    expect(Object.keys(recognition)).not.toContain('coach_account_id');
    expect(lastSql()).not.toContain('returning recognition_id, athlete_id, coach_account_id');
  });

  it('truncates a long note rather than losing what the coach typed', async () => {
    mockQuery.mockResolvedValueOnce([{}]);

    await createRecognition({
      organizationId: 'org-1',
      athleteId: 'ath-1',
      coachAccountId: 'acc-1',
      coachDisplayName: 'Coach Jason',
      kind: 'good_partner',
      note: 'x'.repeat(400),
    });

    const params = mockQuery.mock.calls[0][1] as unknown[];
    // The cap keeps it a sentence rather than a report, and truncating rather
    // than rejecting means a coach in a hurry never loses the send to a
    // validation error.
    expect(String(params[6])).toHaveLength(140);
  });

  it('reads one athlete at a time, with a bounded page', async () => {
    mockQuery.mockResolvedValue([]);
    await listRecognitionsForAthlete('org-1', 'ath-1', 5000);
    const params = mockQuery.mock.calls[0][1] as unknown[];

    expect(lastSql()).toContain('where organization_id = $1 and athlete_id = $2');
    expect(lastSql()).toContain('order by created_at desc, recognition_id desc');
    // Not ordered by anything comparable between athletes, and never unbounded.
    expect(lastSql()).not.toMatch(/order by count|group by/i);
    // One row past the page, so "is there an older one" is read from the data.
    expect(params[2]).toBe(101);

    await listRecognitionsForAthlete('org-1', 'ath-1', -3);
    expect((mockQuery.mock.calls[1][1] as unknown[])[2]).toBe(2);
  });

  /* A recognition stores its signature as text. Ones a coach@ login sent
     before the role-word rule read "Coach Coach" for ever (Codex review of
     #1786); the rule is applied when the stored text is read, and nothing
     stored is rewritten. Parent walk 2026-10-19 item 6. */
  it('reads a stored role-word signature the way a new one is written', async () => {
    const stored = ['Coach Coach', 'Coach Coach Dave', 'Coach Ppbf', 'Coach Jason', 'Your coach', 'Coach Mary Ellen Walsh'];
    mockQuery.mockResolvedValueOnce(stored.map((name, i) => ({ recognition_id: `r${i}`, coach_display_name: name })));

    const { items } = await listRecognitionsForAthlete('org-1', 'ath-1');

    expect(items.map((row) => row.coach_display_name)).toEqual([
      'Your coach', 'Coach Dave', 'Your coach', 'Coach Jason', 'Your coach', 'Coach Mary Ellen Walsh',
    ]);
  });
});

describe('the signature on a recognition', () => {
  it('is derived from the sender\'s own login, never supplied', () => {
    expect(deriveCoachDisplayName('jason@punxsyprominence.org')).toBe('Coach Jason');
    expect(deriveCoachDisplayName('mary.ellen.walsh@example.org')).toBe('Coach Mary Ellen Walsh');
    expect(deriveCoachDisplayName('coach_dave2@example.org')).toBe('Coach Dave');
  });

  /* Parent walk 2026-10-19 item 6: a coach signed in as coach@ read "Coach
     Coach" on every family screen. A role word in the login is not a name
     (Jason 2026-10-19, Q1 "C: A now, B later (Rec.)"). */
  it('never signs with a role word as if it were a name', () => {
    expect(deriveCoachDisplayName('coach@punxsyprominence.org')).toBe('Your coach');
    expect(deriveCoachDisplayName('Coach@punxsyprominence.org')).toBe('Your coach');
    expect(deriveCoachDisplayName('coach.mike@example.org')).toBe('Coach Mike');
    expect(deriveCoachDisplayName('ppbf@punxsyprominence.org')).toBe('Your coach');
    expect(deriveCoachDisplayName('admin@punxsyprominence.org')).toBe('Your coach');
    expect(deriveCoachDisplayName('info.office@example.org')).toBe('Your coach');
    expect(deriveCoachDisplayName('staff1@example.org')).toBe('Your coach');
  });

  it('falls back to something true rather than to an empty signature', () => {
    // An unsigned compliment reads as a system notification, which is the one
    // thing this feature must not be.
    expect(deriveCoachDisplayName(null)).toBe('Your coach');
    expect(deriveCoachDisplayName('')).toBe('Your coach');
    expect(deriveCoachDisplayName('12345@example.org')).toBe('Your coach');
  });
});

describe('milestones', () => {
  it('refuses a key that is not in the catalogue', async () => {
    await expect(awardMilestone({
      organizationId: 'org-1',
      athleteId: 'ath-1',
      milestoneKey: 'conditioning.made_this_up',
      awardedByRole: 'coach',
    })).rejects.toBeInstanceOf(InvalidAchievementInput);
  });

  it('refuses an awarder role outside the vocabulary', async () => {
    await expect(awardMilestone({
      organizationId: 'org-1',
      athleteId: 'ath-1',
      milestoneKey: 'conditioning.mile_unbroken',
      awardedByRole: 'shadow',
    })).rejects.toBeInstanceOf(InvalidAchievementInput);
  });

  it('is idempotent and keeps the first date', async () => {
    mockQueryOne.mockResolvedValueOnce({
      athlete_id: 'ath-1',
      milestone_key: 'conditioning.mile_unbroken',
      awarded_by_role: 'self',
      note: '',
      awarded_at: '2026-05-01T00:00:00.000Z',
    });

    const award = await awardMilestone({
      organizationId: 'org-1',
      athleteId: 'ath-1',
      milestoneKey: 'conditioning.mile_unbroken',
      awardedByRole: 'self',
    });

    // A second tap on a standing award changes nothing, so it does not move the
    // day it happened -- only an award the athlete took back (undone_at set) is
    // rewritten -- and one row per milestone per athlete means no countable
    // quantity ever accumulates that two athletes could be compared on.
    expect(lastSql()).toContain('on conflict (organization_id, athlete_id, milestone_key) do update');
    expect(lastSql()).toContain('where pilot.athlete_milestones.undone_at is not null');
    expect(award?.awarded_at).toBe('2026-05-01T00:00:00.000Z');
  });

  it('counts completed sessions and nothing else about them', async () => {
    mockQueryOne.mockResolvedValueOnce({ completed: '41' });
    expect(await countCompletedSessions('org-1', 'ath-1')).toBe(41);

    const sql = String(mockQueryOne.mock.calls[0][0]).replace(/\s+/g, ' ');
    // A count cannot see a date, so nothing derived from it can see a gap.
    expect(sql).toContain('count(*)');
    expect(sql).toContain('completed_flag = true');
    expect(sql).not.toMatch(/date|created_at|order by/i);
  });

  it('reports zero rather than throwing when there is nothing to count', async () => {
    mockQueryOne.mockResolvedValueOnce(null);
    expect(await countCompletedSessions('org-1', 'ath-1')).toBe(0);
  });
});

describe('personal goals', () => {
  it('needs the words and nothing else', async () => {
    mockQuery.mockResolvedValueOnce([{ goal_id: 'goal_1' }]);

    await createPersonalGoal({
      organizationId: 'org-1',
      athleteId: 'ath-1',
      ownWords: 'Show up on the days I do not want to',
      setByRole: 'athlete',
    });

    const params = mockQuery.mock.calls[0][1] as unknown[];
    expect(params[3]).toBe('Show up on the days I do not want to');
    // No date. A goal like this one has none, and requiring one turns it into
    // something a calendar can fail.
    expect(params[4]).toBeNull();
    expect(lastSql()).toContain("'own_words'");
  });

  it('refuses an empty goal and an essay', async () => {
    await expect(createPersonalGoal({
      organizationId: 'org-1', athleteId: 'ath-1', ownWords: '   ', setByRole: 'athlete',
    })).rejects.toBeInstanceOf(InvalidAchievementInput);

    await expect(createPersonalGoal({
      organizationId: 'org-1', athleteId: 'ath-1', ownWords: 'x'.repeat(500), setByRole: 'athlete',
    })).rejects.toBeInstanceOf(InvalidAchievementInput);
  });

  it('marks one reached without ever moving the day it happened', async () => {
    mockQuery.mockResolvedValueOnce([]);
    mockQueryOne.mockResolvedValueOnce({
      goal_id: 'goal_1',
      athlete_id: 'ath-1',
      reached_at: '2026-06-01T00:00:00.000Z',
    });

    const goal = await markPersonalGoalReached('org-1', 'goal_1', 'ath-1');

    // The update predicate carries `reached_at is null`, so a second tap
    // matches nothing and the read-back returns the original date.
    expect(lastSql()).toContain('reached_at is null');
    expect(goal?.reached_at).toBe('2026-06-01T00:00:00.000Z');
  });

  it('reads only own-words goals, leaving the SMART path untouched', async () => {
    mockQuery.mockResolvedValueOnce([]);
    await markPersonalGoalReached('org-1', 'goal_1', 'ath-1');
    expect(lastSql()).toContain("goal_kind = 'own_words'");
  });

  /*
   * The write is keyed on the AUTHORIZED OWNER, not on goal_id alone.
   *
   * Before this, the UPDATE matched `organization_id and goal_id` only, and the
   * route compared the returned row's athlete_id to the caller's payload
   * afterwards. That comparison could only ever report a mutation that had
   * already committed: a caller authorized for their own athlete could name any
   * other athlete's goal_id and permanently stamp that child's goal
   * reached_at/status='completed'. Putting the owner in the WHERE clause makes
   * the authorization and the write one statement, so an unauthorized row is
   * not reached at all rather than reached and then reported as absent.
   */
  it('scopes both the write and the idempotent read-back to the named athlete', async () => {
    mockQuery.mockResolvedValueOnce([]);
    mockQueryOne.mockResolvedValueOnce(null);

    await markPersonalGoalReached('org-1', 'goal_1', 'ath-1');

    const updateSql = String(mockQuery.mock.calls[0]?.[0] ?? '').replace(/\s+/g, ' ');
    expect(updateSql).toContain('update pilot.goals');
    expect(updateSql).toContain('athlete_id = $4');
    expect(mockQuery.mock.calls[0]?.[1]).toContain('ath-1');

    // The fallback read-back is the same statement's twin: without the same
    // predicate it would hand another athlete's goal text back to the caller.
    const readBackSql = String(mockQueryOne.mock.calls[0]?.[0] ?? '').replace(/\s+/g, ' ');
    expect(readBackSql).toContain('athlete_id = $3');
    expect(mockQueryOne.mock.calls[0]?.[1]).toContain('ath-1');
  });
});

describe('mentorship', () => {
  it('refuses a self-pairing before it reaches the database', async () => {
    await expect(createMentorship({
      organizationId: 'org-1',
      mentorAthleteId: 'ath-1',
      menteeAthleteId: 'ath-1',
      createdByAccountId: 'acc-1',
    })).rejects.toBeInstanceOf(InvalidAchievementInput);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('turns the unique-index violation into an outcome a coach can act on', async () => {
    // Only the partial unique index can hold one open pairing per couple -- two
    // concurrent creates each read no existing row and both write.
    mockQuery.mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505' }));

    await expect(createMentorship({
      organizationId: 'org-1',
      mentorAthleteId: 'ath-1',
      menteeAthleteId: 'ath-2',
      createdByAccountId: 'acc-1',
    })).rejects.toBeInstanceOf(MentorshipAlreadyOpenError);
  });
});

describe('the programme somebody came for', () => {
  it('defaults to the general path when nobody has been asked', async () => {
    mockQueryOne.mockResolvedValueOnce(null);
    // Not 'competitive'. A system that assumes everybody is on the fight path
    // is the system this work replaces.
    expect(await getAthleteProgram('org-1', 'ath-1')).toBe('recreational');
  });

  it('ignores a value that is not one of the four', async () => {
    mockQueryOne.mockResolvedValueOnce({ program: 'elite_squad' });
    expect(await getAthleteProgram('org-1', 'ath-1')).toBe('recreational');

    await expect(setAthleteProgram({
      organizationId: 'org-1', athleteId: 'ath-1', program: 'elite_squad',
    })).rejects.toBeInstanceOf(InvalidAchievementInput);
  });

  it('never reads the programme off body data', async () => {
    mockQueryOne.mockResolvedValueOnce({ program: 'fitness' });
    await getAthleteProgram('org-1', 'ath-1');

    // pilot.athletes.gym_status is already classified as a record about a
    // person's body; a training path read off it would be readable back as a
    // medical fact.
    const sql = String(mockQueryOne.mock.calls[0][0]);
    expect(sql).toContain('pilot.athlete_programs');
    expect(sql).not.toContain('gym_status');
  });
});

/* #1558 item three: the digit-free staff name without the "Coach" title, for
   a list of staff who are not all coaches. deriveCoachDisplayName is built on
   it and reads exactly as before. */
describe('deriveStaffDisplayName', () => {
  test.each([
    [null, null],
    ['', null],
    ['@example.test', null],
    ['4411-77@example.test', null],
    ['mike1987@example.test', 'Mike'],
    ['jane.okafor@example.test', 'Jane Okafor'],
    ['ppbf@punxsyprominence.org', null],
    ['Admin@punxsyprominence.org', null],
    ['admin.jane@example.test', 'Admin Jane'],
    ['gym-admin@example.org', 'Gym Admin'],
    ['pat.office@example.test', 'Pat Office'],
    ['coach@example.test', null],
  ])('%s gives %s', (email, expected) => {
    expect(deriveStaffDisplayName(email)).toBe(expected);
    expect(deriveCoachDisplayName(email)).toBe(expected ? `Coach ${expected}` : 'Your coach');
  });
});

describe('LOSTREPLY-1 createRecognitionOnce', () => {
  const base = { organizationId: 'org-1', athleteId: 'ath-1', coachAccountId: 'acc-1', coachDisplayName: 'Coach', kind: 'helped_someone', note: 'Good.', requestId: '3F2B8A54-6A1E-4D0F-9D51-0C4F0A1B2C3D' };
  const row = { recognition_id: 'recog_x', athlete_id: 'ath-1', coach_display_name: 'Coach', kind: 'helped_someone', note: 'Good.', created_at: 't' };

  it('creates under recog_<uuid> with on conflict do nothing', async () => {
    mockQuery.mockResolvedValueOnce([row]);
    expect(await createRecognitionOnce(base)).toEqual({ recognition: row, replayed: false });
    expect(lastSql()).toContain('on conflict (organization_id, recognition_id) do nothing');
    expect(mockQuery.mock.calls[0][1][1]).toBe('recog_3f2b8a54-6a1e-4d0f-9d51-0c4f0a1b2c3d');
  });

  it('a repeat of the same recognition is a replay and never returns the coach account id', async () => {
    mockQuery.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...row, coach_account_id: 'acc-1' }]);
    const out = await createRecognitionOnce(base);
    expect(out.replayed).toBe(true);
    expect(out.recognition).toEqual(row);
  });

  it.each([
    ['athlete', { athlete_id: 'ath-2' }],
    ['author', { coach_account_id: 'acc-2' }],
    ['kind', { kind: 'good_partner' }],
    ['note', { note: 'Other.' }],
  ])('the same id with a different %s is refused', async (_l, change) => {
    mockQuery.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...row, coach_account_id: 'acc-1', ...change }]);
    await expect(createRecognitionOnce(base)).rejects.toMatchObject({ status: 409 });
  });
});

describe('CAPS-2 23F-F8: older recognitions are read by an exact position', () => {
  const row = (i: number) => ({
    recognition_id: `rec-${String(i).padStart(3, '0')}`,
    athlete_id: 'ath-1',
    coach_display_name: 'Coach Dave',
    kind: 'good_partner',
    note: '',
    created_at: '2026-11-22T18:00:00.123Z',
    cursor_at: `2026-11-22 18:00:00.123${String(i).padStart(3, '0')}+00`,
    coach_account_id: 'acct-must-not-ride-along',
  });

  it('starts after the exact text position it handed out, as bound parameters', async () => {
    mockQuery.mockResolvedValue([]);
    await listRecognitionsForAthlete('org-1', 'ath-1', 20, {
      created_at: '2026-11-22 18:00:00.123456+00',
      recognition_id: 'rec-9',
    });

    expect(lastSql()).toContain('(created_at, recognition_id) < ($4::timestamptz, $5::text)');
    expect(mockQuery.mock.calls[0][1]).toEqual(['org-1', 'ath-1', 21, '2026-11-22 18:00:00.123456+00', 'rec-9']);
    expect(lastSql()).toContain('athlete_id = $2');
  });

  it('hands out created_at as the database\'s own text, not the date the rows carry', async () => {
    mockQuery.mockResolvedValue([row(1), row(2), row(3)] as never);

    const page = await listRecognitionsForAthlete('org-1', 'ath-1', 2);

    expect(lastSql()).toContain('created_at::text as cursor_at');
    expect(page.items.map((r) => r.recognition_id)).toEqual(['rec-001', 'rec-002']);
    expect(page.next).toEqual({ created_at: '2026-11-22 18:00:00.123002+00', recognition_id: 'rec-002' });
  });

  it('has no next when nothing is older, including at exactly a full page', async () => {
    mockQuery.mockResolvedValue([row(1), row(2)] as never);

    const page = await listRecognitionsForAthlete('org-1', 'ath-1', 2);

    expect(page.items).toHaveLength(2);
    expect(page.next).toBeNull();
  });

  it('never returns the coach account id or the position column on a row', async () => {
    mockQuery.mockResolvedValue([row(1)] as never);

    const page = await listRecognitionsForAthlete('org-1', 'ath-1', 5);

    expect(Object.keys(page.items[0]).sort()).toEqual(
      ['athlete_id', 'coach_display_name', 'created_at', 'kind', 'note', 'recognition_id'],
    );
  });
});
