// LISTWORDS-1 D27 (an AI decision under Jason's 2026-12-11 words): the finished-sessions read
// carries the delivered plan version's own contact structure, scoped to the gym, and nothing
// about any athlete's level.

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

import { query } from './db';
import { listSettledRunsForOrganization } from './sessionScriptRuns';

const mockQuery = jest.mocked(query);

afterEach(() => jest.resetAllMocks());

test('the settled-runs read selects the recorded level from the run and the plan\'s level apart, scoped to the organization', async () => {
  mockQuery.mockResolvedValue([] as never);
  mockQuery.mockResolvedValueOnce([] as never); // sweepIdleRuns' read, whatever it is
  await listSettledRunsForOrganization('org-1');

  const finishedRead = mockQuery.mock.calls.map(([sql]) => String(sql).replace(/\s+/g, ' ')).find((sql) => sql.includes('run_state in (\'completed\', \'abandoned\')'));
  expect(finishedRead).toBeDefined();
  // The coach's recorded level comes from the run itself; the plan's level is only the plan's.
  expect(finishedRead).toMatch(/r\.contact_level_reached as contact_level_reached/);
  expect(finishedRead).toMatch(/s\.contact_structure as contact_structure/);
  expect(finishedRead).toMatch(/left join pilot\.session_scripts s on s\.organization_id = r\.organization_id and s\.script_id = r\.script_id/);
  expect(finishedRead).toMatch(/where r\.organization_id = \$1/);
  // One session's own level: no athlete's level is read here.
  expect(finishedRead).not.toMatch(/athlete_id|session_run_athletes|exposure/i);
});
