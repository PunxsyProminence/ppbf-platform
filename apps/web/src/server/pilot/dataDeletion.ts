import type { PoolClient } from 'pg';

import { formatGymDate } from '../../lib/gymTime';

import { deleteCycleTrackingForDeletedAthletes } from './athleteCycle';
import type { PilotRole } from './contracts';
import { query, withTransaction } from './db';
import { ConflictError } from './errors';
import { closedSideOfSql, giveGymItsOwnLogin, makeHomeGym, otherGymUsingLogin } from './loginLeavesGym';

export interface ActorIdentity {
  accountId: string;
  role: PilotRole;
  organizationId: string;
}

export interface DeletionResult {
  deletedEntityType: 'athlete' | 'guardian';
  deletedEntityId: string;
  deletedRecordsCounts: {
    athletes?: number;
    accounts?: number;
    /* Scope B: rows tied to the athlete, marked deleted with them. Marked, not
       removed -- every row stays in the database until the purge; the mark is
       what takes it off every screen (see markAthleteTiedRecords). */
    athleteVideos?: number;
    athletePhotos?: number;
    coachNotes?: number;
    sessionNotes?: number;
    shadowConversations?: number;
  };
  deletedAt: string;
  auditEventId: number;
}

type TiedRecordCounts = Required<
  Pick<
    DeletionResult['deletedRecordsCounts'],
    'athleteVideos' | 'athletePhotos' | 'coachNotes' | 'sessionNotes' | 'shadowConversations'
  >
>;

/**
 * Scope B (Jason, 2026-09-29, "10 C"): "everything tied to the athlete is
 * marked deleted at the same moment". Runs inside the deletion transaction,
 * after the athlete rows carry their deleted_at.
 *
 * WHAT MARKS THE ROWS. The athlete row's own deleted_at, written by the
 * caller in this same transaction: every reader of a row tied to an athlete
 * checks it (deletedAthletes.ts), so the videos, portrait, coach notes,
 * session notes and every other tied row leave every screen at the moment
 * this transaction commits, and not a moment before. No tied table other than
 * shadow_chat_sessions has a deletion column of its own, and copying the mark
 * onto seventy tables would only add seventy chances to disagree with it.
 *
 * shadow_chat_sessions.deleted_at DOES exist -- it is what "delete this
 * conversation" and a completed SHADOW data-deletion request write -- so it is
 * stamped here, for the athlete's own conversations and for staff
 * conversations about the athlete, with the deletion's own timestamp. Never
 * over an earlier stamp: a conversation the owner already deleted keeps its
 * date.
 *
 * The counts are what the admin is told was marked: how many of each tied
 * record the mark now covers. Counted, not removed -- nothing here deletes a
 * row or a stored file.
 */
async function markAthleteTiedRecords(
  client: PoolClient,
  organizationId: string,
  athleteIds: string[],
  athleteAccountIds: string[],
  deletionTime: string,
): Promise<TiedRecordCounts> {
  if (athleteIds.length === 0) {
    return { athleteVideos: 0, athletePhotos: 0, coachNotes: 0, sessionNotes: 0, shadowConversations: 0 };
  }

  const conversations = await client.query(
    `update pilot.shadow_chat_sessions
        set deleted_at = $4::timestamptz, updated_at = now()
      where organization_id = $1
        and (athlete_id = any($2::text[]) or account_id = any($3::text[]))
        and deleted_at is null`,
    [organizationId, athleteIds, athleteAccountIds, deletionTime],
  );

  const counted = await client.query<{
    videos: string;
    photos: string;
    coach_notes: string;
    session_notes: string;
  }>(
    `select
       (select count(*) from pilot.video_sessions
         where organization_id = $1 and athlete_id = any($2::text[]))::text as videos,
       (select count(*) from pilot.account_profiles
         where organization_id = $1 and account_id = any($3::text[])
           and photo_blob_path is not null)::text as photos,
       (select count(*) from pilot.coach_observations
         where organization_id = $1 and athlete_id = any($2::text[]))::text as coach_notes,
       (select count(*) from pilot.sessions
         where organization_id = $1 and athlete_id = any($2::text[]))::text as session_notes`,
    [organizationId, athleteIds, athleteAccountIds],
  );
  const row = counted.rows[0];

  return {
    athleteVideos: parseInt(row.videos, 10),
    athletePhotos: parseInt(row.photos, 10),
    coachNotes: parseInt(row.coach_notes, 10),
    sessionNotes: parseInt(row.session_notes, 10),
    shadowConversations: conversations.rowCount ?? 0,
  };
}

/**
 * Owner decision, 2026-09-29 ("1A"): a person already marked deleted is
 * refused, and nothing is changed -- no second deleted_at, no second audit row.
 *
 * Before this, a repeat deletion wrote deleted_at = now() again, and the purge
 * measures its 2-year / 1-year window from deleted_at, so a second click
 * restarted the person's retention clock. The caller is told the date the
 * first deletion happened, in the gym's timezone.
 */
function refuseAlreadyDeleted(who: 'athlete' | 'guardian', deletedAt: string | null | undefined): void {
  if (!deletedAt) {
    return;
  }
  const day = formatGymDate(deletedAt) ?? deletedAt;
  throw new ConflictError(
    `This ${who} was already deleted on ${day}. Nothing was changed.`,
    'ALREADY_DELETED',
  );
}

/** The audit record's copy of the counts, in the audit vocabulary's snake_case. */
function tiedRecordsAudit(tied: TiedRecordCounts) {
  return {
    videos: tied.athleteVideos,
    photos: tied.athletePhotos,
    coach_notes: tied.coachNotes,
    session_notes: tied.sessionNotes,
    shadow_conversations: tied.shadowConversations,
  };
}

/**
 * Cancels every activation code still waiting to be redeemed for the given athlete accounts.
 *
 * Closing a login means more than active_flag = false and revoked sessions. redeemActivationCode
 * (activation.ts) sets active_flag = true on the account and its membership and never reads
 * deleted_at, so a code handed out before the deletion -- live for 14 days by default, up to 90
 * (activationPolicy.ts) -- would set a PIN and turn the account active again, with no admin
 * involved. Sign-in now refuses a deleted account whatever active_flag says
 * (deletedAccountSignIn.ts), so this is the second lock on that door, not the only one; it also
 * keeps the account from reading as active. Superseded rather than deleted: the row stays as the
 * record that a code existed, and cleanupActivationTokens removes it on its own schedule. Same
 * transaction as the deletion.
 */
async function supersedeOutstandingActivationCodes(
  client: PoolClient,
  accountIds: string[],
): Promise<void> {
  if (accountIds.length === 0) {
    return;
  }
  await client.query(
    `update pilot.account_activation_tokens
     set superseded_at = now()
     where account_id = any($1::text[]) and consumed_at is null and superseded_at is null`,
    [accountIds],
  );
}

/**
 * Soft-deletes a guardian/parent account, in the actor's gym only: a login another gym still uses
 * goes on working there (loginLeavesGym.ts, OD-2026-12-28-002), and only this gym's side of it is
 * deleted, by the same steps. The database trigger then marks deleted each linked
 * athlete this guardian was the last guardian of, and everything tied to those athletes is marked
 * with them (scope B, markAthleteTiedRecords). Refuses (409) a guardian already deleted.
 * Organization-admin only. Writes the audit event in the same transaction, after the soft delete.
 */
export async function deleteGuardianAccount(
  actor: ActorIdentity,
  parentAccountId: string,
  reason?: string,
): Promise<DeletionResult> {
  if (actor.role !== 'organization_admin' && actor.role !== 'admin') {
    throw new Error('Forbidden: only organization admin can delete accounts');
  }

  return withTransaction(async (client) => {
    // Held until this transaction ends, and taken on its own: a second deletion
    // racing this one waits here, and only then reads what this one wrote
    // (the login's deleted_at, or its membership here gone), and is refused
    // below instead of deleting twice.
    await client.query('select 1 from pilot.accounts where account_id = $1 for update', [parentAccountId]);

    // Verify the parent account exists and belongs to this organization: homed
    // here as a parent, or a parent here, switched off or not, with its home in
    // another gym.
    const parentRow = await client.query<{ account_id: string; organization_id: string; deleted_at: string | null }>(
      `select a.account_id, a.organization_id, a.deleted_at::text as deleted_at from pilot.accounts a
       where a.account_id = $1
         and ((a.organization_id = $2 and a.role = 'parent')
              or (a.organization_id <> $2 and not a.is_platform_owner
                  and exists (select 1 from pilot.organization_memberships m
                               where m.account_id = a.account_id and m.organization_id = $2
                                 and m.role = 'parent')))`,
      [parentAccountId, actor.organizationId],
    );

    if (parentRow.rows.length === 0) {
      // Already deleted here while another gym kept the login: this gym's closed
      // side of it says when. The same answer as for any guardian deleted twice.
      const earlier = await client.query<{ deleted_at: string | null }>(
        `select c.deleted_at::text as deleted_at from pilot.accounts c
          where c.organization_id = $2 and ${closedSideOfSql('c.account_id', '$1::text')}
          order by c.deleted_at desc limit 1`,
        [parentAccountId, actor.organizationId],
      );
      refuseAlreadyDeleted('guardian', earlier.rows[0]?.deleted_at);
      throw new Error('Not found: parent account does not exist or is not a parent role');
    }

    refuseAlreadyDeleted('guardian', parentRow.rows[0].deleted_at);

    // The login to mark deleted: the person's own, or, while another gym uses
    // that one, this gym's side of it. Everything below is the same for both.
    const otherGym = await otherGymUsingLogin(client, parentAccountId, actor.organizationId);
    const deletedLoginId = otherGym
      ? await giveGymItsOwnLogin(client, parentAccountId, actor.organizationId, otherGym)
      : parentAccountId;
    if (!otherGym && parentRow.rows[0].organization_id !== actor.organizationId) {
      await makeHomeGym(client, parentAccountId, actor.organizationId);
    }

    // Take the timestamp the DATABASE stamped, not one minted in JavaScript.
    // The cascade trigger copies new.deleted_at onto the linked athletes, so
    // this is the only value that can match them. The count previously compared
    // against a JS ISO string, which never equals now() from the same
    // statement, so it reported zero cascaded athletes every time -- including
    // when it had just soft-deleted several.
    // ::text, not the bare column. node-pg parses timestamptz into a JS Date,
    // which holds milliseconds while Postgres stores microseconds -- so a value
    // round-tripped through JS no longer equals the one on the row, and the
    // count below silently returns zero. Keeping it as text preserves the exact
    // value for the comparison.
    /* active_flag = false is not decoration, it is half of what makes this a
       deletion at all.

       Deleting a guardian used to write deleted_at and nothing else, and at
       the time NOTHING in the read path filtered on deleted_at: resolvePrincipal's
       query (auth.ts) joined accounts without it, and so does every guardian
       access check. So the flag the rest of the platform actually gates on --
       active_flag -- stayed true, and a "deleted" guardian kept reading their
       linked minor's records.

       Worse than a stale session: `parent` is a magic-link role, and both the
       issue and redeem paths gated on active_flag (magicLink.ts) and never
       looked at deleted_at. A deleted guardian could request a fresh link to
       their own inbox and sign in again, indefinitely, until the account row
       was purged a year later. Deletion did not close the door; it did not
       touch it. (Every sign-in path and resolvePrincipal now also refuse an
       account marked deleted -- deletedAccountSignIn.ts -- so this write is one
       of two locks, not the only one.)

       This is the platform's own stated contract, which only the cleanup script
       implemented: scripts/lib/account-cleanup-plan.mjs defines "retire" as
       "deleted_at set, active_flag cleared, sessions revoked". That script
       deliberately skips parents precisely because deleting one fires the
       cascade trigger across minors' records -- so guardians were only ever
       deleted through the path that did one of the three. */
    const deleted = await client.query<{ deleted_at: string }>(
      `update pilot.accounts
       set deleted_at = now(), active_flag = false, updated_at = now()
       where account_id = $1
       returning deleted_at::text as deleted_at`,
      [deletedLoginId],
    );
    const deletionTime = deleted.rows[0].deleted_at;

    /* Membership carries authorization independently of the account row:
       resolvePrincipal INNER JOINs organization_memberships on
       active_flag = true, so leaving it set is what let a deleted guardian's
       existing cookie keep resolving. */
    await client.query(
      `update pilot.organization_memberships
       set active_flag = false, updated_at = now()
       where account_id = $1 and organization_id = $2`,
      [deletedLoginId, actor.organizationId],
    );

    /* In the SAME transaction as the deletion, so there is no window in which
       the account is deleted but a live session still resolves. Every other
       account-state mutation already does this -- the PIN reset in
       activation.ts, and in auth.ts changeOwnPin, setAccountActiveStatus,
       upsertOrganizationMembership, transferOrganizationAdmin,
       promoteAccountToOrganizationAdmin. Deletion was the one that did not,
       which is the reverse of the priority it should have had. */
    await client.query(
      `update pilot.session_tokens
       set revoked_at = now()
       where account_id = $1 and revoked_at is null`,
      [deletedLoginId],
    );

    const withdrawnAthletes = await client.query<{ athlete_id: string }>(
      `select athlete_id from pilot.athletes
       where deleted_at = $1::timestamptz and organization_id = $2`,
      [deletionTime, actor.organizationId],
    );
    const withdrawnAthleteIds = withdrawnAthletes.rows.map((row) => row.athlete_id);

    /* The children the trigger just withdrew had their own logins closed by
       it (deleted_at, active_flag, sessions), and they are the athlete
       accounts in this organization now carrying exactly this deletion's
       timestamp -- the trigger copies new.deleted_at onto them, the same
       match the count above relies on. Their outstanding activation codes are
       cancelled here, for the reason supersedeOutstandingActivationCodes
       records. */
    const withdrawnChildAccounts = await client.query<{ account_id: string }>(
      `select account_id from pilot.accounts
       where organization_id = $1 and role = 'athlete' and deleted_at = $2::timestamptz`,
      [actor.organizationId, deletionTime],
    );
    const withdrawnChildAccountIds = withdrawnChildAccounts.rows.map((row) => row.account_id);
    await supersedeOutstandingActivationCodes(client, withdrawnChildAccountIds);

    /* A child the cascade withdrew is an athlete deleted at this moment like
       any other, so scope B covers them too: the same mark, the same stamp on
       their conversations, in this transaction. */
    const tied = await markAthleteTiedRecords(
      client,
      actor.organizationId,
      withdrawnAthleteIds,
      withdrawnChildAccountIds,
      deletionTime,
    );
    // A withdrawn child's cycle dates go now (OD: "A: Delete at once (Rec.)"),
    // the same as for an athlete deleted directly below. Not counted: a count
    // in the audit would say a child tracked their cycle.
    await deleteCycleTrackingForDeletedAthletes(client, actor.organizationId, withdrawnAthleteIds);

    // Log to audit trail
    const auditResult = await client.query<{ audit_id: number }>(
      `insert into pilot.audit_events (
         event_type, actor_account_id, actor_role, organization_id,
         entity_type, entity_id, details
       ) values (
         $1, $2, $3, $4, $5, $6, $7
       ) returning audit_id`,
      [
        'data_deletion_initiated',
        actor.accountId,
        actor.role,
        actor.organizationId,
        'parent_account',
        parentAccountId,
        JSON.stringify({
          reason: reason || 'Not specified',
          cascade_deleted_athletes: withdrawnAthleteIds.length,
          // What the withdrawn children's mark covers (scope B), counted.
          tied_records_marked: tiedRecordsAudit(tied),
          deleted_at: new Date(deletionTime).toISOString(),
        }),
      ],
    );

    return {
      deletedEntityType: 'guardian',
      deletedEntityId: parentAccountId,
      deletedRecordsCounts: {
        accounts: 1,
        athletes: withdrawnAthleteIds.length,
        ...tied,
      },
      deletedAt: new Date(deletionTime).toISOString(),
      auditEventId: auditResult.rows[0].audit_id,
    };
  });
}

/**
 * Soft-deletes an athlete record, closes the athlete's own login, and marks everything tied to
 * the athlete deleted at the same moment (scope B, markAthleteTiedRecords). Refuses (409) an
 * athlete already deleted. Organization-admin only. Writes the audit event in the same
 * transaction, after the soft delete.
 */
export async function deleteAthleteRecord(
  actor: ActorIdentity,
  athleteId: string,
  reason?: string,
): Promise<DeletionResult> {
  if (actor.role !== 'organization_admin' && actor.role !== 'admin') {
    throw new Error('Forbidden: only organization admin can delete athlete records');
  }

  return withTransaction(async (client) => {
    // Verify the athlete exists and belongs to this organization. `for update`
    // for the same reason as the guardian path above.
    const athleteRow = await client.query<{ athlete_id: string; deleted_at: string | null }>(
      `select athlete_id, deleted_at::text as deleted_at from pilot.athletes
       where athlete_id = $1 and organization_id = $2
       for update`,
      [athleteId, actor.organizationId],
    );

    if (athleteRow.rows.length === 0) {
      throw new Error('Not found: athlete does not exist in this organization');
    }

    // Also refuses an athlete the guardian cascade already withdrew: that
    // athlete's row carries the cascade's deleted_at.
    refuseAlreadyDeleted('athlete', athleteRow.rows[0].deleted_at);

    const deletedAthlete = await client.query<{ deleted_at: string }>(
      `update pilot.athletes
       set deleted_at = now(), updated_at = now()
       where athlete_id = $1 and organization_id = $2
       returning deleted_at::text as deleted_at`,
      [athleteId, actor.organizationId],
    );
    const deletionTime = deletedAthlete.rows[0].deleted_at;

    /* The athlete's ACCOUNT, which deleting the athlete used to leave running.

       deleteGuardianAccount does all three of these -- deleted_at, active_flag
       and session revocation -- because #690 found that writing deleted_at
       alone left a deleted guardian reading their minor's records. This
       function is the same function for the other party and it did exactly one
       of the three, so the same hole was open on the athlete side and nobody
       had looked.

       Concretely, before this: the athlete row was marked deleted while
       pilot.accounts.active_flag stayed true, so the athlete kept signing in
       with their PIN. The self-access branch of assertActorCanAccessAthlete
       compares actor.athleteId to the requested id and reads no row at all, so
       it could not have noticed either. A withdrawn athlete kept a working
       login to their own record for the entire two-year retention window.

       pilot.accounts.athlete_id is the link, and (organization_id, athlete_id)
       is unique on that table, so this addresses at most one account and cannot
       reach another gym's. Scoped on role as well: the column is nullable and
       only athlete accounts carry it, but an explicit role predicate means a
       future account type that borrows the column cannot be caught by this. */
    const deactivatedAccount = await client.query<{ account_id: string }>(
      `update pilot.accounts
       set deleted_at = now(), active_flag = false, updated_at = now()
       where organization_id = $1 and athlete_id = $2 and role = 'athlete'
       returning account_id`,
      [actor.organizationId, athleteId],
    );

    /* In the SAME transaction as the deletion, so there is no window in which
       the athlete is deleted but a live session still resolves -- the identical
       reasoning deleteGuardianAccount records above. A PIN that no longer works
       is not enough on its own: an athlete already signed in holds a session
       token that resolvePrincipal accepts without re-reading active_flag. */
    let sessionsRevoked = 0;
    if (deactivatedAccount.rows.length > 0) {
      /* rowCount, not `returning` anything. The only columns this table has
         to return are the token hash and the account id, and there is no
         reason to pull session-token material into application memory to
         count rows the driver has already counted. */
      const revoked = await client.query(
        `update pilot.session_tokens
         set revoked_at = now()
         where account_id = $1 and revoked_at is null`,
        [deactivatedAccount.rows[0].account_id],
      );
      sessionsRevoked = revoked.rowCount ?? 0;

      await supersedeOutstandingActivationCodes(client, [deactivatedAccount.rows[0].account_id]);
    }

    /* Scope B: everything tied to the athlete, marked at this same moment.
       Counts of rows MARKED, never of rows removed: a soft delete leaves every
       row in place, the FK cascade does not fire, and nothing is erased. The
       audit record once called its observation count
       'cascade_deleted_observations', claiming a deletion that had not
       happened -- in the record whose whole purpose is being accurate about
       what was deleted. */
    const tied = await markAthleteTiedRecords(
      client,
      actor.organizationId,
      [athleteId],
      deactivatedAccount.rows.map((row) => row.account_id),
      deletionTime,
    );
    // The athlete's cycle dates are deleted now, not at the purge (Jason:
    // "A: Delete at once (Rec.)"); restoring the athlete does not bring them
    // back. Not counted, for the reason above.
    await deleteCycleTrackingForDeletedAthletes(client, actor.organizationId, [athleteId]);

    // Log to audit trail
    const auditResult = await client.query<{ audit_id: number }>(
      `insert into pilot.audit_events (
         event_type, actor_account_id, actor_role, organization_id,
         entity_type, entity_id, details
       ) values (
         $1, $2, $3, $4, $5, $6, $7
       ) returning audit_id`,
      [
        'data_deletion_initiated',
        actor.accountId,
        actor.role,
        actor.organizationId,
        'athlete',
        athleteId,
        JSON.stringify({
          reason: reason || 'Not specified',
          tied_records_marked: tiedRecordsAudit(tied),
          // Counts, not claims. An athlete record with no account deactivates
          // nothing and revokes nothing, and the audit row should say so
          // rather than imply an access closure that did not happen.
          account_deactivated: deactivatedAccount.rows.length > 0,
          sessions_revoked: sessionsRevoked,
          deleted_at: new Date(deletionTime).toISOString(),
        }),
      ],
    );

    return {
      deletedEntityType: 'athlete',
      deletedEntityId: athleteId,
      deletedRecordsCounts: {
        athletes: 1,
        accounts: deactivatedAccount.rows.length,
        ...tied,
      },
      deletedAt: new Date(deletionTime).toISOString(),
      auditEventId: auditResult.rows[0].audit_id,
    };
  });
}

/* THE RETENTION PURGE IS ONE FILE: scripts/pilot-cleanup-deleted-data.mjs,
   dispatched by .github/workflows/retention-cleanup.yml. A second copy here,
   purgeExpiredDeletedData, had no caller and was removed (CL-B3 follow-up):
   it hard-deleted athletes without their videos, files and portrait, so
   wiring it up would have reopened the leak #1268 closed in the script.
   retentionPurgeSingleSource.test.ts fails if a hard delete of an athlete
   appears anywhere else. */

/**
 * Reports on deletion status for audit/compliance purposes.
 */
export async function getDeletionStatus(organizationId: string) {
  const softDeletedRecords = await query<{
    entity_type: string;
    count: string;
    oldest_deleted_at: string;
  }>(
    `select
       'athletes' as entity_type,
       count(*)::text as count,
       min(deleted_at)::text as oldest_deleted_at
     from pilot.athletes
     where deleted_at is not null and organization_id = $1
     union all
     select
       'parent_accounts' as entity_type,
       count(*)::text as count,
       min(deleted_at)::text as oldest_deleted_at
     from pilot.accounts
     where deleted_at is not null and role = 'parent' and organization_id = $1`,
    [organizationId],
  );

  const recentDeletions = await query<{
    event_id: number;
    deleted_entity: string;
    actor_name: string;
    created_at: string;
    reason: string;
  }>(
    `select
       audit_id::text as event_id,
       entity_id as deleted_entity,
       actor_account_id as actor_name,
       created_at::text as created_at,
       (details->>'reason')::text as reason
     from pilot.audit_events
     where event_type = 'data_deletion_initiated'
       and organization_id = $1
       and created_at > now() - interval '1 year'
     order by created_at desc
     limit 20`,
    [organizationId],
  );

  return {
    softDeletedRecords,
    recentDeletions,
  };
}
