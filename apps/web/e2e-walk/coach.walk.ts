import { aMoment, DESK, expect, job, leavesSignIn, step, TABLET } from './walk';
import { sql } from './offlineCopy';
import { emailedSignInLink, gymDay, makeAdmin, makeAthlete, makeClassToday, makeCoach, makeParent, ORG, registerForClass } from './people';
import { makeClearanceType, makeDrill, makeWorkoutTemplate, placesHold, recordsInjury, recordsRestriction, reportsPain } from './people.coach';
import { savedPainReportWords } from './readBack';

/* CO: a coach, on a tablet. */

job('CO1', async (walk) => {
  const coach = await makeCoach();
  const hurt = await makeAthlete({ coach, first: 'Hurt Harper' });
  await reportsPain(walk, hurt);
  const page = await walk.openWindow('coach', TABLET);

  await step('open the sign-in link from the email', async () => {
    await page.goto(await emailedSignInLink(coach));
    const later = page.getByRole('button', { name: /not now/i });
    await expect(later.or(page.getByRole('navigation').first())).toBeVisible({ timeout: 60_000 });
    if (await later.isVisible()) await later.click();
    await leavesSignIn(page);
  });

  // The home also carries a tag for every athlete, so the name alone proves nothing: it has to be in the pain list.
  const pain = page.locator('section').filter({ has: page.getByRole('heading', { name: /pain reports/i }) }).last();
  const namesThem = async () => {
    await expect(pain).toContainText(hurt.name);
    await expect(pain).toContainText(/neck/i);
  };

  await step('the coach home names the athlete who needs me, and why', namesThem);

  await step('the home still names them after a reload', async () => {
    await page.reload();
    await namesThem();
    await walk.shot(page, 'who needs me');
  });

  await step('the pain report is saved against this athlete', async () => {
    expect(await savedPainReportWords(hurt.athleteId), 'one pain report on record').toHaveLength(1);
  });

  walk.cannotTestHere('The email itself never arrives on the offline copy (no mail service); the link it would carry was opened.', 'ask for a sign-in email on the real site and open it on the gym tablet.');
});

job('CO2', async (walk) => {
  const coach = await makeCoach();
  const gymClass = await makeClassToday({ coach });
  const athletes = [await makeAthlete({ coach, first: 'Adult Avery' }), await makeAthlete({ coach, first: 'Adult Blair' })];
  for (const athlete of athletes) await registerForClass({ gymClass, athlete });
  const page = await walk.signIn(coach);
  const row = (name: string) => page.getByRole('list', { name: /athletes of this gym/i }).getByRole('listitem').filter({ hasText: name });

  await step('start today\'s class', async () => {
    await page.goto('/coach/class');
    await page.getByRole('radio', { name: new RegExp(gymClass.title, 'i') }).check();
    await aMoment(page);
    await page.getByRole('button', { name: /^start$/i }).click();
    await expect(page.getByRole('heading', { name: /who is here/i })).toBeVisible();
  });

  await step('mark both athletes here', async () => {
    for (const athlete of athletes) {
      const find = page.getByRole('textbox', { name: /find an athlete/i });
      await find.fill(athlete.name);
      await row(athlete.name).getByRole('button', { name: /mark here/i }).click();
      await expect(row(athlete.name).getByRole('button', { name: /^here/i })).toBeVisible();
      await aMoment(page);
    }
    await walk.shot(page, 'class running');
  });

  await step('finish the class', async () => {
    await page.getByRole('button', { name: /end session/i }).click();
    await aMoment(page);
    await page.getByRole('button', { name: /record as completed/i }).click();
    await expect(page.getByText(/session was recorded as completed/i)).toBeVisible();
  });

  await step('the schedule shows the two marks', async () => {
    await page.goto('/schedule');
    await page.getByRole('combobox', { name: /^class$/i }).selectOption(gymClass.classId);
    for (const athlete of athletes) await expect(page.getByText(`${athlete.name} at ${gymClass.title}`)).toBeVisible();
    await walk.shot(page, 'schedule after class');
  });

  await step('the saved record holds both marks and a finished session', async () => {
    const marks = await sql(
      `select athlete_id, status, checked_in_by_account_id as by from pilot.scheduler_attendance where class_id = $1 order by athlete_id`, [gymClass.classId],
    );
    expect(marks).toEqual(athletes.map((a) => ({ athlete_id: a.athleteId, status: 'present', by: coach.accountId })).sort((a, b) => a.athlete_id.localeCompare(b.athlete_id)));
    const runs = await sql('select run_state, athletes_present, ended_at is not null as ended from pilot.session_script_runs where class_id = $1', [gymClass.classId]);
    expect(runs).toEqual([{ run_state: 'completed', athletes_present: 2, ended: true }]);
  });

  await step('the coach home does not call the class I just finished "Not started yet"', async () => {
    // The class is still inside its scheduled hour here: a coach who finishes a few minutes early.
    await page.goto('/coach/environment/intake-router');
    await expect(page.getByText(gymClass.title).first()).toBeVisible();
    await expect(page.getByText(/loading/i)).toHaveCount(0);
    await walk.shot(page, 'coach home after finishing');
    await expect(page.getByText(/not started yet/i)).toHaveCount(0, { timeout: 5_000 });
  });
});

job('CO3', async (walk) => {
  const coach = await makeCoach();
  const otherCoach = await makeCoach('Coach Drew');
  const held = await makeAthlete({ coach: otherCoach, first: 'Held Hollis' });
  const injured = await makeAthlete({ coach, first: 'Nimble Noel' });
  const limited = await makeAthlete({ coach, first: 'Limited Lane' });
  const clear = await makeAthlete({ coach, first: 'Clear Cleo' });
  const explanation = `No training for ${held.name} until the doctor says so.`;
  const gymClass = await makeClassToday({ coach });
  for (const athlete of [held, injured, limited, clear]) await registerForClass({ gymClass, athlete });

  await step('another coach places a hold, records an injury and records a medical restriction', async () => {
    const other = await walk.signIn(otherCoach);
    await placesHold(other, held.name, explanation, 'A note from the doctor.');
    await recordsInjury(other, injured.name, 'Made-up note: rolled the knee in drills.');
    await recordsRestriction(other, limited.name);
  });

  const page = await walk.signIn(coach);

  await step('the Clearance Board shows the hold with no tap, and only on the held athlete', async () => {
    // A coach reaches every athlete of their own gym (OD-2026-10-11-007), so another coach's athlete is listed on purpose.
    await page.goto('/coach/sports-medicine');
    await expect(page.getByText(held.name).first()).toBeVisible();
    await expect(page.getByText(explanation)).toHaveCount(1);
    await walk.shot(page, 'clearance board');
    await page.getByRole('searchbox', { name: /find an athlete/i }).fill(clear.name);
    await expect(page.getByRole('button', { name: /place a training hold/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /lift this hold/i })).toHaveCount(0);
  });

  await step('Athlete Safety shows the injury and the restriction on the right athletes, and nothing for the clear one', async () => {
    await page.goto('/coach/athlete-safety');
    const picker = page.getByRole('combobox', { name: /^athlete$/i });
    await picker.selectOption({ label: injured.name });
    const injuries = page.getByRole('region', { name: /^injuries$/i });
    await expect(injuries.getByText(/knee/i).first()).toBeVisible();
    await walk.shot(page, 'athlete safety injured');
    const restrictions = page.getByRole('region', { name: /^medical restrictions$/i });
    await picker.selectOption({ label: limited.name });
    await expect(restrictions.getByRole('list', { name: /on file/i }).getByRole('listitem')).toHaveCount(1);
    await picker.selectOption({ label: clear.name });
    await expect(injuries.getByText(/no injur/i)).toBeVisible();
    await expect(injuries.getByText(/knee/i)).toHaveCount(0);
    await expect(restrictions.getByText(/no medical restriction/i)).toBeVisible();
  });

  await step('the class screen tags the held and the restricted athlete before anyone is marked here', async () => {
    await page.goto('/coach/class');
    await page.getByRole('radio', { name: new RegExp(gymClass.title, 'i') }).check();
    await aMoment(page);
    await page.getByRole('button', { name: /^start$/i }).click();
    await page.getByRole('textbox', { name: /find an athlete/i }).fill(held.name);
    const row = page.getByRole('list', { name: /athletes of this gym/i }).getByRole('listitem').filter({ hasText: held.name });
    await expect(row.getByText(/hold/i).first()).toBeVisible();
    await walk.shot(page, 'class screen hold tag');
    await page.getByRole('textbox', { name: /find an athlete/i }).fill(limited.name);
    const kept = page.getByRole('list', { name: /athletes of this gym/i }).getByRole('listitem').filter({ hasText: limited.name });
    await expect(kept.getByRole('group', { name: /no sparring|restrict/i })).toBeVisible();
    await page.getByRole('textbox', { name: /find an athlete/i }).fill(injured.name);
    const hurt = page.getByRole('list', { name: /athletes of this gym/i }).getByRole('listitem').filter({ hasText: injured.name });
    await expect(hurt.getByRole('button')).toBeVisible();
    if (!/injur|hurt|knee/i.test(await hurt.innerText())) walk.note('on the class screen an athlete with a recorded injury and no hold carries no mark');
  });

  await step('the saved records', async () => {
    const holds = await sql('select athlete_id, status, scope from pilot.training_holds where athlete_id = any($1)', [[held.athleteId, injured.athleteId, clear.athleteId]]);
    expect(holds).toEqual([{ athlete_id: held.athleteId, status: 'active', scope: 'all_training' }]);
    const injuries = await sql('select athlete_id, body_area from pilot.athlete_injuries where athlete_id = any($1)', [[held.athleteId, injured.athleteId, clear.athleteId]]);
    expect(injuries).toEqual([{ athlete_id: injured.athleteId, body_area: 'knee' }]);
  });

  await step('the coach home shows who is held or hurt before any tap', async () => {
    walk.note('the coach home says itself "Holds and restrictions are not on this board yet" and links to Athlete Safety: a choice in the code (CoachHomeBoard.tsx), against the job text, which names the coach home');
    await page.goto('/coach/environment/intake-router');
    await expect(page.getByText(gymClass.title).first()).toBeVisible();
    await expect(page.getByText(/loading/i)).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    await walk.shot(page, 'coach home');
    // Each athlete's own tag under "Who's here" carries the name; the warning has to be on it.
    const tag = (name: string) => page.getByRole('region', { name: /who.s here/i }).getByText(name).locator('..');
    if (!/injur|hurt|knee/i.test(await tag(injured.name).innerText())) walk.note('on the coach home too, an athlete with a recorded injury and no hold carries no mark');
    await expect(tag(held.name), 'the held athlete').toContainText(/hold|paused/i, { timeout: 10_000 });
    await expect(tag(limited.name), 'the athlete with a medical restriction').toContainText(/no sparring|restrict/i, { timeout: 10_000 });
  });
});

job('CO4', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach, first: 'Limit Lee' });
  const page = await walk.signIn(coach);
  const explanation = `No training for ${athlete.name} until the doctor says so.`;
  const holds = () => sql('select status, scope, athlete_explanation from pilot.training_holds where athlete_id = $1', [athlete.athleteId]);
  const find = () => page.getByRole('searchbox', { name: /find an athlete/i });
  const capRow = () => page.getByRole('listitem').filter({ hasText: athlete.name }).filter({ has: page.getByRole('button', { name: /sparring cap/i }) });

  await step('place a training hold', async () => {
    await placesHold(page, athlete.name, explanation, 'A note from the doctor.');
    await page.reload();
    await find().fill(athlete.name);
    await expect(page.getByText(explanation)).toBeVisible();
    expect(await holds()).toEqual([{ status: 'active', scope: 'all_training', athlete_explanation: explanation }]);
  });

  await step('lift the hold', async () => {
    await aMoment(page); // the two-press button ignores a tap made the instant it appears
    await page.getByRole('button', { name: /lift this hold/i }).click();
    await aMoment(page);
    await page.getByRole('button', { name: /press again/i }).click();
    await expect(page.getByRole('button', { name: /place a training hold/i })).toBeVisible();
    await page.reload();
    await find().fill(athlete.name);
    await expect(page.getByRole('button', { name: /place a training hold/i })).toBeVisible();
    await expect(page.getByText(explanation, { exact: true })).toHaveCount(0);
    expect((await holds())[0].status).toBe('lifted');
  });

  await step('record an injury', async () => {
    await recordsInjury(page, athlete.name, 'Made-up note: rolled the knee in drills.');
    await page.reload();
    await page.getByRole('combobox', { name: /^athlete$/i }).selectOption({ label: athlete.name });
    await expect(page.getByRole('region', { name: /^injuries$/i }).getByText(/knee/i).first()).toBeVisible();
    expect(await sql('select body_area, recorded_by_account_id as by from pilot.athlete_injuries where athlete_id = $1', [athlete.athleteId]))
      .toEqual([{ body_area: 'knee', by: coach.accountId }]);
  });

  await step('record a medical restriction', async () => {
    await recordsRestriction(page, athlete.name);
    await page.reload();
    await page.getByRole('combobox', { name: /^athlete$/i }).selectOption({ label: athlete.name });
    await expect(page.getByRole('region', { name: /^medical restrictions$/i }).getByRole('list', { name: /on file/i }).getByRole('listitem')).toHaveCount(1);
    expect(await sql("select to_char(minimum_end_date, 'YYYY-MM-DD') as until from pilot.medical_restrictions where athlete_id = $1", [athlete.athleteId]))
      .toEqual([{ until: gymDay(30) }]);
  });

  await step('set a sparring limit', async () => {
    await page.goto('/coach/sparring-exposure');
    await find().fill(athlete.name);
    await capRow().getByRole('button', { name: /^sparring cap$/i }).click();
    await capRow().getByRole('combobox', { name: /highest contact stage/i }).selectOption('light_technical');
    await capRow().getByRole('textbox', { name: /sessions/i }).or(capRow().getByRole('spinbutton', { name: /sessions/i })).fill('1');
    await aMoment(page);
    const saved = page.waitForResponse((r) => r.url().includes('athlete-contact-caps') && r.request().method() === 'POST');
    await capRow().getByRole('button', { name: /save cap/i }).click();
    expect((await saved).status()).toBe(200);
  });

  await step('the limit is still there after a reload', async () => {
    await page.reload();
    await find().fill(athlete.name);
    await capRow().getByRole('button', { name: /^sparring cap$/i }).click();
    await expect(capRow().getByRole('combobox', { name: /highest contact stage/i })).toHaveValue('light_technical');
    await expect(capRow().getByText(/set by/i)).toBeVisible();
    await walk.shot(page, 'sparring cap');
    const rows = await sql(
      `select table_name from information_schema.columns where table_schema = 'pilot' and column_name = 'highest_allowed_stage'`,
    );
    const table = String(rows[0].table_name);
    expect(await sql(`select highest_allowed_stage as stage, max_hard_open_sessions_per_7_days as hard from pilot.${table} where athlete_id = $1`, [athlete.athleteId]))
      .toEqual([{ stage: 'light_technical', hard: 1 }]);
  });
});

job('CO5', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach, first: 'Card Cory' });
  const drill = await makeDrill();
  const page = await walk.signIn(coach);
  const completions = () => sql(
    `select c.verification_status as status, c.reps_completed as reps
       from pilot.assignment_completions c join pilot.drill_assignments a on a.assignment_id = c.assignment_id and a.organization_id = c.organization_id
      where a.athlete_id = $1`, [athlete.athleteId],
  );
  // This coach is new, so the only card on the page is this one.
  const onCard = () => page.getByRole('paragraph').filter({ hasText: athlete.name });

  await step('issue a card to the athlete', async () => {
    await page.goto('/coach/cards');
    await page.getByRole('combobox', { name: /^athlete$/i }).selectOption({ label: athlete.name });
    await page.getByRole('combobox', { name: /^drill$/i }).selectOption({ label: drill });
    await aMoment(page);
    await page.getByRole('button', { name: /^issue card$/i }).click();
    await expect(onCard().first()).toBeVisible();
    await walk.shot(page, 'card issued');
  });

  const phone = await walk.signIn(athlete);

  await step('the athlete sees the card and sends it back', async () => {
    await phone.goto('/athlete/progression-intelligence');
    await expect(phone.getByText(drill).first()).toBeVisible();
    await phone.getByRole('button', { name: /log completion/i }).click();
    await phone.getByLabel(/reps completed/i).fill('30');
    await phone.getByLabel(/^notes/i).fill('Made-up note: did it after class.');
    await aMoment(phone);
    await phone.getByRole('button', { name: /save log/i }).click();
    await expect.poll(completions).toEqual([{ status: 'pending', reps: 30 }]);
    await walk.shot(phone, 'athlete sent back');
  });

  await step('the coach sees what came back and verifies it', async () => {
    await page.reload();
    await expect(onCard().first()).toBeVisible();
    await expect(page.getByText(/made-up note: did it after class/i)).toBeVisible();
    await aMoment(page);
    await page.getByRole('button', { name: /^verify$/i }).click();
    await expect.poll(completions).toEqual([{ status: 'verified', reps: 30 }]);
  });

  await step('both screens show it verified after a reload', async () => {
    await page.reload();
    await expect(page.getByRole('button', { name: /^dispute$/i })).toBeVisible();
    await walk.shot(page, 'card verified');
    await phone.reload();
    await expect(phone.getByText(/verified/i).first()).toBeVisible();
    await walk.shot(phone, 'athlete sees verified');
  });
});

job('CO6', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach, minor: true, first: 'Message Mo' });
  const parent = await makeParent({ children: [athlete] });
  const question = `Made-up question about ${athlete.name}: is Saturday on?`;
  const answer = `Made-up answer for ${parent.name}: yes, Saturday is on.`;
  const note = `Made-up message for ${athlete.name}: bring your wraps.`;

  const family = await walk.signIn(parent);
  await step('the parent writes to the coach from the family page', async () => {
    await family.goto('/parent/dashboard?tab=messages');
    const write = family.getByRole('region', { name: /write to the coach/i });
    await write.getByRole('textbox', { name: /your message about/i }).fill(question);
    await aMoment(family);
    await write.getByRole('button', { name: /send to the coach/i }).click();
    await expect(write.getByRole('textbox', { name: /your message about/i })).toHaveValue('');
  });

  const page = await walk.signIn(coach);
  await step('the coach opens the athlete and reads the family message', async () => {
    await page.goto('/coach/decision-loop');
    await page.getByRole('combobox', { name: /^athlete$/i }).selectOption({ label: athlete.name });
    await expect(page.getByRole('list', { name: /messages from the family/i }).getByText(question)).toBeVisible();
  });

  await step('the coach answers the family', async () => {
    await page.getByRole('textbox', { name: /reply to/i }).fill(answer);
    await aMoment(page);
    await page.getByRole('button', { name: /send reply/i }).click();
    await expect(page.getByRole('textbox', { name: /reply to/i })).toHaveValue('');
    await expect(page.getByRole('list', { name: /messages from the family/i }).getByText(answer)).toBeVisible();
  });

  await step('the coach messages the athlete', async () => {
    await page.getByRole('textbox', { name: /message to the athlete/i }).fill(note);
    await aMoment(page);
    await page.getByRole('button', { name: /send to athlete/i }).click();
    await expect(page.getByText(/sent\. it is on the athlete/i)).toBeVisible();
    await page.reload();
    await page.getByRole('combobox', { name: /^athlete$/i }).selectOption({ label: athlete.name });
    await expect(page.getByRole('list', { name: /sent to this athlete/i }).getByText(note)).toBeVisible();
    await walk.shot(page, 'coach after messages');
  });

  await step('the parent reads the answer', async () => {
    await family.reload();
    await expect(family.getByText(answer).first()).toBeVisible();
    await walk.shot(family, 'parent reads answer');
  });

  await step('the athlete reads the message', async () => {
    const phone = await walk.signIn(athlete);
    await phone.goto('/athlete/dashboard?tab=my-dashboard');
    await expect(phone.getByRole('region', { name: /from your coach/i }).getByText(note)).toBeVisible();
    await expect(phone.getByText(answer)).toHaveCount(0);
    await walk.shot(phone, 'athlete reads message');
  });

  await step('the question, the answer and the message are saved', async () => {
    expect(await sql('select author_account_id as by, post_text as text from pilot.family_thread_posts where athlete_id = $1 order by created_at', [athlete.athleteId]))
      .toEqual([{ by: parent.accountId, text: question }, { by: coach.accountId, text: answer }]);
    expect(await sql('select note_text as text from pilot.coach_observations where athlete_id = $1', [athlete.athleteId])).toEqual([{ text: note }]);
  });
});

job('CO7', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach, first: 'Plan Parker' });
  const template = await makeWorkoutTemplate();
  const page = await walk.signIn(coach);
  const intent = `Made-up intent changed by ${coach.name}`;
  const planName = `Walk plan ${coach.name}`;
  const devTitle = `Walk block for ${athlete.name}`;
  const openTemplate = async () => {
    await page.goto('/coach/workout-templates');
    await page.getByRole('textbox', { name: /find a template/i }).or(page.getByRole('searchbox', { name: /find a template/i })).fill(template.name);
    await page.getByRole('button', { name: /open template/i }).click();
  };

  await step('change a workout template and save it', async () => {
    await openTemplate();
    await page.getByRole('button', { name: `Edit: ${template.name}` }).click();
    await page.getByRole('textbox', { name: /^intent$/i }).fill(intent);
    await aMoment(page);
    await page.getByRole('button', { name: /^save$/i }).click();
    await expect(page.getByRole('textbox', { name: /^intent$/i })).toHaveCount(0);
    await openTemplate();
    await expect(page.getByText(intent).first()).toBeVisible();
    expect(await sql('select count(*)::int as n from pilot.workout_templates where name = $1 and intent = $2', [template.name, intent])).toEqual([{ n: 1 }]);
  });

  await step('make a session plan from the template', async () => {
    await aMoment(page);
    await page.getByRole('button', { name: /make a session plan/i }).click();
    await expect(page.getByText(/made the session plan/i)).toBeVisible();
  });

  await step('rename the session plan and save it', async () => {
    await page.goto('/coach/session-scripts');
    await page.getByRole('article').filter({ hasText: template.name }).getByRole('button', { name: /open plan/i }).click();
    await page.getByRole('button', { name: /edit minutes and titles/i }).click();
    const form = page.getByRole('form', { name: /edit plan/i }).or(page.getByRole('region', { name: /edit plan/i }));
    await form.getByRole('textbox', { name: /plan name/i }).fill(planName);
    await aMoment(page);
    await form.getByRole('button', { name: /save plan/i }).click();
    await expect(form).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: planName })).toBeVisible();
    await walk.shot(page, 'session plan');
    expect(await sql('select count(*)::int as n from pilot.session_scripts where name = $1', [planName])).toEqual([{ n: 1 }]);
  });

  await step('write a development plan for the athlete', async () => {
    await page.goto('/coach/development-blocks');
    await page.getByRole('combobox', { name: /which athlete/i }).selectOption({ label: athlete.name });
    await page.getByRole('textbox', { name: /^title$/i }).fill(devTitle);
    await page.getByRole('textbox', { name: /training emphasis/i }).fill('Made-up emphasis: footwork.');
    await page.getByLabel(/^starts on$/i).fill(gymDay());
    await page.getByLabel(/^ends on$/i).fill(gymDay(28));
    await aMoment(page);
    await page.getByRole('button', { name: /^save plan$/i }).click();
    await expect.poll(async () => (await sql('select title from pilot.athlete_development_blocks where athlete_id = $1', [athlete.athleteId])).length).toBe(1);
    await page.reload();
    await page.getByRole('combobox', { name: /which athlete/i }).selectOption({ label: athlete.name });
    await expect(page.getByText(devTitle).first()).toBeVisible();
    await walk.shot(page, 'development plan');
  });

  walk.note('the template was added to the database: these screens start from one that exists; the office can bring templates in from a file at /admin/content-import, which was not walked');
});

job('CO8', async (walk) => {
  const coach = await makeCoach();
  const certificate = await makeClearanceType();
  const page = await walk.signIn(coach);
  const mine = () => sql('select status from pilot.person_clearances where person_account_id = $1', [coach.accountId]);

  await step('the coach tries to upload a certificate', async () => {
    await page.goto('/coach/credentials');
    const pdf = { name: 'made-up-certificate.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n') };
    await page.getByLabel(new RegExp('upload document', 'i')).and(page.locator(`[id$="${certificate.id}"]`)).setInputFiles(pdf);
    await aMoment(page);
    const answered = page.waitForResponse((r) => r.url().includes('/api/pilot/coach/credentials') && r.request().method() === 'POST');
    await page.getByRole('listitem').or(page.getByRole('article')).filter({ hasText: certificate.name }).getByRole('button', { name: /^upload document$/i }).click();
    const status = (await answered).status();
    await aMoment(page);
    await walk.shot(page, 'coach after upload');
    // 503 is "no file storage"; any other refusal is a fault of the upload itself.
    if (status >= 400) {
      expect(status).toBe(503);
      await expect(page.getByText(/uploaded\. an administrator/i)).toHaveCount(0);
      expect(await mine(), 'a refused upload leaves no record').toEqual([]);
    }
  });

  await step('with an upload on record, the office sees it and verifies it', async () => {
    // Background: the row a stored upload writes. The offline copy has no file storage to write it through the screen.
    await sql(
      `insert into pilot.person_clearances (organization_id, clearance_id, person_account_id, clearance_type_id, status, document_ref)
       values ($1, gen_random_uuid(), $2, $3, 'submitted', $4) on conflict do nothing`,
      [ORG, coach.accountId, certificate.id, `${ORG}/${coach.accountId}/${certificate.id}/made-up.pdf`],
    );
    const office = await walk.signIn(await makeAdmin(), DESK);
    await office.goto('/admin/credentials');
    const row = office.getByRole('listitem').or(office.getByRole('article')).filter({ hasText: certificate.name }).filter({ has: office.getByRole('button', { name: /^verify$/i }) }).last();
    await row.getByLabel(/issued on/i).fill(gymDay(-30));
    await row.getByLabel(/expires on/i).fill(gymDay(335));
    await aMoment(office);
    await row.getByRole('button', { name: /^verify$/i }).click();
    await expect.poll(mine).toEqual([{ status: 'current' }]);
    await walk.shot(office, 'office verified');
  });

  await step('the coach sees the certificate as current after a reload', async () => {
    await page.reload();
    const row = page.getByRole('listitem').or(page.getByRole('article')).filter({ hasText: certificate.name });
    await expect(row.getByText(/current|verified/i).first()).toBeVisible();
    await walk.shot(page, 'coach verified');
  });

  walk.cannotTestHere('The offline copy has no file storage, so no certificate file could be stored or opened.', 'upload a certificate from a coach tablet on the real site, open it from the office screen, then verify it.');
});
