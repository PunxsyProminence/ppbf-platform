// LISTWORDS-1 D12 (an AI decision under Jason's 2026-12-11 words): the class
// list read names the plan a class runs, from the newest version of the
// plan's lineage in the SAME organization, and selects nothing else of it.

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

import { query } from './db';
import { listSchedulerStore } from './schedulerDb';

const mockQuery = jest.mocked(query);

afterEach(() => jest.resetAllMocks());

test('the classes read selects the plan name through the lineage head, scoped to the gym, and no script id', async () => {
  mockQuery
    .mockResolvedValueOnce([{ class_id: 'c-1', title: 'Fundamentals', plan_name: 'Friday sparring' }] as never)
    .mockResolvedValue([] as never);

  const store = await listSchedulerStore('org-1');

  expect(store.classes[0]).toMatchObject({ class_id: 'c-1', plan_name: 'Friday sparring' });
  const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
  expect(params).toEqual(['org-1']);
  const compact = sql.replace(/\s+/g, ' ');
  expect(compact).toMatch(/as plan_name/);
  expect(compact).toMatch(/from pilot\.session_scripts linked join pilot\.session_scripts s on s\.organization_id = linked\.organization_id and s\.lineage_id = linked\.lineage_id/);
  expect(compact).toMatch(/linked\.organization_id = c\.organization_id and linked\.script_id = c\.script_id order by s\.version desc limit 1/);
  expect(compact).toMatch(/where c\.organization_id = \$1/);
  // Only the name leaves the read: the plan's id is not a selected column.
  expect(compact).not.toMatch(/c\.script_id,|, c\.script_id as|select c\.script_id/);
});
