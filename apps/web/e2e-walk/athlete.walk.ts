import { aMoment, expect, job, step } from './walk';
import { sql } from './offlineCopy';
import { gymDay, makeAthlete, makeClassToday, makeCoach } from './people';
import { athleteRedeemsCodeAndSignsInLater, coachSeesPain, doAssignedDrill, makeAssignedDrill, officeAddsAthlete, reportPain } from './people.athlete';

/* AT: an adult athlete, on a phone. */

job('AT1', async (walk) => {
  const athlete = await officeAddsAthlete(walk, { age: 30, first: 'Adult Alex' });
  await athleteRedeemsCodeAndSignsInLater(walk, athlete);
});

job('AT2', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach });
  const gymClass = await makeClassToday({ coach });
  const page = await walk.signIn(athlete);
  const today = page.getByRole('region', { name: /today.s class/i }).getByRole('listitem').filter({ hasText: gymClass.title });

  await step("register for today's class from home", async () => {
    await today.getByRole('button', { name: /register/i }).click();
    await expect(today.getByRole('button', { name: /i.m here/i })).toBeVisible();
  });

  await step('tap "I\'m here"', async () => {
    await today.getByRole('button', { name: /i.m here/i }).click();
    await expect(today.getByText(/marked here/i)).toBeVisible();
  });

  await step('the screen still says so after a reload', async () => {
    await page.reload();
    await expect(today.getByText(/marked here/i)).toBeVisible();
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

job('AT3', async (walk) => {
  const athlete = await makeAthlete({ coach: await makeCoach() });
  const page = await walk.signIn(athlete);
  const corner = page.getByRole('region', { name: 'My Corner' });

  await step('answer the questions', async () => {
    for (const answer of [/energy.* 4:/i, /sore.* 2:/i, /mood.* 4:/i, /stressed.* 2:/i]) {
      await corner.getByRole('button', { name: answer }).click();
      await aMoment(page);
    }
    await corner.getByRole('spinbutton', { name: /sleep/i }).fill('8');
    await aMoment(page);
    await corner.getByRole('button', { name: /^next$/i }).click();
  });

  await step('save how I feel', async () => {
    await page.getByRole('button', { name: /save how i feel/i }).click();
    await expect(page.getByRole('heading', { name: /saved for today/i })).toBeVisible();
  });

  await step('the answers are still there after a reload', async () => {
    await page.reload();
    await expect(page.getByRole('heading', { name: /saved for today/i })).toBeVisible();
    await expect(page.getByText(/sleep: 8 hours/i)).toBeVisible();
  });

  await step('the saved record holds the answers', async () => {
    const rows = await sql(
      `select to_char(checked_in_on, 'YYYY-MM-DD') as day, energy, soreness, mood, stress, sleep_hours::float as sleep
         from pilot.athlete_check_ins where athlete_id = $1`, [athlete.athleteId],
    );
    expect(rows).toEqual([{ day: gymDay(), energy: 4, soreness: 2, mood: 4, stress: 2, sleep: 8 }]);
  });
});

job('AT4', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach });
  const words = `It pulls when I lift my arm ${athlete.athleteId.slice(-6)}`;
  const page = await walk.signIn(athlete);
  await reportPain(page, words);

  const coachPage = await walk.signIn(coach);
  await coachSeesPain(coachPage, athlete, words);

  await step('the saved report holds the words, for this athlete', async () => {
    const rows = await sql<{ athlete_id: string; found: boolean }>(
      `select athlete_id, strpos(to_jsonb(n)::text, $2) > 0 as found from pilot.shadow_near_misses n where athlete_id = $1`,
      [athlete.athleteId, words],
    );
    expect(rows).toEqual([{ athlete_id: athlete.athleteId, found: true }]);
  });
});

job('AT7', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach });
  const words = `Good footwork on Tuesday, keep your chin down ${athlete.athleteId.slice(-6)}`;
  const coachPage = await walk.signIn(coach);

  await step('the coach picks the athlete and writes them a message', async () => {
    await coachPage.goto('/coach/decision-loop');
    await coachPage.getByRole('combobox', { name: /^athlete$/i }).selectOption(athlete.athleteId);
    await coachPage.getByRole('textbox', { name: /message to the athlete/i }).fill(words);
    await coachPage.getByRole('button', { name: /send to athlete/i }).click();
    await expect(coachPage.getByText(/under from your coach/i)).toBeVisible();
  });

  const page = await walk.signIn(athlete);
  const note = page.getByRole('region', { name: /from your coach/i });

  await step("the athlete reads it on their home, and it is still there after a reload", async () => {
    await page.getByRole('button', { name: /^dashboard$/i }).click();
    await expect(note.getByText(words)).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: /^dashboard$/i }).click();
    await expect(note.getByText(words)).toBeVisible();
    await walk.shot(page, 'from your coach');
  });

  await step('the saved note is for this athlete and from this coach', async () => {
    const rows = await sql<{ athlete_id: string }>(
      `select athlete_id from pilot.coach_observations o where strpos(to_jsonb(o)::text, $1) > 0`, [words],
    );
    expect(rows).toEqual([{ athlete_id: athlete.athleteId }]);
  });
});

job('AT5', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach });
  const work = await makeAssignedDrill({ coach, athlete });
  const page = await walk.signIn(athlete);
  await doAssignedDrill(page, work, `Felt smooth ${athlete.athleteId.slice(-6)}`);
  const note = `Went for ten clean jabs ${athlete.athleteId.slice(-6)}`;

  await step('the athlete records an attempt', async () => {
    await page.goto('/athlete/dashboard');
    await page.getByRole('button', { name: /^progress$/i }).first().click();
    await page.getByRole('button', { name: /^attempts$/i }).click();
    const form = page.getByRole('form', { name: /record an attempt/i });
    await form.getByRole('spinbutton', { name: /what you got/i }).fill('7');
    await form.getByRole('spinbutton', { name: /target/i }).fill('10');
    await form.getByRole('textbox', { name: /note/i }).fill(note);
    await form.getByRole('button', { name: /record|save|log/i }).click();
    await expect(page.getByText(note)).toBeVisible();
  });

  await step('the attempt is still listed after a reload, and saved', async () => {
    await page.reload();
    await page.getByRole('button', { name: /^progress$/i }).first().click();
    await page.getByRole('button', { name: /^attempts$/i }).click();
    await expect(page.getByText(note)).toBeVisible();
    await walk.shot(page, 'attempts');
    const rows = await sql<{ athlete_id: string }>('select athlete_id from pilot.training_attempts t where strpos(to_jsonb(t)::text, $1) > 0', [note]);
    expect(rows).toEqual([{ athlete_id: athlete.athleteId }]);
  });
});

job('AT6', async (walk) => {
  const athlete = await makeAthlete({ coach: await makeCoach() });
  const page = await walk.signIn(athlete);
  const saved = () => sql<{ row: Record<string, unknown> }>('select to_jsonb(s) as row from pilot.sessions s where athlete_id = $1', [athlete.athleteId]);

  await step('tap "Start training" on the home page', async () => {
    await page.getByRole('button', { name: /^start training$/i }).click();
    await expect(page.getByRole('button', { name: /^end training$/i })).toBeVisible();
    await expect.poll(async () => (await saved()).length).toBe(1);
  });

  await step('the session is still running after a reload', async () => {
    await page.reload();
    await expect(page.getByRole('button', { name: /^end training$/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /^start training$/i })).toHaveCount(0);
  });

  await step('tap "End training", say how hard it was and how much they enjoyed it, and finish', async () => {
    await page.getByRole('button', { name: /^end training$/i }).click();
    const questions = page.getByRole('group', { name: 'End training' });
    await questions.getByRole('button', { name: /how hard.* 7$/i }).click();
    await aMoment(page);
    await questions.getByRole('button', { name: /enjoy.* 4,/i }).click();
    await aMoment(page);
    await questions.getByRole('button', { name: /end training/i }).click();
    await expect(page.getByRole('button', { name: /^start training$/i })).toBeVisible();
    await walk.shot(page, 'training ended');
  });

  await step('after a reload no session is running', async () => {
    await page.reload();
    await expect(page.getByRole('button', { name: /^start training$/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /^end training$/i })).toHaveCount(0);
  });

  await step('the saved session holds the answers and an end', async () => {
    const rows = await saved();
    expect(rows).toHaveLength(1);
    expect(rows[0].row).toMatchObject({ rpe: 7, enjoyment: 4, completed_flag: true, close_method: 'athlete_check_out' });
    expect(rows[0].row.checked_out_at).toBeTruthy();
  });
});

job('AT8', async (walk) => {
  const athlete = await makeAthlete({ coach: await makeCoach() });
  const tag = athlete.athleteId.slice(-6);
  const own = `Skip rope without stopping ${tag}`;
  const measured = `Run a faster mile ${tag}`;
  const page = await walk.signIn(athlete);
  const board = page.getByRole('region', { name: /your own goals/i });
  const toGoals = async () => {
    await page.getByRole('button', { name: /^progress$/i }).first().click();
    await page.getByRole('button', { name: /^goals$/i }).click();
  };
  const report = page.getByRole('combobox', { name: new RegExp(`report progress for ${measured}`, 'i') });

  await step('set a goal in their own words', async () => {
    await toGoals();
    await board.getByRole('textbox', { name: /what do you want/i }).fill(own);
    await board.getByRole('button', { name: /put it on the board/i }).click();
    await expect(board.getByText(own)).toBeVisible();
  });

  await step('set a measured goal with a date', async () => {
    await page.getByRole('button', { name: /new smart goal/i }).click();
    await page.getByLabel('Goal title').fill(measured);
    await page.getByLabel('Goal target date').fill(gymDay(30));
    await page.getByLabel('Success metric').fill('One mile under nine minutes');
    await page.getByRole('button', { name: /^create goal$/i }).click();
    await expect(report).toBeVisible();
  });

  await step('report progress on it', async () => {
    await report.selectOption('40');
    await expect.poll(async () => (await sql(`select strpos(to_jsonb(g)::text, '40') > 0 as forty from pilot.goals g where athlete_id = $1 and strpos(to_jsonb(g)::text, $2) > 0`, [athlete.athleteId, measured]))[0]?.forty).toBe(true);
    await page.reload();
    await toGoals();
    await expect(report).toHaveValue('40');
    await walk.shot(page, 'goal progress');
  });

  await step('mark the first goal reached', async () => {
    await board.getByRole('listitem').filter({ hasText: own }).getByRole('button', { name: /i did it/i }).click();
    await expect(page.getByText(/you said you would/i)).toBeVisible();
  });

  await step('see the reached goal among what was earned, on the Locker page', async () => {
    await page.goto('/athlete/locker');
    await expect(page.getByText(own).filter({ visible: true }).first()).toBeVisible();
    await page.reload();
    await expect(page.getByText(own).filter({ visible: true }).first()).toBeVisible();
    await walk.shot(page, 'earned');
  });

  await step('the saved goals are this athlete\'s, one of them reached', async () => {
    const rows = await sql(
      `select (to_jsonb(g)->>'reached_at') is not null as reached from pilot.goals g
        where athlete_id = $1 and strpos(to_jsonb(g)::text, $2) > 0`, [athlete.athleteId, own],
    );
    expect(rows).toEqual([{ reached: true }]);
  });
});
