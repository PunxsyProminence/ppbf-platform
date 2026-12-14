STATUS: READY-FOR-MERGE-CHECK

# COMPREG-1 PR b plan: the SHADOW deletion-request queue (App build lane, 2026-12-14)

Read-only plan. Nothing is built until a comment starting "OVERWATCH: GO". Brief: COMPREG-1, PR b, in `docs/lane-briefs/WAVE5_2026-12-14.md` (branch `overwatch/lane-briefs`, commit `b5389d7118dd9d2f2729f197237e8811b80ab40d`), plus "Every lane" in `WAVE3_2026-12-13.md` and "Every lane, added" in WAVE5. PR a is #2778; the two share no source file (the brief allows this plan to open while PR a is read).

All paths are under `apps/web`. Checked at origin/main `794bd80bb7fe6e2d45a5d1d522abb211aa3cb127`. No migration. No role, gate or permission change: the route keeps `requireRole(principal, ['organization_admin', 'admin'])` on GET and POST (`route.ts:40, 63`), and every function keeps `requireOrganizationAdmin(actor)` as its first line (`shadowConversations.ts:1014, 1105, 1171`), before anything is read.

## Brief header

```text
SESSION: COMPREG-1 PR b (claude/stoic-hopper-2qcc3x-queue)
MIGRATIONS: NONE
STACKED ON: NONE
CONTESTED: NONE (no open PR touches these files; file lists of all open PRs read with gh api on 2026-12-14)
SCOPE: COMPREG-1 PR b, WAVE5 brief (App build lane, 2026-12-14), under "i give you permission to get lanes going in its cloude" (2026-12-11)
```

## Findings at origin/main (all OBSERVED)

| # | Finding | At main? | Where |
|---|---|---|---|
| 7 | 8D-F7: the queue reads the newest 200 of every status, so an old waiting request can drop off while the screen says none are waiting | Confirmed | `src/server/pilot/shadowConversations.ts:1060-1063` (`where ... ($2::text is null or r.status = $2) order by r.requested_at desc limit 200`); the component filters open ones from that list (`components/ShadowDataDeletionQueue.tsx:155`) and prints "No requests are waiting on a decision." when none are in it (`:182-184`) |
| 8 | 8D-F8: the decision commits, then the audit row is written; if that fails the admin is told it was not updated | Confirmed | complete commits in its own transaction (`shadowConversations.ts:1107-1159`); deny is a single statement (`:1172-1185`); the route then calls `writePilotAuditEvent` outside both (`app/api/pilot/admin/shadow-data-requests/route.ts:85-105`); an audit failure falls to `jsonError` (`:120`), a 500, and the component shows `payload.error || 'The request was not updated.'` (`ShadowDataDeletionQueue.tsx:113-117`) for a decision already committed |
| 9 | A lost reply says "Network error -- nothing was changed" | Confirmed | `ShadowDataDeletionQueue.tsx:145-149`; a 5xx goes to the same "not updated" line (`:113-117`) |

Nothing in these files has merged since the brief's check at `794bd80b` (that is current main). Not already ruled: searched `docs/current/OWNER_DECISIONS.md` for deletion request, shadow-data-requests, 8D-F7, 8D-F8, audit, transaction; the rulings found (what is cleared, what is kept two years, counts only in the audit row) are kept as they are and are not reopened.

## Item 7: an open request never drops off

**Server** (`listShadowDataDeletionRequests` only). Two reads instead of one, in the same function:
1. Open ones (`pending`, `approved`), read whole, oldest first: `order by r.requested_at asc, r.request_id asc`, no limit.
2. Decided ones (`completed`, `denied`), the newest 200 by when they were decided, `order by r.completed_at desc nulls last, r.request_id desc limit 201`; the 201st row only says there are more and is dropped.

The function returns `{ items, decidedLimit: 200, moreDecided: boolean }`; `items` is the open ones followed by the decided ones. With a `status` filter (the route's existing `?status=`, used by no screen today: grep over `app/`, `components/` and `e2e/` found no caller), an open status reads whole and a decided status reads the newest 200 the same way. The two per-row counts (`conversations_pending`, `conversations_held`) are unchanged.

"Newest" for decided ones means most recently decided (`completed_at`, which both complete and deny set, `:1112, 1176`), not most recently asked. That is the order an admin looks back through; say if you want `requested_at` instead.

**Route** (GET). Passes `decidedLimit` and `moreDecided` through: `{ ok: true, items, decidedLimit, moreDecided }`. The 400 on an unknown status stays (`route.ts:46-48`).

**Component.** Open ones come first, oldest first, as the server sends them. "No requests are waiting on a decision." is said only when the read succeeded and no open row came back, which now means none is on file. When `moreDecided` is true, under the decided ones: "Showing the 200 most recently decided requests. Older decided requests are on file and not shown here." No control to page through decided ones: the brief asks that the screen say so, not that it pages.

## Item 8: the decision and its audit row, both or neither

`completeShadowDataDeletionRequest` and `denyShadowDataDeletionRequest` write the audit row themselves, with `writePilotAuditEvent(event, client)` on their own transaction, after the status claim and (for complete) after the clearing, as `transitionComplianceViolation` does (`compliance.ts`, the `audit` parameter written on the same client). Deny becomes a `withTransaction` too. The event is exactly the one the route writes today (`route.ts:85-104`): `event_type 'update'`, `entity_type 'shadow_data_deletion_request'`, the actor's id, role and organization, and `details` holding `action` and the three counts only, never which conversations, `shadow_mirror: false`. The route stops writing its own. An audit failure throws, the transaction rolls back, the request stays `pending` (or `approved`) and no chat is cleared.

The route maps that thrown error to a 500 as now; the component treats a 500 as not known (item 9), and the re-read then shows the request still waiting.

## Item 9: a lost reply is not "nothing was changed"

In the component, for complete and deny:
- 2xx: as now (the server's counts, then the queue is read again).
- 409 and other 4xx: a refusal, shown on the row in the server's words as now ("That request is no longer open. Reload the queue." for a 409, `route.ts:114-118`).
- 5xx or a dropped connection: "It is not known whether this was recorded. The queue is being read again." Then the queue is read again, and the row says what the record shows: "The queue still shows this request waiting. You can try again." (a second complete or deny of a decided request is refused with the 409 above, so trying again is safe), or "The queue now shows this request as cleared." / "... as denied." (never with counts, which only the lost answer had), or, if the re-read fails, "The queue could not be read again. Reload before acting on it." The armed confirm stays armed until the answer is in; the buttons stay disabled while the send is out.

## Every read, added or changed ("Every lane, added")

| Read | While it runs | When it fails | Server work |
|---|---|---|---|
| Queue load (two queries in one call) | "Loading requests..." as now | "The request queue could not be read..." as now; no count, no "nothing waiting" line | Open: every pending/approved row of one organization, two count subqueries each (as now). Decided: 201 rows, same subqueries. Today it is 200 rows of any status |
| Re-read after an unknown answer | Rows stay; the row's own line says it is being read again | The row says the queue could not be read again; the "nothing waiting" line is not shown over a failed read | One more queue load |

The "No requests are waiting" line and the decided-limit line are the two statements that use the list; both are shown only after a read that succeeded.

## Files (PR b)

Source: `src/server/pilot/shadowConversations.ts` (the list, complete and deny functions only), `app/api/pilot/admin/shadow-data-requests/route.ts`, `components/ShadowDataDeletionQueue.tsx`, `docs/current/COMPREG1_PRB_PLAN.md` (this plan), `package.json` (one line for a new pg suite).
Tests: `src/server/pilot/shadowDeletionQueue.pg.test.ts` (new), `src/server/pilot/shadowDataDeletionRequests.test.ts`, `app/api/pilot/admin/shadow-data-requests/route.test.ts`, `components/shadowDataDeletionQueue.test.tsx`.
As built: `src/server/pilot/shadowConversationDeletion.pg.test.ts` changed by one line (`.items` for the list's new shape); it still passes. Read, not changed: `e2e/support/adminNarrowFixtures.ts` (mocks the route with the old shape, which the screen still reads).

## Named test and negative control

Named test: `src/server/pilot/shadowDeletionQueue.pg.test.ts` (real database):
- a pending request older than 200 decided ones is in the list, first; 201 decided ones give `moreDecided: true` and 200 of them;
- an audit write that fails (a test-only trigger on `pilot.audit_events` in the disposable database) leaves the request `pending`, its chats uncleared and no audit row, for complete; and leaves it `pending` for deny;
- a complete and a deny that succeed each write exactly one audit row with the counts and no conversation id.
Component cases: a 500 and a dropped connection say "not known", read the queue again and say what it shows; a 409 is a refusal; "No requests are waiting" is not shown when an open one is on file past 200 decided ones; the decided-limit line.
Negative control: the same cases against origin/main's three source files must fail; I record which. This container ran the embedded-Postgres suites for PR a (`npm run test:migrations:compliance-register-paging`, 6 of 6, and `deletion-scope-b`, 87 of 87, on 2026-12-14), so the pg suite and its negative control run here as well as in CI.

## Size

About 60 lines in `shadowConversations.ts`, 20 in the route, 70 in the component: about 150 changed lines outside tests.

As built: 411 changed lines outside tests (`git diff --numstat origin/main`): `shadowConversations.ts` +116/-26, the route +3/-25, the component +174/-66, `package.json` +1. Over Overwatch's "about 300". Most of the growth is the GO's changes in the component (a deadline on every request, numbered reads, rows kept on a failed re-read, aria-disabled with a ref guard, focus after a decision, the not-known answers), and in the server the one-statement read and the audit row moved into the decision's transaction (its 25 lines left the route).

## Questions

None. One choice for Overwatch to see: decided requests are ordered by when they were decided (`completed_at`), not when they were asked.
