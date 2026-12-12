-- Claim before send for the email alert (lane HALFSAVE-1, PR c; REVIEW-3P
-- 19F-F1; App Overwatch's ruling and GO on #2680: "no double send, and an
-- alert is never silently lost"; Q3 A on #2635: "status `unsure` in the send
-- log, never resent or re-offered").
--
-- WHY. A send cut off after Microsoft Graph took it went out twice: lease
-- recovery (emailAlertQueue.ts, recoverExpiredEmailAlertLeases) put every
-- expired `sending` row back in the queue whether or not its Graph call had
-- run, and the sender retried a timeout or 5xx that came after the call. Graph
-- sendMail has no idempotency key (its documentation lists only the
-- Authorization and Content-Type request headers), so the send log has to know
-- whether a claim reached the call.
--
-- WHAT THIS ADDS to pilot.email_alert_sends:
--   * send_started_at timestamptz, nullable, no default, no backfill: the
--     moment a claim was cleared to call Graph (emailAlertSender.ts stamps it
--     in the same UPDATE as its lease check, and calls Graph only after it).
--     Null on every existing row and on any row that never reached the call.
--   * a sixth status, `unsure`: the claim may have reached Graph and is not
--     known to have sent (a timeout, a 5xx or a crash after the stamp). It is
--     finished like sent, skipped and failed, is never claimed again (the claim
--     takes queued rows only) and never offered again (the gym-notice re-offer
--     takes skipped rows and one-try failed rows only).
--   * a queued row carries no send_started_at: a row back in the queue has not
--     started a send.
-- No address column, no content, no new person data: a row still holds who,
-- when, which event and its state.
--
-- THE TWO WIDENED CHECKS COME BACK UNDER NEW NAMES (_v2), the sanctioned
-- widening pattern (pilot-verify-schema.mjs drops a superseded name and expects
-- the new one). Each is replaced only when its _v2 name is missing, so a re-run
-- (the `all` chain re-runs this file every release) reads the catalog and
-- changes nothing.
--
-- APPLY THIS BEFORE THE CODE THAT STAMPS THE COLUMN. Without the column the
-- sender's stamp fails, the row stays claimed and its lease recovery re-queues
-- it: no mail goes out, and none goes twice.
--
-- ROLLING BACK THE CODE AFTER THIS MIGRATION (a rollback, or old replicas
-- during a rolling deploy): the old lease recovery puts an expired `sending`
-- row back to `queued` without clearing the stamp, which the queued-unstarted
-- CHECK refuses, so the old sweep throws every tick and that replica sends no
-- alert (none goes twice). Before rolling the code back, run:
--   update pilot.email_alert_sends set status = 'unsure', finished_at = clock_timestamp(),
--     lease_token = null, lease_expires_at = null, last_status_code = null,
--     last_error_code = 'LEASE_EXPIRED'
--   where status = 'sending' and send_started_at is not null;
--   update pilot.email_alert_sends set send_started_at = null
--   where status = 'failed' and tries = 1 and send_started_at is not null;
-- (the second lets the old gym-notice re-offer queue a refused try again).
--
-- No begin;/commit; here: the runner
-- (apps/web/scripts/pilot-apply-email-alert-send-started-migration.mjs) opens
-- the transaction and sets its lock timeout.
--
-- DEPENDS ON pilot.email_alert_sends (the email-alert-sends migration).

do $$
begin
  if to_regclass('pilot.email_alert_sends') is null then
    raise exception 'EMAIL_ALERT_SEND_STARTED_NOT_READY: pilot.email_alert_sends does not exist -- apply the email-alert-sends migration first';
  end if;
end;
$$;

-- The stamp, only when it is missing.
do $$
begin
  if exists (
    select 1 from pg_attribute
     where attrelid = to_regclass('pilot.email_alert_sends')
       and attname = 'send_started_at' and not attisdropped
  ) then
    return;
  end if;
  alter table pilot.email_alert_sends
    add column if not exists send_started_at timestamptz null;
end;
$$;

-- The status list, with `unsure`.
do $$
begin
  if exists (
    select 1 from pg_constraint
     where conrelid = to_regclass('pilot.email_alert_sends')
       and conname = 'pilot_email_alert_send_status_v2_check'
  ) then
    return;
  end if;
  alter table pilot.email_alert_sends
    drop constraint if exists pilot_email_alert_send_status_check;
  alter table pilot.email_alert_sends
    add constraint pilot_email_alert_send_status_v2_check
    check (status in ('queued', 'sending', 'sent', 'skipped', 'failed', 'unsure'));
end;
$$;

-- Finished: `unsure` is finished.
do $$
begin
  if exists (
    select 1 from pg_constraint
     where conrelid = to_regclass('pilot.email_alert_sends')
       and conname = 'pilot_email_alert_send_finished_v2_check'
  ) then
    return;
  end if;
  alter table pilot.email_alert_sends
    drop constraint if exists pilot_email_alert_send_finished_check;
  alter table pilot.email_alert_sends
    add constraint pilot_email_alert_send_finished_v2_check
    check ((status in ('sent', 'skipped', 'failed', 'unsure')) = (finished_at is not null));
end;
$$;

-- A queued row has not started a send.
do $$
begin
  if exists (
    select 1 from pg_constraint
     where conrelid = to_regclass('pilot.email_alert_sends')
       and conname = 'pilot_email_alert_send_queued_unstarted_check'
  ) then
    return;
  end if;
  alter table pilot.email_alert_sends
    add constraint pilot_email_alert_send_queued_unstarted_check
    check (status <> 'queued' or send_started_at is null);
end;
$$;

-- Its comment, only when it differs (COMMENT ON takes a lock on the table too).
do $$
declare
  wanted constant text := 'When this claim was cleared to call Microsoft Graph (emailAlertSender.ts, in the same UPDATE as its lease check). Null on a row that never reached the call. A claim that reached it and is not known to have sent ends as unsure and is never sent again (HALFSAVE-1, 19F-F1).';
begin
  if col_description(
       to_regclass('pilot.email_alert_sends'),
       (select attnum from pg_attribute
         where attrelid = to_regclass('pilot.email_alert_sends') and attname = 'send_started_at' and not attisdropped)
     ) is distinct from wanted then
    execute format('comment on column pilot.email_alert_sends.send_started_at is %L', wanted);
  end if;
end;
$$;
