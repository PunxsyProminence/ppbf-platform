// SHADOW-1 17E-F2. A background Heavy Bag job carried no conversation turns,
// so the worker answered the new question alone. The job now stores the turns
// the inline path would send for the same question, under the same budget, and
// only for a conversation-bound Heavy Bag.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { executeHeavyBagAsync, HEAVY_BAG_JOB_PAYLOAD_BYTES, type HeavyBagInput } from './shadowHeavyBag';
import { enqueueJob } from './shadowJobQueue';
import { budgetConversationHistory } from './shadowConversationHistory';

jest.mock('./shadowJobQueue', () => ({
  enqueueJob: jest.fn(async () => 'job-1'),
  SHADOW_CONTEXT_CONTRACT_VERSION: jest.requireActual('./shadowJobQueue').SHADOW_CONTEXT_CONTRACT_VERSION,
}));

const mockEnqueue = jest.mocked(enqueueJob);

const TURNS: Array<{ role: 'user' | 'assistant'; content: string }> = [
  { role: 'user', content: 'My southpaw keeps walking onto the right hand.' },
  { role: 'assistant', content: 'Work the outside foot first, then the jab.' },
];

function input(overrides: Partial<HeavyBagInput> = {}): HeavyBagInput {
  return {
    message: 'And when he pressures?',
    userId: 'account-1',
    organizationId: 'org-1',
    role: 'coach',
    userProfile: {} as HeavyBagInput['userProfile'],
    tierResult: { tier: 'bronze' } as HeavyBagInput['tierResult'],
    contextOutput: { context: 'Recorded gym context.' } as HeavyBagInput['contextOutput'],
    classification: { complexity: 0.9, topic: 'technique' } as HeavyBagInput['classification'],
    sessionType: 'heavy_bag',
    systemPromptBase: '',
    conversationHistory: TURNS,
    conversationId: 'c0ffee00-1111-4222-8333-444444444444',
    evidenceSnapshot: { bundleId: null, availability: 'unavailable', allowedEvidenceIds: [], citationCatalog: [] },
    ...overrides,
  };
}

function storedPayload(): Record<string, unknown> {
  expect(mockEnqueue).toHaveBeenCalledTimes(1);
  return mockEnqueue.mock.calls[0][0].inputPayload;
}

beforeEach(() => {
  jest.clearAllMocks();
});

test('a conversation-bound Heavy Bag job stores the turns, with the conversation they came from', async () => {
  await executeHeavyBagAsync(input());

  const payload = storedPayload();
  expect(payload.conversationHistory).toEqual(TURNS);
  expect(payload.conversationId).toBe('c0ffee00-1111-4222-8333-444444444444');
});

test('the stored turns are budgeted exactly as the inline path budgets them', async () => {
  const long = Array.from({ length: 14 }, (_, index) => ({
    role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
    content: `${index} `.repeat(1_500),
  }));

  await executeHeavyBagAsync(input({ conversationHistory: long }));

  const stored = storedPayload().conversationHistory as typeof long;
  expect(stored).toEqual(budgetConversationHistory(long));
  expect(stored.length).toBeLessThan(long.length);
});

test('a Heavy Bag job with no conversation stores no turns', async () => {
  await executeHeavyBagAsync(input({ conversationId: undefined, evidenceSnapshot: undefined }));

  expect('conversationHistory' in storedPayload()).toBe(false);
});

test.each(['scout_report', 'board_summary'] as const)('a %s job stores no turns, whatever it was handed', async (sessionType) => {
  await executeHeavyBagAsync(input({ sessionType, conversationId: undefined, evidenceSnapshot: undefined }));

  expect('conversationHistory' in storedPayload()).toBe(false);
});

test('a bound job with no earlier turns stores an empty list', async () => {
  await executeHeavyBagAsync(input({ conversationHistory: undefined }));

  expect(storedPayload().conversationHistory).toEqual([]);
});

/* Reviewer finding (#2545): the inline budget counts characters, the job row's
   cap counts UTF-8 bytes. In a three-byte script the full budget beside a long
   question and context overflowed the row; enqueueJob threw after the route had
   stored the question, so it was never answered. The job now keeps the newest
   whole turns that fit. */
describe('the stored turns fit in the job row', () => {
  const CJK = '拳';

  test('the cap used here is the cap enqueueJob enforces', () => {
    const source = readFileSync(join(__dirname, 'shadowJobQueue.ts'), 'utf8');
    const match = source.match(/const MAX_JOB_PAYLOAD_BYTES = ([\d_]+);/);
    expect(match).not.toBeNull();
    expect(Number(match![1].replace(/_/g, ''))).toBe(HEAVY_BAG_JOB_PAYLOAD_BYTES);
  });

  test('a long three-byte conversation keeps the newest whole turns that fit, and the job is queued', async () => {
    const turns = Array.from({ length: 10 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
      content: `${index}:${CJK.repeat(2_390)}`,
    }));
    await executeHeavyBagAsync(input({
      message: CJK.repeat(12_000),
      contextOutput: { context: CJK.repeat(12_000) } as HeavyBagInput['contextOutput'],
      conversationHistory: turns,
    }));

    const payload = storedPayload();
    expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBeLessThanOrEqual(HEAVY_BAG_JOB_PAYLOAD_BYTES);
    const stored = payload.conversationHistory as typeof turns;
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.length).toBeLessThan(turns.length);
    // The newest turns, in order, whole: the tail of the inline turns, starting on a question.
    expect(stored).toEqual(turns.slice(turns.length - stored.length));
    expect(stored[0].role).toBe('user');
  });

  test('when even one turn cannot fit, the job is queued with none rather than lost', async () => {
    await executeHeavyBagAsync(input({
      message: CJK.repeat(12_000),
      contextOutput: { context: CJK.repeat(12_000) } as HeavyBagInput['contextOutput'],
      conversationHistory: [{ role: 'user', content: CJK.repeat(24_000) }],
    }));

    expect(storedPayload().conversationHistory).toEqual([]);
  });
});
