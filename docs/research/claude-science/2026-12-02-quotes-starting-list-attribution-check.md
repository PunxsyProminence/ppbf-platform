STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: Wording and attribution check of every borrowed quote in the 2026-10-03 quotes-library starting list
DATE: 2026-12-02
ASKED BY: Jason, via Backbone Overwatch 37

## 1. Answer
- I checked 41 rows: 3 JASON, 10 SUGGESTED, 15 VERIFIED and 13 from the "not listed" table. One row (Lewis/Holmes/Duran/Foreman) has no wording, so it could not be checked.
- Only 6 of the 15 "VERIFIED" boxing quotes hold up against a dated original: Louis, Tyson, three Ali lines, and Dempsey once "just" is removed. The other 9 rest on Wikiquote or quote sites.
- 8 of the 10 suggested sayings check out as proverbs or mottos. "Train hard, fight easy" is a loose translation of Suvorov; "Slow is smooth, smooth is fast" has no known source.
- "Embrace the suck" (US military slang, in print 2003) and "Hold fast" (King James Bible 1611; Langston Hughes 1932) are older than the gym, so don't show them as "- Jason" alone. Nothing earlier was found for "Be there first".

## 2. Recommendation
Options for Jason. Recommended first.
1. **(Recommended) Load only checked lines, with the corrected wording and speaker line from the table.** That means SUPPORTED and WORDING DIFFERS rows. Keep the 14 UNVERIFIED quotes credited to a named person off the screens until a library check. "Slow is smooth, smooth is fast" can go up as "saying (origin unknown)". Drop or re-credit the 2 MISATTRIBUTED. Credit "Float like a butterfly" to Ali and Bundini Brown together. Keep these off the kids' board: "No pain, no gain", Dempsey "gets up when he can't", the long Corbett passage, Frazier "undertaker" and Marciano "waltz".
2. Load everything and mark unchecked lines "attributed to". Downside (INFERRED): the gym TV would show a famous name as fact on 14 lines that may be wrong.
3. Proverbs, mottos and the gym's own sayings only; no boxing quotes. This matches the app's earlier "gym's own words only" stance, but loses the boxing lines that do check out.

**Backbone Overwatch 37 review, 2026-12-02 02:26 US Eastern (corrects an earlier review line of 01:42):** Q1 is put to Jason as card OW37-03. His approved list (D23 "Approve as gathered", OD-2026-10-08-009) shows these sayings as "Jason". No later answer settles the speaker line (OD-2026-11-28-007), and it is not a safety question. The earlier line said storing them under "the wall" meets option (a). It does not: "the wall" drops the name but shows no origin, and it is the label for the gym's own lines. The overall recommendation (load checked lines; keep UNVERIFIED named-person lines switched off until checked) still applies his "Approve as gathered": that list was approved as VERIFIED, and 9 of its 15 VERIFIED rows are not. App Overwatch applies it; Jason is told, not asked.

**Question for Jason (official form).** Q1: Speaker line for JASON sayings that have an earlier origin ("Embrace the suck", "Hold fast"). Options:
- (a) [RECOMMENDED] Show the origin with no personal name, e.g. "- US military saying" or "- old phrase".
- (b) "- Coach Jason", plus a small "older saying" tag.
- (c) No speaker line.

Plain English: you didn't coin these two, so (a) keeps the wall from looking like you did. The wording itself stays exactly as you gave it.

## 3. Findings

**Backbone Overwatch 37 spot-check, 2026-12-02 01:42 US Eastern:** Quote Investigator's Tyson page cites the AP story in the Oroville Mercury-Register, 19 Aug 1987, p. 1B. Barry Popik's "Embrace the suck" page cites Jim Dwyer, NYT, 26 Mar 2003. Both OBSERVED. The Library of Congress page for Dempsey 1926 returned HTTP 403 here and was not re-read. Not re-checked: the other rows' sources.

**How to read the verdicts.**
- SUPPORTED: wording and speaker found in a dated original (a "primary source": the first newspaper, book or interview), read here or quoted by Quote Investigator/Barry Popik research.
- WORDING DIFFERS: right speaker, but the original words differ from the list.
- MISATTRIBUTED: the evidence points to someone else.
- DISPUTED: sources disagree on who said it.
- UNVERIFIED: no primary source reached.
- JASON rows: their text is unchanged; only the origin is noted.

**Labels.** OBSERVED = I read the primary text here (Library of Congress newspaper scans, read through their OCR, i.e. machine-read page text). REPORTED = a research source quotes the primary and I did not see it. Wikiquote and quote sites count as weak secondary.

**Counts (all rows):** UNVERIFIED 15, SUPPORTED 15, WORDING DIFFERS 4, NOT CHANGED: earlier origin found 2, MISATTRIBUTED 2, NOT CHANGED: no earlier origin found 1, DISPUTED 1, NOT CHECKED 1.
By list status: VERIFIED → UNVERIFIED 9, SUPPORTED 5, WORDING DIFFERS 1; SUGGESTED → SUPPORTED 8, WORDING DIFFERS 1, UNVERIFIED 1; NOT LISTED → UNVERIFIED 5, MISATTRIBUTED 2, WORDING DIFFERS 2, SUPPORTED 2, DISPUTED 1, NOT CHECKED 1; JASON → NOT CHANGED: earlier origin found 2, NOT CHANGED: no earlier origin found 1.

**Key findings**
- F1 (OBSERVED): Six primary newspaper pages were read in Library of Congress scans. Louis "He can run but he can't hide" (Waterbury Democrat, 15 Jun 1946). Dempsey "Well, honey, I forgot to duck" (AP, 25 Sep 1926; Winslow Mail, 1 Oct 1926). Clay "I am the greatest" (Evening Star, 9 Mar and 15 Nov 1962). Corbett "Fight one more round" (as an anecdote, Montana Oil and Mining Journal, 7 Jul 1945). [LOC-WAT46, LOC-DOUG26, LOC-WIN26, LOC-ES62a, LOC-ES62b, LOC-MOMJ45]
- F2 (REPORTED): Quote Investigator confirms these with dated primaries: Tyson 1987, Ali "50/20" (1974/1975), and Ali "not courageous enough to take risks" (1977). It also shows "Impossible is nothing" is Adidas copy (2004) and "pebble in your shoe" was anonymous by 1916. [QI-TYS, QI-ALI50, QI-RISK, QI-IMP, QI-SAND]
- F3 (REPORTED): Barry Popik's dated citations support Ali "Suffer now..." (1978, without "Don't quit"), Ali "Champions aren't made in gyms" (The Greatest, 1975) and Ali's 1976 "rent I pay" (from a saying already printed in 1917). They also support the SEAL motto (1987) and "Embrace the suck" (2003 print). [POP-SUFFER, POP-WILL, POP-RENT, POP-SEAL, POP-SUCK]
- F4 (INFERRED): The starting list's "VERIFIED (via Wikiquote)" label overstated certainty. Nine of the 15 rows still have no primary source behind them.
- F5 (OBSERVED, app context): The mirror (newest commit 2026-11-30) now has a quotes library (`orgQuotes.ts`). Each quote stores `speaker` (up to 120 characters) and `source` (up to 500), and is switched off rather than deleted. `gymSayings.ts` now just points to the `gym-tv-timer` package, so the starting list's description of that file may be out of date. [APP]
- Redundancy: the registry CSV (1,193 claims, 2026-08-07) was read. A keyword search for quote and attribution terms gave 23 matches, all unrelated (e.g. A1-031, author surname "Corbett"; A3-015, the "Muhammad Ali" Boxing Revival Act). None of this work repeats the registry. [REG]

**Table: one row per quote**

| # | Listed text (list status) | Earliest wording found, where and when | Speaker | Verdict | Label | Wall wording and speaker line | Sources |
|---|---|---|---|---|---|---|---|
| J1 | Embrace the suck (JASON) | US military slang. In print 26 Mar 2003 (NYT, Iraq, a sergeant passing on 'military wisdom': "You've got to embrace the suck."); a 14 Sep 2000 Usenet post already calls it a motto; one memoir recalls a 2001 Afghanistan magazine article. | US military (no single coiner) | **NOT CHANGED: earlier origin found** | REPORTED | Text unchanged. Speaker line proposal: "Embrace the suck. (US military saying)". Not "- Jason" alone. | POP-SUCK |
| J2 | Be there first (JASON) | No evidence found of an earlier saying or motto with this wording. | Jason (as given) | **NOT CHANGED: no earlier origin found** | UNVERIFIED | Text unchanged. "- Jason" is not contradicted by anything found. | SEARCH-BTF |
| J3 | Hold fast (JASON) | 1611 King James Bible, 1 Thess 5:21: "Proue all things: hold fast that which is good." Langston Hughes, "Dreams" (1932): "Hold fast to dreams". | Bible (KJV); Langston Hughes (1932) | **NOT CHANGED: earlier origin found** | REPORTED | Text unchanged. Speaker line proposal: "Hold fast. (old phrase; gym saying)". Not "- Jason" alone. | W-KJV, QI-HOLD |
| S1 | Train hard, fight easy (SUGGESTED) | Russian sources give Suvorov's form as "Тяжело в ученье — легко в походе" (hard in training, easy on campaign). "Easy in battle" is called a later popular change. They disagree on whether it first appears in a 1794 order or Science of Victory (1795-96). | A. V. Suvorov (Russian general) | **WORDING DIFFERS** | REPORTED | "Train hard, fight easy." - after A. V. Suvorov, Russian general, 1790s (loose translation) | W-SUV-RU, W-SUV-WQ |
| S2 | Slow is smooth, smooth is fast (SUGGESTED) | No dated early citation found. Undated web sources credit US Navy SEALs or 'the military'. | Unknown | **UNVERIFIED** | UNVERIFIED | "Slow is smooth. Smooth is fast." - saying (origin unknown) | W-SLOW, SEARCH-SLOW |
| S3 | Semper fidelis (Always faithful) (SUGGESTED) | USMC official motto since 1883 (Commandant McCawley). The Marine Corps History Division says no record explains the choice. | US Marine Corps (motto) | **SUPPORTED** | REPORTED | "Semper Fidelis - Always Faithful" - motto of the U.S. Marine Corps | W-USMC |
| S4 | The only easy day was yesterday (SUGGESTED) | Parade (Arizona Daily Star, 16 Aug 1987): a big sign at the SEAL training base in Coronado reads "THE ONLY EASY DAY WAS YESTERDAY." | US Navy SEALs (motto) | **SUPPORTED** | REPORTED | "The only easy day was yesterday." - U.S. Navy SEAL motto | POP-SEAL |
| S5 | Per aspera ad astra (Through hardships to the stars) (SUGGESTED) | No single ancient author. Closest classical line: Seneca, Hercules Furens l. 437, "non est ad astra mollis e terris via". Later Latin motto. | Traditional Latin motto | **SUPPORTED** | REPORTED | "Per aspera ad astra - Through hardships to the stars" - Latin motto | W-ASTRA |
| S6 | Fall seven times, stand up eight (SUGGESTED) | Japanese proverb 七転び八起き (nana korobi ya oki). Earliest print disputed: c. 1680 (Yoshiwara hitotabane, per Nihon Kokugo Daijiten) vs a 1702 novel (NDL full-text search). English form in print by 1964. | Japanese proverb | **SUPPORTED** | REPORTED | "Fall seven times, stand up eight." - Japanese proverb | W-NANA |
| S7 | Fortune favors the bold (SUGGESTED) | Latin proverb: Terence, Phormio l. 203, "fortes fortuna adiuvat" (dated 161 BC by one source, 151 BC by others); Virgil, Aeneid 10.284, "audentis Fortuna iuvat"; Ennius fragment cited as a precursor. | Latin proverb (Terence; Virgil) | **SUPPORTED** | REPORTED | "Fortune favors the bold." - Latin proverb | W-FORT |
| S8 | No pain, no gain (SUGGESTED) | Breton 1577: "They must take pain that look for any gain". Herrick, Hesperides, poem "No Paines, no Gaines" (1648 per one source; '1650 edition' per others). Fitness catchphrase from Jane Fonda's 1980s videos. | English proverb | **SUPPORTED** | REPORTED | "No pain, no gain." - English proverb. Not recommended for the kids' board (see note). | W-PAIN, POP-PAIN |
| S9 | Rome wasn't built in a day (SUGGESTED) | Li Proverbe au Vilain (c. 1190): "Rome ne fu pas faite toute en un jour". First English print: Taverner 1545 (one source) or Heywood (dated 1538, 1546 or 1564 by different sources). | Proverb (medieval French origin) | **SUPPORTED** | REPORTED | "Rome wasn't built in a day." - proverb | W-ROME |
| S10 | Where there's a will, there's a way (SUGGESTED) | George Herbert, Outlandish Proverbs (1640): "To him that will, wais are not wanting". Modern wording credited to Hazlitt / New Monthly Magazine, 1822. | English proverb | **SUPPORTED** | REPORTED | "Where there's a will, there's a way." - English proverb | W-WILL |
| V1 | He can run, but he can't hide. (VERIFIED) | Waterbury Democrat, 15 Jun 1946 (before the 19 Jun rematch): "Joe himself put it more succinctly when he said: 'He can run but he can't hide.'" Also Cleveland Plain Dealer, 9 Jun 1946 (INS, Q&A). General form in LA Times, 3 Jul 1939. | Joe Louis | **SUPPORTED** | OBSERVED | "He can run, but he can't hide." - Joe Louis, on Billy Conn, June 1946 | LOC-WAT46, POP-LOUIS |
| V2 | Everybody has plans until they get hit for the first time. (VERIFIED) | AP, Oroville Mercury-Register, 19 Aug 1987, p. 1B: "Everybody has plans until they get hit for the first time," Tyson said. 'Punched in the mouth' form appears in 2004 as an anonymous adage; Louis credit in 2008 is not well supported. | Mike Tyson | **SUPPORTED** | REPORTED | "Everybody has plans until they get hit for the first time." - Mike Tyson, 1987 | QI-TYS |
| V3 | Suffer now, and live the rest of your life as a champion. (VERIFIED) | Newsweek 1978 (vol. 92, p. 368) and Sunday Gleaner, 1 Oct 1978, p. 15: Ali says he hated the training, then: "But I said to myself, 'Suffer now, and live the rest...'" (full line = listed text) | Muhammad Ali | **SUPPORTED** | REPORTED | "Suffer now, and live the rest of your life as a champion." - Muhammad Ali, 1978 | POP-SUFFER, W-ALICTR |
| V4 | It's a lack of faith that makes people afraid of meeting challenges. (VERIFIED) | No primary read. Quote sites cite either 101 Best Ways to Get Ahead (2004, p. 59) or Hauser, Muhammad Ali: His Life and Times (1992, p. 60). Ending varies: 'I believe' vs 'I believed in myself'. | Muhammad Ali (attributed) | **UNVERIFIED** | UNVERIFIED | Hold until a library check of Hauser 1992 p. 60. | W-FAITH |
| V5 | Age is whatever you think it is. You are as old as you think you are. (VERIFIED) | No primary read. Wikiquote and quote sites cite Jet vol. 58 no. 1 (August 1992); issue not opened. | Muhammad Ali (attributed) | **UNVERIFIED** | UNVERIFIED | Hold until the Jet issue is checked. | W-JET |
| V6 | The man who views the world at 50 the same as he did at 20 has wasted 30 years of his life. (VERIFIED) | Playboy interview, Nov 1975, same wording as listed. Earlier, longer UPI version, Port Arthur News, 30 Nov 1974: "If a man looks at the world when he is 50 the same way..." | Muhammad Ali | **SUPPORTED** | REPORTED | Same as listed - Muhammad Ali, Playboy, 1975 | QI-ALI50 |
| V7 | I am the greatest! (VERIFIED) | Evening Star, 9 Mar 1962: Clay chants "I am the greatest...". Evening Star, 15 Nov 1962: "begins with: 'I am the greatest.'" In use two years before the 1964 Liston fight. | Muhammad Ali (then Cassius Clay) | **SUPPORTED** | OBSERVED | "I am the greatest." - Muhammad Ali | LOC-ES62a, LOC-ES62b |
| V8 | A sound body keeps a sound mind. (VERIFIED) | Quote sites cite NYT, Mallozzi, "Fire Still Burns Inside Smokin' Joe Frazier", 18 Oct 2006. The article exists (cited by Wikipedia) but I did not read its text. | Joe Frazier (attributed) | **UNVERIFIED** | REPORTED | Hold until the NYT 18 Oct 2006 text is checked; then "- Joe Frazier, 2006". | W-FRAZ06 |
| V9 | Rhythm is everything in boxing. Every move you make starts with your heart... (VERIFIED) | Wikiquote and quote sites cite his autobiography Sugar Ray (with Dave Anderson), p. 75; edition years listed vary (1971, 1994, 1996). Book not read. | Sugar Ray Robinson (attributed) | **UNVERIFIED** | REPORTED | If used: "Rhythm is everything in boxing." - Sugar Ray Robinson (autobiography). Check the book first. | W-SRR |
| V10 | They said I was the fighter who got knocked down the most, but I also got up the most. (VERIFIED) | Earliest found: AP obituary, May 2006 (ESPN and Fox wires): '...Patterson said later.' Original occasion and date not found. | Floyd Patterson (attributed) | **UNVERIFIED** | REPORTED | Hold, or show as "- Floyd Patterson (quoted in AP obituary, 2006)". | W-PATT |
| V11 | Honey, I just forgot to duck. (VERIFIED) | AP, Douglas Daily Dispatch, 25 Sep 1926: "'Well, honey, I forgot to duck,' was Dempsey's reply." Winslow Mail, 1 Oct 1926: same words. No "just" in either. | Jack Dempsey | **WORDING DIFFERS** | OBSERVED | "Honey, I forgot to duck." - Jack Dempsey, to his wife after losing the title, 1926 | LOC-DOUG26, LOC-WIN26 |
| V12 | I will not quit until I am a five-times world champion. (VERIFIED) | Wikiquote cites Sydney Morning Herald wire story "Holyfield wins and vows not to quit" (1 Jul 2007). Not read. | Evander Holyfield (attributed) | **UNVERIFIED** | REPORTED | Recommend drop: a personal pledge, not a training lesson (INFERRED). | W-HOLY |
| V13 | I don't want to be remembered as a beaten champion. (VERIFIED) | Only via Thomas Hauser, "Remembering the Brockton Blockbuster", New York Sun, 14 Sep 2005 (retrospective, via Wikiquote). Context given: why he would not come back to fight Johansson. | Rocky Marciano (attributed) | **UNVERIFIED** | REPORTED | Hold (optional line). If used: "- Rocky Marciano (as recalled, 2005)". | W-MARC |
| V14 | Boxing is the only sport you can get your brain shook, your money took and your name in the undertaker book. (VERIFIED) | Earliest cited: GMA News (Philippines), Pamintuan, 10 Feb 2011, via quote sites and Wikiquote. Not read. | Joe Frazier (attributed) | **UNVERIFIED** | REPORTED | Keep off the kids' board (as the starting list already says). | W-UNDER |
| V15 | Why waltz with a guy for 10 rounds if you can knock him out in one? (VERIFIED) | Only via Hauser, New York Sun, 14 Sep 2005 (via Wikiquote and quote sites; 'after knocking out Walcott'). LOC Sep-Oct 1952 hits were unrelated. | Rocky Marciano (attributed) | **UNVERIFIED** | REPORTED | Keep off the board (knockout boast; NOT RECOMMENDED stands). | W-MARC |
| N1 | Impossible is nothing / Impossible is just a big word thrown around by small men (NOT LISTED) | Adidas ad campaign by TBWA, 2004 (Sports Illustrated insert, 9 Feb 2004). Passage by Aimee Lehto; 'Impossible is nothing' line by Boyd Coyner. Ali only appeared in the ads. | Adidas copywriters | **MISATTRIBUTED** | REPORTED | Do not credit Ali. If used at all: "Impossible is nothing." - Adidas slogan, 2004 | QI-IMP |
| N2 | Float like a butterfly, sting like a bee (NOT LISTED) | Secondary sources credit Drew "Bundini" Brown with coining it. He and Ali chanted it at the Feb 1964 Liston weigh-in. No 1964 primary read. | Drew "Bundini" Brown and Muhammad Ali | **DISPUTED** | REPORTED | If used: "Float like a butterfly, sting like a bee." - Muhammad Ali and Drew "Bundini" Brown, 1964 | W-FLOAT |
| N3 | The hero and the coward both feel the same fear (NOT LISTED) | Two wording families. A first-person 'I tell my kids... They both feel the same...' version, cited by a blog to '[Heller, 97]' (book not identified). A 'hero uses his fear, projects it onto his opponent' version, circulating as Mike Tyson's recollection. | Cus D'Amato (attributed) | **UNVERIFIED** | UNVERIFIED | Hold until a primary (Heller interview book or a dated D'Amato interview) is read. | W-CUS |
| N4 | You become a champion by fighting one more round (NOT LISTED) | Montana Oil and Mining Journal, 7 Jul 1945: asked what a man must do to become a champion, "James T. [sic] Corbett" "replied: 'Fight one more round.'" Long prose version undated. | James J. Corbett (anecdote printed after his death) | **WORDING DIFFERS** | OBSERVED | "Fight one more round." - James J. Corbett (as told, 1945) | LOC-MOMJ45, W-CORB |
| N5 | It's tough to get out of bed to do roadwork at 5 a.m. when you've been sleeping in silk pajamas (NOT LISTED) | Quote sites only, with two variants (5 a.m. roadwork vs 6 a.m. silk pyjamas). No dated original found. | Marvin Hagler (attributed) | **UNVERIFIED** | UNVERIFIED | Hold. | W-HAG |
| N6 | The fight is won or lost far away from witnesses... (NOT LISTED) | Sources conflict: one quote site cites The Greatest: My Own Story (1975); an earlier search summary pointed to Playboy (Nov 1975). Neither read. | Muhammad Ali (attributed) | **UNVERIFIED** | UNVERIFIED | Hold until The Greatest (1975) is checked. | W-WIT |
| N7 | A champion is someone who gets up when he can't (NOT LISTED) | Wikiquote lists it with an empty reference. A quote-checking site says the original wording has not been located. | Jack Dempsey (attributed) | **UNVERIFIED** | UNVERIFIED | Hold. | W-DEMPCH |
| N8 | Short lines by Lennox Lewis, Larry Holmes, Roberto Duran, George Foreman (NOT LISTED) | Not checkable: the starting list gives no wording. | - | **NOT CHECKED** | UNVERIFIED | - | - |
| N9a | Champions aren't made in gyms... (NOT LISTED) | Ali's autobiography The Greatest: My Own Story (1975, with Richard Durham): "Champions aren't made in gyms. Champions are made from something they have deep inside them..." A 1976 book review quotes the passage. | Muhammad Ali (book written with Richard Durham) | **SUPPORTED** | REPORTED | "Champions aren't made in gyms. Champions are made from something they have deep inside them." - Muhammad Ali, The Greatest (1975) | POP-WILL |
| N9b | It isn't the mountains ahead to climb that wear you out; it's the pebble in your shoe (NOT LISTED) | Anonymous filler, The Western Underwriter, 18 May 1916: '...grain of sand in your shoe'. Ali credit appears only in the 2000s. | Anonymous | **MISATTRIBUTED** | REPORTED | If used: "It isn't the mountain ahead that wears you out; it's the grain of sand in your shoe." - Anonymous (1916) | QI-SAND |
| N9c | Service to others is the rent you pay for your room here on earth (NOT LISTED) | Gadsden Times, 10 Jan 1976: "Service to others is the rent I pay for my room here on earth." - Ali, on giving $150,000 to an old-age center. Older anonymous form: American Journal of Nursing, Nov 1917, "Service is the rent we pay for a room on earth". Some sites claim a first use in Time, 27 Feb 1978 (later). | Muhammad Ali, using an older saying | **WORDING DIFFERS** | REPORTED | "Service to others is the rent I pay for my room here on earth." - Muhammad Ali, 1976 (older saying) | POP-RENT, W-RENT2 |
| N9d | He who is not courageous enough to take risks will accomplish nothing in life (NOT LISTED) | Fort Lauderdale News, 14 Apr 1977 (Lincicome): "He who is not courageous enough to take risks," he said, "will accomplish nothing in life." Used again in 1977 and 1980. | Muhammad Ali | **SUPPORTED** | REPORTED | "He who is not courageous enough to take risks will accomplish nothing in life." - Muhammad Ali, 1977 | QI-RISK |
| N10 | You can map out a fight plan or a life plan... (Frazier) (NOT LISTED) | Seen only from 2011 (blogs, tributes). The common text carries an editor's bracket ('[preparation:]'). A related 'What you cheat on in the early light of morning...' variant has Frazier's name in a 2009 book; Popik found no earlier citation. | Joe Frazier (attributed) | **UNVERIFIED** | UNVERIFIED | Hold. | W-FPLAN, POP-CHAMPRING |

**Row notes**
- J1: Earlier origin is well documented, so a bare "- Jason" would read as if he coined it (INFERRED).
- J2: Searched: Quote Investigator site search, Barry Popik site search, one web search (motto origin). Absence is not proof.
- J3: Common old phrase, so a bare "- Jason" would mislead (INFERRED).
- S1: Russian primary text not read. Wikiquote (weak) gives "Train hard, fight easy" from Science of Victory.
- S2: Not on Quote Investigator or Popik. LOC newspaper phrase search returned loose matches I did not check page by page.
- S3: USMC trademark/licensing rules for display not checked.
- S4: Popik quotes the 1987 print; I did not see the newspaper.
- S5: Weak secondary sources only (Wikipedia, explainer sites). Seneca text not read.
- S6: Sources conflict on the earliest Japanese print (c. 1680 vs 1702); both shown.
- S7: Latin texts not read directly; Phormio date conflict shown.
- S8: Risk (INFERRED): on a youth wall it can read as 'train through pain', against SAFETY FIRST. KIDS FIRST.
- S9: Date conflict for the first English print shown.
- S10: Weak secondary sources. LOC hits for a pre-1822 American print were false positives (3 pages checked).
- V1: 1946 Waterbury page read in LOC OCR. Starting list's Coshocton Tribune citation not checked.
- V2: QI quotes the 1987 primary. The app's old gym-sayings policy named this line as a refusal example; Jason's call.
- V3: The popular 'Don't quit.' opening is not in the 1978 texts; seen by 2008-2010. The Ali Center site shows the 'Don't quit' form, undated.
- V4: Two different secondary sources are cited, and the wording varies.
- V5: Google Books API refused all queries (HTTP 429), so Jet could not be searched.
- V6: QI: Ali said it more than once.
- V7: Starting list dates it to 1964; it was already his line by March 1962. 1964 press not searchable here (LOC coverage ends 1963).
- V8: nytimes.com not requested or opened.
- V9: Consistent secondary citation to one book; page needs a library check.
- V10: LOC 1959-63 phrase search: one hit, no match on OCR check.
- V11: Drop 'just'; it is not in the 1926 reports read.
- V12: Weak secondary only.
- V13: LOC 1956-63 'beaten champion' hits were unrelated (3 pages checked).
- V14: Brain-injury and death joke; NOT RECOMMENDED stands.
- V15: No 1952 primary found.
- N1: Confirms the starting list's MISATTRIBUTED call.
- N2: Popular credit is Ali alone; researched sources credit Bundini as coiner. LOC coverage ends 1963.
- N3: Wording not fixed; no primary read.
- N4: The 'You become a champion by...' wording is a later paraphrase. The long version praises fighting on bleeding and hoping to be knocked out; keep it off a youth wall (INFERRED).
- N5: Not on QI or Popik.
- N6: Conflicting source claims shown.
- N7: Read literally in boxing it praises getting up from a knockdown, which clashes with youth head-safety teaching (INFERRED).
- N8: Needs the exact lines before anything can be checked.
- N9a: Book not read; Popik quotes it plus a 1976 review and a 1979 book citing it.
- N9b: Do not credit Ali.
- N9c: Ali did not coin it. The popular 'you pay' wording differs from 1976's 'I pay'.
- N9d: QI quotes the 1977 primary.
- N10: Wording not fixed.

## 4. What it could change in the app (proposals, not specs)
- P1 (INFERRED from APP): put each loaded quote's citation, from the Sources column, in the existing `source` field. A coach could then see where a line comes from without the TV getting more crowded.
- P2 (INFERRED): the library switches quotes off instead of deleting them. UNVERIFIED rows could be entered switched off and turned on after a library check, or simply left out. Jason's call.
- P3 (INFERRED): speaker-line patterns, a content choice only:
  - person + year for checked quotes ("- Joe Louis, 1946");
  - "proverb" or "motto of ..." for sayings, never a person's name;
  - shared credit where the record is shared (Ali and Bundini Brown);
  - "older saying" where Ali or Jason used an existing line.
- P4 (INFERRED, from the project's binding design rules as summarised in the project brief: "no invented data"): a name under a quote reads as fact on a wall. An unchecked attribution is therefore best kept off-screen, not shown with a small "attributed" tag.

## 5. Gaps
- Not read; I reached these only through others' citations: Newsweek 1978, Sunday Gleaner 1978, Jet Aug 1992, Playboy Nov 1975, NYT 18 Oct 2006, Sydney Morning Herald 2007, New York Sun 2005, GMA News 2011, Time 1978, Ali's The Greatest (1975), Robinson's Sugar Ray, Hauser (1992), "Heller" interview book, Herbert (1640), Herrick, Heywood/Taverner, Seneca, Terence, Virgil, Suvorov's Russian text, Coshocton Tribune 1946.
- Wikiquote was not opened (blocked; I did not request it). Its content came through search snippets only.
- Google Books API returned HTTP 429 (daily quota exceeded) on every query, so magazine and book full text could not be searched.
- Library of Congress Chronicling America stops at 1963, so 1964-onward press (Liston fight, Bundini) was not searchable. OCR is imperfect, and its "phrase" search matches loosely; hits were read page by page only where listed above.
- The Quote Investigator and Popik site searches may miss articles; "no result" there is not proof of absence.
- Not checked: the `gym-tv-timer` package (current home of the gym sayings and any "no stock quotes" rule); USMC or Navy rules on displaying their mottos; the Latin "AMPLECTERE MISERIAM" line (out of scope).
- Not checkable: Lewis/Holmes/Duran/Foreman lines (no wording given). The "quotes of minors" row is not a quote.

## 6. Sources
- [QI-TYS] Quote Investigator, "Everybody Has Plans Until They Get Hit for the First Time", 25 Aug 2021 (cites AP, Oroville Mercury-Register, 19 Aug 1987, p. 1B). https://quoteinvestigator.com/2021/08/25/plans-hit/
- [QI-ALI50] Quote Investigator, "The Man Who Views the World at 50...", 1 Nov 2014 (cites UPI, Port Arthur News, 30 Nov 1974; Playboy, Nov 1975). https://quoteinvestigator.com/2014/11/01/life-view/
- [QI-IMP] Quote Investigator, "Impossible Is Just a Big Word Thrown Around by Small Men...", 28 Nov 2017 (cites Sports Illustrated, 9 Feb 2004 insert; Advertising Age). https://quoteinvestigator.com/2017/11/28/impossible-is/
- [QI-SAND] Quote Investigator, "It Isn't the Mountain Ahead That Wears You Out...", 23 Jun 2013 (cites The Western Underwriter, 18 May 1916). https://quoteinvestigator.com/2013/06/23/sand-in-shoe/
- [QI-RISK] Quote Investigator, "He Who Is Not Courageous Enough To Take Risks...", 23 Jun 2019 (cites Fort Lauderdale News, 14 Apr 1977, p. 6D). https://quoteinvestigator.com/2019/06/23/risks/
- [QI-HOLD] Quote Investigator, "Hold Fast To Dreams", 20 Sep 2020 (Langston Hughes, The Dream Keeper, 1932). https://quoteinvestigator.com/2020/09/20/hold-fast/
- [POP-SUCK] Barry Popik, "Embrace the suck", 12 Dec 2013 (cites NYT, J. Dwyer, 26 Mar 2003; Usenet rec.music.filk, 14 Sep 2000; Tupper 2010). https://barrypopik.com/blog/embrace_the_suck
- [POP-SEAL] Barry Popik, "The only easy day was yesterday", 12 Nov 2016 (cites Parade in Arizona Daily Star, 16 Aug 1987, p. 5). https://barrypopik.com/blog/the_only_easy_day_was_yesterday
- [POP-LOUIS] Barry Popik, "He can run, but he can't hide", 26 Apr 2010 (cites LA Times, 3 Jul 1939, p. 5; Cleveland Plain Dealer, 9 Jun 1946, p. 2C). https://barrypopik.com/blog/he_can_run_but_he_cant_hide_you_can_run_but_you_cant_hide
- [POP-SUFFER] Barry Popik, "Suffer now and live the rest of your life as a champion", 25 Nov 2013 (cites Newsweek vol. 92, 1978, p. 368; Sunday Gleaner, 1 Oct 1978, p. 15). https://barrypopik.com/index.php/new_york_city/entry/suffer_now_and_live_the_rest_of_your_life_as_a_champion
- [POP-WILL] Barry Popik, "The will must be stronger than the skill", 3 Jun 2016 (cites Ali & Durham, The Greatest: My Own Story, 1975; Sentinel-Enterprise, 11 Aug 1976; De Mellow 1979). https://barrypopik.com/blog/the_will_must_be_sronger_than_the_skill
- [POP-RENT] Barry Popik, "Service is the rent we pay to live on this earth", 18 Jan 2013 (cites American Journal of Nursing, Nov 1917, p. 167; Gadsden Times, 10 Jan 1976, p. 3). https://barrypopik.com/blog/service_is_the_rent_we_pay_to_live_on_this_earth
- [POP-PAIN] Barry Popik, "No pain, no gain (exercise adage)" (cites Herrick; Indian Express, 8 Jun 1934 headline). https://barrypopik.com/blog/no_pain_no_gain
- [POP-CHAMPRING] Barry Popik, "Champions don't become champions in the ring...", 1 Apr 2019 (Frazier-credited variant in Chavis 2009; earlier citations not located). https://barrypopik.com/blog/champions_dont_become_champions
- [LOC-WAT46] Waterbury Democrat (Conn.), 15 Jun 1946, image 9, Library of Congress Chronicling America OCR (read here). https://www.loc.gov/resource/sn82014085/1946-06-15/ed-1/?sp=9
- [LOC-DOUG26] Douglas Daily Dispatch (Ariz.), 25 Sep 1926, image 6, AP report, LOC Chronicling America OCR (read here). https://www.loc.gov/resource/sn84020064/1926-09-25/ed-1/?sp=6
- [LOC-WIN26] Winslow Mail (Ariz.), 1 Oct 1926, image 2, LOC Chronicling America OCR (read here). https://www.loc.gov/resource/sn96060765/1926-10-01/ed-1/?sp=2
- [LOC-ES62a] Evening Star (Washington, D.C.), 9 Mar 1962, image 49, LOC Chronicling America OCR (read here). https://www.loc.gov/resource/sn83045462/1962-03-09/ed-1/?sp=49
- [LOC-ES62b] Evening Star (Washington, D.C.), 15 Nov 1962, image 28, LOC Chronicling America OCR (read here). https://www.loc.gov/resource/sn83045462/1962-11-15/ed-1/?sp=28
- [LOC-MOMJ45] Montana Oil and Mining Journal, 7 Jul 1945, image 4, LOC Chronicling America OCR (read here; prints 'James T. Corbett'). https://www.loc.gov/resource/sn86075103/1945-07-07/ed-1/?sp=4
- [W-KJV] King James Bible Online, 1 Thessalonians 5:21, 1611 text. https://www.kingjamesbibleonline.org/1611_1-Thessalonians-5-21/
- [W-SUV-RU] Russian secondary sources on Suvorov's maxim: ug.ru https://ug.ru/kak-govarival-suvorov/ ; obrazovaka.ru (1794 order claim) https://obrazovaka.ru/question/tyazhelo-v-uchenii-legko-v-boyu-znachenie-poslovicy-274665 ; vuc.urfu.ru https://vuc.urfu.ru/ru/kursantam/uroki-mudrosti/kak-by-plokho-ni-prikhodilos-nikogda-ne-otchaivaisja-derzhis-poka-sily-est/
- [W-SUV-WQ] Wikiquote, Alexander Suvorov (weak secondary). https://en.wikiquote.org/wiki/Alexander_Suvorov
- [W-SLOW] Undated web explainers (weak): https://taylorpearson.me/interestingtimes/festina-lente-why-slow-is-smooth-and-smooth-is-fast/ ; https://doctorspin.net/slow-is-smooth/
- [W-USMC] Task & Purpose, "The Marine Corps Doesn't Know Why It Chose 'Semper Fi'" (quotes USMC History Division). https://taskandpurpose.com/news/marine-corps-doesnt-know-origin-motto-semper-fidelis/
- [W-ASTRA] Wikipedia, "Ad astra" (weak) https://en.wikipedia.org/wiki/Ad_astra ; usanalysis.org (weak) https://usanalysis.org/blog/ad-astra-per-aspera-meaning-origin/
- [W-NANA] Takase Studios philology note https://takase.com/library/philology/nana-korobi-ya-oki ; kodack.net (cites Nihon Kokugo Daijiten) https://www.kodack.net/en/nanakorobi-yaoki-meaning/
- [W-FORT] Wikipedia, "Fortune favours the bold" (weak) https://en.wikipedia.org/wiki/Fortune_favours_the_bold ; Aeterna Latina https://aeternalatina.com/fortes-fortuna-adiuvat-good-quotes-never-die/ ; en-academic (Ennius) https://en-academic.com/dic.nsf/enwiki/3072314
- [W-PAIN] phrases.org.uk https://www.phrases.org.uk/meanings/no-pain-no-gain.html ; Wikipedia (weak) https://en.wikipedia.org/wiki/No_pain,_no_gain
- [W-ROME] phrases.org.uk https://www.phrases.org.uk/meanings/rome-wasnt-built-in-a-day.html ; Culture Trip https://theculturetrip.com/europe/italy/articles/the-origin-of-the-saying-rome-wasnt-built-in-a-day/?amp=1
- [W-WILL] proverbicals.com (weak) https://proverbicals.com/where-theres-a-will-theres-a-way/ ; answeregy.com (weak) https://answeregy.com/what/what-is-the-meaning-of-the-idiom-where-there-is-a-will-there-is-a-way.php
- [W-FAITH] Quote sites (weak): quotepark https://quotepark.com/quotes/1185551-muhammad-ali-its-a-lack-of-faith-that-makes-people-afraid-of-m/ ; libquotes https://libquotes.com/muhammad-ali/quote/lbj6p6h
- [W-JET] Wikiquote, Muhammad Ali (weak). https://en.wikiquote.org/wiki/Muhammad_Ali
- [W-FRAZ06] azquotes (weak) https://www.azquotes.com/quote/1102457 ; Wikiwand/Wikipedia reference list for the NYT article https://www.wikiwand.com/en/Joe_Frazier
- [W-SRR] Wikiquote, Sugar Ray Robinson (weak) https://en.wikiquote.org/wiki/Sugar_Ray_Robinson ; azquotes https://www.azquotes.com/quote/553537
- [W-PATT] AP obituary on ESPN wire http://www.espn.com/espn/wire/_/section/boxing/id/2441274 ; Fox News print https://www.foxnews.com/story/former-heavyweight-champion-floyd-patterson-dead-at-71
- [W-HOLY] Wikiquote, Evander Holyfield (weak) https://en.wikiquote.org/wiki/Evander_Holyfield ; quotepark https://quotepark.com/authors/evander-holyfield/
- [W-MARC] Wikiquote, Rocky Marciano (weak) https://en.wikiquote.org/wiki/Rocky_Marciano ; quotescosmos https://www.quotescosmos.com/people/Rocky-Marciano-quotes.html
- [W-UNDER] azquotes (weak) https://www.azquotes.com/quote/102323 ; quotepark https://quotepark.com/authors/joe-frazier/
- [W-FLOAT] Irish Times (book review) https://www.irishtimes.com/sport/other-sports/bundini-brown-the-man-who-invented-float-like-a-butterfly-sting-like-a-bee-1.4328325 ; NY Amsterdam News, 9 Jun 2016 https://amsterdamnews.com/news/2016/06/09/bundini-brown-muhammad-alis-sidekick-trainer-and-c/
- [W-CUS] Blog citing '[Heller, 97]' https://feileadhmor.wordpress.com/2009/12/18/cus-damatos-methods/ ; quotepark (Tyson recollection) https://quotepark.com/quotes/1856350-mike-tyson-at-20-reflecting-on-cus-damato-cus-was-my-fath/ ; azquotes https://www.azquotes.com/author/23736-Cus_D_Amato
- [W-CORB] accessinspiration.org (life dates 1866-1933) https://accessinspiration.org/library/3062/ ; quotetab (short paraphrase) https://www.quotetab.com/quotes/by-james-j-corbett
- [W-HAG] azquotes https://www.azquotes.com/quote/868780 ; quoteslyfe https://www.quoteslyfe.com/quote/It-s-tough-to-get-out-of-865095
- [W-WIT] fuelrunning (cites The Greatest) https://fuelrunning.com/quotes.php?quoteID=579&slug= ; Victory Journal https://victoryjournal.com/stories/muhammad-ali-quotes/
- [W-DEMPCH] Wikiquote, Jack Dempsey (empty reference) https://en.wikiquote.org/wiki/Jack_Dempsey ; Gracious Quotes ('original wording not yet located') https://graciousquotes.com/champion/
- [W-RENT2] Memorabilia page claiming Time, 27 Feb 1978 (weak) http://seve-astorg-us7h.squarespace.com/speci/muhammad-ali-hand-wrote-letter-atlanta-hilton
- [W-FPLAN] goodreads (weak) https://www.goodreads.com/author/quotes/285816.Joe_Frazier ; LEO Weekly (2011 tribute) https://leoweekly.com/news/down-goes-frazier-and-paterno-a-tale-of-two-joes-15779463/
- [W-ALICTR] Muhammad Ali Center, "In His Own Words" (undated). https://alicenter.org/meet-ali/in-his-own-words/
- [SEARCH-BTF] Searches with no result: Quote Investigator site search, Barry Popik site search, web search "be there first" motto origin.
- [SEARCH-SLOW] Searches with no dated result: Quote Investigator, Barry Popik, web search, LOC phrase search (loose matches, not checked).
- [APP] Research mirror of app main, newest commit 5cde9d2c, 2026-11-30: apps/web/src/server/pilot/orgQuotes.ts; apps/web/components/gymSayings.ts.
- [REG] Research registry CSV 2026-08-07 (1,193 claims): knowledge-pack/repo-docs/research-evidence-2026-08-07_evidence_registry_boxing_learning.csv
- [BASE] Input: QUOTES-starting-list-2026-10-03.md (artifact version 0e5e842a-ab0e-41d8-8bec-e317a3e1c999).
