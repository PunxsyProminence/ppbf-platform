import type { Page } from '@playwright/test';
import { createOpaqueToken, hashToken } from '../src/server/pilot/security';
import { aMoment, DESK, expect, step, type Walk } from './walk';
import { appUrl, sql } from './offlineCopy';
import { ending, gymDay, makeAdmin, makeCoach, makeParent, ORG, type AthletePerson, type GymClass, type ParentPerson, type Person } from './people';

/* Makers and shared screen steps for the athlete's jobs (AT and MI). */

/** A class today that has not ended, at any hour: it started a little while ago and ends before midnight. */
export async function makeClassNow(coach: Person, title = 'Walk class'): Promise<GymClass> {
  const day = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(at);
  const minute = 60_000;
  let endsIn = 45;
  while (endsIn > 1 && day(new Date(Date.now() + endsIn * minute)) !== gymDay()) endsIn -= 1;
  let startedAgo = 15;
  while (startedAgo > 0 && day(new Date(Date.now() - startedAgo * minute)) !== gymDay()) startedAgo -= 1;
  if (endsIn <= 1) throw new Error('Too close to midnight in the gym (US Eastern) to make a class today. Run the walk at another hour.');
  const name = `${title} ${ending()}`;
  const classId = `walk-class-${ending()}${ending()}`;
  await sql(
    `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
     values ($1, $2, $3, $4, $5, 'Main floor', 20, $6, $6, 'open')`,
    [ORG, classId, name, new Date(Date.now() - startedAgo * minute), new Date(Date.now() + endsIn * minute), coach.accountId],
  );
  return { classId, title: name };
}

/** A PIN the sign-in rules accept, and not the one the made-up accounts share. */
export const CHOSEN_PIN = '583917';

/* Gym Office's Add Athlete and code buttons take a Microsoft-signed-in admin only
   (requireMicrosoftAuthenticatedPrincipal, src/server/pilot/http.ts), and Microsoft cannot be reached here. The
   session row Microsoft sign-in would have written is written instead; every screen after it is real, and each
   job that uses this says it cannot test the sign-in itself. */
async function adminPastMicrosoft(walk: Walk, admin: Person): Promise<Page> {
  await sql(`update pilot.accounts set auth_provider = 'microsoft', pin_hash = null where account_id = $1`, [admin.accountId]);
  const token = createOpaqueToken();
  await sql(
    `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
     values ($1, $2, $3, now() + interval '1 hour', 'microsoft')`,
    [hashToken(token), admin.accountId, ORG],
  );
  const page = await walk.openWindow('office admin', DESK);
  await page.context().addCookies([{ name: 'ppbf_pilot_session', value: token, url: appUrl(), httpOnly: true, sameSite: 'Lax' }]);
  return page;
}

export interface NewAthlete {
  readonly coach: Person;
  readonly admin: Person;
  readonly name: string;
  readonly signInId: string;
  readonly code: string;
}

/** The office adds an athlete on Gym Office (`/admin/people`) and reads the one-time code off the screen. */
export async function officeAddsAthlete(walk: Walk, input: { age: number; first: string }): Promise<NewAthlete> {
  const coach = await makeCoach();
  const admin = await makeAdmin();
  const tag = ending();
  const name = `${input.first} ${tag}`;
  const signInId = `walkname${tag}`;
  const office = await adminPastMicrosoft(walk, admin);

  await step('the office opens Add Athlete on Gym Office', async () => {
    await office.goto('/admin/people');
    await office.getByRole('button', { name: /^add athlete$/i }).click();
    await expect(office.getByRole('textbox', { name: /full name/i })).toBeVisible();
  });

  await step('the office fills in the athlete and asks for a code', async () => {
    await office.getByRole('textbox', { name: /full name/i }).fill(name);
    await office.getByLabel(/date of birth/i).fill(`${Number(gymDay().slice(0, 4)) - input.age}-01-01`);
    await office.getByRole('textbox', { name: /weight class/i }).fill('demo');
    await office.getByRole('textbox', { name: /emergency contact/i }).fill('Made-up contact, do not use');
    await office.getByRole('combobox', { name: /^coach/i }).selectOption(coach.accountId);
    await office.getByRole('textbox', { name: /sign-in id/i }).fill(signInId);
    await office.getByRole('button', { name: /get code/i }).click();
  });

  let code = '';
  await step('the office sees the one-time code on the screen', async () => {
    const shown = office.getByText(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    await expect(shown).toBeVisible();
    code = (await shown.innerText()).trim();
    await walk.shot(office, 'the code');
  });

  walk.cannotTestHere(
    'The admin sign-in with Microsoft cannot run here, so the office window started already signed in.',
    'that a gym admin signs in with Microsoft and can then add an athlete and get a code on Gym Office.',
  );
  return { coach, admin, name, signInId, code };
}

/** The athlete, in their own window: enter the code, choose a PIN, sign out, sign in again with the PIN. */
export async function athleteRedeemsCodeAndSignsInLater(walk: Walk, athlete: NewAthlete): Promise<void> {
  const page = await walk.openWindow('new athlete');

  await step('the athlete types the code from the gym', async () => {
    await page.goto('/activate');
    await page.getByRole('textbox', { name: /activation code/i }).fill(athlete.code);
    await page.getByRole('button', { name: /continue/i }).click();
  });

  await step('the athlete chooses their own PIN', async () => {
    await page.getByLabel(/choose your pin/i).fill(CHOSEN_PIN);
    await page.getByLabel(/type it again/i).fill(CHOSEN_PIN);
    await page.getByRole('button', { name: /activate my account/i }).click();
    await expect(page.getByRole('heading', { name: /all set/i })).toBeVisible();
    await expect(page.getByText(athlete.signInId, { exact: true })).toBeVisible();
    await walk.shot(page, 'activated');
  });

  await step('the athlete goes to their home page and signs out', async () => {
    const goHome = page.getByRole('link', { name: /go to my dashboard|go to sign in/i });
    await goHome.click();
    await page.waitForURL(/athlete|login/);
    await expect(page.getByRole('region', { name: 'My Corner' })).toBeVisible();
    await page.getByRole('button', { name: /^logout$/i }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/athlete'));
  });

  await step('the athlete signs in later with the ID and the chosen PIN, and gets home', async () => {
    await page.goto('/login');
    const form = page.getByRole('form', { name: /pin/i });
    await form.getByRole('textbox', { name: /account id/i }).fill(athlete.signInId);
    await form.getByRole('textbox', { name: /pin/i }).fill(CHOSEN_PIN);
    await form.getByRole('button', { name: /^sign in$/i }).click();
    await page.waitForURL(/\/athlete\//);
    await expect(page.getByRole('region', { name: 'My Corner' })).toBeVisible();
  });

  await step('the saved account belongs to this athlete, with a PIN and their coach', async () => {
    const rows = await sql(
      `select a.active_flag as login_on, a.pin_hash is not null as has_pin, b.full_name, b.coach_id
         from pilot.accounts a join pilot.athletes b on b.organization_id = a.organization_id and b.athlete_id = a.athlete_id
        where a.account_id = $1`, [athlete.signInId],
    );
    expect(rows).toEqual([{ login_on: true, has_pin: true, full_name: athlete.name, coach_id: athlete.coach.accountId }]);
  });
}

/** The athlete taps "Report pain or soreness" at home and answers: where, what kind, how bad, and their own words. */
export async function reportPain(page: Page, words: string): Promise<void> {
  await step('the athlete taps "Report pain or soreness"', async () => {
    await page.getByRole('region', { name: 'My Corner' }).getByRole('button', { name: /report pain/i }).click();
    await page.getByRole('combobox', { name: /body location/i }).selectOption({ label: 'Shoulders' });
    await page.getByRole('button', { name: /^report pain$/i }).click();
  });

  await step('the athlete says what it feels like and saves', async () => {
    await page.getByRole('combobox', { name: /pain type/i }).selectOption('Sharp');
    await page.getByRole('button', { name: /^severity 6$/i }).click();
    await page.getByRole('textbox', { name: /anything else/i }).fill(words);
    await page.getByRole('button', { name: /^save$/i }).click();
    await expect(page.getByText(/coach has been told|flagged for a coach/i).first()).toBeVisible();
  });
}

/** The coach's home shows the pain report, with the athlete's name, the place, and their own words. */
export async function coachSeesPain(page: Page, athlete: Person, words: string): Promise<void> {
  await step("the athlete's own coach sees the pain report on the coach home", async () => {
    await page.goto('/coach/dashboard');
    await expect(page.getByRole('heading', { name: /pain reports/i })).toBeVisible();
    await expect(page.getByText(words)).toBeVisible();
    await expect(page.getByText(athlete.name).first()).toBeVisible();
    await expect(page.getByText(/shoulders/i).first()).toBeVisible();
  });
}

/** "How I feel today": the four questions, sleep, and the athlete's own words to their coach. */
export async function checkInWithNote(page: Page, words: string): Promise<void> {
  const corner = page.getByRole('region', { name: 'My Corner' });
  await step('answer the questions about today', async () => {
    for (const answer of [/energy.* 3:/i, /sore.* 4:/i, /mood.* 3:/i, /stressed.* 2:/i]) {
      await corner.getByRole('button', { name: answer }).click();
      await aMoment(page);
    }
    await corner.getByRole('spinbutton', { name: /sleep/i }).fill('7');
    await aMoment(page);
    await corner.getByRole('button', { name: /^next$/i }).click();
  });

  await step('write a note to the coach and save', async () => {
    await page.getByRole('button', { name: /add more detail/i }).click();
    await page.getByRole('textbox', { name: /you want your coach to know/i }).fill(words);
    await page.getByRole('button', { name: /save how i feel/i }).click();
    await expect(page.getByRole('heading', { name: /saved for today/i })).toBeVisible();
  });
}

/** A parent with a password, linked to these children, on the account kind an invited parent really has.
    The core maker leaves `ppbf_local`, and the server ends such a parent's session (src/server/pilot/auth.ts). */
export async function makeInvitedParent(children: readonly AthletePerson[]): Promise<ParentPerson> {
  const parent = await makeParent({ children });
  await sql(`update pilot.accounts set auth_provider = 'microsoft' where account_id = $1`, [parent.accountId]);
  return parent;
}

/** Work a coach already gave this athlete: a gym drill and the assignment, as the coach's screen would have left them. */
export async function makeAssignedDrill(input: { coach: Person; athlete: AthletePerson }): Promise<{ drill: string; assignmentId: string }> {
  const tag = ending();
  const drill = `Walk jab drill ${tag}`;
  const drillId = `walk-drill-${tag}`;
  const assignmentId = `walk-assignment-${tag}`;
  await sql(
    `insert into pilot.drills (organization_id, drill_id, lineage_id, name, category, focus, active)
     values ($1, $2, $2, $3, 'technique', 'Made-up practice drill: jab and recover', true)`,
    [ORG, drillId, drill],
  );
  await sql(
    `insert into pilot.drill_assignments (assignment_id, organization_id, athlete_id, assigned_by_account_id, drill_id, drill_name, drill_description, rep_count, due_date)
     values ($1, $2, $3, $4, $5, $6, 'Made-up practice drill: jab and recover', 30, $7)`,
    [assignmentId, ORG, input.athlete.athleteId, input.coach.accountId, drillId, drill, gymDay(3)],
  );
  return { drill, assignmentId };
}

/** The athlete says how they feel (the Floor waits for it), opens the drill on the Floor and logs it done. */
export async function doAssignedDrill(page: Page, work: { drill: string; assignmentId: string }, notes: string, options: { saidHowIFeel?: boolean } = {}): Promise<void> {
  if (!options.saidHowIFeel) await checkInWithNote(page, `Ready to train ${work.assignmentId.slice(-6)}`);
  const name = new RegExp(work.drill, 'i');
  const floor = async () => {
    await page.goto('/athlete/dashboard');
    await page.getByRole('button', { name: /^floor$/i }).click();
    // A card starts closed; "Do it" opens it in place (and stays open on this device).
    const open = page.getByRole('button', { name: new RegExp(`do it: .*${work.drill}`, 'i') });
    const log = page.getByRole('link', { name: new RegExp(`log completion: .*${work.drill}`, 'i') });
    await expect(open.or(log).first()).toBeVisible();
    if (!(await log.isVisible())) await open.click();
  };

  await step("the athlete sees the coach's drill on the Floor and opens it", async () => {
    await floor();
    await page.getByRole('link', { name: new RegExp(`open drill: .*${work.drill}`, 'i') }).click();
    await expect(page.getByText(name).first()).toBeVisible();
  });

  await step('the athlete logs the drill as done', async () => {
    await floor();
    await page.getByRole('link', { name: new RegExp(`log completion: .*${work.drill}`, 'i') }).click();
    await page.getByRole('spinbutton', { name: /reps/i }).fill('30');
    await page.getByRole('textbox', { name: /notes/i }).fill(notes);
    await page.getByRole('button', { name: /save log/i }).click();
  });

  await step('the saved record holds what the athlete logged', async () => {
    await expect.poll(async () => sql('select reps_completed, notes from pilot.assignment_completions where assignment_id = $1', [work.assignmentId]))
      .toEqual([{ reps_completed: 30, notes }]);
  });

  await step('the athlete still sees it as logged after a reload', async () => {
    await page.goto('/athlete/progression-intelligence');
    await page.reload();
    await expect(page.getByText(name).first()).toBeVisible();
    await expect(page.getByText(notes)).toBeVisible();
  });
}
