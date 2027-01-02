/**
 * @jest-environment jsdom
 */

// Four old Phase 1 pages are left out of the Workout Templates list and nowhere else (hiddenWorkoutTemplates.ts).

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { cleanup, render, screen } from '@testing-library/react';

import CoachWorkoutTemplatesPage from './page';
import { HIDDEN_WORKOUT_TEMPLATE_IDS } from '@/src/shared/hiddenWorkoutTemplates';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));
jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

const OLD_PAGES = ['wtp_6bdab8e5169726', 'wtp_b604cd74564a8c', 'wtp_e3aa9cda9f1675', 'wtp_4d5eb0ed94d617'];
const template = (template_id: string, name: string, lineage_id = template_id) => ({
  organization_id: 'org-1', template_id, lineage_id, version: 1, supersedes_template_id: null, superseded_at: null, name,
  session_type: 'group_class', difficulty: 'beginner', age_band: '11-14', duration_minutes: 60, intent: null, coach_notes: null,
  requires_coach_authorization: false, active: true, created_by_account_id: null, created_by_role: null,
  created_at: '2026-08-01T00:00:00.000Z', updated_at: '2026-08-01T00:00:00.000Z',
});
const old = OLD_PAGES.map((id, i) => template(id, `Old Page ${i + 1}`));

afterEach(() => {
  cleanup();
  window.history.pushState({}, '', '/coach/workout-templates');
});

it('names those four and no other', () => {
  expect([...HIDDEN_WORKOUT_TEMPLATE_IDS].sort()).toEqual([...OLD_PAGES].sort());
});

it("leaves the four out of the list and its count, lists a coach's own edit of one, and still opens one by its address", async () => {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => ({
    ok: true,
    json: async () => (String(input).includes('template_id=')
      ? { template: old[0], items: [] }
      : { templates: [...old, template('wtp_the_coachs_edit', 'Old Page 2, edited', OLD_PAGES[1]), template('wtp_other', 'Another Page')] }),
  })) as unknown as typeof fetch;
  window.history.pushState({}, '', `/coach/workout-templates?template=${OLD_PAGES[0]}`);

  render(<CoachWorkoutTemplatesPage />);

  expect(await screen.findByText('2 templates.')).toBeInTheDocument();
  expect(Array.from(document.querySelectorAll('article h3')).map((heading) => heading.textContent)).toEqual(['Old Page 2, edited', 'Another Page']);
  expect(await screen.findByRole('region', { name: 'Old Page 1' })).toBeInTheDocument();
});
