# Licensed Excerpts Loader Runbook

Loads licensed research excerpts from a private Azure blob container into the SHADOW Library.
Every chunk it writes is an **excerpt** (`text_kind = 'excerpt'`, with a locator); it never
writes full text.

| | |
|---|---|
| Rulings | OD-2026-10-03-002 §2 (screen **and** an operator workflow reading a private location); OD-2026-10-05-009 (a new private blob container in the existing storage account, read with the deploy identity); OD-2026-10-05-010 (any locator: page, section or timestamp) |
| Workflow | `.github/workflows/load-licensed-excerpts.yml` (dispatch only) |
| Script | `apps/web/scripts/pilot-load-licensed-excerpts.ts` → `apps/web/src/server/pilot/licensedExcerptLoader.ts` |
| Writes through | `createShadowLibraryDocument` and `createShadowLibraryChunk`, the functions the screen's routes call, so the database rights rule (#1238) applies |
| Tests | `licensedExcerptLoader.test.ts` (validation, hashing, fingerprint, refusals) and `licensedExcerptLoader.pg.test.ts` (real Postgres; a local folder stands in for the container) |

## The excerpt file

One JSON file per document. Put the files at the top level of the container or in folders inside it;
the folder path becomes part of the name the plan shows. Any file that is not `.json` blocks the run.
Whole PDFs stay in SharePoint and never go in this container.

```json
{
  "format": "ppbf-licensed-excerpts/1",
  "source_id": "src_...",
  "document_name": "Author, Title, chapter 4",
  "citation": "Author, A. (2024). Title. Publisher. ISBN ...",
  "excerpts": [
    { "locator": "p. 41", "text": "..." },
    { "locator": "00:12:30", "text": "..." }
  ]
}
```

| Field | Rule |
|---|---|
| `source_id` | An existing Library source **in the organization being loaded**. Register it first on /research. Excerpts are allowed under any rights marker; the plan shows the source's marker. It may instead name the paper: `doi:<DOI>` or `pmid:<PMID>`, lower case, exactly as the shelf's duplicate check writes it. The plan then loads onto the one source in that organization that carries the DOI or PMID and prints its id; if none does, or more than one, the file blocks the run. |
| `document_name` | Required, 300 characters or fewer. |
| `citation` | Required, 1,000 characters or fewer. Stored in the document's and each chunk's metadata. |
| `locator` | Required, non-blank, 200 characters or fewer: a page, section or timestamp. |
| `text` | Required, 20,000 characters or fewer (the same limit as the screen). |
| other | No other fields, at most 500 excerpts, 2 MB per file and 1,000 files per run. |

## Running it

1. Upload the files to the container (Azure Portal → storage account `ppbfstor569749` → container
   `ppbf-licensed-excerpts` → Upload, signed in as admin@).
2. Actions → **load-licensed-excerpts** → Run workflow, with mode `dry-run`:
   - `organization_id`: use `__platform__` for the platform shelf, which only the platform owner
     account can load. A gym id such as `punxsy_prominence` loads that gym's shelf, which only an
     active organization admin of that gym can load.
   - `actor_account_id`: the exact account_id (it is case-sensitive).
3. Read the plan. Each file shows one of these statuses:

   | Status | Meaning |
   |---|---|
   | `new` | Nothing from this file is loaded yet. |
   | `resume` | An earlier apply stopped part way, and this run adds only the missing excerpts. |
   | `complete` | Already loaded. Nothing is written. |
   | `conflict` | The stored copy differs from the file. |
   | `invalid` | The file has problems, listed under it. |

   Any `conflict` or `invalid` file blocks the whole run. Copy the `plan_fingerprint`.
4. Run again with mode `apply`, `confirm_load` set to `LOAD EXCERPTS` and `expected_fingerprint`
   set to the fingerprint you copied. The fingerprint includes the database it was made against, so
   copy it from a dry run of the same target. On production, **both** runs (the dry run and the
   apply) wait for your approval click in GitHub, because the job runs in the production
   environment either way.
5. Review the loaded documents on /evidence. Loaded text waits for review just like text added
   on the screen.

Changing a file after it is loaded gives it a new hash, and the old document still names that
file. The next dry run therefore shows the file as `conflict` and blocks the run, so the change is
never loaded as a quiet second copy. To load the changed version, retract the old document on
the screen, then upload the changed file under a new name, for example `chapter-4-v2.json`.

## Before the first load: the rights apply run (lane R8)

Each source's rights decide what the loader may write to it and what SHADOW may show from it.
So the R8P classes go onto the platform shelf first, then the 85 missing sources are registered,
and only then are the excerpts loaded (plan `docs/current/R8_LICENSED_EXCERPTS_PLAN.md`,
section 4).

| | |
|---|---|
| Rulings | OD-2026-11-29-002 Q2-Q4 (NC → `licensed_excerpt_only`; federal works one at a time; CC BY on the version of record → `open_licence`; each copy takes its original's class; dry run first; the production apply on Jason's go); OD-2026-11-29-004 (Q-R8P-1 A, Q-R8P-2 A, Q-R8P-3 A) |
| Workflow | `.github/workflows/apply-library-rights.yml` (dispatch only; GitHub's runner with the database preflight) |
| Script | `apps/web/scripts/pilot-library-rights.ts` → `apps/web/src/server/pilot/libraryRightsApply.ts` |
| Inputs | R8P table 1 and table 2 in `docs/research/claude-science/`, pinned by hash; the script refuses a changed file |
| Writes | Only `unknown` → `open_licence` or `licensed_excerpt_only`, on `__platform__`, in one transaction, with the screen's `SHADOW_LIBRARY_SOURCE_RIGHTS_SET` event for each change |

1. Actions → **apply-library-rights** → Run workflow:
   - `target` staging, with `confirm_target` retyped;
   - `actor_account_id` set to the platform owner's exact account_id;
   - `mode` dry-run.
2. Read the plan in the log and the result line in the run summary. The counts to expect when
   the shelf holds every listed source, still `unknown` (r8p-verification section 3d):

   | Count | Expected |
   |---|---:|
   | `listed` | 980 |
   | `set_open_licence` | 242 |
   | `set_licensed_excerpt_only` | 75 |
   | `stays_unknown` | 663 |
   | `conflict` | 0 |
   | `missing` | 0 on production |

   The `set_*` and `stays_unknown` counts include any copies on the platform shelf, so the
   figures above hold when `copies_on_platform` is 0 (0 is expected; the importer copies only
   PPBF's own programme source). `found_archived` counts listed sources that are retired: they
   take their class like live ones. Each row the run would change is listed by id, as
   `set unknown -> <class> (<basis>)`.
   - A **`conflict`** is a source someone already marked with another value. It blocks the run
     and is never overwritten (Q-R8-3 A on #2285). No screen sets a source's rights today
     (audit F-162), so stop and post the conflicting ids to App Overwatch, who takes them to
     Jason; dry-run again once they are settled.
   - A **`missing`** source is listed but not on the shelf. On staging it is listed and counted
     only. On production it blocks, and nothing overrides that: stop and report the ids.
   - **`copies_on_platform`** take their original's class. **`copies_elsewhere_counted_only`**
     are copies in a gym's shelf, never changed.
   - A refusal `ACTOR_NOT_REVIEWER` or `NOT_PLATFORM_SHELF` means the account given is not the
     platform owner with a reviewer role.

   Copy the `plan_fingerprint`.
3. Run again with `mode` apply, `confirm_apply` set to `APPLY LIBRARY RIGHTS` and
   `expected_fingerprint` set to the fingerprint you copied. The apply re-plans under lock and
   refuses before any write if anything changed. While it runs (seconds), any other write to a
   Library source waits for it. If it stops with `lock timeout` or `deadlock detected` (someone
   was editing a source at that moment), nothing was written: dry-run again and repeat. A dry run afterwards should read
   `set_open_licence: 0` and `set_licensed_excerpt_only: 0`, with every changed source counted
   under `complete`.
4. Production: the same three steps. Every production run waits for the approval click, and the apply needs
   **Jason's go** once the production dry run has been read. If the database preflight times out
   on a runner the firewall does not admit, dispatch the run again.
5. Optional before and after: **run-checks** with the check `library-rights`
   (`pilot-check-library-rights.mjs`) counts sources by rights value per shelf.

## Then: register the 85 missing sources (lane R8)

The Backbone passages cite 85 sources the platform shelf does not hold: 83 record sources (81
papers and two Boxing Canada documents), ACSM 2021 (counted once, Q-R8PV-1 A) and 58 Pa. Code
ch. 21. The USA Boxing 2026 rule book is already on the shelf as `src_7bf263ff361fe0e5` and is
not registered (Q-R8-8 A on #2294); its passages load onto that source. The excerpt load needs
each of the 85 on the shelf, so the registration runs before any load.

**A paper the shelf already holds is "on the shelf"** (R8-5). Production's shelf held two of the
papers under ids the screen minted (register dry run 46726187044). Staging holds the same two
under their fixed `source_r8_` ids. A paper whose fixed id is not held, and whose DOI or PMID one
shelf source already carries, is not registered and does not block. The plan prints the id it is
held as. On the excerpt side, the converter's files name each registered paper by its DOI (or
PMID), so the loader finds the right source on each target ("Then: convert the Backbone quotes"
below).

| | |
|---|---|
| Rulings | OD-2026-11-29-002 Q2-Q4 and OD-2026-11-29-004 (classes as R8P table 4, with Q-R8P-1 A; ACSM once); Q-R8-4 A on #2285 (type and tier) |
| Workflow | `.github/workflows/apply-library-rights.yml`, `operation` register |
| Script | `apps/web/scripts/pilot-library-rights.ts` → `apps/web/src/server/pilot/libraryR8Registration.ts` |
| Input | R8P table 4 in `docs/research/claude-science/`, pinned by hash |
| Ids | `source_r8_` + 16 hex, the same on staging and production. The excerpt files are named by them, and name the three sources with no DOI or PMID by them |
| Writes | New sources only, on `__platform__`, in one transaction, pending review as a screen registration, with the screen's `SHADOW_LIBRARY_SOURCE_CREATED` event each. The one other write: an on-the-shelf source whose rights are `unknown` takes its R8 class (below) |

Type and tier (Q-R8-4 A):
- ACSM 2021: `clinical_guideline`, tier 1.
- The PA Code: `governing_body`, tier 1.
- The two Boxing Canada documents: `governing_body`, tier 3.
- The 81 papers: `peer_reviewed`, tier 3.

The papers and the Boxing Canada documents also carry `metadata.tier_basis` "registration
default", so a curator can see the tier was not assessed paper by paper. Each source keeps its
DOI and PMID (where it has them) and its Backbone key in metadata.

1. Run the rights apply first (the section above).
2. Actions → **apply-library-rights** → Run workflow:
   - `target` staging, with `confirm_target` retyped;
   - `operation` register;
   - `actor_account_id` set to the platform owner's exact account_id;
   - `mode` dry-run.
3. Read the plan. Expected on a shelf that does not hold them yet:

   | Count | Expected |
   |---|---:|
   | `listed` | 85 |
   | `new_open_licence` | 27 |
   | `new_licensed_excerpt_only` | 9 |
   | `new_unknown` | 49 |
   | `complete` | 0 |
   | `on_the_shelf` | 0 |
   | `shelf_rights_set` | 0 |
   | `conflict` | 0 |
   | `no_identifier_checked_by_a_person` | 3 |
   | `copies_elsewhere_counted_only` | 0 |

   **On production**, after dry run 46726187044, expect `on_the_shelf: 2` and 83 new: 26 / 9 / 48.
   That holds only if both held sources pass the checks under "On the shelf" below; this lane has
   not read them. `shelf_rights_set` is 1 if `source_16274227-2974-4f35-8bec-6f14ed39ca38` is still
   `unknown` (this lane has not read its rights), plus one for each copy of it on the platform
   shelf. On staging, which already holds all 85, expect `complete: 85`, as before.

   Each row prints the fixed id, the Backbone key, its status, type, tier and class. Titles go to the
   database, not the log.
   - **On the shelf:** `on the shelf as <held id> (nothing registered; rights <held>, R8 class
     <class>…)`. A paper is on the shelf when exactly one shelf source carries its DOI or PMID,
     and that source:
     - is `active`;
     - carries the identifier the excerpt files name the paper by (its DOI, or its PMID if it has
       no DOI);
     - carries no other DOI or PMID.

     Nothing is registered for it. Its rights are kept, except in one case: when they are
     `unknown` and the R8 class is `open_licence` or `licensed_excerpt_only`, the source takes the
     class. The line then ends `: set by this run`, and a `- rights <id>: set unknown -> <class>`
     line follows. Copies of it on the platform shelf take the class too, as in the rights apply;
     copies in a gym's shelf are counted, never changed. Any other value is someone's call: the
     line ends `: kept`, and it does not block.
     - A platform copy that kept the paper's DOI or PMID, as the importer's and the rescope's
       copies do, is a second source carrying the paper. The paper then reads "two sources carry
       it" (below), which blocks; it does not take the class.
     - On production only `doi:10.1007/s40279-021-01587-7` can be raised (R8 class `open_licence`,
       CC BY on the version of record). `doi:10.1519/jsc.0000000000001075` is R8 `unknown`.
   - A **`conflict`** blocks the run. Stop and post the ids to App Overwatch.
     - Held with other fields: the fixed id is on the shelf, and the row names the fields that
       differ. A status other than `active`, a changed class, and any registration field changed,
       added or removed count; approval and verification do not. Someone changed a source this
       run registered.
     - The shelf holds the paper, but not cleanly. The row says which case applies:
       - two sources carry it (`as <id> and <id>`). A retired source counts;
       - the held source carries the paper's PMID but not its DOI (`but not by its DOI`);
       - it carries another DOI or PMID (`with another PMID`);
       - it is retired (`which is archived`);
       - two listed papers, one with only a DOI and one with only a PMID, both find the same source
         (`which also carries <key>`). Both rows read so.

       None of these can be settled on /research: the screen cannot retire a source or change its
       DOI or PMID. App Overwatch decides the way through: a database change, or a mapping in code
       (as `SEED_EQUIVALENTS`) in a new PR. Then dry-run again.
     - A copy of an on-the-shelf source already set to another class (a `- rights` line reading
       `conflict`).
   - The 3 sources marked **`(no identifier: checked by a person)`** (58 Pa. Code ch. 21 and the
     two Boxing Canada documents) have no DOI or PMID, so code cannot check them for duplicates.
     Before the apply, search /research for each by title. A match means the same work and edition
     (for example the same Boxing Canada NCCP document and year), not a source that only cites it:
     the shelf already holds a combined rules source that cites 58 Pa. Code §21.4
     (`src_82e9ab923763f249`) and Boxing Canada's Articles and Rules (`src_423b24eb3889224e`,
     `src_c1eadbe1e6b7044d`), and those are other works. If one is the same work, stop and post its
     id to App Overwatch.
   - After a title match, nothing can be registered until code changes. The list is pinned by
     hash, and a source already on the shelf with no identifier is mapped in code
     (`SEED_EQUIVALENTS` in `libraryR8Registration.ts`, as the rule book is). Once that change is
     merged, dry-run again.
   - A refusal `ACTOR_NOT_REVIEWER` or `NOT_PLATFORM_SHELF` means the account given is not the
     platform owner with a reviewer role.

   Copy the `plan_fingerprint`.
4. Run again with `mode` apply, `confirm_apply` set to `REGISTER LIBRARY SOURCES` and
   `expected_fingerprint` set to the fingerprint you copied.
   - The apply holds other writes to Library sources for its few seconds, as the rights apply
     does.
   - A dry run afterwards (with `confirm_apply` and `expected_fingerprint` left empty) should read
     `complete` + `on_the_shelf` = 85, every `new_*` count 0 and `shelf_rights_set: 0`.
5. Production: the same steps. Every production run waits for the approval click, and the apply
   needs **Jason's go** once the production dry run has been read.
6. The registered sources are pending review, like any source registered on the screen. That does not
   hold up the excerpt load (the loader needs the source to exist and reads its rights, not its
   review state), but SHADOW serves a source's passages only once it is approved and verified
   (`libraryServability.ts`). Review them on /research as usual.

## Then: convert the Backbone quotes and load them (lane R8)

The frozen Backbone holds 287 quoted passages, 285 of them distinct per Library source
(r8p-verification section 3). The converter turns them into loader files, one per Library source,
on Jason's PC, where the frozen Backbone is. **Its output is licensed text: it never goes in this
repository, a PR, a log or a test fixture** (OD-2026-10-02-013 answer 2A). It goes from a folder
outside the repository straight to the private container.

| | |
|---|---|
| Rulings | Q-R8PV-1 A (by Library source; a duplicate once); Q-R8-5 B (App Overwatch picks ACSM's 20; Jason reviews the loaded passages on /evidence before the production load); Q-R8-6 (locators); Q-R8-7 A (the 10 rule-book passages load, with the limit below); Q-R8-8 A (the rule book's passages go to `src_7bf263ff361fe0e5`) |
| Script | `apps/web/scripts/r8-convert-backbone-excerpts.ts` (`npm run r8:convert-excerpts`) |
| Inputs, all pinned | `FREEZE_MANIFEST.json` (sha256[:16] `38b52df4c2d8d7a1`) and every Backbone file it opens; R8P table 3 (`8dea50b3515515b1`); tables 1, 2 and 4 through the rights and registration modules |
| Output | One `ppbf-licensed-excerpts/1` file per Library source, named `<source id>.json` (a seed id, or a registered source's fixed `source_r8_` id), each checked with the loader's own parser |

Which source a file names (R8-5):
- A seed source: by its seed id, the same on every target.
- A registered source with a DOI or PMID (82 of the 85): by that publication, `doi:<DOI>` (or
  `pmid:<PMID>`). The loader finds the source that carries it on the target being loaded.
  - On staging that is the fixed `source_r8_` id.
  - On production, two papers resolve to the ids the shelf already held:
    `source_r8_ccab48144d158739.json` → `source_a2046c23-1e58-4e4e-b93c-516a456cf5d3` and
    `source_r8_ec608c4ce0b43db6.json` → `source_16274227-2974-4f35-8bec-6f14ed39ca38`.
  - So the one container serves both targets unchanged.
- The three registered sources with neither (58 Pa. Code ch. 21 and the two Boxing Canada
  documents): by their fixed id.

Locators (App Overwatch, Q-R8-6 on #2285):
- **Catalog passages** take the `location` of the catalog entry that holds them. A passage whose
  entry has no `location`, or one longer than 200 characters, is held out and listed by passage
  id and hash.
- **Record passages** take "location not recorded in the Backbone". The record entries carry no
  location, so each excerpt says so rather than giving a made-up page.

1. Run the rights apply and the registration first, on the target (the two sections above).
2. **ACSM's picks** (Q-R8-5 B). ACSM 2021 has 24 distinct passages and stays `unknown`, so it may
   hold 20.
   - App Overwatch keeps the 20 with the most `instances` in table 3; a tie goes to the lower
     `passage_id`.
   - It writes them as a JSON file outside the repository, keyed by ACSM's source id, with the
     passage hashes from table 3:
     `{"<ACSM source id>": ["<passage_sha256_16>", ... 20 of them]}`.
   - ACSM's source id is printed by the converter when it stops for want of picks, and by the
     registration dry run (`EXT-ACSM-2021`).
3. From `apps/web` on Jason's PC:

   ```powershell
   npm run r8:convert-excerpts -- "<frozen Backbone folder>" --out "<new folder outside the repository>" --picks "<picks file>"
   ```

   Use a new local folder that is not synced to the cloud (not OneDrive, Desktop or Documents).
   The converter refuses an `--out` inside this repository or any other git checkout (symlinks
   and junctions resolved) or one that is not empty. It prints counts, ids, hashes and lengths
   only, never passage text; its error messages name files, pointers and passage ids, never what
   they hold. Expected:

   | Line | Expected |
   |---|---:|
   | `crosswalk_rows` | 287 |
   | `duplicates_written_once` | 2 |
   | `held_out` | 0, if every catalog entry has a location |
   | `files` | 178 |
   | `excerpts` | 281 (open_licence 115, licensed_excerpt_only 16, unknown 150) |

   Each passage held out lowers `excerpts` by one, and the file count too if it was its source's
   only passage; a held-out passage that a record also quotes for the same source still loads,
   once, with the record locator. If the converter stops, it names why: a manifest or file hash that changed, a
   passage whose string does not match table 3, a missing source, or ACSM without picks. Fix the
   cause; do not edit the frozen files.
4. Upload the output folder's files to the container (Azure Portal → storage account
   `ppbfstor569749` → container `ppbf-licensed-excerpts` → Upload, signed in as admin@). Upload
   them at the top level, as the converter wrote them.
5. Staging: **load-licensed-excerpts** (the section "Running it" above), `organization_id`
   `__platform__`, the platform owner's account, dry run. Expect every file `new`,
   `chunks_to_write` equal to the converter's `excerpts`, and `blocked: false`. A file that names
   a paper shows the id it resolved to, as `source_id: <id> (rights <class>, by doi:<DOI>)`. Then
   apply, and dry run again to read every file `complete`.
   - `no source in organization '__platform__' holds doi:…`: the paper is not on that shelf.
     Run the registration there first.
   - `the source … that holds doi:… (<id>) is archived`: the paper is on that shelf only as a
     retired source. Stop and post the id to App Overwatch.
   - `source <id> carries doi:… and pmid:…, which different files name`: one source carries two
     papers the files keep apart. Stop and post it to App Overwatch.
   - `more than one source … holds …`: the shelf carries the paper twice (a retired source
     counts). The screen cannot settle it: post the ids to App Overwatch.
6. Jason reviews the loaded passages on /evidence on staging before the production load
   (Q-R8-5 B).
7. Production: the same dry run (approval click), **Jason's go**, apply, confirming dry run.
8. Embeddings: Actions → **backfill-chunk-embeddings** → Run workflow on the same target, mode
   `dry-run` first. It prints counts only: chunks needing an embedding, split into a missing
   (null) embedding and model drift, in total and per organization. The new excerpts show as
   null embedding under `__platform__`. Then run it with mode `apply`: it embeds in passes of
   500 until none remain, prints the counts before and after, and stops at the first error
   (re-running resumes). A dry run afterwards should read 0. On production both runs wait for
   your approval click. Leave `organization_id` blank for every organization. SHADOW serves a passage only once its source is approved and verified, and shows its text only
   where the source is `ppbf_owned` or `open_licence`. The rest show as titles.
9. Keep the converter's output folder outside the repository until the load is confirmed, then
   delete it. Never paste or attach an output file, or any passage in it, to a PR, an issue, a
   chat or a log. The picks file holds hashes only and may be kept.

Known limits:
- The 10 rule-book passages (the USA Boxing 2026 rule book and 58 Pa. Code ch. 21) are graded like
  research until Library sources carry an `evidence_category` (Q-R8-7 A;
  `docs/backbone/EVIDENCE_VOCABULARY.md`).
- Record passages carry no page or section, only "location not recorded in the Backbone".

## One-time setup (Jason ran these on 2026-11-29, OD-2026-11-29-002)

App Overwatch checked the result on 2026-11-29 with `az` and `gh` (OD-2026-11-29-002): the
container, the two reader grants, the contributor grant and the four variables are in place.
The observations below are from 2026-10-05, before the setup, and are kept as written.

OBSERVED 2026-10-05 (read-only `az` queries):

- Both `app-ppbf-staging` and `app-ppbf-production` use storage account `ppbfstor569749` in
  resource group `ppbf-rg`. Its `allowBlobPublicAccess` is `False`, so no container in it can be
  made public.
- The production environment's OIDC identity is `sp-ppbf-autopilot` (object id
  `dfd90c7b-b15d-40bd-8543-496ae52ff861`; federated credential `github-production-env`).
- The staging environment's federated credential `github-staging-env` belongs to
  `sp-ppbf-staging` (object id `08b89ee5-b79c-4470-aaf5-b3f386c4885b`).
- Which client id each GitHub environment's `AZURE_CLIENT_ID` secret holds is UNVERIFIED, because
  secret values cannot be read. The commands therefore grant both identities read access.
- Neither identity holds a data-plane storage role today. Contributor does not let an identity
  read blobs.

Windows PowerShell 5.1, signed in with `az login` as admin@:

```powershell
$acct = "/subscriptions/d9a46ce8-9257-4ea1-b816-ed5dcf313d41/resourceGroups/ppbf-rg/providers/Microsoft.Storage/storageAccounts/ppbfstor569749"
$scope = "$acct/blobServices/default/containers/ppbf-licensed-excerpts"
```

1. Create the private container (Azure resource; management plane, so it needs no storage key
   and no data role):

```powershell
az storage container-rm create --storage-account ppbfstor569749 --resource-group ppbf-rg --name ppbf-licensed-excerpts --public-access off
```

2. Let both deploy identities read that one container (role assignments):

```powershell
az role assignment create --assignee-object-id dfd90c7b-b15d-40bd-8543-496ae52ff861 --assignee-principal-type ServicePrincipal --role "Storage Blob Data Reader" --scope $scope
```

```powershell
az role assignment create --assignee-object-id 08b89ee5-b79c-4470-aaf5-b3f386c4885b --assignee-principal-type ServicePrincipal --role "Storage Blob Data Reader" --scope $scope
```

3. Let admin@ upload excerpt files to that container (role assignment). Step 1 goes through
   Azure Resource Manager, so it needs no data role.

```powershell
az role assignment create --assignee-object-id (az ad signed-in-user show --query id -o tsv) --assignee-principal-type User --role "Storage Blob Data Contributor" --scope $scope
```

4. Set the GitHub environment variables (GitHub settings; both environments name the same
   container):

```powershell
gh variable set PPBF_EXCERPT_STORAGE_ACCOUNT --env staging --body ppbfstor569749 --repo PunxsyProminence/ppbf-platform
```

```powershell
gh variable set PPBF_EXCERPT_CONTAINER --env staging --body ppbf-licensed-excerpts --repo PunxsyProminence/ppbf-platform
```

```powershell
gh variable set PPBF_EXCERPT_STORAGE_ACCOUNT --env production --body ppbfstor569749 --repo PunxsyProminence/ppbf-platform
```

```powershell
gh variable set PPBF_EXCERPT_CONTAINER --env production --body ppbf-licensed-excerpts --repo PunxsyProminence/ppbf-platform
```

Run the blocks in one PowerShell window: the role assignments use `$scope` from the first block.

No new GitHub secret and no storage key are needed. Role assignments can take a few minutes to
apply. A missing reader role shows up as an authorization error at **Download Excerpt Files**.
(On staging it may surface one step earlier, at **Refuse A Public Container**. The production
identity is a subscription Contributor, so that step's management-level read succeeds even
without the role.)

Cost: one container in an existing account. Storage for text files is cents a month.

## Blind spots

- **Partial apply.** `createShadowLibraryChunk` writes through the shared pool, not one
  transaction, and it calls the embedding service. If an apply stops part way, some excerpts are
  stored and others are not. A dry run then shows the file as `resume`, and applying that plan adds
  only the missing excerpts. The loader does not refactor the function into a transaction.
- **Race with the screen.** Between the apply's fresh plan and its writes, a curator editing the
  same document on the screen could add a chunk. The unique `(document_id, ordinal)` key stops a
  clash, and the run fails loudly rather than overwriting. Runs of this workflow are serialized
  per target.
- **Embeddings.** The workflow sets no AI endpoint, so loaded chunks get no embedding at write time.
  The **backfill-chunk-embeddings** workflow (step 8) fills them. Keyword search works
  immediately; semantic search finds a chunk only once it is embedded.
- **Not exercised against real Azure.** Tests use a local folder. The `az storage` steps, the
  role assignments and the environment variables are proven only by the first staging dry run.
- **Who else can read the container.** The production identity also signs in for any job on
  `main` that has no environment (its `github-main` federated credential). Once it holds the
  reader role, such a job could read the excerpt files without an approval click. Loading still
  needs one. This is the cost of reading with the existing deploy identity (OD-2026-10-05-009).
- **Completeness gate.** The screen's rule that a manual-text document cannot be indexed until all
  its declared parts are stored (`MANUAL_TEXT_INTAKE_COMPLETE_SQL` in `shadowLibrary.ts`) does not
  cover loader documents. A loader document left part-loaded can be approved with the excerpts it
  has. Each excerpt carries its own locator, so nothing is cited as more than it is. A dry run
  shows it as `resume`. Extending the gate is outside this PR.
- **Same container for both targets.** A staging dry run reads the files production would load.
  This is deliberate, so staging rehearses production's exact input. A staging apply writes those
  excerpts into the staging database.
