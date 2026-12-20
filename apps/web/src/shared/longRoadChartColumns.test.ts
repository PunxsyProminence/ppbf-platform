// The screen's five chart headings (LONG_ROAD_CHART_COLUMNS, shared with the client) must equal the route's own LONG_ROAD_TABLE_COLUMNS in the same order: the "Learn more" part accepts the
// chart only when the route's columns equal them, so this pins the two together (NUTRI-1 PR 9, lane S2c follow-up; App Overwatch 2026-12-19).

jest.mock('../server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

import { LONG_ROAD_TABLE_COLUMNS } from '../server/pilot/longRoadSupplementTable';
import { LONG_ROAD_CHART_COLUMNS } from './nutritionLogLines';

test('the screen\'s five chart headings equal the route\'s columns, in order', () => {
  expect([...LONG_ROAD_CHART_COLUMNS]).toEqual([...LONG_ROAD_TABLE_COLUMNS]);
});
