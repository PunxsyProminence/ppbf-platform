import fs from 'node:fs';
import path from 'node:path';
import { expect, test as base, type Browser, type BrowserContext, type Page, type Request, type TestInfo } from '@playwright/test';
import { CANNOT, JOBS, NOTE, SHOT } from './jobs';
import { appUrl, closeDatabase, OUT_DIR, sql } from './offlineCopy';
import { makeAdmin, microsoftSession, PASSWORD, PIN, type Person } from './people';

/* One walk: the browser windows of the people in a job, and what the list says about it.

   Real screens and real server answers only. run.mjs refuses to start when a walk file fakes an answer. */

export const PHONE = { width: 412, height: 915 };
export const TABLET = { width: 820, height: 1180 };
export const DESK = { width: 1280, height: 900 };

const sizeFor = (role: Person['role']) => (role === 'coach' ? TABLET : role === 'organization_admin' || role === 'platform_owner' ? DESK : PHONE);

/* Answers the offline copy is expected to refuse: it has no file storage and no outside services. */
const EXPECTED_503 = [/\/api\/pilot\/gym-photos/];

interface Window {
  readonly label: string;
  readonly context: BrowserContext;
  readonly page: Page;
  /** What the page has asked the app and has no answer to yet. */
  readonly asked: ReadonlySet<Request>;
}

export class Walk {
  private readonly windows: Window[] = [];
  private readonly broken: string[] = [];
  private shots = 0;

  constructor(private readonly browser: Browser, private readonly info: TestInfo) {}

  /** A new browser window with nobody signed in. */
  async openWindow(label: string, size = PHONE): Promise<Page> {
    const context = await this.browser.newContext({ viewport: size, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await context.newPage();
    const asked = new Set<Request>();
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.startsWith('/api/')) asked.add(request);
    });
    page.on('requestfinished', (request) => asked.delete(request));
    page.on('requestfailed', (request) => asked.delete(request));
    page.on('crash', () => this.broken.push(`${label}: the browser page crashed`));
    page.on('response', (response) => {
      const { pathname } = new URL(response.url());
      if (response.status() < 500 || EXPECTED_503.some((known) => known.test(pathname))) return;
      this.note(`${label}: the server answered ${response.status()} to ${response.request().method()} ${pathname}`);
    });
    page.on('pageerror', (error) => this.note(`${label}: an error in the page: ${error.message.split('\n')[0]}`));
    this.windows.push({ label, context, page, asked });
    return page;
  }

  /** Waits until the app has answered everything the page asked and the page says nothing of loading, and it stays so for a moment. After a tap
      `networkidle` is no help: it is true already, before the tap's own questions go out. */
  async answered(page: Page): Promise<void> {
    const asked = this.windows.find((one) => one.page === page)?.asked;
    if (!asked) throw new Error('this page was not opened by the walk');
    const busy = page.locator('.working').or(page.getByText(/^(loading|checking|reading)\b.*(…|\.{3})$/i));
    const until = Date.now() + 30_000;
    for (let quiet = 0; quiet < 4;) {
      if (Date.now() > until) throw new Error(`still loading after 30 seconds: ${[...asked].map((one) => new URL(one.url()).pathname).join(', ') || await busy.first().innerText()}`);
      await page.waitForTimeout(200);
      quiet = asked.size === 0 && await busy.count() === 0 ? quiet + 1 : 0;
    }
  }

  /** A new window with this person signed in through the real sign-in page. */
  async signIn(person: Person, size = sizeFor(person.role)): Promise<Page> {
    const page = await this.openWindow(person.role, size);
    await test.step(`${person.role} signs in`, async () => {
      await page.goto('/login');
      if (person.role === 'parent') {
        const form = page.getByRole('form', { name: /email/i });
        await form.getByRole('textbox', { name: /email/i }).fill(person.email);
        await form.getByLabel(/^password/i).fill(PASSWORD);
        await form.getByRole('button', { name: /password/i }).click();
      } else {
        await typePin(page, person.accountId, PIN);
      }
      await leavesSignIn(page);
    });
    return page;
  }

  /** An admin in the office, already signed in with Microsoft. The sign-in itself cannot be done here (AD1 says so),
      so the session it would leave is written; every screen after it is the real one. The list says so. */
  async signInOffice(): Promise<{ admin: Person; page: Page }> {
    const admin = await makeAdmin();
    const page = await this.openWindow('office', DESK);
    await page.context().addCookies([{ name: 'ppbf_pilot_session', value: await microsoftSession(admin), url: appUrl(), httpOnly: true, sameSite: 'Lax' }]);
    this.note('the admin started signed in, because Microsoft sign-in cannot be done here');
    return { admin, page };
  }

  /** What a script cannot show here, and what a person should look at. The job is listed CANNOT TEST HERE. */
  cannotTestHere(why: string, aPersonShouldCheck: string): void {
    this.info.annotations.push({ type: CANNOT, description: `${why} A person should check: ${aPersonShouldCheck}` });
  }

  /** Something worth reading in the list that does not decide the result. */
  note(text: string): void {
    if (!this.info.annotations.some((a) => a.type === NOTE && a.description === text)) this.info.annotations.push({ type: NOTE, description: text });
  }

  async shot(page: Page, name = 'screen'): Promise<void> {
    const id = this.info.title.split(' ')[0];
    const attempt = this.info.retry > 0 ? `-try${this.info.retry + 1}` : '';
    this.shots += 1;
    const file = `${id}${attempt}-${this.shots}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
    fs.mkdirSync(OUT_DIR, { recursive: true });
    try {
      await page.screenshot({ path: path.join(OUT_DIR, file), timeout: 15_000 });
      this.info.annotations.push({ type: SHOT, description: file });
    } catch {
      this.note(`no screenshot of ${name}: the page did not answer`);
    }
  }

  async finish(): Promise<void> {
    for (const { label, page } of this.windows) if (!page.isClosed()) await this.shot(page, `${label} at the end`);
    for (const { context } of this.windows) await context.close().catch(() => {});
    expect(this.broken, 'no browser page crashed').toEqual([]);
  }
}

/** The Account ID and PIN form on the sign-in page. */
export async function typePin(page: Page, accountId: string, pin: string): Promise<void> {
  const form = page.getByRole('form', { name: /pin/i });
  const signIn = form.getByRole('button', { name: /^sign in$/i });
  // What is typed before the page is ready is lost, and the button stays off: type it again, as a person would.
  await expect(async () => {
    await form.getByRole('textbox', { name: /account id/i }).fill(accountId);
    await form.getByRole('textbox', { name: /pin/i }).fill(pin);
    await expect(signIn).toBeEnabled({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await signIn.click();
}

export async function leavesSignIn(page: Page): Promise<void> {
  await page.waitForURL((url) => !/^\/(login|auth\/link)/.test(url.pathname), { timeout: 60_000 });
}

/** People do not tap twice in a tenth of a second, and some panels ignore a second tap that fast on purpose. */
export const aMoment = (page: Page) => page.waitForTimeout(700);

const test = base.extend<{ walk: Walk }, { database: void }>({
  database: [async ({}, lend) => {
    await lend();
    await closeDatabase();
  }, { scope: 'worker', auto: true }],
  walk: async ({ browser }, lend, info) => {
    // Every job signs in from one address; without this the sign-in limit of a shared address would stop the walk.
    await sql('delete from pilot.auth_rate_limit_buckets');
    const walk = new Walk(browser, info);
    await lend(walk);
    await walk.finish();
  },
});

/** One job of the list. Its steps (`step`) name the place in the list when it fails. */
export function job(id: string, steps: (walk: Walk) => Promise<void>): void {
  const known = JOBS.find((entry) => entry.id === id);
  if (!known) throw new Error(`${id} is not in jobs.ts`);
  test(`${id} ${known.title}`, async ({ walk }) => steps(walk));
}

export const step = test.step;
export { expect };
