import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { aMoment, expect, job, leavesSignIn, step } from './walk';
import { sql } from './offlineCopy';
import { emailedSignInLink, ending, gymDay, makeAthlete, makeClassToday, makeCoach, makeParent, ORG, PASSWORD } from './people';
import { recordsRestriction } from './people.coach';
import { makeChildRecords, parentTabs } from './people.office';

/* PA: a parent, on a phone. */

job('PA1', async (walk) => {
  const child = await makeAthlete({ coach: await makeCoach(), minor: true });
  const parent = await makeParent({ children: [child], password: false });
  const page = await walk.openWindow('parent');

  await step('open the emailed sign-in link', async () => {
    await page.goto(await emailedSignInLink(parent));
    await expect(page.getByRole('form', { name: /make a password/i })).toBeVisible();
  });

  await step('make a password on that page', async () => {
    const form = page.getByRole('form', { name: /make a password/i });
    await form.getByLabel(/^password$/i).fill(PASSWORD);
    await form.getByLabel(/again/i).fill(PASSWORD);
    await form.getByRole('button', { name: /save password/i }).click();
    await expect(page.getByRole('status').filter({ hasText: /password saved/i })).toBeVisible();
    await page.getByRole('button', { name: /continue/i }).click();
    await leavesSignIn(page);
    await expect(page.getByRole('heading', { name: /parent hub/i })).toBeVisible();
  });

  await step('the password is saved on the account', async () => {
    const [row] = await sql<{ has: boolean }>('select password_hash is not null as has from pilot.accounts where account_id = $1', [parent.accountId]);
    expect(row?.has).toBe(true);
  });

  await step('sign out', async () => {
    await page.getByRole('button', { name: /^(logout|log out|sign out)$/i }).first().click();
    await page.waitForURL((url) => !url.pathname.startsWith('/parent'));
    await page.goto('/parent/dashboard');
    await expect(page.getByRole('heading', { name: /parent hub/i })).toHaveCount(0);
  });

  await step('sign in again with the email and that password', async () => {
    await page.goto('/login');
    const form = page.getByRole('form', { name: /email/i });
    await form.getByRole('textbox', { name: /email/i }).fill(parent.email);
    await form.getByLabel(/^password/i).fill(PASSWORD);
    await aMoment(page);
    await form.getByRole('button', { name: /password/i }).click();
    await leavesSignIn(page);
    await expect(page.getByRole('heading', { name: /parent hub/i })).toBeVisible();
  });

  walk.cannotTestHere(
    'No invite was made or accepted in this job: the walk wrote the account, its link to the child and the sign-in link into the database, because the offline copy sends no email. The invite itself is walked in AD4.',
    'that the invite email and the sign-in link email arrive at a real address, and that the link in them opens this app.',
  );
});

job('PA2', async (walk) => {
  const coach = await makeCoach();
  const mine = await makeAthlete({ coach, minor: true, first: 'Mine Mina' });
  const theirs = await makeAthlete({ coach, minor: true, first: 'Other Otto' });
  const parent = await makeParent({ children: [mine] });
  const otherParent = await makeParent({ children: [theirs], first: 'Parent Quinn' });
  const my = await makeChildRecords({ child: mine, coach, parent, word: 'amber' });
  const other = await makeChildRecords({ child: theirs, coach, parent: otherParent, word: 'violet' });

  const page = await walk.signIn(parent);
  await expect(page.getByRole('heading', { name: /parent hub/i })).toBeVisible();

  // What of this family's own each tab must show. Nothing of the other family may show on any of them.
  const own = parentTabs(mine, my);
  const others = [theirs.name, other.classTitle, other.note, other.goal, other.task, other.seen, other.familyGoal];
  for (const [tab, texts] of Object.entries(own)) {
    await step(`the ${tab} tab shows my child and not the other family's`, async () => {
      await page.getByRole('button', { name: new RegExp(`^${tab}$`, 'i') }).and(page.locator('[aria-pressed]')).click();
      for (const text of texts) await expect(page.locator('body')).toContainText(text);
      await walk.answered(page);
      for (const text of others) await expect(page.locator('body')).not.toContainText(text);
    });
  }

  await step('it is all still there after a reload', async () => {
    await page.reload();
    await page.getByRole('button', { name: /^attendance$/i }).and(page.locator('[aria-pressed]')).click();
    await expect(page.locator('body')).toContainText(my.classTitle);
    await expect(page.locator('body')).not.toContainText(other.classTitle);
  });

  await step('the server gives me my own child\'s records', async () => {
    for (const route of ['parent/body-mass', 'parent/support-status', 'progression/gaps']) {
      const answer = await page.request.get(`/api/pilot/${route}?athlete_id=${encodeURIComponent(mine.athleteId)}`);
      expect(answer.status(), route).toBe(200);
    }
  });

  await step('the server refuses me the other family\'s child', async () => {
    for (const route of ['parent/body-mass', 'parent/support-status', 'progression/gaps', 'profile/card']) {
      const answer = await page.request.get(`/api/pilot/${route}?athlete_id=${encodeURIComponent(theirs.athleteId)}`);
      expect([403, 404], `${route} answered ${answer.status()}`).toContain(answer.status());
      walk.note(`asked for the other child on ${route}: ${answer.status()}`);
      expect(await answer.text()).not.toContain(theirs.name);
    }
  });

  await step('the lists the server sends me leave the other child out', async () => {
    for (const route of ['parent/messages', 'scheduler', 'athletes/list']) {
      const answer = await page.request.get(`/api/pilot/${route}`);
      expect(answer.status(), route).toBe(200);
      const body = await answer.text();
      expect(body, route).toContain(mine.athleteId);
      expect(body, route).not.toContain(theirs.athleteId);
      expect(body, route).not.toContain(other.note);
    }
  });
});

job('PA3', async (walk) => {
  const coach = await makeCoach();
  const child = await makeAthlete({ coach, minor: true, first: 'Here Hana' });
  const parent = await makeParent({ children: [child] });
  const gymClass = await makeClassToday({ coach });
  const page = await walk.signIn(parent);
  const row = page.locator('[data-class-row]').filter({ hasText: gymClass.title });

  await step('register my child for the class', async () => {
    await page.goto('/schedule');
    await row.getByRole('button', { name: new RegExp(`register.*${child.name}`, 'i') }).click();
    await expect.poll(async () => (await sql('select status from pilot.scheduler_registrations where class_id = $1 and athlete_id = $2', [gymClass.classId, child.athleteId]))[0])
      .toEqual({ status: 'registered' });
  });

  await step('the registration is still there after a reload', async () => {
    await page.reload();
    await expect(row).toBeVisible();
    await expect(row.getByRole('button', { name: new RegExp(`register.*${child.name}`, 'i') })).toHaveCount(0);
  });

  await step('pick the class in "Attendance Check-In" and say my child is here', async () => {
    const picker = page.getByRole('combobox', { name: /^class$/i });
    // With more than one class today the page opens on the first, even when the child is in another one.
    if (await picker.inputValue() !== gymClass.classId) walk.note("the check-in box opened on another of today's classes, not the one the child is registered for");
    await picker.selectOption(gymClass.classId);
    await expect(page.getByRole('button', { name: new RegExp(`${child.name} is here`, 'i') })).toBeVisible();
    await aMoment(page);
    await page.getByRole('button', { name: new RegExp(`${child.name} is here`, 'i') }).click();
    await expect(page.getByText(/is marked here/i)).toBeVisible();
  });

  await step('the mark is saved, by the parent', async () => {
    const rows = await sql('select status, method, checked_in_by_account_id from pilot.scheduler_attendance where class_id = $1 and athlete_id = $2', [gymClass.classId, child.athleteId]);
    expect(rows).toEqual([{ status: 'present', method: 'parent', checked_in_by_account_id: parent.accountId }]);
  });

  await step('the coach sees the child is here', async () => {
    const theirs = await walk.signIn(coach);
    const feed = (await (await theirs.request.get('/api/pilot/scheduler')).json()) as { attendance: { athlete_id: string; class_id: string; status: string }[] };
    expect(feed.attendance.filter((a) => a.class_id === gymClass.classId).map((a) => [a.athlete_id, a.status])).toEqual([[child.athleteId, 'present']]);
  });
});

const tabOf = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^${name}$`, 'i') }).and(page.locator('[aria-pressed]'));

/** A parent with one child, and another family whose records must never show. */
async function twoFamilies(first: string) {
  const coach = await makeCoach();
  const child = await makeAthlete({ coach, minor: true, first });
  const stranger = await makeAthlete({ coach, minor: true, first: 'Other Olly' });
  const parent = await makeParent({ children: [child] });
  await makeParent({ children: [stranger], first: 'Parent Quinn' });
  return { coach, child, stranger, parent };
}

job('PA4', async (walk) => {
  const { child, stranger, parent } = await twoFamilies('Photo Pia');
  const page = await walk.signIn(parent);
  const media = async () => sql<{ status: string; covers_video: boolean | null }>(
    `select status, covers_video from pilot.waivers where athlete_id = $1 and waiver_type = 'photo_media' order by created_at desc limit 1`, [child.athleteId]);

  await step('open photo and video consent from the parent hub', async () => {
    await page.getByRole('link', { name: /manage consent/i }).first().click();
    await expect(page.getByRole('article').filter({ hasText: child.name })).toContainText(/consent needed/i);
    await expect(page.locator('body')).not.toContainText(stranger.name);
  });

  const card = page.getByRole('article').filter({ hasText: child.name });
  await step('say yes to photos only', async () => {
    await card.getByRole('checkbox', { name: /include video/i }).uncheck();
    await card.getByRole('button', { name: /grant consent/i }).click();
    await expect(card).toContainText(/consent on file/i);
  });

  await step('the yes is still there after a reload, and saved', async () => {
    await page.reload();
    await expect(card).toContainText(/consent on file/i);
    expect(await media()).toEqual([{ status: 'signed', covers_video: false }]);
  });

  await step('take the yes back', async () => {
    page.once('dialog', (dialog) => void dialog.accept());
    await aMoment(page);
    await card.getByRole('button', { name: /withdraw consent/i }).click();
    await expect(card).toContainText(/consent needed/i);
    await page.reload();
    await expect(card).toContainText(/consent needed/i);
    expect((await media())[0]?.status).toBe('withdrawn');
  });

  await step("the server refuses consent for another family's child", async () => {
    const answer = await page.request.post('/api/pilot/parent/consent', { data: { athlete_id: stranger.athleteId, decision: 'grant', include_video: false } });
    expect([400, 403, 404]).toContain(answer.status());
    walk.note(`consent for the other child answered ${answer.status()}: ${(await answer.text()).slice(0, 120)}`);
    expect(await sql(`select 1 from pilot.waivers where athlete_id = $1`, [stranger.athleteId])).toEqual([]);
  });
});

job('PA5', async (walk) => {
  const { coach, child, stranger, parent } = await twoFamilies('Hold Hugo');
  const why = `Sore wrist ${ending()}: no bag work until the coach says.`;
  const theirWhy = `Other reason ${ending()}.`;
  for (const [athlete, text] of [[child, why], [stranger, theirWhy]] as const) {
    await sql(
      `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role)
       values ($1, $2, $3, 'all_training', 'medical', $4, $5, 'coach')`,
      [ORG, randomUUID(), athlete.athleteId, text, coach.accountId],
    );
  }
  await sql(
    `insert into pilot.waivers (organization_id, waiver_id, athlete_id, waiver_type, signed_by_name, signed_by_role, signed_at, consent_version, status)
     values ($1, $2, $3, 'general', 'Made-up Guardian', 'guardian', now(), 'walk-1', 'signed')`,
    [ORG, randomUUID(), child.athleteId],
  );
  await step('the coach records a medical restriction for the child', async () => {
    await recordsRestriction(await walk.signIn(coach), child.name);
  });

  const page = await walk.signIn(parent);

  await step('go from the parent hub to the safety page', async () => {
    await page.getByRole('link', { name: /safety status/i }).first().click();
    await expect(page.getByRole('heading', { name: /safety status/i })).toBeVisible();
  });

  const card = page.getByRole('article').filter({ hasText: child.name });
  await step('read the hold in plain words', async () => {
    await expect(card).toContainText(why);
    await walk.shot(page, 'safety page');
  });

  await step('read the medical restriction and what it stops', async () => {
    await expect(card.getByRole('heading', { name: /medical restriction on file/i })).toBeVisible();
    await expect(card).toContainText(/no sparring until .*\d{4} has passed/i);
  });

  await step('read where the child stands on the safety checks', async () => {
    const checks = card.getByText(/^safety checks$/i).locator('..');
    await expect(checks.getByText(/^active training hold$/i).locator('..')).toContainText('▲Training hold');
    walk.note('the only row under "Safety checks" is the training hold: the app sends a parent no other check of this gym (parent/safety/route.ts)');
  });

  await step('read the waivers: one signed, others missing', async () => {
    const waiver = (type: string) => card.locator(`[data-waiver-type="${type}"]`).locator('.badge');
    await expect(waiver('general')).toHaveText(/signed/i);
    await expect(waiver('medical_release')).toHaveText(/not on file/i);
  });

  await step("nothing of the other family's child shows", async () => {
    await expect(page.locator('body')).not.toContainText(stranger.name);
    await expect(page.locator('body')).not.toContainText(theirWhy);
    const answer = await page.request.get('/api/pilot/parent/safety');
    expect(answer.status()).toBe(200);
    const body = await answer.text();
    expect(body).not.toContain(stranger.athleteId);
    expect(body).not.toContain(theirWhy);
  });
});

job('PA6', async (walk) => {
  const { coach, child, parent } = await twoFamilies('Note Nell');
  const question = `Question ${ending()}: can she bring her own gloves?`;
  const answerText = `Answer ${ending()}: yes, bring them Tuesday.`;
  const page = await walk.signIn(parent);

  await step('write to the coach from the Messages tab', async () => {
    await tabOf(page, 'Messages').click();
    const box = page.getByRole('region', { name: /write to the coach/i });
    await box.getByRole('textbox').first().fill(question);
    await box.getByRole('button', { name: /send to the coach/i }).click();
    await expect(box.getByRole('list', { name: /your messages/i })).toContainText(question);
  });

  await step('the coach reads it and answers on the coach screen', async () => {
    const theirs = await walk.signIn(coach);
    await theirs.goto('/coach/decision-loop');
    await theirs.getByRole('combobox', { name: /^athlete/i }).first().selectOption(child.athleteId);
    const inbox = theirs.getByRole('list', { name: /messages from the family/i });
    await expect(inbox).toContainText(question);
    await inbox.getByRole('textbox').first().fill(answerText);
    await inbox.getByRole('button', { name: /send reply/i }).click();
    await expect(inbox).toContainText(answerText);
  });

  await step('the parent reads the answer after a reload', async () => {
    await page.reload();
    await tabOf(page, 'Messages').click();
    await expect(page.getByRole('list', { name: /your messages/i })).toContainText(answerText);
    await walk.shot(page, 'parent reads answer');
    const rows = await sql<{ author_role: string; post_text: string }>('select author_role, post_text from pilot.family_thread_posts where athlete_id = $1 order by created_at', [child.athleteId]);
    expect(rows).toEqual([{ author_role: 'parent', post_text: question }, { author_role: 'coach', post_text: answerText }]);
  });
});

job('PA7', async (walk) => {
  const { coach, child, parent } = await twoFamilies('Task Tess');
  const task = `Bring the signed form ${ending()}.`;
  const noteId = randomUUID();
  await sql(
    `insert into pilot.coach_observations (organization_id, note_id, athlete_id, coach_account_id, note_type, note_text, author_role)
     values ($1, $2, $3, $4, 'parent_message', $5, 'coach')`,
    [ORG, noteId, child.athleteId, coach.accountId, task],
  );
  await sql(
    `insert into pilot.parent_task_state (organization_id, note_id, due_date, created_by_account_id) values ($1, $2, $3, $4)`,
    [ORG, noteId, gymDay(), coach.accountId],
  );
  const barrier = `No ride on Thursdays ${ending()}.`;
  const page = await walk.signIn(parent);
  const done = page.getByRole('listitem').filter({ hasText: task }).getByRole('checkbox');

  await step('tick off this week\'s family task', async () => {
    await tabOf(page, 'Parent Floor').click();
    await done.click();
    await expect(done).toBeChecked();
    await expect.poll(async () => (await sql('select completed_by_account_id from pilot.parent_task_state where note_id = $1', [noteId]))[0])
      .toEqual({ completed_by_account_id: parent.accountId });
  });

  await step('the tick is still there after a reload', async () => {
    await page.reload();
    await tabOf(page, 'Parent Floor').click();
    await expect(done).toBeChecked();
  });

  await step('report a barrier to the coach', async () => {
    await page.getByRole('combobox').first().selectOption('transportation');
    await page.getByRole('textbox').first().fill(barrier);
    await aMoment(page);
    await page.getByRole('button', { name: /send to coach/i }).click();
    await expect(page.getByRole('status').filter({ hasText: /sent|coach/i }).first()).toBeVisible();
    const rows = await sql('select athlete_id, coach_account_id from pilot.coach_observations where note_text = $1', [barrier]);
    expect(rows).toEqual([{ athlete_id: child.athleteId, coach_account_id: parent.accountId }]);
  });

  await step('the coach can read the barrier', async () => {
    const theirs = await walk.signIn(coach);
    await expect(theirs.getByRole('heading', { name: /family barrier reports/i })).toBeVisible();
    await expect(theirs.getByText(barrier).first()).toBeVisible();
  });

  await step('switch email alerts on at Your Profile', async () => {
    await page.goto('/profile');
    const panel = page.getByRole('region', { name: /email alerts/i });
    await aMoment(page);
    await panel.getByRole('button', { name: /^on$/i }).click();
    await expect(panel.getByRole('button', { name: /^on$/i })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await sql('select switched_on from pilot.email_alert_switches where account_id = $1', [parent.accountId]))[0])
      .toEqual({ switched_on: true });
    await page.reload();
    await expect(panel.getByRole('button', { name: /^on$/i })).toHaveAttribute('aria-pressed', 'true');
    const popUps = await page.request.get('/api/pilot/push/subscription');
    walk.note(`phone pop-ups in the offline copy: answered ${popUps.status()} ${(await popUps.text()).slice(0, 100)}`);
    await walk.shot(page, 'profile alerts');
  });

  walk.cannotTestHere(
    'Tasks, the barrier report and the email alert switch work. The offline copy sends no email and no phone pop-up, so no alert arrives.',
    'that a parent can switch email alerts or phone pop-ups on at Your Profile on the live site, and that an alert then arrives.',
  );
});
