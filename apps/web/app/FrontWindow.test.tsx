/** @jest-environment jsdom */

// THE FRONT WINDOW: the home page in the new look. It may hang things elsewhere,
// and it may not say, ask or link anything else: each check here holds the rebuilt
// page against the old one, or against words written out in this file.

import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { AnchorHTMLAttributes } from 'react';

import { LOOK_FOR_EVERYBODY, type LookRoom } from '@/components/look/looks';
import { OrganizationProfileProvider } from '@/components/OrganizationProfileProvider';
import type { PublicGearProduct } from '@/src/server/pilot/gearCatalog';
import type { OrganizationProfile } from '@/src/shared/organizationProfile';
import { decodeQr } from '@/src/testing/decodeQr';
import { PPBF_PROFILE, SECOND_GYM_PROFILE } from '@/src/testing/organizationProfileFixtures';

import HomePage from './page';

jest.mock('next/link', () => ({ __esModule: true, default: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} /> }));
jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));
let mockGear: PublicGearProduct[] = [];
jest.mock('@/src/server/pilot/homepageGear', () => ({ getHomepageGear: async () => mockGear }));
let mockProfile: OrganizationProfile;
jest.mock('@/src/server/pilot/organizationProfileStore', () => ({ getOperatingOrganizationProfile: async () => mockProfile, OPERATING_ORGANIZATION_ID: 'punxsy_prominence' }));

/** A stored row with nothing filled in. */
const BLANK: OrganizationProfile = {
  brand: '', legalName: '', shortName: '', commonName: '', ein: '', url: '', domain: '', email: '', donationsEmail: '', grantsEmail: '',
  established: '', town: '', serviceArea: '', serviceAreaShort: '', physical: { street: '', city: '', region: '', postalCode: '' }, mailing: '', headCoachName: '',
};

const flat = (words: string | null | undefined) => (words ?? '').replace(/\s+/g, ' ').trim();
async function open(look: 'try' | 'old' | null, profile = PPBF_PROFILE) {
  mockProfile = profile;
  window.localStorage.clear();
  window.history.replaceState(null, '', look ? `/?look=${look}` : '/');
  return render(<OrganizationProfileProvider profile={profile}>{await HomePage()}</OrganizationProfileProvider>).container;
}
/** Everything a page says: every scrap of text, as the whole line it stands in, and then its pictures and fields. */
const lines = (page: HTMLElement) => [
  ...[...page.querySelectorAll('main *')]
    .filter((one) => [...one.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && flat(node.textContent)))
    .map((one) => flat((one.closest('p, dd') ?? one).textContent)),
  ...[...page.querySelectorAll('img')].map((one) => `picture: ${one.getAttribute('src')} ${one.alt}`),
  ...[...page.querySelectorAll('input, textarea, select')].map((one) => `field: ${one.id.replace(/.*-/, '')} ${one.getAttribute('type')} ${one.getAttribute('placeholder')} ${one.hasAttribute('required')}`),
];
/** What `these` has that `those` lacks. */
const without = (these: string[], those: string[]) => [...new Set(these)].filter((one) => one && !those.includes(one));
const links = (page: HTMLElement) => [...page.querySelectorAll('a')].map((one) => [flat(one.textContent), one.getAttribute('href'), one.getAttribute('target'), one.getAttribute('rel')].filter((said) => said !== null).join(' | '));

afterEach(() => {
  cleanup();
  mockGear = [];
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('who sees it', () => {
  it('is everybody: a visitor who asked for nothing gets the front window, and no choice of looks', async () => {
    expect(LOOK_FOR_EVERYBODY.frontWindow).toBe('new');
    const page = await open(null);
    expect(page.querySelector('main')).not.toHaveClass('on-canvas');
    expect(page).toHaveTextContent('Come on in');
    expect(page).not.toHaveTextContent(/old look|new look/i);
  });

  it('is a device that asked to try what is coming', async () => {
    const page = await open('try');
    expect(page.querySelectorAll('main')).toHaveLength(1);
    expect(page.querySelector('main')).not.toHaveClass('on-canvas');
    expect(page).toHaveTextContent('Come on in');
  });

  it('is everybody once the front window is on, and nobody when only the other rooms are', async () => {
    const asked: Record<LookRoom, 'old' | 'new'> = LOOK_FOR_EVERYBODY;
    const before = { ...asked };
    try {
      for (const room of Object.keys(asked) as LookRoom[]) asked[room] = room === 'frontWindow' ? 'old' : 'new';
      expect(await open(null)).not.toHaveTextContent('Come on in');
      cleanup();
      for (const room of Object.keys(asked) as LookRoom[]) asked[room] = room === 'frontWindow' ? 'new' : 'old';
      expect(await open(null)).toHaveTextContent('Come on in');
    } finally {
      Object.assign(asked, before);
    }
  });
});

describe('what it says', () => {
  it.each([['our gym', PPBF_PROFILE], ['another gym', SECOND_GYM_PROFILE], ['a gym with nothing filled in', BLANK]])('is every word of the old page and no other fact: %s', async (_, profile) => {
    const old = lines(await open('old', profile));
    cleanup();
    const page = await open('try', profile);
    const now = lines(page);
    expect(old.length).toBeGreaterThan(120);
    // The rules are numbered by the list itself.
    expect(without(old, now)).toEqual(['01', '02', '03', '04', '05']);
    expect(without(now, old)).toEqual(['Come on in Kids train free.']);
    expect(old.some((one) => one.includes(' Kids train free.'))).toBe(true);
    // A name nobody filled in leaves no empty board over the window.
    expect(page.querySelector('[aria-labelledby="front-window"] > p')?.textContent).toBe(profile.brand || undefined);
  });

  it('keeps the promises to a parent, word for word', async () => {
    const page = await open('try');
    for (const words of [
      'Children participate at no charge. Financial circumstances do not determine whether a child can train.',
      'Every kid starts non-contact -- footwork, technique, conditioning -- supervised the whole time. Contact comes later, only when a coach confirms a kid is ready for it, with the right gear and a coach running it. You are welcome to stay and watch any session, start to finish, and you should.',
      'Youth train free. Whether a child can train here is not decided by what their family can pay. Adults are asked for a suggested donation of $20 a month.',
      'Cost is never a barrier to training here. Youth train free, and the adult $20 a month is a suggested donation, not a fee.',
      'This is not an application and it does not sign you or your kid up for anything. Tell us what you are looking for and a person here will get back to you. Your name and an email are all we need. You can also email admin@punxsyprominence.org or come by 220 N Jefferson St, Punxsutawney, PA 15767.',
      'This form is for people 13 or older; a parent or guardian can send it for a younger child.',
      'We use what you send only to answer you. We do not sell or share it. Privacy: interest form',
    ]) expect(lines(page)).toContain(words);
    expect(page.textContent).not.toMatch(/tax-deductible/i);
  });
});

describe('where it leads', () => {
  it('is where the old page leads, no more and no less', async () => {
    const old = links(await open('old'));
    cleanup();
    const page = await open('try');
    const now = links(page);
    expect([...now].sort()).toEqual([...old].sort());
    expect(now).toEqual([
      'Get in Touch | #interest-intake',
      'Learn About Our Programs | #programs', 'Donate | #support', 'Log In | /login',
      ...Array<string>(8).fill('the form below | #interest-intake'),
      'admin@punxsyprominence.org | mailto:admin@punxsyprominence.org', 'Privacy: interest form | /privacy',
      'Donate | https://donate.stripe.com/28E5kw6HV69t5AQaR8gQE00 | _blank | noopener noreferrer',
      'Suggested monthly donation | https://donate.stripe.com/5kQ6oAeanapJbZe0cugQE01 | _blank | noopener noreferrer',
      'Donations, refunds and cancellations | /refund-policy',
      'treasurer@punxsyprominence.org | mailto:treasurer@punxsyprominence.org', 'grants@punxsyprominence.org | mailto:grants@punxsyprominence.org',
      'admin@punxsyprominence.org | mailto:admin@punxsyprominence.org',
      'admin@punxsyprominence.org | mailto:admin@punxsyprominence.org',
      'Gear Store | /store', 'Privacy: interest form | /privacy', 'Donations, refunds and cancellations | /refund-policy', 'Log In | /login',
    ]);
    // The code beside each donation button opens what the button opens.
    const codes = [...page.querySelectorAll<SVGSVGElement>('#support svg')];
    expect(codes.map((code) => [code.getAttribute('aria-label'), decodeQr(code)])).toEqual([
      ['QR code: Donate', 'https://donate.stripe.com/28E5kw6HV69t5AQaR8gQE00'],
      ['QR code: Suggested monthly donation', 'https://donate.stripe.com/5kQ6oAeanapJbZe0cugQE01'],
    ]);
  });

  it('keeps every place on the page an address can point at, once', async () => {
    const places = (page: HTMLElement) => [...page.querySelectorAll('section[id]')].map((one) => one.id).sort();
    const old = places(await open('old'));
    cleanup();
    const page = await open('try');
    expect(places(page)).toEqual(old);
    const ids = [...page.querySelectorAll('[id]')].map((one) => one.id);
    expect(ids).toEqual([...new Set(ids)]);
    for (const link of page.querySelectorAll('a[href^="#"]')) expect(page.querySelector(link.getAttribute('href') as string)).not.toBeNull();
    for (const named of page.querySelectorAll('[aria-labelledby]')) expect(flat(page.querySelector(`#${named.getAttribute('aria-labelledby')}`)?.textContent)).not.toBe('');
  });

  it('hangs six cards, and the two ways to help under them', async () => {
    const cards = [...(await open('try')).querySelectorAll('#programs article')];
    const boards = [...new Set(cards.map((one) => one.parentElement))];
    expect(boards.map((board) => cards.filter((one) => one.parentElement === board).map((one) => one.querySelector('h3')?.textContent))).toEqual([
      ['Fitness Only -- Nobody Hits You', 'Adult Recreational Boxing', 'Youth Boxing and Mentorship', 'Competitive Boxing', 'Adaptive Training', 'For Parents and Guardians'],
      ['Volunteering', 'Sponsors and Partners'],
    ]);
  });

  it('has one form, and it is below everything that says "the form below"', async () => {
    const page = await open('try');
    expect(page.querySelectorAll('form')).toHaveLength(1);
    const form = page.querySelector('#interest-intake form') as HTMLElement;
    const saying = [...page.querySelectorAll('p')].filter((one) => /the form below/.test(one.textContent ?? ''));
    expect(saying).toHaveLength(9);
    for (const one of saying) expect(one.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('the form in the window', () => {
  const sending = jest.fn();
  beforeEach(() => { sending.mockReset(); global.fetch = sending as unknown as typeof fetch; });
  const answers = (ok: boolean, body: object) => sending.mockResolvedValue({ ok, json: async () => body });
  async function send() {
    const page = await open('try');
    const form = within(page.querySelector('#interest-intake') as HTMLElement);
    const write = (label: string, value: string) => fireEvent.change(form.getByLabelText(label), { target: { value } });
    write('Your name', 'Sam Rivera');
    write('Email', 'sam@example.com');
    write('Phone (only if you want a call)', '555 0100');
    write('Who you are', 'Parent / Guardian');
    write('What you are interested in', 'Youth Development');
    write('How to reach you', 'Either');
    write('Message', 'He is nine.');
    await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Send this to a coach' })); });
  }

  it('sends what was written, once, and says so', async () => {
    answers(true, { ok: true });
    await send();
    expect(await screen.findByRole('status')).toHaveTextContent('Got it -- thanks. A staff member reads every one of these, and someone will get back to you the way you asked.');
    expect(sending).toHaveBeenCalledTimes(1);
    const [where, how] = sending.mock.calls[0];
    expect([where, how.method, how.credentials]).toEqual(['/api/pilot/public-interest', 'POST', 'omit']);
    expect(JSON.parse(how.body)).toEqual({
      full_name: 'Sam Rivera', email: 'sam@example.com', phone: '555 0100', visitor_type: 'Parent / Guardian',
      program_interest: 'Youth Development', preferred_contact_method: 'Either', message: 'He is nine.', website: '',
    });
  });

  it('says what the gym\'s server refused, and keeps what was written', async () => {
    answers(false, { error: 'Too many messages from here. Try again in an hour.' });
    await send();
    expect(await screen.findByRole('alert')).toHaveTextContent('FailedToo many messages from here. Try again in an hour.');
    expect(screen.getByLabelText('Message')).toHaveValue('He is nine.');
  });

  it('says a dropped connection sent nothing, and where to come instead', async () => {
    sending.mockRejectedValue(new TypeError('Failed to fetch'));
    await send();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The connection dropped and this was not sent. Try again, or just come by: 220 N Jefferson St, Punxsutawney, PA 15767.'));
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('the gear store', () => {
  const item = (name: string, over: Partial<PublicGearProduct> = {}): PublicGearProduct => ({
    product_id: name, name, brand: 'Ridge', description: '', category: 'Gloves and wraps', retail_price_cents: 3500, availability: 'in_stock', checkout_url: 'https://www.ridge.example/buy', ...over,
  });
  afterEach(() => { mockGear = []; });

  it('is not on the page, nor a door to it, while nothing is for sale', async () => {
    const page = await open('try');
    expect(page.querySelector('#shop')).toBeNull();
    expect(page.querySelector('a[href="#shop"]')).toBeNull();
    // The store itself is still one link away, at the foot.
    expect(page.querySelector('footer a[href="/store"]')).toHaveTextContent('Gear Store');
  });

  it('hangs things by what a person came for, the newcomer\'s first, each with its company and where Buy goes', async () => {
    mockGear = [
      item('Our team shop', { category: 'Shirts', brand: 'Loom', retail_price_cents: 0, checkout_url: 'https://loom.example/ppbf' }),
      item('Gloves'), item('First kit', { category: 'start here', brand: '', checkout_url: 'https://buy.stripe.com/x' }),
      item('Shirt', { category: 'Shirts', brand: 'Loom', availability: 'order_only' }), item('Bell', { category: 'general', checkout_url: '' }),
    ];
    const page = await open('try');
    expect(page.querySelector('a[href="#shop"]')).toHaveTextContent('Gear Store');
    const shop = page.querySelector('#shop') as HTMLElement;
    expect([...shop.querySelectorAll('.rail')].map((rail) => [rail.querySelector('h3')?.textContent, ...[...rail.querySelectorAll('li')].map((one) => flat([...one.children].map((part) => part.textContent).join(' ')))])).toEqual([
      ['start here', 'First kit $35.00 In stock Buy: First kit'],
      ['Gloves and wraps', 'Gloves By Ridge $35.00 In stock Buy at ridge.example: Gloves'],
      ['Shirts', 'Shirt By Loom $35.00 To order Buy at ridge.example: Shirt', 'Our team shop By Loom Prices are in their store Shop at loom.example: Our team shop'],
      ['More gear', 'Bell By Ridge $35.00 In stock Not sold online. Ask at the gym.'],
    ]);
    expect(shop.querySelector('a[href="/store/punxsy_prominence"]')).toHaveTextContent('Open the store');
    expect(shop).toHaveTextContent("You pay on the seller's own checkout page.");
    expect([...shop.querySelectorAll('li a')].map((one) => [one.getAttribute('target'), one.getAttribute('rel')].join(' '))).toEqual(Array(4).fill('_blank noopener noreferrer'));
    // It asks for money apart from the donation sheet.
    expect(shop.compareDocumentPosition(page.querySelector('#interest-intake') as HTMLElement)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('shows six, whole shelves first, and says there is more', async () => {
    mockGear = [...Array(7)].map((_, i) => item(`Thing ${i}`, { category: i === 6 ? 'Start here' : 'Gloves' }));
    const page = await open('try');
    const names = [...page.querySelectorAll('#shop h4')].map((one) => one.textContent);
    expect(names).toHaveLength(6);
    expect(names[0]).toBe('Thing 6');
    expect(page.querySelector('#shop')).toHaveTextContent('See more in the store');
  });
});

it('has one title, and no heading skips a step', async () => {
  const page = await open('try');
  const steps = [...page.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((one) => Number(one.tagName[1]));
  expect(steps.filter((step) => step === 1)).toHaveLength(1);
  expect(steps[0]).toBe(1);
  steps.forEach((step, i) => expect(step - (steps[i - 1] ?? 0)).toBeLessThanOrEqual(1));
  expect(page.querySelector('h1')).toHaveTextContent('Boxing is the engagement platform.Youth development is the objective.');
});

it('moves only for somebody who has not asked for less movement', () => {
  const sheet = readFileSync(path.join(__dirname, 'FrontWindow.module.css'), 'utf8');
  const moving = sheet.slice(sheet.indexOf('@media (prefers-reduced-motion: no-preference)'));
  expect(moving).toMatch(/^[^@]*@media[^@]*animation: hung 2\.6s ease-out 1;/);
  expect(sheet.match(/animation|transition/g)).toHaveLength(1);
});
