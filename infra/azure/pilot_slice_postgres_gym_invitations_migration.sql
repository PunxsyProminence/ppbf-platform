-- Who has been asked to join a gym and has not answered yet
-- (docs/current/GYM2_PLAN.md 1c). Storage only: the asking and the answering are
-- apps/web/src/server/pilot/gymInvitations.ts, which needs this applied first.
--
-- WHY. A person has one login for every gym (OD-2026-12-28-001). Each gym's
-- admin may add someone who already has one (OD-2026-12-30-001), and that
-- person is not in the gym until they accept (OD-2026-12-31-001). So the ask
-- has to be kept somewhere that is not a membership: a membership row, even an
-- inactive one, already means something else to the rest of the app.
--
-- WHAT A ROW IS. One unanswered question: this gym asks this login to join in
-- this role. It gives no access to anything. An answer, or the gym taking the
-- question back, deletes the row, and the gym's audit trail keeps what
-- happened. So there is no state column to read wrongly, and one gym has at
-- most one open question to one login (the primary key).
--
-- A QUESTION ENDS WHEN THE PERSON'S PLACE IN THAT GYM IS SETTLED ANY OTHER WAY.
-- An admin may ask someone the gym had switched off, then simply switch them
-- back on; and later off again. Were the question still open, the person could
-- then let themselves back in by answering it. Many writers touch
-- pilot.organization_memberships, so the rule is a trigger there and not a step
-- each must remember: any write of a membership closes the open question of that
-- gym to that login. It writes nothing else, and never stops the write.
--
-- THE EMAIL is the address the admin typed, in lower case. The question is to
-- the person at that address, so if the login's address changes before they
-- answer it is no longer theirs to answer, and the gym that asked is never
-- shown the new one. It is the one personal detail here and goes with the row.
--
-- THE ROLES are those a gym can give a login that signs in by Microsoft or by
-- an emailed link. An athlete has a PIN and one gym; a platform owner is made
-- only by the bootstrap. Which of these may be asked for today is the code's
-- to say, and is fewer.
--
-- WHAT THE KEYS DO. A question leaves with its gym and with its login (ON
-- DELETE CASCADE), so neither a closed gym nor the retention purge of a login
-- is held up by one. The admin who asked may leave; the question stays with
-- nobody named (ON DELETE SET NULL).
--
-- LOCKS. Only the first apply locks other tables: the keys and the trigger need
-- SHARE ROW EXCLUSIVE on the organizations, the accounts and the memberships
-- (reads go on, writes wait). The organizations lock may wait, holding nothing;
-- the other two are NOWAIT, so this never waits while it holds a lock. A busy
-- one ends the attempt with nothing applied and the runner tries again. A
-- re-run finds the table, the index and the trigger and takes no lock that a
-- read or a row write waits for.
--
-- Additive and idempotent; drops nothing and touches no row. No begin;/commit;
-- here: the runner (apps/web/scripts/pilot-apply-gym-invitations-migration.mjs)
-- opens the transaction and checks the result.

do $$
begin
  if to_regclass('pilot.organizations') is null or to_regclass('pilot.accounts') is null
     or to_regclass('pilot.organization_memberships') is null then
    raise exception 'GYM_INVITATIONS_NOT_READY: pilot.organizations, pilot.accounts or pilot.organization_memberships does not exist -- apply the base schema first';
  end if;
  if to_regclass('pilot.gym_invitations') is null or not exists (
    select 1 from pg_trigger where tgrelid = 'pilot.organization_memberships'::regclass and tgname = 'trg_gym_invitation_settled'
  ) then
    lock table pilot.organizations in share row exclusive mode;
    lock table pilot.accounts in share row exclusive mode nowait;
    lock table pilot.organization_memberships in share row exclusive mode nowait;
  end if;
end;
$$;

create table if not exists pilot.gym_invitations (
  organization_id        text not null,
  account_id             text not null,
  invited_email          text not null,
  role                   text not null,
  invited_by_account_id  text null,
  invited_at             timestamptz not null default now(),
  constraint pilot_gym_invitations_pkey primary key (organization_id, account_id),
  constraint pilot_gym_invitations_email_check
    check (invited_email <> '' and invited_email = lower(invited_email)),
  constraint pilot_gym_invitations_role_check
    check (role in ('organization_admin', 'board', 'coach', 'staff', 'volunteer', 'parent')),
  constraint pilot_gym_invitations_organization_fk
    foreign key (organization_id) references pilot.organizations(organization_id) on delete cascade,
  constraint pilot_gym_invitations_account_fk
    foreign key (account_id) references pilot.accounts(account_id) on delete cascade,
  constraint pilot_gym_invitations_invited_by_fk
    foreign key (invited_by_account_id) references pilot.accounts(account_id) on delete set null
);

-- A person's own open questions are read by login, on every page that shows the
-- gym switch, and the login's delete looks here too. Only when missing, because
-- `create index if not exists` locks the table before it looks.
do $$
begin
  if to_regclass('pilot.idx_gym_invitations_by_account') is not null then
    return;
  end if;
  create index if not exists idx_gym_invitations_by_account
    on pilot.gym_invitations(account_id);
end;
$$;

create or replace function pilot.gym_invitation_settled() returns trigger
language plpgsql as $fn$
begin
  delete from pilot.gym_invitations
   where organization_id = new.organization_id and account_id = new.account_id;
  return null;
end;
$fn$;

do $$
begin
  if exists (
    select 1 from pg_trigger where tgrelid = 'pilot.organization_memberships'::regclass and tgname = 'trg_gym_invitation_settled'
  ) then
    return;
  end if;
  create trigger trg_gym_invitation_settled
    after insert or update on pilot.organization_memberships
    for each row execute function pilot.gym_invitation_settled();
end;
$$;

comment on table pilot.gym_invitations is
  'One unanswered question per row: this gym asks this login to join it in this role (OD-2026-12-31-001). It gives no access. Deleted when the person answers, the gym takes it back, or their membership there is written any other way; the gym''s audit trail keeps what happened.';
