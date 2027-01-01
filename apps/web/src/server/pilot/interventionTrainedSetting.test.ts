// The lesson engine compares an intervention's trained setting with the behaviour reports' setting as
// text, so the ledger must admit exactly the words the reports use.

import { SETTINGS } from '@/components/InterventionStartFields';

import { ATTEMPT_CONTEXTS } from './behaviourObservations';
import { trainedSettingError } from './interventionExecutions';
import { ATTEMPT_CONTEXT_TYPES } from './trainingAttempts';

test('the ledger admits exactly the setting words the behaviour reports use', () => {
  expect([...ATTEMPT_CONTEXT_TYPES].sort()).toEqual([...ATTEMPT_CONTEXTS].sort());
  for (const word of ATTEMPT_CONTEXTS) expect(trainedSettingError(`context:${word}`)).toBeNull();
  expect(trainedSettingError('context:other')).toMatch(/must be one of/);
});

test('the setting list on the screens offers exactly those words', () => {
  expect(SETTINGS.map((setting) => setting.value).sort()).toEqual(ATTEMPT_CONTEXT_TYPES.map((word) => `context:${word}`).sort());
});
