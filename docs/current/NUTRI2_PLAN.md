# NUTRI-2 plan: calories and macros, targets and warnings, readiness and hold inputs, a sleep target, and the Long Road dose as a rule

**DRAFT: pending cross-validation.** Independent research from other sessions is still coming in (section 9).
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
  hours, mood)". B does not name parents, so none of this changes.
- `NUTRI1_PLAN.md` section 4.5 and the 11a/11b parent rulings; the "who can see this" lines in
  `src/shared/recoverySeenByLines.ts` must stay true (section 3).
- Holds warn and do not block, a medical reason included (OD-2026-10-06-024 ruling 1, `:12287`; OD-2026-11-29-001,
  `:3445`).
- Minors' limits are coach-set data, and "no limit set: ask the coach" is the answer when one is missing
  (OD-2026-10-06-024 ruling 2; `src/server/pilot/athleteMinorLimits.ts:9-46`: heat minutes, weight-cut % of body
  weight, supervision words).
- Body mass: everyone may log it; a youth's body mass and its flag reach the coaches and linked parents; the flag is
  a change of more than 5% in 7 days, "a prompt to talk to the athlete, not a diagnosis" (OD-2026-10-04-006,
  `:14072`; `athleteBodyMass.ts:29-34`; parent route `app/api/pilot/parent/body-mass/route.ts:18-36`).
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
| S2 | Same ranges; "Insufficient sleep also increases the risk of accidents, injuries ..." (864 articles reviewed) | AASM methodology paper, J Clin Sleep Med 2016;12(11):1549-1561, PMID 27707447, https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=27707447&rettype=abstract&retmode=text | OBSERVED (abstract) |
| S3 | Adults "should sleep 7 or more hours per night on a regular basis"; covers adults aged 18 to 60; more than 9 h "may be appropriate for young adults" | AASM/SRS joint consensus, J Clin Sleep Med 2015;11(6):591-592, https://pmc.ncbi.nlm.nih.gov/articles/PMC4442216/ | OBSERVED |
| S4 | Long Road sleep prescription: "8–10 hours per night during heavy training"; "Tracking ... Treat a downward trend as seriously as a strength decline" | The Long Road LR-163, `seed_training_tracks.csv:15` | OBSERVED (repo; Long Road text, untiered) |
| S5 | "Strategies should discourage any weight making among the minors and the youngest of participants" (Table 6); acute loss "2% to 3% BM reduction ... likely to have few disadvantages"; ">3% BM reduction ... may have substantial negative implications"; prohibited-method rules (IV rehydration, plastic suits, sauna, laxatives, emetics, diuretics) listed as one program option | ACSM Expert Consensus Statement on Weight Loss in Weight-Category Sports, Curr Sports Med Rep 2021, doi 10.1249/JSR.0000000000000831 (accepted version), https://researchonline.ljmu.ac.uk/id/eprint/17789/1/ACSM%20Consensus%20Statement%20Weight%20Making.pdf | OBSERVED |
| S6 | Position points: off-camp weight 12-15% above class (point 3; the body text calls the walk-around figure anecdotal); energy by "indirect calorimetry or validated equations such as Mifflin St. Jeor or Cunningham" (point 5); minimums "carbohydrates 3.0–4.0 g/kg, protein 1.2–2.0 g/kg, and fat 0.5 to 1.0 g/kg/day" (point 6); "6.7% at 72 h, 5.7% at 48 h, and 4.4% at 24 h" (point 7); sauna, hot water, wraps "with appropriate supervision (optimally ~2–4% of body mass within 24 h of weigh-in)" (point 10); "0.5–1 kg of body mass each week" and "do not drop below the athlete's RMR" (s5.2.1, 5.2.5); protein "1.6–2.2 g/kg/d" (s5.2.5); "1.5 L of fluid per kg weight loss" (s5.2.4). No adolescent or youth content (grep of the full text) | ISSN position stand, nutrition and weight cut strategies for combat sports, J Int Soc Sports Nutr 2025;22(1):2467909, https://pmc.ncbi.nlm.nih.gov/articles/PMC11894756/ | OBSERVED |
| S7 | "should not exceed 1.5% of body weight loss per week"; lowest body-fat reference adults 5% M / 12% F, adolescents 7% M / 14% F; urine specific gravity minimum, retest "no sooner than 24 hours"; care team "AT, licensed mental health care provider, physician, and registered dietitian"; supplements only after "checking with the AT" | NATA position statement, safe weight loss and maintenance, J Athl Train 2011;46(3):322-336, https://pmc.ncbi.nlm.nih.gov/articles/PMC3419563/ | OBSERVED |
| S8 | NFHS Rule 1-5 as reproduced for 2026-27: minimum body fat 7% males, 19% females, below that a signed MD or DO release, which cannot allow a class below the initial assessment; urine specific gravity not greater than 1.025 immediately before the body-fat test, 24-hour wait after a fail; "an average weight loss of 1.5 percent a week"; one appeal by Bod Pod or hydrostatic weighing that supersedes; NWCA Optimal Performance Calculator; trained assessors; "a nutritional component developed at the local level" | PIAA 2026-27 Wrestling Weight Control Program Manual, https://www.piaa.org/assets/web/documents/2026-27%20Weight%20Control%20Manual.pdf (NFHS Rule Overview; Rule 1-5 Articles 1-2; the AME certification and appeal steps; assessor rules) | OBSERVED (wrestling; transferred to boxing as an analogy) |
| S9 | 2025-26: minimum 7% male / 12% female; "average weight loss not to exceed 1.5%"; not allowed at minimum weight until the OPC plan date; specific gravity not greater than 1.025, 48-hour retest; "Coaches are not permitted to be Certified Weight Management Assessors"; one appeal per wrestler per season | MSHSAA Wrestling Weight Management Program 2025-2026, https://www.mshsaa.org/resources/activities/wrestling/weight%20management%20program%20manual.pdf | OBSERVED (a different state and season from S8; shows the female minimum differs by program) |
| S10 | NCAA 2024-25: lowest allowable weight at 5% body fat; LAW2 "1.5 percent of body weight lost per week", formula `BW - (.015/7) * days * BW`; witnessed urine sample, specific gravity above 1.020 returns "not earlier than 24 hours"; gold-standard re-analysis is "the final determination"; "Wrestlers with a body weight loss of 1-2 percent within a given day ... should return to normal hydration status before returning to practice"; "discuss all supplement use with their athletics healthcare staff" | NCAA Wrestling Weight Management Program packet 2024-25, https://ncaaorg.s3.amazonaws.com/championships/sports/wrestling/rules/2024-25PRMWR_WeightManagementProgramPacket.pdf | OBSERVED (adult college wrestling) |
| S11 | "Rate of weight loss may not exceed 1.5% of body weight/week"; "minimum of 7% body fat for high school males and 12% body fat for high school females"; "In1998, the NFHS disallowed any means of achieving rapid weight loss" (page last updated 12/6/2013) | AAP, HealthyChildren.org, Cutting Weight: A Major Problem in Wrestling, https://www.healthychildren.org/English/healthy-living/sports/Pages/Cutting-Weight-A-Major-Problem-in-Wrestling.aspx | OBSERVED (AAP parent site, dated) |
| S12 | AAP clinical report on weight control in young athletes: describes unhealthy methods, policies, healthy strategies | AAP, Pediatrics 2017;140(3):e20171871, PMID 28827381, https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=28827381&rettype=abstract&retmode=text (full text https://publications.aap.org/pediatrics/article/140/3/e20171871/38275 refused 403) | OBSERVED (abstract only; its numbers UNVERIFIED) |
| S13 | USA Boxing 2026: Rule 11.1(2) "All boxers must weigh in on the day they box"; (3) "zero tolerance for any overweight"; (4) disqualified if over; (5) at least 3 hours from the end of the weigh-in to the first bout; 11.2 regional and club events set their own daily weigh-in; Rule 6.1 conforms to USADA; age groups Rule 7.1 (Junior 15-16, Youth 17-18, Prep 8-14). Searched the text for "dehydrat", "weight loss", "sauna", "diuretic": none | USA Boxing National Rule Book, effective 1 Jan 2026, https://assets.contentstack.io/v3/assets/blteb7d012fc7ebef7f/blt5ff28f6e78e9624d/695ed2d8b45570d8a64b74b9/USA_Boxing_Rule_Book_Revisions_-_1.1.2026.pdf (linked from https://www.usaboxing.org/usa-boxing-rulebook) | OBSERVED |
| S14 | Doses: caffeine "3–6 mg/kg"; creatine loading "~20 g/day ... for 5–7 days", maintenance "3–5 g/day"; nitrate "5–9 mmol (310–560 mg)" 2-3 h before; bicarbonate "0.2–0.4 g/kg BM, consumed 60–150 min prior"; beta-alanine "~65 mg/kg BM ... split-dose" for 10-12 weeks; supplements "appropriate to the athlete's age and maturation"; "expert professional opinion and assistance is strongly advised" | IOC consensus, dietary supplements and the high-performance athlete, Br J Sports Med 2018;52(7):439-455, https://pmc.ncbi.nlm.nih.gov/articles/PMC5867441/ | OBSERVED |
| S15 | Creatine in "children and adolescent athletes is acceptable" with "proper precautions and supervision", only for younger athletes who are in serious supervised training, eat a well-balanced diet, know appropriate use and "do not exceed recommended dosages" | ISSN position stand, creatine, J Int Soc Sports Nutr 2017;14:18, https://pmc.ncbi.nlm.nih.gov/articles/PMC5469049/ | OBSERVED |
| S16 | Concerns with legal performance-enhancing substances in youth: "high rates of product contamination, correlation with future use of anabolic androgenic steroids"; for most young athletes no significant gains beyond puberty and training | AAP clinical report, Use of Performance-Enhancing Substances, Pediatrics 2016;138(1):e20161300, PMID 27354458, https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=27354458&rettype=abstract&retmode=text | OBSERVED (abstract only) |
| S17 | Protein "1.4–2.0 g protein/kg body weight/day" for most exercising individuals; 2.3-3.1 g/kg/d may be needed in hypocaloric periods (resistance-trained) | ISSN position stand, protein and exercise, J Int Soc Sports Nutr 2017;14:20, https://pmc.ncbi.nlm.nih.gov/articles/PMC5477153/ | OBSERVED |
| S18 | "Athletes should be referred to a registered dietitian/nutritionist for a personalized nutrition plan"; the CSSD credential | AND/DC/ACSM joint position, Nutrition and Athletic Performance, Med Sci Sports Exerc 2016;48(3):543-568, PMID 26891166, https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=26891166&rettype=abstract&retmode=text (full text https://www.jandonline.org/article/S2212-2672(15)01802-X/fulltext refused 403) | OBSERVED (abstract only; its g/kg and energy-availability numbers UNVERIFIED, not used) |
| S19 | REDs: syndrome from low energy availability; a "REDs Clinical Assessment Tool-Version 2 is introduced to facilitate the detection and clinical diagnosis of REDs" | IOC consensus on REDs, Br J Sports Med 2023;57(17):1073-1097, PMID 37752011, https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=37752011&rettype=abstract&retmode=text (https://bjsm.bmj.com/content/57/17/1073 refused 403) | OBSERVED (abstract only; thresholds UNVERIFIED, not used) |
| S20 | 17 elite male boxers: usual intake 33 ± 8 kcal/kg, 3.7 ± 1.1 g/kg carbohydrate, 1.5 ± 0.4 g/kg protein; in the pre-competition week of the weight-loss group 18 ± 7 kcal/kg | J Sports Sci 2015;33(5):437-448, PMID 25259507, https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=25259507&rettype=abstract&retmode=text | OBSERVED (abstract; descriptive, not a target) |
| S21 | "Subjective measures reflected acute and chronic training loads with superior sensitivity and consistency than objective measures" | Systematic review, Br J Sports Med 2016, PMC4789708, https://pmc.ncbi.nlm.nih.gov/articles/PMC4789708/ | OBSERVED |
| S22 | Monitoring with questionnaires; sleep hygiene and napping; coaches schedule recovery "including nutrition and hydration, sleep and rest" | IOC consensus on load in sport, Part 2, Br J Sports Med 2016, PMC5013087, https://pmc.ncbi.nlm.nih.gov/articles/PMC5013087/ | OBSERVED |
| S23 | NSF Certified for Sport: product search by name or lot number, and an app; "the only independent third-party certification program recognized by Major League Baseball, the National Hockey League, and the Canadian Football League" | https://www.nsfsport.com/ | OBSERVED |
| S24 | Informed Sport: "we test every single sports supplements batch for banned substances before being released to market"; search by brand, name or batch number | https://sport.wetestyoutrust.com/ | OBSERVED |
| S25 | Long Road LR-154 ("If body mass is falling unintentionally by more than ~1% per week, something is wrong"), LR-157 (each kg lost about 1 litre; "Replace with 1.25–1.5 litres containing sodium"), LR-160 (the supplement table and its doses), LR-162 (disordered eating) | `seed_training_tracks.csv:12` | OBSERVED (repo; Long Road text, untiered unless the evidence pass labelled it) |
| S26 | ChatGPT research file (leads only; I used a number only where I opened its primary source above: S2, S8, S20) | `Documents\PPBF-overwatch\reviews\third-party\NUTRI-2-CHATGPT-RESEARCH-2026-12-19.md` (local, not in the repo) | REPORTED |

Not found or not read (UNVERIFIED, not used): the NFHS Wrestling Rules book itself (I read it only as PIAA
reproduces it, S8); a USA Boxing weight-loss, hydration-test or minimum-weight rule (none in S13's text); any youth
calorie or macro target (none in S6, S7, S14, S17; S12 and S18 abstracts only); any validated readiness cut-off
(none in S21 or S22).

Where the sources disagree, the plan shows both and does not pick silently (RULES s3):

- Girls' minimum body fat: 19% (NFHS as reproduced by PIAA 2026-27, S8), 12% (MSHSAA 2025-26, S9; AAP 2013 page,
  S11), 14% lowest adolescent reference (NATA 2011, S7).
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
  rulings). The only open question about blocking is the dose rule (Question 1).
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

**Method, under 18 (age-tuned).**
- Amounts: the descent ceiling defaults to 1.5% of body weight a week on average (NFHS Rule 1-5 as PIAA reproduces
  it for 2026-27, S8; same number in S9, S10, S11, and in NATA for everyone, S7). Wrestling rules, applied to boxing
  as the nearest governing-body analogy; labelled so.
- Acute phase: the plan builder allows it only up to the minor's coach-set `weight_cut_max_percent_body_weight`.
  If none is set, the coach's builder shows "No weight-cut limit set: ask the coach" and lays out no acute-phase
  numbers (the minors-limit rule, not a dropped step). The athlete's and parent's view then reads "No fight-week
  cut in this plan: ask your coach".
- Sauna or hot-water steps in a minor's plan are capped in the builder by the coach-set
  `heat_exposure_minutes_per_session`; missing means "ask the coach" on the coach's screen.
- Supervision: the builder shows the minor's coach-set `supervision` words beside every fight-week step, and the
  coach writes who supervises into the step. Missing means "ask the coach". Athlete and parent screens show the
  coach's step, not the limit row (section 0, `athleteMinorLimits.ts:44-46`).
- Shown beside the plan: the ACSM minors line (S5 Table 6; D-PN18), the NFHS lines (S8), and the USA Boxing day-of
  weigh-in rule (S13), as OD-2026-11-16-004 does for the sheets. Never a block.
- Macro targets for a minor are coach-set. No source read gives youth g/kg numbers (S6 has no youth content; S12 and
  S18 abstracts only), so the adult ISSN values are shown as information and are not a minor's default.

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

**Labels.** Per athlete per day, on the coach floor: "Ready" only when every input the coach has turned on has data
and is inside its band; "Check first: <input>" when one is outside; "Not enough data" when one is missing. Unknown
is never shown as clear, as the readiness board already requires (`readinessBoard.ts:31-36`). The staff-entered
GREEN/YELLOW/RED bands of `pilot.readiness` are unchanged and stay separate.

**Set, shown, overridden, audited.** Gym defaults and per-athlete overrides in one append-only settings table
(section 4); a coach or org admin sets them with a reason; each alert carries the value, the band, the band's
source key and who set it; acknowledge and override are append-only actions with a reason; all audited.

### 2.3 Nutrition and recovery data feeding readiness, training holds and limits

**Readiness.** The inputs of 2.2 (sleep, fatigue, soreness, energy scale, session quality, body-mass rate, intake
against targets, an active acute-cut window, open dose warnings) appear on the coach readiness board as "recovery
inputs", beside, not blended into, the staff readiness score. Bands for fatigue, soreness, the energy scale and
session quality come only from a coach (no source read gives one; S21 and S22 give none). Sleep and body-mass
bands come from 2.6.

**Holds.** A coach may mark a rule as "drafts a hold". When that rule fires, the alert offers "Place a hold", which
opens the existing hold form prefilled with the alert's facts in the reason text. The coach chooses scope and
places it through the existing path, which files its escalation in the same transaction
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

**Defaults by age (from the date of birth; no date of birth counts as a minor, OD-2026-10-04-010):**
- 13-17: 8-10 h. AASM, endorsed by the AAP (S1, S2), and the Long Road (S4) agree.
- 18-60: 8-10 h, the Long Road's training prescription. The owner kept it as the starting default (D-PK74-4's last
  clause, which B does not reverse); AASM/SRS's "7 or more" (S3) is shown beside it as the health floor.
- Over 60: 8-10 h (Long Road). AASM/SRS covers 18 to 60 only (S3); the gap is stated.
- 8-12: Question 2 (Long Road 8-10 h vs AASM 9-12 h).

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
  its weigh-in date shown. This lifts `NUTRI1_PLAN.md:341-343`.
- It compares the entered amount and timing with the range. Outside it: a warning to the athlete and an alert to
  coaches. What happens to the save is Question 1.
- Where IOC 2018 (S14) gives a different range, it is shown beside the Long Road number, labelled. The rule uses the
  Long Road number, because the owner's word was "Long Road dose".
- Rows with no number ("Per blood results", "To meet daily protein targets", "—") have no rule; their text shows as
  now.

**Minors.** Same Long Road numbers: no source read gives a youth dose. Per-kg doses scale with the youth's body mass.
Beside the dose for everyone who sees it: the ISSN youth creatine conditions (S15), the AAP concerns (S16) and the
IOC's "age and maturation" line (S14). On the coach's alert: the minor's coach-set supervision words, or "No
supervision set: ask the coach". The pending youth line
from `NUTRI1_PLAN.md:358-368` still shows once approved.

**Override.** A coach may set a per-athlete dose range for one Long Road row, with a reason, audited (RULES s1).

**Real-life companion.** The entry form names certified-batch programs and their batch search (S23, S24), as the
Long Road's own anti-doping steps already do (`seed_training_tracks.csv:12`, LR-160 2.7.1). This is information; no
outside lookup is made (unchanged from `NUTRI1_PLAN.md:512-517`).

### 2.6 Values the app uses (pinned in one module, each with its source key)

| Key (PROPOSED) | Value | Applies to | Source | Default or coach-set |
|---|---|---|---|---|
| `SLEEP_13_17` | 8-10 h/24 h | 13-17 | S1, S2, S4 | default |
| `SLEEP_8_12` | per Question 2 | 8-12 | S1 vs S4 | default once ruled |
| `SLEEP_ADULT` | 8-10 h (floor shown: 7 h) | 18+ | S4 (S3 beside) | default |
| `DESCENT_CEILING` | 1.5% body weight/week, average | all | S7, S8, S10 | default |
| `DESCENT_ADULT_RANGE` | 0.5-1 kg/week | 18+ | S6 | information |
| `UNPLANNED_LOSS` | ~1%/week | all | S25 (LR-154) | default |
| `BODY_MASS_FLAG` | >5% in 7 days | all | OD-2026-10-04-006 | unchanged |
| `ACUTE_LOSS` | ACSM 2-3% / >3%; ISSN ~2-4% in 24 h; 4.4-6.7% over 24-72 h | 18+ | S5, S6 | information beside the coach's entry |
| `ACUTE_LOSS_MINOR` | the minor's coach-set % | under 18 | OD-2026-10-06-024 | coach-set; missing: ask |
| `MACRO_FLOOR_ADULT` | CHO 3-4, protein 1.2-2.0, fat 0.5-1.0 g/kg/day | 18+ in descent | S6 point 6 | information; target coach-set |
| `PROTEIN_GENERAL` | 1.4-2.0 g/kg/day | 18+ | S17 | information |
| `ENERGY` | none | all | S6 names the method; no number | coach-set |
| `LR160_*` | the LR-160 Dosing cell per row | all | S25, IOC beside (S14) | rule (Question 1) |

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
| Numeric intake, targets, meal plan | read, log | read, set targets and plan, correct | read, set targets | read (the food-log readers of ruling 1) | none | none |
| Dose amounts and dose check | read, log | read, override range | read | read (supplement readers of ruling 1) | none | none |
| Weight-cut plan | read | read, build | read, build | read only (the youth body-mass pattern, OD-2026-10-04-006) | none | none |
| Nutrition and body-mass alerts | own | all, acknowledge or override | all, acknowledge or override | the youth's, read only | none | none |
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
(`NUTRI1_PR6_10_PLAN.md` section 2). Each has `organization_id` and `athlete_id` with a composite key to
`pilot.athletes` and `on delete cascade` (body-mass and medical class, OD-2026-10-06-023 ruling 5). Each is
append-only: newest row in force, history kept. Bounds are typing-slip bounds (the body-mass precedent,
`athleteBodyMass.ts:49-52`), PROPOSED, not policy.

| # | Slug (PROPOSED) | Tables and columns |
|---|---|---|
| M1 | `athlete-nutrition-targets` | `pilot.athlete_nutrition_targets` (`kind` in energy_kcal_day, protein_g_kg_day, carbohydrate_g_kg_day, fat_g_kg_day, fluid_ml_day; `value_min`, `value_max` numeric null; `method` coach_entered or equation_helper; `source_key`; `reason`; set_by, set_role, set_at); `pilot.athlete_meal_plans` (text, starts_on, ends_on, set_by, set_at); `pilot.athlete_sleep_targets` (min_hours, max_hours numeric(3,1), source_key, reason, set_by, set_at) |
| M2 | `nutrition-recovery-rules` | `pilot.nutrition_recovery_rule_settings` (athlete_id null for the gym default; `rule_key`; `enabled`; `threshold` numeric null; `min_days` int null; `drafts_hold` boolean; `source_key`; reason; set_by, set_at) |
| M3 | `athlete-intake-amounts` | `pilot.athlete_intake_amounts` (`logged_on`; energy_kcal int, protein_g, carbohydrate_g, fat_g numeric(6,1), fluid_ml int, all null; the 6b chain shape: one root per day, one successor, same athlete and day) |
| M4 | `athlete-supplement-doses` | `pilot.athlete_supplement_dose_amounts` (`use_id` with a composite key to `athlete_supplement_uses (organization_id, athlete_id, use_id)`; amount numeric(9,3); unit in g, mg, mmol, g_per_kg, mg_per_kg; per in dose, day; the chain shape) |
| M5 | `athlete-weight-cut-plans` | `pilot.athlete_weight_cut_plans` (weigh_in_at, start_on, start_weight_kg, target_weight_kg, descent_ceiling_pct_week, acute_loss_pct null, acute_window_hours null, minimum_weight_kg null, minimum_weight_source text null, status in draft, active, ended, cancelled; supersedes_plan_id; set_by, set_at) |
| M6 | `nutrition-recovery-alerts` | `pilot.nutrition_recovery_alerts` (rule_key, observed_value, threshold_value, unit, window_start, window_end, source_key, setting_id null, raised_at; unique (organization_id, athlete_id, rule_key, window_end)); `pilot.nutrition_recovery_alert_actions` (action in acknowledged, overridden, hold_placed; reason; hold_id null; acted_by, acted_at) |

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
| `GET/POST /api/pilot/coach/athlete-sleep-target` | coach, org admin | read or set a per-athlete band |
| `GET/POST /api/pilot/coach/nutrition-recovery-rules` | coach, org admin | gym defaults and per-athlete settings |
| `GET/POST /api/pilot/athlete/intake-amounts` | athlete, own | log and correct a day's numbers |
| `GET/POST /api/pilot/athlete/supplement-doses` | athlete, own | a numeric dose for one of their own entries; returns the dose check |
| `GET /api/pilot/athlete/nutrition-plan` | athlete, own | targets, meal plan, sleep target, weight-cut plan, own alerts |
| `GET/POST /api/pilot/coach/athlete-weight-cut-plan` | coach, org admin | build, change, end; a minor's limits read from `athleteMinorLimits` |
| `GET/POST /api/pilot/coach/nutrition-recovery-alerts` | coach, org admin | list; acknowledge or override with a reason; "Place a hold" goes to the existing hold route |
| `GET /api/pilot/coach/readiness-board` (existing) | as now | adds `recovery_inputs` per athlete (labels and the inputs outside their bands) |
| `GET /api/pilot/parent/athlete-supplements` (NUTRI-1 PR 10) | linked parent, youth | adds intake numbers, dose amounts and checks, and the youth's nutrition and body-mass alerts |
| `GET /api/pilot/parent/athlete-weight-cut-plan` | linked parent, youth | read only; an adult child gets null |

The athletes' and the coaches' log routes from #2861 and PR 8 are reused unchanged. The new readers sit beside them.

### 4.3 Server modules

- `src/shared/nutritionRecoverySources.ts`: the values of 2.6, each with its source key and label. Pure. Pinned by a
  test that quotes each source's number.
- `src/server/pilot/nutritionRecoveryRules.ts`: the only new reader of check-in answers. Its one check-in reader
  selects exactly `sleep_hours`, `sleep_opportunity_hours`, `fatigue`, `soreness`, `energy`. It reads intake amounts,
  dose amounts, `long_road_pick`, body mass (through `athleteBodyMass`), the plan, minors' limits and settings. It
  writes alerts. It runs after each input save for that athlete (after the save commits; a failed run never fails
  the athlete's save), and again when a coach opens the alert list.
- `src/server/pilot/longRoadDoseRule.ts`: parses the LR-160 Dosing cells into ranges (by unit, per day or per dose),
  pinned by a test against the seed text. It reads through the PR 9a information route's module, not the library
  directly.
- `src/server/pilot/weightCutPlans.ts`: builds the plan line and the fight-week steps.

### 4.4 Screens

- **Athlete Food and supplements card (NUTRI-1 PR 9a)**: optional number boxes under each day's words; targets
  beside them; the dose box gets a number and unit beside the words, with the check result and the Long Road
  source; the "corrected by your coach" label (2.7); the PROPOSED lines (section 3).
- **Athlete check-in**: the sleep target and the 7-day comparison under the sleep box.
- **Athlete plan view**: the weight-cut plan line against logged body mass; the coach's fight-week steps (never the
  limit rows, section 0); the ACSM minors, NFHS and USA Boxing lines for a youth.
- **Coach**: per-athlete targets and meal plan; the plan builder; an alert queue with acknowledge, override and
  "Place a hold"; rule settings; recovery inputs on the readiness board.
- **Parent Hub (youth)**: numbers and dose checks on the PR 10 card; the plan, read only.
- Red stays for medical stops only (`CLOUD_LANE_RULES.md`); an alert outside its band is amber, PROPOSED.

## 5. Build PRs (each about 400 changed lines or fewer outside tests; all HIGH unless marked)

Before NUTRI-2: #2860, #2861 and PR 8 (#2863) merge as designed. NUTRI-1 PR 9 and PR 10 resume as planned, with the
section 2.7 reader change in PR 9a. Their dose words come from one constant, so PR N2-11 can switch "Long Road dose
(information)" to the rule wording without rebuilding the card.

| PR | Contents | Risk | Guard tests that change, and the new assertion |
|---|---|---|---|
| N2-0 | Records: an OWNER_DECISIONS entry for the "B" ruling (Overwatch, quoting the owner); index regenerated | LOW (docs; one checker for the quotes) | none |
| N2-1 | M1 + runner + registrations + no-reader guard | HIGH (migration, minors' data) | new `nutritionTargetsNoReaderYet.test.ts`: only the migration, runner, suite and registry name the three tables |
| N2-2 | M2 + M6 | HIGH (migration) | new no-reader guard for the settings and alert tables |
| N2-3 | M3 + M4 | HIGH (migration, minors' data) | new no-reader guard; `athleteNutritionSupplements.pg.test.ts:254-262` and #2860's twin UNCHANGED (asserted: still no numeric column on 6a/6b) |
| N2-4 | M5 | HIGH (migration, minors' data) | new no-reader guard |
| N2-5 | `nutritionRecoverySources.ts` + `longRoadDoseRule.ts` (pure) + tests pinning each value to its source text | HIGH (safety numbers) | new `nutritionRecoverySources.test.ts`: every value has a source key in section 1's list; the LR-160 parse equals the seed text's Dosing cells |
| N2-6 | Coach targets, sleep-target and rule-settings module and routes; audit; role matrix | HIGH (permissions, minors' data) | N2-1 and N2-2 guards widen to name the module and its routes; `privacyTiers` notes name the gate |
| N2-7 | Athlete intake-amount and dose-amount routes (own); the dose check | HIGH (minors' data) | N2-3 guard widens; `athleteNutritionLogs.test.ts` "imports no library, dose ... reads no Long Road table" (#2861, line 120) UNCHANGED for `athleteNutritionLogs.ts` (asserted: the new routes do not touch that module) |
| N2-8 | `nutritionRecoveryRules.ts`; alert list, acknowledge and override routes | HIGH (safety, minors' data) | `nutriRecoveryCheckInGuard.test.ts`: the rules module joins `MAY_NAME_SLEEP_OPPORTUNITY`, `MAY_READ_CHECK_IN_FATIGUE`, `MAY_IMPORT_CHECK_IN_MODULE` and `MAY_NAME_THE_TABLE` as one named exemption; new assertion that its one check-in reader selects exactly the five named columns and no `select *`; the `PROTECTED` set still forbids formula, SHADOW, board and parent code; MVP-09 still exactly five items (`:222-225`); wellness prompt still energy and soreness (`:227-229`); header text rewritten from "never judge" to "judged only in nutritionRecoveryRules.ts". `athleteNutritionLogsNoReaderYet.test.ts` adds the rules module (reads `long_road_pick` and dates only). `athleteSessionLogsNoReaderYet.test.ts` adds it (session quality only). `cycleTrackingAthleteOnly.test.ts` UNCHANGED (asserted: the rules module reads no cycle data). `privacyTiers.ts` notes at `:170`, `:189`, `:551-555`, `:568-572` rewritten to the truth |
| N2-9 | `weightCutPlans.ts` + coach routes + athlete read; the minor path through `athleteMinorLimits` | HIGH (safety, minors' data) | N2-4 guard widens; new assertion that a minor's plan with no coach-set weight-cut % returns no acute-phase numbers and "ask the coach" |
| N2-10 | Readiness board `recovery_inputs`; "Place a hold" prefill; sparring and contact warning in an acute window | HIGH (safety) | `nutriRecoveryCheckInGuard.test.ts`: the readiness board may import `nutritionRecoveryRules` (its labels), still only the ids-only reader from the check-in module (`:214-218`); `readinessBoard.test.ts`: staff-score bands unchanged, recovery inputs never change a staff band, missing data is never "Ready"; hold tests: no hold is placed without a coach's POST |
| N2-11 | Athlete screens: numbers on the PR 9a card, dose rule display, sleep target, plan view, the PROPOSED lines | HIGH (minors' screens: the owner's signed-in staging look, OD-2026-12-16-002) | the PR 9 test "per-kilogram text unchanged, nothing calculated" (`NUTRI1_PLAN.md:433`) becomes "per-kilogram dose calculated from the latest weigh-in, its date shown"; `recoverySeenByLines` tests add the new lines and their placement |
| N2-12 | Coach screens: targets, meal plan, plan builder, alert queue, rule settings, recovery inputs (split 12a/12b if over 400) | HIGH (minors' screens) | component tests: every alert shows value, band and source key; no condition names (a word-list test: dehydrated, REDs, eating disorder, overtrained) |
| N2-13 | Parent (youth): numbers and dose checks on the PR 10 card; plan read only; a floor constant `PARENT_NUTRI2_FROM`, the gym day after N2-11's release, failing closed while unset (the PR 10 and 11b pattern) | HIGH (minors' data, parents) | the 11b `NEVER_A_PARENT_FIELD` set (`nutriRecoveryCheckInGuard.test.ts` on #2862) UNCHANGED (asserted: no parent file names `readiness`, `sleep_hours` or `baseline`); role matrix: adult child null, unlinked parent 403 |
| N2-14 | Content and docs: an `owner_rules` entry on LR-160 and LR-163 and the W-PHYS-05-A and -06-A passages ("changed_by" the new OD, the owner's DOC-072 text kept verbatim); superseded notes on `NUTRI1_PLAN.md` sections 0, 4.3, 4.4, 7 and 8, and on the evidence row A5-057 | MEDIUM (library text users read; a seed reload by Overwatch) | `seed_training_tracks` tests for the owner_rules shape |

Release order (small batches, OD-2026-12-14-013; each migration in production before its reader): A = N2-1 to N2-4
(migrations only); B = N2-5 to N2-7; C = N2-8 to N2-10; D = N2-11 and N2-12 after the owner's signed-in staging
look; E = N2-13 in a later release than D; N2-0 any time; N2-14 with D. Model: Opus, builder plus two adversarial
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
- the adult sleep default (D-PK74-4's starting-default clause, which B does not reverse).

---

**QUESTION FOR Jason: when an athlete's entered dose is outside the Long Road dose, does the app warn or refuse?**

Official form. Under ruling "B" item 5 the Long Road dose becomes a rule. When an athlete's entered dose (from a
Long Road pick) is outside the Long Road range:
- **A (recommended): warn and alert.** The entry is saved. The athlete sees a warning, coaches get an alert, and a
  coach can acknowledge it or set a per-athlete range with a reason. Reason: your hold rulings are warn-only
  (OD-2026-10-06-024, OD-2026-11-29-001). And for 2 of the 5 numeric rows the IOC 2018 consensus range is wider than
  the Long Road's (bicarbonate 0.2-0.4 vs 0.2-0.3 g/kg; nitrate 5-9 vs 6-8 mmol), and beta-alanine is dosed by body
  weight there (section 1), so a refusal would turn away doses a primary source supports.
- **B: refuse to save** outside the range until a coach sets a per-athlete range with a reason.

Plain English. If a boxer types more creatine than the Long Road says, should the app let them save it and tell
them and the coach (A), or not let them save until a coach okays it (B)? A keeps the record true even when the
dose is off. B stops the entry, and the athlete may then not log what they actually took.

---

**QUESTION FOR Jason: for athletes 8 to 12, is the sleep target 9-12 hours or 8-10 hours?**

Official form. The Long Road's sleep prescription is 8-10 hours a night during heavy training (LR-163). The American
Academy of Sleep Medicine consensus, endorsed by the American Academy of Pediatrics, says children 6-12 should sleep
9-12 hours per 24 hours (section 1, S1, S2). For 13-17 both say 8-10, and adults keep the Long Road default.
- **A (recommended): 9-12 hours for 8-12.** Reason: it is the age-specific, AAP-endorsed number. The Long Road gives
  one number for every age, and its youth evidence is about adolescents aged 12-18 (mean 15), not children.
- **B: 8-10 hours for everyone (the Long Road).**

Either way a coach can change one athlete's target with a reason.

Plain English. For the youngest boxers, should the app aim for 9-12 hours of sleep, as the children's sleep doctors
say (A), or the 8-10 hours in The Long Road (B)?

## 7. Not done here

- No code, migration or test in this PR.
- No AI-drafted meal plans or AI nutrition advice: OD-2026-12-16-005 left it "Not ruled here". SHADOW is unchanged.
- No pre- and post-session weighing or fluid-replacement amounts (LR-157, S6 s5.2.4). A post-session weight would
  enter the same body-weight observations MVP-12's 5%-in-7-days flag reads (`athleteBodyMass.ts:15-19`), so it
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
  - The program "should also involve a nutritional component developed at the local level" (S8, OBSERVED).
- **Missouri 2025-26.** Same pattern, with 12% for girls and a 48-hour hydration retest. A wrestler cannot wrestle at
  the minimum weight before the OPC plan date. "Coaches are not permitted to be Certified Weight Management
  Assessors." One appeal per season (S9, OBSERVED).
- **USA Boxing 2026.** Weigh-in on the day of the bout, zero tolerance, disqualified if over, at least 3 hours
  before the first bout. No descent rate, hydration test or minimum weight in the rule book (S13, OBSERVED).
  Enforcement is the scale alone.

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
- NCAA wrestlers "should discuss all supplement use with their athletics healthcare staff" (S10, OBSERVED); NATA
  says check with the athletic trainer (S7, OBSERVED).
- USA Boxing follows USADA's rules (S13 Rule 6.1, OBSERVED).
- No source read enforces a dose. Programs enforce testing (anti-doping) and the advice to ask a professional.

**What this means for the app (INFERRED).** Real programs enforce weight rules through eligibility, independent
assessors and a calculator, and the athlete's own coach is kept out of the measuring. The app has no assessor or
eligibility role in boxing (USA Boxing enforces only the scale), so the plan keeps every comparison as a warning
with a source and a coach's override, and records a minimum weight only when an outside assessor produced it.

## 9. Cross-validation

(Left empty for App Overwatch to fill from the independent research of other sessions.)
