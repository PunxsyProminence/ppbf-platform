import type { Page } from '@playwright/test';
import { expect, job, leavesSignIn, step, typePin } from './walk';
import { sql } from './offlineCopy';
import { makeAthlete, makeCoach, PIN } from './people';

/* T4 and T5: the screen after a sign-out. A tablet at the gym goes from one athlete to the next. */

const board = (page: Page) => page.getByRole('region', { name: /your own goals/i });

async function opensGoals(page: Page) {
  if (!page.url().endsWith('/athlete/dashboard')) await page.goto('/athlete/dashboard');
  await page.getByRole('button', { name: /^progress$/i }).first().click();
  await page.getByRole('button', { name: /^goals$/i }).click();
  await expect(board(page)).toBeVisible();
}

/** Everything a person could read on the page: the words, and what stands in every box. */
async function readable(page: Page): Promise<string> {
  const boxes = await page.locator('input, textarea').evaluateAll((all) => all.map((one) => (one as HTMLInputElement).value));
  return [await page.locator('body').innerText(), ...boxes].join('\n');
}

/** Two athletes; the first saves a goal and leaves half of another in the boxes. */
async function firstAthleteWrites() {
  const coach = await makeCoach();
  const first = await makeAthlete({ coach, first: 'First Finn' });
  const second = await makeAthlete({ coach, first: 'Second Sol' });
  const mark = `words of ${first.athleteId.slice(-6)}`;
  const write = (page: Page) => step('the first athlete saves a goal and leaves half of another in the boxes', async () => {
    await opensGoals(page);
    await page.getByLabel(/what do you want to be able to do/i).fill(`Saved ${mark}`);
    await page.getByRole('button', { name: /put it on the board/i }).click();
    await expect(board(page).getByText(`Saved ${mark}`)).toBeVisible();
    await page.getByLabel(/what do you want to be able to do/i).fill(`Half ${mark}`);
    await page.getByLabel(/why it matters/i).fill(`Because ${mark}`);
    await page.getByRole('button', { name: /new smart goal/i }).click();
    await page.getByLabel('Goal title').fill(`Smart half ${mark}`);
    expect(await readable(page)).toContain(mark);
  });
  return { first, second, mark, write };
}

async function signsOut(page: Page) {
  await page.getByRole('button', { name: /^(logout|log out|sign out)$/i }).first().click();
  await page.waitForURL((url) => !url.pathname.startsWith('/athlete'));
  if (!page.url().includes('/login')) await page.goto('/login');
}

job('T4', async (walk) => {
  const { first, second, mark, write } = await firstAthleteWrites();
  const page = await walk.signIn(first);
  await write(page);
  const answers: Promise<string>[] = [];

  await step('the first athlete signs out, and the second signs in on the same screen', async () => {
    await signsOut(page);
    page.on('response', (answer) => { if (answer.url().includes('/api/')) answers.push(answer.text().catch(() => '')); });
    await typePin(page, second.accountId, PIN);
    await leavesSignIn(page);
    await expect(page.getByText(second.name).first()).toBeVisible();
  });

  await step("nothing of the first athlete's goals is on the second athlete's screen", async () => {
    await opensGoals(page);
    await walk.answered(page);
    await page.getByRole('button', { name: /new smart goal/i }).click();
    await walk.shot(page, 'second athlete goals');
    expect(await readable(page)).not.toContain(mark);
    expect((await Promise.all(answers)).join('\n')).not.toContain(mark);
  });

  await step('the Back button does not bring them back', async () => {
    for (let back = 1; back <= 6; back += 1) {
      await page.goBack({ timeout: 15_000 }).catch(() => null);
      await page.waitForTimeout(1500);
      expect(await readable(page), `after Back ${back}`).not.toContain(mark);
    }
  });
});

job('T5', async (walk) => {
  const { first, second, mark, write } = await firstAthleteWrites();
  const page = await walk.signIn(first);
  await write(page);

  await step('in a second tab the first athlete signs out and the second signs in', async () => {
    const other = await page.context().newPage();
    await other.goto('/athlete/dashboard');
    await signsOut(other);
    await typePin(other, second.accountId, PIN);
    await leavesSignIn(other);
    await expect(other.getByText(second.name).first()).toBeVisible();
  });

  await step("the first tab no longer shows the first athlete's goals", async () => {
    await page.bringToFront();
    await expect.poll(() => readable(page), { timeout: 15_000 }).not.toContain(mark);
    await walk.shot(page, 'first tab after the change');
    await expect(board(page)).toHaveCount(0);
  });

  await step('the saved goals are as they were', async () => {
    const goals = await sql('select athlete_id, title, reached_at from pilot.goals where athlete_id = any($1)', [[first.athleteId, second.athleteId]]);
    expect(goals).toEqual([{ athlete_id: first.athleteId, title: `Saved ${mark}`, reached_at: null }]);
  });
});
