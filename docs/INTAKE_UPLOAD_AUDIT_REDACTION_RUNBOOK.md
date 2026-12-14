# Intake upload audit redaction — `redact-intake-upload-audit`

Until PR #1122 (2026-10-03) every athlete intake upload also wrote a `pilot.audit_events` row of
`event_type = 'shadow_research_upload_requirement'` whose `details.research_requirement` copied the
uploaded file's name, often a child's: "Review <type> (<file name>) and validate routing to
<queue>." (`git show 40df6e742^`, `shadow.ts` `buildUploadResearchFields`). #1897 deletes the
research rows themselves; this tool removes the name from the matching audit rows and keeps the rows.

Rulings: Jason 2026-11-09, "Redact the names"; behind it OD-2026-10-02-015 D4 and OD-2026-10-03-002
section 1. Overwatch, applying it (2026-11-09): `research_requirement` only, because it was the only
key that carried the name; `details.knowledge_gap` was a fixed sentence per classification and stays.

## What it changes

- Rows: `event_type = 'shadow_research_upload_requirement'`, `details->>'source_event_name' =
  'SHADOW_UPLOAD_CLASSIFIED_AND_ROUTED'`, `details->>'source_entity_type' = 'shadow_intake'`, no
  `redacted_at` key yet; in the organization named at dispatch or in all organizations
  (`ALL_ORGANIZATIONS`, which also takes a row with no organization). Never a text match.
- In each: `details.research_requirement` becomes
  `[redacted 2026-11-09: intake file name; Jason 2026-11-09 'Redact the names']`, and
  `redacted_at` (ISO UTC) and `redacted_fields` (`["research_requirement"]`, or `[]` for a row without
  that key) are added. Every other key stays byte for byte; the apply checks that in the database
  before it commits.
- Not touched: any other event_type. The upload's other audit rows (`shadow_classification`,
  `shadow_routing`) never held the name (`git show 40df6e742^`). The name also sits outside
  `pilot.audit_events` (the intake tables, `pilot.shadow_events` payloads,
  `pilot.shadow_authority_checks` metadata). App Overwatch applied this ruling's principle to the
  copies there (OD-2026-12-03-017 item 7); `redact-intake-file-name-copies`, below, redacts them.
- One `pilot.audit_events` row (`event_type = 'update'`, `entity_type = 'audit_details_redaction'`,
  `entity_id` = the organization, or `no-organization`) per affected organization, holding the
  fingerprint, counts, the redacted audit_ids and the ruling.

It prints audit_ids, counts, organizations, the created_at range and the `plan_fingerprint`. It never
prints a details value.

## Running it (Overwatch)

Dispatch the `redact-intake-upload-audit` workflow:

1. `target` staging, `organization` `ALL_ORGANIZATIONS`, `mode` dry-run. Smoke test of the workflow.
2. `target` production, same `organization`, `mode` dry-run. The read-only production count; it also
   runs in the `production` environment, so it waits for the same GitHub approval. Report to Jason:
   `counts` (in scope, already redacted, all rows of the event type), `by_organization`, the
   created_at range and the fingerprint.
3. On Jason's word for that run: `target` production, the **same** `organization`, `mode` apply,
   `confirm_redact` = `REDACT INTAKE UPLOAD AUDIT ROWS`, `expected_fingerprint` = the fingerprint from
   step 2. The job runs in the `production` environment, where Jason approves it in GitHub.
4. A production dry run with the same `organization`: `counts.in_scope_unredacted` 0.

Order against #1897's cleanup does not matter: that tool selects only from
`pilot.shadow_research_requirements`; each tool's own record row in `pilot.audit_events` is outside the
other's selection.

## What the fingerprint protects

It is sha256 over the scope, the selection, the marker and every planned row (audit_id, organization,
whether it has `research_requirement`). The apply re-reads the rows with them locked and refuses
(`PLAN_FINGERPRINT_MISMATCH`, before any write) unless that reading gives the fingerprint Jason
approved. It also refuses if the update touches a different number of rows than planned, if any row
in scope is left unredacted, or if any other key of a planned row changed, and commits only after
those checks. The CI suite `redactIntakeUploadAudit.pg.test.ts` is the rehearsal.

## The copies outside the audit rows — `redact-intake-file-name-copies`

An upload also writes the file name into up to five tables
(`apps/web/app/api/pilot/shadow/upload/route.ts`; a refused upload writes only its authority check,
and an upload into an existing case writes no case). App Overwatch's GO on #2398
(OD-2026-12-03-017 item 7) covers four of them. Q1 A: the copies; the
document's own name, `pilot.intake_documents.file_name`, stays, because reviewers open the document
by it. Q2 A: every row that matches by structure, at any date, so the tool can be run again.

| Table | Rows it selects (by structure, never a text match) | The copy |
|---|---|---|
| `pilot.shadow_events` | `event_name` `SHADOW_UPLOAD_CLASSIFIED_AND_ROUTED`, `entity_type` `shadow_intake` | `payload.file_name`, `payload.research_requirement` |
| `pilot.shadow_authority_checks` | `action` `intake.shadow_upload`, allowed or refused | `metadata.file_name` |
| `pilot.intake_cases` | `source_shadow_intake_id` set | `payload.file_name`; `summary` only when it is exactly `SHADOW upload: ` and that name |
| `pilot.shadow_intake` | every row (the upload is its only writer) | `file_name` |

A jsonb that already holds `redacted_at` is counted as done.

**What it prints.** Both modes print the `plan_fingerprint`, then, per table, `to_redact` and
`already_redacted` (with `holding_file_name` and `holding_research_requirement` for
`shadow_events`, and `summary_other_form` for `intake_cases`), then
`stored_paths_outside_quarantine`. The scope is always every organization. It never prints an id, an organization,
a date or a value. An apply then prints the rows it redacted per table and the number of organizations.

**What `mode` apply changes.** In each planned row, each copied key it holds becomes the marker above, and
the jsonb gains `redacted_at` (ISO UTC) and `redacted_fields` (the keys replaced). An intake case
whose summary was the copy gets `SHADOW upload: ` and the marker, and `"summary"` in `redacted_fields`.
`shadow_intake.file_name` becomes the marker. Every other key and column stays; the apply checks that
in the database before it commits. It adds one `pilot.audit_events` row (`event_type = 'update'`,
`entity_type = 'intake_file_name_redaction'`, `entity_id` = the organization) per affected
organization, with the fingerprint, the counts per table and the ruling, and no ids. It re-reads the
plan with the rows locked and refuses (`PLAN_FINGERPRINT_MISMATCH`, before any write) unless that
reading gives the fingerprint typed at dispatch. It also refuses before it commits if an update touches a
different number of rows than planned (`UPDATE_COUNT_MISMATCH`) or the end state is wrong
(`END_STATE_MISMATCH`). The CI suite `redactIntakeFileNameCopies.pg.test.ts` is the rehearsal.

**Stored paths (Q4 A, #2398 comment 7398684036).** From 2026-07-13 to 2026-07-24 the route stored each upload under a path
that held the file name. The report counts those rows by structure: `shadow_intake.file_path` and
`intake_documents.blob_path` not under `quarantine/`, and the `pilot.documents` rows promoted from
them. Nothing changes them: the path is the stored file's key. If a count is not 0, renaming the
stored files is separate work, which App Overwatch assigns; it needs storage access.

### Running it (Overwatch)

The job runs on the Azure runner when `PPBF_AZURE_DB_RUNNER` is `'true'` and the run is from main.
- The runner's guard admits it only once the runner image carries its line in
  `infra/gh-runner/allowed-jobs.txt`: a rebuild and a roll (`infra/gh-runner/README.md`, Upkeep).
  Until then, a dispatch from main with the switch on is refused by the guard; nothing is read.
- The runner stops an hour after its container starts (`REPLICA_TIMEOUT_SECONDS` 3600), and `launch`
  starts it before the production approval is asked for. Dispatch production when the approver is
  ready. If the approval came too late, cancel the run and dispatch again. Re-run with "Re-run all
  jobs", never "Re-run failed jobs".

1. `target` staging, `mode` report. A smoke test of the workflow.
2. `target` production, `mode` report, on Jason's word. It runs in the `production` environment, so
   it waits for that environment's GitHub approval. Report the counts and the fingerprint to Jason.
3. On Jason's word for that run: `target` production, `mode` apply, `confirm_phrase` =
   `REDACT INTAKE FILE NAME COPIES`, `expected_fingerprint` = the fingerprint from step 2. It waits
   for the same approval. If an upload has written a copy since step 2, it refuses
   `PLAN_FINGERPRINT_MISMATCH` and writes nothing: go back to step 2.
4. `target` production, `mode` report: every `to_redact` 0, unless uploads have written copies
   since. It can be run again, production each time on Jason's word.
