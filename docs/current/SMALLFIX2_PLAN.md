# SMALLFIX-2 plan (wave 4, read at origin/main ed33c6f)

Read-only plan. Nothing is built before "OVERWATCH: GO". Paths are under `apps/web`.

**Start-point blocker.** The brief says to start from a main that holds #2727 (SMALLFIX-1). #2727 is still an open draft, not merged. It edits `components/CoachWorkspace.tsx` (+30) and `components/coachWorkspaceBarrierHandled.test.tsx`, and its 32B-F5 change is in `loadBarrierReports`, the same function 34C-F2 touches. So 34C-F1 and 34C-F2 wait for #2727 to merge. The other four findings share no file with any open PR and could go first if Overwatch wants that split.

## Findings, confirmed at origin/main

| Id | Confirmed | Where read | Fix |
|---|---|---|---|
| 34A-F1 | Yes. Page reads the file with `FileReader.readAsText` (page.tsx:176-183), which turns bad bytes into U+FFFD silently. The CLI reads package files with `readFileSync(abs, 'utf8')` (cli.ts:46), same result. | OBSERVED | One shared helper in `src/server/pilot/contentImport/` takes the raw bytes, decodes with a fatal UTF-8 decoder, and also scans for an existing U+FFFD. It returns the line numbers, or none. Page: read as ArrayBuffer, call the helper, refuse before validation or any write, naming the lines and "save it as CSV UTF-8". CLI: same helper in `readPackageDir`, refuse before check or write, same words. A leading BOM is accepted as it is today. |
| 34A-F2 | Yes. cli.ts:447-450 prints "every item is unchanged or absent" with no held count. | OBSERVED | Read how the page gets its held count from the plan result and print the same number in that line. If nothing was held, the line stays as it is. |
| 34C-F1 | Yes. CoachWorkspace.tsx:2327-2330: a non-ok reply sets `failed` ("It was not marked handled."). The server may have stored the write before it errored. | OBSERVED | A 5xx reply takes the same path as a lost reply: the `unknown` line, then the background re-read. A refusal the server states (401, 403, 4xx with an error) keeps its own words. |
| 34C-F2 | Yes. The background re-read (with a signal) deliberately keeps the line (:1616, :2338). | OBSERVED | `loadBarrierReports` reports whether the read succeeded. After a successful read, the "Not known" line for that row is cleared; refusal lines are not touched. A failed read keeps it. |
| 34C-F3 | Yes. `ppbf.filmStudyJobs.v1` in localStorage (page.tsx:165) is the only memory of a running job, and is dropped on 401/403/404 (:433-441). POST in `app/api/pilot/shadow/video-analysis/route.ts:125` always enqueues. | OBSERVED | No database change needed. `pilot.shadow_jobs` already has `organization_id`, `job_type`, `status` and `input_payload->>'videoSessionId'` (pilot_slice_postgres.sql:997). In the POST, after the role, video, Film Study media and consent checks all pass, look for a job of type `film_study`, same organization, same video, status pending or running, and not expired. Run the row through the existing `actorCanAccessJob` check. If one is found, return its job id as 202 "queued" instead of enqueueing; the page then follows it exactly as for a new job. If the actor could not read it, enqueue as today. A job is never returned for a video the caller failed the existing checks on, so nobody sees a job or video they could not before. The lookup is a new function in `shadowJobQueue.ts`. No index is added; the lookup is by organization and status, which the existing index covers. |
| 34B-F1 | Yes. pilotOpsReadiness.ts:164-176 builds the `ingest` block. Readers found: `pilotOpsReadiness.test.ts`, `app/admin/system/page.tsx` and `app/api/pilot/ops/readiness/route.ts` (grep `ingest`: no hit in those two non-test files; will re-check before removing, including `document-intake/config.ts` and `shadowLibrary.ts`). | OBSERVED for the block, UNVERIFIED for "nothing reads it" until that grep is done | Remove the block and its type if nothing outside the test reads it. If something does read it, leave it and say so. |

No finding is already fixed or already ruled. OWNER_DECISIONS.md was not searched for a ruling on these six beyond the brief's own rulings; I will search by subject before the build.

## Allowlist (exact)

- `app/admin/content-import/page.tsx`, `src/server/pilot/contentImport/cli.ts`, new `src/server/pilot/contentImport/encoding.ts`, and the tests beside them.
- `components/CoachWorkspace.tsx` and `components/coachWorkspaceBarrierHandled.test.tsx` (after #2727 merges).
- `app/api/pilot/shadow/video-analysis/route.ts`, `src/server/pilot/shadowJobQueue.ts`, `app/coach/video-analysis/page.tsx` (only if the page needs a change; the server answer may be enough) and tests.
- `src/server/pilot/pilotOpsReadiness.ts` and `pilotOpsReadiness.test.ts`.
- A new shared file reached by pg suites is registered in `scripts/ci-classify-paths.mjs` only if `encoding.ts` is imported by one.

## Tests

- Named pass/fail test: `src/server/pilot/contentImport/encoding.test.ts` (invalid bytes and an existing U+FFFD are refused with line numbers; valid UTF-8 with accents, dashes and a BOM passes), plus a CLI case and a page case that write nothing on refusal.
- Others: CLI held count; barrier handled 5xx says not known and re-reads; "Not known" clears after a successful read; video-analysis route returns the running job's id and does not enqueue, does not return a job the actor cannot read, does not return another organization's job.
- Negative control: the same cases run against origin/main's source and must fail.

## Size and split

Estimated 250 to 330 changed lines outside tests, one PR. If the video-analysis change grows past 400 total, it goes to a second PR. No migration. No role, gate, reader or audit change; the Film Study lookup uses the existing access check and adds no new reader.

## Questions

None. Checked, not answered in: the brief (WAVE4 SMALLFIX-2 rulings), the Wave 3 "Every lane" section, CLOUD_LANE_RULES.md.
