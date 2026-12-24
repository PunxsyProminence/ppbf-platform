/**
 * @jest-environment jsdom
 */

// SHADOW U3: every state and reason code the knowledge ladder reader can return has words on the knowledge page, an
// unrecognised one falls back to a plain sentence, and without a `ladder` in the answer the page is as it was.

import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';

import KnowledgeGraphPage from './page';
import KnowledgeLadderCard, {
  LADDER_COUNTED_SENTENCE,
  LADDER_REASON_SENTENCES,
  LADDER_UNKNOWN_SENTENCE,
  ladderSubjects,
} from './KnowledgeLadderCard';
import { KNOWLEDGE_LADDER_REASONS, type KnowledgeLadderState } from '@/src/server/pilot/knowledgeLadderReader';

// The reader's reason list is the source of truth; its database module does not load under jsdom.
jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn() }));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function record(overrides: Partial<KnowledgeLadderState> = {}): KnowledgeLadderState {
  return {
    snapshot_id: 's1',
    policy_kind: 'pattern_formation',
    athlete_id: 'ath-1',
    behaviour_key: 'drops_lead_hand',
    tier: 'established',
    pattern_snapshot_id: null,
    intervention_id: null,
    outcome_id: null,
    counted: true,
    reasons: [],
    created_at: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

const card = (...items: KnowledgeLadderState[]) => render(<KnowledgeLadderCard subject={ladderSubjects(items)[0]} />);

test('every reason code the reader can return has its own sentence', () => {
  expect(Object.keys(LADDER_REASON_SENTENCES).sort()).toEqual([...KNOWLEDGE_LADDER_REASONS].sort());
  const sentences = KNOWLEDGE_LADDER_REASONS.map((reason) => LADDER_REASON_SENTENCES[reason]);
  expect(new Set(sentences).size).toBe(KNOWLEDGE_LADDER_REASONS.length);
  for (const reason of KNOWLEDGE_LADDER_REASONS) {
    const { unmount } = card(record({ counted: false, reasons: [reason] }));
    expect(screen.getByText(LADDER_REASON_SENTENCES[reason])).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Pattern' }).textContent).toContain('Pattern: Not counted');
    expect(screen.queryByText(LADDER_UNKNOWN_SENTENCE)).toBeNull();
    unmount();
  }
});

test('a counted record says so, with its level, and several reasons are all shown', () => {
  const first = card(record());
  expect(screen.getByRole('group', { name: 'Pattern' }).textContent).toContain('Pattern: Counted');
  expect(screen.getByText(LADDER_COUNTED_SENTENCE)).toBeTruthy();
  expect(screen.getByText('Level: Established')).toBeTruthy();
  expect(screen.getByText('drops lead hand')).toBeTruthy();
  first.unmount();

  card(record({ counted: false, tier: 'emerging', reasons: ['TIER_NOT_ESTABLISHED', 'SUPERSEDED'] }));
  expect(screen.getByText('Level: Emerging')).toBeTruthy();
  expect(screen.getByText(LADDER_REASON_SENTENCES.TIER_NOT_ESTABLISHED)).toBeTruthy();
  expect(screen.getByText(LADDER_REASON_SENTENCES.SUPERSEDED)).toBeTruthy();
});

test('each level, no level, and values this page does not know', () => {
  for (const [tier, words] of [['pattern', 'Level: Pattern'], [null, 'Level: None yet'], ['constructor', 'Level: Unknown']] as const) {
    const { unmount } = card(record({ tier: tier as KnowledgeLadderState['tier'], counted: false, reasons: ['TIER_NOT_ESTABLISHED'] }));
    expect(screen.getByText(words)).toBeTruthy();
    unmount();
  }
  for (const reasons of [['SOMETHING_NEW'], ['toString'], []]) {
    const { unmount } = card(record({ counted: false, reasons: reasons as KnowledgeLadderState['reasons'] }));
    expect(screen.getByText(LADDER_UNKNOWN_SENTENCE)).toBeTruthy();
    unmount();
  }
});

test('one entry per athlete and behaviour: the newest pattern record, with its lesson beside it', () => {
  const subjects = ladderSubjects([
    record({ snapshot_id: 'l1', policy_kind: 'athlete_lesson', tier: null, counted: false, reasons: ['LESSON_BAR_HELD'] }),
    record({ snapshot_id: 'new' }),
    record({ snapshot_id: 'old', counted: false, reasons: ['SUPERSEDED'] }),
    record({ snapshot_id: 'other', athlete_id: 'ath-2' }),
  ]);
  expect(subjects.map((subject) => [subject.athleteId, subject.pattern?.snapshot_id, subject.lesson?.snapshot_id ?? null]))
    .toEqual([['ath-1', 'new', 'l1'], ['ath-2', 'other', null]]);
  render(<KnowledgeLadderCard subject={subjects[0]} />);
  const lesson = screen.getByRole('group', { name: 'Lesson' });
  expect(lesson.textContent).toContain('Lesson: Not counted');
  expect(lesson.textContent).toContain(LADDER_REASON_SENTENCES.LESSON_BAR_HELD);
  expect(lesson.textContent).not.toContain('Level:');
});

function answer(body: Record<string, unknown>) {
  global.fetch = jest.fn(async (url: unknown) => (
    String(url).includes('/api/pilot/shadow/knowledge-projection')
      ? ({ ok: true, json: async () => ({ ok: true, items: [], ...body }) } as Response)
      : ({ ok: true, json: async () => ({ authenticated: true, role: 'coach' }) } as Response)
  )) as unknown as typeof fetch;
}

test('the page shows the ladder in the Pattern stream and counts it among the nodes shown', async () => {
  answer({ ladder: { items: [record()], truncated: false } });
  const { container } = render(<KnowledgeGraphPage />);

  await waitFor(() => expect(screen.getByText(LADDER_COUNTED_SENTENCE)).toBeTruthy());
  const column = screen.getByRole('heading', { name: 'Pattern' }).closest('section');
  expect(column?.textContent).toContain('drops lead hand');
  expect(column?.textContent).not.toContain('No items.');
  expect(container.textContent).toContain('NODES SHOWN: 1');
  expect(screen.queryByText(/No SHADOW knowledge projection data exists/)).toBeNull();
  expect(screen.queryByText(/Older ones may be missing/)).toBeNull();
});

test('a cut-off read says older records may be missing', async () => {
  answer({ ladder: { items: [record()], truncated: true } });
  render(<KnowledgeGraphPage />);

  expect(await screen.findByText('Only the most recent pattern records are shown. Older ones may be missing.')).toBeTruthy();
});

test('with no ladder in the answer (switch off, or not staff) the page shows no state at all', async () => {
  answer({});
  const { container } = render(<KnowledgeGraphPage />);

  await waitFor(() => expect(screen.getAllByText('No items.')).toHaveLength(4));
  expect(screen.queryAllByRole('group')).toEqual([]);
  expect(container.textContent).not.toMatch(/Counted|Level:/);
  expect(container.textContent).toContain('NODES SHOWN: 0');
});
