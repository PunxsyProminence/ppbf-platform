/**
 * @jest-environment jsdom
 */

// Every test of how this page works, once more in the old look: it is the quick way back, so it has to keep working (#3131).

import { LOOK_KEY } from '@/components/look/looks';
import './page.test';

beforeEach(() => window.localStorage.setItem(LOOK_KEY, 'old'));
afterEach(() => {
  expect(document.querySelector('.booth')).toBeNull();
  window.localStorage.removeItem(LOOK_KEY);
});
