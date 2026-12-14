STATUS: BUILT under "OVERWATCH: GO for the one PR, as planned" (PR #2728), with its three points applied below

# ADMINRECS-1 plan: what the office reads about guardians, consent and escalations

```text
SESSION: ADMINRECS-1 (claude/keen-ramanujan-binbfg)
MIGRATIONS: NONE
STACKED ON: NONE
CONTESTED: NONE (the 19 open PRs' file lists, read with gh api on 2026-12-13, touch none of the files below)
SCOPE: App Overwatch lane brief WAVE3B_2026-12-13, section ADMINRECS-1 (findings 32B-F1, F2, F3, F4, F6), under Jason's "i give you permission to get lanes going in its cloude" (2026-12-11)
```

Base: origin/main `721ae84b`, the SHA the outside review (round 32) read. Nothing has merged since, so no finding is dropped as already fixed. Each finding was re-read in code at that SHA by this lane (OBSERVED = read in code, file:line; not run). The rulings below are App Overwatch's technical rulings from the brief, not Jason's.

Checked for rulings that already cover these, none found that blocks or changes them: `docs/current/OWNER_DECISIONS.md` (searched "photo-only", "photos only", "ended at 18", "link_ended", "not known"). OD-2026-10-05-016/-021/-022 and OD-2026-10-06-006 rule what photo-only consent does to video; this plan changes none of that. The "retained no" ruling (Jason 2026-10-05, "Keep the 'no'", cited at `src/server/pilot/guardianConsent.ts:464-467`) is kept as is.

All paths below are under `apps/web/`.

## Findings, confirmed at origin/main 721ae84b

| ID | Confirmed? | Where (OBSERVED) | What happens |
|---|---|---|---|
| 32B-F1 | Yes | `src/server/pilot/guardianConsent.ts:533-535` `retainedRefusesConsent` counts only a retained status that is not signed, so a purged guardian's signed photo-only choice leaves `ok` true (`:644`); `app/api/pilot/admin/athlete-consent/route.ts:278` sends `consent_ok: row.consent.ok`, and `retained_refusal` (`:296-302`) needs `ok` false; `app/admin/athlete-consent/page.tsx:599-601` then prints "Consent on file". The video gate still refuses it: `src/server/pilot/videoPlaybackConsent.ts:357` walks `consent.retained`, and `videoPlaybackConsent.test.ts:160` already shows a retained photo-only row alone gives `GUARDIAN_CONSENT_EXCLUDES_VIDEO` | The audit says "Consent on file" for a minor whose video is blocked |
| 32B-F6 | Yes | `app/admin/athlete-consent/page.tsx:99-104` `onFileDetail` on an adult's row (`guardianCounts` false) returns the status and day only; `:535-537` prints it as "On file: signed, recorded …", beside "Not needed (18 or over)" (`:518-519`) | An old guardian's form reads as if it still counted |
| 32B-F2 | Yes | `app/admin/escalations/page.tsx:275` `closeResolve()` runs before the fetch, clearing the dialog and the typed note (`:121-125`); the catch at `:290-291` sets only the action message; the list is re-read only on success (`:287`) | A failed or lost close loses the reason and leaves the list as it was |
| 32B-F4 | Yes | `app/admin/people/page.tsx:1158-1166` a thrown fetch or an unreadable 2xx body both fall to the catch at `:1186-1187`, which shows "Could not remove that guardian link"; `load()` is never called on that path, so the child stays listed | A lost reply reads as "failed", and the list is not read again |
| 32B-F3 | Yes | `app/admin/people/page.tsx:2138` prints "Link ended at 18:" and `:2172-2185` offers Remove on every link, ended or not; `src/server/pilot/staffProvisioning.ts:1207-1212` refuses removing a login's only linked athlete | A guardian whose only child turned 18 is offered a Remove the server refuses |

## The fix, per finding

- **32B-F1** (ruling: that row says photos only; video stays blocked exactly as now). `route.ts`: on a minor's row where `consent.ok` is true, add `retained_photo_only: true` when a retained row is signed and does not cover video, judged with the same `normalizeWaiverStatusText` the gates use (`waiverCompliance.ts:356`). Only the flag goes out, as with `retained_refusal`: no former guardian's key or record. `page.tsx`: that row's badge reads "Consent on file: photos only, not video". Per Overwatch's GO, the badge carries the limit on its own, with no line beside it. The row stays under the "Consent on file" filter, since photo consent is on file. `guardianConsent.ts` and `videoPlaybackConsent.ts` are not changed.
- **32B-F6**. `page.tsx` `onFileDetail`: on an adult's row the detail ends "· no longer counts for a new publication (18 or over)". Narrowed in review: at 18 a guardian's answer stops counting for a new publication (OD-2026-10-08-015), but playback of footage already published still reads it when the adult has made no decision of their own (`videoPlaybackConsent.ts` `adultOwnDecision`), so a bare "no longer counts" would be false for a guardian's withdrawal.
- **32B-F2**. `escalations/page.tsx` `handleResolve`: the dialog stays open, with the typed reason, while the close is sent (Resolve and Cancel disabled, Resolve reads "Resolving…", Escape does nothing meanwhile). On an answered success it closes as now. On an answered refusal the record is read first: if it shows the escalation resolved (the server also refuses a second close), that is what is said and the dialog closes; otherwise it stays open with the server's words in the dialog's alert. The list is read again either way. On a lost reply (fetch threw, or the answer could not be read) it says "Not known whether it was resolved. Reading it again…", reads the escalations again, and then says what the record shows: resolved (the dialog closes, "The record shows this escalation resolved."), still not resolved (dialog stays open with the reason: "The record shows it is not resolved. Your reason is still here."), or still not known (the read failed, or worked but no longer lists it, as happens to a resolved escalation about a deleted athlete). The shown tab is re-read after every outcome. Per Overwatch's GO: the words say what the record shows, never that this press did it (another admin may have), and a re-read that fails after a refusal or lost reply leaves the list already on screen as it was.
- **32B-F4**. `people/page.tsx` `removeGuardianLink`: an answered refusal (non-2xx with the server's error) is shown as now. A lost reply (fetch threw, or the answer could not be read) says "Not known whether the link was removed. Reading the list again…", calls `load()`, then says what the record shows: the link is still listed ("The record still shows <person> linked to <athlete>: not removed."), it is gone ("The record shows <person> no longer linked to <athlete>."), or the list could not be read ("Still not known whether <person>'s link to <athlete> was removed: the list could not be read."). Per Overwatch's GO, that re-read keeps the list already on screen when it fails (`load(true)`).
- **32B-F3** (ruling: leave the button out on an ended link; the server's refusal stays). `people/page.tsx`: no Remove control on a link with `link_ended` true. `staffProvisioning.ts` is not changed.

No role, gate, reader, consent rule or audit row changes; no new route, field write, message or migration. The one new response field (`retained_photo_only`) is on a route whose readers and roles do not change.

## File allowlist (one PR)

- `app/api/pilot/admin/athlete-consent/route.ts`, `route.test.ts`
- `app/admin/athlete-consent/page.tsx`, `page.test.tsx`
- `app/admin/escalations/page.tsx`, `page.render.test.tsx` (the dialog's existing tests live there)
- `app/admin/people/page.tsx`, `page.test.tsx`
- `src/server/pilot/videoPlaybackConsent.test.ts` (test only)
- `docs/current/ADMINRECS1_PLAN.md` (this file)

Size: about 150 to 200 changed lines outside tests. One PR.

## Test (pass/fail)

`cd apps/web && npx jest app/api/pilot/admin/athlete-consent/route.test.ts app/admin/athlete-consent/page.test.tsx app/admin/escalations/page.render.test.tsx app/admin/people/page.test.tsx src/server/pilot/videoPlaybackConsent.test.ts` passes. New cases:
- F1: route gives `consent_ok: true, retained_photo_only: true` for linked guardians all signed with video plus a retained signed photo-only row; not on an adult's row, not on a plain row. The playback gate, given that same consent result (`ok` true), still refuses with `GUARDIAN_CONSENT_EXCLUDES_VIDEO`. The page prints the photos-only badge and line.
- F6: an adult's row reads "no longer counts (18 or over)"; a minor's row does not.
- F2: refusal keeps the dialog and the reason and re-reads; lost reply re-reads and says resolved / not resolved; success closes.
- F4: lost reply re-reads and says removed / still linked.
- F3: no Remove on an ended link; Remove still on a live one.

Negative control: the same new cases run against origin/main's source and the F1-F6 wording, dialog and Remove cases are expected to fail (the gate case passes on main by design: it proves the video stays blocked).

## Questions

None.
