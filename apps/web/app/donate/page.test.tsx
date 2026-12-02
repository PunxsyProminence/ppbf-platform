/** @jest-environment jsdom */
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';

import DonatePage, { generateMetadata } from './page';
import { DONATION_LINKS } from '@/src/shared/donationLinks';
import { decodeQr } from '@/src/testing/decodeQr';

jest.mock('@/src/server/pilot/organizationProfileStore', () => ({
  getOperatingOrganizationProfile: async () => jest.requireActual('@/src/testing/organizationProfileFixtures').PPBF_PROFILE,
}));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a> }));

test('each button sits with a code that decodes to the same link', async () => {
  const { container } = render(await DonatePage());
  const choices = Array.from(container.querySelectorAll('.donate-choices > div'));
  const read = choices.map((choice) => {
    const anchor = choice.querySelector('a') as HTMLAnchorElement;
    return [anchor.textContent, anchor.getAttribute('href'), decodeQr(choice.querySelector('svg') as SVGSVGElement)];
  });
  expect(read).toEqual([
    ['Donate', DONATION_LINKS.oneTime, DONATION_LINKS.oneTime],
    ['Suggested monthly donation', DONATION_LINKS.monthly, DONATION_LINKS.monthly],
  ]);
});

test('states the suggested donation, links the refund policy, and makes no tax claim or payment form', async () => {
  const { container } = render(await DonatePage());
  const text = (container.querySelector('article')?.textContent ?? '').replace(/\s+/g, ' ');
  expect(text).toContain('Cost is never a barrier to training here. Youth train free, and the adult $20 a month is a suggested donation, not a fee.');
  expect(text).not.toMatch(/tax/i);
  expect(container.querySelector('a[href="/refund-policy"]')?.textContent).toBe('Donations, refunds and cancellations');
  expect(container.querySelectorAll('form, button, input')).toHaveLength(0);
  expect((await generateMetadata()).alternates?.canonical).toBe('https://www.punxsyprominence.org/donate');
});
