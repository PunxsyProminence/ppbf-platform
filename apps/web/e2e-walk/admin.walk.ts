import type { Page } from '@playwright/test';
import { aMoment, DESK, expect, job, leavesSignIn, PHONE, step, typePin, type Walk } from './walk';
import { sql } from './offlineCopy';
import { emailedSignInLink, ending, gymDay, makeAdmin, makeAthlete, makeCoach, makeParent, PIN, type Person } from './people';
import { makeChildRecords, makeEscalation, makeShadowReview } from './people.office';

/* AD: the office, on a desk computer. */

job('AD1', async (walk) => {
  const admin = await makeAdmin();
  const page = await walk.openWindow('organization_admin', DESK);

  await step('the sign-in page offers Microsoft to an admin', async () => {
    await page.goto('/login');
    const microsoft = page.getByRole('region', { name: /microsoft/i });
    await expect(microsoft.getByRole('button', { name: /continue with microsoft/i })).toBeVisible();
    await walk.shot(page, 'sign in page');
  });

  await step('a signed-in admin reaches the admin home with the work on it', async () => {
    await typePin(page, admin.accountId, PIN);
    await leavesSignIn(page);
    const nav = page.getByRole('navigation').filter({ hasText: /members/i }).first();
    await expect(page.getByRole('heading', { name: /gym office/i })).toBeVisible();
    await expect(nav).toBeVisible();
    await expect(page.getByRole('button', { name: /add athlete/i }).first()).toBeVisible();
    await expect(page.getByText(/open escalations/i).first()).toBeVisible();
    await expect(page.getByText(/missing a waiver/i).first()).toBeVisible();
    await walk.shot(page, 'admin home');
  });

  walk.cannotTestHere(
    'Microsoft sign-in cannot be done here. Shown: the Microsoft button on the sign-in page, and the admin home of an admin signed in with a PIN (allowed in the offline copy only).',
    'that "Continue With Microsoft" signs a real gym admin in on the live site and lands on the Gym Office.',
  );
});

/** The athlete's side of a code: redeem it on /activate and choose a PIN. */
async function activate(walk: Walk, code: string, pin: string): Promise<void> {
  const page = await walk.openWindow('athlete', PHONE);
  await page.goto('/activate');
  await page.getByRole('textbox', { name: /activation code/i }).fill(code);
  await page.getByRole('button', { name: /continue/i }).click();
  await page.getByLabel(/choose your pin/i).fill(pin);
  await page.getByLabel(/type it again/i).fill(pin);
  await page.getByRole('button', { name: /activate my account/i }).click();
  await expect(page.getByRole('heading', { name: /all set/i })).toBeVisible();
}

async function pinLetsIn(walk: Walk, accountId: string, pin: string): Promise<Page> {
  const page = await walk.openWindow('athlete', PHONE);
  await page.goto('/login');
  await typePin(page, accountId, pin);
  await leavesSignIn(page);
  return page;
}

async function pinRefused(walk: Walk, accountId: string, pin: string): Promise<void> {
  const page = await walk.openWindow('athlete', PHONE);
  await page.goto('/login');
  const answer = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/pilot/auth/login');
  await typePin(page, accountId, pin);
  expect((await answer).status(), 'the server refuses the sign-in').toBe(401);
  await expect(page).toHaveURL(/\/login/);
}

job('AD3', async (walk) => {
  const coach = await makeCoach();
  const { page } = await walk.signInOffice();
  const tag = ending();
  const byHand = { id: `walk-hand-${tag}`, name: `Hand Added ${tag}`, signIn: `ring${tag}` };
  const sheet = [
    { id: `walk-sheet-a-${tag}`, name: `Sheet Alpha ${tag}` },
    { id: `walk-sheet-b-${tag}`, name: `Sheet Bravo ${tag}` },
  ];
  let code = '';

  await step('add one athlete by hand', async () => {
    await page.goto('/admin/people');
    await page.getByRole('button', { name: /^add athlete$/i }).click();
    await page.getByRole('textbox', { name: /athlete record id/i }).fill(byHand.id);
    await page.getByRole('textbox', { name: /full name/i }).fill(byHand.name);
    await page.getByLabel(/date of birth/i).fill('1995-03-14');
    await page.getByRole('textbox', { name: /weight class/i }).fill('welter');
    await page.getByRole('textbox', { name: /emergency contact/i }).fill('Made-up contact, do not use');
    await page.getByRole('combobox', { name: /^coach/i }).selectOption(coach.accountId);
    await page.getByRole('textbox', { name: /sign-in id/i }).fill(byHand.signIn);
    await page.getByRole('button', { name: /add athlete & get code/i }).click();
  });

  await step('the office is shown a code to hand over', async () => {
    const slip = page.getByRole('heading', { name: /activation code for/i });
    await expect(slip).toBeVisible();
    await expect(page.getByRole('definition').filter({ hasText: byHand.signIn })).toBeVisible();
    const shown = page.getByRole('definition').filter({ hasText: /[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/ });
    code = (await shown.innerText()).trim();
  });

  await step('the athlete is on the list after a reload, and saved', async () => {
    await page.reload();
    await expect(page.getByRole('row').filter({ hasText: byHand.name })).toBeVisible();
    const rows = await sql('select full_name, coach_id, weight_class from pilot.athletes where athlete_id = $1', [byHand.id]);
    expect(rows).toEqual([{ full_name: byHand.name, coach_id: coach.accountId, weight_class: 'welter' }]);
  });

  await step('the code lets the athlete choose a PIN and sign in', async () => {
    await activate(walk, code, '582937');
    await pinLetsIn(walk, byHand.signIn, '582937');
  });

  await step('load a small spreadsheet of two athletes', async () => {
    const csv = ['Athlete ID,Full name,Date of birth,Weight class,Gym status,Coach account ID',
      ...sheet.map((a) => `${a.id},${a.name},1996-04-02,light,training,${coach.accountId}`)].join('\n');
    await page.goto('/admin/import');
    await page.getByLabel(/choose a csv file/i).setInputFiles({ name: 'roster.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await expect(page.getByRole('textbox', { name: /roster csv/i })).toHaveValue(new RegExp(sheet[1].name));
    await page.getByRole('button', { name: /check this file/i }).click();
    await page.getByRole('button', { name: /add 2 athletes/i }).click();
    await expect(page.getByText(/^added/i).first()).toBeVisible();
  });

  await step('both spreadsheet athletes are saved', async () => {
    const rows = await sql('select full_name, coach_id from pilot.athletes where athlete_id = any($1) order by athlete_id', [sheet.map((a) => a.id)]);
    expect(rows).toEqual(sheet.map((a) => ({ full_name: a.name, coach_id: coach.accountId })));
  });

  await step('reset the PIN on the reset page', async () => {
    await page.goto('/admin/pin');
    await page.getByRole('listitem').filter({ hasText: byHand.name }).getByRole('button').click();
    await page.getByRole('button', { name: /issue activation code/i }).click();
    const issued = page.getByRole('status').filter({ hasText: /one-time code for/i });
    await expect(issued).toBeVisible();
    code = (await issued.innerText()).match(/[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/)?.[0] ?? '';
    expect(code).not.toBe('');
  });

  await step('the old PIN no longer lets the athlete in', async () => {
    await pinRefused(walk, byHand.signIn, '582937');
  });

  await step('the new code sets a new PIN, which lets the athlete in', async () => {
    await activate(walk, code, '739184');
    await pinLetsIn(walk, byHand.signIn, '739184');
    await pinRefused(walk, byHand.signIn, '582937');
  });

  await step('correct the athlete record', async () => {
    await page.goto('/admin/athletes');
    await page.getByRole('textbox', { name: /find|search|filter/i }).or(page.getByRole('searchbox')).fill(byHand.name);
    await page.getByRole('button', { name: /correct record/i }).click();
    await page.getByRole('textbox', { name: /weight class/i }).fill('middleweight');
    await page.getByRole('button', { name: /save correction/i }).click();
    await expect(page.getByRole('button', { name: /nothing to save/i })).toBeVisible();
  });

  await step('the correction is still there after a reload, and saved', async () => {
    await page.reload();
    await page.getByRole('textbox', { name: /find|search|filter/i }).or(page.getByRole('searchbox')).fill(byHand.name);
    await page.getByRole('button', { name: /correct record/i }).click();
    await expect(page.getByRole('textbox', { name: /weight class/i })).toHaveValue('middleweight');
    const [row] = await sql('select weight_class from pilot.athletes where athlete_id = $1', [byHand.id]);
    expect(row).toEqual({ weight_class: 'middleweight' });
  });
});

job('AD6', async (walk) => {
  const coach = await makeCoach();
  const newCoach = await makeCoach('Coach Nia');
  const cover = await makeCoach('Coach Cover');
  const athlete = await makeAthlete({ coach });
  const { admin, page } = await walk.signInOffice();
  const title = `Office class ${ending()}`;
  const day = gymDay(1);

  await step('put a class on the schedule with a coach', async () => {
    await page.goto('/schedule');
    await page.getByRole('textbox', { name: /class title/i }).fill(title);
    await page.getByLabel(/class starts/i).fill(`${day}T18:00`);
    await page.getByLabel(/class ends/i).fill(`${day}T19:00`);
    await page.getByRole('textbox', { name: /^location/i }).fill('Main floor');
    await page.getByRole('combobox', { name: /class coach/i }).selectOption(newCoach.accountId);
    await page.getByRole('button', { name: /^schedule class$/i }).click();
    await expect(page.getByText(title).first()).toBeVisible();
  });

  await step('the class is still there after a reload, and saved', async () => {
    await page.reload();
    await expect(page.getByText(title).first()).toBeVisible();
    const rows = await sql('select coach_account_id, location from pilot.scheduler_classes where title = $1', [title]);
    expect(rows).toEqual([{ coach_account_id: newCoach.accountId, location: 'Main floor' }]);
  });

  await step('the athlete sees the new class on the schedule', async () => {
    const theirs = await walk.signIn(athlete);
    await theirs.goto('/schedule');
    await expect(theirs.getByText(title).first()).toBeVisible();
    await walk.shot(theirs, 'athlete schedule');
  });

  await step("set the athlete's coach", async () => {
    await page.goto('/admin/athletes');
    await page.getByRole('textbox', { name: /find|search|filter/i }).or(page.getByRole('searchbox')).fill(athlete.name);
    await page.getByRole('button', { name: /correct record/i }).click();
    await page.getByRole('combobox', { name: /^coach/i }).selectOption(newCoach.accountId);
    await page.getByRole('button', { name: /save correction/i }).click();
    await expect(page.getByRole('button', { name: /nothing to save/i })).toBeVisible();
  });

  await step("the athlete's new coach is saved and shown after a reload", async () => {
    await page.reload();
    await page.getByRole('textbox', { name: /find|search|filter/i }).or(page.getByRole('searchbox')).fill(athlete.name);
    await page.getByRole('button', { name: /correct record/i }).click();
    await expect(page.getByRole('combobox', { name: /^coach/i })).toHaveValue(newCoach.accountId);
    const [row] = await sql('select coach_id from pilot.athletes where athlete_id = $1', [athlete.athleteId]);
    expect(row).toEqual({ coach_id: newCoach.accountId });
  });

  const covering = await walk.signIn(cover);
  // Every coach reads the whole gym (access.ts, OD-2026-10-11-007). Cover puts the athlete among the cover's OWN athletes.
  const coverHasThem = async () => {
    const answer = await covering.request.get('/api/pilot/coach/attendance-today');
    return ((await answer.json()) as { mine: string[] }).mine.includes(athlete.athleteId);
  };
  await step("before cover, the athlete is not one of the covering coach's own", async () => {
    expect(await coverHasThem()).toBe(false);
  });

  await step('cover the coach: give another coach this athlete for a day', async () => {
    await page.goto('/admin/coach-coverage');
    await page.getByRole('combobox', { name: /athlete/i }).selectOption(athlete.athleteId);
    await page.getByRole('combobox', { name: /coach/i }).selectOption(cover.accountId);
    await page.getByRole('spinbutton').fill('24');
    await page.getByRole('button', { name: /^grant$/i }).click();
    await expect(page.getByRole('row').filter({ hasText: athlete.name })).toBeVisible();
  });

  await step('the cover is still listed after a reload, and saved', async () => {
    await page.reload();
    await expect(page.getByRole('row').filter({ hasText: athlete.name })).toBeVisible();
    const rows = await sql(
      `select covering_coach_id, granted_by_account_id from pilot.coach_coverage where athlete_id = $1`, [athlete.athleteId],
    );
    expect(rows).toEqual([{ covering_coach_id: cover.accountId, granted_by_account_id: admin.accountId }]);
  });

  await step("the athlete is now one of the covering coach's own", async () => {
    expect(await coverHasThem()).toBe(true);
  });

  await step('the covering coach covers the class on the schedule', async () => {
    await covering.goto('/schedule');
    await covering.locator('[data-class-row]').filter({ hasText: title }).getByRole('button', { name: /cover class/i }).click();
    await expect.poll(async () => (await sql('select covering_coach_account_id from pilot.scheduler_classes where title = $1', [title]))[0])
      .toEqual({ covering_coach_account_id: cover.accountId });
  });

  await step('the schedule shows the cover after a reload', async () => {
    await page.goto('/schedule');
    await expect(page.locator('[data-class-row]').filter({ hasText: title })).toContainText(/cover:/i);
  });
});

/** The invited person opens the sign-in link the invite leads to, and lands in their own part of the app. */
async function invitedSignsIn(walk: Walk, email: string, role: Person['role']): Promise<Page> {
  const [row] = await sql<{ account_id: string }>('select account_id from pilot.accounts where lower(login_email) = $1', [email]);
  const page = await walk.openWindow(role, role === 'parent' ? PHONE : DESK);
  await page.goto(await emailedSignInLink({ accountId: row.account_id, name: email, email, role }));
  const notNow = page.getByRole('button', { name: /not now/i });
  if (role === 'parent') await notNow.click();
  await leavesSignIn(page);
  return page;
}

job('AD2', async (walk) => {
  const { page } = await walk.signInOffice();
  const tag = ending();
  const invites = [
    { role: 'coach' as const, label: /^coach/i, email: `walk-invite-coach-${tag}@offline.invalid` },
    { role: 'staff' as const, label: /^staff/i, email: `walk-invite-staff-${tag}@offline.invalid` },
  ];

  for (const invite of invites) {
    await step(`invite a ${invite.role} by email`, async () => {
      await page.goto('/admin/people');
      await page.getByRole('button', { name: /add coach, staff or guardian/i }).click();
      await page.getByRole('textbox', { name: /email address/i }).fill(invite.email);
      await page.getByRole('radio', { name: invite.label }).check();
      const answer = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/pilot/admin/staff' && r.request().method() === 'POST');
      await page.getByRole('button', { name: /add to my gym/i }).click();
      expect((await answer).status()).toBe(200);
    });
  }

  await step('both are on the list after a reload, and saved', async () => {
    await page.reload();
    for (const invite of invites) {
      const rows = await sql('select a.role, a.active_flag from pilot.accounts a where lower(a.login_email) = $1', [invite.email]);
      expect(rows).toEqual([{ role: invite.role, active_flag: true }]);
    }
    await page.getByRole('textbox', { name: /find a person/i }).or(page.getByRole('searchbox', { name: /find a person/i })).fill(tag);
    await expect(page.getByText(/showing 2 of/i)).toBeVisible();
    await expect(page.getByText(/signs in with an email link/i)).toHaveCount(2);
    // What the office reads about someone it has just invited, off the screen and not from memory.
    const people = await page.getByRole('row').filter({ hasText: /signs in with an email link/i }).getByRole('cell').first().innerText();
    walk.note(`an invited coach's row reads "${people.replace(/\s+/g, ' ').trim()}" for the address ${invites[0].email}`);
    await walk.shot(page, 'invited on the list');
  });

  for (const invite of invites) {
    await step(`the invited ${invite.role} can sign in from an emailed link`, async () => {
      const theirs = await invitedSignsIn(walk, invite.email, invite.role);
      await theirs.waitForLoadState('networkidle');
      await expect(theirs.getByRole('button', { name: /logout/i }).first()).toBeVisible();
      await walk.shot(theirs, `invited ${invite.role}`);
    });
  }

  walk.cannotTestHere(
    'The invite is saved and the invited person can sign in from a link, but the offline copy sends no email, so the link was made in the database.',
    'that a newly invited coach or staff member receives the sign-in email and gets in from it.',
  );
});

job('AD4', async (walk) => {
  const coach = await makeCoach();
  const child = await makeAthlete({ coach, minor: true, first: 'Kid Kit' });
  const stranger = await makeAthlete({ coach, minor: true, first: 'Not Mine' });
  const { page } = await walk.signInOffice();
  const tag = ending();
  const email = `walk-invite-parent-${tag}@offline.invalid`;
  const name = `Invited Parent ${tag}`;

  await step('invite a parent and link them to their child', async () => {
    await page.goto('/admin/people');
    await page.getByRole('button', { name: /add coach, staff or guardian/i }).click();
    await page.getByRole('textbox', { name: /email address/i }).fill(email);
    await page.getByRole('radio', { name: /^parent/i }).check();
    await page.getByRole('textbox', { name: /full name/i }).fill(name);
    await page.getByRole('combobox', { name: /^athlete/i }).selectOption(child.athleteId);
    await page.getByRole('combobox', { name: /relationship/i }).selectOption('mother');
    const answer = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/pilot/admin/staff' && r.request().method() === 'POST');
    await page.getByRole('button', { name: /add to my gym/i }).click();
    expect((await answer).status()).toBe(200);
  });

  await step('the link to the child is on the list after a reload, and saved', async () => {
    await page.reload();
    await expect(page.getByRole('row').filter({ hasText: name }).filter({ hasText: child.name })).toBeVisible();
    const rows = await sql(
      `select g.athlete_id, g.relationship_to_athlete from pilot.guardian_links g
         join pilot.parents p on p.organization_id = g.organization_id and p.parent_id = g.parent_id
        where p.full_name = $1`, [name],
    );
    expect(rows).toEqual([{ athlete_id: child.athleteId, relationship_to_athlete: 'mother' }]);
  });

  await step('the invited parent signs in and sees that child only', async () => {
    const theirs = await invitedSignsIn(walk, email, 'parent');
    await expect(theirs.getByRole('heading', { name: /parent hub/i })).toBeVisible();
    await expect(theirs.locator('body')).toContainText(child.name);
    await expect(theirs.locator('body')).not.toContainText(stranger.name);
    const refused = await theirs.request.get(`/api/pilot/parent/support-status?athlete_id=${stranger.athleteId}`);
    expect([403, 404]).toContain(refused.status());
  });

  walk.cannotTestHere(
    'The parent is invited and linked, and can sign in from a link, but the offline copy sends no email.',
    'that an invited parent receives the sign-in email and gets in from it.',
  );
});

job('AD5', async (walk) => {
  const coach = await makeCoach();
  const child = await makeAthlete({ coach, minor: true, first: 'Waiver Wren' });
  const other = await makeAthlete({ coach, first: 'Nothing Ned' });
  await makeParent({ children: [child] });
  const { page } = await walk.signInOffice();
  const signer = `Signing Guardian ${ending()}`;
  const row = (name: string) => page.getByRole('row').filter({ hasText: name });

  await step('record a signed waiver on the waivers page', async () => {
    await page.goto('/admin/consent');
    await page.getByRole('combobox', { name: /^athlete/i }).selectOption(child.athleteId);
    await page.getByRole('combobox', { name: /what was signed/i }).selectOption('general');
    await page.getByRole('textbox', { name: /who signed/i }).fill(signer);
    await page.getByRole('combobox', { name: /capacity/i }).selectOption('guardian');
    await page.getByLabel(/date signed/i).fill(gymDay(-1));
    await page.getByRole('textbox', { name: /consent version/i }).fill('walk-1');
    await page.getByRole('button', { name: /record consent for/i }).click();
  });

  await step('the waiver is on file after a reload, and saved', async () => {
    await expect.poll(async () => (await sql('select count(*)::int as n from pilot.waivers where athlete_id = $1', [child.athleteId]))[0]).toEqual({ n: 1 });
    await page.reload();
    await page.getByRole('combobox', { name: /^athlete/i }).selectOption(child.athleteId);
    await expect(page.getByText(signer).first()).toBeVisible();
  });

  await step('find who is missing a waiver', async () => {
    await page.goto('/admin/waiver-status');
    await page.getByRole('button', { name: /^missing a waiver$/i }).click();
    await expect(row(other.name)).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp(`record signed: general, ${other.name}`, 'i') })).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp(`withdraw: general, ${child.name}`, 'i') })).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp(`record signed: medical release, ${child.name}`, 'i') })).toBeVisible();
  });

  await step('record another waiver straight from the missing list', async () => {
    await page.getByRole('button', { name: new RegExp(`record signed: medical release, ${child.name}`, 'i') }).click();
    const form = page.getByRole('group', { name: new RegExp(`medical release, ${child.name}`, 'i') });
    await form.getByLabel(/date on the form/i).fill(gymDay(-1));
    await form.getByRole('textbox', { name: /signed by/i }).fill(signer);
    await form.getByRole('combobox', { name: /they are the/i }).selectOption('guardian');
    await form.getByRole('button', { name: /^save$/i }).click();
    await expect(form).toHaveCount(0);
  });

  await step('it shows as signed after a reload, and saved', async () => {
    await page.reload();
    await page.getByRole('button', { name: /^all athletes$/i }).click();
    await expect(page.getByRole('button', { name: new RegExp(`withdraw: medical release, ${child.name}`, 'i') })).toBeVisible();
    const rows = await sql('select count(*)::int as n from pilot.waivers where athlete_id = $1', [child.athleteId]);
    expect(rows).toEqual([{ n: 2 }]);
  });

  await step('the photo and video consent list names the child whose guardian has not answered', async () => {
    await page.goto('/admin/athlete-consent');
    await expect(row(child.name)).toBeVisible();
  });

  await step("record the guardian's signed photo consent there", async () => {
    await row(child.name).getByRole('button', { name: /^record$/i }).click();
    // The open form is a row of its own, under the child's; other children's rows have a "Record" too.
    const form = page.getByRole('row').filter({ has: page.getByRole('combobox', { name: /^decision$/i }) });
    await expect(form.getByRole('combobox', { name: /^decision$/i })).toHaveValue('grant');
    await form.getByLabel(/date on the form/i).fill(gymDay(-1));
    await aMoment(page);
    await form.getByRole('button', { name: /^record$/i }).click();
    const signed = () => sql(`select status from pilot.waivers where athlete_id = $1 and waiver_type = 'photo_media'`, [child.athleteId]);
    await expect.poll(signed).toEqual([{ status: 'signed' }]);
    await page.reload();
    await page.getByRole('button', { name: /^consent on file$/i }).click();
    await expect(row(child.name)).toContainText('1/1');
    await walk.shot(page, 'photo consent recorded');
  });
});

job('AD8', async (walk) => {
  const coach = await makeCoach();
  const child = await makeAthlete({ coach, minor: true, first: 'Marked May' });
  const parent = await makeParent({ children: [child] });
  await makeChildRecords({ child, coach, parent, word: 'office' });
  const { page } = await walk.signInOffice();
  const notice = `Walk notice ${ending()}: the gym opens at five.`;

  await step('post a notice', async () => {
    await page.goto('/notices');
    await page.getByRole('textbox', { name: /what should this/i }).fill(notice);
    await page.getByRole('combobox', { name: /placement/i }).selectOption('everywhere');
    await page.getByRole('textbox', { name: /your name/i }).fill('Office Olive');
    await page.getByRole('button', { name: /^publish$/i }).click();
    await expect(page.getByText(/^published/i)).toBeVisible();
  });

  await step('the notice is still listed after a reload, and saved', async () => {
    await page.reload();
    await expect(page.getByRole('row').filter({ hasText: notice }).or(page.getByRole('listitem').filter({ hasText: notice })).first()).toBeVisible();
    const rows = await sql('select placement, active from pilot.announcements where message = $1', [notice]);
    expect(rows).toEqual([{ placement: 'everywhere', active: true }]);
  });

  await step('a parent sees the notice', async () => {
    const theirs = await walk.signIn(parent);
    await expect(theirs.getByText(notice).first()).toBeVisible();
    await walk.shot(theirs, 'parent sees notice');
  });

  await step('read attendance: the marked athlete is counted', async () => {
    await page.goto('/admin/attendance');
    const row = page.getByRole('row').filter({ hasText: child.name });
    await expect(row).toBeVisible();
    await expect(row.getByRole('cell').nth(1)).toHaveText('1');
    await expect(row).toContainText('100');
    await walk.shot(page, 'attendance');
  });

  await step('see what set-up is left', async () => {
    await page.goto('/admin/setup');
    const steps = page.getByRole('list', { name: /setup steps/i });
    await expect(steps.getByRole('listitem').first()).toBeVisible();
    await expect(page.getByText(/steps? (is|are) left|every step below is done/i)).toBeVisible();
    await expect(steps.getByText(/could not read/i)).toHaveCount(0);
    walk.note(`set-up page says: ${(await page.getByText(/steps? (is|are) left|every step below is done/i).innerText()).split('.')[0]}`);
    await walk.shot(page, 'setup');
  });
});

job('AD7', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach, first: 'Queue Quin' });
  const escalation = await makeEscalation(athlete);
  const review = await makeShadowReview(athlete);
  const said = `Walk feedback ${ending()}: the sign-in tablet is hard to read.`;
  const detail = `Walk flag ${ending()}: threw a glove across the floor.`;

  await step('a member sends something in with "Tell Us"', async () => {
    const theirs = await walk.signIn(athlete);
    await theirs.getByRole('button', { name: /tell us/i }).first().click();
    await theirs.getByRole('textbox', { name: /in your own words/i }).fill(said);
    await theirs.getByRole('button', { name: /^send$/i }).click();
    await expect.poll(async () => (await sql('select count(*)::int as n from pilot.feedback_submissions where submitted_by_account_id = $1', [athlete.accountId]))[0]).toEqual({ n: 1 });
  });

  const { page } = await walk.signInOffice();
  const card = (text: string) => page.getByRole('article').filter({ hasText: text }).or(page.getByRole('listitem').filter({ hasText: text })).first();

  await step('the office reads it and marks what was done', async () => {
    await page.goto('/admin/feedback');
    await expect(card(said)).toBeVisible();
    await card(said).getByRole('combobox', { name: /status for/i }).selectOption('triaged');
    await card(said).getByRole('textbox', { name: /add a note/i }).fill('Walk note: bigger letters ordered.');
    await card(said).getByRole('button', { name: /save triage/i }).click();
    await expect.poll(async () => (await sql('select triage_status from pilot.feedback_submissions where submitted_by_account_id = $1', [athlete.accountId]))[0]).toEqual({ triage_status: 'triaged' });
  });

  await step('the feedback keeps its new status after a reload', async () => {
    await page.reload();
    await expect(card(said).getByRole('combobox', { name: /status for/i })).toHaveValue('triaged');
    await expect(card(said)).toContainText('bigger letters ordered');
  });

  const concern = page.getByRole('row').filter({ hasText: athlete.name });
  await step('acknowledge a waiting escalation', async () => {
    await page.goto('/admin/escalations');
    await expect(concern.getByRole('button', { name: /^acknowledge/i })).toBeVisible();
    await aMoment(page);
    await concern.getByRole('button', { name: /^acknowledge/i }).click();
    await aMoment(page);
    await concern.getByRole('button', { name: /press again/i }).click();
    await expect.poll(async () => (await sql('select status from pilot.safety_escalations where escalation_id = $1', [escalation.id]))[0]).toEqual({ status: 'acknowledged' });
  });

  await step('close it with a note', async () => {
    await page.getByRole('button', { name: /^acknowledged$/i }).or(page.getByRole('tab', { name: /^acknowledged$/i })).click();
    await concern.getByRole('button', { name: /^resolve/i }).click();
    const dialog = page.getByRole('dialog', { name: /close this escalation/i });
    await dialog.getByRole('textbox', { name: /resolution note/i }).fill('Walk note: spoke with the family, floor mats moved.');
    await dialog.getByRole('button', { name: /^resolve$/i }).click();
    await expect(dialog).toHaveCount(0);
    const [row] = await sql('select status, resolution_note from pilot.safety_escalations where escalation_id = $1', [escalation.id]);
    expect(row).toEqual({ status: 'resolved', resolution_note: 'Walk note: spoke with the family, floor mats moved.' });
  });

  await step('raise an unsafe-behaviour flag and see it in the queue', async () => {
    await page.goto('/admin/safety-flags');
    await page.getByRole('button', { name: /raise an unsafe/i }).click();
    await page.getByRole('combobox', { name: /^athlete/i }).selectOption(athlete.athleteId);
    await page.getByRole('combobox', { name: /what was unsafe/i }).selectOption({ index: 1 });
    await page.getByRole('textbox', { name: /what happened/i }).fill(detail);
    await page.getByRole('button', { name: /raise flag|^raise/i }).click();
    await page.reload();
    await expect(card(detail)).toBeVisible();
  });

  await step('resolve the flag', async () => {
    await card(detail).getByRole('button', { name: /^resolve…|^resolve\.\.\./i }).click();
    await card(detail).getByRole('textbox', { name: /note/i }).fill('Walk note: talked it through with the athlete.');
    await card(detail).getByRole('button', { name: /resolve flag/i }).click();
    await expect.poll(async () => (await sql<{ status: string }>('select status from pilot.safety_flags where trigger_detail = $1', [detail]))[0]?.status).not.toBe('open');
    await page.reload();
    await expect(page.getByRole('heading').first()).toBeVisible();
    await expect(page.getByText(detail)).toHaveCount(0);
  });

  await step('work the SHADOW review that is waiting', async () => {
    await page.goto('/admin/shadow-reviews');
    await card(review.summary).getByRole('button', { name: /resolved/i }).click();
    await expect.poll(async () => (await sql('select status from pilot.shadow_human_review_queue where review_id = $1', [review.id]))[0]).toEqual({ status: 'resolved' });
    await page.reload();
    await expect(page.getByRole('heading').first()).toBeVisible();
    await expect(page.getByText(review.summary)).toHaveCount(0);
  });

  walk.note('walked: the four queues the job names (feedback, escalations, safety flags, SHADOW reviews); the video, portrait and safety review pages were not');
});
