import { aMoment, expect, job, step } from './walk';
import { sql } from './offlineCopy';
import { makeAthlete, makeClassToday, makeCoach, makeParent } from './people';
import { athleteRedeemsCodeAndSignsInLater, checkInWithNote, coachSeesPain, doAssignedDrill, logsSparring, makeAssignedDrill, officeAddsAthlete, reportPain } from './people.athlete';
import { recordsRestriction } from './people.coach';
import { makeChildRecords, parentTabs } from './people.office';
import { savedCheckInWords, savedPainReportWords } from './readBack';

/* MI: an athlete under 18, on a phone. */

job('MI1', async (walk) => {
  const athlete = await officeAddsAthlete(walk, { age: 14, first: 'Young Yara' });
  await athleteRedeemsCodeAndSignsInLater(walk, athlete);
});

/* Every screen a parent has. */
const PARENT_SCREENS = [
  '/parent/dashboard', '/parent/safety', '/parent/progression-visibility', '/parent/locker', '/parent/development-blocks',
  '/parent/mental-skills', '/parent/video', '/parent/consent', '/schedule',
];

job('MI3', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach, minor: true });
  const parent = await makeParent({ children: [athlete] });
  const tabs = parentTabs(athlete, await makeChildRecords({ child: athlete, coach, parent, word: 'amber' }));
  const tag = athlete.athleteId.slice(-6);
  const checkInWords = `I argued with a friend at school ${tag}`;
  const painWords = `It hurts when I raise my arm ${tag}`;

  const page = await walk.signIn(athlete);
  await checkInWithNote(page, checkInWords);
  await reportPain(page, painWords);

  const coachPage = await walk.signIn(coach);
  await coachSeesPain(coachPage, athlete, painWords);
  await step("the coach opens the athlete and sees today's check-in and the note", async () => {
    // The tile at the top brings the roster row into view; the row is what opens the athlete.
    await coachPage.getByRole('button', { name: new RegExp(`^${athlete.name},`) }).click();
    await coachPage.getByRole('button', { name: new RegExp(`${athlete.name}(?!,)`) }).click();
    await expect(coachPage.getByText(checkInWords)).toBeVisible();
    await walk.shot(coachPage, 'coach reads check-in');
  });

  await step("the saved records hold both of the athlete's notes", async () => {
    expect(await savedCheckInWords(athlete.athleteId)).toEqual([checkInWords]);
    expect(await savedPainReportWords(athlete.athleteId)).toEqual([painWords]);
  });

  const family = await walk.signIn(parent);
  /* Everything the server sends the parent's window is read as well as what is drawn. Nothing is changed. */
  const sent: Promise<string>[] = [];
  family.on('response', (response) => {
    // 204, 304 and a redirect carry nothing to read.
    if (!['document', 'fetch', 'xhr'].includes(response.request().resourceType()) || response.status() === 204 || (response.status() >= 300 && response.status() < 400)) return;
    /* The browser drops some answers when the page moves on, before they can be read here. Such a question is asked
       again, as the same parent, if it only reads; one that cannot be read then either fails the job. */
    sent.push(response.text().catch(async () => {
      const question = response.request();
      const onlyReads = question.method() === 'GET' || new URL(question.url()).pathname === '/api/pilot/auth/session';
      expect(onlyReads, `the answer to ${question.method()} ${question.url()} could not be read`).toBe(true);
      const again = await family.request.fetch(question);
      expect(again.status(), `${question.url()}, asked again`).toBe(response.status());
      return again.text();
    }));
  });
  const drawn: string[] = [];
  const read = async () => {
    await walk.answered(family);
    drawn.push(await family.locator('body').innerText());
  };

  await step('the parent opens every parent screen', async () => {
    await read(); // the page they land on; moving on too soon would drop its answers
    for (const screen of PARENT_SCREENS) {
      await family.goto(screen);
      await read();
      if (screen !== '/parent/dashboard') continue;
      for (const [tab, texts] of Object.entries(tabs)) {
        await family.getByRole('button', { name: new RegExp(`^${tab}$`, 'i') }).and(family.locator('[aria-pressed]')).click();
        for (const text of texts) await expect(family.locator('body'), `the ${tab} tab`).toContainText(text);
        await read();
      }
    }
  });

  await step("the parent's screens are really about this child, and hold neither private note", async () => {
    const onScreen = drawn.join('\n');
    const fromServer = (await Promise.all(sent)).join('\n');
    expect(onScreen).toContain(athlete.name);
    expect(fromServer).toContain(athlete.athleteId);
    for (const words of [checkInWords, painWords]) {
      expect(onScreen, 'a private note on a parent screen').not.toContain(words);
      expect(fromServer, 'a private note sent to the parent').not.toContain(words);
    }
  });
});

job('MI4', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach, minor: true });
  const gymClass = await makeClassToday({ coach });
  const tag = athlete.athleteId.slice(-6);
  const why = `Your wrist needs to rest ${tag}`;
  const until = `A doctor note about your wrist ${tag}`;
  const staffOnly = `Staff only remark ${tag}`;

  const coachPage = await walk.signIn(coach);
  await step('the coach places a training hold on the Clearance Board', async () => {
    await coachPage.goto('/coach/sports-medicine');
    await coachPage.getByRole('textbox', { name: /find an athlete/i }).or(coachPage.getByRole('searchbox', { name: /find an athlete/i })).fill(athlete.name);
    await coachPage.getByRole('button', { name: /^place a training hold/i }).click();
    await coachPage.getByRole('textbox', { name: /what this athlete reads/i }).fill(why);
    await coachPage.getByRole('textbox', { name: /what lifts it/i }).fill(until);
    await coachPage.getByRole('textbox', { name: /staff note/i }).fill(staffOnly);
    await coachPage.getByRole('button', { name: /^place hold$/i }).click();
    await expect.poll(async () => (await sql("select count(*)::int as n from pilot.training_holds where athlete_id = $1 and status = 'active'", [athlete.athleteId]))[0].n).toBe(1);
  });

  const page = await walk.signIn(athlete);
  await step('the athlete sees at home, before tapping anything, that training is paused and why', async () => {
    await expect(page.getByRole('heading', { name: /training is paused/i })).toBeVisible();
    await expect(page.getByText(why)).toBeVisible();
    await expect(page.getByText(until)).toBeVisible();
    await walk.shot(page, 'hold at home');
  });

  await step("registering for today's class from home is refused, and the athlete reads why", async () => {
    const today = page.getByRole('region', { name: /today.s class/i }).getByRole('listitem').filter({ hasText: gymClass.title });
    const [answer] = await Promise.all([
      page.waitForResponse((response) => response.url().includes('/api/pilot/scheduler') && response.request().method() === 'POST'),
      today.getByRole('button', { name: /register/i }).click(),
    ]);
    expect(answer.ok(), 'the server let a held athlete register').toBe(false);
    await expect(today.getByText(/hold|paused/i).first()).toBeVisible();
    await walk.shot(page, 'register refused at home');
  });

  await step('registering on the Schedule page is refused too, with the reason', async () => {
    await page.goto('/schedule');
    await page.getByText(gymClass.title).first().waitFor();
    const card = page.locator('[data-class-row]').filter({ hasText: gymClass.title });
    const [answer] = await Promise.all([
      page.waitForResponse((response) => response.url().includes('/api/pilot/scheduler') && response.request().method() === 'POST'),
      card.getByRole('button', { name: /^register/i }).click(),
    ]);
    expect(answer.ok(), 'the server let a held athlete register').toBe(false);
    await expect(page.getByText(why).first()).toBeVisible();
    await expect(page.getByText(until).first()).toBeVisible();
    await walk.shot(page, 'register refused on schedule');
  });

  await step("the staff note is nowhere on the athlete's screens, and no registration was saved", async () => {
    await expect(page.getByText(staffOnly)).toHaveCount(0);
    await page.goto('/athlete/dashboard');
    await expect(page.getByText(why)).toBeVisible();
    await expect(page.getByText(staffOnly)).toHaveCount(0);
    const rows = await sql('select status from pilot.scheduler_registrations where athlete_id = $1', [athlete.athleteId]);
    expect(rows).toEqual([]);
  });

  const limited = await makeAthlete({ coach, minor: true, first: 'Limited Lane' });
  await step('the coach records a medical restriction for another child', async () => {
    await recordsRestriction(coachPage, limited.name);
  });

  const theirs = await walk.signIn(limited);
  await step('that child sees at home, before tapping anything, that they may not spar, until when, and what they may do', async () => {
    await expect(theirs.getByRole('heading', { name: /medical restriction on file/i })).toBeVisible();
    await expect(theirs.getByText(/^no sparring until .*\d{4} has passed.* training below sparring is fine\.$/i)).toBeVisible();
    await expect(theirs.getByRole('heading', { name: /training is paused/i })).toHaveCount(0);
    await walk.shot(theirs, 'restriction at home');
  });

  await step('sparring that child logs is refused, and they read why', async () => {
    await theirs.getByRole('button', { name: /^start training$/i }).click();
    await expect(theirs.getByRole('button', { name: /^end training$/i })).toBeVisible();
    await logsSparring(theirs, /^light$/i, `Light rounds ${tag}`);
    await expect(theirs.getByText(/contact numbers were not saved: a usa boxing medical restriction is on file/i).first()).toBeVisible();
    await walk.shot(theirs, 'sparring refused');
    expect(await sql("select 1 from pilot.shadow_formula_observations where athlete_id = $1 and observation_kind = 'contact_rounds'", [limited.athleteId])).toEqual([]);
    walk.note('a medical restriction stops sparring, not the class, so Register was not tried for the child who has one');
  });
});

job('MI2', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach, minor: true });
  const parent = await makeParent({ children: [athlete] });
  const gymClass = await makeClassToday({ coach });

  const page = await walk.signIn(athlete);
  const today = page.getByRole('region', { name: /today.s class/i }).getByRole('listitem').filter({ hasText: gymClass.title });
  await step('the athlete registers from home and taps "I\'m here"', async () => {
    await today.getByRole('button', { name: /register/i }).click();
    await today.getByRole('button', { name: /i.m here/i }).click();
    await expect(today.getByText(/marked here/i)).toBeVisible();
    await page.reload();
    await expect(today.getByText(/marked here/i)).toBeVisible();
  });

  const about = new RegExp(`${athlete.name}.*${gymClass.title}`, 'i');

  const coachPage = await walk.signIn(coach);
  await step('the coach sees the athlete as here on the coach home', async () => {
    await coachPage.goto('/coach/dashboard');
    await expect(coachPage.getByRole('button', { name: new RegExp(`^${athlete.name}, here`, 'i') })).toBeVisible();
    await walk.shot(coachPage, 'coach home shows here');
  });

  await step('the coach sees the registration and the attendance on the Schedule page', async () => {
    await coachPage.goto('/schedule');
    const records = coachPage.getByRole('article').filter({ has: coachPage.getByRole('heading', { name: /registrations and attendance/i }) });
    await expect(records.getByText(about).first()).toBeVisible();
    await expect(records.getByText(new RegExp(`${athlete.name} at ${gymClass.title}`, 'i'))).toBeVisible();
  });

  const family = await walk.signIn(parent);
  await step('the parent sees on their own home that the child is in today and marked here', async () => {
    await family.getByRole('button', { name: /^attendance$/i }).first().click();
    await expect(family.getByText(gymClass.title).first()).toBeVisible();
    await expect(family.getByText(/^\W*present$/i).first()).toBeVisible();
    await walk.shot(family, 'parent attendance');
  });

  await step('the parent sees the registration and the attendance on the Schedule page', async () => {
    await family.goto('/schedule');
    const records = family.getByRole('article').filter({ has: family.getByRole('heading', { name: /records/i }) });
    await expect(records.getByText(new RegExp(`${athlete.name} at ${gymClass.title}`, 'i'))).toBeVisible();
    await walk.shot(family, 'parent schedule');
  });

  await step('the saved records hold the registration and the attendance', async () => {
    const rows = await sql(
      `select r.status as registration, a.status as attendance
         from pilot.scheduler_registrations r
         join pilot.scheduler_attendance a on a.organization_id = r.organization_id and a.class_id = r.class_id and a.athlete_id = r.athlete_id
        where r.class_id = $1 and r.athlete_id = $2`, [gymClass.classId, athlete.athleteId],
    );
    expect(rows).toEqual([{ registration: 'registered', attendance: 'present' }]);
  });
});

job('MI6', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach, minor: true });
  const first = await makeAssignedDrill({ coach, athlete });
  const second = await makeAssignedDrill({ coach, athlete });
  const page = await walk.signIn(athlete);

  await doAssignedDrill(page, first, `First one done ${athlete.athleteId.slice(-6)}`);
  await doAssignedDrill(page, second, `Second one done ${athlete.athleteId.slice(-6)}`, { saidHowIFeel: true });
});

job('MI5', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach, minor: true });
  const tag = athlete.athleteId.slice(-6);

  const coachPage = await walk.signIn(coach);
  await step("the coach sets the athlete's sparring limit: light technical contact at most", async () => {
    await coachPage.goto('/coach/sparring-exposure');
    await coachPage.getByRole('combobox', { name: /which athlete/i }).selectOption(athlete.athleteId);
    await coachPage.getByRole('combobox', { name: /highest contact stage/i }).selectOption('light_technical');
    await coachPage.getByRole('button', { name: /^save cap$/i }).click();
    await expect.poll(async () => sql('select highest_allowed_stage from pilot.athlete_contact_caps where athlete_id = $1', [athlete.athleteId]))
      .toEqual([{ highest_allowed_stage: 'light_technical' }]);
  });

  const page = await walk.signIn(athlete);

  await step('the athlete starts training', async () => {
    await page.getByRole('button', { name: /^start training$/i }).click();
    await expect(page.getByRole('button', { name: /^end training$/i })).toBeVisible();
  });

  await step('the athlete logs the sparring, inside the limit', async () => {
    await logsSparring(page, /^light$/i, `Light rounds ${tag}`);
    await expect(page.getByText(/^saved( to your training record)?\./i).first()).toBeVisible();
    await walk.shot(page, 'sparring saved');
    const rows = await sql<{ n: number }>(
      'select count(*)::int as n from pilot.shadow_formula_observations o where strpos(to_jsonb(o)::text, $1) > 0', [athlete.athleteId],
    );
    expect(rows[0].n).toBeGreaterThan(0);
  });

  await step('the athlete ends training as "Sparring" and ticks how they feel', async () => {
    await page.goto('/athlete/dashboard');
    await page.getByRole('button', { name: /^end training$/i }).click();
    const questions = page.getByRole('group', { name: 'End training' });
    await questions.getByRole('button', { name: /what kind of session.* sparring$/i }).click();
    await aMoment(page);
    await questions.getByRole('button', { name: /end training/i }).click();
    await page.getByRole('button', { name: /after sparring.* headache$/i }).click();
    await page.getByRole('button', { name: /^send$/i }).click();
    await expect(page.getByText(/you said: headache/i)).toBeVisible();
    await expect(page.getByText(/tell your coach now/i)).toBeVisible();
    await expect(page.getByText(/have been sent this|has been sent this/i)).toBeVisible();
    await walk.shot(page, 'symptoms sent');
  });

  await step('the symptom report is saved, and the coach sees it', async () => {
    const rows = await sql('select context, symptoms from pilot.sparring_symptom_reports where athlete_id = $1', [athlete.athleteId]);
    expect(rows).toEqual([{ context: 'after_sparring', symptoms: ['headache'] }]);
    await coachPage.goto('/coach/dashboard');
    await expect(coachPage.getByText(new RegExp(`(${athlete.athleteId}|${athlete.name}).*headache`, 'i')).first()).toBeVisible();
    await walk.shot(coachPage, 'coach sees symptoms');
  });

  /* Who reads a cap: "the ruling says the cap is shown with the warning, not to whom, and an athlete's cap is staff only
     until the owner says otherwise. [...] the athlete's log says nothing of a cap" (issue #3013, comment 8302927704). */
  await step('the athlete logs heavy contact: it is saved, and their log says nothing of a cap', async () => {
    await logsSparring(page, /^heavy$/i, `Heavy rounds ${tag}`);
    await expect(page.getByText(/^saved( to your training record)?\./i).first()).toBeVisible();
    await walk.shot(page, 'heavy, the athlete');
    await expect(page.getByText(/\bcap\b|light technical/i)).toHaveCount(0);
  });

  await step('the coach allows no contact and logs contact for the athlete: it is saved, and the coach reads that it is over', async () => {
    await coachPage.goto('/coach/sparring-exposure');
    await coachPage.getByRole('combobox', { name: /which athlete/i }).selectOption(athlete.athleteId);
    await coachPage.getByRole('combobox', { name: /highest contact stage/i }).selectOption('none');
    await coachPage.getByRole('button', { name: /^save cap$/i }).click();
    await expect.poll(async () => sql("select 1 from pilot.athlete_contact_caps where athlete_id = $1 and highest_allowed_stage = 'none'", [athlete.athleteId])).toHaveLength(1);
    await coachPage.goto('/athlete/dashboard/sparring');
    await coachPage.getByLabel(/which athlete is this for/i).selectOption(athlete.athleteId);
    await coachPage.getByRole('radio', { name: /^light$/i }).check();
    await coachPage.getByRole('spinbutton', { name: /rounds they finished/i }).fill('2');
    await coachPage.getByRole('button', { name: /log this session/i }).click();
    await expect(coachPage.getByText(/^saved/i).first()).toBeVisible();
    await expect(coachPage.getByText(/over the coach-set cap/i)).toBeVisible();
    await walk.shot(coachPage, 'over the cap, the coach');
  });
});
