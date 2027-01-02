import { aMoment, expect, job, step } from './walk';
import { sql } from './offlineCopy';
import { gymDay, makeAthlete, makeCoach } from './people';

/* AT: an adult athlete, on a phone. */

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
