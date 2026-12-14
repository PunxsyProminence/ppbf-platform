# LOSTREPLY-1 PR a plan: a coach message or review re-sent after a lost reply saves once (23B-F6, 23B-F7)

Read-only plan. No source file is changed by this PR until "OVERWATCH: GO".

## Confirmed at origin/main 470537d (OBSERVED)

- **23B-F6 confirmed, with moved paths.** The route is `apps/web/app/api/pilot/intake/domain-upsert/route.ts` (not `app/api/pilot/domain-upsert`). Its comment "NOT CLOSED HERE ... needs a request key from the page" is at ~156-160. `MessageAthlete.tsx` `send()` (~75-110) posts a `coach_note` with no key. `createCoachObservation` (`src/server/pilot/intake.ts` ~945-975) mints `randomUUID()` per call and inserts with no conflict clause. Save, audit row, shadow event and metric are already one `withTransaction`, so only the resend duplicate remains.
- **23B-F7 confirmed, client side only.** `CoachWorkspace.tsx` `submitCoachReview` (~2639) mints `review_${Date.now()}` per press (line ~2660). The server is already idempotent on `review_id`: coach-reviews route ~59-94 treats a known id as the same review (update branch, stored author kept), and `upsertCoachReview` (`entities.ts` ~426-445) inserts `on conflict (organization_id, review_id) do nothing`. A resend with the SAME id is one row. The stale comment at `submitCoachReview` (~2640) is wrong and gets corrected.
- **23F-F10 is PR b**, not in this PR.

## Fix

1. **MessageAthlete.tsx**: one `useRef` key per intended send, created (uuid) when a send starts and none is held, reused on every retry, cleared only after a confirmed save (the existing confirmed branch) or when the athlete or the words change. Sent as `payload.note_id`.
2. **domain-upsert route + intake.ts**: for `coach_note`, an optional `payload.note_id` (uuid, validated) becomes the `note_id`. `pilot.coach_observations` is already `primary key (organization_id, note_id)` with `note_id uuid`, so the insert becomes `on conflict (organization_id, note_id) do nothing returning`; **no migration, no unique key**. On conflict the stored row is read: same athlete, same coach, same note_type and same text means a replay, answered with the same `entity_id` and no second audit, shadow or metric row (the first send wrote them in its own transaction); anything else is refused as a conflict (an id cannot be used to overwrite or probe another note). Without `note_id` behaviour is unchanged.
3. **CoachWorkspace.tsx** (my hunk only): the review id is held in a ref per intended send, made once, reused on retry, new only after a confirmed save or when the session changes. The server needs no change, so the coach-reviews route is NOT edited (COACHREVIEWS-1 PR b #2589 is a plan-only PR holding only a doc, but I leave the route alone anyway). Order: 23B-F7 is built last inside this PR.

No role, gate, reader or consent change; who may send, read or remove is unchanged.

## File allowlist

`app/api/pilot/intake/domain-upsert/route.ts`, `src/server/pilot/intake.ts`, `components/MessageAthlete.tsx`, `components/CoachWorkspace.tsx` (review send hunk), their tests (`route.test.ts`, `messageAthlete.test.tsx`, a new `coachWorkspaceReviewResend.test.tsx`, a pg test only if a database runner exists for it). No migration, no route inventory change.

## Named test

`npx jest --runInBand app/api/pilot/intake/domain-upsert/route.test.ts components/messageAthlete.test.tsx components/coachWorkspaceReviewResend.test.tsx`. Cases: a resend with the same key writes one row and returns the same id; a different key writes a second; a same key on a different athlete or text is refused; the page reuses one key across a failed send and a new one after success; the review page reuses one review id across a failed and a retried press. Negative control: the same cases are run against origin/main's source and must fail.

## Size

About 150-200 changed lines outside tests. Under 400.

## Notes

- Dependencies are not installed in this container; I will install from the allowed npm registry after GO to run the named test.
- Open-PR file check: no open PR touches these four files (#2589 changes one doc only).
- Questions: none. OWNER_DECISIONS has no ruling on request keys for these sends; none reversed.
