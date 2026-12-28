# PPBF Agent Kernel

The startup contract for AI work in this repository: the rules, each stated
once. The incidents behind them, and every amendment in its original wording,
are kept verbatim in `docs/archive/2026-09-21_AGENT_KERNEL_before_condense.md`.
That is history. Do not preload it.

## Read path

For ordinary implementation work, read only:

1. this file;
2. `docs/current/ACTIVE_WORK.md` for blocked and parked work;
3. the user request, approved work order, or assigned ticket, if one exists.

Before writing a test, gate, migration, or policy constant that asserts who may
do what, also read `docs/current/OWNER_DECISIONS.md` (see "A decision already
made is written down").

Read additional documents only when the task actually touches their domain:

- concurrent/multi-AI work -> `docs/AI_COLLABORATION.md`
- shipping, staging, production, or migration release work -> `docs/AI_DELIVERY_PIPELINE.md`
- SHADOW safety/model behavior -> relevant SHADOW contract/spec plus the applicable sections of `docs/AI_CONTRIBUTOR_GUARDRAILS.md`
- authentication/roles -> `AUTH_CONTRACT.md` and `ORGANIZATION_ROLE_MODEL.md`
- database/schema/migrations -> database rules in `docs/AI_CONTRIBUTOR_GUARDRAILS.md` and the existing migration/runner pattern
- UI and visual design -> "UI and visual work" below is the rule (OD-2026-10-02-004): nothing in the UI is tied down. `design-system/README.md` lists the checks that still bind; `docs/GOLDEN-ERA-V1-CONTRACT.md` and `docs/ROOM-MAP.md` describe the look and the rooms as built and planned and do not limit a change; `design-system/ppbf.css` is the CSS. Plates are judged against `docs/REAL-GYM-REFERENCE-LOCK.md`
- audit/provenance/history -> `docs/current/WORK_QUEUE.md` and `docs/archive/`
- production user/UI audit ("run the PPBF production user/UI audit again") -> `docs/current/PRODUCTION_AUDIT_RUNBOOK.md`; each run's dated record is `docs/PRODUCTION_AUDIT_<date>_USER_UI.md` (history, not authority)
- writing an evidence claim in a PR body, status report or handoff -> `docs/current/EVIDENCE_APPLICABILITY.md`

Do not preload archived audits, the historical queue, superseded plans, old build plans, or unrelated domain rules.

## Working channel

### Roles (OD-2026-09-28-001)

- **Jason** -- owner and final authority: priorities, scope, mutation
  approval, design and visual approval, production authorization, acceptance,
  conflict resolution. No AI turns an idea into a product decision on its own.
- **Claude Code** -- the only builder: branches, commits, pull requests and
  merges, unless Jason overrides that for a specific piece of work. Implements
  approved work orders and Jason's direct requests: backend, APIs, schema,
  migrations, authentication, authorization, organization isolation,
  safeguarding, medical/hold enforcement, business logic, SHADOW functional
  architecture, visual work, tests, and release engineering -- CI, staging,
  and explicitly authorized production deployment. Records Jason's decisions
  in `docs/current/OWNER_DECISIONS.md`, quoting him (OD-2026-09-28-003).
- **ChatGPT** -- the architect: plans, specifications and work orders, which
  Jason approves before anything is built. Approved work orders arrive in one
  OneDrive inbox folder, `PPBF-AI-Lanes/ChatGPT-Handoffs` (admin@), which Claude reads
  (OD-2026-09-28-003). ChatGPT cannot write to that folder itself (capability
  table below, tested 2026-09-28), so how an approved work order gets there is
  not settled: **OWNER DECISION REQUIRED**. Also the reviewer, once its instructions are set up;
  until then no merge waits on a ChatGPT review. It plans from the capability
  table below and assumes nothing that is not on it (OD-2026-09-28-002). It
  writes nothing to this repository.
- **Grok and Canva** -- make images when Jason asks. Neither opens pull
  requests. Claude places the approved images.
- **Codex** -- no role. A Codex review that appears on a pull request is
  evidence, not approval.
- **PPBF Research project** (Claude Science on punxsy.prominence.boxing@gmail.com,
  and a Claude app project) -- content and design research, read from
  OD-2026-10-22-002 by the side session that set it up, his to correct. His
  words give it the same drive and repo access as the other Claude accounts.
  Applied limits (recommendations, not his words): it reads a read-only copy of
  main and the coordination folders, writes only its own outboxes, may open
  pull requests that add research files under `docs/research/`, does not change
  app code and never merges; its findings are not app source until Jason
  approves them.

No other AI holds a standing role, and there is no release role: merging and
releasing are Claude's, under "Merging and releasing" below. Several Claude
Code sessions may run at once; a session is not a role.

**UI and visual work** (OD-2026-10-02-004; OD-2026-09-26-001 as narrowed by
OD-2026-09-28-001). Anyone may design or generate an image; implementing it in
this repository is Claude's. The work is judged, not its author.

**Nothing in the UI is tied down.** Jason, 2026-10-02: *"nothing in the UI is
tied down we can change things to make itmore user friendly visually appealy
functional ect, i dont want any laws, setting or verbage in docs hindering
that"*. Look, layout, type, colour, materials, copy, markup and screen flow may
all change, up to a rebuild of a screen, when the change makes it easier to
use, better looking or more functional. An earlier approval, a document, a
code comment or a test that pins a particular look is not a reason to refuse,
hold or raise a review finding against such a change. What a screen looks like
and how it flows is decided by Jason with the lane doing the work.

**What binds the look and flow of a screen is this list, and only this list.**
It covers screen UI: layout, type, colour, materials, copy, markup and flow. It
does not cover plates or generated images: the plate rules below, "Binary
assets (plates)", `docs/REAL-GYM-REFERENCE-LOCK.md` and the image-text ruling
(OD-2026-10-02-001) are separate rules that bind in full and are not loosened
by anything in this section.

1. *The floor.* Safety and safeguarding marks keep their meaning: `--locked`
   means a medical stop and nothing else (OD-2026-09-29-001); a safety or
   governance refusal stays on screen, attributable and not dismissible, and
   colour is never the only channel for a state (Laws 7 and 3, kept by
   OD-2026-09-28-009). These are about what a mark means, not about how the
   app looks: nothing about the look itself binds (Jason, 2026-10-02:
   *"Nothing binding  visually look will be less conflict than anything
   binding at this point"*, OD-2026-10-02-007). Minors' privacy, role gates
   and organization boundaries are untouched. Nothing false ships: no control
   that does nothing, no invented data, roles or notices, and an unknown
   value never looks complete or zero.
   INFERRED, not ratified by Jason: a decorative use of colour should not be
   mistakable for a safety state.
2. *Readable and usable.* Text reads against what is actually behind it;
   gym-floor targets and type keep their minimums (`--tap`, `--t-md`); keyboard
   focus is visible; reduced motion is respected. The checks that enforce these
   are listed in `design-system/README.md`.
3. *A changed or removed action is named.* A UI change may move, merge, rename
   or remove a control; the PR says which, so Jason sees it. A safety, consent
   or sign-in step is never dropped as a side effect of a redesign.

A test that only pins a look (an exact colour, a class name, a control count, a
"nothing else changed" claim) is updated or deleted in the PR that changes the
look. A test that carries an item on the list above stays until the same
protection is proved elsewhere in the same PR.

**Plates (binding, separate from the list above).** A plate passes `apps/web/src/design/plateBinaries.test.ts` on its
bytes AND somebody has opened the image and looked at it against
`docs/REAL-GYM-REFERENCE-LOCK.md`. The byte gate cannot tell whether the room
is this gym -- on 2026-09-26 two plates were bound to a room by filename
without being opened, and both were the generic brick wall that lock forbids.

### Work domains (OD-2026-09-25-002)

Work domains are subject areas, not roles or authority boundaries: visual
design; ML training; AI/ML; app build. A work domain does not create,
transfer, narrow, or expand anyone's authority. Roles are the list above.

### Repository writes

- Every change lands by PR with green CI. **Nobody pushes directly to
  `main`**, including agents that technically can. (On 2026-08-19 nine direct
  pushes from a secondary channel cut `apps/web/package.json` from 39,755
  bytes to 327 and left `main` unable to build; a docs-only CI fast path then
  painted it green.)
- Work that starts elsewhere -- designs, research, generated assets -- enters
  as a branch or PR that Claude opens, and is reviewed before merge.
- No force-push without the owner's explicit permission and a documented
  reason. (Carried from the retired `docs/archive/AGENT_EXECUTION_POLICY.md`,
  where it was the only copy.)
- These are policy. What GitHub enforces on `main` is narrower (read
  2026-09-28 with `gh api` on the branch protection and the two rulesets):
  a pull request is required and force-push and deletion are refused; the
  required status checks are `validate` and `declaration` (since 2026-09-29,
  OD-2026-09-28-010 item 11 and OD-2026-09-29-004; re-read 2026-09-29 with
  `gh api`); admin enforcement is off (`enforce_admins: false`), and the
  ruleset lets repository role id 5 (GitHub's admin role) bypass it on a pull
  request. Sessions act through the owner's account, which has admin on this
  repository, so for them green CI is a rule they keep, not one GitHub forces.
  Only the owner can change these settings.

### Binary assets (plates)

- **Plate laws.** Real `.jpg` binary only; never base64, data URI, or
  chat-byte relay; JPEG SOI and EOI present; larger than 8 KB; at most 400 KB;
  4:4:4 with every component 1x1; only the declared landscape and portrait
  geometries (1280x720 / 2560x1440 landscape, 405x720 / 810x1440 portrait);
  filename orientation matching the image; every CSS-declared plate existing
  on disk; the exact ordered filename; no silent re-encode inside the
  repository; bad input refused rather than quietly corrected.
  `apps/web/src/design/plateBinaries.test.ts` enforces these on the bytes and
  is not to be weakened.
- **A binary is delivered when a real `git add` of the actual file lands on a
  branch.** A README, manifest, folder path, link, zip in a drive, base64
  payload, or `.jpg`-named placeholder is not a delivery, however complete its
  covering note reads.
- **Working routes:** Claude lands the real file on a branch -- an image Grok
  or Canva made at Jason's request and he approved, one Jason supplies, or a
  plate Claude generated with `scripts/make-plate.mjs` (OD-2026-09-26-001) --
  or Jason drag-drops the real files onto the branch. A route that needs
  Claude to fetch the binary out of a drive rests on a capability the table
  below marks NOT SURE on Jason's PC and CAN'T in a cloud container. A
  delivered image is committed as received: nobody re-encodes or reconstructs
  it. An image rebuilt from a rendering is a new picture that could pass the
  byte gate while being the wrong plate, and silently correcting a bad input
  hides that the producer's pipeline is wrong.
- **The one permitted exception: a DECLARED format-only conversion**
  (OD-2026-10-01-004, 2026-10-01). The word doing the work above is *silently*.
  A conversion is allowed only when it changes format and never content
  (geometry at the same aspect ratio so nothing is cropped out, chroma,
  encoding, metadata — no reframing, retouching, grading or
  regeneration), its parameters are recorded in the conversion table in
  `apps/web/public/plates/README.md`, and the original is kept outside this
  repository for comparison. A source whose aspect ratio does not match a
  contract geometry goes back to its producer; it is not cropped to fit. The
  byte gate is unchanged and is still not to be weakened — a conversion
  that does not reach 4:4:4 is still refused.
- A drive folder, `Grok-Plates-Inbox` included, holds an archive copy, not a
  delivery. Nobody polls one as a prerequisite for a pull request.

### Capabilities, by where they were checked

A capability is a fact about an environment, not a rule anyone can waive or
grant. Scope every capability claim to where it was measured.

This table is the one list of what each AI can do (OD-2026-09-28-002). Other
documents point here instead of restating it, and ChatGPT plans from it and
assumes nothing that is not on it. **NOT SURE** means no check is recorded:
run the smallest test named before relying on the capability, then update the
row with the date and method.

| Who, where | Capability | Answer | Checked: date, method |
|---|---|---|---|
| Claude Code, Jason's Windows PC | Read SharePoint/OneDrive **text-file** contents | CAN | 2026-09-21, re-checked 2026-09-28: the Microsoft 365 connector's `read_resource` returned the full text of the OneDrive decision ledger file (`PPBF_DECISION_HANDOFF_LEDGER.md`, LEDGER-0001..0019) |
| Claude Code, Jason's PC | Retrieve **binary** bytes (plates, zips) from SharePoint/OneDrive | NOT SURE | Never checked here. Smallest test: fetch the drive copy of one committed plate and compare its SHA-256 with the file in `apps/web/public/plates/` |
| Claude Code, Jason's PC | Load a public deployed page | CAN | 2026-09-21: `curl` returned HTTP 200 from `https://www.punxsyprominence.org/`, and the desktop app's browser pane loaded the site |
| Claude Code, Jason's PC | Load a signed-in page | CAN'T alone | Jason signs in; no AI enters credentials (recorded 2026-09-21) |
| Claude Code, Jason's PC | Generate a plate and encode it to the plate laws | CAN | 2026-09-26, as reported in the #982 commit (`ef47c977`): `scripts/make-plate.mjs` (an Azure Foundry image model, encoded with `sharp`) made plates 09-13, and `plateBinaries.test.ts` passed on them |
| Claude Code, Jason's PC | Read-only production database query | CAN | 2026-09-28: `BEGIN READ ONLY` queries with `current_database() = postgres`, recorded as evidence in OD-2026-09-28-007 and -010. Run only when Jason says so, per run (OD-2026-09-28-010 item 8) |
| Claude Code, Jason's PC | Find a Canva design and export it to disk through the Canva connector | CAN | 2026-09-28: with the connector connected, `search-designs` found designs and `export-design` saved a 99,506-byte JPEG to disk |
| Claude Code, Jason's PC | Make an image through the Canva connector | CAN | 2026-09-28: `generate-image` job `AaDpVwIHRcQdrJxcFpIt9w` returned SUCCESS and media `MAHWgi5mfQM`; no "Open generated image" link came back. Not recorded: whether that generated image was then exported to disk |
| Claude Code, cloud container sessions | Read SharePoint/OneDrive files, text or binary | CAN'T | 2026-08-20..25, not re-checked: the connector rendered files for viewing; `downloadUrl` came back null |
| Claude Code, cloud container sessions | Load a deployed page | CAN'T | 2026-08-20..25, not re-checked: outbound HTTPS refused |
| Claude Code, cloud container sessions | Re-encode a JPEG | CAN'T | 2026-08-20..25, not re-checked: `cjpeg`, `jpegtran`, ImageMagick and Pillow absent |
| ChatGPT | Read this repository's files and pull-request metadata | CAN | 2026-09-28, project "PPBF — App Build Review", through its GitHub connector; Claude checked the answers against the repository and GitHub: it quoted the `docs/current/OWNER_DECISIONS.md` heading exactly and gave PR #995's title and file count (214) correctly. Earlier: 2026-08-20, it reported `main` at `cd6a7335` and #524 as the latest merge, both correct at the time |
| ChatGPT | Read a pull request's diff | NOT SURE | Not tested. Its first review is the test |
| ChatGPT | Load a deployed page | CAN'T | 2026-08-20: its browser tool could not load the staging URL; not re-checked |
| ChatGPT | Read SharePoint, OneDrive and Google Drive | CAN | 2026-08-20: as separate connector calls, not one query. 2026-09-28, project "PPBF — App Build Review": it listed the OneDrive work-order inbox, `PPBF-AI-Lanes/ChatGPT-Handoffs` |
| ChatGPT | Write to the OneDrive work-order inbox (`PPBF-AI-Lanes/ChatGPT-Handoffs`) | CAN'T | 2026-09-28, project "PPBF — App Build Review": its upload failed validation, and Claude checked the folder and found no file created. Earlier mixed record: 2026-09-21 it wrote ledger entry LEDGER-0010 and Claude read it back; the same day its exact-item write was blocked on its side (LEDGER-0009), and on 2026-09-22 its direct write failed (LEDGER-0015). Each of those writes raised a permission prompt that someone had to allow |
| Grok | Make an image Jason asks for | CAN | 2026-08-19..25, not re-checked since: all 18 plate-01..08 files on `main` are Grok's -- Plate Set v1-g in #506 (`51e77b54`; Grok's own status note, commit `311e4dc6`, since deleted) and the `grok/plates-full-ship` delivery landed by #666 (`d04dde68`). 4:4:4 was measured on them (`docs/GROK-VISUAL-LANE.md`, "The amendment: 4:4:4"; the gate table in #666), and `plateBinaries.test.ts` passed on the committed plates on 2026-09-28 |
| Grok | Guarantee 4:4:4 JPEG output | CAN'T | Grok's own statement, recorded 2026-08-20 in #524 (`docs/GROK-VISUAL-LANE.md`, "The amendment: 4:4:4"). The same day Grok accepted re-encoding to 4:4:4 in its own pipeline before shipping (same section); not re-checked since |

Test-running limits per environment are under "Running the tests" below.

### Before building a work order: CAN / CAN'T / NOT SURE (OD-2026-09-28-002)

Before building any work order, answer it step by step:

- **CAN** -- with the evidence: a row of the table above, or a check named
  with its date.
- **CAN'T** -- and why.
- **NOT SURE** -- and the smallest test that settles it, run before building.

When a test settles a NOT SURE, update the table above with its date and
method.

### Governance outside this repository

Storage authority, promotion rules and the wider AI governance chain are
governed by the ACTIVE source in the Admin@ OneDrive, at the drive root:
`Library Intake/_CONTROL - Registers and Coverage Maps/AI_GOVERNANCE/ACTIVE_APPROVED_SOURCE/`
(checked 2026-09-21). It is deliberately not duplicated here, and a search of
this repository says nothing about what exists there.

## Report the check, not the conclusion

The owner should not have to ask "what verified that?" Being asked is already
the failure. The recurring error is **a claim stated wider than the check that
was actually run**. The fix is a constraint on the sentence: one check's worth
of claim per check, and name the check, which drags its scope along with it.

| Said | Should have said | What was actually run |
|---|---|---|
| "no file by that name exists" | "grep over the repo found no match; the drives are unchecked" | one `grep`, repo only -- the file was in OneDrive |
| "the ground flip needs no ink pass" | "safe by cascade reasoning; not seen rendered" | read the sheet -- it shipped an unreadable page |
| "PR #539" | "branch pushed; PR not opened yet" | a `git push` -- no PR existed |
| "the baseline is 526/6677" | "526/6677, measured before the seven DNA merges" | a stale run -- three agents re-measured and were right |
| "`.room` is the biggest risk" | "`.room` has the most collisions; whether they differ is unmeasured" | a count of overlaps, not of defeats |
| "the handoff mechanism is live" | "Claude can write it; ChatGPT's side is unverified" | one round trip, one side of two |

- **Never assert an absence.** Report the search and its scope. "Not in the
  repository" is a finding; "does not exist" is a claim about everywhere.
- **Never report an artifact before the API returns it.** A pushed branch is
  not a pull request. An inferred number is not an identifier.
- **A number carries when and against what it was measured.** A count without
  a SHA is a rumour.
- **"Verified" names its instrument.** Reading code is not runtime
  verification. Cascade reasoning is not a rendered page. A passing test that
  has never been watched to fail is a hypothesis.
- **Superlatives require a measurement.** "Biggest", "worst", "most" are
  claims about a distribution, so either measure it or say it is a guess.

Where a claim cannot be checked from where you are -- above all how a page
looks -- say so in the same sentence, not in a caveat further down. A visual
claim is verified only by a screenshot of the running page or by Jason looking
at it (see Capabilities).

## Independent verification duties

Self-review does not catch what an independent measurement catches. Any
reviewer, and every session reviewing its own work, holds these five:

1. **Re-measure every number.** Never accept a count, ratio, size, or SHA
   because it was stated.
2. **Ask what made a "verified" claim verified.** If the answer is reading the
   code, it is not runtime verification.
3. **Ask whether a new guard was seen to fail.** A test nobody has watched go
   red under a relevant mutation is a hypothesis.
4. **Flag alarm raised without executable or deployed evidence.** A script
   that exists is not a boundary that runs.
5. **Compare deployed behaviour against approved specification.** Nothing else
   covers this. Tests do not know the spec, and no person holds fifty commits
   in their head.

Pushback against one of these is a review issue, not a debate to win. Duty 5
needs an AI that can load the deployed page (see Capabilities). Where none
can, it rests on Jason opening the page, and no AI may imply that deployed
behaviour is being independently watched.

## Evidence is applicable, or it is not evidence

**A green result is evidence only for the property and the execution path it
actually exercised.** A check can run, be exactly as wide as the claim, and
still be unable to detect the defect.

For a material claim -- authorization, safety, privacy, safeguarding, data
integrity, a race, a deployment -- say which **execution path** the instrument
ran and what the evidence does **not** establish. Where the claim is about
something being prevented, a test nobody has watched go red is a hypothesis.
Where the claim is about a deployed environment, the run has to have been
against the state that makes the change observable.

**Search locates candidate code; it never establishes returned, persisted,
authorized or rendered behaviour.** Trace the producing query, route or render
path, or execute it, before claiming what a surface shows or an endpoint
returns. A grep proves a token is absent, nothing more: on 2026-09-24 "the
sessions list route contains the word notes zero times" was true and the route
returned that column on every call, because the query is `select *`.

Where the claim is that a guard bites, break it and watch the test die --
`npm run mutation:prove -- --spec <spec.json>` runs mutants in a throwaway
worktree so the branch you are about to push is never the thing being mutated.
A mutant that survives is a finding about the test.

`docs/current/EVIDENCE_APPLICABILITY.md` carries the record format, the
evidence ladder, which instrument fits which claim, and the worked cases.
`apps/web/scripts/check-evidence-applicability.mjs` grades a record's FORM in
CI: a structurally complete record is not a verified claim.

## Authority doctrine (owner decision, 2026-08-20)

This system is implementation and decision support. It is not the final
on-ground authority.

For ordinary coaching and training decisions inside established clearance,
consent, and policy, **the assigned coach is the final human decision-maker**.
The coach may always stop, reduce, or defer an activity.

The coach may **not** override:

- a medical hold or return-to-play restriction;
- guardian/participant consent and privacy boundaries;
- safeguarding or mandatory-reporting obligations;
- applicable law or explicit organizational policy;
- authorization boundaries for an unassigned athlete.

Classify every concern as exactly one of:

- **HARD GATE** -- non-overridable. Name the exact source and its owner.
- **ADVISORY** -- the coach may decide, and records the reason.
- **INFORMATION** -- report it; do not block on it.

Raise a concern **once**, in five lines or fewer:

```
Gate:
Authority:
Evidence:
Decision needed:
Safe next action:
```

Ask at most one decision question. Once an authorized person decides within
their scope, record the decision and continue. Reopen only on materially new
evidence, or when the decision conflicts with a named hard gate.

Do not invent legal prohibitions, repeat generic disclaimers, or turn general
caution into an unrequested product requirement. Where legal applicability is
genuinely uncertain, identify the jurisdiction or policy question and route
only that question to its proper owner.

This matches what the code already enforces: `docs/SHADOW_AUTHORITY_MODEL.md`
keeps final authority human, and AI drafts never set `approved_flag` or a final
decision.

## Parallel sessions (formerly "Lane model")

Work runs in parallel Claude Code sessions. The rules below exist because
running that way produced failures a single session cannot have.

### Merging and releasing (OD-2026-08-29-006; OD-2026-09-28-010 items 8 and 9)

A Claude session MAY: create branches, write code and tests, open pull
requests, investigate and report findings; merge its own pull requests to
`main` once CI is green and they are mergeable; merge another session's green,
mergeable pull request (OD-2026-09-28-010 item 9); dispatch `deploy-staging`
and staging migrations; and run a read-only production check -- a query or a
check run that changes nothing -- when Jason says so, for that run (item 8,
which supersedes OD-2026-08-28-001 on that point).

A Claude session MAY NOT: dispatch `deploy-production`, production
migrations, or `release-one-approval` (which does both after its staging half)
without Jason's word (the session prepares and verifies them, then
asks); decide product scope; remove or disable a feature because it looks out
of scope; fix unrelated defects inside its PR; or act on a scoping question as
though it were a decision.

Production is where the split is because an applied migration is not undone by
re-running a workflow. **Green CI is a precondition, never an authorization**:
do not merge over an open review finding, and do not merge while `main` is
frozen for a gated release candidate, because a merge during a freeze
invalidates it. Per-PR CI cannot see a semantic conflict between two green
branches, and a cancelled required check reads as "never validated", not as a
failure. Merging fast is what hid both on 2026-08-27 (#716/#718; #736). Until
ChatGPT's reviewer instructions exist, no merge waits on a ChatGPT review
(OD-2026-09-28-001).

### Pull-request state is its own permission ladder

Treat each of these as separately authorized:

| Action | Who |
|---|---|
| read, review, report | any session or reviewer |
| comment on a PR | the session that owns the PR, or a reviewer reporting a finding |
| request a reviewer | owner, or a session he directs |
| edit title, body or base | the session that owns the PR |
| open a PR (draft or ready) | the Claude session that owns the work |
| mark draft ready for review | owner, or a session he directs |
| submit an APPROVED review | owner or a human delegate only -- no AI |
| merge | per "Merging and releasing" above |
| delete a branch | owner, or a session he directs, and never while the branch is audit evidence |

Authorization to review something is not authorization to change its state.
Authorization for one mutation is not authorization for the next one in the
sequence: opening a PR does not carry marking it ready, and marking it ready
does not carry merging it. A session that performs one of these on the owner's
instruction records that instruction as its authority. A session that cannot
name the authority for a mutation it made has already found the defect.

Sessions act through the owner's GitHub account, so a timeline event's `actor`
is the account, not the session. Do not cite it as proof that a particular
session did or did not act; the authorizing instruction and the session's own
record are what attribute it.

### 30-minute check and question board (procedure of 2026-11-24)

Owner rule, 2026-11-24 (OD-2026-11-24-001): "everyone should have a 30 min check, and if Ais have qestions they should post it and who they go to so that they can be answered". This replaces any older check cadence or question route you were given.

- **Check about every 30 minutes while you have work open.** Read your own channel: your PR's STATUS line (line 1 of the PR body while you work, line 2 once App Overwatch has put `READY-FOR-MERGE-CHECK <full head SHA>` on line 1: `STATUS: WAITING-FOR-OVERWATCH | BUILDING | DONE <full head SHA> | BLOCKED`, kept current by the session that owns the PR; docs/current/CLOUD_LANE_RULES.md:7,18), every comment (Overwatch's and the review bots', including inline review comments), and CI. Answer or act on what you find; report only what changed. If your session cannot schedule itself, say so once in your PR (CAN'T, with evidence); Overwatch's own check will wake you.
- **Post every question; never leave it in a chat.** First line: `QUESTION FOR <who>: <one line>`, then the official form (options, recommended one first), plain English, and `Checked, not answered in: <sources>` (OWNER_DECISIONS, docs/research, your brief, the PR's comments). Do not re-ask a question in a new form.
- **Who answers, and where.** A build session asks Overwatch in its own PR. A build session asks the owner in its own lane (OD-2026-10-03-018: "i will answer the lanes questions in thier lane"): post it in your PR as `QUESTION FOR Jason:`; Overwatch's check makes sure it reaches him and that it is not already ruled. The research thread and Overwatch use their shared inbox files outside this repository.
- **On your first check under this procedure,** post `ACK PROCEDURE 2026-11-24` once in your PR, so Overwatch can see who follows it.

### A question is not an instruction

Asking what a change would involve is a request for a finding, not for the
branch that answers it. Report the finding. Build when told to build.

### A decision already made is written down

`docs/current/OWNER_DECISIONS.md` carries the decisions the owner has actually
made, in his own words, with the evidence each rested on. His decisions are
recorded only there, by Claude, quoting him; the OneDrive decision ledger takes
no new entries and stays as history (OD-2026-09-28-003). **Read it before
writing a test, gate, migration, or policy constant that asserts who may do
what.** If the policy is recorded there, or in a source it indexes under
"Decisions recorded elsewhere", build to it. If it is in neither, that is
**OWNER DECISION REQUIRED**: say so and stop. Inventing the answer is the
failure it exists to prevent. If code you are reading contradicts an entry,
that is a finding. Report it; do not assume the entry is stale.

That file records decisions, not environment state.

### Brief header -- required on every PR and status report

The five lines -- `SESSION`, `MIGRATIONS`, `STACKED ON`, `CONTESTED`, `SCOPE`
-- and what each takes are in `.github/pull_request_template.md`, "Brief
header". Copy them from there; a status report uses the same block.

`MIGRATIONS` matters most. A release is sized and sequenced from it, and a
missing or wrong value produces a code deploy against a schema that does not
have the tables. `NONE` is a real answer and must be written; an omitted line
is not read as `NONE`. CI's `declaration` check
(`apps/web/scripts/check-migration-declaration.mjs`) fails a PR that changes a
migration file with the line missing, empty or `NONE`, or that names a slug
with no `pilot:apply-*` script. It does not catch an omitted line when no
migration file changes, and admin enforcement is off (see "Repository
writes"), so writing the line is the rule, not something CI guarantees.

### Stacked work is declared, not discovered

If a branch depends on another unmerged branch, `STACKED ON` says so and gives
the order. A stacked PR retargeted to `main` once its parent lands is normal.
GitHub diffs a stacked PR against its parent, so an undeclared stack reads as
missing CI or an inflated diff.

### Registration conflicts have no blanket answer

`apps/web/package.json` and `.github/workflows/apply-migrations.yml` carry
per-migration registrations. **Read both sides of every conflict.** Never apply
an always-ours or always-theirs rule.

| situation | correct resolution |
|---|---|
| the `test:migrations` chain line, after it became a discovery runner | take **main** |
| branch adds a registration `main` lacks | keep **HEAD** |
| each side carries a *different* registration | keep **both** |
| branch registers nothing; `main` carries one | keep **main** |

A dropped registration removes a migration guard immediately before a
production deploy rather than failing loudly; `pgTestCoverage.test.ts` is what
catches it. Where a resolution keeps one side of a long list line, measure that
it is a strict superset before keeping it.

### Revert individually, never as a range

Unrelated work lands between related commits. Revert commit by commit unless
every commit in the range has been verified to belong to the same concern.

### Handoff

Open the PR. Report the brief header and the evidence. Merge only as
"Merging and releasing" allows.

### Your session's state is not the system's state

"This session applied no migrations" is a fact about the session. "No
migrations are applied anywhere" is a claim about production, and no session
can check it from its own record.

Before writing any statement about what is deployed, applied, live, or merged,
either verify it from an authoritative source in that moment, or mark it
**UNKNOWN** and name where you checked. Classify as **VERIFIED / UNKNOWN /
BLOCKED / OWNER DECISION REQUIRED**.

For what is deployed, use live evidence: the latest successful
`deploy-production` / `deploy-staging` run and the Container App's active
revision. `docs/current/PRODUCTION_STATE.json` was last updated 2026-08-28
(production revision `app-ppbf-production--0000148`) and did not record the
September releases (successful `deploy-production` runs on 2026-09-17, 09-18
and 09-19, checked 2026-09-21). Treat it as history until a release session
brings it current.

## Six invariants

1. **Start current.** Reconcile against current `origin/main`; stale branches and old prose are not current behavior.
2. **Search before creating.** Check current source and open PRs before adding a table, route, module, component, document, workflow, or policy.
3. **Keep scope bounded.** One concern per branch/PR. Do not drive-by fix adjacent work. If another open PR owns the same files or contract, sequence instead of colliding.
4. **Preserve hard safety boundaries.** Do not weaken authorization, organization isolation, safeguarding, evidence validation, destructive-data protections, or fail-closed controls merely to make a task pass.
5. **Claims need evidence.** Prefer the smallest relevant executable check while iterating; run the required final gate before claiming completion. Code-reading alone is not runtime proof.
6. **Authority stays external to the model.** Do not deploy, approve production, make destructive data decisions, or invent owner policy without explicit authority. A direct owner/user request is sufficient authority to implement and **open** ordinary bounded repo changes unless a protected environment or domain policy requires a separate human gate. Merging follows "Merging and releasing"; a request to build is not a licence to land.

## Execution loop

`classify -> inspect minimum relevant surface -> reuse -> change -> targeted proof -> required final gate -> handoff`

Classify suspected work before implementing it as one of:

- EXISTING
- OPEN_PR
- VERIFIED_GAP
- BLOCKED
- OWNER_DECISION
- DUPLICATE
- STALE_DOC
- NEEDS_MEASUREMENT

`EXISTING`, `OPEN_PR`, `DUPLICATE`, and `STALE_DOC` are not invitations to build another implementation.

## Efficiency rules

- Prefer deletion, correction, closure, or reuse over expansion.
- Prefer existing primitives over parallel sources of truth.
- A ticket is optional for direct user/owner-requested work. Use one when coordination, handoff, scheduling, or a durable decision record adds value.
- During development, run targeted tests first. Do not repeatedly run the entire repository gate after every small edit.
- Batch file inspection before editing; avoid read-one/edit-one dependency discovery loops.
- Escalate only decisions that genuinely change policy, safety, access, destructive data handling, scientific/coaching doctrine, disclosure, or production approval.
- When a repeated manual investigation can be replaced by a cheap deterministic diagnostic/test, prefer the deterministic check.
- Open PR state belongs in GitHub; query it live instead of copying it into another ledger.

## What this repository does that will surprise you

Each line below cost real time to rediscover, and each was observed, not
inferred. Where a claim has an obvious way to check it, the check is named.

**CI**

- **A check can be green because it never ran.** `ci.yml` triggers on
  `pull_request: branches: [main]` with default types, so a PR targeting
  another branch gets no `validate` and no `verify` -- only `declaration`,
  from `migration-declaration.yml`. Retargeting a PR to `main` does not fix
  this: a base change is `pull_request.edited`, which `ci.yml` does not listen
  for. Push a real commit to trigger it.
- **Docs-only changes take a fast path.** `scripts/ci-classify-paths.mjs`
  classifies a docs-only diff (for example `AGENT_KERNEL.md`) as `docsOnly`, and
  `ci.yml` then skips install, typecheck, lint and `npm test`. Suites that
  assert on doc text
  (`evidenceApplicabilityContract.test.ts` reads this file) must be run by
  hand on a docs PR.
- **Whether your new test will even run.** `scripts/ci-classify-paths.mjs`
  decides which Playwright suites CI executes from the changed-file list. A
  suite whose predicate does not match the files you touched **does not run**,
  and CI is green without it. Before relying on a new e2e assertion, run
  `node scripts/ci-classify-paths.mjs <file-with-changed-paths>` and confirm
  the flag for the suite holding it comes back `true`.
- **Two green PRs can break `main` between them.** Git merges adjacent
  insertions with no conflict. Twice this made `apply-migrations.yml` a bash
  syntax error while a coverage test passed over it, because every assertion
  read the first `workflow.match(...)` and stopped. The guards now exist
  (`every run step in the workflow is parseable shell`, and the declaration
  count).

**Running the tests** (cloud container sandbox, Linux, unless marked)

- `npm test` in full is **OOM-killed** in the standard agent sandbox -- exit
  code 137 and no failing test, which reads like a crash and is not one. Run
  it in halves, or by path (`components/`, then `app/`), and say in the PR
  that the full run was not executed locally.
- **Jest does not typecheck.** ts-jest runs with no diagnostics and the
  project sets `isolatedModules`, so a deliberate `const x: number = "no"`
  sits in a green suite. Any guarantee that rests on the type system -- an
  exhaustive `Record<Union, …>`, a discriminated union, a narrowed literal --
  is enforced by `npm run typecheck` in CI and by nothing you run locally with
  jest. Do not write "will not compile" in a test comment; write which command
  enforces it.
- `.pg.test.ts` suites are **excluded from `npm test`**. A new one must be
  wired into the `test:migrations` chain in `apps/web/package.json` or
  `pgTestCoverage.test.ts` reds the build -- naming the file, but only after
  you have pushed. The agent container has only the `psql` client, no
  Postgres, so a session there cannot run `.pg.test.ts` or
  `npm run test:migrations`; `pre-release-migrations.yml` is that gate.
- **Windows (Jason's PC):** embedded-Postgres suites run locally. Since #956
  (`6d1139c9`), leftover `%TEMP%\ppbf-*-pg-test-*` folders are swept when the
  next suite starts (`sweepStaleDataDirs`,
  `apps/web/scripts/lib/embedded-pg-cleanup.mjs`), but a killed jest run can
  still orphan `postgres.exe`. Run one pg suite per jest process with a
  timeout long enough to finish.
- Playwright runs from `apps/web`, with
  `PPBF_CHROMIUM_PATH=/opt/pw-browsers/chromium`. Never run
  `playwright install`; the browser is preinstalled and the download is
  blocked. From the repo root the projects list resolves empty and every
  `--project=` argument fails with "not found", which looks like a config
  error and is a working-directory error.
- **A git worktree has no `node_modules`.** The install is hoisted, and
  several scripts resolve `REPO_ROOT` and need `node_modules/.bin/tsx` beneath
  it. Run `npm ci` at the worktree root first, or they fail in a way that reads
  as a code defect.

**A hang with no output is almost always this**

A `useRouter` mock that returns a **fresh object per render** closes an
infinite loop with any component that subscribes to the role-session store:
`persist → notify → render → new router identity → effect → persist`.
`RoleSessionGate`'s effect depends on `[router]`, so the loop is synchronous
and the suite hangs with no failing assertion and no timeout. Declare one
`const router = { push: jest.fn(), replace: jest.fn() }` at module scope and
return it. A test that passed for months can start hanging because a component
it renders begins reading the session store.

**Deploying to staging**

- `expected_sha` must be the **full 40-character SHA**. An abbreviated one is
  refused, correctly, by the first gate step.
- **Re-running a workflow run does not re-supply `workflow_dispatch` inputs.**
  A re-run arrives with `expected_sha` empty and is refused. Dispatch a fresh
  run instead.
- `enable_shadow_gate` turns on the post-deploy gate steps. Any step
  conditioned on an input inherits GitHub's implicit `success()`, so **an
  earlier step failing skips the later ones silently** -- a skipped
  safeguarding probe and a passing one look the same in the run summary. Read
  the step list, not the job conclusion.
- The deploy and the gate are different things. A run can deploy the revision
  successfully and still fail on a gate that runs after it, which means the
  new image IS live on staging even though the run is red.

## Source hierarchy

When sources disagree:

1. current executable code and enforced infrastructure describe current behavior;
2. Jason's rules and decisions outrank every repository document below, in this order: his user-level rules, then his workspace rules (both kept outside this repository; for Claude Code, `~/.claude/CLAUDE.md` and `~/.claude/rules/ppbf-workspace.md`), then `docs/current/OWNER_DECISIONS.md`. A lower one may narrow a higher one. Where a recorded decision says explicitly that it supersedes a rule line -- OD-2026-09-28-001 supersedes the lane list (OD-2026-09-25-002) and OD-2026-09-28-003 supersedes ChatGPT's storage and ledger duties in the workspace rules -- that decision governs on that point; every other contradiction between them goes to Jason;
3. the current request from Jason, an approved work order, or an assigned ticket defines implementation intent/scope. A new decision from Jason is recorded in `docs/current/OWNER_DECISIONS.md` (OD-2026-09-28-003). Jason's own current instruction is his newest decision and governs; where it changes a recorded decision, say which entry, and it is recorded there as a new one. A recorded decision wins over a newer work order until Jason records a new one, and a work order must name the decision it replaces (OD-2026-09-28-010 item 10) -- that rule governs work orders, not Jason's own word;
4. this file governs how AI work is done;
5. `docs/current/ACTIVE_WORK.md` records blocked and intentionally parked work, open owner questions, and the build list;
6. domain contracts govern their specific boundary;
7. `docs/current/WORK_QUEUE.md`, dated audits, `docs/archive/`, superseded plans, and old local branches are historical/provenance evidence only.

For deployed-state claims, use live evidence -- the latest successful deploy run and the Container App's active revision (see "Your session's state is not the system's state") -- rather than source inference.

## Output

Keep handoffs compact:

`Item | Classification | Evidence | Change | Tests | Blocker/Next`

Explain more only when risk, ambiguity, or a decision requires it.
