import * as fromServer from '@/src/server/pilot/workoutTemplates';
import { issueOrder, issueParents } from './templateIssueOrder';

// Moved word for word from workoutTemplates.ts (lane STEPWORDS-1, 3A-F6) so the template page can list
// steps in the order they are issued. The full rule is pinned in workoutTemplateIssue.test.ts and
// sessionScriptAuthoring.test.ts through the re-export; this pins that both names are one function.

describe('templateIssueOrder', () => {
  it('is the very function issuing and plan-making read, re-exported by workoutTemplates.ts', () => {
    expect(fromServer.issueOrder).toBe(issueOrder);
    expect(fromServer.issueParents).toBe(issueParents);
  });

  it('puts a nested step straight after the step it sits inside, and leaves the items unchanged', () => {
    const items = [
      { item_id: 'a', ordinal: 1, details: {} },
      { item_id: 'b', ordinal: 2, details: {} },
      { item_id: 'c', ordinal: 3, details: { within_item_id: 'a' } },
    ];
    const before = JSON.stringify(items);

    expect(issueOrder(items).map((item) => item.item_id)).toEqual(['a', 'c', 'b']);
    expect(issueParents(items)).toEqual(new Map([['a', null], ['b', null], ['c', 'a']]));
    expect(JSON.stringify(items)).toBe(before);
  });
});
