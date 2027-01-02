import type { Page } from '@playwright/test';
import { expect, aMoment, step, type Walk } from './walk';
import { sql } from './offlineCopy';
import { ending, gymDay, ORG, type AthletePerson, type GymClass, type Person } from './people';

/* Makers for the coach jobs and T1 to T3. */

/** A class that started a little while ago and is still today in the gym, so the walk also runs near midnight. */
export async function classRunningNow(coach: Person, title?: string): Promise<GymClass> {
  const [hours, minutes] = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(new Date()).split(':').map(Number);
  const sinceMidnight = hours * 60 + minutes;
  const startsInMinutes = -Math.max(0, Math.min(10, sinceMidnight - 1));
  const length = Math.max(2, Math.min(60, 1438 - sinceMidnight - startsInMinutes));
  // Not people.ts makeClassToday: it writes status 'scheduled', which the scheduler's own table refuses.
  const start = new Date(Date.now() + startsInMinutes * 60_000);
  const classId = `walk-class-${ending()}${ending()}`;
  const named = `${title ?? 'Walk class'} ${ending()}`;
  await sql(
    `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
     values ($1, $2, $3, $4, $5, 'Main floor', 20, $6, $6, 'open')`,
    [ORG, classId, named, start, new Date(start.getTime() + length * 60_000), coach.accountId],
  );
  return { classId, title: named };
}

/** The athlete reports pain on their own screen, the way AT4 does it: a coach job's background. */
export async function reportsPain(walk: Walk, athlete: AthletePerson, location = 'Neck'): Promise<void> {
  await step(`${athlete.role} reports pain on their own screen`, async () => {
    const page = await walk.signIn(athlete);
    await page.getByRole('button', { name: /report pain or soreness/i }).click();
    await page.getByRole('combobox', { name: /location|where/i }).selectOption(location);
    await page.getByRole('button', { name: /^report pain$/i }).click();
    await page.getByRole('combobox', { name: /type/i }).selectOption('Sharp');
    await aMoment(page);
    await page.getByRole('button', { name: /^severity 8$/i }).click();
    await aMoment(page);
    await page.getByRole('button', { name: /^save$/i }).click();
    await expect(page.getByText(/coach has been told/i)).toBeVisible();
  });
}

/** A staff member places a training hold on the Clearance Board. */
export async function placesHold(page: Page, name: string, explanation: string, lifts: string): Promise<void> {
  await page.goto('/coach/sports-medicine');
  await page.getByRole('searchbox', { name: /find an athlete/i }).fill(name);
  await page.getByRole('button', { name: /place a training hold/i }).click();
  await page.getByRole('combobox', { name: /what stops/i }).selectOption('all_training');
  await page.getByRole('combobox', { name: /why/i }).selectOption('medical');
  await page.getByRole('textbox', { name: /this athlete reads/i }).fill(explanation);
  await page.getByRole('textbox', { name: /what lifts it/i }).fill(lifts);
  await aMoment(page);
  await page.getByRole('button', { name: /^place hold$/i }).click();
  await expect(page.getByRole('button', { name: /lift this hold/i })).toBeVisible();
}

/** A staff member records a knee injury on Athlete Safety. */
export async function recordsInjury(page: Page, name: string, staffNote: string): Promise<void> {
  await page.goto('/coach/athlete-safety');
  await page.getByRole('combobox', { name: /^athlete$/i }).selectOption({ label: name });
  const form = page.getByRole('form', { name: /record an injury/i });
  await form.getByLabel(/date of injury/i).fill(gymDay());
  await form.getByRole('combobox', { name: /body area/i }).selectOption('knee');
  await form.getByRole('combobox', { name: /^type$/i }).selectOption('sprain_strain');
  await form.getByRole('combobox', { name: /^when$/i }).selectOption('training');
  await form.getByRole('combobox', { name: /came from/i }).selectOption('coach_observed');
  await form.getByRole('textbox', { name: /staff note/i }).fill(staffNote);
  await aMoment(page);
  await form.getByRole('button', { name: /record injury/i }).click();
  await expect(page.getByRole('region', { name: /^injuries$/i }).getByText(/knee/i).first()).toBeVisible();
}

/** A gym drill with a coaching cue, which the gym would already have: the offline copy starts with none. */
export async function makeDrill(): Promise<string> {
  const name = `Walk jab drill ${ending()}`;
  await sql(
    `insert into pilot.drills (organization_id, drill_id, name, category, focus, cues, difficulty) values ($1, $2, $3, 'technique', 'jab', array['Hands up'], 'intermediate')`,
    [ORG, `walk-drill-${ending()}${ending()}`, name],
  );
  return name;
}
