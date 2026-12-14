-- Capture session joins (lane VIDSTATE-1, PR b, finding 11E-F3; plan PR #2676,
-- OVERWATCH GO with its three conditions).
--
-- WHY. A coach who JOINED another coach's recording session by its code was
-- not put back in it after a reload: the capture page asks for "my open
-- session" (GET /api/pilot/video/capture-session?mine=1), and that read could
-- only find a session the caller STARTED, because a join was never recorded
-- (captureSessions.ts findMyOpenSession).
--
-- WHAT. One new table, additive; no existing table changes. A row says which
-- staff account joined which recording session, and when (refreshed on a
-- re-join). It holds no athlete, footage, take or participant reference: the
-- join code stays correlation, not authorization, and this row grants nothing.
-- Who may join is decided by the route exactly as before.
--
-- HOW IT CLEARS. The read returns only OPEN sessions, so a finished session's
-- row is never returned. A row goes with its session (ON DELETE CASCADE on the
-- composite key) and with its account (ON DELETE CASCADE on account_id), so
-- the deleted-data purge (pilot-cleanup-deleted-data.mjs), which deletes an
-- account row, is never blocked by it (GO condition 1).

create table if not exists pilot.recording_session_joins (
  organization_id text not null,
  recording_session_id text not null,
  account_id text not null,
  joined_at timestamptz not null default now(),
  constraint recording_session_joins_pkey primary key (recording_session_id, account_id),
  -- Composite, so a join row can only name a session of its own organization.
  constraint recording_session_joins_session_fk
    foreign key (organization_id, recording_session_id)
    references pilot.recording_sessions(organization_id, recording_session_id)
    on delete cascade,
  constraint recording_session_joins_account_fk
    foreign key (account_id)
    references pilot.accounts(account_id)
    on delete cascade
);

-- The reload read: this account's joins in this organization, newest first.
create index if not exists idx_recording_session_joins_account
  on pilot.recording_session_joins(organization_id, account_id, joined_at desc);
