/** @jest-environment jsdom */
// DRILLCUE-1 PR a: the opened instruction carries the gym's cues in the order written.
import { render, screen } from '@testing-library/react';

import CoachInstructionPanel from './CoachInstructionPanel';
import { readAssignmentInstruction } from './drillInstructionRead';

const coachDrill = {
  drill_id: 'ref-1', name: 'Catch and Return', cues: [
    { cue_family: 'b', cue_text: 'Catalog b' }, { cue_family: 'a', cue_text: 'Catalog a' },
  ], scale_levels: [], stop_rules: [], universal_stop_rules: [],
};

function answer(body: unknown) {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body }) as unknown as typeof fetch;
}

test('available: the view shows the gym cues, unsorted, instead of the catalog cues', async () => {
  answer({ assignment_id: 'a1', assigned_by: 'Coach', state: 'available', audience: 'coach', drill: coachDrill, operational_lifecycle: 'current', athlete_access: 'all_work', gym_cues: ['Zed first', 'Alpha second'] });
  const opened = await readAssignmentInstruction('a1', new AbortController().signal);
  expect(opened.view?.cues).toStrictEqual(['Zed first', 'Alpha second']);
});

test('available with no gym cues: the catalog cues show as before', async () => {
  answer({ assignment_id: 'a1', assigned_by: 'Coach', state: 'available', audience: 'coach', drill: coachDrill, operational_lifecycle: 'current', athlete_access: 'all_work', gym_cues: null });
  const opened = await readAssignmentInstruction('a1', new AbortController().signal);
  expect(opened.view?.cues).toStrictEqual(['Catalog a', 'Catalog b']);
});

test('gym_written: the panel lists the gym cues under the existing sentence', async () => {
  answer({ assignment_id: 'a1', assigned_by: 'Coach', state: 'gym_written', gym_cues: ['Chin down', 'Hands up'] });
  const opened = await readAssignmentInstruction('a1', new AbortController().signal);
  render(<CoachInstructionPanel loading={false} failed={false} opened={opened} />);
  expect(screen.getByText(/written by this gym/)).toBeTruthy();
  expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toStrictEqual(['Chin down', 'Hands up']);
});
