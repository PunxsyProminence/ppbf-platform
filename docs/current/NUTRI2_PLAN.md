# NUTRI-2 plan: calories and macros, targets and warnings, readiness and hold inputs, a sleep target, and the Long Road dose as a rule

Status: plan passed by both review lanes at 855c5845 (lane A ROUND-77, lane B B-ROUND-23); App Overwatch GO on merge. Questions 1-4 open; each 'until you answer' default applies.
Nothing here is built until `OVERWATCH: GO`.

Plan only: no code, no migration, no test. Checked at origin/main `a6c3eff1`. Paths are under `apps/web` unless
they start with `infra/`, `docs/` or `.github/`. Labels: OBSERVED (read in the file or the source at the URL given),
REPORTED (someone else's account, named), INFERRED (my reading, said as such), UNVERIFIED (not established),
PROPOSED (a name, a word or a value for Overwatch to confirm at the GO). Outside sources are cited by body, year,
DOI or PMID and the URL read, not by author name.

## 0. The ruling, and the rules it replaces

**The ruling (REPORTED, App Overwatch's brief for this plan).** About 2026-12-19 03:10 UTC the owner was asked
whether the nutrition log keeps five "never" rules (A), builds them into the app (B), or some of them (C). He answered
"B". So the app now does:

1. calories, macros, meal plans, diet rules and weight-cut tactics;
2. averages, scores, targets, bands, "ready" labels, warnings and alerts;
3. nutrition and recovery data feeding readiness, training holds and limits;
4. a sleep target;
5. the Long Road dose as a rule, not only information and a default.

The ruling is not yet in `docs/current/OWNER_DECISIONS.md` (OBSERVED: the newest entry at `a6c3eff1` is
OD-2026-12-16-005, `:803`). Recording it is Overwatch's records PR (section 5, PR N2-0). The cost was put to the
owner before he answered; it is not re-argued here.

**What it replaces, for the nutrition and recovery log (OBSERVED at `a6c3eff1`):**

| Rule | Where | Words |
|---|---|---|
| D-PK74-3 | `docs/backbone/DECISION_REGISTER.json:3508-3510` | "supplement use logged with the owner's log fields; the Long Road table and doses stay as information and defaults, overridable" |
| D-PK74-4 | `docs/backbone/DECISION_REGISTER.json:3518-3520` | "sleep and recovery logged with the owner's fields and the numbers never become clearance rules or readiness thresholds; the Long Road prescription stays the starting default, overridable" |
| W-PHYS-05-A | `seed-data/training-tracks/seed_training_tracks.csv:12` (owner passage DOC-072) | Stop_Rules "Stop/regress when generic diet rules, macros, calories, supplement prescriptions, or weight-class tactics enter the row"; Work_Rest "Tracking row only; no training dose, macros, calories, supplement protocol, or weight-cut tactic" |
| W-PHYS-06-A | `seed_training_tracks.csv:15` (owner_rules of LR-163) | "Stop/regress when numbers become clearance rules, readiness thresholds, or medical interpretation" |
| NUTRI-1 doctrine | `docs/current/NUTRI1_PLAN.md:35-63` | "The log records; it never judges"; no band, average, target, flag, block or warning; nothing feeds MVP-09, readiness, a hold or a limit; "No sleep target" |
| NUTRI-1 screens | `NUTRI1_PLAN.md:215`, `:341-343`, `:369-370`, `:379-382`, `:508-511` | sleep opportunity "No anchors, no target, no default"; "A per-kilogram dose is shown as written and never calculated from body mass"; no warning or colour; the coach view has no band or comparison with a Long Road dose; no calorie, macro, meal-plan, weight-class or cutting field |
| Evidence row A5-057 | `seed-data/research-evidence/2026-08-07/evidence_registry_boxing_learning.csv:441` | "Do not put a sleep-hours target in the app as if validated." |
| Lane rule | `docs/current/CLOUD_LANE_RULES.md:34` | "Minors: no new warnings, gates or disclaimers (Jason's L1 rule)" |

The lane rule is the owner's own rule against warnings added on a builder's judgment. These five are the owner's
direction, so it does not block them; it still binds everything else (OD-2026-10-10-005 ruling 3,
`OWNER_DECISIONS.md:11403`; RULES s1 "Do not add new restrictions, warnings or gates unless the owner directs it",
`:8121`). INFERRED.

**What still binds (OBSERVED unless marked):**

- OD-2026-12-16-005 (`OWNER_DECISIONS.md:803`): a youth logs their own food and supplements; any coach, linked parents
  and the org admin read the log; the athlete or a coach corrects, the original kept; parents see a youth's sleep
  opportunity, fatigue and after-training log, and "still do not read the older check-in answers (energy, sleep
  hours, mood)". B does not name parents, so none of this changes. Alerts a parent could see are new, and no ruling
  covers them, so they are Question 4 and stay off until it is answered.
- `NUTRI1_PLAN.md` section 4.5 and the 11a/11b parent rulings; the "who can see this" lines in
  `src/shared/recoverySeenByLines.ts` must stay true (section 3).
- Holds warn and do not block, a medical reason included (OD-2026-10-06-024 ruling 1, `:12287`; OD-2026-11-29-001,
  `:3445`).
- Minors' limits are coach-set data, and "no limit set: ask the coach" is the answer when one is missing
  (OD-2026-10-06-024 ruling 2; `src/server/pilot/athleteMinorLimits.ts:9-46`: heat minutes, weight-cut % of body
  weight, supervision words).
- Body mass: everyone may log it; a youth's body mass and its flag reach the coaches and linked parents; the flag is
  a change of more than 5% in 7 days, "a prompt to talk to the athlete, not a diagnosis" (OD-2026-10-04-006,
  `:14072`; `athleteBodyMass.ts:30-35`; parent route `app/api/pilot/parent/body-mass/route.ts:18-36`).
- Who sees a minor's limits: "whether the athlete or family sees a child's limits is a separate decision nobody has
  made yet" (`athleteMinorLimits.ts:44-46`). B does not settle it, so athlete and parent screens in this plan show
  the coach's plan, never the limit rows themselves.
- SHADOW teaches weight cutting and is not held back for it (OD-2026-10-10-005, -006, `:11388-11430`). NUTRI-2 does
  not change SHADOW.
- RULES s0 and s1 (OD-2026-11-10-001, `:8087-8121`): nothing is withheld; a hard rule from source material is a
  default that "a coach, parent or leadership member can override", and "every override records who made it and
  why".
- The ACSM 2021 minors line is shown with every weight-cut answer for a member under 18, never a block, no new
  default (D-PN18 and D-PN20 in `DECISION_REGISTER.json`); beside the fight-week sheets the app shows the USA Boxing
  weigh-in line, the ACSM minors line and the "Sodium matters" line (OD-2026-11-16-004, `:7022`).
- Standing product rules (the brief): coach-reviewed; "AI educates/drafts, coaches decide; in-app AI never
  diagnostic"; "minors: coach-set limits (heat, %BW, contact, supervision) as data; missing → ask". A limit comes
  from a cited governing-body rule or position stand, or a coach sets it, or it is a question for the owner.
- The standing safety rule (the brief): "Risky practice (e.g. weight cuts) → how it works + how to do it as safely as
  possible. Minors: adult method, age-tuned (amounts, margins, supervision)". Nothing is silently dropped.

## 1. Sources

Every outside URL below was opened in this session. "Abstract only" means the full text was refused (HTTP 403) and
only the PubMed abstract was read; numbers that live only in the full text are UNVERIFIED and are not used.

| # | Claim used in this plan | Source and URL read | Label |
|---|---|---|---|
| S1 | Children 6-12 y "9 to 12 hours per 24 hours"; teenagers 13-18 y "8 to 10 hours per 24 hours", "on a regular basis"; endorsed by the American Academy of Pediatrics | AASM pediatric consensus, J Clin Sleep Med 2016;12(6):785-786, doi 10.5664/jcsm.5866, https://pmc.ncbi.nlm.nih.gov/articles/PMC4877308/ | OBSERVED |
| S2 | Same ranges; short sleep also raises the risk of accidents and injuries (paraphrased) (864 articles reviewed) | AASM methodology paper, J Clin Sleep Med 2016;12(11):1549-1561, PMID 27707447, https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=27707447&rettype=abstract&retmode=text | OBSERVED (abstract) |
| S3 | Adults aged 18 to 60 are advised to sleep at least 7 hours a night, regularly (paraphrased); covers adults aged 18 to 60; more than 9 h "may be appropriate for young adults" | AASM/SRS joint consensus, J Clin Sleep Med 2015;11(6):591-592, https://pmc.ncbi.nlm.nih.gov/articles/PMC4442216/ | OBSERVED |
| S4 | Long Road sleep prescription: "8–10 hours per night during heavy training"; track it, and treat a falling trend as seriously as a drop in strength (paraphrased) | The Long Road LR-163, `seed_training_tracks.csv:15` | OBSERVED (repo; Long Road text, untiered) |
| S5 | the Table 6 advice that programs discourage weight making by minors and the youngest participants (paraphrased); acute loss: a loss of about 2 to 3% of body mass is described as likely to carry few drawbacks (paraphrased); a loss above 3% as possibly carrying substantial negative effects (paraphrased); prohibited-method rules (IV rehydration, plastic suits, sauna, laxatives, emetics, diuretics) listed as one program option | ACSM Expert Consensus Statement on Weight Loss in Weight-Category Sports, Curr Sports Med Rep 2021, doi 10.1249/JSR.0000000000000831 (accepted version), https://researchonline.ljmu.ac.uk/id/eprint/17789/1/ACSM%20Consensus%20Statement%20Weight%20Making.pdf | OBSERVED |
| S6 | Position points: off-camp weight 12-15% above class (point 3; the body text calls the walk-around figure anecdotal); energy: measured by indirect calorimetry or estimated with validated equations (Mifflin St Jeor, Cunningham) (paraphrased) (point 5); minimums: carbohydrate 3.0–4.0, protein 1.2–2.0 and fat 0.5–1.0 g/kg a day (point 6); figures: 6.7% at 72 h, 5.7% at 48 h, 4.4% at 24 h (point 7); sauna, hot water, wraps under supervision, optimally about 2–4% of body mass in the 24 hours before weigh-in (paraphrased) (point 10); 0.5 to 1 kg a week and "do not drop below the athlete's RMR" (s5.2.1, 5.2.5); protein "1.6–2.2 g/kg/d" (s5.2.5); figure: 1.5 L of fluid for each kg lost (s5.2.4). No adolescent or youth content (grep of the full text) | ISSN position stand, nutrition and weight cut strategies for combat sports, J Int Soc Sports Nutr 2025;22(1):2467909, https://pmc.ncbi.nlm.nih.gov/articles/PMC11894756/ | OBSERVED |
| S7 | weekly loss capped at 1.5% of body weight (paraphrased); lowest body-fat reference adults 5% M / 12% F, adolescents 7% M / 14% F; urine specific gravity minimum, retest "no sooner than 24 hours"; care team an athletic trainer, a licensed mental health provider, a physician and a registered dietitian (paraphrased); supplements only after "checking with the AT" | NATA position statement, safe weight loss and maintenance, J Athl Train 2011;46(3):322-336, https://pmc.ncbi.nlm.nih.gov/articles/PMC3419563/ | OBSERVED |
| S8 | NFHS Rule 1-5 as reproduced for 2026-27: minimum body fat 7% males, 19% females, below that a signed MD or DO release, which cannot allow a class below the initial assessment; urine specific gravity not greater than 1.025 immediately before the body-fat test, 24-hour wait after a fail; an average loss ceiling of 1.5% of body weight a week (paraphrased); one appeal by Bod Pod or hydrostatic weighing that supersedes; NWCA Optimal Performance Calculator; trained assessors; a nutrition component developed locally (paraphrased) | PIAA 2026-27 Wrestling Weight Control Program Manual, https://www.piaa.org/assets/web/documents/2026-27%20Weight%20Control%20Manual.pdf (NFHS Rule Overview; Rule 1-5 Articles 1-2; the AME certification and appeal steps; assessor rules) | OBSERVED (wrestling; transferred to boxing as an analogy) |
| S9 | 2025-26: minimum 7% male / 12% female; weekly average loss capped at 1.5% (paraphrased); not allowed at minimum weight until the OPC plan date; specific gravity not greater than 1.025, 48-hour retest; coaches may not act as certified assessors (paraphrased); one appeal per wrestler per season | MSHSAA Wrestling Weight Management Program 2025-2026, https://www.mshsaa.org/resources/activities/wrestling/weight%20management%20program%20manual.pdf | OBSERVED (a different state and season from S8; shows the female minimum differs by program) |
| S10 | NCAA 2024-25: lowest allowable weight at 5% body fat; LAW2 figure: 1.5% of body weight a week, formula `BW - (.015/7) * days * BW`; witnessed urine sample, specific gravity above 1.020 returns "not earlier than 24 hours"; gold-standard re-analysis is "the final determination"; after a loss of 1 to 2% of body weight in a day, wrestlers return to normal hydration before practice (paraphrased); athletes talk through any supplement use with their athletics health staff (paraphrased) | NCAA Wrestling Weight Management Program packet 2024-25, https://ncaaorg.s3.amazonaws.com/championships/sports/wrestling/rules/2024-25PRMWR_WeightManagementProgramPacket.pdf | OBSERVED (adult college wrestling) |
| S11 | weekly loss limited to 1.5% of body weight (paraphrased); figures: minimum body fat 7% for high school males, 12% for females; in 1998 the NFHS banned methods of rapid weight loss (paraphrased) (page last updated 12/6/2013) | AAP, HealthyChildren.org, Cutting Weight: A Major Problem in Wrestling, https://www.healthychildren.org/English/healthy-living/sports/Pages/Cutting-Weight-A-Major-Problem-in-Wrestling.aspx | OBSERVED (AAP parent site, dated) |
| S12 | skeletally immature athletes should not be steered toward losing weight for performance (paraphrased); healthy loss "no more than 1 lb per week" for growing athletes with excess body fat, "up to 2 lb per week" if mature; Table 4 figures: carbohydrate 6–10, protein 0.85–1.7 and fat 1 g/kg a day; specific gravity 1.020 and 1.025 "do not correspond with ideal hydration status", optimal 1.010; NFHS 7%/12% "well under the fifth percentile"; body composition by "an experienced health care provider"; rapid loss by dehydration is strongly discouraged (paraphrased) | AAP clinical report, Promotion of Healthy Weight-Control Practices in Young Athletes, Pediatrics 2017;140(3):e20171871, PMID 28827381. Full text extracted and searched, in the publisher's PDF hosted at https://ncys.org/wp-content/uploads/2022/10/Promotion-of-Healthy-Weight-Control-Practices-in-Youth_AAP.pdf (HTTP 200 for this session on 2026-12-19; App Overwatch got 404 there). https://publications.aap.org/pediatrics/article/140/3/e20171871/38275 refused with 403 | OBSERVED (X3 in App Overwatch's cross-check) |
| S13 | USA Boxing 2026: Rule 11.1(2) every boxer weighs in on the day of the bout (paraphrased); (3) "zero tolerance for any overweight"; (4) disqualified if over; (5) at least 3 hours from the end of the weigh-in to the first bout; 11.2 regional and club events set their own daily weigh-in; Rule 6.1 conforms to USADA; age groups Rule 7.1 (Junior 15-16, Youth 17-18, Prep 8-14). Searched the text for "dehydrat", "weight loss", "sauna", "diuretic": none | USA Boxing National Rule Book, effective 1 Jan 2026, https://assets.contentstack.io/v3/assets/blteb7d012fc7ebef7f/blt5ff28f6e78e9624d/695ed2d8b45570d8a64b74b9/USA_Boxing_Rule_Book_Revisions_-_1.1.2026.pdf (linked from https://www.usaboxing.org/usa-boxing-rulebook) | OBSERVED |
| S14 | Doses: caffeine "3–6 mg/kg"; creatine loading "~20 g/day ... for 5–7 days", maintenance "3–5 g/day"; nitrate "5–9 mmol (310–560 mg)" 2-3 h before; bicarbonate a single dose of 0.2–0.4 g/kg body mass 60 to 150 minutes before exercise (paraphrased); beta-alanine "~65 mg/kg BM ... split-dose" for 10-12 weeks; supplements "appropriate to the athlete's age and maturation"; expert professional advice and help is strongly recommended (paraphrased) | IOC consensus, dietary supplements and the high-performance athlete, Br J Sports Med 2018;52(7):439-455, https://pmc.ncbi.nlm.nih.gov/articles/PMC5867441/ | OBSERVED |
| S15 | Creatine in "children and adolescent athletes is acceptable" with "proper precautions and supervision", only for younger athletes who are in serious supervised training, eat a well-balanced diet, know appropriate use and "do not exceed recommended dosages" | ISSN position stand, creatine, J Int Soc Sports Nutr 2017;14:18, https://pmc.ncbi.nlm.nih.gov/articles/PMC5469049/ | OBSERVED |
| S16 | Concerns with legal performance-enhancing substances in youth: many products are contaminated, and use is linked with later steroid use (paraphrased); for most young athletes no significant gains beyond puberty and training | AAP clinical report, Use of Performance-Enhancing Substances, Pediatrics 2016;138(1):e20161300, PMID 27354458, https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=27354458&rettype=abstract&retmode=text | OBSERVED (abstract only) |
| S17 | Protein 1.4 to 2.0 g/kg body weight a day for most exercising individuals; 2.3-3.1 g/kg/d may be needed in hypocaloric periods (resistance-trained) | ISSN position stand, protein and exercise, J Int Soc Sports Nutr 2017;14:20, https://pmc.ncbi.nlm.nih.gov/articles/PMC5477153/ | OBSERVED |
| S18 | athletes are sent to a registered dietitian or nutritionist for an individual plan (paraphrased); the CSSD credential | AND/DC/ACSM joint position, Nutrition and Athletic Performance, Med Sci Sports Exerc 2016;48(3):543-568, PMID 26891166, https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=26891166&rettype=abstract&retmode=text (full text https://www.jandonline.org/article/S2212-2672(15)01802-X/fulltext refused 403) | OBSERVED (abstract only; its g/kg and energy-availability numbers UNVERIFIED, not used) |
| S19 | for under 18s, assessing body composition is advised for medical reasons only (paraphrased); exceptions warrant (paraphrased) the athlete's health and performance team weigh it carefully and agree, and the guardian consents; done (paraphrased) by team members trained in those methods; figure 4 lists "height, weight, anthropometrics, skinfolds" as body-composition assessments; REDs CAT2 is to help detect and clinically diagnose REDs (paraphrased) | IOC consensus on REDs, Br J Sports Med 2023;57(17):1073-1097, doi 10.1136/bjsports-2023-106994, PMID 37752011. Body-composition section and figure 4 read in the copy at https://forening.sls.se/media/a4cl4crj/idrottsnutrition_2023-ioc-consenses-on-red-s-1.pdf (its footer names the journal, pages 1073-1098). Abstract via https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=37752011&rettype=abstract&retmode=text; https://bjsm.bmj.com/content/57/17/1073 refused with 403 | OBSERVED (X1 in App Overwatch's cross-check); energy-availability thresholds not used |
| S20 | 17 elite male boxers: usual intake 33 ± 8 kcal/kg, 3.7 ± 1.1 g/kg carbohydrate, 1.5 ± 0.4 g/kg protein; in the pre-competition week of the weight-loss group 18 ± 7 kcal/kg | J Sports Sci 2015;33(5):437-448, PMID 25259507, https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=25259507&rettype=abstract&retmode=text | OBSERVED (abstract; descriptive, not a target) |
| S21 | self-reported measures tracked short- and long-term training load more sensitively and consistently than objective ones (paraphrased) | Systematic review, Br J Sports Med 2016, PMC4789708, https://pmc.ncbi.nlm.nih.gov/articles/PMC4789708/ | OBSERVED |
| S22 | Monitoring with questionnaires; sleep hygiene and napping; coaches schedule recovery "including nutrition and hydration, sleep and rest" | IOC consensus on load in sport, Part 2, Br J Sports Med 2016, PMC5013087, https://pmc.ncbi.nlm.nih.gov/articles/PMC5013087/ | OBSERVED |
| S23 | NSF Certified for Sport: product search by name or lot number, and an app; the certifier's own claim of recognition by three North American professional leagues (paraphrased) | https://www.nsfsport.com/ | OBSERVED |
| S24 | Informed Sport: the certifier says it tests every batch for banned substances before release (paraphrased); search by brand, name or batch number | https://sport.wetestyoutrust.com/ | OBSERVED |
| S25 | Long Road LR-154 ("If body mass is falling unintentionally by more than ~1% per week, something is wrong"), LR-157 (each kg lost about 1 litre; "Replace with 1.25–1.5 litres containing sodium"), LR-160 (the supplement table and its doses), LR-162 (disordered eating) | `seed_training_tracks.csv:12` | OBSERVED (repo; Long Road text, untiered unless the evidence pass labelled it) |
| S26 | Leads only: the ChatGPT research file (`Documents\PPBF-overwatch\reviews\third-party\NUTRI-2-CHATGPT-RESEARCH-2026-12-19.md`), the Sonnet and Haiku research files and App Overwatch's cross-check (`reviews\nutri-2\`; local, not in the repo). A number is used only where its primary source was opened in this session: S2, S8, S12, S19, S20 | REPORTED |
| S27 | caffeine carries greater risk for children, and under 18s are advised to keep it below 2.5 mg/kg a day (paraphrased); adults "≤400 mg/day from all sources" and "≤200mg at any one time" | Australian Sports Commission, AIS supplement page, caffeine, "Are there any concerns or considerations?", https://www.ausport.gov.au/ais/nutrition/supplements/group_a/performance-supplements2/caffeine/are-there-any-concerns-or-considerations | OBSERVED (also opened by lane A) |

Not found or not read (UNVERIFIED, not used): the NFHS Wrestling Rules book itself (I read it only as PIAA
reproduces it, S8); a USA Boxing weight-loss, hydration-test or minimum-weight rule (none in S13's text); any youth
calorie target (S12 gives none; S18 abstract only); any validated readiness cut-off
(none in S21 or S22).

Where the sources disagree, the plan shows both and does not pick silently (RULES s3):

- Girls' minimum body fat: 19% (NFHS as reproduced by PIAA 2026-27, S8), 12% (MSHSAA 2025-26, S9; AAP 2013 page,
  S11; AAP 2017 naming NFHS, S12), 14% lowest adolescent reference (NATA 2011, S7). When NFHS moved from 12% to 19%
  is UNVERIFIED (the NFHS rule book was not read).
- Youth weekly loss: 1.5% of body weight (S8, S9, S11) vs 1 lb for growing and 2 lb for mature athletes (S12).
- Hydration test: below 1.020 (NATA, S7; NCAA, S10) vs not above 1.025 (NFHS/PIAA, S8; MSHSAA, S9); 1.010 optimal
  (S12). Retest wait: 24 h (S7, S8, S10) vs 48 h (S9).
- Acute loss: ACSM 2-3% "few disadvantages", over 3% "substantial negative implications" (S5); ISSN ~2-4% within
  24 h supervised, and 4.4-6.7% over 24-72 h (S6).
- Supplement doses: Long Road vs IOC for bicarbonate (0.2-0.3 vs 0.2-0.4 g/kg), beta-alanine (3.2-6.4 g/day vs
  ~65 mg/kg/day) and nitrate (6-8 vs 5-9 mmol) (S25, S14).
- Sleep at ages 8-12: Long Road 8-10 h vs AASM 9-12 h (S4, S1). Question 2.
- ISSN's own protein numbers: 1.2-2.0 (point 6) and 1.6-2.2 g/kg/d (s5.2.5) (S6).

## 2. The five items

Common to all five (applies the rulings in section 0):

- **Where a number comes from.** Every number the app compares against is either (a) a source value from the table
  in 2.6, pinned in one module with its source key, or (b) set by a coach (or org admin) for one athlete or for the
  gym, with a reason. A missing coach value is shown as "No <thing> set: ask the coach" and the comparison is not
  made. Nothing defaults silently.
- **Override.** Every source default can be overridden per athlete by a coach or org admin, with a reason; the
  override is a new row, the old one kept (RULES s1; the minor-limits pattern, `athleteMinorLimits.ts:33-38`).
- **Warn, do not block.** Warnings and alerts never refuse a save, a check-in, a drill or a session (the hold
  rulings). Three blocks are open questions, and none is built before its answer:
  - refusing an out-of-range dose (Question 1, option B only);
  - under Question 3 option A only, refusing a minor's body-fat entry after a failed hydration test that day. This
    is a deliberate exception to "warnings never refuse a save": the hydration test exists to stop a body-fat
    reading taken while dehydrated (S7, S8);
  - under Question 3 option A only, refusing to activate a minor's plan without its sign-offs.
  Until Question 3 is answered, the plan writer takes no plan for an athlete under 18 (N2-9a). That path is not
  built yet; it is not a safety gate.
- **Audit.** Every coach setting, target, plan, override and alert action writes an audit row in the same
  transaction, ids only, `shadow_mirror: false` (the pattern of `athleteMinorLimits.ts:33-38` and
  `athleteNutritionLogs.ts` on #2861).
- **Educational, not diagnostic.** An alert states the data, the number it was compared with and where that number
  came from ("7-day average sleep 6.4 h; target 8-10 h, Long Road LR-163"). It never names a condition (no
  "dehydrated", "REDs", "eating disorder", "overtrained"): REDs is diagnosed clinically with an IOC tool (S19), so
  the app cannot. Each alert links to the existing track reading on its topic (LR-154, LR-157, LR-160, LR-162,
  LR-163). No new disclaimer text.

### 2.1 Calories, macros, meal plans, diet rules and weight-cut tactics

**What the app does.**
- The athlete may log numbers per gym day beside the words they already log: energy (kcal), protein, carbohydrate
  and fat (g), fluid (ml). All optional. A new table, so the 6a/6b tables stay words-only and their catalog tests
  stay true (section 4).
- A coach (or org admin) sets targets per athlete: an energy target in kcal/day, and protein, carbohydrate and fat
  in g/kg/day (shown in grams from the latest body mass, with the weigh-in date).
- A coach writes a meal plan for an athlete (text, with dates). AI drafting of meal plans is not in NUTRI-2
  (OD-2026-12-16-005 "Not ruled here: any AI-written nutrition advice").
- A coach builds a weight-cut plan: weigh-in date and time, target weight, start weight and date, weekly descent
  ceiling, and for fight week the acute-loss amount and window. The app lays out the week-by-week descent and the
  fight-week steps, and compares logged body mass with the plan.

**Method, adult.** Descent toward the class over the camp, then an optional supervised acute phase, then recovery
after the weigh-in (S6 points 5-15). Energy: the coach enters the kcal target; a helper shows the equations ISSN
names (Mifflin-St Jeor or Cunningham, S6 point 5) filled with the athlete's stored weight, latest coach-entered
height and age, and "do not drop below the athlete's RMR" (S6 s5.2.5). The app stores no sex field today
(OBSERVED: no `sex` or `gender` column in `infra/azure/`), so the coach picks the equation's sex term on the helper
and only the resulting target is stored. When the intake assessment records sex, as the owner ruled for placement
(2026-10-23, `OWNER_DECISIONS.md:8280-8281`), the helper can read it. INFERRED application; no question needed.

**Method, under 18 (age-tuned), as App Overwatch directed on 2026-12-19 from X1 and X2 of its cross-check
(`reviews\nutri-2\CROSSCHECK-2026-12-19.md`, local). The owner
decides it in Question 3; N2-9b waits for that answer.**

What the sources say for this age (OBSERVED):
- IOC REDs 2023 (S19): for under 18s, assessing body composition is advised for medical reasons only (paraphrased).
  Exceptions warrant (paraphrased) the athlete's health and performance team weigh it carefully and agree, and the guardian consents.
- ACSM 2021 (S5, Table 6): programs should steer minors and the youngest participants away from weight making, and give adult competitors the full picture of the health risks (paraphrased).
- AAP 2017 (S12): skeletally immature athletes should not be steered toward losing weight for performance (paraphrased).

**The exception path (PROPOSED design, option A of Question 3).** For an athlete under 18, a body-composition
test, a body-fat-based minimum weight and a weight-cut plan can only start through an exception record. The record
holds three sign-offs, all stored as data and audited:
- **Coach.** The coach's own account signs, with the reason.
- **Health professional.** The signer and the recorder are stored separately. The signer is the professional: name,
  credential and date of signing. The recorder is the account that enters it. The signed form's reference is
  required. Under Question 3 part 2 answer (a), the writer refuses a recorder who is the coach who signed; under (b) it does
  not. Who counts as the team, and who may record,
  are Question 3 part 2. The sources name team members trained in those methods (S19, paraphrased). AAP 2017 names health professionals such as an exercise physiologist, an athletic trainer, a registered dietitian nutritionist or a sports medicine physician (paraphrased) (S12). MSHSAA bars coaches from assessing (S9).
- **Guardian consent.** This follows the gym's media-consent rule, "Every guardian must have a current, signed"
  consent (`guardianConsent.ts:235`). Each linked guardian consents in the Parent Hub from their own account, or
  staff record a paper consent against that guardian's record. A guardian record with no sign-in may carry paper
  consent (OD-2026-10-07-009 ruling 3). With no guardian on record, the screen says "Add a guardian first". Any
  guardian or the coach may withdraw the exception; withdrawing ends the plan, and the history is kept.
- **Guardian changes.** A guardian linked after consent, or removed, is Question 3 part 3. The recommendation:
  - a new guardian puts the exception in "needs consent" and pauses the plan, following the media rule that every
    guardian consents;
  - a removed guardian leaves the other consents standing.
- **At 18.** The exception ends, the youth margins stop and the parent's read ends. The guardian link goes dormant
  at 18 (OD-2026-10-07-008), and the parent routes already check age (`app/api/pilot/parent/body-mass/route.ts:26-33`). The coach sees "Now 18: review this plan", and the plan is
  re-checked against the adult values.

The record names what it covers: a body-composition test, a minimum weight, a weight-cut plan, or more than one.
It ends at a date the coach sets. Under 18 uses `isMinor()`: an unknown date of birth counts as a minor
(`athleteMinorLimits.ts:28-29`).

**Inside the exception path: the strictest cited margin for each number (OBSERVED rows only).**
- **Weekly loss.** The lower of 1.5% of body weight a week on average (NFHS Rule 1-5 as PIAA reproduces it,
  S8; also S9, S11, S7) and AAP 2017's "no more than 1 lb per week" for growing athletes. AAP gives "up to 2 lb per
  week" for athletes who are mature (S12). The health professional's sign-off records which applies; with no
  record, the app uses 1 lb (0.45 kg). Labelled "from clinical weight-loss guidance, transferred": AAP's figure is
  for growing athletes with excess body fat, and the 1.5% is a wrestling rule.
- **Hydration test before any body-fat test.** Labelled "PPBF composite of the strictest cited values, PROPOSED":
  no single program uses this combination. Urine specific gravity below 1.020 (NATA, which applies to every age,
  S7). NFHS and PIAA use 1.025 (S8); AAP 2017 says an optimally hydrated athlete has 1.010 (S12). After a failed
  test the retest waits 48 hours (MSHSAA, S9); PIAA, NATA and NCAA say 24 hours. The app records the result, the
  method and the tester. It does not run the test. Under option A only, a failed result blocks the body-fat entry that day.
  D20 (SHADOW decision, 2026-12-22; build item 21, criterion only): only a refractometer reading can meet the cutoff; a
  reagent-strip or urine-colour reading is kept and labelled lower confidence, a urinometer reading is kept, and none of
  them meets it; a reading inside the 48-hour wait does not count; each result keeps its method, time and source-policy
  version, and a colour reading the colour as recorded (never compared); no single reading is a clearance. The rule is `src/shared/hydrationCheck.ts`; nothing reads it until N2-9b.
- **Minimum body fat behind a minimum weight.** Labelled "a floor, not a goal", and always shown with AAP 2017's
  fifth-percentile line. 7% for males. For females, 19%, the NFHS figure in PIAA's 2026-27 manual (S8). Shown beside it: 12% (MSHSAA 2025-26, S9, and the NFHS figure AAP 2017 gave, S12) and 14%
  (NATA adolescents, S7). Also shown: AAP 2017 calls the NFHS minimums "well under the fifth percentile" for
  adolescents and prefers a realistic, appropriate range (paraphrased) (S12). The app stores the minimum
  weight from the outside assessment, with the assessor and the method. A plan's target below it warns.
- **Acute phase.** Still capped by the minor's coach-set `weight_cut_max_percent_body_weight` (OD-2026-10-06-024),
  heat minutes and supervision, as before. If none is set, the coach's builder shows "No weight-cut limit set: ask
  the coach" and lays out no acute-phase numbers. The athlete's and parent's view reads "No fight-week cut in this
  plan: ask your coach". Shown beside it: AAP 2017, rapid loss by dehydration is strongly discouraged (paraphrased) (S12), and the NFHS 1998 line (S11).
- **Supervision.** The builder shows the minor's coach-set `supervision` words beside every fight-week step, and
  the coach writes who supervises into the step. Athlete and parent screens show the coach's step, not the limit
  row (section 0, `athleteMinorLimits.ts:44-46`).
- **Shown beside every youth plan:** the ACSM minors line (S5; D-PN18), the NFHS lines (S8) and the USA Boxing
  day-of weigh-in rule (S13), as OD-2026-11-16-004 does for the sheets.

**Unchanged by the exception path.** Logging body mass (OD-2026-10-04-006), the 5%-in-7-days flag and the
coach-entered height (OD-2026-10-17-026 ruling 1b) stay as ruled. The REDs figure 4 caption lists "height, weight"
among body-composition assessments, but the owner's earlier rulings govern those two.

**Macros for a minor.** Targets are coach-set. AAP 2017's healthy weight-loss table gives figures: carbohydrate 6–10, protein 0.85–1.7 and fat 1 g/kg a day and intake covers the energy needs of daily life, growth and sport (paraphrased) (S12). These are the youth reference shown beside the target. The
adult ISSN floors (S6) are not shown to a minor.

**Numbers.** Source: descent ceiling 1.5%/week (S7, S8, S10); adult descent 0.5-1 kg/week (S6); adult macro floors
(S6 point 6); protein 1.4-2.0 g/kg/d general (S17); acute-loss figures (S5, S6) shown beside the coach's entry.
Coach-set: energy target; a minor's macro targets; every plan's acute % and window (an adult's has no default
because S5 and S6 disagree); a minor's limits; the minimum weight from an outside assessment, if the gym has one
(the app measures no body fat).

**Warnings (who sets, sees, overrides, audits).**
- Logged body mass falls faster than the plan's weekly ceiling (rolling 7 days against the plan line). Threshold:
  the plan's ceiling (source default or coach override).
- Body mass falls more than about 1% a week with no active plan: Long Road LR-154 (S25), labelled Long Road
  practice. The existing 5%-in-7-days flag stays as it is (OD-2026-10-04-006).
- Logged energy or protein below the coach's target on a coach-set number of days in the last 7. Off until the coach
  sets the day count.
- A plan's target weight is below its coach-entered minimum weight.
- Seen by: the athlete (own), coaches and org admin, a linked parent of a youth (section 3). Coach acknowledges or
  overrides with a reason; audited.

### 2.2 Averages, scores, targets, bands, "ready" labels, warnings and alerts

**What the app does.** One rules module computes, per athlete per gym day: 7-day averages of sleep hours, energy
and protein logged; the weekly body-mass rate; the plan's line; and for each input its band (from 2.6 or the
coach). It writes an alert row when an input is outside its band, once per athlete, rule and day (idempotent). The
7-day window is a display choice (PROPOSED), not a limit.

**Scores.** No composite score: the weights of any blend would be invented. The "score" of each input is its own
number against its own band. MVP-09 stays its five items and its no-flag rule (`formulas/checkInBaseline.ts:17-21`);
NUTRI-2 reads none of its results.

**Labels.** Per athlete per day, on the coach floor:
- "Not set up": no input is turned on for this athlete.
- "Not enough data": an input that is turned on has no data.
- "Check first: <input>": an input is outside its band.
- "Ready": at least one input is turned on, every input that is on has data, and all are inside their bands.

Unknown is never shown as clear, as the readiness board already requires (`readinessBoard.ts:31-36`). The staff-entered
GREEN/YELLOW/RED bands of `pilot.readiness` are unchanged and stay separate.

**Set, shown, overridden, audited.** Gym defaults and per-athlete overrides in M2's two append-only settings tables
(section 4); a coach or org admin sets them with a reason; each alert carries the value, the band, the band's
source key and who set it; acknowledge and override are append-only actions with a reason; all audited.

### 2.3 Nutrition and recovery data feeding readiness, training holds and limits

**Readiness.** The inputs of 2.2 (sleep, fatigue, soreness, energy scale, session quality, body-mass rate, intake
against targets, an active acute-cut window, open dose warnings) appear on the coach readiness board as "recovery
inputs", beside, not blended into, the staff readiness score. Bands for fatigue, soreness, the energy scale and
session quality come only from a coach (no source read gives one; S21 and S22 give none). Sleep and body-mass
bands come from 2.6.

**Holds.** A coach may mark a rule as "drafts a hold". When that rule fires, the alert offers "Place a hold", which
opens the existing hold form with the alert's facts prefilled in `reason_text`, which is staff-only.
`athlete_explanation` stays empty for the coach to write. Athletes and parents read it
(`app/api/pilot/parent/safety/route.ts:93-105`), so no check-in value is ever prefilled there. The coach chooses
scope and places the hold through the existing path, which files its escalation in the same transaction
(`trainingHolds.ts:28-38`). The app never places a hold itself, and a hold still warns and does not block
(OD-2026-10-06-024; OD-2026-11-29-001).

**Limits.**
- A minor's weight-cut plan uses the minor's coach-set weight-cut %, heat minutes and supervision (2.1).
- While a plan's acute window is open, assigning sparring or contact shows a warning naming the plan and the
  weigh-in time (warn only, the hold pattern). ACSM ties deaths in weight making to cardiovascular complications and
  heat stroke after severe fluid restriction or heat exposure (S5); the warning states the fact, not that risk.
- Contact caps (`athlete_contact_caps`) are not changed.

**Non-diagnostic.** The board says which input is outside which band and nothing more.

### 2.4 A sleep target

**What the app does.** Each athlete has a sleep target band in hours per 24 h, compared with the 7-day average of
`sleep_hours` (hours slept, the existing check-in answer), not `sleep_opportunity_hours`.

**Defaults by age (from the date of birth):**
- No date of birth: "No sleep target set: ask the coach". It counts as a minor (OD-2026-10-04-010), but the minor
  bands differ by age, so no band is picked.
- Under 8: "No sleep target set: ask the coach". USA Boxing's youngest group, Prep, starts at age 8 (S13, Rule 7.1(7)). AASM's
  band for the age is shown beside it (S1, S2).
- 8-12: "No sleep target set: ask the coach" until Question 2 is answered; then the band it picks.
- 13-17: 8-10 h. AASM, endorsed by the AAP (S1, S2), and the Long Road (S4) agree.
- 18 and over: 8-10 h, D-PK74-4's starting default, applied (ruling B makes it raise alerts; it does not change
  the number). The alert is worded "Long Road, during heavy training". AASM/SRS's "7 or more hours" (S3) is shown
  beside it as information. AASM/SRS covers 18 to 60 only (S3); over 60 the gap is stated.

**Override.** A coach sets a per-athlete band with a reason (for example off-season), audited. The athlete sees the
target and the comparison.

**Warning.** 7-day average below the band's lower end, on at least the number of check-ins the coach sets (default:
off until set, so a single night never warns). Seen by the athlete and gym staff. Not by parents: it is computed
from `sleep_hours`, which parents do not read (OD-2026-12-16-005 ruling 2).

### 2.5 The Long Road dose as a rule

**What the app does.**
- When an entry is picked from the Long Road list (`long_road_pick`), the athlete may enter the dose as a number and
  unit beside the words (a new table; `dose_text` stays words).
- The app turns the Long Road dose into a range. A per-kilogram dose is calculated from the latest body mass, with
  its weigh-in date shown, only when that weigh-in falls inside the app's existing 7-day body-mass window
  (`BODY_MASS_WINDOW_DAYS`, `athleteBodyMass.ts:45`, the owner's window in OD-2026-10-04-006; reused here,
  PROPOSED, and a coach may set another per gym). With no weigh-in in that window, no per-kg number is shown or
  checked, and the screen says "No recent weigh-in: ask the coach". This lifts `NUTRI1_PLAN.md:341-343`.
- It compares the entered amount with the range. Timing is shown in the Long Road's words and is not checked: the
  log's timing field is before, during, after or other, not minutes. Outside the range: a warning to the athlete
  and an alert to coaches. What happens to the save is Question 1. Under option B, the refusal binds only the
  number. The `dose_text` words stay writable, so the athlete can still record what they took.
- How each numeric LR-160 cell is checked (the cell text is from `seed_training_tracks.csv:12`):
  - Creatine, "3–5 g/day continuously; optional 20 g/day loading × 5–7 days". A daily amount of 3-5 g is inside.
    Above 5 g and up to 20 g a day is inside only on an entry whose `started_on` to `ended_on` spans 7 days or
    fewer, counting both the start and end day. An open-ended entry above 5 g a day, or any amount above 20 g a day, is outside.
  - Caffeine, "3–6 mg/kg, 45–60 min pre-competition": one dose, in mg/kg. Shown beside the adult check: AIS's
    "≤200mg at any one time" and "≤400 mg/day from all sources" (S27). At 100 kg, 6 mg/kg is 600 mg.
  - Sodium bicarbonate, "0.2–0.3 g/kg, 60–150 min pre-event, or split-dose protocols". A single dose in g/kg is
    checked. An entry marked split is not checked, because the cell gives no split numbers; its words are shown.
  - Beta-alanine, "3.2–6.4 g/day in divided doses for 4+ weeks": the daily total is checked. "Divided" and
    "4+ weeks" are shown, not checked.
  - Nitrate, "6–8 mmol nitrate, 2–3 h pre-event": one dose, in mmol.
- Inside the range is a comparison, not approval. The screen says "Inside the Long Road range. This compares
  numbers; it is not advice to take it." There is no tick, green or "OK" mark. This applies to adults only; minors
  are below.
- Where IOC 2018 (S14) gives a different range, it is shown beside the Long Road number, labelled. The rule uses the
  Long Road number, because the owner's word was "Long Road dose".
- Rows with no number ("Per blood results", "To meet daily protein targets", "—") have no rule; their text shows as
  now.

**Minors (under 18, and no date of birth).**
- **No Long Road check.** A minor's dose is never shown as "in range" against a Long Road number: LR-160 gives no
  youth dose, and no source read gives one.
- **Coach-set range instead.** The dose is checked only against a range a coach sets for that athlete and that
  LR-160 row. Question 1 applies to that range: under B, a number outside it is refused and the words still save.
  With none set, the screen says "No dose range set: ask the coach", and nothing is checked or refused. The setter
  shows the Long Road number ("adult reference") and, for caffeine, the AIS line. It does not cap the coach's range:
  the range is the coach's call.
- **Shown beside it.** The Long Road number, labelled "adult reference"; the ISSN youth creatine conditions (S15);
  the AAP concerns (S16); the IOC's "age and maturation" line (S14).
- **Caffeine.** Also shown, for caffeine only: the Australian Institute of Sport's line, that under 18s are advised to keep caffeine below 2.5 mg/kg a day (paraphrased) (S27).
- **Coach's alert.** The minor's coach-set supervision words, or "No supervision set: ask the coach".
- **Pending youth line.** The line from `NUTRI1_PLAN.md:358-368` still shows once approved.

**Override.** A coach may set a per-athlete dose range for one Long Road row, with a reason, audited (RULES s1). For a
minor it is the only range checked. It is stored in M4's range table.

**Real-life companion.** The entry form names certified-batch programs and their batch search (S23, S24), as the
Long Road's own anti-doping steps already do (`seed_training_tracks.csv:12`, LR-160 2.7.1). This is information; no
outside lookup is made (unchanged from `NUTRI1_PLAN.md:512-517`).

### 2.6 Values the app uses (pinned in one module, each with its source key)

| Key (PROPOSED) | Value | Applies to | Source | Default or coach-set |
|---|---|---|---|---|
| `SLEEP_13_17` | 8-10 h/24 h | 13-17 | S1, S2, S4 | default |
| `SLEEP_8_12` | per Question 2; until then none (ask the coach) | 8-12 | S1 vs S4 | default once ruled |
| `SLEEP_UNDER_8` | none (ask the coach); AASM's age band shown | under 8 | S1, S2 shown | coach-set |
| `SLEEP_NO_DOB` | none (ask the coach) | no date of birth | none | coach-set |
| `SLEEP_ADULT` | 8-10 h, alert worded "Long Road, during heavy training" (shown: AASM/SRS 7 or more hours) | 18+ | S4 (S3 beside) | default (D-PK74-4) |
| `DESCENT_CEILING` | 1.5% body weight/week, average | 18+ | S7, S10 | default |
| `DESCENT_CEILING_YOUTH` | the lower of 1.5% body weight/week and 0.45 kg/week (growing) or 0.9 kg/week (mature, per the health sign-off); labelled "from clinical weight-loss guidance, transferred" | under 18, exception path only | S8, S12 | default |
| `HYDRATION_TEST_YOUTH` | specific gravity below 1.020, refractometer only (D20); retest after 48 h (shown: 1.025 NFHS/PIAA, 1.010 AAP optimal, 24 h PIAA/NATA/NCAA); labelled "PPBF composite of the strictest cited values, PROPOSED" | under 18, before a body-fat entry | S7, S9 (S8, S12 beside) | default |
| `BODY_FAT_FLOOR_YOUTH` | 7% male, 19% female (shown: 12%, 14%); labelled "a floor, not a goal", with AAP's fifth-percentile line | under 18, minimum weight | S8 (S9, S12, S7 beside) | default |
| `MACRO_REF_YOUTH` | CHO 6-10, protein 0.85-1.7, fat 1 g/kg/day | under 18 | S12 | information; target coach-set |
| `DESCENT_ADULT_RANGE` | 0.5-1 kg/week | 18+ | S6 | information |
| `UNPLANNED_LOSS` | ~1%/week | all | S25 (LR-154) | default |
| `BODY_MASS_FLAG` | >5% in 7 days | all | OD-2026-10-04-006 | unchanged |
| `ACUTE_LOSS` | ACSM 2-3% / >3%; ISSN ~2-4% in 24 h; 4.4-6.7% over 24-72 h | 18+ | S5, S6 | information beside the coach's entry |
| `ACUTE_LOSS_MINOR` | the minor's coach-set % | under 18 | OD-2026-10-06-024 | coach-set; missing: ask |
| `MACRO_FLOOR_ADULT` | CHO 3-4, protein 1.2-2.0, fat 0.5-1.0 g/kg/day | 18+ in descent | S6 point 6 | information; target coach-set |
| `PROTEIN_GENERAL` | 1.4-2.0 g/kg/day | 18+ | S17 | information |
| `ENERGY` | none | all | S6 names the method; no number | coach-set |
| `LR160_*` | the LR-160 Dosing cell per row | 18+ | S25, IOC beside (S14) | rule (Question 1) |
| `LR160_MINOR` | the coach's range for that athlete and row; none set: ask the coach; Long Road shown as "adult reference" | under 18, no date of birth | S25 | coach-set |
| `CAFFEINE_YOUTH_REF` | <2.5 mg/kg/d | under 18 | S27 | information |
| `CAFFEINE_ADULT_REF` | ≤200 mg at one time; ≤400 mg/day from all sources | 18+ | S27 | information |

## 2.7 "Corrected by your coach" (forward note from both review lanes on PR 8, #2863)

The problem (REPORTED by both review lanes; OBSERVED at #2863's head `973eaeac`: every row stores
`created_by_account_id` (`athleteNutritionLogs.ts:374`, `:441`), but the readers' column lists leave it out
(`:263-267`)): a coach's correction would show on screen as if the athlete wrote it, including the athlete's own
"Note for the coach about body mass" (`body_mass_coach_note`, OD-2026-12-16-005 ruling 3a).

Decision for the screens:
- The readers return, per current row, `written_by`: `athlete` when the writer's account is the athlete's own
  (`pilot.accounts.athlete_id` equals the row's athlete, `infra/azure/pilot_slice_postgres.sql:32`), otherwise
  `staff`, plus `written_at`, and for staff readers the writer's display name.
- When the current row's writer is staff, the reader also returns the athlete's own latest version from the same
  chain, when there is one.
- Athlete screen: "Corrected by your coach on <date>", with "See what you wrote" opening the athlete's own version.
- Coach and org-admin screens: "Corrected by <name> on <date>"; for the body-mass note, the athlete's own words are
  shown first and the correction under them.
- Parent screen (youth): "Corrected by a coach on <date>".
- This is a reader change, so it goes in the first screen PR, NUTRI-1 PR 9a, and 9b and 10 use the same reader
  fields.

## 3. Who sees what

| | Athlete (own) | Coach (any of the gym) | Org admin | Parent of a youth (linked) | Parent of an adult | Platform owner, board |
|---|---|---|---|---|---|---|
| Numeric intake, targets, meal plan | read, log | read, set targets and plan, correct amounts (a new row, the original kept) | read, set targets | read (the food-log readers of ruling 1) | none | none |
| Dose amounts and dose check | read, log | read, correct amounts (a new row, the original kept), override range | read | read (supplement readers of ruling 1) | none | none |
| Weight-cut plan | read | read, build | read, build | read only (the youth body-mass pattern, OD-2026-10-04-006) | none | none |
| Youth exception record (under 18; Question 3 option A only) | read | read, sign, record the health sign-off and paper consent, withdraw | read, record the health sign-off and paper consent, withdraw | read, consent, withdraw | not applicable | none |
| Nutrition and body-mass alerts | own | all, acknowledge or override | all, acknowledge or override | none until Question 4; under A, the youth's alerts on the parent allowlist (4.3), read only | none | none |
| Sleep target, sleep and fatigue alerts | own | all | all | none (built from `sleep_hours`; ruling 2 "for these fields only") | none | none |
| Recovery inputs, "Ready" labels, hold drafts | none (a placed hold is already shown to the guardian and athlete, `trainingHolds.ts:65`) | all | all | none (the 11b guard keeps "readiness" out of parent code) | none | none |

The parent column is INFERRED: it applies the body-mass pattern and the readers of ruling 1, and adds nothing ruling
2 names. Coach reach is the whole gym (OD-2026-10-12-016). Organization admins set targets and plans as they set
minors' limits (`MINOR_LIMIT_ROLES`, `athleteMinorLimits.ts:64`). The platform owner is refused by
`assertActorCanAccessAthlete`, as everywhere.

**"Who can see this" lines (`src/shared/recoverySeenByLines.ts`).** The existing lines stay true and do not change:
parents still see only the sleep opportunity, fatigue and after-training answers, and the lines say only that.
New lines, PROPOSED, in the same file and under the same rule (shown when the athlete is not known to be an adult):
- Weight-cut plan (youth): "Your coaches and gym staff, and a parent linked to your account, can see this plan."
- Numbers on the food card (youth): the PR 9 food-card line already names coaches, gym staff and a linked parent.
  It stays true, because parents read the same log.
- Sleep target and comparison (every athlete): "Your coaches and gym staff can see your sleep target and how your
  sleep compares."
- An alert shown to the athlete: "Your coaches and gym staff see this alert too." (For a youth's nutrition or
  body-mass alert: "... and a parent linked to your account".)

## 4. Schema, routes and screens

### 4.1 Migrations (add first, use next, remove later)

Every table is additive: `create table if not exists`, catalog-guarded constraints, no `drop`, no `begin;`/`commit;`,
its own runner, `pilot:apply-<slug>`, a slug in `apply-migrations.yml` and a real-Postgres suite, like 6a and 6b
(`NUTRI1_PR6_10_PLAN.md` section 2). Each athlete table has `organization_id` and `athlete_id` with a composite
key to `pilot.athletes` and `on delete cascade` (body-mass and medical class, OD-2026-10-06-023 ruling 5); M2's gym
table has no athlete column. Each is append-only, with history kept. The row in force is the newest by a `*_seq`
identity column (the `limit_seq` pattern, `athleteMinorLimits.ts:232`), so two rows written in the same instant
still have one order. Bounds are typing-slip bounds (the body-mass precedent,
`athleteBodyMass.ts:51-54`), PROPOSED, not policy.

| # | Slug (PROPOSED) | Tables and columns |
|---|---|---|
| M1 | `athlete-nutrition-targets` | `pilot.athlete_nutrition_targets` (`kind` in energy_kcal_day, protein_g_kg_day, carbohydrate_g_kg_day, fat_g_kg_day, fluid_ml_day; `value_min`, `value_max` numeric null; `method` coach_entered or equation_helper; `source_key`; `reason`; set_by, set_role, set_at); `pilot.athlete_meal_plans` (text, starts_on, ends_on, set_by, set_at); `pilot.athlete_sleep_targets` (min_hours, max_hours numeric(3,1), source_key, reason, set_by, set_at) |
| M2 | `nutrition-recovery-rules` | two tables, so no key or unique index runs over a null athlete: `pilot.nutrition_recovery_gym_rule_settings` (organization_id, `rule_key`, `enabled`, `threshold` numeric null, `min_days` int null, `drafts_hold` boolean, `source_key`, reason, set_by, set_at, `setting_seq`) and `pilot.nutrition_recovery_athlete_rule_settings` (the same columns plus `athlete_id` with the composite key). An athlete's row in force wins over the gym's |
| M3 | `athlete-intake-amounts` | `pilot.athlete_intake_amounts` (`logged_on`; energy_kcal int, protein_g, carbohydrate_g, fat_g numeric(6,1), fluid_ml int, all null; the 6b chain shape: one root per day, one successor, same athlete and day) |
| M4 | `athlete-supplement-doses` | `pilot.athlete_supplement_dose_amounts` (`use_id` with a composite key to `athlete_supplement_uses (organization_id, athlete_id, use_id)`; amount numeric(9,3); unit in g, mg, mmol, g_per_kg, mg_per_kg; per in dose, day; `split` boolean; the chain shape); `pilot.athlete_supplement_dose_ranges` (`long_road_pick`; low, high numeric(9,3); unit; per; reason; set_by, set_at; `range_seq`; append-only, the coach's range for one athlete and row) |
| M5 | `athlete-weight-cut-plans` | `pilot.athlete_weight_cut_plans` (weigh_in_at, start_on, start_weight_kg, target_weight_kg, descent_ceiling_pct_week, acute_loss_pct null, acute_window_hours null, minimum_weight_kg null, minimum_weight_source text null, status in draft, active, ended, cancelled; supersedes_plan_id; set_by, set_at; `plan_seq`. No `exception_id`: its writer refuses every athlete under 18 or with no date of birth until N2-9b) |
| M7 | `athlete-youth-weight-exceptions`, NOT in release A: N2-9b's own migration, only after Question 3 is answered A, which also adds M5's `exception_id` (nullable; the writer requires it for a minor) | `pilot.athlete_youth_weight_exceptions` (covers: any of body_composition_test, minimum_weight, weight_cut_plan; reason; ends_on; created_by); `pilot.athlete_youth_weight_exception_events` (event in coach_signed, health_signed, guardian_consented, guardian_linked, guardian_removed, hydration_result, body_composition_result, withdrawn, ended_at_18; actor_account_id, the recorder; guardian_id for the guardian events; for health_signed, the signer apart from the recorder: professional_name, credential, signed_on, and form_reference, required by a check constraint, plus maturity in growing, mature, not_recorded; for hydration_result: specific_gravity numeric(5,3) (null for a urine colour reading), method (refractometer, urinometer, reagent_strip, urine_colour), colour_observation (the colour chart value as recorded, a scale number or its label; null when none; never compared), tester, tested_at, policy_version (D20); for body_composition_result: body_fat_pct, method, assessor, assessor_credential, minimum_weight_kg; at). Append-only. The exception is open only while it has the sign-offs the owner's answer to Question 3 names, no withdrawal, no unanswered guardian change (part 3) and the athlete is under 18 |
| M6 | `nutrition-recovery-alerts` | `pilot.nutrition_recovery_alerts` (rule_key, observed_value, threshold_value, unit, window_start, window_end, source_key, setting_id null, raised_at; unique (organization_id, athlete_id, rule_key, window_end)); `pilot.nutrition_recovery_alert_actions` (action in acknowledged, overridden, hold_placed; reason; hold_id null; acted_by, acted_at); `pilot.nutrition_recovery_rule_runs` (athlete_id, started_at, finished_at, status in ok, failed; error_class; the loud-failure log of 4.3) |

The 6a and 6b tables are not altered. Their "no column of the table is numeric" pg tests
(`athleteNutritionSupplements.pg.test.ts:254-262`; the same test in #2860) stay as they are and stay true. The
numbers live in M3 and M4. **Remove:** nothing is scheduled for removal. Comments and registry notes that say "never
a band, threshold or readiness input" are corrected in the PR that makes them false (section 5). A later removal
would be its own migration after no code reads the table, with a due date set then.

Registrations per table, as 6a did: `FIELD_TIERS` (`athlete_record`) and `PUBLIC_SURFACE_FORBIDDEN_TABLES` in
`privacyTiers.ts`, `privacyTiers.test.ts`, `profileIdentity.privacy.test.ts`, a no-reader guard until its reader
lands, `PG_SUITE_DEPENDENCIES` for any new shared file.

### 4.2 Routes (each in `apiRouteInventory.json`; ids from the session, never from an athlete's request)

| Route (PROPOSED) | Who | What |
|---|---|---|
| `GET/POST /api/pilot/coach/athlete-nutrition-targets` | coach, org admin | read, set or clear targets and the meal plan; reason required |
| `GET/POST /api/pilot/coach/athlete-sleep-target` | coach, org admin | read or set a per-athlete band. BUILT (N2-6b part 1) on the targets route instead: GET `/api/pilot/coach/athlete-nutrition-targets` also returns `sleep_target` (null = none set) and `sleep_target_history` (up to 30 rows, like the other histories); POST action `set_sleep_target`. Same gate and role list; no separate route |
| `GET/POST /api/pilot/coach/nutrition-recovery-rules` | coach, org admin | gym defaults and per-athlete settings |
| `GET/POST /api/pilot/athlete/intake-amounts` | athlete, own | log and correct a day's numbers. BUILT (N2-7 part a); body fields `energy_kcal`, `protein_g`, `carbohydrate_g`, `fat_g`, `fluid_ml`, optional `corrects_amount_id`; each row returns `written_by` (athlete or staff) |
| `GET/POST /api/pilot/athlete/supplement-doses` | athlete, own | a numeric dose for one of their own entries; returns the dose check. BUILT in two parts: N2-7 part b stores and returns the dose (`{use_id, amount, unit, per, split}`; one setter, a first row or a correction; a dose typed for an older version of an entry follows it to the corrected entry); the dose check is N2-7 part c: c1 reads the Long Road table (only inside a training-tracks row, failing closed), c2 (`athleteDoseCheck.ts`) adds a `check` to each dose and a `long_road` field (available, or a reason code) to the response; it only warns (Question 1) |
| `GET/POST /api/pilot/coach/athlete-intake-amounts` | GET: coach, org admin, admin; POST: coach only (PR 8's rule) | correct a day's numbers: a new row, the original kept, shown as "Corrected by your coach" (2.7). BUILT (N2-7 part a); the GET was added so a coach can find the row to correct. Both run `assertTargetAccess` (an active staff membership checked again at the data, as the other N2 routes do; the session itself already drops an ended membership, auth.ts:681) |
| `GET/POST /api/pilot/coach/athlete-supplement-doses` | GET: coach, org admin, admin; POST: coach only (PR 8's rule) | correct a dose amount: a new row, the original kept, shown as in 2.7. BUILT (N2-7 part b); the GET was added so a coach can see the dose in force; a coach never creates an entry's first dose; both run `assertTargetAccess` |
| `GET/POST /api/pilot/coach/athlete-dose-ranges` | read: coach, org admin, admin; SET: coach only | BUILT (N2-6b part 3): the range a coach sets for one athlete and one Long Road row (all four values or all null to clear; reason required; append-only). The pick is free text here and is matched whole-name, case- and space-insensitively, by the dose check (N2-7); the N2-10 coach screen offers only Long Road names so a range cannot be stored under a name that matches no row |
| `GET /api/pilot/athlete/nutrition-plan` | athlete, own | targets, meal plan, sleep target, weight-cut plan, own alerts. BUILT in part (N2-11a, lane S4n): the targets in force per kind in their own units, the newest meal plan with its timing flags, the EFFECTIVE sleep band (a coach override with source `coach`, else the 2.4 age default with source `default` through the same `resolveSleepBand` the rules use, else null) and the coach's supervision words (`athlete_minor_limits`, type `supervision`; null once the athlete is an adult); words and times only, no history, reason, method, source key or setter, no date of birth or minor flag; the whole answer or an error. The weight-cut plan and alerts are NOT in it yet (N2-9a, N2-8b) |
| `GET/POST /api/pilot/coach/athlete-weight-cut-plan` | coach, org admin | build, change, end; a minor's limits read from `athleteMinorLimits` |
| `GET/POST /api/pilot/coach/nutrition-recovery-alerts` | coach, org admin | list; acknowledge or override with a reason; "Place a hold" goes to the existing hold route |
| `GET /api/pilot/coach/readiness-board` (existing) | as now | adds `recovery_inputs` per athlete (labels and the inputs outside their bands) |
| `GET /api/pilot/parent/athlete-supplements` (NUTRI-1 PR 10) | linked parent, youth | adds intake numbers, dose amounts and checks; the youth's alerts only after Question 4 is answered A, and only through `parentNutritionAlerts.ts` (4.3) |
| `GET /api/pilot/parent/athlete-weight-cut-plan` | linked parent, youth | read only; an adult child gets null |
| `GET/POST /api/pilot/coach/athlete-youth-weight-exception` (N2-9b, option A only) | coach, org admin | open, sign, record the health sign-off, a guardian's paper consent, the hydration and body-composition results, withdraw |
| `GET/POST /api/pilot/parent/youth-weight-consent` (N2-9b, option A only) | linked parent, youth | read the exception and the plan summary; consent or withdraw from the parent's own account; an adult child or an unlinked parent gets 403 |

The athletes' and the coaches' log routes from #2861 and PR 8 are reused unchanged. The new readers sit beside them.

### 4.3 Server modules

- `src/shared/nutritionRecoverySources.ts`: the values of 2.6, each with its source key and label. Pure. Pinned by a
  test that quotes each source's number.
- `src/server/pilot/nutritionRecoveryRules.ts`: the only new reader of check-in answers. Its one check-in reader
  selects exactly `sleep_hours`, `sleep_opportunity_hours`, `fatigue`, `soreness`, `energy`. It reads intake amounts,
  dose amounts, `long_road_pick`, body mass (through `athleteBodyMass`), the plan, minors' limits and settings. It
  writes alerts. It runs after each input save for that athlete (after the save commits; a failed run never fails
  the athlete's save), and again when a coach opens the alert list or the readiness board. There is no background
  job, push or message: an alert is seen only when someone opens a screen that shows it.
- A failed run is loud. It writes a failed row to the run log (M6). The coach alert list shows "Alerts could not be
  checked for <n> athletes since <time>". Opening the list re-runs every athlete whose latest run failed or is older
  than their latest input.
- Rule keys (PROPOSED), never the bare word `energy`:
  - from logged amounts, plan and doses: `intake_kcal_below_target`, `intake_protein_below_target`,
    `body_mass_descent_above_plan`, `body_mass_unplanned_loss`, `plan_target_below_minimum_weight`,
    `dose_outside_range` (the Long Road range for an adult, the coach's range for a minor);
  - from check-in answers: `sleep_below_target`, `checkin_fatigue_band`, `checkin_soreness_band`,
    `checkin_energy_scale_band`, `session_quality_band`.
- `src/server/pilot/parentNutritionAlerts.ts`: the only parent reader of M6. It reads nothing while the switch
  `PARENT_NUTRI2_ALERTS` is off. The switch ships off, and only answer A to Question 4 turns it on. Its SQL carries an
  explicit allowlist,
  `rule_key in` the six amount, plan and dose keys above (`dose_outside_range` included), and nothing else. It does not import
  `nutritionRecoveryRules`. No sleep, fatigue, soreness, check-in energy or session-quality alert can reach a parent
  (OD-2026-12-16-005 ruling 2).
- `src/server/pilot/longRoadDoseRule.ts`: parses the LR-160 Dosing cells into ranges (by unit, per day or per dose),
  pinned by a test against the seed text. It reads through the PR 9a information route's module, not the library
  directly.
- `src/server/pilot/weightCutPlans.ts`: builds the plan line and the fight-week steps.
- `src/server/pilot/youthWeightExceptions.ts` (N2-9b, Question 3 option A only): the exception record and its sign-offs. `weightCutPlans.ts` asks it
  whether a minor's plan may be active, in the same transaction as the plan write.

### 4.4 Screens

- **Athlete Food and supplements card (NUTRI-1 PR 9a)**: optional number boxes under each day's words; targets
  beside them; the dose box gets a number and unit beside the words, with the check result and the Long Road
  source; the "corrected by your coach" label (2.7); the PROPOSED lines (section 3).
- **Athlete check-in**: the sleep target and the 7-day comparison under the sleep box.
- **Athlete plan view**: the weight-cut plan line against logged body mass; the coach's fight-week steps (never the
  limit rows, section 0); the ACSM minors, NFHS and USA Boxing lines for a youth.
- **Coach**: per-athlete targets and meal plan; the plan builder; an alert queue with acknowledge, override and
  "Place a hold"; rule settings; recovery inputs on the readiness board.
- **Parent Hub (youth)**: numbers and dose checks on the PR 10 card; the plan, read only; the consent card for a
  youth exception (what it covers, the coach's reason, the health professional's name and credential, the ACSM,
  REDs and AAP lines of 2.1), with Consent and Withdraw.
- Red stays for medical stops only (`CLOUD_LANE_RULES.md`); an alert outside its band is amber, PROPOSED.

## 5. Build PRs (each about 400 changed lines or fewer outside tests; all HIGH unless marked)

Before NUTRI-2: #2860, #2861 and PR 8 (#2863) merge as designed. NUTRI-1 PR 9 and PR 10 resume as planned, with the
section 2.7 reader change in PR 9a. Their dose words come from one constant, so PR N2-11a can switch "Long Road dose
(information)" to the rule wording without rebuilding the card.

| PR | Contents | Risk | Guard tests that change, and the new assertion |
|---|---|---|---|
| N2-0 | Records: an OWNER_DECISIONS entry for the "B" ruling (Overwatch, quoting the owner); index regenerated | LOW (docs; one checker for the quotes) | none |
| N2-1 | M1 + runner + registrations + no-reader guard | HIGH (migration, minors' data) | new `nutritionTargetsNoReaderYet.test.ts`: only the migration, runner, suite and registry name the three tables |
| N2-2 | M2 (two tables) + M6 (alerts, actions, run log) | HIGH (migration) | new no-reader guard for the settings, alert and run tables; pg case: two rows written in one transaction resolve by `setting_seq` |
| N2-3 | M3 + M4 | HIGH (migration, minors' data) | new no-reader guard; `athleteNutritionLogsNoReaderYet.test.ts`: every M4 file that names `athlete_supplement_uses` (the migration's composite key, its pg suite) joins `MAY_NAME_THE_TABLES`, and `AS_WRITTEN` rises by the same number (the #2860 pattern: 7 on main, 10 at #2863's head), so the reader claim does not change; `athleteNutritionSupplements.pg.test.ts:254-262` and #2860's twin UNCHANGED (asserted: still no numeric column on 6a/6b) |
| N2-4 | M5 only (no `exception_id`, no M7) | HIGH (migration, minors' data) | new no-reader guard |
| N2-5 | `nutritionRecoverySources.ts` + `longRoadDoseRule.ts` (pure) + tests pinning each value to its source text | HIGH (safety numbers) | new `nutritionRecoverySources.test.ts`: every value has a source key in section 1's list; the LR-160 parse equals the seed text's Dosing cells |
| N2-6a | Coach targets and meal plan module and routes (M1); audit; role matrix | HIGH (permissions, minors' data) | N2-1 guard widens to name the module and its routes; `privacyTiers` notes name the gate |
| N2-6b | Sleep-target and rule-settings module and routes (M2), and the coach's dose-range setter (M4's range table); audit; role matrix | HIGH (permissions, minors' data) | N2-2 and N2-3 guards widen to name the module and its routes; new assertion: two settings rows written in one transaction resolve by `setting_seq` |
| N2-7 | Athlete intake-amount and dose-amount routes (own); the coach correction routes (coach only, a new row, the original kept); the dose check with the 7-day weigh-in cut and the cell rules of 2.5 | HIGH (minors' data) | N2-3 guard widens; `athleteNutritionLogs.test.ts` "imports no library, dose ... reads no Long Road table" (#2861, line 120) UNCHANGED for `athleteNutritionLogs.ts` (asserted: the new routes do not touch that module); new assertions: an org admin or athlete gets 403 on the coach correction routes; a minor's dose with no coach range returns "No dose range set: ask the coach" and no in-range result, and is not refused; with a coach range and Question 1 answer B, a number outside it is refused and `dose_text` still saves; creatine's 7-day loading span counts both the start and end day; a per-kg check with no weigh-in in the window returns no number and "ask the coach"; creatine above 5 g a day on an open-ended entry is outside |
| N2-8a | `nutritionRecoveryRules.ts`: the rules, the labels and the run log; no routes | HIGH (safety, minors' data) | `nutriRecoveryCheckInGuard.test.ts`: the rules module joins `MAY_NAME_SLEEP_OPPORTUNITY`, `MAY_READ_CHECK_IN_FATIGUE` and `MAY_NAME_THE_TABLE` as one named exemption, and NOT `MAY_IMPORT_CHECK_IN_MODULE` (it has its own select and imports neither the check-in module nor the scales, like 11b's reader); new assertion that its one check-in reader selects exactly the five named columns and no `select *`; the readers test at `:205-212` stays as written (the rules module is not one of its two files); a forced failure writes a failed run row; the `PROTECTED` set still forbids formula, SHADOW, board and parent code; MVP-09 still exactly five items (`:222-225`); wellness prompt still energy and soreness (`:227-229`); header text rewritten from "never judge" to "judged only in nutritionRecoveryRules.ts". `athleteNutritionLogsNoReaderYet.test.ts` adds the rules module (reads `long_road_pick` and dates only). `athleteSessionLogsNoReaderYet.test.ts` adds it (session quality only). `cycleTrackingAthleteOnly.test.ts` UNCHANGED (asserted: the rules module reads no cycle data). `privacyTiers.ts` notes at `:170`, `:189`, `:551-555`, `:568-572` rewritten to the truth; new assertion: the module's exports used by the readiness board and the athlete route return labels and band results only, never a raw check-in value (a test over the exported return types and the two importers' imports); "Ready" needs at least one enabled input with data, and none enabled is "Not set up" |
| N2-8b | Coach alert list, acknowledge and override routes; the failed-run notice and re-run on open | HIGH (safety, minors' data) | role matrix: athlete own, coach and org admin all, parent none on these routes; a seeded failed run shows "Alerts could not be checked" and opening the list re-runs it |
| N2-9a | `weightCutPlans.ts` + coach routes + athlete read, adults only; a minor's plan is refused with "Not available for athletes under 18." (true until N2-9b ships; under answer A or B, N2-9b replaces this refusal with the minor path) | HIGH (safety) | N2-4 guard widens; new assertion: a plan write for an athlete under 18, or with no date of birth, is refused |
| N2-9b | Built only after Question 3. A: its own migration (M7 and M5's `exception_id`), `youthWeightExceptions.ts`, the coach exception route, the parent consent route, the minor path through `athleteMinorLimits` and the youth values of 2.6. B: the minor path and youth values only, no M7. C: not built; N2-9a's refusal stays | HIGH (migration, minors' data, permissions, a new parent write) | under A, new assertions: a minor's plan cannot be active without every sign-off the answer names; under part 2 answer (a), the health sign-off is refused from the account that gave the coach sign-off; the guardian-change state ("needs consent") is computed at check time from the current guardian rows, not stored; consent needs every guardian on record (the media rule), and withdrawal by any guardian or the coach ends it; a body-fat entry needs a passing hydration result recorded that day; a minor's plan with no coach-set weight-cut % returns no acute-phase numbers and "ask the coach"; an adult child or an unlinked parent gets 403 on the consent route; the role matrix and `apiRouteInventory.json` name the parent write |
| N2-10 | Readiness board `recovery_inputs`; "Place a hold" prefill; sparring and contact warning in an acute window | HIGH (safety) | `nutriRecoveryCheckInGuard.test.ts`: the readiness board may import `nutritionRecoveryRules` (its labels and band results only), still only the ids-only reader from the check-in module (`:214-218`); `readinessBoard.test.ts`: staff-score bands unchanged, recovery inputs never change a staff band, missing data is never "Ready", no input turned on shows "Not set up"; hold tests: no hold is placed without a coach's POST; the prefill puts the alert's facts in `reason_text` only, leaves `athlete_explanation` empty, and no check-in value appears in it. The coach screen that sets a dose range offers only Long Road names for the pick: the range module does not check the pick at set time (N2-6b part 3), so a name that matches no Long Road row would never apply. |
| N2-11a | Athlete screens: numbers on the PR 9a card and the dose check display (an adult's Long Road check with the AIS adult caffeine line; a minor's coach range, "adult reference" and the AIS caffeine line) | HIGH (minors' screens: the owner's signed-in staging look, OD-2026-12-16-002) | the PR 9 test "per-kilogram text unchanged, nothing calculated" (`NUTRI1_PLAN.md:433`) becomes "per-kilogram dose calculated from the latest weigh-in, its date shown"; new: a minor's dose never shows "Inside the Long Road range"; `recoverySeenByLines` tests add the new lines and their placement |
| N2-11b | Athlete screens: sleep target, plan view, the PROPOSED lines | HIGH (minors' screens, as above) | `recoverySeenByLines` tests add the new lines and their placement; new: no date of birth or under 8 shows "No sleep target set: ask the coach" |
| N2-12 | Coach screens: targets, meal plan, plan builder, alert queue, rule settings, recovery inputs (split 12a/12b if over 400) | HIGH (minors' screens) | component tests: every alert shows value, band and source key; no condition names (a word-list test: dehydrated, REDs, eating disorder, overtrained) |
| N2-13 | Parent (youth): numbers and dose checks on the PR 10 card; alerts through `parentNutritionAlerts.ts` only, switched OFF (`PARENT_NUTRI2_ALERTS` false) until Question 4 is answered A; plan read only; a floor constant `PARENT_NUTRI2_FROM`, the gym day after N2-11b's release, failing closed while unset (the PR 10 and 11b pattern) | HIGH (minors' data, parents) | the 11b `NEVER_A_PARENT_FIELD` set (`nutriRecoveryCheckInGuard.test.ts` on #2862) UNCHANGED (asserted: no parent file names `readiness`, `sleep_hours` or `baseline`); role matrix: adult child null, unlinked parent 403; new: a seeded `sleep_below_target` alert (and each check-in rule key) is NOT returned to a parent; a catalog test that no rule key equals `energy`; `parentNutritionAlerts.ts` does not import `nutritionRecoveryRules`; with the switch off, a seeded allowlisted alert is NOT returned to a parent |
| N2-14 | Content and docs: an `owner_rules` entry on LR-160 and LR-163 and the W-PHYS-05-A and -06-A passages ("changed_by" the new OD, the owner's DOC-072 text kept verbatim); superseded notes on `NUTRI1_PLAN.md` sections 0, 4.3, 4.4, 7 and 8, and on the evidence row A5-057 | MEDIUM (library text users read; a seed reload by Overwatch) | `seed_training_tracks` tests for the owner_rules shape |

Release order (small batches, OD-2026-12-14-013; each migration in production before its reader): A = N2-1 to N2-4
(migrations only; no M7); B = N2-5, N2-6a, N2-6b, N2-7; C = N2-8a, N2-8b, N2-9a, N2-10; D = N2-11a, N2-11b and N2-12 after the owner's signed-in staging
look; E = N2-13 in a later release than D; F = N2-9b after Question 3, its migration first, then the owner's signed-in staging look; N2-0 any time; N2-14 with D. Model: Opus, builder plus two adversarial
reviewers for every HIGH PR (the usage rule for minors' data, safety and migrations).

## 6. QUESTIONS FOR Jason

Checked first, not answered in: `OWNER_DECISIONS.md` at `a6c3eff1` (searched "creatine", "dose", "Long Road
dose", "sleep", "sleep target", "sleep-hours", "9-12", "8-10 h", "calorie", "macro", "meal plan", "energy target",
"sex", "gender": no ruling on a dose rule's behaviour or on a sleep number; the only dose hits are
OD-2026-12-16-005 ruling 3b, which B now goes past); `DECISION_REGISTER.json` D-PK74-3, -4, D-PN18, -20;
`NUTRI1_PLAN.md` section 6; `NUTRI1_PR6_10_PLAN.md`.

Settled by earlier rulings, so not asked:
- a minor's weight-cut limit, heat and supervision (OD-2026-10-06-024: coach-set, "ask the coach" when missing);
- parents of a youth seeing the plan (OD-2026-10-04-006, the body-mass pattern);
- holds warn only (OD-2026-11-29-001);
- the energy equation's sex term: sex is weighed through the intake assessment (2026-10-23,
  `OWNER_DECISIONS.md:8280-8281`), so the helper takes the coach's input until that assessment stores it;
- how a guardian's consent is recorded: the media-consent rule (`guardianConsent.ts:235`) and OD-2026-10-07-009
  ruling 3 (paper consent against a guardian record with no sign-in);
- the adult sleep target: 8-10 h, D-PK74-4's starting default (`DECISION_REGISTER.json:3518-3520`), with the alert
  worded "Long Road, during heavy training". Ruling B makes the number raise alerts; it does not change the number.
  AASM/SRS's "7 or more hours" for adults 18 to 60 (S3) is shown beside it as information;
- what happens at 18 (INFERRED, applied): the guardian link goes dormant at 18 (OD-2026-10-07-008,
  `OWNER_DECISIONS.md:12042`), and guardian-era consent stops counting at 18 (OD-2026-10-08-015, `:11587`). That
  second ruling is about media; it is applied here by its plain principle. So a youth exception ends at 18, the
  youth margins stop, and the parent's read ends (section 2.1).

---

**QUESTION FOR Jason: when an athlete's entered dose is outside the Long Road dose, does the app warn or refuse?**

Official form. Under ruling "B" item 5 the Long Road dose becomes a rule. When an adult's entered dose (from a
Long Road pick) is outside the Long Road range:
- **A (recommended): warn and alert.** The entry is saved. The athlete sees a warning, coaches get an alert, and a
  coach can acknowledge it or set a per-athlete range with a reason. Reason: your hold rulings are warn-only
  (OD-2026-10-06-024, OD-2026-11-29-001). And for 2 of the 5 numeric rows the IOC 2018 consensus range is wider than
  the Long Road's (bicarbonate 0.2-0.4 vs 0.2-0.3 g/kg; nitrate 5-9 vs 6-8 mmol), and beta-alanine is dosed by body
  weight there (section 1), so a refusal would turn away doses a primary source supports.
- **B: refuse to save** outside the range until a coach sets a per-athlete range with a reason. Only the number is
  refused; the athlete can still save the dose in words.

For an athlete under 18 the answer applies to the coach's range for that athlete, not to the Long Road numbers,
because no source gives a youth dose (section 2.5). Under B, a number outside the coach's range is refused and the
words still save. With no coach range, nothing is checked or refused.

Plain English. If a boxer types more creatine than the Long Road says, should the app let them save it and tell
them and the coach (A), or not let them save until a coach okays it (B)? A keeps the record true even when the
dose is off. B stops the entry, and the athlete may then not log what they actually took. For kids, the coach
sets the range either way.

---

**QUESTION FOR Jason: for athletes 8 to 12, is the sleep target 9-12 hours or 8-10 hours?**

Official form. The Long Road's sleep prescription is 8-10 hours a night during heavy training (LR-163). The American
Academy of Sleep Medicine consensus, endorsed by the American Academy of Pediatrics, says children 6-12 should sleep
9-12 hours per 24 hours (section 1, S1, S2). For 13-17 both say 8-10. Adults use D-PK74-4's 8-10 h (settled above).
With no date of birth, or under 8, the app
sets no target and says "No sleep target set: ask the coach" (section 2.4).

- **A (recommended): 9-12 hours for 8-12.** Reason: it is the age-specific, AAP-endorsed number. The Long Road gives one
  number for every age, and its youth evidence is about adolescents aged 12-18 (mean 15), not children.
- **B: 8-10 hours (the Long Road).**

Until you answer, 8-12 gets no target. Either way a coach can change one athlete's target with a reason.

Plain English. For the youngest boxers, should the app aim for 9-12 hours of sleep, as the children's sleep doctors
say (A), or the 8-10 hours in The Long Road (B)?

---

**QUESTION FOR Jason: for athletes under 18, how do weight-cut plans and body-fat targets work, and who signs off?**

Official form. Ruling "B" item 1 builds weight-cut tactics into the app. Three sources speak directly to athletes
under 18 (section 1, all opened and read):
- IOC REDs consensus 2023 (S19): for under 18s, assessing body composition is advised for medical reasons only (paraphrased). An exception warrants (paraphrased) the athlete's health and performance team weigh it carefully and agree, and the guardian consents.
- ACSM expert consensus 2021 (S5): programs should steer minors and the youngest participants away from weight making, and give adult competitors the full picture of the health risks (paraphrased).
- AAP 2017 (S12): skeletally immature athletes should not be steered toward losing weight for performance (paraphrased).

Part 1. For an athlete under 18 (no date of birth counts as under 18), weight-cut plans and body-fat-based weight
targets are:
- **A (recommended): available only through an exception record.** The coach and the health and performance team
  sign off, and every guardian consents. All of it is stored as data and audited. Inside it the app uses the
  strictest cited margins (section 2.1). Reason: it is the path the IOC REDs consensus names, and it keeps youth
  plans in the app rather than off.
- **B: available as for adults,** with the age-tuned margins of section 2.1 and the coach-set minors' limits, and
  no sign-offs, consent or hydration gate (the hydration-test block is option A only).
- **C: off for under-18s.** No youth weight-cut plan or body-fat target in the app.

Cost, stated once:
- A adds a gate, which RULES s1 leaves to you, and a youth plan cannot start until a health professional and every
  guardian have signed.
- C leaves youth weight making outside the app.

Until you answer, the youth path (N2-9b) is not built; adult plans go ahead.

Part 2, if A. Who is the "health and performance team" at PPBF?
- **(i) (recommended): the coach plus a named health professional,** recorded by name and credential. Reason:
  REDs describes a team "trained in the specific methods"; AAP 2017 names an exercise physiologist, athletic
  trainer, registered dietitian nutritionist or sports medicine physician; Missouri's program bars coaches from
  assessing (S9).
- **(ii): the coach only.**
- **(iii): other** (name who).

And, under (i) or (iii), who may record the health professional's sign-off in the app? The signer (the
professional's name, credential and date) and the recorder (the account that enters it) are stored separately, and
the signed form's reference is required either way.
- **(a) (recommended): an org admin, or a coach other than the coach who signed.** Reason: the coach's sign-off and
  the health sign-off then come from two different people in the app, which is the point of a second sign-off.
- **(b): any coach or org admin,** including the coach who signed.

Part 3, if A. When guardians change after consent:
- A guardian is linked after every guardian has consented.
  - **(a) (recommended): the exception goes to "needs consent"** and the plan pauses until the new guardian
    consents. Reason: the gym's media rule asks every guardian to consent (`guardianConsent.ts:235`).
  - **(b): the existing consents stand;** the new guardian sees the plan and can withdraw.
- A guardian is removed.
  - **(a) (recommended): the other guardians' consents stand.**
  - **(b): the exception goes to "needs consent"** until every remaining guardian consents again.

Plain English. For kids, should the app let a coach set up a weight cut or a body-fat target only after a trained
health person and the parents sign off (A), the same way as for adults but with tighter kid numbers (B), or not at
all (C)? If A: is the coach's signature enough, or does a health person such as an athletic trainer, dietitian or
sports doctor have to sign too? The recommendation is the coach plus a health person, typed in by someone other
than the coach who signed. If a new parent or guardian is added later, the recommendation is to pause the plan
until they agree; if one is removed, the others' agreement still counts.

Checked, not answered in `OWNER_DECISIONS.md`:
- "body composition", "body fat", "skinfold": OD-2026-10-17-026 ruling 4 keeps skinfolds in the app's scope; it does not say how under-18s use them.
- "guardian consent": OD-2026-10-07-009 covers how consent is recorded, not weight plans.
- "health professional", "athletic trainer", "dietitian": no hits.
- "guardian removed", "new guardian", "guardian added", "second guardian", "unlink": no ruling on consent when guardians change.
- "at 18", "turns 18", "18th birthday": OD-2026-10-07-008 and OD-2026-10-08-015, applied above (INFERRED), not asked.

---

**QUESTION FOR Jason: does a youth's linked parent see the youth's nutrition alerts?**

Official form. Ruling "B" item 2 adds alerts. No ruling says whether a parent sees them. OD-2026-12-16-005 gives
parents the log (ruling 1) and three recovery fields (ruling 2); OD-2026-10-04-006 gives them the body-mass flag. For
a linked parent of an athlete under 18:
- **A (recommended): yes, only the allowlisted nutrition, dose and body-mass alerts** (never sleep or check-in
  alerts). These are the six rule keys in section 4.3: calories or protein below target, weight coming off faster
  than the plan, weight loss with no plan, a plan target below the minimum weight, and a dose outside its range.
  Reason: parents already read the entries these alerts come from (OD-2026-12-16-005 ruling 1) and the body-mass
  flag (OD-2026-10-04-006).
- **B: no,** parents see the log entries only.

Until you answer, parents see no alerts. The parent reader ships switched off, and only answer A turns it on.

Plain English. When the app flags something about a kid's eating, supplements or weight (for example, eating well
under their target, or a supplement amount outside the range), should the parent see that flag too (A), or only the
food and supplement entries themselves (B)? Sleep and how-they-feel flags never go to parents either way.

Checked, not answered in `OWNER_DECISIONS.md`:
- "parent" with "alert", "guardian" with "alert", "nutrition alert": OD-2026-11-28-010 (a parent is not alerted
  when a safety escalation concerns their child) and OD-2026-11-20-001 (which in-app events send email) do not
  cover nutrition alerts.
- OD-2026-12-16-005 and OD-2026-10-04-006 cover the entries and the body-mass flag, not alerts derived from them.

## 7. Not done here

- No code, migration or test in this PR.
- No AI-drafted meal plans or AI nutrition advice: OD-2026-12-16-005 left it "Not ruled here". SHADOW is unchanged.
- No pre- and post-session weighing or fluid-replacement amounts (LR-157, S6 s5.2.4). A post-session weight would
  enter the same body-weight observations MVP-12's 5%-in-7-days flag reads (`athleteBodyMass.ts:16-20`), so it
  needs its own plan.
- No body-fat or hydration measurement here. The app records only a coach-entered minimum weight from an outside
  assessment, with its source (S8 to S10 need trained assessors and a refractometer; S9 bars coaches from assessing).
  Skinfolds and body fat stay in app scope, queued after the ADD LATER list (OD-2026-10-17-026 ruling 4); they are
  not part of B.
- No eating-disorder questionnaire. Same ruling and queue (OD-2026-10-17-026 ruling 4).
- Whether an athlete or a parent sees a minor's limit rows stays open (`athleteMinorLimits.ts:44-46`). This plan
  does not need it settled, so it is not asked.
- No change to MVP-09, the staff readiness score, contact caps, the body-mass flag or the cycle tracker.
- No outside product, batch or anti-doping lookup (S23 and S24 are named for people to use themselves).
- `docs/backbone/DECISION_REGISTER.json` is not edited. Whether D-PK74-3 and -4 get a "superseded for the nutrition
  log" note there is Overwatch's call.
- No change to `docs/current/ACTIVE_WORK.md` (Overwatch writes the row).

## 8. How it is done in real life

Each line is from the program's own document (section 1), labelled.

**Item 1 (calories, macros, plans, weight cuts).**
- **Who sets energy and macros.** ISSN: indirect calorimetry or Mifflin-St Jeor or Cunningham, and do not go below
  RMR (S6, OBSERVED). AND, DC and ACSM: refer athletes to a registered dietitian, the CSSD credential (S18, OBSERVED,
  abstract).
- **What athletes actually eat.** Measured in elite boxers: 33 kcal/kg, 3.7 g/kg carbohydrate and 1.5 g/kg protein;
  18 kcal/kg in a pre-competition cutting week (S20, OBSERVED, descriptive).
- **NCAA college wrestling.**
  - Who and what: a urine sample witnessed by a same-gender member of the athletics medical staff (physician,
    certified athletic trainer or registered dietitian), specific gravity at most 1.020; then body fat by skinfold,
    underwater weighing or Bod Pod.
  - The numbers: the lowest weight is the higher of 5% body fat (LAW1) and 1.5% a week from certification (LAW2),
    worked out in the OPC.
  - Override: a gold-standard re-analysis is "the final determination".
  - Enforcement: eligibility, entered in the OPC (S10, OBSERVED).
- **Pennsylvania high school wrestling (PIAA 2026-27, NFHS Rule 1-5).**
  - The numbers: specific gravity at most 1.025, then body fat; minimum 7% for boys and 19% for girls; descent at an
    average of 1.5% a week.
  - Override: below the minimum only with an MD or DO release, which cannot lower the class; one appeal, by Bod Pod
    or hydrostatic weighing, which supersedes.
  - Enforcement: the coach initials the minimum weight and the principal certifies; a wrestler cannot compete until
    assessed and entered in the NWCA OPC; trained assessors.
  - The program should also include a locally developed nutrition component (paraphrased) (S8, OBSERVED).
- **Missouri 2025-26.** Same pattern, with 12% for girls and a 48-hour hydration retest. A wrestler cannot wrestle at
  the minimum weight before the OPC plan date. Coaches may not act as certified assessors (paraphrased). One appeal per season (S9, OBSERVED).
- **USA Boxing 2026.** Weigh-in on the day of the bout, zero tolerance, disqualified if over, at least 3 hours
  before the first bout. No descent rate, hydration test or minimum weight in the rule book (S13, OBSERVED).
  Enforcement is the scale alone.
- **Under 18, the medical bodies.**
  - IOC REDs 2023 limits body-composition assessment under 18 to medical purposes. An exception needs team
    consensus and guardian consent, and the work is done by a health and performance team trained in the methods
    (S19, OBSERVED).
  - AAP 2017 names who measures: an exercise physiologist, athletic trainer, registered dietitian nutritionist or
    sports medicine physician. It sets healthy loss at no more than 1 lb a week for growing athletes, and
    prefers losing weight in the off-season (S12, OBSERVED).

**Item 2 (averages, targets, warnings).**
- The OPC turns the 1.5% rate into a date for each wrestler, and eligibility follows the date (S9, OBSERVED).
- NCAA: a loss of 1-2% of body weight in a day, or over consecutive days, means returning to normal hydration
  before practice (S10, OBSERVED).
- AASM states its ranges as sleep "on a regular basis" (S1, OBSERVED), not per night.

**Item 3 (readiness and holds).**
- A systematic review found athletes' self-reports track training load better than blood, heart-rate and
  performance markers (S21, OBSERVED).
- The IOC load consensus recommends monitoring with questionnaires, and coaches scheduling recovery including sleep
  and nutrition (S22, OBSERVED).
- Neither gives a numeric readiness cut-off (OBSERVED absent in those two). In these programs the decision to hold
  is staff's (S10, OBSERVED).

**Item 4 (sleep target).**
- AASM pediatric ranges, endorsed by the AAP, and the AASM/SRS adult floor (S1 to S3, OBSERVED).
- The IOC load consensus recommends sleep hygiene and strategic napping (S22, OBSERVED).

**Item 5 (supplement dose).**
- The IOC gives dose protocols and advises expert help before use (S14, OBSERVED).
- NSF Certified for Sport and Informed Sport certify products and batches and offer a lot or batch search (S23, S24,
  OBSERVED). NSF names MLB, NHL and CFL as leagues that recognize it.
- NCAA wrestlers should talk through any supplement use with their athletics health staff (paraphrased) (S10, OBSERVED); NATA
  says check with the athletic trainer (S7, OBSERVED).
- USA Boxing follows USADA's rules (S13 Rule 6.1, OBSERVED).
- No source read enforces a dose. Programs enforce testing (anti-doping) and the advice to ask a professional.

**What this means for the app (INFERRED).** Real programs enforce weight rules through eligibility, independent
assessors and a calculator, and the athlete's own coach is kept out of the measuring. The app has no assessor or
eligibility role in boxing (USA Boxing enforces only the scale), so the plan keeps every comparison as a warning
with a source and a coach's override, and records a minimum weight only when an outside assessor produced it.

## 9. Cross-validation

Paths below are in the App Overwatch records folder (`PPBF-overwatch`), not in this repo.

**Research inputs.**
- ChatGPT, through review lane A: `reviews/third-party/NUTRI-2-CHATGPT-RESEARCH-2026-12-19.md` and
  `reviews/third-party/NUTRI-2-CHATGPT-DESIGN-RISKS-2026-12-19.md`.
- Independent Sonnet and Haiku runs on the Overwatch account: `reviews/nutri-2/RESEARCH-sonnet-2026-12-19.md` and
  `reviews/nutri-2/RESEARCH-haiku-2026-12-19.md`.
- This plan's own reading (section 1).
- Claude Science and neeko@ chats were not used: neeko@ was signed out in the browser pane, and Claude's sites cannot
  be typed into. Jason, 2026-12-19: "Use this account if you dont have access to other neeko @" (REPORTED by App
  Overwatch).

All third-party research files are leads only. A number enters this plan only from a source opened at first hand
(section 1).

**Opened verbatim by App Overwatch** (`reviews/nutri-2/CROSSCHECK-2026-12-19.md`):
- X1: IOC REDs consensus 2023, body composition under 18 (S19).
- X2: ACSM expert consensus 2021, minors (S5).
- X3: AAP 2017 (S12).

**Opened by the review lanes** (as they reported them):
- Lane A (`reviews/third-party/ROUND-77-2026-12-19.md`): NATA; IOC supplements; AASM/SRS adult; USA Boxing 2026; the
  LR-160 dosing cells; AIS caffeine.
- Lane B (`reviews/lane-b/B-ROUND-23-2026-12-18.md` and earlier rounds): AASM pediatric and adult; ACSM minors; NATA;
  IOC supplement numbers; AIS caffeine.

**Where all research runs agree.** No source gives a validated readiness formula, an automatic hold from nutrition
or sleep, a youth supplement dose, or a boxing season-long descent rule. So those are coach-set, or "ask the coach".

**Disagreements, and how this plan resolves them.**
- Female minimum body fat: 12%, 14% or 19%. The plan uses 19% as a floor, not a goal, and shows the others beside it
  (section 2.1).
- Hydration test cut-off: urine specific gravity 1.020 or 1.025. The plan uses the strictest composite, labelled
  PROPOSED (section 2.1).
- Weekly loss: 1.5% of body weight or 1 lb. The plan uses the lower of the two, labelled transferred (section 2.1).
