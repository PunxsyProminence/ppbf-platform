/**
 * @jest-environment jsdom
 */

// THE NEW LOOK FOR EVERY PAGE: who gets it, where it is kept, which room a page
// stands in, and the way back. How it is drawn is app/houseLookSheet.test.ts.

import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { usePathname } from 'next/navigation';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import PlateVariantGround from '../PlateVariantGround';
import { HOUSE_LOOK_SCRIPT } from './houseLookScript';
import { LOOK_FOR_EVERYBODY, LOOK_KEY } from './looks';
import { roomOf, ROOMS } from './roomOf';

jest.mock('next/navigation', () => ({ usePathname: jest.fn(() => '/coach') }));
const at = usePathname as unknown as jest.Mock;

/** What <html> wears before React runs, at an address. */
function firstPaint(address: string): string | null {
  document.documentElement.removeAttribute('data-look');
  window.history.replaceState(null, '', address);
  new Function(HOUSE_LOOK_SCRIPT)();
  return document.documentElement.getAttribute('data-look');
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  jest.restoreAllMocks();
  document.documentElement.removeAttribute('data-look');
  window.history.replaceState(null, '', '/');
});

describe('who gets it', () => {
  it('is nobody, until somebody asks', () => {
    // Turning the whole app over for everybody is this word, and it is Jason's to say.
    expect(LOOK_FOR_EVERYBODY.house).toBe('old');
    expect(firstPaint('/coach')).toBeNull();
  });

  it('is a device that asked, before the first paint, and that device from then on', () => {
    expect(firstPaint('/coach?look=new')).toBe('new');
    window.localStorage.setItem(LOOK_KEY, 'new');
    expect(firstPaint('/admin/people')).toBe('new');
    expect(firstPaint('/admin/people?look=old')).toBeNull();
  });

  it('is not somebody whose address or storage holds something else', () => {
    window.localStorage.setItem(LOOK_KEY, '"><script>');
    expect(firstPaint('/coach?look=shiny')).toBeNull();
  });

  it('still answers the address when the device blocks storage', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(firstPaint('/coach?look=new')).toBe('new');
    expect(firstPaint('/coach')).toBeNull();
  });

  it('builds its script on the server out of real words', () => {
    // What a server file imports from a 'use client' module arrives as undefined, and no test run in one process can see it.
    expect(HOUSE_LOOK_SCRIPT).not.toContain('undefined');
    for (const file of ['looks.ts', 'houseLookScript.ts']) {
      const source = readFileSync(path.join(__dirname, file), 'utf8');
      expect(source).not.toMatch(/^\s*['"]use client['"]/m);
      expect([...source.matchAll(/from '([^']+)'/g)].map(([, one]) => one).filter((one) => one !== './looks')).toEqual([]);
    }
    expect(readFileSync(path.join(__dirname, '../../app/layout.tsx'), 'utf8')).toMatch(/<body[^>]*>\s*<script dangerouslySetInnerHTML=\{\{ __html: HOUSE_LOOK_SCRIPT \}\} \/>/);
  });
});

describe('the way back', () => {
  const link = () => screen.queryByRole('link', { name: 'Use the old look' });
  const open = (page: string) => {
    at.mockReturnValue(page);
    window.history.replaceState(null, '', page);
    return render(<PlateVariantGround><main /></PlateVariantGround>);
  };

  it('is at the foot of a page in the new look, and nowhere in the old one', () => {
    const today = open('/coach');
    expect(link()).toBeNull();
    today.unmount();
    window.localStorage.setItem(LOOK_KEY, 'new');
    open('/coach');
    expect(link()).toHaveAttribute('href', '?look=old');
  });

  it.each(['/wall', '/print', '/coach/drills'])('is not added to %s, which draws itself', (page) => {
    window.localStorage.setItem(LOOK_KEY, 'new');
    open(page);
    expect(link()).toBeNull();
  });
});

describe('which room a page stands in', () => {
  const pages = (readdirSync(path.join(__dirname, '../../app'), { recursive: true }) as string[])
    .filter((file) => path.basename(file) === 'page.tsx')
    .map((file) => `/${path.dirname(file).split(path.sep).join('/')}`.replace(/^\/\.$/, '/'));

  it('is the front of the building only for pages anybody may open, so a new page is given a room on purpose', () => {
    expect(pages.length).toBeGreaterThan(150);
    expect(pages.filter((page) => roomOf(page) === 'street').sort()).toEqual([
      '/', '/activate', '/auth/link', '/change-pin', '/donate', '/help', '/login', '/notices', '/privacy', '/public', '/refund-policy',
      '/store', '/store/[organizationId]',
    ]);
  });

  it('has a page in every room, and a wall for every room that is dressed', () => {
    expect([...new Set(pages.map(roomOf))].sort()).toEqual([...ROOMS].sort());
    const sheet = readFileSync(path.join(__dirname, '../../app/house-look.css'), 'utf8');
    expect(ROOMS.filter((room) => room !== 'plain' && !sheet.includes(`[data-room='${room}'] {`))).toEqual([]);
  });

  it('goes by whole words of the address, the longer one first', () => {
    expect(roomOf('/coach/drills')).toBe('cabinet');
    expect(roomOf('/coach/drills-old')).toBe('floor');
    expect(roomOf('/coach/athlete-safety/limits')).toBe('clinic');
    expect(roomOf('/wallpaper')).toBe('street');
    expect(roomOf(null)).toBe('street');
  });

  it('is written on the ground every page stands on', () => {
    at.mockReturnValue('/admin/people');
    const { container } = render(<PlateVariantGround><main /></PlateVariantGround>);
    expect(container.querySelector('[data-room]')).toHaveAttribute('data-room', 'frontdesk');
    expect(container.querySelector('[data-room] main')).not.toBeNull();
  });
});
