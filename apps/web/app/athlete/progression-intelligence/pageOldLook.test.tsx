/**
 * @jest-environment jsdom
 */

// Everything page.test.tsx holds this page to in the look everybody sees, held again on a device that keeps the old look.

import { wearTheOldLook } from '@/src/testing/openDrawers';

beforeEach(wearTheOldLook);
afterAll(() => window.localStorage.clear());

// eslint-disable-next-line @typescript-eslint/no-require-imports
require('./page.test');
