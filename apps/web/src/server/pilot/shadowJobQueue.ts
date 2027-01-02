// shadowJobQueue.ts — Recovery Round (Background Job System)
// PostgreSQL-backed async jobs with tenant, owner, and subject authorization.
// Schema is deployed from infra/azure; this module never creates or alters tables.

import { accessibleAthleteIds, assertActorCanAccessAthlete, isOrganizationAdminRole, type ActorIdentity } from './access';
import type { PilotRole } from './contracts';
import { query, queryOne } from './db';
import type { ShadowSessionType } from './shadowRouter';

/**
 * The version of the CONTEXT CONTRACT a job payload was written under.
 *
 * A background job does not re-derive the context it is answered from. The
 * enqueuing request assembles it, stores it on the row, and the worker reads
 * `payload.authorizedContext` at EXECUTION time -- possibly long after, and
 * possibly under code that assembles context by different rules. Nothing in
 * the payload recorded which rules applied, so a job written before a change
 * and executed after it was answered from the old context with no way for the
 * worker to know.
 *
 * That is not hypothetical. The near-miss audience gate (OD-2026-09-26-002, "Near-miss records are
 * coach and organization-admin chat context only")
 * removed athlete and parent access to recorded near-miss events in prompt
 * context; a Heavy Bag job enqueued before it and executed after would still
 * have carried those records into the answer, and the worker's allowed-role
 * set includes athlete and parent.
 *
 * BUMP THIS whenever a change alters WHAT GOES INTO `authorizedContext` for
 * any role. Jobs stamped with an older version -- and jobs carrying no stamp
 * at all, which means they were enqueued before this existed -- are refused
 * at execution rather than answered from stale context.
 *
 * The owner's instruction that produced it, 2026-09-26: "Nothing is real if
 * anything is waiting." A deploy-time queue check can only look once and
 * cannot see a job enqueued a second later; this makes the guarantee a
 * property of the payload instead of a property of timing.
 */
export const SHADOW_CONTEXT_CONTRACT_VERSION = 64;
// 5: #1176 -- Film Study analysis now also checks every tagged athlete's
// consent before enqueueing (shadow/video-analysis route).
// 6: Film Study's consent check moved to filmStudyConsent.ts: photo-only and
// withdrawn consent of the video's own athlete now refuse too, and the worker
// re-checks at run time. A v5 job still queued at deploy is refused as STALE.
// 7: source rights (A2 of #1238): shadowLibrary.ts gained write-side columns
// (rights_status, text_kind, excerpt_locator) and a rights update. What goes
// into authorizedContext is unchanged; bumped because a listed file moved. A v6
// job still queued at deploy is refused as STALE.
// 8: source-rights P0 (#1258): createShadowLibrarySource/Document refuse
// importer-only provenance metadata keys. What goes into authorizedContext is
// unchanged; bumped because a listed file moved. A v7 job still queued at
// deploy is refused as STALE.
// 9: research export (#1272, CL-C3): createShadowLibraryChunk resets the
// document and inserts the chunk in one transaction, and the bridge export
// reads source rights. What goes into authorizedContext is unchanged; bumped
// because a listed file moved. A v8 job still queued at deploy is refused as
// STALE.
// 10: SHADOW filters (CL-C7/C8/C10): shadowChat.ts's response filter catches
// more diagnostic and prescriptive phrasings, and an answer that passed no
// longer asks for a review row. What goes into authorizedContext is
// unchanged; bumped because a listed file moved. A v9 job still queued at
// deploy is refused as STALE. (#1267 also claims 10; whichever merges second
// re-bumps to 11.)
// 11: owner role/read-scope rulings (#1267, re-bumped after #1288 took 10; OD-2026-10-05-024 ruling 3):
// canReviewChatSafetyTelemetry is organization admins only, no longer
// platform_owner. What goes into authorizedContext is unchanged; bumped
// because a listed file moved. A v10 job still queued at deploy is refused as
// STALE.
// 13: Library claims (CL-C15): ensureClaimResearchRequirement finds the open
// duplicate in SQL and keys new rows with a random id. What goes into
// authorizedContext is unchanged; bumped because a listed file moved. A v12 job still queued at deploy is
// refused as STALE.
// 14: Library search (CL-C13, #1283): semantic search ranks every embedded
// chunk in keyset batches instead of the first 200 by tier and age; the
// empty-Library check counts gym-wide chunks only (CL-C21). What goes into
// authorizedContext is unchanged; bumped because a listed file moved. A v13
// job still queued at deploy is refused as STALE.
// 15: SHADOW emergency phrases: collapsed, unresponsive, won't wake up, not
// breathing and "cant" reach the existing emergency response (shadowChat.ts
// request patterns). What goes into authorizedContext is unchanged; bumped
// because a listed file moved. A v14 job still queued at deploy is refused as
// STALE.
// 16: #1036 ordering: shadowChat.ts's request validator answers an emergency
// before any other return (educational framing, prescription or weight-cut
// language, clearance, an earlier topic row), and an emergency about a
// specific someone else gets the emergency line. What goes into
// authorizedContext is unchanged; bumped because a listed file moved. A v15
// job still queued at deploy is refused as STALE.
// 17: the Library's per-source excerpt budget (shadowLibrary.ts, CL-C2): a source
// that is not owned or open-licence refuses chunks past 20 / 30,000 characters.
// What goes into authorizedContext is unchanged; bumped because a listed file
// moved. A v16 job still queued at deploy is refused as STALE.
// 18: coach-set limits (lane P4 PR 2, #1399): for coach, organization_admin
// and admin, retrieveShadowContext (shadowChat.ts) now appends the athlete's
// coach-set limits and contact cap, with their row ids as citable evidence
// ids; shadowContextBuilder.ts formats them. This CHANGES what goes into
// authorizedContext for those three roles; every other role's is unchanged.
// athleteMinorLimits.ts and athleteContactCaps.ts join the fingerprinted
// sources below, because what they return is now in that context. A v17 job
// still queued at deploy is refused as STALE.
// 19: SHADOW filters relaxed for every audience (lane S1, #1417,
// OD-2026-10-10-004 ruling 1 and OD-2026-10-10-005 ruling 2): shadowChat.ts's
// request validator lets a weight-cut question, and "cleared" near spar,
// contact or train, through to the model; its response filter no longer
// withholds any answer for weight cutting (the three patterns behind
// weight_cut_directive are removed with no replacement); the system prompt
// gains a section that teaches those topics, and the athlete and parent
// registers one line each. What goes into authorizedContext is unchanged;
// bumped because a listed file moved. A v18 job still queued at deploy is
// refused as STALE.
// 20: shadowLibrary.ts's source list carries each source's excerpt budget
// (#1468, N6-03 PR 1, merged as #1513). What goes into authorizedContext is
// unchanged; bumped because a listed file moved.
// 21: a coach's reach is the whole gym (#1480, P11): shadowReadModels.ts
// scopes a coach to the gym's live athletes instead of assigned ones, so a
// coach's authorizedContext can now name an unassigned same-gym athlete. A
// v20 job still queued at deploy is refused as STALE.
// 22: the gym's name in SHADOW_SYSTEM_PROMPT comes from the one organization
// profile (#1469, N9-01B); the text is unchanged for PPBF. What goes into
// authorizedContext is unchanged; bumped because a listed file moved. A v21
// job still queued at deploy is refused as STALE.
// 23: a pain report is named by its number (#1528, F-029): shadowChat.ts's
// near-miss context reads "Pain report N/10" instead of the severity word,
// and its review sentence for a pain report names the escalation rule
// instead of HIGH or CRITICAL. A v22 job still queued at deploy is refused
// as STALE.
// 24: comment-only sweep (L8, #1591): no job context changed; bumped because a
// listed file's comments moved. A v23 job still queued at deploy is refused as
// STALE.
// 25: an unanswered SHADOW question files its own research row (F-054): the chat
// route calls shadowResearchFiling.ts, returns researchFiled, and refuses any
// flagged, handed-off, filtered or human-review exchange (OD-2026-10-07-009
// ruling 4). No job context changed; the route is a watched file, so the version
// moves. A v24 job still queued at deploy is refused as STALE.
// 29: F-087 (lane L24): Library search, the evidence-bundle insert and the
// empty-Library check also read the document's subject, so a chunk with no
// subject under another athlete's document is no longer retrieved or cited.
// Job context can only narrow. A v28 job still queued at deploy is refused as
// STALE.
// 31: the gym's name in SHADOW's prompt comes from the stored profile
// (lane L31, #1469): shadowChat.ts's SHADOW_SYSTEM_PROMPT no longer carries
// the identity line, which shadowIdentityLine builds per request, and the
// chat route reads the profile. The text is unchanged for PPBF. What goes into
// authorizedContext is unchanged; bumped because a listed file moved. A v30
// job still queued at deploy is refused as STALE.
// 32: SHADOW retrieval (lane L47, #1717): a semantic answer also returns
// passages the semantic index does not hold, at the keyword bar
// (shadowLibrary.ts), and each passage's excerpt is the window that answers
// the question (shadowEvidence.ts). The evidence bundle changes; what goes
// into authorizedContext is unchanged. A v31 job still queued at deploy is
// refused as STALE.
// 34: SHADOW evidence label (lane L47, #1736): the chat route and the
// Heavy Bag worker grade the answer by its strongest cited source's own
// grade and return the other grades ("Also cites"). What goes into
// authorizedContext is unchanged; bumped because a listed file moved. A v33
// job still queued at deploy is refused as STALE.
// 35: shadowUnlocks.ts reports whether a feature is built (lane L46): an
// unbuilt one (fine-tuning, aggressive research generation) is never
// unlocked whatever its mode and counter. Neither could change what goes into
// authorizedContext; bumped because a listed file moved. A v34 job still
// queued at deploy is refused as STALE.
// 36: shadowLibrary.ts can link a library document to its filed Research
// Archive original (lane L57, #1762): the insert carries archived_original_id
// only when a link is given. What goes into authorizedContext is unchanged;
// bumped because a listed file moved. A v35 job still queued at deploy is
// refused as STALE.
// 37: chat route (F-093): an athlete's disclosure sent with a board-summary
// session type files its escalation at the 403 refusal; a comment on the
// disclosure mark is corrected. What goes into authorizedContext is
// unchanged; bumped because a listed file moved. A v36 job still queued at
// deploy is refused as STALE.
// 43: score-gap gate (F-161, lane LG): on text-embedding-3-small with at
// least ten candidates, a semantic search whose top-1 cosine stands less than
// 0.049 above the top-10 mean returns no semantic evidence (shadowLibrary.ts).
// Unless an unindexed passage clears the keyword bar, the chat's evidence
// bundle is then empty and authorizedContext carries the no-evidence boundary
// instead of those excerpts. A v42 job still queued at deploy is refused as
// STALE.
// 44: cite or abstain (F-161 (d), lane LD): the evidence bundle tells the
// model, when no excerpt answers, to say the Library has nothing on it and
// cite none (shadowEvidence.ts). The phrase and the check that reads it back
// live in shadowNoAnswer.ts, now listed. authorizedContext carries the new
// line. A v43 job still queued at deploy is refused as STALE.
// 45: registering a paper already on the shelf is refused (#345 D2, lane
// LR8): createShadowLibrarySource looks up a shared DOI or PMID on the shelf
// before its insert (shadowLibrary.ts). What goes into authorizedContext is
// unchanged; bumped because a listed file moved. A v44 job still queued at
// deploy is refused as STALE.
// 46: a member's Library question reaches a coach without its words or its
// asker (F-184): shadowLibrary.ts's claim duplicate lookup stays on the
// asker's side of the staff line, and shadowRoleSets.ts gains
// RESEARCH_STAFF_ROLES. What goes into authorizedContext is unchanged; bumped
// because listed files moved. A v45 job still queued at deploy is refused as
// STALE.
// 47: a parent's SHADOW disclosure is office review only (HF8-1 B, #2091):
// the chat route says "Passed to the gym administrator." for it only when
// its review row was written. What goes into authorizedContext is unchanged;
// bumped because a listed file moved. A v46 job still queued at deploy is
// refused as STALE.
// 50: DR-25 (lane PAIN-NOTES): shadowNearMisses.ts flagNearMiss gains a
// withinTransaction hook for a pain report's note. What goes into
// authorizedContext is unchanged; bumped because a listed file moved. A v49
// job still queued at deploy is refused as STALE.
// 51: PR #2151 (Overwatch Q14 A): the SHADOW chat route checks a request
// through validateShadowRequestInEveryForm (shadowRequestForms.ts), which runs
// validateShadowRequest on the message as typed and with invisible characters
// removed, so a zero-width character inside a word no longer hides an
// emergency. What goes into authorizedContext is unchanged; bumped because a
// listed file moved. A v50 job still queued at deploy is refused as STALE.
// 52: lane FIX-PRIV item 3 (Q3 A on #2458): shadowContextBuilder.ts withholds
// the person's recent chat topics from both tiers unless strong_personalization
// is unlocked. What goes into authorizedContext CHANGES for a locked account,
// so a v51 job still queued at deploy, built with topics in it, is refused as
// STALE rather than answered.
// 53 (2026-12-10, SHADOW-1 17E-F2, Q2 A on #2545): a Heavy Bag job also carries the budgeted conversation turns; authorizedContext unchanged.
// 55 (2026-12-20, Overflow B, OD-2026-12-20-002): the chat route writes a review row past the hourly
// allowance to the staff Overflow list instead of dropping it. What goes into authorizedContext is
// unchanged; bumped because a listed file moved. A v54 job still queued at deploy is refused as STALE.
// 56 (2026-12-20, Overflow B, OD-2026-12-20-002 with OD-2026-09-30-005): the chat route writes an Overflow
// row only for a request that got through its chat and chat_daily limits. authorizedContext unchanged.
// 57 (2026-12-21, item 9 part 2, OD-2026-12-20-004 D24): shadowLibrary.ts's two search queries also read a
// source's study_population and population_applicability (labels shown with the evidence grade). What goes
// into authorizedContext is unchanged; bumped because a listed file moved. A v56 job still queued at deploy
// is refused as STALE.
// 58 (2026-12-21, U2 finished, OD-2026-12-20-004 D24): a queued Heavy Bag job's citation catalog also carries each
// source's study_population and population_applicability labels, shown under the source when the job completes.
// What goes into authorizedContext for the model is unchanged; bumped because a listed file moved. A v57 job
// still queued at deploy is refused as STALE.
// 59 (2026-12-25, audit F-02 and F-03, OD-2026-09-28-005): shadowLibrary.ts's review queue can leave out
// documents filed against an athlete, and it gains the lookup the evidence review route uses. What goes into
// authorizedContext is unchanged; bumped because a listed file moved. A v58 job still queued at deploy is
// refused as STALE.
// 3: the first bump made by the fingerprint below -- #1133, #1132 and
// others changed watched files after v2 was recorded.
// 2 was BUMPED for the near-miss
// audience gate. It should have been bumped BY that change and was not: #975
// altered what goes into `authorizedContext` for athlete and parent -- exactly
// the trigger named above -- and touched only shadowChat.ts, its test and two
// documents. The stamp had merged four hours earlier, so between the two
// merges jobs were enqueued stamped 1 carrying pre-gate context, and a worker
// also at 1 accepted them. The mechanism was correct and nobody pulled the
// lever, which is the failure mode of any guard whose arming is a separate
// human step.
//
// The owner chose to close that (OD-2026-09-30-007 section 2, S3 "A"): the
// lever is now pulled by CI. shadowContextContract.test.ts hashes the files
// below and fails until the version is bumped and a new entry is appended to
// SHADOW_CONTEXT_CONTRACT_FINGERPRINTS. The number itself stays a number, not
// the hash: the worker needs ORDER (older = stale and failed, newer = the
// worker is behind and retries; shadowJobProcessor.ts), and a hash has none.
//
// A bump costs only jobs queued across that deploy, and the production deploy
// already refuses to run while any are waiting. So when in doubt, bump: a
// comment-only edit to a listed file still trips the test, on purpose.

/**
 * The files whose code decides what goes into `authorizedContext`, repo
 * paths relative to apps/web. Add a file here when it starts shaping that
 * string; access.ts is deliberately absent (it guards who may ask, not what
 * the context says, and changes too often to bump on).
 */
export const SHADOW_CONTEXT_CONTRACT_SOURCES: readonly string[] = [
  'app/api/pilot/shadow/chat/route.ts',
  'app/api/pilot/shadow/video-analysis/route.ts',
  'src/server/pilot/athleteContactCaps.ts',
  'src/server/pilot/athleteMinorLimits.ts',
  'src/server/pilot/libraryServability.ts',
  'src/server/pilot/omegaPlatformContext.ts',
  'src/server/pilot/platformLibraryScope.ts',
  'src/server/pilot/shadowChat.ts',
  'src/server/pilot/shadowChatCapabilities.ts',
  'src/server/pilot/shadowContextBuilder.ts',
  'src/server/pilot/shadowContextWeights.ts',
  'src/server/pilot/shadowEvidence.ts',
  'src/server/pilot/shadowHeavyBag.ts',
  'src/server/pilot/shadowLibrary.ts',
  'src/server/pilot/shadowNearMisses.ts',
  'src/server/pilot/shadowNoAnswer.ts',
  'src/server/pilot/shadowPersonalizationGate.ts',
  'src/server/pilot/shadowRoleSets.ts',
  'src/server/pilot/shadowUnlocks.ts',
];

/**
 * Append-only: one entry per version, the SHA-256 of the sources above at
 * that version (see shadowContextContract.test.ts for the exact recipe).
 * Never edit an existing entry -- bump the version and append.
 */
export const SHADOW_CONTEXT_CONTRACT_FINGERPRINTS: readonly { version: number; sha256: string }[] = [
  { version: 2, sha256: '7ae5ffd399407dbd80638f016239074db05387891d96c74c45d5084590f37389' },
  { version: 3, sha256: 'f5b4fe633606652fcec80021320b447abc2b804892de8eadafa18353263bfbba' },
  { version: 4, sha256: '96a1b13e85dd86f79546492dfe5cce1e4f47502c72840b1f07ca1acd9a826515' },
  { version: 5, sha256: '2b1b58ad308fa5c48ae6b4b65f86bd244ccc701a1d20fbe5d565151609a03d86' },
  { version: 6, sha256: '7b72dd1cb1e006c967fe36cc06de53bd5d9d10b60bf6858e3d2f6c345cb3668a' },
  { version: 7, sha256: '89b51b15eaa9c8c93dad39df694b1fe55f312eea897964ba868a733f221fdfb2' },
  { version: 8, sha256: 'b85aec5f0ba1997dd8858b2dde3d9f9903f39a7c7e3fcccad5052616885fcb2b' },
  { version: 9, sha256: 'a212014dfeeced705d843be036e03384357cad75ee9bccea0ceaefb0a788dcf6' },
  { version: 10, sha256: '931ddb2d93063c18bade41f7035e4c085060f9464c04c2e8e63ec77540f1b2f0' },
  { version: 11, sha256: '309eaf2f0b964f712ec52e3a86f2f68f239d71a3f79a2e2ba86f0e48f96482eb' },
  { version: 12, sha256: '02ca4b2140ab238fa06755fb45fdb91909bec81b0b524674540c3f3f453e75da' },
  { version: 13, sha256: '435b25f37584181cef0745ba007e81d6d94713db6a6f870468247cb2fa043065' },
  { version: 14, sha256: 'd0b7e589980df7e8c6025baed7ecf3b3b03212461f9078c58f46c8b9c20c8608' },
  { version: 15, sha256: '4d19cdd8ad71091f373e5cfeef8750cfc93d011f5bdb3a7e85d7e95aba4d05be' },
  { version: 16, sha256: '4f6d0ba64c024bfe8ccabe6c59e36e724111bd91ae9366c412ac50047c74b4b4' },
  { version: 17, sha256: '4c722ab586bf6327f665416287e5a6aa2823c03fec472c250ac165ea09e0b5c6' },
  { version: 18, sha256: 'e870435462fbd24a2e161a760dee44c5e015b8c69d22d06a48ec4ea2b249646f' },
  { version: 19, sha256: 'b24e7525367c30d8087daefe8b3f6d8555c937343b2b1471a5b6e77d47e7bec0' },
  { version: 20, sha256: '41ed96c5adfe7dc046efd5047b79eb7e3d2757d32ed469579e266c16697a1a74' },
  { version: 21, sha256: '6302cd7217394f98d6019444a0301beb14b191586e945448650b5a9dbe8e3eca' },
  { version: 22, sha256: '8ec827159f06678d1a977b203bc4c35c74f18c3824b5edf2dfdb1018bf185216' },
  { version: 23, sha256: '7fee0cfd153d03ed993bbfba5b617bbc6e00e2f6de9431940c3fa01ffbdd7c3d' },
  { version: 24, sha256: '178e3e36699359a5b619f8951c6fa79702983fd0b9f23a489f2b86cd400d6350' },
  { version: 25, sha256: 'e11ede28098b54db0f9ce85c38672fea7c0595ed378faf0011c6b68183663dda' },
  { version: 26, sha256: 'e1ebb7cc56b45d077798b4ddb744dddd3f11355fe0e5d08ff7982c8fa91422e8' },
  { version: 27, sha256: '04dc8b1bbd8383064d38a3283a6859e58bf3526190bd3942ef99e871d2925a08' },
  { version: 28, sha256: '09d3d786140e40a64a5a53d0fd8544b80510325cdeb56f0abcc84979ce77a15d' },
  { version: 29, sha256: 'b218a8f0960b9cfcda1bf881269551da92586c48367f6db323162f27da9e8b21' },
  { version: 30, sha256: '315bd11132f2ab54c0224e366ba026729199155f5ad978d6a770c27e332684a8' },
  { version: 31, sha256: 'e76ca30493733bef52a1264b1a0041b7af56da145ff478a63325861f92434800' },
  { version: 32, sha256: '052152692c2d09011ed34bd3a7ae242b4c92afd4f1f159728014b7edca1b5992' },
  { version: 33, sha256: '1e053971a819027525a896d4129034dbd9b6d1b112df7ad90229c273689c2ae3' },
  { version: 34, sha256: '085a17130a0b54b1174b13d5adb08367e79717ac5e8125dfeec072b28313af76' },
  { version: 35, sha256: '18d97d4b91af977ca65b3b5591164b9430fc07022ec6e5944eca8c6eead711f4' },  { version: 36, sha256: 'ef6d92e298dd203d0853c7538b6463e78f2bf8c638c1c6fae24d91b3581a99aa' },
  { version: 37, sha256: '07d219416bbad9356dcf0478615020ab6f1ee0f3961944c435b63df994e504c6' },
  { version: 38, sha256: '8427e079e886099a108906f34b8aee90ba351eeecfb3e3d32023288bf31fa21f' },
  { version: 39, sha256: '573c2eb9b85eecaf8d132d9f635be84664eeec88c0a4ed1a7e2694419547b6b0' },
  { version: 40, sha256: '7c223b6243f8c2828ff4ff8ea9132fa7042e5817ff5b0584d81bd6de5cc02b89' },
  { version: 41, sha256: '5341bddbbdb3cfbdeb87af2352784de4a328da33ffb75b3fa8087f795123f548' },
  { version: 42, sha256: '379b96ed982d00bbce8793a1e55e6f3dd8776f2ea06c4531933084b01d304ec1' },
  { version: 43, sha256: 'c5b44e7c7169f0e6131a824738f51e042d1952d76361b4af16501f1f285dd8d7' },
  { version: 44, sha256: '79e81272d892b29901db3365c22012c6023ffbbc4c5e8b12ecedffb9a50bcc9e' },
  { version: 45, sha256: 'af6029f4195175290a134f84618e375960da5bff6d6bf89d2ba3a5adaed6d15d' },
  { version: 46, sha256: '23ee29e766733d7e2ac5c1c62ca99ce695b505d2ebc3291ba448b6019dd46e22' },
  { version: 47, sha256: '4dec0012d8257f41f66393fcc3ee291bf03658b58b1e8de086be073606f43dda' },
  { version: 48, sha256: '0cc3d9c26534db793862000080480ed7e84144f5777bc72b71bf20103a323ab2' },
  // Lane AS5-REST, AS5-3a (#2134 QR8 = A): the limits directive names the Sparring and Limits sections.
  { version: 49, sha256: 'f56706e25b35a1ecdc2af0f8f7636dee486f16517a2eac1eeb5521fe5e01844b' },
  // Lane PAIN-NOTES, DR-25 PR 2: shadowNearMisses.ts flagNearMiss gains a withinTransaction hook
  // (the pain note); what SHADOW context reads from near misses is unchanged.
  { version: 50, sha256: '4178b98a9498fa68970ba8ae05c50a4b80e94b73168d4c19ee9b581cbd417a2e' },
  // Q14 A on #2151: the chat route's request check reads both forms of the message.
  { version: 51, sha256: 'b579b669d216fb3e9592bb0c7168223e0bd47cc9f8a1eb609fa6431d2a671ae5' },
  // FIX-PRIV item 3 (Q3 A on #2458): recent topics withheld from prompts while locked.
  { version: 52, sha256: 'f8f74e11f52e21fdc1dd94b40cfb52edd308b0a4cd24c006a8b8dc20a25041c1' },
  { version: 53, sha256: '7b32844fdadec0bac2047031f294bba9968eea8b428831edb5013f67ccc56651' },
  { version: 54, sha256: '58b56702276f3e9429eb989a04c4dc05599b3673b8ef55a297e8ebcf3f333567' },
  // Overflow B (OD-2026-12-20-002): over-allowance review rows go to the Overflow list; context unchanged.
  { version: 55, sha256: 'b2cf7b52727d47883604c4578c390c272912440f40241fffedc3459bee98a8e4' },
  { version: 56, sha256: '080bd3bdbbf4458d907bab659fc83d5cde3c205e3b99ab0ffba688e949bae4fd' },
  { version: 57, sha256: '3fa94fbd8a2e665cd26082f12b235642f1beebd52be187a00ed1ce960d458044' },
  { version: 58, sha256: '152f9d25c58ff01c025db54fa009f6c483c6a8d81d6950163bf9180c5ac4e278' },
  { version: 59, sha256: 'afd84d3b970d7149605b3f4aed80098139a45257b4b3ee2d292b71fa01d52694' },
  // Only what the chat route says when the Library is empty; context unchanged.
  { version: 60, sha256: '924c686b19ec7582d9d6315089e9b90591210dc4de8aa2b67e78f61fbd30bcfa' },
  // A stopped message's disclosure alert is owed from the early access check; context unchanged.
  { version: 61, sha256: '8732d7da50fd3abbc4162fe7cf4e6ddda247ea95a80ea090ec41ce261cad34e7' },
  // An emergency gets the safety answer past the chat limits and an unready runtime; context unchanged.
  { version: 62, sha256: 'e14411d52727b99b66a468702b227f57e3d3939a4bb0bc251a36a7d97ac97063' },
  // Overdose, swallowed pills or poison get the emergency answer; context unchanged.
  { version: 63, sha256: 'c04608b7e8e7ddb62bef78b789d59838ea1f1108038d1d7e323fcd6873e813cf' },
  // An emergency that is also a disclosure is stored with its answer, so a later message in that chat brings it along; the context is built as before.
  { version: 64, sha256: 'e499cb695d913a5193c7bc1327468dad8a7317afd7b2b0c3879eccd47c45f808' },
];

export type JobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

export type JobType =
  | 'heavy_bag_session'
  | 'scout_report'
  | 'board_summary'
  | 'library_update'
  | 'film_study'
  | 'learning_loop';

export type JobSafetyStatus = 'pending' | 'passed' | 'filtered' | 'not_applicable';

export interface ShadowJob {
  jobId: string;
  jobType: JobType;
  organizationId: string;
  accountId: string;
  subjectId: string | null;
  role: PilotRole;
  status: JobStatus;
  inputPayload: Record<string, unknown>;
  outputPayload: Record<string, unknown> | null;
  errorCode: string | null;
  safetyStatus: JobSafetyStatus;
  priority: number;
  retryCount: number;
  maxRetries: number;
  leaseToken: string;
  leaseExpiresAt: string;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  expiresAt: string;
}

export interface CreateJobInput {
  jobType: JobType;
  organizationId: string;
  accountId: string;
  subjectId?: string | null;
  role: PilotRole;
  inputPayload: Record<string, unknown>;
  priority?: number;
  ttlHours?: number;
}

export interface JobStatusResult {
  jobId: string;
  status: JobStatus;
  sessionType: ShadowSessionType;
  subjectId: string | null;
  safetyStatus: JobSafetyStatus;
  output?: Record<string, unknown> | null;
  error?: string | null;
  createdAt: string;
  completedAt?: string | null;
}

interface ShadowJobRow {
  job_id: string;
  job_type: JobType;
  organization_id: string;
  account_id: string;
  subject_id: string | null;
  role: PilotRole;
  status: JobStatus;
  input_payload: Record<string, unknown>;
  output_payload: Record<string, unknown> | null;
  error_message: string | null;
  safety_status: JobSafetyStatus;
  priority: number;
  retry_count: number;
  max_retries: number;
  lease_token: string;
  lease_expires_at: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  expires_at: string;
}

interface JobAccessRow {
  job_id: string;
  job_type: JobType;
  account_id: string;
  subject_id: string | null;
}

const MAX_JOB_PAYLOAD_BYTES = 100_000;
const JOB_ERROR_CODE = /^[A-Z][A-Z0-9_]{2,79}$/;
// Must exceed worst-case job execution or completion itself fails: the
// provider call alone may run to its 120s timeout, and completeJob/failJob
// both require a live lease -- at exactly 120 a full-length generation
// appended its answer, lost the lease, threw on completion, and the
// stale_running re-queue regenerated it into the same conversation up to
// max_retries times. 300 = provider ceiling + validation/persistence
// overhead with a wide margin; the stale-claim CTE still reclaims a
// genuinely dead worker's job 5 minutes later.
const JOB_LEASE_SECONDS = 300;
const OWNER_ONLY_JOB_TYPES = new Set<JobType>(['heavy_bag_session', 'scout_report']);

export function normalizeJobTtlHours(ttlHours: number | undefined): number {
  if (ttlHours === undefined) return 24;
  if (!Number.isFinite(ttlHours)) throw new Error('Job TTL must be a finite number');
  return Math.min(168, Math.max(1, Math.trunc(ttlHours)));
}

export function normalizeJobPriority(priority: number | undefined): number {
  if (priority === undefined) return 3;
  if (!Number.isFinite(priority)) throw new Error('Job priority must be a finite number');
  return Math.min(5, Math.max(1, Math.trunc(priority)));
}

function serializeJobPayload(payload: Record<string, unknown>): string {
  const serialized = JSON.stringify(payload);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_JOB_PAYLOAD_BYTES) {
    throw new Error('Job payload exceeds the allowed size');
  }
  return serialized;
}

function sanitizeJobErrorCode(errorCode: string): string {
  return JOB_ERROR_CODE.test(errorCode) ? errorCode : 'SHADOW_JOB_EXECUTION_FAILED';
}

function mapJobRow(row: ShadowJobRow): ShadowJob {
  return {
    jobId: row.job_id,
    jobType: row.job_type,
    organizationId: row.organization_id,
    accountId: row.account_id,
    subjectId: row.subject_id,
    role: row.role,
    status: row.status,
    inputPayload: row.input_payload ?? {},
    outputPayload: row.output_payload,
    errorCode: row.error_message,
    safetyStatus: row.safety_status,
    priority: row.priority,
    retryCount: row.retry_count,
    maxRetries: row.max_retries,
    leaseToken: row.lease_token,
    leaseExpiresAt: row.lease_expires_at,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    expiresAt: row.expires_at,
  };
}

function toStatusResult(job: ShadowJob): JobStatusResult {
  return {
    jobId: job.jobId,
    status: job.status,
    sessionType: jobTypeToSessionType(job.jobType),
    subjectId: job.subjectId,
    safetyStatus: job.safetyStatus,
    output: job.status === 'completed' ? job.outputPayload : null,
    // Cancelled jobs carry their reason too (SHADOW_JOB_EXPIRED et al.);
    // hiding it rendered a bare "cancelled" chip with no explanation
    // (audit 2026-07-31 finding B3).
    error: job.status === 'failed' || job.status === 'cancelled' ? job.errorCode : null,
    createdAt: job.createdAt,
    completedAt: job.completedAt,
  };
}

function actorCanReadAllOrgJobs(actor: ActorIdentity): boolean {
  return isOrganizationAdminRole(actor.role);
}

async function actorCanAccessJob(actor: ActorIdentity, job: JobAccessRow): Promise<boolean> {
  const isOwner = job.account_id === actor.accountId;
  if (!isOwner && OWNER_ONLY_JOB_TYPES.has(job.job_type)) {
    return false;
  }
  if (!isOwner && !actorCanReadAllOrgJobs(actor)) {
    return false;
  }

  if (!job.subject_id) {
    return true;
  }

  try {
    await assertActorCanAccessAthlete(actor, job.subject_id);
    return true;
  } catch {
    return false;
  }
}

// Same predicate as actorCanAccessJob, but takes the subject's accessibility
// as a precomputed fact rather than awaiting it per row -- getJobsForActor
// batches accessibleAthleteIds() once for the whole page instead of calling
// actorCanAccessJob (and therefore assertActorCanAccessAthlete) per row,
// which for a full page of subject-bearing jobs was up to 2 sequential
// round trips per row (coach primary-assignment check, then a coverage
// check on miss).
function actorCanAccessJobRow(
  actor: ActorIdentity,
  job: JobAccessRow,
  accessibleSubjectIds: ReadonlySet<string>,
): boolean {
  const isOwner = job.account_id === actor.accountId;
  if (!isOwner && OWNER_ONLY_JOB_TYPES.has(job.job_type)) {
    return false;
  }
  if (!isOwner && !actorCanReadAllOrgJobs(actor)) {
    return false;
  }

  if (!job.subject_id) {
    return true;
  }

  return accessibleSubjectIds.has(job.subject_id);
}

export async function enqueueJob(input: CreateJobInput): Promise<string> {
  if (!input.organizationId.trim() || !input.accountId.trim()) {
    throw new Error('Job requires an organization-scoped owner');
  }

  const ttlHours = normalizeJobTtlHours(input.ttlHours);
  const priority = normalizeJobPriority(input.priority);
  const payload = serializeJobPayload(input.inputPayload);

  const row = await queryOne<{ job_id: string }>(
    `INSERT INTO pilot.shadow_jobs (
       job_type, organization_id, account_id, subject_id, role,
       status, input_payload, priority, retry_count, max_retries,
       safety_status, created_at, updated_at, expires_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       'pending', $6::jsonb, $7, 0, 3,
       'pending', NOW(), NOW(), NOW() + ($8 * INTERVAL '1 hour')
     )
     RETURNING job_id`,
    [
      input.jobType,
      input.organizationId,
      input.accountId,
      input.subjectId ?? null,
      input.role,
      payload,
      priority,
      ttlHours,
    ],
  );

  if (!row) throw new Error('Failed to create job');
  return row.job_id;
}

// Terminal rows are not history the product reads -- completed output is
// adopted into the conversation at poll time, and failed/cancelled rows only
// matter while someone might still ask about them. Before this sweep existed
// nothing ever deleted them, so output payloads and up to 12k chars of
// authorized context in input_payload outlived their declared TTLs
// indefinitely (audit 2026-07-31 finding B2; owner decision: 30 days).
export const TERMINAL_JOB_RETENTION_DAYS = 30;

export async function purgeTerminalShadowJobs(): Promise<number> {
  const rows = await query<{ job_id: string }>(
    `DELETE FROM pilot.shadow_jobs
     WHERE status IN ('completed', 'failed', 'cancelled')
       AND COALESCE(completed_at, updated_at, created_at) < NOW() - ($1 * INTERVAL '1 day')
     RETURNING job_id`,
    [TERMINAL_JOB_RETENTION_DAYS],
  );
  return rows.length;
}

export async function getJobStatusForActor(
  jobId: string,
  actor: ActorIdentity,
): Promise<JobStatusResult | null> {
  const accessRow = await queryOne<JobAccessRow>(
    `SELECT job_id, job_type, account_id, subject_id
     FROM pilot.shadow_jobs
     WHERE job_id = $1 AND organization_id = $2`,
    [jobId, actor.organizationId],
  );

  if (!accessRow || !(await actorCanAccessJob(actor, accessRow))) {
    return null;
  }

  const row = await queryOne<ShadowJobRow>(
    `SELECT job_id, job_type, organization_id, account_id, subject_id, role,
            status, input_payload, output_payload, error_message, safety_status,
            priority, retry_count, max_retries, lease_token, lease_expires_at,
            created_at, started_at,
            completed_at, expires_at
     FROM pilot.shadow_jobs
     WHERE job_id = $1 AND organization_id = $2`,
    [jobId, actor.organizationId],
  );

  return row ? toStatusResult(mapJobRow(row)) : null;
}

export async function claimNextJob(jobType?: JobType): Promise<ShadowJob | null> {
  const row = await queryOne<ShadowJobRow>(
    `WITH expired_pending AS (
       UPDATE pilot.shadow_jobs
       SET status = 'cancelled',
           input_payload = '{}'::jsonb,
           output_payload = NULL,
           error_message = 'SHADOW_JOB_EXPIRED',
           safety_status = 'not_applicable',
           completed_at = NOW(),
           lease_token = NULL,
           lease_expires_at = NULL,
           updated_at = NOW()
       WHERE status = 'pending'
         AND expires_at <= NOW()
     ),
     stale_running AS (
       UPDATE pilot.shadow_jobs
       SET status = CASE
             WHEN retry_count + 1 >= max_retries THEN 'failed'
             ELSE 'pending'
           END,
           retry_count = retry_count + 1,
           input_payload = CASE
             WHEN retry_count + 1 >= max_retries THEN '{}'::jsonb
             ELSE input_payload
           END,
           output_payload = NULL,
           error_message = 'SHADOW_JOB_LEASE_EXPIRED',
           safety_status = CASE
             WHEN retry_count + 1 >= max_retries THEN 'not_applicable'
             ELSE 'pending'
           END,
           started_at = NULL,
           completed_at = CASE
             WHEN retry_count + 1 >= max_retries THEN NOW()
             ELSE NULL
           END,
           lease_token = NULL,
           lease_expires_at = NULL,
           updated_at = NOW()
       WHERE status = 'running'
         AND (lease_expires_at IS NULL OR lease_expires_at <= NOW())
     ),
     next_job AS (
       SELECT job_id
       FROM pilot.shadow_jobs
       WHERE status = 'pending'
         AND expires_at > NOW()
         AND retry_count < max_retries
         AND ($1::text IS NULL OR job_type = $1)
         -- A job stamped by a NEWER context contract is left for a worker
         -- that runs it (audit CL-C17). During a rollout the old revision's
         -- worker is still polling; claiming such a job made the processor
         -- fail it as CONTRACT_AHEAD, each failure spent a retry, and the
         -- third wiped input_payload, so the question was never answered.
         -- CASE, not AND: Postgres does not promise to short-circuit AND, and
         -- the cast must only see a JSON number. Unstamped jobs still claim.
         AND CASE
           WHEN jsonb_typeof(input_payload -> 'contextContractVersion') = 'number'
             THEN (input_payload ->> 'contextContractVersion')::numeric <= $3
           ELSE TRUE
         END
       ORDER BY priority ASC, created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE pilot.shadow_jobs AS jobs
     SET status = 'running',
         started_at = NOW(),
         updated_at = NOW(),
         error_message = NULL,
         lease_token = gen_random_uuid(),
         lease_expires_at = NOW() + ($2 * INTERVAL '1 second')
     FROM next_job
     WHERE jobs.job_id = next_job.job_id
     -- Every column is qualified with the jobs alias, and must stay that way.
     -- Unqualified job_id is ambiguous here -- next_job has one too -- and
     -- Postgres rejects the whole statement with
     --   42702: column reference "job_id" is ambiguous
     -- That made claimNextJob throw on every call, so the worker logged
     -- "tick failed { errorClass: 'error' }" once per interval and never
     -- claimed a job; the background queue had never processed anything.
     -- Reproduced against the staging database in a rolled-back transaction:
     -- unqualified raises 42702, qualified claims a real pending job.
     --
     -- Two things hid it. The worker logs error.name only, and
     -- node-postgres sets DatabaseError.name to the lowercase string 'error',
     -- so a SQL fault renders identically to a generic catch-all. And the
     -- handler's own comment assumes it means "the database being
     -- unreachable", which sent diagnosis the wrong way.
     --
     -- The non-key columns are qualified too: they are unambiguous only
     -- because next_job selects a single column, and widening that CTE later
     -- must not silently break the claim again.
     RETURNING jobs.job_id, jobs.job_type, jobs.organization_id, jobs.account_id,
               jobs.subject_id, jobs.role, jobs.status, jobs.input_payload,
               jobs.output_payload, jobs.error_message, jobs.safety_status,
               jobs.priority, jobs.retry_count, jobs.max_retries, jobs.lease_token,
               jobs.lease_expires_at, jobs.created_at, jobs.started_at,
               jobs.completed_at, jobs.expires_at`,
    [jobType ?? null, JOB_LEASE_SECONDS, SHADOW_CONTEXT_CONTRACT_VERSION],
  );

  return row ? mapJobRow(row) : null;
}

export async function completeJob(
  job: Pick<ShadowJob, 'jobId' | 'organizationId' | 'accountId' | 'leaseToken'>,
  output: Record<string, unknown>,
  safetyStatus: Exclude<JobSafetyStatus, 'pending'>,
): Promise<void> {
  const result = await queryOne<{ job_id: string }>(
    `UPDATE pilot.shadow_jobs
     SET status = 'completed',
         output_payload = $5::jsonb,
         input_payload = '{}'::jsonb,
         safety_status = $6,
         error_message = NULL,
         completed_at = NOW(),
         lease_token = NULL,
         lease_expires_at = NULL,
         updated_at = NOW()
     WHERE job_id = $1
       AND organization_id = $2
       AND account_id = $3
       AND status = 'running'
       AND lease_token = $4::uuid
       AND lease_expires_at > NOW()
     RETURNING job_id`,
    [
      job.jobId,
      job.organizationId,
      job.accountId,
      job.leaseToken,
      serializeJobPayload(output),
      safetyStatus,
    ],
  );

  if (!result) {
    throw new Error('Job completion rejected because the claimed job no longer matches');
  }
}

export async function failJob(
  job: Pick<ShadowJob, 'jobId' | 'organizationId' | 'accountId' | 'leaseToken'>,
  errorCode: string,
  options: Readonly<{ retryable?: boolean }> = {},
): Promise<void> {
  const retryable = options.retryable !== false;
  const result = await queryOne<{ job_id: string }>(
    `UPDATE pilot.shadow_jobs
     SET
       status = CASE
         WHEN NOT $6::boolean OR retry_count + 1 >= max_retries THEN 'failed'
         ELSE 'pending'
       END,
       retry_count = retry_count + 1,
       error_message = $5,
       input_payload = CASE
         WHEN NOT $6::boolean OR retry_count + 1 >= max_retries THEN '{}'::jsonb
         ELSE input_payload
       END,
       output_payload = NULL,
       safety_status = CASE
         WHEN NOT $6::boolean OR retry_count + 1 >= max_retries THEN 'not_applicable'
         ELSE 'pending'
       END,
       started_at = NULL,
       completed_at = CASE
         WHEN NOT $6::boolean OR retry_count + 1 >= max_retries THEN NOW()
         ELSE NULL
       END,
       lease_token = NULL,
       lease_expires_at = NULL,
       updated_at = NOW()
     WHERE job_id = $1
       AND organization_id = $2
       AND account_id = $3
       AND status = 'running'
       AND lease_token = $4::uuid
       AND lease_expires_at > NOW()
     RETURNING job_id`,
    [
      job.jobId,
      job.organizationId,
      job.accountId,
      job.leaseToken,
      sanitizeJobErrorCode(errorCode),
      retryable,
    ],
  );

  if (!result) {
    throw new Error('Job failure rejected because the claimed lease is no longer active');
  }
}

export async function cancelJobForActor(jobId: string, actor: ActorIdentity): Promise<boolean> {
  const accessRow = await queryOne<JobAccessRow>(
    `SELECT job_id, job_type, account_id, subject_id
     FROM pilot.shadow_jobs
     WHERE job_id = $1 AND organization_id = $2`,
    [jobId, actor.organizationId],
  );
  if (!accessRow || !(await actorCanAccessJob(actor, accessRow))) {
    return false;
  }

  const result = await queryOne<{ job_id: string }>(
    `UPDATE pilot.shadow_jobs
     SET status = 'cancelled',
         input_payload = '{}'::jsonb,
         output_payload = NULL,
         safety_status = 'not_applicable',
         lease_token = NULL,
         lease_expires_at = NULL,
         updated_at = NOW(),
         completed_at = NOW()
     WHERE job_id = $1
       AND organization_id = $2
       AND status = 'pending'
     RETURNING job_id`,
    [jobId, actor.organizationId],
  );

  return result !== null;
}

// Upper bound on rows one job listing reads while filling its page, and the
// rows read per query, so a small page does not mean hundreds of round trips.
export const JOB_LIST_MAX_SCANNED_ROWS = 500;
export const JOB_LIST_BATCH_ROWS = 100;

export async function getJobsForActor(
  actor: ActorIdentity,
  requestedLimit = 20,
): Promise<JobStatusResult[]> {
  const limit = Number.isSafeInteger(requestedLimit)
    ? Math.max(1, Math.min(requestedLimit, 100))
    : 20;
  const canReadAllOrgJobs = actorCanReadAllOrgJobs(actor);
  const results: JobStatusResult[] = [];
  const seenJobIds = new Set<string>();

  // The athlete-access filter runs here, after SQL, so a page cut at `limit`
  // in SQL came back short whenever some of its rows were athletes this
  // actor cannot reach (audit CL-C23). Read batch after batch until the page
  // is full or the rows run out, capped so one listing cannot walk the
  // whole table. job_id breaks created_at ties so the order is total; a job
  // enqueued between batches shifts OFFSET by one and would repeat the last
  // row read, so rows already seen are skipped.
  for (let offset = 0; offset < JOB_LIST_MAX_SCANNED_ROWS; offset += JOB_LIST_BATCH_ROWS) {
    const rows = await query<ShadowJobRow>(
      `SELECT job_id, job_type, organization_id, account_id, subject_id, role,
              status, input_payload, output_payload, error_message, safety_status,
              priority, retry_count, max_retries, lease_token, lease_expires_at,
              created_at, started_at,
              completed_at, expires_at
       FROM pilot.shadow_jobs
       WHERE organization_id = $1
         AND (
           account_id = $2
           OR (
             $3::boolean
             AND job_type NOT IN ('heavy_bag_session', 'scout_report')
           )
         )
       ORDER BY created_at DESC, job_id DESC
       LIMIT $4 OFFSET $5`,
      [actor.organizationId, actor.accountId, canReadAllOrgJobs, JOB_LIST_BATCH_ROWS, offset],
    );

    const subjectIds = rows
      .map((row) => row.subject_id)
      .filter((subjectId): subjectId is string => subjectId !== null);
    const accessibleSubjectIds =
      subjectIds.length > 0 ? await accessibleAthleteIds(actor, subjectIds) : new Set<string>();

    for (const row of rows) {
      if (seenJobIds.has(row.job_id)) continue;
      seenJobIds.add(row.job_id);
      if (!actorCanAccessJobRow(actor, row, accessibleSubjectIds)) continue;
      results.push(toStatusResult(mapJobRow(row)));
      if (results.length === limit) return results;
    }
    if (rows.length < JOB_LIST_BATCH_ROWS) break;
  }

  return results;
}

function jobTypeToSessionType(jobType: JobType): ShadowSessionType {
  const map: Record<JobType, ShadowSessionType> = {
    heavy_bag_session: 'heavy_bag',
    scout_report: 'scout_report',
    board_summary: 'board_summary',
    library_update: 'recovery_round',
    film_study: 'film_study',
    learning_loop: 'recovery_round',
  };
  return map[jobType] ?? 'recovery_round';
}
