import { query, queryOne } from './db';
import { HIDDEN_WORKOUT_TEMPLATE_IDS } from './hiddenWorkoutTemplates';
import { getWorkoutTemplateWithItems, listWorkoutTemplates } from './workoutTemplates';

// The four old Phase 1 pages are left out of the library list and nowhere else.

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

const OLD_PAGES = ['wtp_6bdab8e5169726', 'wtp_b604cd74564a8c', 'wtp_e3aa9cda9f1675', 'wtp_4d5eb0ed94d617'];
const row = (template_id: string, lineage_id = template_id) => ({ template_id, lineage_id });

beforeEach(() => jest.resetAllMocks());

it('names those four and no other', () => {
  expect([...HIDDEN_WORKOUT_TEMPLATE_IDS].sort()).toEqual([...OLD_PAGES].sort());
});

it('leaves the four out of the list and keeps every other page', async () => {
  (query as jest.Mock).mockResolvedValue([...OLD_PAGES.map((id) => row(id)), row('wtp_c2c4bec001a56b')]);

  expect((await listWorkoutTemplates('org-1')).map((one) => one.template_id)).toEqual(['wtp_c2c4bec001a56b']);
});

it("lists a coach's own edit of one of those pages: a new id in the same line", async () => {
  (query as jest.Mock).mockResolvedValue([row('wtp_the_coachs_edit', OLD_PAGES[0])]);

  expect(await listWorkoutTemplates('org-1')).toEqual([row('wtp_the_coachs_edit', OLD_PAGES[0])]);
});

it.each(OLD_PAGES)('still opens %s by its id', async (templateId) => {
  (queryOne as jest.Mock).mockResolvedValue(row(templateId));
  (query as jest.Mock).mockResolvedValue([]);

  expect(await getWorkoutTemplateWithItems('org-1', templateId)).toEqual({ template: row(templateId), items: [] });
});
