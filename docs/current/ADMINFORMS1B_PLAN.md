# ADMINFORMS-1 PR b: SHADOW intake page plan (read-only)

Read at `origin/main` `8b62a91` on 2026-12-14. Nothing is built. Paths are under `apps/web`. File: `app/admin/shadow/page.tsx` (2449 lines) and its test `app/admin/shadow/page.test.tsx`. Nothing else.

## Findings, confirmed at main

- **10A-F5 CONFIRMED.** Classification Panel (`page.tsx:2270-2363`) has Detected Type (`:2287`), Suggested Destination (`:2304`), Confidence (`:2322`), Requires Jason Review (`:2335`) and Destination Route (`:2356`). Each calls `updateSelectedItem` (`:1916-1932`), which only edits the item in `pendingQueue` state. Nothing is sent: the only write is `processReviewAction` (`:1513-1517`), body `{ intake_case_id, action, notes }`. The next `refreshBackendQueue` (`:1303-1349`) rebuilds every item and drops the edits.
- **10A-F6 CONFIRMED.** The badge (`:2282-2284`) reads `selectedItem.requiresJasonReview`, a local flag. Choosing "No" shows "APPROVED FOR IMPORT" while the server status is still `pending_review`. Also confirmed: Confidence "Medium" is made up by the page (`:1335` queue items, `:1852` upload items). The queue read (`ReviewQueueApiResponse`, `:99-112`) returns no type, destination or confidence at all. Detected Type "File Intake" (`:1334`) and Suggested Destination "Admin Hub" (the `suggestedDestination: 'Admin Hub'` line in `refreshBackendQueue`) are page constants too.
- **Notes. CONFIRMED.** Notes live in `item.notes`. Approve/Reject send `item.notes` (`:1517`); Promote parses it (`parsePromotionPayloadFromNotes`, `:448`, used `:1534`). `refreshBackendQueue` runs after every action (`:1524`, `:1566`) and rebuilds `notes` to the page's own line `Documents in case: N | Athlete... | Event...` (`:1336`), so typed notes vanish after Approve and the admin cannot then Import. Worse, with nothing typed, that page-made line is what Approve/Reject send as the note today.
- **10A-F7 CONFIRMED.** `handleItemAction` (`:1647`) -> `handleReviewAction` (`:1579`) -> `processReviewAction` (`:1508`) throws `Error(payload.error)` on a refusal. Nothing catches it: not the button (`:2177`, `void`), not the A/R/I keys, not the command bar (`:1777`). The row shows nothing and the admin sees no answer. Promote has `promoteRefusals` (`:1188`, shown `:2191`).
- **10A-F8 CONFIRMED.** `handleQuickAdd` (`:1906-1914`) only writes a "Blocked ... disabled" console line. The buttons are at `:2258-2271` (`QUICK_ADD_OPTIONS`, `:217`). The empty-queue text at `:2151` says "Use Upload File or Quick Add". The test constant `INTAKE_EMPTY` (`page.test.tsx:369`) holds the same words.

## Fix (no server change, no route change)

1. **Remove the five boxes** and `updateSelectedItem`, `handleQuickAdd`, and the dead fields `detectedType`, `confidence`, `requiresJasonReview`, `destinationRoute` from `IntakeItem`. `QUICK_ADD_OPTIONS` stays only if `Detected Type`-free code still needs it; otherwise deleted (the build checks with grep and tsc).
2. **Badge = the record's own status.** `statusBadge(selectedItem.status)` (`:465`), words from the server status: Pending review / Approved / Rejected / Imported. "APPROVED FOR IMPORT" and the local flag are gone. If `intakeQueueRead` is `unavailable` the panel says the queue could not be read and shows no badge (the item in state is from an older read).
3. **Type and destination as plain text only where the server gave them.** The queue read gives neither, so queue items show none. The upload reply (`ShadowUploadResponse`: classification, routed_queue, document_type) is the one place the server names them: the panel shows those three lines for an item uploaded in this visit, kept on the item as `serverClassification`. Confidence is dropped everywhere. See Question 1 for the list row, which also prints page-made "Data Type" and "Suggested Destination".
4. **Notes kept per item.** New state `typedNotes: Record<intakeCaseId, string>`; the textarea reads and writes `typedNotes[selectedItem.intakeCaseId] ?? ''`. Starts empty (the page-made line is no longer put in the box). `refreshBackendQueue` never touches it. Approve and Reject send the typed notes for that item. Promote parses the typed notes for that item. The entry is deleted when the item is Rejected or Imported successfully (used), or when the admin empties the box. It is not deleted by Approve, because Promote needs it after Approve. Keyed by case id, so it cannot show under another item. A server error or dropped reply keeps it.
5. **Refused Approve/Reject shown on the row.** New `reviewRefusals` state, same shape and same place as `promoteRefusals` (`:2191`), with a `ReviewRefusal` error class like `PromoteRefusal`. Cleared when the admin tries again. Covers button, keys and command bar since all go through `handleItemAction`.
6. **Result not known.** For Approve, Reject and also Promote, only a 4xx is a refusal and shows the server's words. A 5xx, dropped connection, or a failed re-read after the server answered OK shows "It is not known whether this went through." on the row, the page reads the queue again, then shows what the record shows ("The record shows: Approved" etc.). Today Promote labels a 5xx as "Promotion refused" (`:1560`, `PromoteRefusal` on any `!ok`); I change that line to follow the wave rule. See Question 2.
7. **Empty-queue text** (`:2151`): "No pending intake items. Use Upload File to create staging entries." Quick Add heading and buttons removed (`:2258-2271`). Test constant updated.

## Reads the plan adds or repeats

| Read | What it takes off screen while it runs | What it makes the server do |
|---|---|---|
| `POST /api/pilot/shadow/review-projection` after Approve / Reject / Promote (repeated, today's behaviour) | Nothing: the list stays until the answer. | The existing queue projection for the signed-in gym. |
| Same read after an unknown result (5xx / dropped) (new use of the same read) | Nothing while it runs. | Same. |
| On failure of that read | `refreshBackendQueue` sets `unavailable`, closes the write gate (`backendQueueReadyRef`), and the list is replaced by the not-read line (`:2148`). | Nothing. |

Places that use the queue list after a failed read (the list stays in `pendingQueue` state; the page does not clear it). Listed, each checked:
- header counts Pending / Approved (`:2051-2052`): already say "unavailable".
- queue list (`:2148`): already replaced by the not-read line.
- command bar answers (`:1729`, `:1738`, `:1762`): already use `intakeQueueNotRead`.
- A/R/I keys and buttons: already refused (`:1676`).
- Classification Panel (`:2270`): **gap, fixed here.** It reads `selectedItem` from the stale list, so after a failed read it would still show a status badge and Notes box for an old row. It will say the queue could not be read and show no badge.
- The row refusal and "not known" lines (new): not shown from a stale list because the list is not rendered when the read failed; the console log carries the message.

## Allowlist and size

`app/admin/shadow/page.tsx`, `app/admin/shadow/page.test.tsx`. Net change is mostly deletions: about 150 removed, about 90 added outside tests. No migration, no route, no new outgoing message, no AI, no new warning. Open PRs checked with `gh api` at `8b62a91` (#2738 to #2734, #2557 to #2553, #2479, #2408, #2364): none touches `app/admin/shadow/`. The other wave-5 lanes name other files (SHADOWFIX-1 owns `app/shadow/page.tsx`, a different file).

**What stays exactly as it is:** which cases may be approved, rejected or promoted and by whom (`intakeWriteRefusal`, `backendQueueReady`, `item.status !== 'Approved'` for Import, `RoleSessionGate`, route roles). No `requireRole`/gate line changes.

## Tests (named, shown failing on main first)

In `app/admin/shadow/page.test.tsx`, describe "ADMINFORMS-1b":
1. Panel has no Detected Type, Suggested Destination, Confidence, Requires Jason Review or Destination Route controls; no "Quick Add" text or buttons; empty text points to Upload File.
2. Badge for a `pending_review` row reads Pending review and stays so after any click in the panel; "APPROVED FOR IMPORT" never appears unless the server status is approved (then it reads Approved).
3. No "Medium" anywhere; no type or destination text for a queue item; upload item shows the server's classification/queue/document type.
4. Type notes on item A, Approve (200, re-read returns new rows): box still holds the text; select item B: box empty; back to A: text there; Import sends it as `promotion`.
5. Notes are sent with Approve and Reject unchanged from what was typed; empty box sends empty notes (see Question 3).
6. Approve 4xx: server's words on the row. Approve 5xx and dropped fetch: "not known", queue re-read, record's status shown. Re-read also fails: says so, no "saved"/"not saved".
7. Promote 5xx shows "not known", not "refused".
8. After a failed queue read the panel shows the read-failed line and no badge.
Negative control: same tests against `origin/main`'s `page.tsx` shown red.

## Questions

QUESTION FOR App Overwatch: The list row also prints "Data Type: File Intake" and "Suggested Destination: Admin Hub" (`:2161-2163`, Data Type at :2161) for every case; both are page constants, the queue read carries neither. Option A (recommended): drop both lines from the row, same rule as the panel. Option B: leave the row as it is. Checked, not answered in: `OWNER_DECISIONS.md` (searched SHADOW intake, classification panel), `docs/research/`, `W4_SIZING.md`, wave 5 brief ruling (names the panel only).

QUESTION FOR App Overwatch: Promote today calls any non-OK reply a "refusal" (`:1560`). The wave note says only a 4xx is. Option A (recommended): fix Promote's wording in this PR with the same helper; who may promote does not change. Option B: leave Promote, change Approve/Reject only. Checked, not answered in: the wave 5 brief and `CLOUD_LANE_RULES.md` (rule is stated for lanes generally; it does not say whether this page's Promote is included).

QUESTION FOR App Overwatch: Approve and Reject today send the page's own line "Documents in case: N | ..." as the note when nothing is typed. Option A (recommended): send only what the admin typed (empty if nothing), because the line is the page's, not the admin's, and the server already holds those facts. Option B: keep sending it when the box is empty. The note is stored with the review action, so this changes what a note holds for untyped reviews. Checked, not answered in: the wave 5 brief, `OWNER_DECISIONS.md` (searched intake notes, review action).
