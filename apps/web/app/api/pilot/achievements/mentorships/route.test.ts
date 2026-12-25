import { NextRequest } from 'next/server';

import { DELETE, GET } from './route';
import { endMentorship, getMentorshipAthleteIds, listMentorshipsForAthlete } from '@/src/server/pilot/achievements';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { requirePrincipal } from '@/src/server/pilot/http';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';

jest.mock('@/src/server/pilot/achievements', () => ({
  ...jest.requireActual('@/src/server/pilot/achievements'),
  getMentorshipAthleteIds: jest.fn(),
  endMentorship: jest.fn(),
  listMentorshipsForAthlete: jest.fn(),
}));

jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActorCanAccessAthlete: jest.fn(),
}));

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn().mockResolvedValue(undefined) }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockGet = getMentorshipAthleteIds as jest.Mock;
const mockEnd = endMentorship as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockList = listMentorshipsForAthlete as jest.Mock;

function principal() {
  return { accountId: 'acct-coach', role: 'coach', organizationId: 'org-a', athleteId: null };
}

function request() {
  return new NextRequest('https://ppbf.example/api/pilot/achievements/mentorships?mentorship_id=m-1', {
    method: 'DELETE',
  });
}

/** The access mock refuses exactly the named athletes, the way the real
 * check throws for an athlete outside the coach's reach. */
function reachEverythingExcept(...refused: string[]) {
  mockAccess.mockImplementation(async (_p: unknown, athleteId: string) => {
    if (refused.includes(athleteId)) throw new Error('Forbidden: not your athlete');
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRequirePrincipal.mockResolvedValue(principal());
  mockAccess.mockResolvedValue(undefined);
});

describe('DELETE /api/pilot/achievements/mentorships', () => {
  // The bug: endMentorship writes the end date, and the access check ran on
  // its result -- so a coach with no relationship to the athlete ended the
  // pairing and only then was refused, with the row already mutated. The
  // authorization must resolve the athletes via a read-only lookup and run
  // BEFORE any write.
  test('a coach with no relationship to the mentor athlete cannot end the pairing, and nothing is written', async () => {
    mockGet.mockResolvedValueOnce({ mentor_athlete_id: 'ath-victim', mentee_athlete_id: 'ath-mine' });
    reachEverythingExcept('ath-victim');

    const response = await DELETE(request());

    expect(response.status).toBe(403);
    expect(mockAccess).toHaveBeenCalledWith(expect.anything(), 'ath-victim');
    expect(mockEnd).not.toHaveBeenCalled();
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });

  // The second bug (route survey 2026-10-07, B1): only the mentor side was
  // authorized. A coach who reaches the mentor but not the mentee could end
  // the mentee's pairing. POST already checks both ends; DELETE must too.
  test('a coach who reaches the mentor but NOT the mentee cannot end the pairing, and nothing is written', async () => {
    mockGet.mockResolvedValueOnce({ mentor_athlete_id: 'ath-mine', mentee_athlete_id: 'ath-not-mine' });
    reachEverythingExcept('ath-not-mine');

    const response = await DELETE(request());

    expect(response.status).toBe(403);
    expect(mockAccess).toHaveBeenCalledWith(expect.anything(), 'ath-mine');
    expect(mockAccess).toHaveBeenCalledWith(expect.anything(), 'ath-not-mine');
    expect(mockEnd).not.toHaveBeenCalled();
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });

  test('a mentorship id with no matching record is a 404 before any write', async () => {
    mockGet.mockResolvedValueOnce(null);

    const response = await DELETE(request());

    expect(response.status).toBe(404);
    expect(mockEnd).not.toHaveBeenCalled();
    expect(mockAccess).not.toHaveBeenCalled();
  });

  test('a coach who reaches BOTH athletes ends the pairing and it is audited', async () => {
    mockGet.mockResolvedValueOnce({ mentor_athlete_id: 'ath-mine', mentee_athlete_id: 'ath-also-mine' });
    mockEnd.mockResolvedValueOnce({ mentorship_id: 'm-1', mentor_athlete_id: 'ath-mine', ended_on: '2026-08-25' });

    const response = await DELETE(request());

    expect(response.status).toBe(200);
    expect(mockAccess).toHaveBeenCalledTimes(2);
    expect(mockAccess).toHaveBeenCalledWith(expect.anything(), 'ath-mine');
    expect(mockAccess).toHaveBeenCalledWith(expect.anything(), 'ath-also-mine');
    expect(mockEnd).toHaveBeenCalledTimes(1);
    expect(writePilotAuditEvent).toHaveBeenCalledTimes(1);
  });
});

describe('GET /api/pilot/achievements/mentorships (audit F-11)', () => {
  // The bug: a family entitled to one child was sent the whole pairing row,
  // which carries the OTHER child's athlete id and the coach's free-text note.
  // Made-up values only. The asked-about child is ath-own: the mentee in the
  // first pairing, the mentor in the second. `created_by_account_id` is not a
  // Mentorship column: it stands for a column a later change adds to the row,
  // which must not reach a family unless someone names it in the projection.
  const ROWS = [
    {
      mentorship_id: 'm-1',
      mentor_athlete_id: 'ath-other-1',
      mentor_name: 'Mentor Sampleton',
      mentee_athlete_id: 'ath-own',
      mentee_name: 'Own Example',
      started_on: '2026-11-01',
      ended_on: null,
      note: 'coach note one',
      created_by_account_id: 'acct-made-up-coach',
    },
    {
      mentorship_id: 'm-2',
      mentor_athlete_id: 'ath-own',
      mentor_name: 'Own Example',
      mentee_athlete_id: 'ath-other-2',
      mentee_name: 'Mentee Fixturely',
      started_on: '2026-10-01',
      ended_on: '2026-11-15',
      note: 'coach note two',
      created_by_account_id: 'acct-made-up-coach',
    },
  ];

  function as(role: string) {
    mockRequirePrincipal.mockResolvedValue({
      accountId: 'acct-1',
      role,
      organizationId: 'org-a',
      athleteId: role === 'athlete' ? 'ath-own' : null,
    });
  }

  function read(query = 'athlete_id=ath-own') {
    return GET(new NextRequest(`https://ppbf.example/api/pilot/achievements/mentorships?${query}`));
  }

  beforeEach(() => {
    mockList.mockResolvedValue(ROWS.map((row) => ({ ...row })));
  });

  describe.each(['parent', 'athlete'])('as %s', (role) => {
    test("is sent neither the other child's athlete id nor the coach's note, and can still tell its side", async () => {
      as(role);
      const response = await read();

      expect(response.status).toBe(200);
      expect(mockAccess).toHaveBeenCalledWith(expect.objectContaining({ role }), 'ath-own');
      expect(mockList).toHaveBeenCalledWith('org-a', 'ath-own');
      const text = await response.text();
      for (const withheld of ['ath-other-1', 'ath-other-2', 'coach note one', 'coach note two', 'acct-made-up-coach']) {
        expect(text).not.toContain(withheld);
      }
      // F-11 part B (Jason 2026-12-24, "B: First + last initial"): the other
      // child's full name is nowhere in the answer, not even its last word.
      for (const withheld of ['Mentor Sampleton', 'Mentee Fixturely', 'Sampleton', 'Fixturely']) {
        expect(text).not.toContain(withheld);
      }
      const { items } = JSON.parse(text);
      expect(items).toStrictEqual([
        {
          mentorship_id: 'm-1',
          mentor_athlete_id: null,
          mentor_name: 'Mentor S.',
          mentee_athlete_id: 'ath-own',
          mentee_name: 'Own Example',
          started_on: '2026-11-01',
          ended_on: null,
          note: null,
        },
        {
          mentorship_id: 'm-2',
          mentor_athlete_id: 'ath-own',
          mentor_name: 'Own Example',
          mentee_athlete_id: null,
          mentee_name: 'Mentee F.',
          started_on: '2026-10-01',
          ended_on: '2026-11-15',
          note: null,
        },
      ]);
      // The family screen's side test (AthleteAchievements.tsx).
      expect(items.map((link: { mentor_athlete_id: string | null }) => link.mentor_athlete_id === 'ath-own')).toEqual([
        false,
        true,
      ]);
    });

    test('a role named in the request changes nothing: the role is the session\'s', async () => {
      as(role);
      const text = await (await read('athlete_id=ath-own&role=coach')).text();
      expect(text).not.toContain('ath-other-1');
      expect(text).not.toContain('coach note one');
      expect(text).not.toContain('Sampleton');
    });

    test('two other children with the same short form are numbered oldest pairing first, never given more letters', async () => {
      as(role);
      // ROWS[0] started 2026-11-01, ROWS[1] 2026-10-01: the older pairing is (1).
      mockList.mockResolvedValue([
        { ...ROWS[0], mentor_name: 'Mentor Sampleton' },
        { ...ROWS[1], mentee_name: 'Mentor Sanderling' },
      ]);
      const text = await (await read()).text();
      const { items } = JSON.parse(text);
      expect(items.map((link: { mentor_name: string; mentee_name: string }) => [link.mentor_name, link.mentee_name])).toEqual([
        ['Mentor S. (2)', 'Own Example'],
        ['Own Example', 'Mentor S. (1)'],
      ]);
      for (const withheld of ['Sampleton', 'Sanderling', 'Mentor Sa']) {
        expect(text).not.toContain(withheld);
      }
    });

    // CHATGPT CHANGES F1 on ad9cebb8: a name that cannot be read
    // first-name-first goes out as '' (the screen's unnamed-child fallback),
    // never raw. Only a normal name of two or more words is shortened.
    // Claude review P1-P3 on 57452a20: invisible fillers, a whole Han or
    // Hangul surname, a ligature initial. Each surname is checked by itself.
    test.each([
      ['a Hangul filler between the names', 'Mentor\u3164Sampleton Lee', 'Sampleton'],
      ['a combining grapheme joiner between the names', 'Mentor\u034FSampleton Lee', 'Sampleton'],
      ['a one-character Han surname', 'Mentor \u738B', '\u738B'],
      ['a one-character Hangul surname', 'Mentor \uAE40', '\uAE40'],
      ['a ligature as the initial', 'Mentor \uFB00ampleton', '\uFB00'],
    ])('%s: the other child is sent no name', async (_case, recorded, surname) => {
      as(role);
      mockList.mockResolvedValue([{ ...ROWS[0], mentor_name: recorded }]);
      const text = await (await read()).text();
      const [item] = JSON.parse(text).items;
      expect(item.mentor_name).toBe('');
      expect(item.mentee_name).toBe('Own Example');
      expect(text).not.toContain(recorded);
      expect(text).not.toContain(surname);
    });

    test.each([
      ['one word', 'Sampleton', ''],
      ['surname first with a comma', 'Sampleton, Mentor', ''],
      ['no space', 'MentorSampleton', ''],
      ['an email stored as the name', 'mentor.sampleton@example.test', ''],
      ['a login stored as the name', 'Mentor mentor_sampleton', ''],
      ['a full-width at sign', 'Mentor Sampleton＠example', ''],
      // Claude review N1 on b5651804.
      ['a semicolon after the surname', 'Sampleton; Mentor', ''],
      ['a colon after the surname', 'Sampleton: Mentor', ''],
      ['the surname in brackets', '(Sampleton) Mentor', ''],
      ['an Arabic comma', 'Sampleton\u060C Mentor', ''],
      ['an ideographic comma', 'Sampleton\u3001 Mentor', ''],
      ['a zero-width space between the names', 'Mentor\u200BSampleton Lee', ''],
      ['a soft hyphen between the names', 'Mentor\u00ADSampleton Lee', ''],
      ['a normal two-word name', 'Mentor Sampleton', 'Mentor S.'],
    ])('%s: the other child is sent %p, never the recorded name', async (_case, recorded, sent) => {
      as(role);
      mockList.mockResolvedValue([{ ...ROWS[0], mentor_name: recorded }]);
      const text = await (await read()).text();
      const [item] = JSON.parse(text).items;
      expect(item.mentor_name).toBe(sent);
      expect(item.mentee_name).toBe('Own Example');
      expect(text).not.toContain(recorded);
      expect(text).not.toContain('Sampleton');
      expect(text).not.toContain('sampleton');
    });
  });

  describe.each(['coach', 'organization_admin', 'admin'])('as %s', (role) => {
    test('the answer is byte-for-byte the whole rows, as before', async () => {
      as(role);
      const response = await read();

      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toBe(JSON.stringify({ ok: true, items: ROWS }));
      expect(text).toContain('"mentor_name":"Mentor Sampleton"');
      expect(text).toContain('"mentee_name":"Mentee Fixturely"');
    });
  });
});
