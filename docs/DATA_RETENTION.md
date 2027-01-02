# PPBF Data Retention and Deletion Policy

**Effective date:** 2026-08-06  
**Last updated:** 2026-09-29  
**Policy owner:** Organization Admin (enforcement), Platform Owner (policy changes)

**What is built (checked 2026-09-29; OD-2026-09-28-008; Jason 2026-09-29, "10 C" and "1A").**
Deletion is an organization-admin API, `DELETE /api/pilot/admin/data-deletion`
(`apps/web/app/api/pilot/admin/data-deletion/route.ts`), the `/admin/data-deletion` screen
over it (`apps/web/app/admin/data-deletion/page.tsx`, door "Data Deletion" in the office),
and the cleanup job in Method 1. Scope A: the person's record is marked deleted, their login
closes and anyone signed in as them is signed out. Scope B: everything tied to the athlete is
marked deleted at the same moment -- see *What deletion marks* below for exactly what, what it
leaves, and why. Still **NOT BUILT**: a preview of what will be deleted, a 1-year restore, and
a compliance report. Deletion erases no stored file. The cleanup job, when it purges an
athlete, deletes that athlete's video rows, their video files and the athlete's portrait file
(*Stored files*, below); any other stored file is **not erased**, and whether the storage
account removes files on its own is **UNVERIFIED**.

## Overview

This policy defines how long PPBF retains data about minors and their families, why retention is necessary, and how data is deleted when it reaches the end of its useful life.

**Principle:** Data minimization. PPBF collects and retains minors' personal data only for legitimate operational and legal purposes. Once that purpose is fulfilled or the relationship ends, data is deleted.

**Compliance scope:**
- FERPA (US Family Educational Rights and Privacy Act)
- COPPA (US Children's Online Privacy Protection Act)
- GDPR (EU General Data Protection Regulation, if applicable)
- State-level education and youth-serving organization privacy laws

## Data Categories and Retention Windows

**What enforces these today:** three windows only. The cleanup job (Method 1) hard-deletes
athlete rows 2 years after `deleted_at` (the table below says 1 year for the athlete record)
and guardian accounts 1 year after (2 years for a guardian with a safeguarding-flagged SHADOW
chat: `SAFEGUARDING_CHAT_RETENTION`, *Safeguarding-flagged SHADOW chats* below), but only when a
person dispatches it with `apply=APPLY`;
and it deletes public interest-form inquiries 12 months after they were sent on its own,
every night (`apps/web/scripts/pilot-cleanup-deleted-data.mjs`, `ATHLETE_RETENTION`,
`ACCOUNT_RETENTION`, `SAFEGUARDING_CHAT_RETENTION`, `INQUIRY_RETENTION`; *Public interest-form inquiries*, below). No job
enforces the other windows below, and nothing sets `deleted_at` at age 18.

### Athletes

| Data Type | Retention Window | Reason | Deletion Trigger |
|---|---|---|---|
| Athlete record (name, DOB, contact info) | Until relationship ends + 1 year | Legal/accounting; insurance claims may arise 1 year later | Athlete withdraws or turns 18 + 1 year |
| Athlete photos/videos | Until relationship ends + 2 years | Safeguarding: visual evidence of consent, condition at withdrawal | Athlete withdraws or turns 18 + 2 years |
| Medical records (intake form) | Until relationship ends + 3 years | Legal: state athletic commission requirements | Athlete withdraws or turns 18 + 3 years |
| Training notes (sessions, observations) | Until relationship ends + 2 years | Safeguarding: coach observations may be needed for incidents | Athlete withdraws or turns 18 + 2 years |
| Waivers and consent forms | Until relationship ends + 3 years | Legal: liability defense window | Athlete withdraws or turns 18 + 3 years |
| Injury records (`pilot.athlete_injuries`) | Period not yet ruled | -- | Not yet ruled |
| Training holds (`pilot.training_holds`) | Period not yet ruled | -- | Not yet ruled |
| Sparring exposure and contact stage (`pilot.sparring_exposure`) | Period not yet ruled | -- | Not yet ruled |
| Coach-set contact caps (`pilot.athlete_contact_caps`) | Period not yet ruled | -- | Not yet ruled |
| Coach-set minor limits: heat minutes, max % body-weight cut, supervision (`pilot.athlete_minor_limits`) | Period not yet ruled | -- | Not yet ruled |
| Staff notes on a session or on an athlete in a session run, in the author's name (`pilot.session_staff_notes`; removed notes keep their row with `deleted_at`) | Period not yet ruled | -- | Not yet ruled |
| Who a coach marked present in a session run (`pilot.session_run_athletes`; a mark taken back keeps its row with `removed_at`; session detail, not attendance) | Period not yet ruled | -- | Not yet ruled |
| Coach-written physical capacity notes, plain text (`pilot.athlete_capacity_notes`; a withdrawn note keeps its row with `deleted_at`) | Period not yet ruled | -- | Not yet ruled |
| Coach-recorded rest or away days, no reason recorded (`pilot.athlete_rest_marks`; an undone mark keeps its row with `cleared_at`) | Period not yet ruled | -- | Not yet ruled |
| Who on the staff marked that they reached out to an athlete on the stopped-coming list, and when, and who ended the mark, when and how (taken back, or replaced when the athlete came back and stopped again); no note recorded (`pilot.athlete_reached_out_marks`; one row per mark; a mark stays after the athlete comes back until it is replaced (the app takes back only a mark made since their last day they came), and an ended mark keeps its row with `cleared_at` and `cleared_kind`; they leave with the athlete row by cascade when the purge deletes it; when the purge deletes an account, its id is cleared from the marks and the time is kept, but the purge deletes only guardian accounts and a staff account is never hard-deleted, so the staff ids of who marked and who ended a mark (often an email address) stay until the athlete row goes; lane W4-6) | Period not yet ruled | -- | Not yet ruled |
| Who on the staff marked a family barrier report handled, and when, and who took the mark back and when; no note recorded (`pilot.barrier_report_handled_marks`; one row per mark, one current mark per report for the whole gym; a mark taken back keeps its row with `cleared_at` and `cleared_kind`, and marking again is a new row; the marks leave with their report row by cascade, and so with the athlete row when the purge deletes it; when the purge deletes an account, its id is cleared from the marks and the time is kept, but the purge deletes only guardian accounts and a staff account is never hard-deleted, so the staff ids of who marked and who took a mark back (often an email address) stay until the report goes; families never read them; lane COACHNEED-1) | Period not yet ruled | -- | Not yet ruled |
| Mental skills log: self-talk cues, imagery (`pilot.athlete_mental_skill_entries`) | Period not yet ruled | -- | Not yet ruled |
| Video clip tags (`pilot.video_clip_tags`) | Period not yet ruled | -- | Not yet ruled |
| Check-in body mass (`pilot.shadow_formula_observations`, kind `body_weight`, since #1199; no table of its own) | Period not yet ruled | -- | Not yet ruled |
| Issued workouts: the block, order, scale level, contact level and coach note of each step of a workout template issued to an athlete, and the random request key of the press that issued it when the screen sent one (`pilot.workout_issues`, `pilot.workout_issue_steps`; they leave with the athlete's assignments, by cascade) | Period not yet ruled | -- | Not yet ruled |
| Standing height, coach-entered, one row per reading; a correction is a new row naming the reading it replaces (`pilot.athlete_heights`; append-only, it leaves with the athlete row by cascade when the purge deletes it) | Period not yet ruled | -- | Not yet ruled |
| Pain report note and review: the athlete's optional note on their own pain report (500 characters at most), its safety-scan verdict (admins only, or coaches may read it), and which staff account marked the report reviewed and when (`pilot.shadow_near_misses` columns `athlete_note`, `athlete_note_admin_only`, `reviewed_by_account_id`, `reviewed_at`; added 2026-11-23, DR-25). They leave with the athlete row by cascade when the purge deletes it; the reviewer is cleared when that account is deleted, and the time is kept. The purge's name scrub (`scrubGymNotes`) reaches the note from PR 2 of DR-25 (Overwatch Q6 A on #2135); until that merges, a purged person named in another athlete's note stays named there | Period not yet ruled | -- | Not yet ruled |
| Family threads: a message a guardian starts to the coach about their own child, the staff replies under it, and the guardian writing again in that thread (2000 characters each), with the first time each was read by the other side (`pilot.family_thread_posts`, `pilot.family_thread_reads`; added 2026-11-25, W4 item 4). Append-only. They leave with the athlete row by cascade when the purge deletes it; a post stays, detached, when its author's account row is purged (D-9), and a read goes with its reader's account row. The purge's name scrub (`scrubGymNotes`) does not reach these posts, as it does not reach the other family message tables today | Period not yet ruled | -- | Not yet ruled |

The rows above from injury records down name tables added or extended for athlete data that no window has been
ruled for yet (2026-10-04; minor limits added 2026-10-07; staff session notes and capacity notes 2026-10-09; issued workouts 2026-10-11; heights 2026-10-18; pain report note and review 2026-11-23; family threads 2026-11-25). They are listed so the gap is visible, not filled; the periods are
the owner's decision.

### Guardians/Parents

| Data Type | Retention Window | Reason | Deletion Trigger |
|---|---|---|---|
| Parent/guardian account | Until all linked children turn 18 + 1 year | Legal: authority over minors expires at age of majority | Last linked child turns 18 + 1 year |
| Parent contact info | Until relationship ends + 1 year | Operational: contact for emergencies, school events | Parent requests removal or last child withdraws + 1 year |
| Parent messages/communications | Until relationship ends + 1 year | Operational: record of requests, decisions | Relationship ends + 1 year |
| Consent records (photo/video) | Until child turns 18 + 3 years | Legal: proof of consent was obtained and when | Child turns 18 + 3 years |

### Organization Staff

| Data Type | Retention Window | Reason | Deletion Trigger |
|---|---|---|---|
| Coach/staff account | Duration of employment + 3 years | Legal: employment records, incident investigation | Staff leaves organization + 3 years |
| Display name the gym typed for a coach or staff member, one per gym (`pilot.account_profiles.staff_display_name`, added 2026-10-19; leaves with the account row by cascade) | As the coach/staff account | Operational: names the person on athlete and family screens | As the coach/staff account |
| Coach observations about athletes | Duration of employment + 2 years | Safeguarding: historical context for investigations | Staff leaves + 2 years |

### System Records

| Data Type | Retention Window | Reason | Deletion Trigger |
|---|---|---|---|
| Audit logs | 7 years | Legal: SOX compliance, incident investigation window | Created 7 years ago |
| Session tokens | 30 days after expiration/revocation | Forensic window: debug session issues | Expired, or revoked, 30 days ago (`SESSION_TOKEN_RETENTION_DAYS`). Deleted by `.github/workflows/session-token-cleanup.yml` (`npm run session:cleanup`), nightly at 07:50 UTC or by dispatch with `apply=APPLY`. **The scheduled run only reports the count** until the repository variable `PPBF_SESSION_CLEANUP_SCHEDULED_APPLY` is `true`. |
| Deleted account logs | 1 year | Forensic window: prove what was deleted and when | Deletion logged 1 year ago |
| Email alert switch, one row per person per gym: user type (staff, parent or adult athlete), on or off, when it was last turned on and off; for an athlete 18 or over only, the address they typed, the hash of its confirm code with its expiry and try count, and the confirmed address (`pilot.email_alert_switches`, added 2026-11-25, lane W4-1 EM-1). Staff and parents' alerts go to their sign-in address, which this table has no column for; **but the account id is usually that address**: an invite with no account id (the admin console's invite sends none) gives staff and parents their address as their account id (`staffProvisioning.ts`), and a guardian move does the same (`guardianLoginMove.ts`), so their row carries it, as every table keyed by account does. The row leaves by cascade when its gym's row, its account row or the person's membership of that gym is deleted. Of the accounts: a parent account is hard-deleted by the purge (Method 1), taking its row; an athlete login is kept and retired by the purge, not deleted, so the cascade never fires for it: the purge deletes that login's rows itself, in every gym, address included, in its athlete-login branch (Overwatch's answer A on #2168, EM-2b-1; counted as `email_alert_switches_deleted` in its log and audit row; pinned by `emailAlertSwitchPurge.pg.test.ts`), and a purged child's old login that has become a coach's or a guardian's keeps its row; a staff account is never hard-deleted, and its row stays with no address column filled, holding its account id (which can be the address, above), on/off and times. A soft-deleted account, or a membership switched off (the app switches memberships off rather than deleting them), keeps its row; the sender (EM-3, not built yet) is planned to send only to an active, not-deleted account with an active membership in that gym | Period not yet ruled | -- | Not yet ruled |
| The gym's choice of which events send the email alert, one row per gym, user type and event the organization admin has set: ticked or not, which admin set it and when (`pilot.organization_email_alert_events`, added 2026-11-25, lane W4-1 EM-5; no row means ticked). A gym setting: no member's data, and the only person named is the admin who set it, by account id (which is usually their sign-in address). The rows leave by cascade when the gym's row is deleted. Staff accounts are never hard-deleted (the purge deletes parent accounts only), so the setter stays; were an admin's account row deleted, the key would clear `set_by_account_id` and keep the rows | Period not yet ruled | -- | Not yet ruled |
| Email alert send log, one row per gym, person, event kind and event row, to be written only for a person whose switch is on and whose gym has that event ticked (the sender's rule, EM-3b; nothing in the table enforces it): the user type, the event's kind and row id (a UUID), the send's state (queued, sending, sent, skipped with its reason, or failed), the try count, the next try time, the last HTTP status and error code, and when it was made and finished; and how far the sweep has read each event kind (`pilot.email_alert_sends`, `pilot.email_alert_checkpoints`, added 2026-11-25, lane W4-1 EM-3). No address column and no content: the address is read at send time and the email says only "open the app". **The account id is usually the person's sign-in address:** an invite with no account id (the admin console's invite sends none) gives staff and parents their address as their account id (`staffProvisioning.ts`), and a guardian move does the same (`guardianLoginMove.ts`), so their rows carry it, as every table keyed by account does. A send row leaves by cascade when its gym's row, its account row or the person's membership of that gym is deleted. Of the accounts: a parent account is hard-deleted by the purge (Method 1, a manual `apply=APPLY` run) once its account retention window has passed (later for a guardian held for safeguarding chats), taking its rows; an athlete login is kept and retired by the purge, and a staff account is never hard-deleted, so their rows stay; a soft-deleted account, or a membership switched off, keeps its rows. A row that stays holds the account id, gym, user type, event kind and id, status, skip reason (which can say the person's sign-in was off or they were no longer offered alerts) and times. The event id is not a foreign key (the events live in several tables), so a purged event leaves its id here. The checkpoints hold no person data. **Not kept elsewhere:** the sending mailbox keeps a Sent Items copy of each sign-in email (`graphMailer.ts`, `saveToSentItems: true`), but not of the alerts (Overwatch's answer A on #2159, comment 7156123233: EM-3b sends them with `saveToSentItems: false`), so the send log is the one record of an alert | Period not yet ruled | -- | Not yet ruled |
| Safeguarding-flagged SHADOW chats (`pilot.shadow_human_review_queue` rows and the conversation they point at) | 2 years after the person's deletion, identified; then de-identified, not deleted (Jason 2026-10-07: "2 years after deletion (Recommended)") | Safeguarding: the chat may be the record that a child was at risk (same reason as training notes) | Person's `deleted_at` + 2 years. **The 2-year hold is enforced, and the de-identification at the person's purge.** A guardian with any `pilot.shadow_human_review_queue` row (whatever its status) is not purged at the 1-year account window: `scripts/pilot-cleanup-deleted-data.mjs` holds the account (the review entries, the guardian's own conversations, the guardian record) until `deleted_at` + 2 years, and every run reports the held count as `guardians_held_for_safeguarding_chats`. At 2 years the guardian is purged: their review entries and the flagged conversations they point at are **de-identified** (one token for both; the summary and title replaced, metadata cleared, the person's own messages deleted, SHADOW's replies kept with the person's known names scrubbed). A flagged conversation of someone with no name on record cannot be scrubbed and is deleted; their unflagged conversations are deleted. `subject_deleted_at` (shadow-deidentify-keys migration) is still written by nothing, so no entry is held past the person's own purge. **Not held:** a flagged conversation that is about a child (`athlete_id` set) is deleted with that child at the child's own `deleted_at` + 2 years, which can come before the guardian's hold ends; the guardian's review entry stays. Whether a guardian's flag should hold a child's record is not decided. The athlete's own flagged chats coincide with the 2-year athlete purge. A flagged chat a member deletes while still a member is held two years from that deletion, then de-identified by an `apply=APPLY` run (*SHADOW chats a member deletes*, below). Purges run only on a manual `apply=APPLY` dispatch. |
| Web push browser, one row per browser a person turned push on in, per gym: the gym, the account, the user type it was saved under (staff, parent or adult athlete), the push service's endpoint address for that browser, the browser's public key and its auth secret (a secret: the store, WP-1b #2236, is never to log, audit or show it), and when it was turned on and last saved; a column for the hash of a per-browser key held in a cookie, filled only if Jason answers QB B on #2228 (Logout ends push on that device); no user agent, device name or IP (`pilot.push_subscriptions`, added 2026-11-27, lane W5-WP WP-1a). One person per browser: turning push on moves a browser to whoever turned it on, in any gym (WP-1b #2236). **The account id is usually the person's sign-in address**, as on the email alert switch row above. The row leaves by cascade when its gym's row, its account row or the person's membership of that gym is deleted, when the person turns push off on that browser, when they no longer have an alert user type there (`emailAlertUserTypeFor`: an athlete under 18, say), at their next look or save, and when they save an eleventh browser in that gym, the least recently saved one (WP-1b #2236); and when the push service says the browser is gone (404 or 410): the sender (WP-2b-2b) deletes that person's rows of that browser in every gym, with an audit row in each that holds no endpoint. A parent account is hard-deleted by the purge (Method 1), taking its rows; an athlete login is kept and retired by the purge, so the cascade never fires for it: the purge deletes that login's rows itself, in every gym, endpoint and keys included, in its athlete-login branch (QG A on #2228, WP-2b-1; counted as `push_browsers_deleted` in its log and audit row; pinned by `pushSubscriptionPurge.pg.test.ts`), and a purged child's old login that has become a coach's or a guardian's keeps its rows; that login's push send rows stay (next row). No screen saves a row before the purge covers it: WP-3, the screen that calls the save route (PUT `/api/pilot/push/subscription`, WP-1b #2237, which refuses everyone until the push keys are set), does not merge until that line is on `main` (QH A on #2228); a staff account is never hard-deleted, and its rows stay. A soft-deleted account, or a membership switched off, keeps its rows; the sender (WP-2b-2b) sends to neither: it asks the person's sign-in, membership and gym again before every push | Period not yet ruled | -- | Not yet ruled |
| Web push send log, one row per gym, person, event kind and event row: who, the user type, which event (its kind and row id), the send's state (queued, sending, sent, skipped with the reason, or failed), its try count, the last status code and error code, and when (`pilot.push_alert_sends`, added 2026-11-27, lane W5-WP WP-1a); with `pilot.push_alert_checkpoints`, which holds how far the sweep has read each event source and no person data. No content and no browser address: the pop-up says only "Open the app". **The account id is usually an address**, as above. Rows leave by cascade as the push browser rows do; an athlete login and a staff account are not hard-deleted, so their rows stay. The event id is not a foreign key, so a purged event leaves its id here | Period not yet ruled | -- | Not yet ruled |

### Public interest-form inquiries

What someone sends through the interest form on the public site (`pilot.public_interest_submissions`:
name, email, phone, who they are, program, contact preference, message, the sending IP).

| Data Type | Retention Window | Reason | Deletion Trigger |
|---|---|---|---|
| Interest-form inquiry | 12 months from when it was sent | Operational: answering the person about our programs | `created_at` older than 12 months |

The promise on `/privacy` (`apps/web/app/privacy/page.tsx`): "We keep it for 12 months, then
delete it, unless you join." Jason, 2026-10-06 (relayed by overwatch): "Delete all after 12 mo".
So every inquiry goes at 12 months, whatever its review state (`new`, `contacted`, `archived`)
and whether or not the person joined. Someone who joins has a member record; the inquiry is not
part of it, and nothing links the two.

**Enforced by** the cleanup job (Method 1), **on its own, every night.** Jason, 2026-10-07
(OD-2026-10-07-010, question 2): "Nightly deletes enquiries itself" -- the nightly run deletes
public enquiries older than 12 months on its own, with a cap per run; people's records stay
manual. The scheduled run sets `PPBF_RETENTION_APPLY_INQUIRIES=true`, the script's narrower
switch (mode `inquiries_only`): it deletes due inquiries, oldest first, at most `max_rows` (50)
a night, and writes the `data_purged` audit row; the family windows are counted and reported
exactly as a dry run reports them, and the purge of people's records is never entered. A
person can run the same narrower mode by dispatching with `apply=APPLY_INQUIRIES`. A full
`apply=APPLY` dispatch deletes inquiries too, as before.

An inquiry is due when `created_at < now() - interval '12 months'`. Inquiries never make a run
refuse: under a full apply the `max_rows` cap is measured on families, and inquiries are
deleted oldest first into whatever room the families leave under it; under the nightly mode
no family is removed, so inquiries get the whole cap. Any still due are reported as
`inquiries_deferred` and go on the next run, so a backlog from the public form can neither
block a family's purge nor become undeletable. The log and the audit row carry counts only
(`inquiries`, `inquiries_deleted`, `inquiries_deferred`, and in the nightly mode `people_due`),
never what anyone wrote. An inquiry can outlive 12 months by at most the nights a backlog
larger than the cap takes to drain.

### SHADOW chats a member deletes

The Delete beside a SHADOW chat, and an organization admin completing a member's request to
clear their SHADOW conversation history (the compliance center's queue), act at once, in one
transaction (`deleteOwnConversation` and `completeShadowDataDeletionRequest`,
`apps/web/src/server/pilot/shadowConversations.ts`; the steps are
`apps/web/src/server/pilot/shadowConversationDeidentify.ts`). Before lane HF7 both only set
`deleted_at` and nothing ever removed the rows. The rulings are Jason's for the final purge of
a person (OD-2026-10-06-012: "delete any thing that personally Identifys the person but we keep
data that male the Ai and ML bette3r"; OD-2026-10-06-023 Q1 "Delete theirs, keep AI replies
(Recommended)", Q2 "Keep until retention ends (Recommended)"; OD-2026-10-06-027 Q14 "2 years
after deletion (Recommended)"), applied to a member's own deletion under OD-2026-10-13-013.

- **A chat that is not flagged is cleared now.** The member's own messages are deleted.
  SHADOW's replies are kept under a one-off `anon_<uuid>` token, stored nowhere else, with these
  names replaced by `[name]`: the member's own (the login when it is an email, the login email,
  ring name, staff name, guardian-record name, volunteer-record name, labelling-station name, the
  byline on a lesson they wrote, the name they sign gym notices and chalkboard lines with, read
  from the post's audit row because a notice or chalkboard line has no account); for each athlete
  that is theirs (their own athlete record, the children their guardian record is linked to, the
  athlete the chat is about), the athlete record's full name and the ring names on that athlete's
  logins; and those athletes' guardians' guardian-record names. That is, for the member: the names
  stored against their account in the chat's gym today, and every byline they typed under it there
  (a lesson's, or a notice's or chalkboard line's as its post audit row records it; old ones
  included); an earlier value of any other name is not read. The same method and limits as the
  purge's `namePattern`: each part of a name two characters or longer, split on whitespace and
  `,.'’()-` (not on `_`, so a login's `_`-joined parts stay; a name holding an `@`, an email or
  not, gives itself whole and its part before the first `@`, not what follows it on its own unless
  no letter or digit comes before the `@` ("@coachj" gives "coachj"), so a domain quoted alone
  stays, and so does a handle such as the "jsmith" in "Jason (@jsmith)"), is blanked wherever it
  stands as a word, so any name read that carries a title, a role word or an article (a byline or
  staff name such as "Coach Jason" or "The Board", a ring name such as "The Hammer", a login such
  as "coach.dave@…") blanks that word throughout the member's kept replies too. Any other name a
  reply holds stays: another athlete it mentions (a sibling or a teammate keeps their name, except
  a part shared with a scrubbed name, such as a sibling's surname), an athlete's or guardian's
  login or login email, a guardian's ring name, an emergency contact, a guardian record's email, a
  coach's or other staff member's name (other than the member's own names listed above), a name on
  record only elsewhere (a waiver signer, a physician, another gym), an earlier name of the
  member's or of an athlete of theirs, after a rename, copied onto another record (a recognition,
  a 1% Club nomination or vote, a floor plan) or kept in the audit log where an admin set it, a
  notice signature whose post audit row was not written or records no poster, a nickname never
  recorded, a misspelling; so does anything else a reply restates (a school, a town, a number).
  Kept times are the day, not the moment (an exact time
  would line the kept rows up with the member's own). What is kept takes **new ids**: a new conversation id
  and new message ids, so nothing that copied the old ones joins it (a background reply's id is
  a hash of its job's id; an escalation or an audit row can hold the conversation's). The
  session takes the token, a fixed title and `deidentified_at`. The joins from the member's own
  rows are cut: the evidence claims and citations go; a feedback row that rated a reply loses its
  link to it (a pending review of it leaves the queue, undecided, because approve and reject
  find it through the reply by account); learning-event, effectiveness and learning-loop research
  rows lose the reply's id; the chat's background jobs are deleted, whatever their state (a job
  still running then has nothing to complete). With no usable name on record the chat is deleted
  whole. Each cleared chat has its own token.
- **A flagged chat is kept intact and identified** for two years after its deletion, hidden from
  the member. Flagged means a review entry (`pilot.shadow_human_review_queue`)
  points at it, whatever its status, or a safety escalation does (`pilot.safety_escalations`,
  `metadata.conversation_id`, matched whatever its case: a SHADOW disclosure's escalation is
  filed with the conversation's id even when its review entry was capped or failed). A session with
  `subject_deleted_at` set (the column the purge's hold reads; nothing writes it today) is held
  too, and the script leaves it to the purge. The office's read of the one flagged
  exchange (OD-2026-10-07-009 ruling 4) keeps working. The member sees the same words either
  way, so a member is never told a chat was flagged. A safeguarding review entry cannot be told
  apart, in the table, from the operational entry written when the Library holds no evidence; such
  a chat is held too (the hold errs toward keeping, as the purge's guardian hold does), and the
  office's words say "flagged for review" for that reason.
- **The retention script ends the hold, on a full APPLY only.**
  `scripts/pilot-cleanup-deleted-data.mjs` (`clearMemberDeletedChats`) clears, the same way, a
  flagged chat a member deleted more than two years ago, and any unflagged chat a member deleted
  before this change (a delete then only set `deleted_at`; a flagged one waits its two years like
  any other). The review entries that point at a cleared flagged chat take the chat's token, a
  fixed summary, empty metadata and a new id, and follow it to its new id; they keep their
  category, severity, status and reviewer, with their times at day precision. The office's
  recorded reads of the exchange (`pilot.audit_events`, never purged) and any escalation stay, as
  the review and safety records, and hold none of the kept ids; but the reviewer, the day and the
  severity of a kept entry can be matched against them to point back to the member (the person
  purge's de-identified entries keep the same fields). A chat that is a deleted person's (account
  `deleted_at` set, an athlete login whose athlete is deleted, or a chat about a deleted athlete,
  which `markAthleteTiedRecords` stamps with the athlete's deletion time) is left to that person's
  purge. The nightly run counts them (`member_deleted_chats_due`) and touches nothing
  (OD-2026-10-07-010: "people's records stay manual"); a dry run rehearses and rolls back
  (`member_deleted_chats_due`, `would_clear_member_deleted_chats`). They take the room the
  families leave under `PPBF_RETENTION_MAX_ROWS`, oldest deletion first, and never trip the
  refusal; the rest wait (`member_deleted_chats_deferred`). The applied run and its audit row
  count `member_deleted_chats_cleared`.
- **The office completing a request reaches every chat on the account**, including one about an
  athlete who has since been deleted: the member asked. A search of
  `docs/current/OWNER_DECISIONS.md` on 2026-11-21 (for "SHADOW chat", "SHADOW conversation" and
  "AI chat" beside retention words) found no ruling that holds an unflagged SHADOW chat for an
  athlete's retention window; Overwatch accepted reviewer A's S2 on #2062 as reasoned. The
  script, which acts without a request, leaves such a chat to the athlete's purge.
- **Completing the request also clears what the person typed into their memory corrections**
  (`corrected_value` set to null on their corrections in that gym, in the same transaction).
  Each correction's record is kept: key, action, status and dates. That record is what stops a
  forgotten fact being learned again (ruling D1). The completion, its audit row and the admin's
  notice count them (`correction_texts_cleared`). Jason, Q4 A on #2458; lane FIX-PRIV item 5.
- **Not reached by a member's delete**, so the screens do not claim it: the research row an
  unanswered question was filed as (keyed by account and text, not by chat), the member's own
  feedback comments and memory corrections, SHADOW's remembered facts about them, evidence
  bundles (a hash of each question, no text), the day a kept reply was written, and the nightly
  database backups. Those go at the person's own purge or age out.
- **Races it cannot close:** the rows that flag a chat are written after the exchange they are
  about, in their own statements: the chat route writes its review entries and a disclosure's
  safety escalation at the end of the request (`app/api/pilot/shadow/chat/route.ts`); the job
  processor stores a background answer, completes its job, then writes that answer's
  response-safety entry (`shadowJobProcessor.ts`). A clear in that gap -- the member deleting from
  another tab or device, or from the same page while a background job it queued runs (the page
  disables Delete only while its own request is in flight), or the office completing a request --
  clears the chat as not flagged: the words are gone before the row that would have held them
  arrives. A review entry that arrives later is still kept, without the chat (`queueHumanReview`
  retries without the conversation on that foreign key) and, having no chat for the sweep to
  follow, stays identified until the person's own purge, as the escalation and the office's
  recorded reads do; an escalation is filed naming an id that no longer exists; a job whose row
  was deleted before it completed has nothing to complete, so its response-safety entry is not
  written. Closing it means writing those rows with the exchange, outside this lane's files.

The two copies of the clearing steps (the app's and the script's) are held equal by
`shadowConversationDeletion.pg.test.ts` (T7) and `shadowNamePattern.test.ts`.

## How Data Gets Deleted

### Method 1: Automatic Deletion (Background Process)

A GitHub Actions workflow (`.github/workflows/retention-cleanup.yml`) runs the
script `npm run pilot:cleanup-deleted-data` (`apps/web/scripts/pilot-cleanup-deleted-data.mjs`)
every night at 07:40 UTC. The scheduled run deletes **expired public
interest-form inquiries only** (mode `inquiries_only`, *Public interest-form
inquiries*, above) and, for people's records, reports what it would delete
and hard-deletes nothing. Actually deleting a withdrawn family's records
requires a human to manually dispatch the same workflow with the `apply`
input set to the literal string `APPLY` (`APPLY_INQUIRIES` runs the nightly
mode by hand; any other value, including the default `DRY_RUN`, is a dry run);
the dispatch also lets the operator cap the run with `max_rows`. This is
deliberate — retention windows for people are measured in years, so waiting
a day for a human to confirm the numbers look right costs nothing, while an
automatic purge of a child's records that is wrong is unrecoverable. The
dry run's output says which is which: `nightly_deletes_inquiries` is what the
next scheduled run removes on its own, `apply_needed_for` what waits for a
person.

**Preconditions:**
- Data must have a `created_at` or `deleted_at` timestamp
- Data must be explicitly marked for deletion (e.g., account `deleted_at` is not null)
- Soft-delete (marking `deleted_at`) happens before hard-delete (removal from database)
- Exception: interest-form inquiries have no soft delete; they are due 12 months after
  `created_at` (*Public interest-form inquiries*, above)

**Process:**
1. Query for rows where `deleted_at + retention_window <= now()`
2. Log the deletion to the audit trail: `event_type: 'data_purged'`
3. Hard-delete the row from the database (people's records only when dispatched with `apply=APPLY`; the nightly schedule dry-runs that step and deletes expired inquiries only)
4. Log success with count of rows deleted

**Who can trigger:** The nightly run needs no human action and deletes
expired inquiries on its own; the hard-delete of people's records requires a
person with repo access to dispatch the workflow with `apply=APPLY`  
**Audit trail:** ✅ Logged with timestamp, data type, count deleted

### Method 2: Manual Deletion by an Organization Admin (On Demand)

An organization admin deletes a guardian's account or an athlete's record on the
`/admin/data-deletion` screen, which calls the API `DELETE /api/pilot/admin/data-deletion`.
The screen: choose an athlete or a guardian of your own organization (athletes already deleted
are not offered), enter a reason, press **Review deletion**, then confirm a second time on a
button that names the person. It then shows the API's answer: when the record was marked
deleted, whether a login was closed ("closed and signed out everywhere" or "had no login"),
for a guardian the children withdrawn, how many videos, photos, coach notes, session notes and
SHADOW conversations were marked deleted with the athlete, and the audit record number, or the
API's own error. The page and its door are for `organization_admin` / `admin` only; the platform owner
is refused by the page and by the API (OD-2026-09-28-005).

**Request body:** `{ "entityType": "athlete" | "guardian", "entityId": "<athlete id or guardian account id>", "reason": "<optional>" }`

**What it does** (`apps/web/src/server/pilot/dataDeletion.ts`), in one transaction:
- Guardian: sets `accounts.deleted_at = now()` and `active_flag = false`, deactivates the
  guardian's organization membership and revokes their live sessions. The database trigger
  then withdraws each linked athlete this guardian was the last guardian of (Method 3), and
  the API cancels any activation code still outstanding for those athletes' logins.
- Athlete: sets `athletes.deleted_at = now()`; if the athlete has an account, sets its
  `deleted_at`, clears `active_flag`, revokes its live sessions and cancels any activation code
  still outstanding for it (a code issued before the deletion would otherwise set a new PIN
  and mark the account active again; sign-in refuses it either way, below).
- Both: marks everything tied to each athlete it deletes (the athlete chosen, or the children
  the guardian trigger withdrew) deleted at the same moment -- *What deletion marks*, below.
- Writes one `data_deletion_initiated` audit event with actor, target and reason, and returns
  counts of what it marked. It does not return how many sessions it ended. An athlete deletion
  records that number in its audit event (`sessions_revoked`); a guardian deletion records none.
- Refuses a person already deleted (owner decision 2026-09-29, "1A"): HTTP 409, "This athlete
  was already deleted on <date>. Nothing was changed." (or "This guardian ..."), with no second
  `deleted_at` and no second audit row. Before this, a repeat reset `deleted_at` to now and so
  restarted the person's retention clock. The existence check locks the row (`for update`) so
  that two deletions racing each other should end with one deletion and one 409; no test runs
  two at once.

**NOT BUILT:** a preview of what will be deleted. The screen's two confirmations are the
confirmation step; the API itself does not ask for one.

### What deletion marks (scope B; Jason 2026-09-29, "10 C")

**The mark is the athlete row's own `deleted_at`.** It is written in the deletion transaction
(by `deleteAthleteRecord`, or by the guardian trigger for a withdrawn child), and every screen
that reads a row tied to an athlete checks it (`apps/web/src/server/pilot/deletedAthletes.ts`),
so all of those rows leave every screen at the moment the deletion commits. No other tied table
gets a copy of the mark: only one has a deletion column of its own, and giving the rest one
would be a migration on about seventy tables to repeat what the athlete row already says (no
migration was added). The one that has its own column, `pilot.shadow_chat_sessions.deleted_at`,
is stamped with the deletion's timestamp for the athlete's own SHADOW conversations and for
staff conversations about them. Nothing is erased: every row stays in the database until the
cleanup job (Method 1) removes the athlete row, and the foreign keys that cascade from it take
most of these rows with it. Five SHADOW tables (chat sessions, evidence bundles, decisions,
recommendations, film-study proposals) no longer have that key: the shadow-deidentify-keys
migration dropped it so the purge can keep those rows de-identified (Jason 2026-10-06: "delete
any thing that personally Identifys the person but we keep data that [makes] the Ai and ML
better"); the trigger `pilot_shadow_rows_follow_athlete` deletes every such row that still
names the athlete with the athlete row, exactly as the key did (a row the purge has re-keyed to a
token no longer names them; a conversation with `subject_deleted_at` set is held for the flagged-chat
window, with its messages and the evidence they cite). The same holds for the seven
account-keyed SHADOW tables (chat sessions and messages, evidence bundles, learning events,
recommendation effectiveness, the human review queue, data-deletion requests) and
`pilot_shadow_rows_follow_account` when a guardian's account row is purged. Pinned by
`shadowDeidentifyKeysMigration.pg.test.ts`.

The learning loop's coach behaviour reports (`pilot.behaviour_observations`, lane L49) follow the
same shape. They have no athlete key, and the trigger `pilot_behaviour_observations_follow_athlete`
deletes every report that still names the athlete when the athlete row goes. Before that, the
cleanup job keeps them de-identified (Jason 2026-10-06; Q5 "Keep coaching, delete medical"): the
athlete key becomes the person's one token, the same one the chat log gets. The coach's note is
kept with the child's names scrubbed (Jason 2026-10-07: "Scrub the child's name, keep"), or is
emptied when no name is on record. A purged person's name is also scrubbed gym-wide from other
reports' notes and from coach-typed behaviour names (`pilot.behaviour_keys.label`). The tables'
guards admit only that exact scrub, checked against the cleanup's own name pattern.
Sampled windows (`pilot.behaviour_observations_windows`, PATTERN-1d) go with their reports: the
cleanup gives a window the same token as the child's reports, and the trigger
`pilot_behaviour_observations_windows_follow_athlete` deletes any window still naming the athlete
when the athlete row goes. A window holds no free text: its drill or block is an id of the gym's
own, its context one of a fixed list, and its times are the database's.
Pose drafts (`pilot.behaviour_observations_drafts`, ALGO-POSE-SLICE-2) take the same token, and the
cleanup clears the draft's video id with it, because the audit log keeps rows that hold a video id
beside the athlete's id, and the clip's and run file's hashes, which another athlete's draft of the
same clip also holds. A purged draft keeps everything else: the gym, behaviour, rule and model
fields, the run's settings, the filmed day, its own times, the maker, the context and the task; its
chances with their exact times and readings; and on the reports `observed_at` and their other
times, the session day, the observer, the behaviour, context, task and attempt, and the draft and
chance numbers. The chance times and `observed_at` still match another athlete's draft and reports
from the same clip, which can lead back to the person through the audit log, so slice 10 (real
footage) must clear or coarsen what links them first. The trigger
`pilot_behaviour_observations_drafts_follow_athlete` deletes any draft still naming the athlete,
with its chances, when the athlete row goes.
The lists of options a coach asked for (`pilot.improvement_drafts`, ALGO-IMPROVE slice 12) get the same
anonymous code as the athlete's reports. The cleanup also empties the limit rows, whose ids the audit log keeps
beside the athlete's, the request key, and the links to the gap and the decision. It cuts the time each list
was made to the day, because an outcome can be written at the same moment as its decision's audit row, which
leads to the athlete. The writer (`improvementDrafts.ts`) builds each list from fixed key names, so it holds no
name, stop rule or step typed in words, and the table refuses the known name and word keys, limit row ids under
their known keys, and any text with a space in it, in the list and the confirmations (not in its other columns),
so there is nothing to scrub in a list. A list names each drill and workout by its version, and a reader takes
the name from that version. So the cleanup scrubs the person's name, across the gym, from three columns where a
person typed it in the app, in that version and the ones after it: library drill names
(`drill_library.name`), workout names (`workout_templates.name`) and steps named in words
(`workout_template_items.free_text_drill`). It leaves the values the content import wrote as they are, also in a
version where a coach edited something else, because their words are often surnames and nothing checks an import
for a member's name. A value counts as typed when an in-app edit's audit row names its version and no imported
version of its lineage holds the same value; so any change to an imported name, a letter's case or a word added,
makes it typed, a value changed back to one an imported version holds is left, and with no audit table every match
is scrubbed. A scrubbed current name that would equal another current name takes its own row's id. No drill or
workout may be edited while a full manual purge runs, because a new version written meanwhile can keep the name. This
step leaves: a part of the name under 3 letters, or a particle (de, van, of ...), standing alone (the whole name still
goes as a phrase); a template step's coach note; a gym drill's own name (`pilot.drills`), an adopted copy of a
library drill included; and a workout's name as copied when it is issued, into the issued workout
(`pilot.workout_issues`) and its audit row. A purged list keeps the gym, the maker, the target,
its days, whether the athlete was a minor, what the limits check recorded (a limit's own value only where an
option went past it), counts of earlier work, the options and the outcome, with the coach's reason where one was
given (one of six fixed codes, `improvementReasons.ts`). The maker and the day still match the
decision's entry in SHADOW's decision log (`pilot.shadow_audit_entries`), so the cleanup (ALGO-IMPROVE slice 13)
takes out of the athlete's entries there their own id (on their medical status entries), their medical status's id
(on the recommendation and decision entries), their decisions' ids (a decision entry takes a fresh random id, and an
outcome or near miss entry loses the one it holds), and, in a saved SHADOW draft's entry, the ids of the draft, its
formula result, its input observations and the coach-set limits, the hash of the limit lines and the citations (a
document filed for the athlete can be named for them). What the athlete's medical status was goes from them too, the
word and its end date (`status` and `expiresAt` on a medical status entry, `medicalStatusOnFile` and
`medicalStatusExpiresAt` on a recommendation or decision entry). The rest of each entry is kept. The check written
each time a medical status is saved or refused (`pilot.shadow_authority_checks`, actions
`shadow.medical_administrative_status.set.*`) holds the same beside the athlete's id, and is deleted (receipt
`medical_status_checks_deleted`); the checks of other actions stay. Not reached: an entry of a recommendation that
another person decided, when the account that made it, and the one that set the status if there was one, were purged
before the athlete. The rows that tie it to the athlete went with those accounts, and the cleanup does not follow a
decision's entry that names the same recommendation. What the status was, its end date and its id stay in that entry,
without the athlete's id. `pilot.audit_events` names
the athlete under those limit and observation ids, and an intervention record's row there pairs a decision id with
the athlete. An entry is the athlete's by their id, their status's, their recommendation row's or their
decision's. The trigger
`pilot_improvement_drafts_follow_athlete` deletes any list still naming the athlete when the athlete row goes.
The link from an accepted option to the work issued for it (`pilot.improvement_issues`, ALGO-IMPROVE slice 14) is
deleted with the athlete, not de-identified: the record that stays is the acceptance. The link holds the
acceptance's id, ids of rows that go with the athlete, and their limit rows; who issued the work, when, and what was
confirmed then go with it.

**Marked deleted -- no screen shows them after the deletion:**
- Videos: the video lists (coach and admin), any read of one video (publishing, clipping,
  analysis, compliance review), the malware/content scan queue (a deleted athlete's footage is
  not downloaded or sent to the vision screen), publications and the research-library shelf,
  Film Study proposals, and calibration clips cut from their footage.
- Photos: the portrait review queue. (Every other portrait read already refused a deleted
  athlete.)
- Coach notes and session notes: every coach-note reader already refused a deleted athlete; the
  session notes behind the public wall board, the board summary and the admin performance,
  readiness, progression and intelligence views now leave them out too.
- Everything else tied to them: the public wall board and Wall of Names, class registrations,
  attendance and coaching requests (the admin's scheduler view, the class roster, the weekly
  trend, and the seat count -- a deleted athlete holds no seat), community-service and floor
  hours, floor plans, the passbook (the book itself, for every reader, and the gap queue),
  program headcounts, competition entries, league rosters, 1% Club nominations and members,
  mentorships with them, coach-coverage grants on them, guardian links in the
  duplicate-guardian check and in a guardian's link to a coach's portrait, the admin PIN
  directory, the roster CSV export, and SHADOW research requirements about them.
- The people console: their login leaves the member list (athlete memberships only: a coach
  who was once that athlete stays listed as the coach), a guardian's link to them leaves the
  guardian-link list, and the link is no longer offered for removal or counted by the
  "only athlete this guardian is linked to" refusal. The SHADOW library curator queue leaves
  out documents filed against them. Pinned by
  `apps/web/src/server/pilot/deletedAthleteStaffReaders.pg.test.ts`.
- The intake review queue (`shadowReadModels.ts` `getShadowReviewProjection`): a case whose
  `primary_athlete_id` names them, or one of whose documents is bound to them, leaves the list
  and its count. Promotion writes that column, and the intake-case-primary-athlete migration
  filled it in for cases promoted before 2026-10-05 whose documents name one athlete. A case
  not yet promoted names nobody and stays.
  Pinned by `apps/web/src/server/pilot/intakeCasePrimaryAthlete.pg.test.ts`.
- Records added 2026-10-04, by their own readers: injury records (`athleteInjuries.ts`) and
  sparring exposure entries (`sparringExposure.ts`) filter through `athleteNotDeletedSql`;
  check-in body mass (`athleteBodyMass.ts` `bodyMassVisibleTo`) requires a live athlete row.
  Contact caps (`athleteContactCaps.ts`) and the mental skills log (`athleteMentalSkills.ts`)
  have no deletion filter of their own; every read goes through `assertActorCanAccessAthlete`
  or `accessibleAthleteIds` in `access.ts`, which refuse a deleted athlete for every role that
  reads them (the athlete's own arm calls `assertAthleteBelongsToOrganization`, which requires
  `deleted_at is null`). Video clip tags: the tagged-clip review list (`videoClipTags.ts`
  `listTaggedClips`) hides a clip once any tag on it names a deleted athlete; the other tag
  readers (`listLiveTagSubjects`, `listLiveClipTagsForVideo`) do not filter, by design (the
  first returns `athlete_deleted` so callers can decide). No test pins these readers to
  deletion yet.

**Safety screens: hidden once resolved** (owner decision 2026-09-30, OD-2026-09-30-004, "#1027
Q1", option B). On the organization admin's safety screens a deleted athlete's item stays until
somebody deals with it, then leaves. Deleting a child does not deal with a red flag about them.
(Coaches already did not see a deleted athlete's items.) What "dealt with" means is each screen's
own state:

| Screen | Still shown for a deleted athlete | Hidden once |
|---|---|---|
| Safety escalations | open, acknowledged | resolved |
| Training holds | active | lifted or expired |
| Compliance violations (compliance center) | new, acknowledged, escalated | resolved or dismissed |
| Feedback queue (carries safeguarding disclosures) | new, triaged, planned | done or declined |
| Safety flags | open | any other status (the screen has only ever listed open flags) |
| Safety review page (holds, escalations, violations) | active holds, unresolved escalations, open violations | the same states as above |
| Safety review page, failing safety gates | nothing | at once, on deletion |
| Board escalation summary (a count, no names) | open escalations | anything not open (it has only ever counted open ones) |

Failing gates are the one exception to "until resolved" (owner decision 2026-09-30): a gate
clears only when a newer check passes, and no screen can record a check for a deleted athlete,
so it would otherwise sit on the page, with nothing anyone could do about it, until the cleanup
job. A failing gate is a standing "may this athlete do X", not an incident about them.

The first four readers changed (`escalationLadder.ts` `listEscalations`, `trainingHolds.ts`
`listTrainingHolds`, `compliance.ts` `getOrganizationViolations`, `feedback.ts`
`listOrganizationFeedback`), and `safetyReview.ts` for the failing gates. Safety flags, the rest
of the safety review page and the board summary already behaved this way and are pinned by the
same test, `apps/web/src/server/pilot/deletedAthleteSafetyScreens.pg.test.ts`. The feedback queue
decides "the writer is deleted" from what each submission recorded when it was written, the gym
and the role (athlete, guardian, staff), not from how the login reads today:
- written as an athlete: the athlete record decides. A live athlete whose login alone was
  deleted keeps everything they wrote.
- written as a guardian or staff member: the login decides, so a deleted guardian's or staff
  member's submissions also leave once they are done or declined, and stay gone after the
  cleanup job removes the login.
- if the login no longer matches the submission (it was given another role, or moved to another
  gym), nothing proves the writer is gone, and the submission stays.
- after the cleanup job removes a deleted athlete, the roster can give the same athlete id to a
  new child. When the cleanup job removes an athlete record it also unlinks that athlete's login
  from the id. Which login that is, is settled before the record is removed, so a login moved
  into the gym in the meantime is never taken for it. The login is kept and names nobody; if it
  was somehow still live it is marked deleted at that moment and signed out (its sessions are
  ended and any unused activation code is cancelled), so intake cannot give it to another child
  (a login that has since become a coach's or guardian's is unlinked and left as it is). The new child therefore has no
  connection to the old login: the deleted athlete's closed submissions stay hidden, their open
  ones show with no athlete name, and the new child can be given a login of their own. No date
  is compared.
  The one case this does not cover is an athlete record removed by the cleanup job BEFORE the
  unlinking existed, whose id has since been given to a new child: that old login would still
  carry the id. None existed when the unlinking shipped: the cleanup job had never run.
  **OBSERVED** by the read-only `membership-orphans` check, which counts the audit rows the
  cleanup job writes (`data_purged`, `retention_cleanup`): "retention purge history: 0 run(s),
  0 account(s) ever purged" on staging (run 36936795333, 2026-10-01T22:44Z) and on production
  (run 36936798184, 2026-10-02T01:20Z). The deletion preflight's "Retention purge events" line counts every
  `data_purged` row, including the membership-orphan cleanup's, and so is not this number (it
  read 1 in production, run 36922416115). The owner's statement, 2026-10-01: "the app has
  never been live".

The platform owner's cross-gym feedback list, which
names nobody and withholds safeguarding text, is unchanged. The video-compliance publication
queue is not in this table: it drops a deleted athlete's publications at once (videos, above).

**Left as they are, and why:**
- Counts that name nobody (model-validation rates, SHADOW usage metrics, board competition and
  league result totals, the public floor-hours totals): history that happened, with no athlete
  shown.
- Rows owned by another, live athlete that mention the deleted one (a sparring or grappling
  partner, a multi-athlete capture): they belong to the other athlete. Teaching footage names no
  athlete on the video row at all, so nothing links it to a deletion.
- Write paths (an admin acting on a deleted athlete's row by id, such as releasing or archiving
  a video, lifting a hold, or answering a registration): unchanged; the lists no longer offer
  those rows.
- Code with no caller in the app (for example the calibration gold-record reads, the attendance
  totals in `attendancePrecedence.ts`, `listDueAssessments`).
- Rabbit-hole lesson citations (`rabbitHoles.ts` `CITATION_JOIN`): nothing to hide. A lesson
  can cite only a gym-wide document (`d.subject_id is null`, `libraryServability.ts`), never
  one filed against an athlete.
- Not yet built (its own build-list item): the SHADOW event, telemetry and authority-check
  lists (`shadowReadModels.ts` `listShadowEvents`, `listShadowTelemetry`,
  `listShadowAuthorityChecks`) still show, to an organization admin, entries whose payload names
  a deleted athlete, such as an intake case's approve or reject event. From 2026-10-05 those
  entries carry the promoted athlete's id.

**Stored files.** Deletion erases no stored file. The cleanup job, when it purges an athlete
(two years after deletion), also deletes, in that athlete's own savepoint: every
`pilot.video_sessions` row whose `athlete_id` is that athlete (`athlete_id` has no foreign key,
so nothing cascaded, and a roster that reissued the freed id would have handed the new child the
old child's footage; audit CL-B3), with what cascades from the video (publications, clip tags,
capture participants, calibration clips); each of those videos' files in the video container;
and the portrait file of the athlete's login in that gym, whose photo columns are cleared and
marked `removed`. A compliance violation filed against another child on one of those videos
survives with its video pointer cleared. Footage in which the athlete is only a tagged or
capture participant is another child's video and is **not** deleted. Files are deleted before
the transaction commits, so a failed commit leaves a row pointing at a missing file, which the
next run removes. Without storage access (`PPBF_RETENTION_STORAGE_ACCOUNT_URL` plus the
workflow's identity holding Storage Blob Data Contributor) that athlete is not purged and the
run fails, dry run included (`blocked_by` `STORAGE_CREDENTIAL_MISSING` or `STORAGE_<code>`).
A storage container that does not exist is a refusal (`STORAGE_ContainerNotFound`), never a
pile of "missing" files. Whether the storage account keeps deleted blobs for a while (blob soft
delete or versioning) is **UNVERIFIED**; if it does, a deleted file stays recoverable for that
window. The dry run reports `would_delete_videos`, `would_delete_files` and `files_missing`; the audit
row records counts only, never a path. Pinned by `retentionVideoPurge.pg.test.ts`. Otherwise the
app's only stored-file deletes are a portrait its owner removes or a reviewer rejects, gym-wall
photos and credential files (`apps/web/src/server/pilot/blob.ts:204, 281, 356`). The cleanup job
leaves the athlete's own account and profile row (it removes parent accounts only); the
athlete's account is kept but no longer names the athlete record that was removed, and is
marked deleted if it was not already (*Safety screens*, above). The SHADOW memory corrections
that account typed (`pilot.shadow_chat_memory_corrections`, whose `corrected_value` is the
person's own words) are deleted in the same transaction (in the cleanup job, the same
per-person savepoint), as are a purged guardian's; the purge counts them as
`shadow_memory_corrections_deleted`. Until the purge they stay behind the account (a completed
SHADOW history deletion request clears the typed `corrected_value` sooner and keeps the record), read only on
that account's own behalf (its export), so unreadable once the account is marked deleted. Pinned by
`shadowMemoryCorrectionPurge.pg.test.ts`. The rest of the person's SHADOW data follows the
owner's ruling (Jason 2026-10-06: "delete any thing that personally Identifys the person but we
keep data that [makes] the Ai and ML better"), for a purged athlete's login
and a purged guardian: SHADOW's memory of the person (`pilot.shadow_user_profiles`), their
queued jobs, rate-limit buckets and feature-unlock snapshots are deleted (counted as
`shadow_profiles_deleted`, `shadow_jobs_deleted`, `shadow_rate_limit_buckets_deleted`,
`shadow_unlock_snapshots_deleted`), and a purged athlete's id leaves every other profile's list
of athletes discussed (`shadow_profile_mentions_cleared`). The chat log SHADOW's metrics
aggregate (`pilot.shadow_chat_audit`) keeps its rows de-identified: one random `anon_<uuid>`
token per person, stored nowhere else, replaces their login and athlete id on every turn keyed
to them; their own typed words are emptied and SHADOW's replies kept (Q1, "Delete theirs, keep
AI replies"); a coach's turn about them keeps the coach and the text with the person's known
names scrubbed to `[name]` (2026-10-07, "Scrub the child's name, keep"): full name, ring name,
login email and linked guardians' names, whole and part by part (split on spaces, hyphens,
apostrophes, periods; from an email only the part before `@`, never the domain),
case-insensitively, on word boundaries. A purged guardian's names
also leave the turns about each child they were still linked to, because a guardian is purged a
year before the child and the child's purge can no longer learn the name. The names then leave
every other kept turn in the person's gym as well, keyed to anyone or to nobody (Jason
2026-10-07: "Gym-wide (Recommended)"; counted as `shadow_chat_audit_names_scrubbed`), and so do
every other kept AI chat note in that gym (F-090; OD-2026-10-06-027 ruling 1, "removed from every
kept AI chat note in the gym"). There only the deleted person's own names are used (full name, ring
name, login email), not a living guardian's: other people's SHADOW chat messages and conversation titles
(`shadow_chat_messages_names_scrubbed`, `shadow_chat_titles_names_scrubbed`), feedback comments
(`shadow_feedback_comments_names_scrubbed`), Library review-flag notes
(`shadow_review_flag_notes_names_scrubbed`), research rows' requirement text, knowledge gap and
`metadata` note, question and closing note, and a staff question's key, which is its own text and
becomes `purged-<id>` (a coach re-filing that question from an old chat then files a second row)
(`shadow_research_rows_names_scrubbed`), and safeguarding review summaries
(`shadow_review_summaries_names_scrubbed`; review metadata holds no typed text). The author of each
note is kept. Not reached: a SHA-256 of a question (an asker row's key, an evidence bundle's
`query_sha256`) can still be checked against a guessed question; a name part made only of the
letters a to f and digits ("Cade") can also blank part of a citation token `[E:<uuid>]` in a kept
reply. Pinned by `gymNameScrubPurge.pg.test.ts`. **The
method's limits:** a nickname never recorded, a misspelling, a plural or a description is not
caught; **over-blanking**: a common word that is also a name part ("Will", a ring name "Kid") is
blanked to `[name]` in every turn and note of that gym, other children's kept AI text included,
except that in other people's turns and notes a part under three letters or a particle on its own
(de, da, del, la, le, van, von, der, den, of, the, jr, sr, ii, iii, mc, mac) is left, while the full
name still goes as a phrase (Overwatch 2026-10-16: "Maria de la Cruz" goes, "a lot of drills" keeps
"of"; a two-letter first name such as "Al" alone is then left in those notes); people
purged before this existed are not revisited (**not yet built**: a one-off backfill, after a
read-only production count). A
person with no usable name on record cannot be scrubbed, so the turns of or about them are
deleted (`shadow_chat_audit_deleted`; the rest `shadow_chat_audit_deidentified`). Pinned by
`shadowDeidentifyPurge.pg.test.ts`; the name pattern by `shadowNamePattern.test.ts`, which
reads the script's own copy. Their own feedback notes follow the same ruling (Overwatch
2026-10-15: de-identify, not delete): in `pilot.shadow_feedback` their login becomes a token of
their own (one per person, never the chat log's) and their comment goes; on a Library review flag
that names them as its latest flagger, or still holds one of their comments under a later
flagger's login, the note is cleared (and their login, where it is theirs); a library-change
proposal no longer carries an earlier flagger's note onto the next account; and on a research row
the learning loop filed from their feedback
(`shadow_learning_negative_outcome`) the login becomes the token, the note leaves `metadata`, and
`knowledge_gap` becomes the loop's own sentence for no note. Rating, outcome, topic and counts
stay (`shadow_feedback_deidentified`, `shadow_review_flag_notes_cleared`,
`shadow_learning_research_rows_deidentified`). Pinned by `feedbackNotesPurge.pg.test.ts`.
A feedback row of theirs still awaiting review leaves the queue (`human_review_required` false)
with no staff decision recorded: `verification_state`, reviewer and `reviewed_at` are left as
they were, so it never reads as approved or rejected (`shadow_feedback_reviews_closed`; F-089),
and a legacy `shadow_event_id` (the event names the login) is cleared (F-091).
**The rest of the login's SHADOW rows (F-088).** A purged athlete's login is retired, not
deleted, so the `pilot.accounts` trigger the shadow-deidentify-keys migration installs never
fires for it; the purge does that work itself, for the athlete's logins in the purged gym and,
before the account goes, for a purged guardian. `shadow_learning_events` and
`shadow_recommendation_effectiveness` (the learning signal) are kept under the person's feedback
token, with the message or event id they copied cleared (learning `shadow_event_id` and `message_id`, effectiveness `recommendation_id`; a legacy feedback row's event `correlation_id`, the feedback's `recommendation_ref`, and a message id in the learning loop's research `source_entity_id` too) (`shadow_learning_events_deidentified`,
`shadow_recommendation_effectiveness_deidentified`). Their own chat sessions, messages and
evidence bundles are deleted, as the trigger deletes them for a deleted login
(`shadow_chat_sessions_deleted`, `shadow_chat_messages_deleted`,
`shadow_evidence_bundles_deleted`): a message is what joins feedback and learning rows to the
chat, and SHADOW's replies are already kept, de-identified, in `shadow_chat_audit`. A FLAGGED
conversation (one a review entry points at) is de-identified instead (Jason 2026-10-07, Q14:
"then de-identified"): their own messages deleted (Q1), SHADOW's replies kept with the person's
known names scrubbed to `[name]`, the title replaced by a fixed sentence, the session and replies
under the review entries' token so an entry keeps its conversation; the evidence those replies
cited is deleted and a rating of one of them loses its message correlation
(`shadow_flagged_conversations_deidentified`, `shadow_flagged_conversation_own_messages_deleted`).
With no usable name on record it is deleted with the rest. Their
safeguarding review entries are de-identified once the two-year hold is over (Jason 2026-10-07:
"2 years after deletion (Recommended)"): a token of their own and `deidentified_at` in one
update, category, severity, status and reviewer kept, the summary replaced by a fixed sentence
and `metadata` cleared (`shadow_review_queue_deidentified`); their deletion requests keep status
and dates under the same token as an anonymous receipt (`shadow_deletion_requests_deidentified`).
A conversation or review entry held for safeguarding (`subject_deleted_at` within two years) is
left identified (this purge is the last run that selects the person, so one whose hold is over is
treated like any other); nothing writes `subject_deleted_at` yet. Pinned by
`retiredLoginPurge.pg.test.ts`. Three tokens per person, none shared: the chat log's, the
feedback and learning rows', and the review, receipt and flagged-conversation rows'. **Not yet
built:** a flagged conversation someone ELSE had about the purged child (`athlete_id` set) is still
deleted with the child by the athlete trigger, not de-identified.
**The retired athlete login (F-102).** The login is retired, not deleted: refusing its sign-in and
the purged-child filters read its id, role, gym and `deleted_at`, and nothing else left on it names
or signs in the child. The purge clears its email, PIN, password and Microsoft binding, and its
ring name in the purged gym (`account_profiles.display_nickname`); the scrub reads the email and
ring name first (OD-2026-10-08-009 D15). The same login's profile in another gym is that gym's,
as its SHADOW rows and portrait there are. Its email alert switches are not: the purge deletes them
(`pilot.email_alert_switches`) in every gym, with any address an athlete 18 or over typed or
confirmed, since the retired login signs in nowhere (Overwatch's answer A on #2168; pinned by
`emailAlertSwitchPurge.pg.test.ts`). Nor are its web push browsers: the purge deletes them
(`pilot.push_subscriptions`) in every gym, each browser's endpoint and keys with them (QG A on
#2228; pinned by `pushSubscriptionPurge.pg.test.ts`).
The id itself is the sign-in ID an admin typed and stays: replacing it is an owner question.
Pinned by `retiredLoginPurge.pg.test.ts`; `dataRetentionDeletion.pg.test.ts` pins that a coach on
the child's old login keeps every way it signs in.
**SHADOW's event log.** The person's rows in `pilot.shadow_events` (SHADOW's activity feed) are
deleted, in the purged gym (a guardian's everywhere: their account goes): every row that names them
as actor, as entity (their login, athlete id, `<athlete>:<key>`, `<org>:<login>` for a gym
membership, their guardian record `par-<account>` or `<parent>:<athlete>`, each guardian record id
in its own gym), by one of the child's records (their videos, the intake cases filed about them),
or anywhere in its payload by athlete id or login (`shadow_events_deleted`; Overwatch 2026-10-16,
option A, under the 2026-10-06 ruling). Deleted, not de-identified: nothing reads it for the AI or
for metrics, and a tokened row ties to no athlete, which the read model shows to every role that
sees unscoped rows (before this, a coach could read a purged guardian's rows and a row naming a
purged child's milestone). A row that names the child among other athletes is deleted whole. An
intake case loses all its rows or none: the review queue reads a case's status from its latest row
here and from the case's own status when it has none. A row tied by id to a conversation or review
entry still under the safeguarding hold stays, and keeps naming the person after the hold (nothing
writes `subject_deleted_at` yet). `pilot.audit_events`, the legal record, is not touched. Pinned by
`shadowEventsPurge.pg.test.ts`, which also reads the feed as a coach.
**SHADOW's decision log.** An entry that an athlete's own login wrote as an athlete in
`pilot.shadow_audit_entries` (a near miss written under the athlete's own login), in the purged gym, is deleted
(`shadow_audit_entries_deleted`; Overwatch, A on 8281645540), because the login outlives the purge and
`pilot.audit_events`, the record that stays, ties the login to the athlete; the same login's entries as staff or
in another gym stay, and the log's other entries keep their rows without what leads to the athlete (listed in the
improvement lists' paragraph above).
**SHADOW's metric log (F-106).** The person's rows in `pilot.shadow_telemetry_events` go the same
way, under the same ruling and for the same reason (its one reader, `listShadowTelemetry`, shows a
row tied to no athlete to every role that sees unscoped rows): in the purged gym (a guardian's
everywhere), every row whose actor is their login, or whose dimensions name their login or athlete
id anywhere, an entity id built from them, their guardian record, or one of the child's records
(today's writers put an athlete id or a video id there) (`shadow_telemetry_events_deleted`). A row tied to a conversation or review entry still under the
safeguarding hold stays. Pinned by `shadowTelemetryPurge.pg.test.ts`. The
script is the only purge (`retentionPurgeSingleSource.test.ts`). A playback
link handed out before the deletion keeps working until it expires (60 minutes). No storage
lifecycle rule is defined in `infra/`; whether the live storage account has one is
**UNVERIFIED**.

**SHADOW research rows.** A research requirement (`pilot.shadow_research_requirements`) has no
foreign key to the athlete it is about, so the mark only hides it. When the cleanup job purges an
athlete it deletes, in that athlete's savepoint and in that gym only: the questions the athlete
or a parent asked SHADOW about them (`asker_research_questions_deleted`; a purged guardian's own
go with the account), and every requirement that names the athlete in `subject_id`,
`metadata.subject_id` or `metadata.athlete_id` (trimmed; any of the three), or whose intake case
names them (an intake review's approve or reject row is filed before the case names an athlete;
its tie is `source_entity_id` = the case, whose `primary_athlete_id` is the child), whoever filed
it, a coach's or admin's filing included, with the submissions attached to those requirements
(`subject_research_requirements_deleted`, `subject_research_submissions_deleted`; dry run
`would_delete_subject_research_requirements` / `_submissions`). A requirement that names no
athlete is the gym's research and stays, whatever its text says: a name typed into free text is
not found. Pinned by `askerQuestionDeletion.pg.test.ts` and `subjectResearchPurge.pg.test.ts`.

**SHADOW Library documents.** A Library document filed against an athlete
(`pilot.shadow_library_documents.subject_id`, no foreign key) is deleted when the cleanup job
purges that athlete, in that athlete's savepoint and gym, with its chunks (the extracted text);
a research submission that attached it keeps its row with `document_id` cleared. Counted as
`subject_library_documents_deleted` and `subject_library_chunks_deleted` (dry run
`would_delete_subject_library_documents` / `_chunks`). A chunk that itself names the athlete
under a document that does not (the research importer writes a chunk's subject on its own) is
deleted too and its document stays. A document a SHADOW answer still cites
(`pilot.shadow_evidence_items`, by the document or by one of its chunks) is **held**, not
deleted, with its chunks, and counted as `subject_library_documents_held` (a cited stray chunk:
`subject_library_chunks_held`): a citation the app makes of a child's chunk sits in an answer
about that child, which goes with the child, except one a safeguarding-held chat cites (Jason
2026-10-07, "2 years after deletion (Recommended)") or one of imported rows. A held document
does not stop the child's purge. The purge **marks** what it holds (`metadata.subject_purged_at`
on the document and its chunks, or on the held stray chunk; F-086), and every reader that could
serve it leaves marked rows out: subject-scoped search on both paths, the curator queue, a new
citation, any review change to the document, a new chunk on it, and attaching it to a research
submission. A row already marked keeps its first date. So a roster that
reissues the id never puts the purged child's text in front of the new child (the deletion mark
those readers otherwise rely on goes with the athlete row). Pinned by
`heldLibraryDocuments.pg.test.ts` and `shadowEvidenceSuppression.pg.test.ts` (a new citation),
and the marking by `libraryDocumentPurge.pg.test.ts`. The mark is the purge's alone: a document
or chunk registered with `subject_purged_at` in its metadata is refused. **Limits:** re-running the research importer
(`import-shadow-research.mjs`) on the same document or chunk ids overwrites `metadata` and drops
the mark (not guarded). **Not yet built:** nothing revisits a held document once the child's row
is gone, so it keeps the child's `subject_id` with no end date; a later sweep deleting marked rows
no answer cites any more is proposed, not built. Nothing sets the hold today
(`subject_deleted_at` is written by nothing), so the count is expected to be 0.
Rows only: a document's `blob_path` is a label its registrant supplied and no code stores
or reads a file through it; how many deleted documents carried one is counted
(`subject_library_documents_with_file_path`), never the path. Pinned by
`libraryDocumentPurge.pg.test.ts`.

**Sign-in refuses a deleted login** (owner decision 2026-09-29, OD-2026-09-29-003 Q9, "all
recommended": one central rule). Every sign-in refuses an account whose `deleted_at` is set,
whatever its `active_flag` says: PIN sign-in, Microsoft sign-in, asking for and redeeming a
sign-in link, and every signed-in request (`resolvePrincipal`), so a session minted by any path
resolves to nobody. The rule is one file, `apps/web/src/server/pilot/deletedAccountSignIn.ts`.
A refused PIN sign-in logs `deleted_account` and costs the same one PIN check as a wrong PIN; a
refused sign-in link shows the existing "That account is not active. Contact the gym." The deploy
gates' session minter (`apps/web/scripts/lib/gate-session.mjs`) and fixture step
(`apps/web/scripts/pilot-provision-gate-fixtures.mjs`) refuse a deleted fixture by name. The
deletion preflight check (`apps/web/scripts/pilot-check-deletion-preflight.mjs`) reports a deleted
login left active, and its sessions, as refused at sign-in rather than as exposure.

**Admin actions on a deleted login are refused** (owner decision 2026-09-30, OD-2026-09-30-004
e2, A). Each of these used to succeed on a login marked deleted and leave it shown as active, with
a PIN or a code, while sign-in refused it and nothing said why. Each is now refused with a 409 and
the login is left as deletion left it. An action on the deleted login itself answers one message
(`deletedLoginConflict`, `apps/web/src/server/pilot/deletedAccountSignIn.ts`: the login was
deleted, nothing here changes it, and a returning person needs a new login -- a new `account_id`,
or for a staff or guardian login a different email address, because the deleted row keeps its
email and the email is unique). The rule is a condition of the write statement itself, not only
a check before it. A new activation code, a PIN reset, a redemption and a deletion all take the account
row's lock before they lock or write its codes (a redemption first reads the code once, unlocked,
to learn whose it is), so one that races another waits for it: a code issued
while a deletion is in progress is either refused or superseded by that deletion, never left
live:

- a new activation code, and a PIN reset (`issueActivationCode`, `provisionAthleteActivation`,
  `apps/web/src/server/pilot/activation.ts`);
- creating a login for an athlete record a deleted login still holds (the same function, mode
  `create`): refused with its own message, which does not name the old login. Whether the athlete
  record itself was withdrawn is not checked: a withdrawn record whose login was deleted with it is
  refused for that reason, and one that never had a login can still be given one, as before;
- redeeming an activation code that belongs to a deleted login (`redeemActivationCode`): it writes
  nothing and answers the same generic failure as any other unusable code;
- re-inviting a deleted login's email as staff or guardian, from the gym's People page or the
  platform owner's (`createOrUpdateMicrosoftStaffAccount`,
  `apps/web/src/server/pilot/staffProvisioning.ts`);
- the platform owner's user-status route, in both directions, and membership route
  (`setAccountActiveStatus`, `upsertOrganizationMembership`, `apps/web/src/server/pilot/auth.ts`);
- assigning or transferring the gym's admin seat to or from a deleted login, and granting or
  revoking master SHADOW access on one (`promoteAccountToOrganizationAdmin`,
  `transferOrganizationAdmin`, `setAccountMasterShadowAccess`).
- the stranded-guardian repair (`repairStrandedGuardianAuthProvider`), which made a deleted login
  matchable by Microsoft sign-in again;
- the platform-owner bootstrap (`createOrUpdateMicrosoftPlatformOwnerAccount`), whose upsert set a
  deleted login active again and reported success. Its lookup is not scoped: the route is
  platform-level.

Intake re-promoting a withdrawn athlete, or naming a deleted login, is refused the same way
(#1047). A gym's admin is told a login is deleted only when it is in their own gym: every lookup
that names the reason is scoped to the caller's organization, and a login that belongs to another
gym, or moves to one while an invite is being written, gets only "account already exists in
another organization". The platform owner's routes are cross-organization by role and are not
scoped. Linking a guardian to a withdrawn athlete's record is not refused; that is unchanged.

**Still open (checked 2026-10-03):** the organization admin's user-create route
(`platform/users/create`, `createAthleteAccountPendingActivation` in `auth.ts`) now names a
deleted login in the admin's own organization (409 `DELETED_LOGIN`). It does not check the
athlete record it names: one already held by a login, deleted or not, is left to the
one-login-per-athlete-record unique constraint (`ATHLETE_LOGIN_UNIQUE_CONSTRAINTS` in `auth.ts`),
which by code reading answers 500 rather than a reason. The four
local-PIN functions with no deleted check and no caller in the app (`resetAccountPin`,
`activateAccountPin`, `createCoachAccount`, `createParentAccount`), and `createOrRotateAdminAccount`
with them, were deleted. Revoking a deleted login's sessions is still allowed. A returning staff member or guardian cannot
be given a login at the email their deleted login holds until that row is purged or the email is
freed by a database fix. Nothing in the app clears
`deleted_at`, so a deletion cannot be undone from any screen (the 1-year restore is not built),
and a person marked deleted cannot be deleted again from the screen (409).

**Who can trigger:** `organization_admin` or `admin`, in their own organization only  
**Audit trail:** ✅ `data_deletion_initiated`, with actor, target and reason  
**Timing:** Marked deleted immediately; hard-deleted after its window by a Method 1 run dispatched with `apply=APPLY`

### Method 3: Automatic Cascade on Parent Deletion

When a guardian is deleted, their linked athlete records are automatically soft-deleted
**where that guardian was the last one holding them**. A child who still has another
guardian in the organization is not withdrawn by a different adult's account deletion --
withdrawing that child stays a separate, explicit action (see *Athlete Withdraws* below).

**A guardian's media "no" outlives their record** (Jason 2026-10-05: "Keep the 'no'
(Recommended)"). When Method 1 hard-deletes a guardian, the purge first records that
guardian's current photo/video consent against each child in
`pilot.retained_media_consent_restrictions` (a pointer to the surviving waiver, keyed by a
hash of the guardian record's id, never the id itself, since that is usually their email).
Only children the guardian was still linked to are recorded. A withdrawal there keeps refusing publication, Film Study, the content scan and
playback; a photo-only choice keeps refusing video. It lifts only when a guardian still linked
records a signed consent covering video after the purge. It is deleted with the child.

"Another guardian" is counted by account, so a single adult holding two guardian records
for the same child is still that child's only guardian, and a co-guardian whose own account
has already been deleted does not count as remaining. A guardian recorded without a login
does count -- such a record cannot be deleted, so the child is retained rather than
withdrawn, which is the recoverable direction.

A cascade-withdrawn athlete also loses their own login, in the same transaction: the
athlete's account is deactivated and marked deleted, and every live session token for it is
revoked. This matches what explicit athlete withdrawal does, and for the same reason --
`assertActorCanAccessAthlete` checks an athlete's self-access by comparing ids on the
principal and never reads the athlete row, so marking the row alone would leave a withdrawn
minor signed in to their own record for the whole retention window. An athlete the cascade
deliberately leaves enrolled -- one with a remaining guardian -- keeps their login untouched.

**Cascade:**
```
Parent account deleted
  → Linked athlete records with no remaining guardian marked deleted
    → That athlete's own account deactivated and marked deleted
    → That athlete's live sessions revoked
    → Everything tied to that athlete marked deleted with them (What deletion marks)
```

**Audit trail:** ✅ The guardian's `data_deletion_initiated` event records how many athletes
the cascade withdrew (`cascade_deleted_athletes`); the cascade writes no event of its own.

## Data Deletion Workflow

### Guardian Requests Their Own Deletion

1. Parent contacts the organization (email or phone; there is no in-app request for account deletion)
2. Organization admin verifies the request (identity confirmation)
3. Admin opens `/admin/data-deletion`, chooses the guardian, enters the reason and confirms twice
4. System soft-deletes the account, and any linked athlete record left with no other guardian
5. A cleanup run dispatched with `apply=APPLY` hard-deletes the account once it is past the 1-year window (withdrawn athlete rows past 2 years); the nightly run only reports people's records (it deletes expired public inquiries on its own)

### Athlete Withdraws

1. An organization admin opens `/admin/data-deletion`, chooses the athlete, enters the reason and confirms twice (a coach cannot -- the page and the server admit only `organization_admin` and `admin`)
2. System sets `athletes.deleted_at = now()` and closes the athlete's own login, if there is one
3. Everything tied to the athlete is marked deleted at the same moment (What deletion marks); coach notes stay in the database, off every screen
4. Audit logged: `data_deletion_initiated`, with the admin as actor
5. A cleanup run dispatched with `apply=APPLY` hard-deletes the athlete row once it is past the 2-year window; the nightly run only reports people's records (it deletes expired public inquiries on its own)

### Age of Majority (18th Birthday)

System has no automatic trigger for age-of-majority. The organization must manually delete when they become aware:
1. Find the athlete in the `/admin/data-deletion` picker, listed by name and id (a date-of-birth search is NOT BUILT)
2. Same workflow as "Athlete Withdraws" above

**Note:** Future version could automate this via DOB comparison.

## Technical Implementation

### Database Schema

Deletion tracking (`deleted_at`) exists on `pilot.athletes` and `pilot.accounts`, added by
`infra/azure/pilot_slice_postgres_data_retention_deletion_migration.sql`, and on
`pilot.shadow_chat_sessions` (SHADOW history). The other tables holding minors' data have none;
a row tied to an athlete is deleted when its athlete is (by its foreign key, or for the five
SHADOW tables whose athlete key the shadow-deidentify-keys migration dropped, by the trigger
`pilot_shadow_rows_follow_athlete` until the purge de-identifies them instead), and its readers
check the athlete row (`apps/web/src/server/pilot/deletedAthletes.ts`). The pattern, as an
example:

```sql
-- Example: athletes table
ALTER TABLE pilot.athletes ADD COLUMN deleted_at TIMESTAMPTZ NULL;

-- Soft-delete index: speed up "show me active athletes"
CREATE INDEX idx_athletes_active ON pilot.athletes(organization_id, athlete_id) 
  WHERE deleted_at IS NULL;

-- Hard-delete query: find rows past their retention window
SELECT * FROM pilot.athletes 
  WHERE deleted_at IS NOT NULL 
    AND deleted_at < (now() - interval '2 years');
```

### Audit Trail

Every API deletion writes one `data_deletion_initiated` row to `pilot.audit_events` (an athlete
deletion shown; a guardian deletion uses `entity_type: "parent_account"` and records
`cascade_deleted_athletes`). The cleanup job writes one `data_purged` row per applied run.

```json
{
  "event_type": "data_deletion_initiated",
  "actor_account_id": "admin-123",
  "actor_role": "organization_admin",
  "organization_id": "org-1",
  "entity_type": "athlete",
  "entity_id": "ath-456",
  "details": {
    "reason": "Athlete withdrew",
    "tied_records_marked": {
      "videos": 3,
      "photos": 1,
      "coach_notes": 8,
      "session_notes": 40,
      "shadow_conversations": 2
    },
    "account_deactivated": true,
    "sessions_revoked": 1,
    "deleted_at": "2026-09-28T12:00:00.000Z"
  }
}
```

### Deletion Safety Checks

1. **Organization scoping:** A deletion request only affects records in that organization
2. **Admin-only:** Only users with `role = 'organization_admin'` or `role = 'admin'` can initiate deletions
3. **Confirmation required:** on the screen only -- a review step, then a second confirmation on a button that names the person, before it calls the API. The API itself takes no confirmation.
4. **No repeat deletion:** a person already deleted is refused with 409 and nothing changes, so a second click cannot restart the retention clock
5. **Audit logged:** the audit event is written in the same transaction as the soft delete, so neither commits without the other
6. **Reversible for 1 year:** NOT BUILT -- no restore path exists

## Compliance Verification

The organization can verify compliance by:

1. **Running the audit:** NOT BUILT -- there is no "Data deletion status" report. A server
   function, `getDeletionStatus` (`apps/web/src/server/pilot/dataDeletion.ts`), computes
   soft-deleted counts and recent deletions, but no route or screen calls it.

2. **Querying the audit log:**
   ```sql
   SELECT * FROM pilot.audit_events 
     WHERE event_type IN ('data_deletion_initiated', 'data_purged') 
     AND created_at > now() - interval '1 year'
     ORDER BY created_at DESC;
   ```

3. **Cleanup verification:**
   ```sql
   -- Should return 0 rows if cleanup is working
   SELECT COUNT(*) FROM pilot.athletes 
     WHERE deleted_at IS NOT NULL 
     AND deleted_at < (now() - interval '2 years');
   ```

## Policy Changes

Changes to retention windows require:
1. Written approval by the Platform Owner (the policy owner for changes, above) and legal counsel
2. Notification to all parents/guardians (email or in-app)
3. 30-day transition period (new policy applies to new data; old policy applies to existing data for 30 days)
4. Audit log entry documenting the policy change

---

**Questions?** Contact your organization's privacy officer or the PPBF platform support team.
