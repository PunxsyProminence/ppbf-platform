# LOSTREPLY-1 PR b plan: a recognition is saved once, and a failed audit write leaves nothing saved (23F-F10)

Read-only plan. No source file is changed by this PR until "OVERWATCH: GO". PR a (23B-F6, 23B-F7) merged as 2be375c7.

## Confirmed at origin/main fb5bbcd (OBSERVED)

- **23F-F10 confirmed.** `app/api/pilot/achievements/recognition/route.ts` POST (~76-118): `createRecognition` (`src/server/pilot/achievements.ts` ~418-455) inserts through the pool (`query`, its own autocommit), then `writePilotAuditEvent` runs as a separate pool write with no transaction. If the audit write throws, the recognition is already saved but the route answers an error (`jsonError`). `components/CoachRecognitionPad.tsx` `sendRecognition` (~139-195) shows "That did not send. Try it again." (the `!response.ok` branch ~167-170 and the `catch`), and a retry saves a second recognition. The route has no PATCH or DELETE by design, so the extra one can never be removed. `recognition_id` is minted by the server (`recog_${Date.now()}_${uuid8}`) per call, so a retry after a lost reply also saves twice (same class as 23B-F6).
- Same shape as 11D-F5, 13C-F8, 13D-F3 (a save and its audit row are not one transaction).
- Only caller of `createRecognition` outside tests: this route.

## Fix

1. **One transaction.** The route runs `createRecognition(..., client)` and `writePilotAuditEvent(..., client)` inside `withTransaction`. The role gate, `assertActorCanAccessAthlete` and the `getCoachDisplayName` read stay before it (pool reads, not holding the transaction's connection). A failed audit write rolls the recognition back: nothing saved, and "Try it again" is then true.
2. **Request key.** The pad keeps one client UUID per intended send (athlete, kind and note), made when the send starts, reused on retry, dropped after a confirmed save or when the athlete, kind or note changes. Sent as `recognition_id`. The server validates it as a UUID and stores it as the `recognition_id` text (`recog_<uuid>`), inserting `on conflict (organization_id, recognition_id) do nothing` on the existing primary key `(organization_id, recognition_id)`: **no migration, no new unique key**. A repeat with the same athlete, coach, kind and note answers with the same recognition and writes no second audit row (the first send's committed transaction wrote it). The same id with anything different is a 409, nothing written. No `recognition_id`: old behaviour (server-made id), now also inside the transaction.
3. The audit row stays as it is: kind, never the note; `event_type: 'create'`, `entity_type: 'recognition'`, same details.

No role, reader, gate or consent change: who may send (coach, organization admin), read, or remove (nobody) is unchanged. No new warnings, no AI, no wording change (the pad's failure text stays; it becomes accurate).

## File allowlist

`app/api/pilot/achievements/recognition/route.ts`, `src/server/pilot/achievements.ts` (`createRecognition` only), `components/CoachRecognitionPad.tsx`, and their tests (`achievements.test.ts`, `coachRecognitionPad.test.tsx`, a new route test). If a registered-route inventory note cites a shifted line in this route, I update that one note line in `apiRouteInventory.json` (a registration file; origin/main merged in before READY). No migration.

## Named test

`npx jest --runInBand app/api/pilot/achievements/recognition/route.test.ts src/server/pilot/achievements.test.ts components/coachRecognitionPad.test.tsx`. Cases: the save and the audit row run on the same transaction client; a failing audit write rejects the transaction and answers an error with the recognition not committed (transaction stood in as in domain-upsert's route test); a repeat of the same `recognition_id` returns the same recognition and writes no second audit row; the same id with a different kind, note, athlete or coach is a 409; a non-UUID id is a 400; the pad sends one id, reuses it after a failed or lost send, and makes a new one after a confirmed save or a changed note. Negative control: the same cases against origin/main's source of the three source files must fail. A real-database rollback check would need a pg suite; I will extend `earnedItems.pg.test.ts` only if embedded PostgreSQL runs here, otherwise the declaration says UNIT and PARTIAL.

## Size

About 150 changed lines outside tests. Under 400.

## Notes

- Open-PR file check: no open PR touches these files (REREAD-4 PR b holds `AthleteAchievements.tsx` and the Locker pages, not these; #2364 only adds a research doc).
- Questions: none. OWNER_DECISIONS has no ruling on request keys here, and the plan reverses none.
