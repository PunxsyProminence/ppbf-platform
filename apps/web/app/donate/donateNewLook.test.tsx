/** @jest-environment jsdom */
// THE DONATE PAGE IN BOTH LOOKS (issue #3131): one drawing, dressed on screen only. The codes, the words, the links and
// the printed sign are the same.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';

import { LOOK_KEY } from '@/components/look/looks';
import { DONATION_LINKS } from '@/src/shared/donationLinks';
import { decodeQr } from '@/src/testing/decodeQr';

import DonatePage from './page';

jest.mock('@/src/server/pilot/organizationProfileStore', () => ({
  getOperatingOrganizationProfile: async () => jest.requireActual('@/src/testing/organizationProfileFixtures').PPBF_PROFILE,
}));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children, ...rest }: { children: ReactNode; href: string }) => <a {...rest}>{children}</a> }));

const sheet = readFileSync(path.join(__dirname, 'DonateRoom.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

async function open(look: 'old' | 'everybody') {
  cleanup();
  window.localStorage.clear();
  if (look === 'old') window.localStorage.setItem(LOOK_KEY, 'old');
  return render(await DonatePage()).container;
}
/** The page without the new look's clothes: its own classes and its paper mark. */
const undressed = (page: HTMLElement) => {
  const copy = page.cloneNode(true) as HTMLElement;
  const worn = new Set([...sheet.matchAll(/\.([a-z]+)/g)].map(([, name]) => name));
  for (const one of copy.querySelectorAll('*')) {
    one.removeAttribute('data-paper');
    const kept = [...one.classList].filter((name) => !worn.has(name));
    if (kept.length) one.setAttribute('class', kept.join(' '));
    else one.removeAttribute('class');
  }
  return copy.innerHTML;
};

it('is dressed for everybody, and undressed on a device that keeps the old look', async () => {
  expect((await open('everybody')).querySelectorAll('.can')).toHaveLength(2);
  expect((await open('old')).querySelectorAll('.can, .board, [data-paper]')).toHaveLength(0);
});

it('is the same page under the clothes: every word, link, code, style and class the printed sign is found by', async () => {
  const old = (await open('old')).innerHTML;
  expect(undressed(await open('everybody'))).toBe(old);
  for (const part of ['donate-page', 'donate-sign', 'donate-choices', 'donate-qr']) expect(old).toContain(part);
});

it('draws two codes that read as the two donation links', async () => {
  const codes = [...(await open('everybody')).querySelectorAll('.donate-qr')];
  expect(codes.map((one) => decodeQr(one as SVGSVGElement))).toEqual([DONATION_LINKS.oneTime, DONATION_LINKS.monthly]);
});

it('wears its clothes on screen only, and puts nothing on a code', () => {
  const outside = sheet.replace(/@media screen \{[\s\S]*?\n\}/, '').replace(/@media screen and \(forced-colors: active\) \{.*\}/, '').trim();
  expect(outside).toBe('');
  expect(sheet).not.toMatch(/svg|donate-qr|filter|opacity|rotate/);
  // The lid ends above where the label starts, and the tin is behind it.
  const px = (part: string, what: string) => Number(new RegExp(`\\.${part} \\{[^}]*?[ ;]${what}: (\\d+)(?:px)?`).exec(sheet)?.[1]);
  expect(px('can::after', 'top') + px('can::after', 'height')).toBeLessThan(px('can', 'padding'));
  expect(sheet).toMatch(/\.can::before \{[^}]*z-index: -1;/);
});
