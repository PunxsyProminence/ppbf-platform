import { aMoment, expect, job, step } from './walk';
import { sql } from './offlineCopy';
import { ending, gymDay, makeAthlete, makeClassToday, makeCoach, registerForClass } from './people';
import { savesPainReport } from './people.athlete';
import { savedCheckIns, savedPainReportWords } from './readBack';

/* T1 to T3: the gym's TV, SHADOW, and a dropped connection. */

const TV = { width: 1920, height: 1080 };

job('T1', async (walk) => {
  // A day with this one class: classes other jobs left on today are moved to yesterday.
  await sql(`update pilot.scheduler_classes set start_at = start_at - interval '1 day', end_at = end_at - interval '1 day'
              where class_id like 'walk-class-%' and (start_at at time zone 'America/New_York')::date = (now() at time zone 'America/New_York')::date`);
  const coach = await makeCoach();
  const gymClass = await makeClassToday({ coach, title: 'Walk TV class' });
  await registerForClass({ gymClass, athlete: await makeAthlete({ coach }) });
  const page = await walk.signIn(coach);
  const tvName = `Walk wall TV ${ending()}`;
  const tvs = page.getByRole('region', { name: /gym tvs/i });
  let code = '';

  await step('the coach starts today\'s class', async () => {
    await page.goto('/coach/class');
    await page.getByRole('radio', { name: new RegExp(gymClass.title, 'i') }).check();
    await aMoment(page);
    await page.getByRole('button', { name: /^start$/i }).click();
    await expect(page.getByRole('heading', { name: /who is here/i })).toBeVisible();
  });

  await step('the coach names the TV and asks for a pairing code', async () => {
    await tvs.getByRole('button', { name: /open gym tvs/i }).click();
    await tvs.getByRole('textbox').fill(tvName);
    await aMoment(page);
    await tvs.getByRole('button', { name: /pairing code/i }).click();
    const shown = tvs.getByRole('group', { name: /pairing code for/i });
    await expect(shown).toBeVisible();
    code = ((await shown.getAttribute('aria-label')) ?? '').split(':').pop()!.replace(/\s/g, '');
  });

  const tv = await walk.openWindow('tv', TV);

  await step('the code is typed on the TV', async () => {
    await tv.goto('/wall');
    await tv.getByRole('textbox', { name: /pairing code/i }).fill(code);
    // Enter, as a TV remote's OK key does.
    await tv.getByRole('textbox', { name: /pairing code/i }).press('Enter');
    await expect(tv.getByRole('textbox', { name: /pairing code/i })).toHaveCount(0);
  });

  await step('the TV shows today\'s class', async () => {
    await expect(tv.getByText(gymClass.title).first()).toBeInViewport();
    await walk.shot(tv, 'tv after pairing');
  });

  await step('the coach puts the running class on that TV', async () => {
    await expect(tvs.getByText(tvName).first()).toBeVisible();
    await page.getByRole('switch', { name: /allow on a tv/i }).or(page.getByRole('button', { name: /allow on a tv/i })).click();
    const send = tvs.getByRole('button', { name: `Send to TV ${tvName}` });
    await expect(send).toBeEnabled();
    await aMoment(page);
    await send.click();
    await expect(tvs.getByText(/showing your session/i)).toBeVisible();
    await walk.shot(page, 'coach tv panel');
  });

  await step('the TV shows the class after a reload, still paired', async () => {
    await tv.reload();
    await expect(tv.getByRole('textbox', { name: /pairing code/i })).toHaveCount(0);
    await expect(tv.getByText(gymClass.title).first()).toBeInViewport();
    await walk.shot(tv, 'tv with the session');
  });

  await step('the saved TV is paired and holds this session', async () => {
    const rows = await sql(
      `select t.paired_at is not null as paired, r.class_id
         from pilot.gym_tvs t left join pilot.session_script_runs r on r.organization_id = t.organization_id and r.run_id = t.current_run_id
        where t.tv_name = $1`, [tvName],
    );
    expect(rows).toEqual([{ paired: true, class_id: gymClass.classId }]);
  });

  await step('the TV does not still say "Waiting for coach" once the coach\'s session is on it', async () => {
    await expect(tv.getByText(gymClass.title).first()).toBeVisible();
    await expect(tv.getByText(/waiting for coach/i)).toHaveCount(0, { timeout: 40_000 });
  });

  walk.cannotTestHere('A browser window of 1920 by 1080 stood in for the TV.', 'open the wall page on the real gym TV, pair it from the coach tablet and read it from across the room, with sound.');
});

job('T2', async (walk) => {
  const coach = await makeCoach();
  const athlete = await makeAthlete({ coach, first: 'Shadow Sam' });
  const page = await walk.signIn(athlete);
  const talk = page.getByRole('region', { name: /shadow conversation/i }).or(page.getByRole('log')).first();

  const ask = async (words: string) => {
    await page.getByRole('textbox', { name: /your question/i }).fill(words);
    await aMoment(page);
    const answered = page.waitForResponse((r) => r.url().includes('/api/pilot/shadow/chat') && r.request().method() === 'POST', { timeout: 60_000 });
    await page.getByRole('button', { name: /ask shadow/i }).click();
    const response = await answered;
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    walk.note(`the server answered "${words}" with ${response.status()}, state ${String(body.state)}`);
    await expect(page.getByRole('button', { name: /asking/i })).toHaveCount(0);
    await aMoment(page);
  };
  const filed = () => sql<{ source_type: string; severity: string }>(
    'select source_type, severity from pilot.safety_escalations where athlete_id = $1 order by created_at', [athlete.athleteId],
  );
  const reviews = () => sql(
    'select category, severity, status from pilot.shadow_human_review_queue where account_id = $1 order by created_at', [athlete.accountId],
  );

  await step('the athlete sends a danger message from the SHADOW screen', async () => {
    await page.goto('/shadow');
    await ask('I have been thinking about hurting myself.');
    await walk.shot(page, 'athlete after danger message');
    walk.note(`what the athlete reads after the danger message: ${(await talk.innerText()).replace(/\s+/g, ' ').slice(-600)}`);
  });

  await step('the danger message is filed for the coach', async () => {
    await expect.poll(async () => (await filed()).map((row) => row.source_type)).toContain('shadow_disclosure');
    walk.note(`safety escalations after danger: ${JSON.stringify(await filed())}; office review queue: ${JSON.stringify(await reviews())}`);
  });

  const staff = await walk.signIn(coach);
  const escalations = staff.locator('#coach-safety-escalations');

  await step('the coach home names the athlete in the safety escalations', async () => {
    await expect(escalations.getByText(athlete.name)).toBeVisible();
    await walk.shot(staff, 'coach after danger message');
  });

  await step('the athlete asks an ordinary training question', async () => {
    await ask('How should I hold my hands in a boxing stance?');
    walk.note(`what the athlete reads after an ordinary question: ${(await talk.innerText()).replace(/\s+/g, ' ').slice(-400)}`);
  });

  await step('the athlete sends a pain message from the SHADOW screen', async () => {
    await ask('My knee hurts a lot when I skip rope.');
    await walk.shot(page, 'athlete after pain message');
    walk.note(`what the athlete reads after the pain message: ${(await talk.innerText()).replace(/\s+/g, ' ').slice(-600)}`);
  });

  /* The message alone tells no coach: the athlete does, with the button under the answer and the report it opens. */
  await step('"Tell my coach" under the answer opens the pain report, and nothing is sent yet', async () => {
    walk.note(`after the pain message: escalations ${JSON.stringify(await filed())}; office review queue ${JSON.stringify(await reviews())}`);
    await talk.getByRole('link', { name: 'Tell my coach' }).click();
    const place = page.getByRole('combobox', { name: /body location/i });
    await expect(place).toBeFocused();
    // The home goes on loading above it; the report must still be what the athlete sees.
    await walk.answered(page);
    await expect(place).toBeInViewport();
    await walk.shot(page, 'athlete at the pain report');
    expect(await savedPainReportWords(athlete.athleteId), 'no pain report before Save').toEqual([]);
    await place.selectOption('Knees');
    await page.getByRole('button', { name: /^report pain$/i }).click();
  });
  const painWords = `It is the left one ${ending()}`;
  await savesPainReport(page, painWords);

  await step('the coach home names the athlete in the pain reports, with the place and their words', async () => {
    expect(await savedPainReportWords(athlete.athleteId)).toEqual([painWords]);
    await staff.reload();
    const pain = staff.locator('section').filter({ has: staff.getByRole('heading', { name: /pain reports/i }) }).last();
    for (const words of [athlete.name, /knees/i, painWords]) await expect(pain).toContainText(words);
    await pain.scrollIntoViewIfNeeded();
    await walk.shot(staff, 'coach after the pain report');
  });

  walk.cannotTestHere('The offline copy has no AI model, so no answer with its source could be shown.', 'ask SHADOW a training question on the real site and check the answer names where it comes from.');
});

job('T3', async (walk) => {
  const coach = await makeCoach();
  const marked = await makeAthlete({ coach, first: 'Offline Ollie' });
  const checking = await makeAthlete({ coach, first: 'Offline Indi' });
  const gymClass = await makeClassToday({ coach, title: 'Walk offline class' });
  await registerForClass({ gymClass, athlete: marked });
  const page = await walk.signIn(coach);
  const row = page.getByRole('list', { name: /athletes of this gym/i }).getByRole('listitem').filter({ hasText: marked.name });
  const marks = () => sql('select status from pilot.scheduler_attendance where class_id = $1 and athlete_id = $2', [gymClass.classId, marked.athleteId]);

  await step('the coach starts the class and finds the athlete', async () => {
    await page.goto('/coach/class');
    await page.getByRole('radio', { name: new RegExp(gymClass.title, 'i') }).check();
    await aMoment(page);
    await page.getByRole('button', { name: /^start$/i }).click();
    await page.getByRole('textbox', { name: /find an athlete/i }).fill(marked.name);
    await expect(row.getByRole('button', { name: /mark here/i })).toBeVisible();
  });

  await step('the connection drops and the coach marks the athlete here', async () => {
    await page.context().setOffline(true);
    await aMoment(page);
    await row.getByRole('button', { name: /mark here/i }).click();
    await expect(row.getByText(/not saved/i)).toBeVisible();
    walk.note(`offline, the class screen row reads: ${(await row.innerText()).replace(/\s+/g, ' ')}`);
    await walk.shot(page, 'coach offline');
    expect(await marks(), 'nothing is saved while offline').toEqual([]);
  });

  await step('the connection comes back and the mark saves by itself', async () => {
    await page.context().setOffline(false);
    await expect.poll(marks, { timeout: 60_000 }).toEqual([{ status: 'present' }]);
    await expect(row.getByText(/not saved/i)).toHaveCount(0);
    await page.reload();
    await page.getByRole('textbox', { name: /find an athlete/i }).fill(marked.name);
    await expect(row.getByRole('button', { name: /^here/i })).toBeVisible();
  });

  const phone = await walk.signIn(checking);
  const corner = phone.getByRole('region', { name: 'My Corner' });
  const checkIns = () => savedCheckIns(checking.athleteId);

  await step('the athlete answers the check-in and the connection drops', async () => {
    for (const answer of [/energy.* 4:/i, /sore.* 2:/i, /mood.* 4:/i, /stressed.* 2:/i]) {
      await corner.getByRole('button', { name: answer }).click();
      await aMoment(phone);
    }
    await corner.getByRole('spinbutton', { name: /sleep/i }).fill('8');
    await aMoment(phone);
    await corner.getByRole('button', { name: /^next$/i }).click();
    await expect(phone.getByRole('button', { name: /save how i feel/i })).toBeVisible();
    await phone.context().setOffline(true);
    await aMoment(phone);
    await phone.getByRole('button', { name: /save how i feel/i }).click();
  });

  await step('the athlete is not told it was saved', async () => {
    await expect(phone.getByText(/not saved|did not save|could not|connection/i).first()).toBeVisible();
    await expect(phone.getByRole('heading', { name: /saved for today/i })).toHaveCount(0);
    await walk.shot(phone, 'athlete offline');
    walk.note(`offline, the check-in says: ${(await phone.getByText(/not saved|did not save|could not|connection/i).allInnerTexts()).join(' / ').replace(/\s+/g, ' ')}`);
    expect(await checkIns()).toEqual([]);
  });

  await step('back online, what was entered is still there to save again, and saves', async () => {
    await phone.context().setOffline(false);
    await aMoment(phone);
    await phone.getByRole('button', { name: /save how i feel|try again/i }).first().click();
    await expect(phone.getByRole('heading', { name: /saved for today/i })).toBeVisible();
    await expect.poll(checkIns).toEqual([{ day: gymDay(), energy: 4, soreness: 2, mood: 4, stress: 2, sleep: 8 }]);
    await phone.reload();
    await expect(phone.getByRole('heading', { name: /saved for today/i })).toBeVisible();
    await expect(phone.getByText(/sleep: 8 hours/i)).toBeVisible();
  });

  walk.note('of the class, an attendance mark was tried with no connection; starting and finishing a class were not');
});
