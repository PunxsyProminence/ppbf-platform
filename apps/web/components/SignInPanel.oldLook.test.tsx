/**
 * @jest-environment jsdom
 */

// Every test of how sign-in works, once more in the old look: it is the quick
// way back, so it has to keep working (#3131).

import { LOOK_KEY } from './look/looks';
import './SignInPanel.test';

beforeEach(() => window.localStorage.setItem(LOOK_KEY, 'old'));
afterEach(() => {
  expect(document.querySelector('.lockers')).toBeNull();
  window.localStorage.removeItem(LOOK_KEY);
});
