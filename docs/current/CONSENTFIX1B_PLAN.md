# CONSENTFIX-1 PR b plan: each consent screen's words match what the gates enforce

Lane CONSENTFIX-1 (fix, plan first), started by App Overwatch on 2026-12-10.
PR a (consent saved on the person the screen names) merged as #2538. This is
PR b: consent shown differently from what the gates enforce. Findings are
re-read at origin/main `95d8be2` (OBSERVED, read in code unless marked).

**After the GO (Overwatch comment 7592302896):** 8C-F1 is IN, answered by
OD-2026-10-08-015 (option A: an adult's column follows their own consent). See
"Changes after the GO" at the end; the sections below are the plan as GO'd.

**Nothing here changes a gate, a takedown or a publish rule.** Every change is
words, or a read-only answer the server already computes for another screen.
No migration, no new route, no role or permission line.

## Findings

### 8C-F5 `app/admin/consent/page.tsx`: confirmed

- `:626-631` every `photo_media` row on the register gets "not counted · record
  on the Media Consent Audit".
- What the gates actually count (`src/server/pilot/guardianConsent.ts`):
  - a row with `parent_id` set: each linked guardian's latest
    (`currentConsentByGuardian`, `parent_id is not null`, `:417-425`; the
    guardian-desk writer sets `parent_id`);
  - the adult's own row: `parent_id` null, `signed_by_role = 'athlete_self'`,
    counted only when recorded by their own sign-in (`readOwnMediaConsent`
    `:278-312`, `ownConsentCoversNewPublication` `:341-346`);
  - a deleted guardian's refusal: its waiver row keeps `parent_id` null after
    the purge (`waiver_parent_fk` migration, ON DELETE SET NULL) and still
    counts through `retained_media_consent_restrictions` (`:461-528`).
  - Any other `parent_id`-null row (the old register's own entries) is never
    read by a gate.
- The page already receives `parent_id` and `signed_by_role`: domain-get
  returns staff waivers with `WAIVER_STAFF_READ_COLUMNS`
  (`src/server/pilot/intake.ts:1319-1352`). `WaiverRow` (`:46-56`) declares
  `signed_by_role` but not `parent_id`.
- **Fix (page only):** add `parent_id` to `WaiverRow` and label each
  `photo_media` row by what the gates count:
  - `parent_id` set: "guardian consent · the media gates read each linked
    guardian's latest · Media Consent Audit";
  - `athlete_self`: "the athlete's own consent · counts for an athlete 18 or
    older who recorded it themselves";
  - otherwise: "not counted, unless it is a deleted guardian's refusal the
    gates keep · record on the Media Consent Audit".

  The page cannot tell a purged guardian's row from an old register row (both
  `parent_id` null), so the third label says both. Exact words may tighten in
  the build. No route change; intake.ts is not touched (WRONGREC-1 holds it).

### 8C-F1 `app/admin/waiver-status/page.tsx`: confirmed, LEFT OUT (gates disagree)

- `src/server/pilot/waiverCompliance.ts:200` fills the Photo & media column for
  every athlete from `checkGuardianMediaConsent`. The Missing/All signed filter
  (`page.tsx:410-411`) reads that column. For an adult, "Also on file"
  (`clearedTonight.ts:343-345`, `page.tsx:203-206`) uses their own consent.
  `clearedTonight.test.ts:375-376` pins the split ("The worklist column is
  untouched by this lane").
- The adult media gates do not agree with each other for an adult who has made
  no decision of their own:
  - **New publication** (publish claim, admin approve, reopen):
    `guardianConsent.ts:382-398` `assertNewPublicationConsentPath`. Only the
    adult's own consent counts; guardian-era rows count for nothing
    (OD-2026-10-08-015).
  - **Playback**: `videoPlaybackConsent.ts:215-247` (`adultOwnDecision`
    returns null when the adult has no own row, then
    `assertConsentCoversVideo` reads the guardian-era rows as before).
  - **Film Study**: `filmStudyConsent.ts:88-90`. The playback check, then the
    adult's own consent or else the guardian-era `assertGuardianMediaConsent`.
  - So the same adult (guardian-era signed, nothing of their own) is refused a
    new publication but plays back and passes Film Study. One column word
    cannot follow both. Per the brief, the question goes to Jason (below) and
    8C-F1 stays out of this PR.

### 10E-F2 `app/coach/video-publications/page.tsx`: confirmed

- `:80-82` an approved, passed item says "Compliance checks passed. Ready for
  you to publish."; `:421` `cleared` and `:459-467` render a live Publish
  button.
- A withdrawal retracts only `published` rows (`src/server/pilot/publication.ts`
  `suppressUnderHeldLock` `:417-428`, `where … status = 'published'`), so an
  approved item stays approved. Publish then refuses
  (`app/api/pilot/publications/publish/route.ts:156-159`:
  `assertConsentCoversVideo` throws GUARDIAN_CONSENT_WITHDRAWN, or
  ADULT_OWN_CONSENT_WITHDRAWN for an adult's own withdrawal).
- The list (`GET app/api/pilot/publications/create/route.ts:64-110`) carries no
  consent state, so the page cannot know.
- **Fix:**
  - `src/server/pilot/videoPlaybackConsent.ts`: new read-only helper
    `withdrawnConsentAthleteIds(organizationId, athleteIds)`. It runs the same
    `assertConsentCoversVideo` per athlete and keeps the ids whose refusal is
    `coverageRefusalKind(...) === 'withdrawn'`. It is batched like
    `blockedClipVideoIds` and rethrows faults: a consent read must not degrade
    to "fine".
  - The list GET calls it for its approved+passed rows only and adds
    `consent_withdrawn: boolean` to each item.
  - The page shows "Media consent for this athlete has been withdrawn, so this
    cannot be published." in place of "Ready…", and draws no Publish button on
    that row. Publish already refuses it, so nothing new is blocked.
- **Reader, named as the lane rule asks:** this adds a consent read to the
  publication list. The list's existing scope (`readableAthleteScope`: a
  coach's roster or own submissions, org admin all) is unchanged. A coach in
  that scope already gets this fact: from a publish refusal, and from a
  playback refusal on the same athlete's video. No family sees anything new.
  No audit row is written: a list read is not a publish attempt.
- **Edge (stated, not changed):** an adult with no decision of their own and a
  guardian-era withdrawal reads `withdrawn` here. Publish refuses that adult
  with the "needs their own consent" reason. Both say it cannot be published.
- **Out of the brief, flagged:** a photo-only narrowing, a newly linked
  guardian who has not signed, and an adult with no own consent also make
  publish refuse an approved item that still reads "Ready". Not in this PR
  unless Overwatch widens 10E-F2 at GO.

### 16G-F1 `app/coach/video-publications/page.tsx`: confirmed

- `:69-70` a retracted item always reads "guardian consent was withdrawn or an
  organization admin suppressed it".
- Retraction actually comes from:
  - a guardian's withdrawal or photo-only grant (parent consent route `:106`,
    admin athlete-consent route `:114`);
  - an adult athlete's own withdrawal or photo-only consent (athlete
    media-consent route `:83-93`, `:107`);
  - an admin's retract (video-compliance route `:300-323`).
  All of them go through `publication.ts:417-428` or `retractPublication`
  `:312-330`.
- **Fix (words):** "Retracted from distribution: the athlete's media consent
  was withdrawn or narrowed to photos only, or an organization admin retracted
  it. An admin can reopen it for a fresh review; that review and the publish
  check consent again." It names nobody the coach cannot already see.

### 16G-F3 `app/coach/video-publications/page.tsx`: confirmed

- `:273-283` a refused publish throws into the catch, which sets the message
  and does not re-read. A stale "approved" row keeps its Publish button.
  The route refuses at `publish/route.ts:110-119`, `:156-159`, `:230-234`.
- **Fix:** after a refused publish, re-read the list (`loadPublications`), and
  keep the refusal message on screen. With 10E-F2, a withdrawal then shows on
  the row.

### 10D-F10 `components/ClipTagsPanel.tsx`: confirmed

- `:171-176` the blocked notice blames "a tagged athlete" and says an admin can
  remove the blocking tag, beside `:178` "No athletes tagged on this clip yet".
- `consent_blocked` (tags route `:91`, `videoClipTags.ts:512-546`
  `blockedClipVideoIds`) also counts the clip's own athlete
  (`video_sessions.athlete_id`). When that athlete is the cause, no tag
  exists to remove.
- **Fix (words; the blocked state stays):** the Video Analysis page
  (`app/coach/video-analysis/page.tsx:967`) passes the clip's own athlete id,
  which it already shows at `:904`. The panel then words the notice by cause:
  - no clip athlete: a tagged athlete's consent (today's words);
  - a clip athlete and no tags: "this clip's athlete's media consent does not
    allow video", with no remove-the-tag line;
  - both: the consent of "this clip's athlete or an athlete tagged on it", and
    "if a tag is the cause, only an organization admin can remove it". The
    panel cannot tell which from the one boolean the route returns.
  Notes stay hidden.

### 16G-F7 `components/AthleteMediaConsentPanel.tsx`: confirmed

- `:81-95` `load` is guarded only by `openRef`. A read from before a close and
  reopen (or one that started before a save, `:126-143`) can land after the
  newer read or the save's answer and overwrite it. Its failure path (`:91-94`)
  also clears the view regardless.
- **Fix:** a read ticket the way `AdultPathwayPanel.tsx:110-125` does. Each
  read takes `++ticket`. Close and a save's own answer void older tickets.
  Success and failure apply only for the newest ticket.

### 16C-F7 `src/server/pilot/videoPlaybackConsent.ts`: confirmed

- `:351-375` the three retained-restriction refusals say only "a current
  guardian" can lift them.
- For an adult with no decision of their own, their own consent lifts it:
  `adultOwnDecision` `:215-247` returns `plays` before the retained loop.
  At 18 a guardian's consent change is refused (`guardianAccess.ts:86-93`), so
  for an adult a current guardian cannot lift it at all.
- The same sentence is in `guardianConsent.ts:234` (`GuardianConsentMissingError`,
  retained message), reached for an adult by Film Study (`filmStudyConsent.ts:89`).
- **Fix (words only; the gate stays):** "…until a current guardian records a
  new consent that covers video; an athlete who is 18 or older records their
  own instead." Same at `guardianConsent.ts:234`. Codes unchanged.

## Questions

QUESTION FOR Jason: For an adult athlete (18+), which answer should the
Photo & media column on the waiver-status page give?

- Official (8C-F1): the column and its Missing / All signed filter read the
  guardian consent check for everyone. For an adult who has made no decision of
  their own, the media gates differ:
  - new publication counts only their own consent (OD-2026-10-08-015);
  - playback and Film Study still read the guardian-era rows.
  Which should the column follow for adults?
- Options:
  - **A (Recommended): their own consent.** The column says Signed only when
    the adult has consented to video themselves, the same as "Also on file"
    and the publish rule. A guardian can no longer change consent at 18, so the
    adult is the one staff would ask.
  - **B: playback's reading.** Their own decision if they made one, otherwise
    the guardian-era answer.
  - **C: leave the column as it is**, guardian check for everyone.
- Plain: when a member turns 18, should the waiver list's photo column show
  their own yes/no, or what their parent said before?
- Checked, not answered in: docs/current/OWNER_DECISIONS.md, OD-2026-10-08-015
  (rules new publications only) and OD-2026-10-19-001 (staging OK on the "Also
  on file" line, not the column); the lane brief ("a lane's deferral, not a
  ruling").

## File allowlist (PR b)

- `docs/current/CONSENTFIX1B_PLAN.md` (this plan)
- `apps/web/app/admin/consent/page.tsx`, `page.test.tsx` (8C-F5)
- `apps/web/app/coach/video-publications/page.tsx`, `page.test.tsx` (10E-F2, 16G-F1, 16G-F3)
- `apps/web/app/api/pilot/publications/create/route.ts`, `route.test.ts` (10E-F2)
- `apps/web/src/server/pilot/videoPlaybackConsent.ts`, `videoPlaybackConsent.test.ts` (10E-F2 helper, 16C-F7)
- `apps/web/src/server/pilot/guardianConsent.ts` (16C-F7, one message); `guardianConsent.test.ts` only if it pins that message
- `apps/web/components/ClipTagsPanel.tsx`, `ClipTagsPanel.test.tsx` (10D-F10)
- `apps/web/app/coach/video-analysis/page.tsx` (10D-F10, one prop)
- `apps/web/components/AthleteMediaConsentPanel.tsx`, `AthleteMediaConsentPanel.test.tsx` (16G-F7)
- `apps/web/src/server/pilot/apiRouteInventory.json` only if its mechanical
  scan of the list GET changes (merge origin/main first; shared file)

Not touched: intake.ts and every WRONGREC-1 file. Not touched: waiverCompliance.ts,
clearedTonight.ts and waiver-status (8C-F1 is out). No open PR (#2479, #2408,
#2364) holds any of these files, checked at plan time.

## Named test

```
cd apps/web && npx jest app/admin/consent/page.test.tsx app/coach/video-publications/page.test.tsx app/api/pilot/publications/create/route.test.ts src/server/pilot/videoPlaybackConsent.test.ts components/ClipTagsPanel.test.tsx components/AthleteMediaConsentPanel.test.tsx
```

Pass: all green, with new cases for each finding. The new cases are run
against main's code first and must fail there. Plus `npx tsc --noEmit -p .`
and eslint on the changed files.

## Size

About 150-200 changed lines outside tests (8C-F5 ~30, 10E-F2 ~60 across
helper, route and page, 16G-F1/F3 ~10, 10D-F10 ~30, 16G-F7 ~20, 16C-F7 ~10).
Tests about 300-400.

## Changes after the GO

- **8C-F1 included** (Overwatch: answered by OD-2026-10-08-015, option A). For
  an athlete 18 or older, `readOrganizationWaiverRoster` fills the Photo &
  media column from their own consent (`adultOwnMediaConsentAsWaiverStatus`:
  signed only when `ownConsentCoversNewPublication`, withdrawn when they
  withdrew, otherwise missing); a minor's stays the guardian check. The column,
  its Missing / All signed filter and the gym-setup checklist line follow it.
  Playback and Film Study are not touched. `clearedTonight.test.ts` no longer
  pins the split.
- **Allowlist additions, beyond Overwatch's three files:**
  `src/server/pilot/waiverCompliance.test.ts` (the rule's own tests);
  `src/server/pilot/waiverStatusFailsClosed.test.ts` (the repo's guard requires
  every file comparing a consent status to be registered with the direction it
  fails; one entry for waiverCompliance.ts, which fails closed). Both test
  files.
- **Review fixes:**
  - the withdrawal mark on the list is asked only for athletes in the caller's
    own scope, not for a coach's own draft outside their reach;
  - the list reads take a ticket, so the older of two reads cannot land last;
  - the guardian-row label says "for an athlete under 18";
  - the waiver-status line says "no longer counts for a new publication";
  - a refusal that lands after the adult panel was closed is not shown on the
    next open.
- **Named test** also runs `src/server/pilot/waiverCompliance.test.ts` and
  `src/server/pilot/clearedTonight.test.ts`.
