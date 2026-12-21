-- SHADOW Library: who a study was done on, and whether a curator has confirmed it applies here
-- (build item 9, part 1: the columns; the reads are part 2).
--
-- Source: OD-2026-12-20-004, call D24 (label only). Study population and curator-confirmed
-- applicability are kept as two separate fields on a library source, with "unknown" and
-- "pending" shown as such, and they travel with library results and generated SHADOW answers
-- wherever the evidence grade shows. docs/SHADOW_RESEARCH_ARCHITECTURE.md, section 9: adult
-- evidence "must not silently become youth evidence".
--
-- WHAT THIS ADDS. Four columns and one check on pilot.shadow_library_sources:
--
--   study_population   who the study was done on, by age group, as a descriptive label:
--                      'unknown' | 'children' | 'adolescents' | 'children_and_adolescents'
--                      | 'adults' | 'mixed_ages'. Every source already stored is 'unknown'.
--                      A label, not a limit: nothing is hidden, ranked or blocked by it.
--                      The words follow the study's own description of its participants; this
--                      file sets no age cut-off between them. 'children_and_adolescents' is a
--                      youth-only study that spans both; 'mixed_ages' is a study that spans
--                      youth and adults (or whose groups cannot be told apart), with the note
--                      saying which. Only the youth-only words can ever read as youth evidence.
--   study_population_note
--                      free text a curator may add ("trained amateur boxers, 18 to 30"). Null
--                      by default; at most 500 characters.
--   population_applicability
--                      a curator's call on whether the study's population is like the athletes
--                      here: 'pending' | 'applies' | 'applies_with_limits' | 'does_not_apply'.
--                      Every source already stored is 'pending': no one has confirmed anything.
--   population_applicability_confirmed_by_account_id, population_applicability_confirmed_at
--                      who confirmed it and when. Both null while the state is 'pending' and
--                      both set once it is not, so a confirmed state always names who and when.
--                      There is no foreign key to accounts here: the app checks the account in
--                      the part that writes it (part 2).
--
-- NOT NULL with constant defaults: on PostgreSQL 11 and later a constant default is stored once in
-- the catalog, so the adds do not rewrite the table, and every insert that does not name the
-- columns (every writer today) lands on 'unknown' and 'pending'.
--
-- WHAT THIS DOES NOT DO. No age-based restriction is added and no existing control, grade or
-- retrieval rule changes. No app code reads or writes the columns yet (part 2 reads them).
-- No value is invented for any existing source: the backfill is the default.
--
-- Idempotent: add column if not exists and catalog-guarded constraints, no drops, no destructive
-- alters. No begin;/commit; here on purpose: the runner
-- (apps/web/scripts/pilot-apply-library-study-population-migration.mjs) opens the transaction.

alter table pilot.shadow_library_sources
  add column if not exists study_population text not null default 'unknown',
  add column if not exists study_population_note text null,
  add column if not exists population_applicability text not null default 'pending',
  add column if not exists population_applicability_confirmed_by_account_id text null,
  add column if not exists population_applicability_confirmed_at timestamptz null;

-- Each check is added separately from its column and catalog-guarded, so a re-run over an
-- environment that already has a column still converges on having the check. A same-named check
-- that admits more is not replaced here (that would take a drop); the runner's readiness refuses it.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_shadow_library_sources_study_population_check'
      and conrelid = to_regclass('pilot.shadow_library_sources')
  ) then
    alter table pilot.shadow_library_sources
      add constraint pilot_shadow_library_sources_study_population_check
      check (study_population in ('unknown', 'children', 'adolescents', 'children_and_adolescents', 'adults', 'mixed_ages'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_shadow_library_sources_study_population_note_check'
      and conrelid = to_regclass('pilot.shadow_library_sources')
  ) then
    alter table pilot.shadow_library_sources
      add constraint pilot_shadow_library_sources_study_population_note_check
      check (study_population_note is null or char_length(study_population_note) <= 500);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_shadow_library_sources_population_applicability_check'
      and conrelid = to_regclass('pilot.shadow_library_sources')
  ) then
    alter table pilot.shadow_library_sources
      add constraint pilot_shadow_library_sources_population_applicability_check
      check (
        population_applicability in ('pending', 'applies', 'applies_with_limits', 'does_not_apply')
        and (
          (population_applicability = 'pending'
            and population_applicability_confirmed_by_account_id is null
            and population_applicability_confirmed_at is null)
          or (population_applicability <> 'pending'
            and population_applicability_confirmed_by_account_id is not null
            and population_applicability_confirmed_at is not null)
        )
      );
  end if;
end
$$;

comment on column pilot.shadow_library_sources.study_population is
  'Who the study was done on, by age group, in the study''s own terms (descriptive label, OD-2026-12-20-004 D24; no age cut-off is set here). unknown until a curator reads the paper. Not a restriction: nothing is hidden or blocked by it.';
comment on column pilot.shadow_library_sources.population_applicability is
  'A curator''s confirmation of whether the study population is like this gym''s athletes (OD-2026-12-20-004 D24). pending until someone confirms; a confirmed state names who and when.';
