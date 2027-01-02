import type { Page } from '@playwright/test';
import { expect, aMoment, step, type Walk } from './walk';
import { sql } from './offlineCopy';
import { ending, gymDay, ORG, type AthletePerson } from './people';

/* Makers for the coach jobs and T1 to T3. */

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

/** A staff member records a medical restriction on Athlete Safety: no sparring for the next month. */
export async function recordsRestriction(page: Page, name: string): Promise<void> {
  await page.goto('/coach/athlete-safety');
  await page.getByRole('combobox', { name: /^athlete$/i }).selectOption({ label: name });
  const panel = page.getByRole('region', { name: /^medical restrictions$/i });
  await panel.getByRole('button', { name: /record a restriction/i }).click();
  await panel.getByRole('combobox', { name: /^source$/i }).selectOption({ index: 1 });
  await panel.getByRole('combobox', { name: /loss of consciousness/i }).selectOption('none');
  await panel.getByLabel(/start date/i).fill(gymDay());
  await panel.getByLabel(/minimum end date/i).fill(gymDay(30));
  await aMoment(page);
  await panel.getByRole('button', { name: /save restriction/i }).click();
  await expect(panel.getByRole('list', { name: /on file/i }).getByRole('listitem')).toHaveCount(1);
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

/** A gym workout template with two blocks. Templates come from the gym's content import; no screen makes one from nothing. */
export async function makeWorkoutTemplate(): Promise<{ templateId: string; name: string }> {
  // A gym made by the app gets its disciplines with it (auth.ts createOrganization); the offline copy's has none,
  // and making a session plan then fails on the discipline foreign key.
  await sql(
    `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
     values ($1, 'boxing', 'Boxing', 'striking', 'head_impact') on conflict do nothing`, [ORG],
  );
  const templateId = `walk-tpl-${ending()}${ending()}`;
  const name = `Walk template ${ending()}`;
  await sql(
    `insert into pilot.workout_templates (organization_id, template_id, lineage_id, version, name, session_type, difficulty, duration_minutes, intent, active)
     values ($1, $2, $2, 1, $3, 'technical', 'beginner', 30, 'Made-up intent for the walk', true)`,
    [ORG, templateId, name],
  );
  for (const [ordinal, block, drill] of [[1, 'warmup', 'Made-up skipping'], [2, 'technical', 'Made-up jab work']] as const) {
    await sql(
      `insert into pilot.workout_template_items (organization_id, item_id, template_id, ordinal, block, free_text_drill, duration_minutes, contact_level)
       values ($1, $2, $3, $4, $5, $6, 10, 'none')`,
      [ORG, `${templateId}-${ordinal}`, templateId, ordinal, block, drill],
    );
  }
  return { templateId, name };
}

/** The offline gym has no certification types (the migration writes them for the default gym only). */
export async function makeClearanceType(): Promise<{ id: string; name: string }> {
  const id = `walk-ct-${ending()}`;
  const name = `Walk SafeSport ${ending()}`;
  await sql(
    `insert into pilot.clearance_types (organization_id, clearance_type_id, name, issuing_authority, authority_kind) values ($1, $2, $3, 'U.S. Center for SafeSport', 'governing_body')`,
    [ORG, id, name],
  );
  return { id, name };
}
