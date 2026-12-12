/**
 * THE EMAIL ALERT QUEUE (lane W4-1, EM-3b-1; plan on #2159, sections 4 and 5).
 *
 * The send log's writes before a send: the sender (emailAlertSender.ts,
 * EM-3b-2) runs these on the server's worker tick, on every replica.
 *   1. sweepEmailAlertSource reads an event source past its checkpoint, with
 *      a 10-minute overlap so a row that commits late is not missed (plan
 *      5.1), and enqueueEmailAlertSends queues one send per person who can
 *      read the event, has switched on (EM-1) and whose gym has the event
 *      ticked (EM-5). Nobody else gets a row. A source's first sweep only sets
 *      its checkpoint, so nothing from more than ten minutes before it is ever
 *      sent (the next sweep reads the overlap). The sources arrive in EM-4a
 *      and EM-4b;
 *   2. recoverExpiredEmailAlertLeases puts back sends whose lease ran out
 *      before their claim stamped send_started_at, or fails them if no try is
 *      left; one that stamped it may have sent, and is `unsure` (19F-F1);
 *   3. claimDueEmailAlertSends claims due sends (FOR UPDATE SKIP LOCKED, under
 *      a five-minute lease, so two replicas never claim the same one), counting
 *      a try on each (plan 5.4: at most 5).
 * No address is read or written here.
 */

import { isEmailAlertEventFor, type EmailAlertUserType } from '@/src/shared/emailAlerts';

import { query, queryOne } from './db';

export const EMAIL_ALERT_MAX_TRIES = 5;
export const EMAIL_ALERT_LEASE_SECONDS = 300;
const SWEEP_OVERLAP_MS = 10 * 60 * 1000;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One person who can read one event, as a source finds them. */
export interface EmailAlertCandidate {
  readonly organizationId: string;
  readonly accountId: string;
  readonly userType: EmailAlertUserType;
  readonly eventKind: string;
  readonly eventId: string;
}

/**
 * An event table the sweep reads (EM-4a and EM-4b add them). The overlap holds
 * only if a source's times come from the database clock in the inserting
 * transaction (a column default of now() does) and that transaction commits
 * within ten minutes.
 */
export interface EmailAlertSource {
  /** Its checkpoint key; the sends it queues carry the candidates' own kinds. */
  readonly checkpointKey: string;
  /** Everyone who can read an event that arrived after `from` and up to `to`. */
  readonly candidates: (from: Date, to: Date) => Promise<EmailAlertCandidate[]>;
}

/**
 * The status and error the sender writes for a final refusal
 * (emailAlertSender.ts, failed): a Graph 4xx other than 429, or the mailer's
 * own refusal of a malformed address or an empty message, made before Graph.
 */
const FINAL_REFUSAL = `(r.last_status_code between 400 and 499 and r.last_status_code <> 429
          or (r.last_status_code is null and r.last_error_code in ('RECIPIENT_MALFORMED', 'MESSAGE_EMPTY')))`;

/**
 * Queues one send per candidate whose switch is on under that user type and
 * whose gym has the event ticked; nobody else gets a row. A candidate already
 * queued for that event is left as it is (insert ... on conflict do nothing,
 * which also takes a candidate named twice), with one exception.
 *
 * A RESTORED GYM NOTICE IS OFFERED AGAIN to whoever has certainly not had it
 * (Overwatch on #2193, comment 7165858842: "A restore sets the notice live
 * again, so it emails anyone who has not had that notice (one email per person
 * per notice, OW27-03 B, through the send key)"). A send counts as certainly
 * not had when no try of it can have reached the person:
 *   - skipped (the notice retired before it went out, or the person switched
 *     off at the time, say) with no status or error from any earlier try: every
 *     claim of it ended in a skip, before Graph;
 *   - skipped with a final refusal's status and error (FINAL_REFUSAL): a row
 *     refused on its only try and offered again (below), whose later claims
 *     all ended in a skip, before Graph (Codex on EM-4b). The sender makes a
 *     refusal final, and lease recovery overwrites both codes
 *     (recoverExpiredEmailAlertLeases), so a row whose try Graph may have
 *     taken is never skipped carrying one: its codes are that try's, or a
 *     later failure's that overwrote them (LEASE_EXPIRED from lease recovery,
 *     or a retried failure before Graph such as a token fetch's SEND_ERROR),
 *     none of them a refusal's; and a refusal after it fails the row on a
 *     later try, which is not offered again. Any other status or error cannot be shown
 *     undelivered, since a row keeps only its last: an earlier try may have
 *     reached Graph (a 429 before it, or -- on a row written before
 *     email-alert-send-started -- a 5xx, a timeout or a lease that ran out
 *     mid-send; since that migration those end as `unsure`, never skipped or
 *     failed, and `unsure` is never offered again). So it is not offered again, even where its
 *     try never reached Graph but reads the same: a retried failure before
 *     Graph (NO_ACCESS_TOKEN, SENDER_NOT_PERMITTED, a token fetch's
 *     SEND_ERROR) or a claim that stopped at the lease check (LEASE_EXPIRED);
 *   - failed on its first and only try, which a failed row with one try can
 *     only have done by a final refusal (a Graph 4xx other than 429, a
 *     malformed address, an empty message: emailAlertSender.ts). A row failed
 *     after retries cannot be shown undelivered either, and is not offered
 *     again.
 * It is offered again only while the notice is active and was changed after
 * the row became due (updated_at after next_try_at; setAnnouncementActive is
 * the only write that stamps updated_at, on a retire as on a restore, and a
 * retire leaves the notice inactive). next_try_at is never later than the
 * sender's check (every write of it is at or before the row's next claim, and
 * the claim takes only rows already due), so a restore whose statement starts
 * after the row became due counts even if the sender read the notice as
 * retired just before it; updated_at is the restore statement's start, so one
 * that started before the row became due and committed after the sender's
 * read is missed, a window of one statement. A skipped row whose notice is
 * unchanged (a minor's login the source names and the sender refuses) stays
 * skipped, rather than being queued and skipped again on every tick.
 *
 * A failed row keeps its tries (at most 5 in all, plan 5.4) and its last status
 * and error. A skipped row starts its tries again from 0: every claim of it
 * ended in a skip before Graph, so the five tries still count only tries that
 * could reach the person, and a person skipped on every restore is not
 * dropped from the next one when the skips alone would have used them up
 * (reviewer A on #2193). A skipped row with a refusal's codes starts again
 * from 1, its refusal: that try still counts, its skips do not. The re-offer
 * is its own UPDATE, not an ON CONFLICT DO UPDATE, so a candidate named twice
 * cannot fail the statement and it locks only the rows it changes. The sender
 * asks every check again. Returns how many rows were written or queued again.
 */
export async function enqueueEmailAlertSends(candidates: readonly EmailAlertCandidate[]): Promise<number> {
  const due = candidates.filter((candidate) =>
    isEmailAlertEventFor(candidate.userType, candidate.eventKind) && UUID_SHAPE.test(candidate.eventId));
  if (due.length === 0) return 0;
  const column = (pick: (candidate: EmailAlertCandidate) => string) => due.map(pick);
  const result = await queryOne<{ written: number }>(
    `with c as (
       select distinct c.organization_id, c.account_id, c.user_type, c.event_kind, c.event_id
         from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])
                as c(organization_id, account_id, user_type, event_kind, event_id)
         join pilot.email_alert_switches s
           on s.organization_id = c.organization_id and s.account_id = c.account_id
          and s.switched_on and s.user_type = c.user_type
         left join pilot.organization_email_alert_events g
           on g.organization_id = c.organization_id and g.user_type = c.user_type and g.event_kind = c.event_kind
        where coalesce(g.ticked, true)
     ),
     inserted as (
       insert into pilot.email_alert_sends (organization_id, account_id, user_type, event_kind, event_id)
       select organization_id, account_id, user_type, event_kind, event_id from c
       on conflict on constraint pilot_email_alert_send_once_key do nothing
       returning send_id
     ),
     offered_again as (
       update pilot.email_alert_sends r
          -- A refusal proves nothing was sent, so its try's stamp goes (19F-F1).
          set status = 'queued', skip_reason = null, finished_at = null, send_started_at = null,
              tries = case when r.status <> 'skipped' then r.tries
                           when r.last_status_code is null and r.last_error_code is null then 0
                           else 1 end,
              next_try_at = clock_timestamp(), user_type = c.user_type
         from c
        where r.organization_id = c.organization_id and r.account_id = c.account_id
          and r.event_kind = c.event_kind and r.event_id = c.event_id
          and r.event_kind = 'gym_notice'
          and ((r.status = 'skipped' and ((r.last_status_code is null and r.last_error_code is null) or ${FINAL_REFUSAL}))
               or (r.status = 'failed' and r.tries = 1))
          and exists (select 1 from pilot.announcements n
                       where n.organization_id = r.organization_id
                         and n.announcement_id = r.event_id::uuid
                         and n.active
                         and n.updated_at > r.next_try_at)
       returning r.send_id
     )
     select ((select count(*) from inserted) + (select count(*) from offered_again))::int as written`,
    [
      column((candidate) => candidate.organizationId),
      column((candidate) => candidate.accountId),
      column((candidate) => candidate.userType),
      column((candidate) => candidate.eventKind),
      column((candidate) => candidate.eventId),
    ],
  );
  return result?.written ?? 0;
}

/**
 * Reads one source from its checkpoint (less the overlap) to now, queues the
 * sends and moves the checkpoint on. The first sweep of a source only sets the
 * checkpoint, so events from before it existed are never sent.
 */
export async function sweepEmailAlertSource(source: EmailAlertSource): Promise<number> {
  // The database's clock, the one the events' own times come from.
  const clock = await queryOne<{ now: Date }>('select clock_timestamp() as now');
  if (!clock) throw new Error('EMAIL_ALERT_CLOCK_UNREADABLE');
  const to = clock.now;
  const checkpoint = await queryOne<{ swept_to: Date }>(
    'select swept_to from pilot.email_alert_checkpoints where event_kind = $1',
    [source.checkpointKey],
  );
  let written = 0;
  if (checkpoint) {
    const from = new Date(checkpoint.swept_to.getTime() - SWEEP_OVERLAP_MS);
    written = await enqueueEmailAlertSends(await source.candidates(from, to));
  }
  // Two replicas may sweep at once: the checkpoint only moves forward.
  await query(
    `insert into pilot.email_alert_checkpoints (event_kind, swept_to) values ($1, $2)
     on conflict (event_kind) do update
       set swept_to = greatest(pilot.email_alert_checkpoints.swept_to, excluded.swept_to),
           updated_at = clock_timestamp()`,
    [source.checkpointKey, to],
  );
  return written;
}

/**
 * Sends whose lease ran out. One whose claim never stamped send_started_at
 * never reached Graph: back to the queue, or failed if no try is left. One
 * whose claim did may have sent (the server stopped between the call and its
 * record): `unsure`, finished, never sent again (HALFSAVE-1, 19F-F1; Graph
 * sendMail has no idempotency key). Both codes are overwritten (no status,
 * LEASE_EXPIRED): the gym_notice re-offer (enqueueEmailAlertSends) depends on
 * it, since a refusal's codes kept from an earlier try would offer the notice
 * again. Returns how many went back or failed, and the ids that became unsure.
 */
export async function recoverExpiredEmailAlertLeases(): Promise<{ recovered: number; unsure: string[] }> {
  const rows = await query<{ send_id: string; status: string }>(
    `update pilot.email_alert_sends
        set status = case when send_started_at is not null then 'unsure'
                          when tries >= $1 then 'failed' else 'queued' end,
            finished_at = case when send_started_at is not null or tries >= $1 then clock_timestamp() end,
            next_try_at = clock_timestamp(),
            last_status_code = null,
            last_error_code = 'LEASE_EXPIRED',
            lease_token = null,
            lease_expires_at = null
      where status = 'sending' and lease_expires_at <= clock_timestamp()
      returning send_id, status`,
    [EMAIL_ALERT_MAX_TRIES],
  );
  return {
    recovered: rows.filter((row) => row.status !== 'unsure').length,
    unsure: rows.filter((row) => row.status === 'unsure').map((row) => String(row.send_id)),
  };
}

export interface ClaimedEmailAlertSend {
  readonly send_id: string;
  readonly organization_id: string;
  readonly account_id: string;
  readonly user_type: EmailAlertUserType;
  readonly event_kind: string;
  readonly event_id: string;
  readonly tries: number;
  readonly lease_token: string;
}

/** Claims up to `limit` due sends, oldest first, counting a try on each. */
export async function claimDueEmailAlertSends(limit: number): Promise<ClaimedEmailAlertSend[]> {
  return query<ClaimedEmailAlertSend>(
    `with due as (
       select send_id from pilot.email_alert_sends
        where status = 'queued' and next_try_at <= clock_timestamp()
        order by next_try_at, send_id
        limit $1
        for update skip locked
     )
     update pilot.email_alert_sends s
        set status = 'sending',
            tries = s.tries + 1,
            lease_token = gen_random_uuid(),
            lease_expires_at = clock_timestamp() + make_interval(secs => $2)
       from due
      where s.send_id = due.send_id
      returning s.send_id, s.organization_id, s.account_id, s.user_type, s.event_kind, s.event_id, s.tries, s.lease_token`,
    [limit, EMAIL_ALERT_LEASE_SECONDS],
  );
}
