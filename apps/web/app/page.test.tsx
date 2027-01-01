/** @jest-environment jsdom */
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { PublicGearProduct } from '@/src/server/pilot/gearCatalog';
import HomePage, { generateMetadata } from './page';
import RootLayout, { generateMetadata as generateRootMetadata } from './layout';
import ScreenGymProvider from '@/components/ScreenGymProvider';
import { decodeQr } from '@/src/testing/decodeQr';
import { PPBF_PROFILE } from '@/src/testing/organizationProfileFixtures';

jest.mock('next/link', () => ({ __esModule: true, default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a> }));
jest.mock('./globals.css', () => ({}));
jest.mock('next/font/local', () => () => ({ variable: '' }));
jest.mock('@/components/GlobalRoleHeader', () => function GlobalRoleHeader() { return null; });
jest.mock('@/components/PlateVariantGround', () => function PlateVariantGround({ children }: { children: ReactNode }) { return <>{children}</>; });
jest.mock('@/components/ThemeProvider', () => ({ ThemeProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
// The stored profile as the migration seeds it for the operating gym (lane L31, #1469).
jest.mock('@/src/server/pilot/organizationProfileStore', () => ({
  getOperatingOrganizationProfile: async () => jest.requireActual('@/src/testing/organizationProfileFixtures').PPBF_PROFILE,
  getOperatingOrganizationProfileOrNull: async () => jest.requireActual('@/src/testing/organizationProfileFixtures').PPBF_PROFILE,
  OPERATING_ORGANIZATION_ID: 'punxsy_prominence',
  // The real module loads pg, which jsdom cannot; the layout only needs the class to compare with.
  OrganizationProfileUnavailableError: class OrganizationProfileUnavailableError extends Error {},
}));
// The layout's read with nobody signed in, over the store above; the real one loads pg through the session check.
jest.mock('@/src/server/pilot/screenGym', () => ({
  getScreenGym: async () => {
    const store = jest.requireMock('@/src/server/pilot/organizationProfileStore');
    try {
      return { signedIn: false, profile: await store.getOperatingOrganizationProfile() };
    } catch (error) {
      if (error instanceof store.OrganizationProfileUnavailableError) return { signedIn: false, profile: null };
      throw error;
    }
  },
}));
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }), usePathname: () => '/' }));
// It reads the program phases, through pg as well. The gym is new here.
jest.mock('@/src/server/pilot/gymWear', () => ({ gymWearToday: async () => 0 }));
// What the gym has on public sale. Empty, as in production today, unless a test fills it.
let mockGear: PublicGearProduct[] = [];
jest.mock('@/src/server/pilot/homepageGear', () => ({ getHomepageGear: async () => mockGear }));

/** Today's page, or the one from before 2026-12-28 for what only that drawing has (the front window's own is FrontWindow.test.tsx). */
async function renderPage(look: 'new' | 'old' = 'new') {
  window.localStorage.setItem('ppbf.look', look);
  const { container } = render(await HomePage());
  // Visible text only: the JSON-LD script would otherwise satisfy every
  // parity check by itself.
  const visible = container.cloneNode(true) as HTMLElement;
  visible.querySelectorAll('script').forEach((s) => s.remove());
  const text = (visible.textContent ?? '').replace(/\s+/g, ' ');
  const script = container.querySelector('script[type="application/ld+json"]');
  const ld = JSON.parse(script?.innerHTML ?? '{}');
  const footer = (container.querySelector('footer')?.textContent ?? '').replace(/\s+/g, ' ');
  const about = (container.querySelector('#about')?.textContent ?? '').replace(/\s+/g, ' ');
  const mailtos = Array.from(container.querySelectorAll('a[href^="mailto:"]')).map((a) => a.getAttribute('href'));
  return { container, text, ld, footer, about, mailtos };
}

const LEGAL_NAME = 'Punxsy Prominence Boxing and Fitness';
const EIN = 'EIN 99-2073622';
const PHYSICAL = '220 N Jefferson St, Punxsutawney, PA 15767';
const MAILING = 'PO Box 54, Big Run, PA 15715';
const DOMAIN_STATEMENT = 'punxsyprominence.org is the official website and application of Punxsy Prominence Boxing and Fitness.';

test('legal name, EIN, physical address and domain statement show in the organization section and the footer', async () => {
  const { about, footer } = await renderPage();
  for (const fact of [LEGAL_NAME, EIN, PHYSICAL, DOMAIN_STATEMENT]) {
    expect(about).toContain(fact);
    expect(footer).toContain(fact);
  }
  expect(about).toContain(MAILING);
});

test('the private office address is not published', async () => {
  const { text, ld } = await renderPage();
  expect(text).not.toContain('204');
  expect(JSON.stringify(ld)).not.toContain('204');
});

test('support block links both monitored addresses and the two Stripe donation links', async () => {
  const { container, mailtos } = await renderPage();
  expect(mailtos).toEqual(expect.arrayContaining(['mailto:treasurer@punxsyprominence.org', 'mailto:grants@punxsyprominence.org']));
  const support = container.querySelector('#support') as HTMLElement;
  expect(support.textContent).toMatch(/Donations/);
  expect(support.textContent).toMatch(/Grants and Funders/);
  expect(support.querySelectorAll('button, form').length).toBe(0);
  const byText = (label: string) =>
    Array.from(support.querySelectorAll('a')).find((a) => a.textContent?.trim() === label) as HTMLAnchorElement;
  const donate = byText('Donate');
  expect(donate.getAttribute('href')).toBe('https://donate.stripe.com/28E5kw6HV69t5AQaR8gQE00');
  const monthly = byText('Suggested monthly donation');
  expect(monthly.getAttribute('href')).toBe('https://donate.stripe.com/5kQ6oAeanapJbZe0cugQE01');
  for (const a of [donate, monthly]) {
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.textContent).not.toMatch(/tax/i);
  }
  expect(support.textContent?.replace(/\s+/g, ' ')).toContain(
    'Cost is never a barrier to training here. Youth train free, and the adult $20 a month is a suggested donation, not a fee.',
  );
  expect(byText('Donations, refunds and cancellations').getAttribute('href')).toBe('/refund-policy');
  expect(support.textContent).not.toMatch(/tax-deductible/i);
  // The code beside each button opens the same page as the button.
  for (const a of [donate, monthly]) {
    const code = a.parentElement?.querySelector('svg') as SVGSVGElement;
    expect(decodeQr(code)).toBe(a.getAttribute('href'));
  }
  expect(support.querySelectorAll('svg')).toHaveLength(2);
});

test('the hero has a Donate button between Programs and Log In that jumps to #support', async () => {
  const { container } = await renderPage();
  const links = Array.from(container.querySelectorAll('section a')).map((a) => a.textContent?.trim());
  const i = links.indexOf('Learn About Our Programs');
  expect(links.slice(i, i + 3)).toEqual(['Learn About Our Programs', 'Donate', 'Log In']);
  const hero = Array.from(container.querySelectorAll('a')).find(
    (a) => a.textContent?.trim() === 'Donate' && a.getAttribute('href') === '#support',
  );
  expect(hero).toBeTruthy();
});

test('unsupported claims are gone and Jason\'s figures replace them', async () => {
  const { text } = await renderPage();
  expect(text).not.toContain('500+');
  expect(text).not.toContain('2020');
  expect(text).not.toContain('100%');
  expect(text).not.toMatch(/hundreds of young people/i);
  expect(text).toContain('200+');
  expect(text).toContain('People have come through our doors since 2024');
  expect(text).toContain('For youth. Suggested adult donation: $20 a month.');
  expect(text).toContain('IRS-recognized 501(c)(3)');
  expect(text).toContain('supported by donations');
  expect(text).not.toContain('run on donations');
});

test('JSON-LD matches the visible facts', async () => {
  const { ld, text, about } = await renderPage();
  expect(ld['@type']).toBe('NGO');
  expect(ld.legalName).toBe(LEGAL_NAME);
  expect(about).toContain(ld.legalName);
  expect(text).toContain(`EIN ${ld.taxID}`);
  expect(ld.taxID).toBe('99-2073622');
  expect(ld.nonprofitStatus).toBe('https://schema.org/Nonprofit501c3');
  expect(ld.url).toBe('https://www.punxsyprominence.org/');
  expect(ld.email).toBe('admin@punxsyprominence.org');
  expect(text).toContain(ld.email);
  expect(text).toContain(ld.name);
  const a = ld.address;
  expect(a['@type']).toBe('PostalAddress');
  expect(`${a.streetAddress}, ${a.addressLocality}, ${a.addressRegion} ${a.postalCode}`).toBe(PHYSICAL);
  expect(about).toContain(`Established${ld.foundingDate}`);
  // Founder kept on Jason's say-so (2026-10-03); pinned so it cannot drift.
  expect(ld.founder).toEqual({ '@type': 'Person', name: 'Jason Neale', jobTitle: 'Head Coach/Governor' });
  expect(about).toContain('Head Coach / GovernorJason Neale');
  expect(about).toContain(ld.areaServed.name);
});

test('canonical and metadataBase use the www address', async () => {
  const metadata = await generateMetadata();
  const rootMetadata = await generateRootMetadata();
  expect(metadata.alternates?.canonical).toBe('https://www.punxsyprominence.org/');
  expect(String(rootMetadata.metadataBase)).toBe('https://www.punxsyprominence.org/');
  expect(rootMetadata.title).toEqual({ default: 'PPBF Platform', template: '%s | PPBF Platform' });
  expect(rootMetadata.description).toBe('Punxsy Prominence Boxing and Fitness ecosystem platform.');
});

test('with no readable profile the root layout keeps every page up under a plain title, carrying no gym fact', async () => {
  const store = jest.requireMock('@/src/server/pilot/organizationProfileStore') as Record<string, unknown>;
  const OrganizationProfileUnavailableError = store.OrganizationProfileUnavailableError as new (id: string) => Error;
  const original = store.getOperatingOrganizationProfile;
  store.getOperatingOrganizationProfile = async () => { throw new OrganizationProfileUnavailableError('punxsy_prominence'); };
  try {
    await expect(generateRootMetadata()).resolves.toEqual({ title: { default: 'Platform', template: '%s' } });
    // Any other failure is not swallowed.
    store.getOperatingOrganizationProfile = async () => { throw new Error('something else'); };
    await expect(generateRootMetadata()).rejects.toThrow('something else');
  } finally {
    store.getOperatingOrganizationProfile = original;
  }
});

test('no stored value can close the structured-data script (the gym admin edits them)', async () => {
  const store = jest.requireMock('@/src/server/pilot/organizationProfileStore') as Record<string, unknown>;
  const original = store.getOperatingOrganizationProfile;
  store.getOperatingOrganizationProfile = async () => ({ ...PPBF_PROFILE, brand: '</script><script>alert(1)</script><!--' });
  try {
    const { container } = render(await HomePage());
    const script = container.querySelector('script[type="application/ld+json"]') as HTMLScriptElement;
    expect(script.innerHTML).not.toContain('</script');
    expect(script.innerHTML).not.toContain('<!--');
    expect(container.querySelectorAll('script')).toHaveLength(1);
    // Still the same data once parsed.
    expect(JSON.parse(script.innerHTML).name).toBe('</script><script>alert(1)</script><!--');
  } finally {
    store.getOperatingOrganizationProfile = original;
  }
});

test('a stored website the URL parser cannot read leaves the metadata without a base, and the pages up', async () => {
  const store = jest.requireMock('@/src/server/pilot/organizationProfileStore') as Record<string, unknown>;
  const original = store.getOperatingOrganizationProfile;
  store.getOperatingOrganizationProfile = async () => ({ ...PPBF_PROFILE, url: 'https://www.example.123' });
  try {
    const metadata = await generateRootMetadata();
    expect(metadata).not.toHaveProperty('metadataBase');
    expect(metadata.title).toEqual({ default: 'PPBF Platform', template: '%s | PPBF Platform' });
  } finally {
    store.getOperatingOrganizationProfile = original;
  }
});

test('the root layout hands the stored profile to every browser component', async () => {
  const tree = await RootLayout({ children: 'page' });
  const found: unknown[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const element = node as { type?: unknown; props?: { children?: unknown; profile?: unknown } };
    if (element.type === ScreenGymProvider) found.push(element.props?.profile);
    walk(element.props?.children);
  };
  walk(tree);
  expect(found).toEqual([PPBF_PROFILE]);
});

test('the share-card alt text claims youth are free, not every family', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const alt = require('fs').readFileSync(require('path').join(__dirname, 'opengraph-image.alt.txt'), 'utf8');
  expect(alt).toContain('free for youth');
  expect(alt).not.toMatch(/free for all/i);
});

/* One front page (Jason, 2026-10-03): /public's form, programs and FAQ live
   here now, and nothing on them may contradict the facts above. */
test('the interest form is on the front page, with no consent checkbox', async () => {
  const { container } = await renderPage();
  const form = container.querySelector('#interest-intake form');
  expect(form).not.toBeNull();
  expect(form?.querySelector('input[type="checkbox"]')).toBeNull();
  expect(form?.querySelector('input[type="email"]')).not.toBeNull();
});

test('programs and FAQ moved over, and the program intro no longer miscounts them', async () => {
  const { container, text } = await renderPage();
  expect(container.querySelectorAll('#programs article').length).toBe(8);
  expect(text).not.toMatch(/four different reasons/i);
  expect(container.querySelectorAll('#public-faq details').length).toBeGreaterThan(0);
});

test('the FAQ cost answer carries the adult figure, not "ask us"', async () => {
  const { container } = await renderPage();
  const faq = (container.querySelector('#public-faq')?.textContent ?? '').replace(/\s+/g, ' ');
  expect(faq).toContain('Adults are asked for a suggested donation of $20 a month.');
  expect(faq).toContain('Youth train free.');
  expect(faq).not.toMatch(/adults, ask us/i);
});

/* Jason 2026-11-12: "it needs to be a suggested donation not a fee". */
test('the adult $20 reads as a suggested donation everywhere on the page, never a fee', async () => {
  const { text } = await renderPage();
  // The ruled sentence says "not a fee"; it is the one place the word is allowed.
  const flat = text.replace(/\s+/g, ' ').replace('is a suggested donation, not a fee.', 'is a suggested donation.');
  expect(flat).not.toMatch(/adults pay/i);
  expect(flat).not.toMatch(/adults \$20 a month/i);
  expect(flat).not.toMatch(/\$20[^.]*\bfee\b/i);
  expect(flat.match(/\$20 a month/g)?.length).toBe(3);
  expect(flat.match(/suggested (adult )?donation/gi)?.length).toBe(3);
});

test('no claim on the page contradicts the registry facts', async () => {
  const { text } = await renderPage();
  expect(text).not.toMatch(/free for all/i);
  expect(text).not.toMatch(/ask us --/i);
  expect(text).toContain('veteran-led');
  // Internal surfaces stay off the public page.
  expect(text).not.toMatch(/tester guide/i);
});

test('the page does not link to /public, which forwards here', async () => {
  const { container } = await renderPage();
  const hrefs = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href') ?? '');
  expect(hrefs.filter((h) => h === '/public' || h.startsWith('/public#'))).toEqual([]);
});

test('the server page reads form labels from a plain module, never from the client form', () => {
  /* A server component that indexes into an export of a 'use client' module
     gets a client-reference proxy and fails at render; jsdom cannot see that,
     so the boundary is pinned here instead (review finding on this PR). */
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs'); const path = require('path');
  const page = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
  const options = fs.readFileSync(path.join(__dirname, '../components/publicInterestOptions.ts'), 'utf8');
  expect(page).not.toMatch(/import\s+\w*\s*,?\s*\{[^}]*\}\s*from\s*["']@\/components\/PublicInterestForm["']/);
  expect(options).not.toMatch(/^\s*['"]use client['"]/);
});

test('the footer links the privacy notice and the donation refund policy', async () => {
  const { container } = await renderPage();
  const footerLinks = Array.from(container.querySelectorAll('footer a')).map((a) => a.getAttribute('href'));
  expect(footerLinks).toContain('/privacy');
  // Stripe's website requirements: a refund and cancellation policy (Jason 2026-11-12).
  expect(footerLinks).toContain('/refund-policy');
});

/* The way to the form (app scrub FAM-17) and the privacy link's name
   (FAM-26; AS-9 Q11 = A). */
describe('a visitor can reach the form from where they are reading', () => {
  test('every "How to start" line links "the form below" to the form', async () => {
    const { container } = await renderPage();
    const steps = Array.from(container.querySelectorAll('#programs article p')).filter((p) =>
      p.textContent?.startsWith('How to start:'),
    );
    expect(steps).toHaveLength(8);
    for (const step of steps) {
      const links = Array.from(step.querySelectorAll('a'));
      expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['the form below', '#interest-intake']]);
    }
    expect(container.querySelector('#interest-intake h2')?.textContent?.trim()).toBe('Get in Touch');
  });

  test('the front of the page offers Programs, Donate, Log In and Get in Touch', async () => {
    const { container } = await renderPage();
    const links = Array.from(container.querySelectorAll('a')).map((a) => [a.textContent?.trim(), a.getAttribute('href')]);
    // Before the first program, which has a link to the form of its own.
    const front = links.slice(0, links.findIndex(([name]) => name === 'the form below'));
    for (const way of [['Learn About Our Programs', '#programs'], ['Donate', '#support'], ['Log In', '/login'], ['Get in Touch', '#interest-intake']]) {
      expect(front).toContainEqual(way);
    }
  });

  test('the footer privacy link names what the privacy page covers', async () => {
    const { container } = await renderPage();
    const privacy = Array.from(container.querySelectorAll('footer a')).filter((a) => a.getAttribute('href') === '/privacy');
    expect(privacy.map((a) => a.textContent)).toEqual(['Privacy: interest form']);
  });
});

// Lane AS4-4D4E (app scrub FAM-16): a visitor had no way to find the store.
// The footer links it by the store page's title.
test('the footer links the Gear Store', async () => {
  const { container } = await renderPage();
  const link = [...container.querySelectorAll('footer a')].find((a) => a.textContent === 'Gear Store');
  expect(link?.getAttribute('href')).toBe('/store');
});

// Jason, 2026-12-28: "lets get the store set up for the home page for the app".
describe('the Gear Store section', () => {
  const item = (overrides: Partial<PublicGearProduct> = {}): PublicGearProduct => ({
    product_id: 'wraps',
    name: 'Hand wraps',
    brand: 'Example Brand',
    description: '',
    category: 'Wraps',
    retail_price_cents: 1205,
    availability: 'in_stock',
    checkout_url: 'https://checkout.example/wraps',
    ...overrides,
  });
  const shopText = (container: HTMLElement) => (container.querySelector('#shop')?.textContent ?? '').replace(/\s+/g, ' ');

  afterEach(() => {
    mockGear = [];
  });

  test('is not on the page while nothing is for sale', async () => {
    const { container } = await renderPage('old');
    expect(container.querySelector('#shop')).toBeNull();
  });

  test('shows each item with its price, and Buy opens the hosted checkout', async () => {
    mockGear = [item()];
    const { container } = await renderPage('old');
    expect(shopText(container)).toContain('Example Brand');
    expect(shopText(container)).toContain('Hand wraps');
    expect(shopText(container)).toContain('$12.05');
    expect(shopText(container)).toContain('In stock');
    const buy = container.querySelector('#shop a[target="_blank"]') as HTMLAnchorElement;
    expect(buy.textContent).toBe('Buy at checkout.example');
    expect(buy.getAttribute('aria-label')).toBe('Buy at checkout.example: Hand wraps');
    expect(buy.getAttribute('href')).toBe('https://checkout.example/wraps');
    expect(buy.getAttribute('rel')).toBe('noopener noreferrer');
    // It links out. It never takes a card, a name or an address.
    expect(container.querySelectorAll('#shop form, #shop input, #shop button')).toHaveLength(0);
  });

  test('an item with no checkout says so, and has no Buy', async () => {
    mockGear = [item({ checkout_url: '' })];
    const { container } = await renderPage('old');
    expect(shopText(container)).toContain('Not sold online. Ask at the gym.');
    expect(container.querySelector('#shop a[target="_blank"]')).toBeNull();
  });

  test('the newcomer’s kit is first and never the one cut off; a whole store shows no price or stock of ours', async () => {
    mockGear = [
      item({ product_id: 'shop', name: 'A team shop', category: 'Bags', retail_price_cents: 0, checkout_url: `https://${'long'.repeat(9)}.loom.example/ppbf` }),
      ...Array.from({ length: 5 }, (_, i) => item({ product_id: `p${i}`, name: `Item ${i}` })),
      item({ product_id: 'kit', name: 'Zero to ready kit', category: 'Start here' }),
    ];
    const { container } = await renderPage('old');
    const cards = [...container.querySelectorAll('#shop li')];
    expect(cards.map((one) => one.querySelector('h3')?.textContent)).toEqual(['Zero to ready kit', 'A team shop', 'Item 0', 'Item 1', 'Item 2', 'Item 3']);
    expect(cards[1].textContent).toContain('Prices are in their store');
    expect(cards[1].textContent).not.toMatch(/\$0\.00|In stock/);
    expect(cards[1].querySelector('a')?.className).toContain('[overflow-wrap:anywhere]');
    expect(shopText(container)).toContain("You pay on the seller's own checkout page.");
  });

  test('shows six and links the rest in this gym’s store', async () => {
    mockGear = Array.from({ length: 7 }, (_, i) => item({ product_id: `p${i}`, name: `Item ${i}` }));
    const { container } = await renderPage('old');
    expect(container.querySelectorAll('#shop li')).toHaveLength(6);
    const all = [...container.querySelectorAll('#shop a')].find((a) => a.textContent === 'See more in the store');
    expect(all?.getAttribute('href')).toBe('/store/punxsy_prominence');
  });
});
