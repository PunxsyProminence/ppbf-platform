// What the root layout does with the gym it is given (screenGym.ts chooses it).

import { renderToStaticMarkup } from 'react-dom/server';

import PrintSheet from '@/components/PrintSheet';
import { getScreenGym } from '@/src/server/pilot/screenGym';
import { PPBF_TRACES, SECOND_GYM_PROFILE } from '@/src/testing/organizationProfileFixtures';
import RootLayout, { dynamic, generateMetadata } from './layout';

jest.mock('@/src/server/pilot/screenGym', () => ({ getScreenGym: jest.fn() }));
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }), usePathname: () => '/dashboard' }));
jest.mock('next/font/local', () => () => ({ variable: '' }));
jest.mock('@/app/globals.css', () => ({}));
jest.mock('@/components/GlobalRoleHeader', () => function GlobalRoleHeader() { return null; });
jest.mock('@/components/JobBar', () => function JobBar() { return null; });

const mockGym = getScreenGym as jest.Mock;
const page = async () => renderToStaticMarkup(
  await RootLayout({ children: <PrintSheet eyebrow="Certificate" title="Ten rounds" footNote="Printed today">body</PrintSheet> }),
);

test('a signed-in person\'s own gym is on what they print and in the page title', async () => {
  mockGym.mockResolvedValue({ signedIn: true, profile: SECOND_GYM_PROFILE });
  const html = await page();
  const metadata = await generateMetadata();
  expect(html).toContain('9 Kiln Road, Ridgeway, PA 15853');
  expect(metadata).toEqual({
    metadataBase: new URL('https://www.ridgeway-lantern.example'),
    title: { default: 'RLBF Platform', template: '%s | RLBF Platform' },
    description: 'Ridgeway Lantern Boxing and Fitness ecosystem platform.',
  });
  for (const trace of PPBF_TRACES) expect(html + JSON.stringify(metadata)).not.toMatch(trace);
});

test('a gym known by name only prints its name with no address line', async () => {
  const blank = Object.fromEntries(Object.keys(SECOND_GYM_PROFILE).map((key) => [key, '']));
  mockGym.mockResolvedValue({ signedIn: true, profile: { ...blank, brand: 'Kiln Road Boxing', shortName: 'Kiln Road Boxing', legalName: 'Kiln Road Boxing', physical: { street: '', city: '', region: '', postalCode: '' } } });
  const html = await page();
  expect(html).toContain('Kiln Road Boxing');
  expect(html).not.toContain('print-sheet-address');
  expect(await generateMetadata()).not.toHaveProperty('metadataBase');
});

test('with no gym to name, nothing is named', async () => {
  mockGym.mockResolvedValue({ signedIn: false, profile: null });
  expect(await page()).not.toContain('print-sheet-gym');
  expect(await generateMetadata()).toEqual({ title: { default: 'Platform', template: '%s' } });
});

test('one person\'s page is never prerendered for another', () => {
  expect(dynamic).toBe('force-dynamic');
});
