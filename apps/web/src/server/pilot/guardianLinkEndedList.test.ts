// D24 (LISTWORDS-1): the admin's guardian-link list says which links have
// ended at 18. The answer is guardianLinkEnded's; no date of birth leaves.

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

import { query } from './db';
import { listOrganizationGuardianLinks } from './staffProvisioning';

const mockQuery = jest.mocked(query);

function row(athlete_id: string, dob: string | null) {
  return { account_id: 'acc-1', parent_id: 'par-1', athlete_id, athlete_full_name: 'Athlete', relationship_to_athlete: 'mother', dob };
}

afterEach(() => jest.resetAllMocks());

test('an 18-year-old ends the link; a 17-year-old and an unknown date of birth do not; no dob is returned', async () => {
  const now = new Date();
  const years = (n: number) => `${now.getFullYear() - n}-01-01`;
  mockQuery.mockResolvedValueOnce([row('adult', years(30)), row('minor', years(10)), row('unknown', null)] as never);

  const links = await listOrganizationGuardianLinks('org-1');

  expect(Object.fromEntries(links.map((l) => [l.athlete_id, l.link_ended]))).toEqual({ adult: true, minor: false, unknown: false });
  for (const link of links) expect(link).not.toHaveProperty('dob');
});

test('the 18th birthday on the gym day is the boundary', async () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-06-15T16:00:00Z'));
  try {
    mockQuery.mockResolvedValueOnce([row('turned', '2008-06-15'), row('tomorrow', '2008-06-16')] as never);
    const links = await listOrganizationGuardianLinks('org-1');
    expect(Object.fromEntries(links.map((l) => [l.athlete_id, l.link_ended]))).toEqual({ turned: true, tomorrow: false });
  } finally {
    jest.useRealTimers();
  }
});
