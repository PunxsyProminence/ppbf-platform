# VIS-1: a better look for the signed-in app, without pictures (plan)

**Status:** picked. Jason, 2026-12-16: "go with your recomendations", meaning A1, B1 and C1 (below). A cloud build lane builds VIS-1 a and VIS-1 b from the briefs on PR #2811; C is dropped.

**Lane:** App screens design lane (inside the app).

## What changed, and what this plan is now

- **No generated pictures.** Jason: "disregaurd grok credit" (relayed by App Overwatch, 2026-12-16). The xAI credit is not used again.
- **Option A, GO up to the mocks** (App Overwatch, 2026-12-16). The same three spots as the first plan, done with:
  - the app's own CSS;
  - simple marks drawn in code (inline SVG).
- **No image files, no outside service, $0.** The one xAI test image from the first plan ($0.04) stays outside the repo and is not used.
- **Canva stays off** unless Jason asks for it.
- **The first plan's two questions are withdrawn.** They were about room plates and converting image files to WebP. With no image files, neither applies.

## Rules every change follows

1. **No people.** No faces, hands or bodies, drawn or otherwise. The marks are objects: a door, a rope, a wrap, a ring post, a bell.
2. **No words in a drawing.** Every word stays live text in the app, as it is today.
3. **Decoration only.** Every mark is `aria-hidden`. The words beside it say what it means, so nothing is carried by a shape or a colour alone (Law 3).
4. **Floors held.** On the gym tablet, text stays at 19.1 px or larger and taps at 55 px or larger (`design-system/README.md:89-91`). Text keeps 4.5:1 against what is behind it; I measure each placement in the mocks.
5. **The clinic, board and file rooms stay plain** (OD-2026-10-08-010, ruling 3).
   - The empty-state change is scoped off `.room--clinic`, `.room--board` and `.room--file`.
   - 7 pages that use `.empty-title` sit in those rooms (counted on main, 65e9cf462).
6. **Nothing softens a stop.** A safety or medical empty state keeps its words exactly. This change adds no picture and no new words anywhere.
7. **The same for everyone.** A mark never compares two athletes. The Earned panel's "no streak, no rank, no gap" rule stands (`AthleteAchievements.tsx:53-57`).

## The three spots

### A. The Earned path marks

**Where:** `AthleteAchievements.tsx`, `TrackPanel`, beside each track's name. The same panel shows on the athlete's page and the family's (`ParentHub.tsx`).

**Correction to the first plan:** there are five tracks, not four (`src/shared/achievementPaths.ts:83-113`). An athlete sees only the tracks their program includes.

| Track (athlete / family words) | Mark |
|---|---|
| Showing Up / Showing up | an open door |
| Engine / Getting stronger | a jump rope |
| Craft / Learning the craft | a rolled hand wrap |
| The Room / Helping people | a ring corner post with its ropes |
| Competition / Competing | a bell |

**How:**
- One small component of five inline SVG line drawings.
- Brass on leather; dark ink on the family view's paper.
- No image file. The mark scales with the text.

**Why:** today every track is a row of text at the same weight. A mark lets a young athlete find "craft" without reading.

### B. Empty states

**Where:** the shared empty state in `design-system/legacy/ppbf-leather-brass.css:2351-2375`:
- `.empty-title`: 96 uses in 47 files;
- `.empty-glyph`: 56 uses, each holding a character such as 🥊 or ◌.

Counted on main, 65e9cf462.

**How:** one CSS change in one sheet.
- `.empty-glyph` becomes a brass-ringed medallion around the character that is already there.
- `.empty-title` gets a short brass rule beneath it.
- Nothing changes in the 47 files.

**Dropped:** the first plan's one picture per kind of empty (slate, hook, bell and so on). Telling them apart would mean tagging about 90 call sites, and with no pictures there is nothing to choose between. App Overwatch agreed to drop it.

**Why:** an empty screen with one grey line reads as broken. A framed mark and a ruled title read as "nothing here yet".

### C. My Corner's materials

**Where:** `.athlete-corner` and its panels (`design-system/current/ppbf-golden-era.css:3645-3811`). Today these are canvas and leather drawn with CSS gradients.

**How:**
- Lay the grain the app already defines (`--grain` and `--grain-fine`, `design-system/legacy/ppbf-leather-brass.css:302-303`) over the canvas and the leather.
- Darken the stitching a little so it reads as thread.
- No new colours, and no change to text or controls.

**Why:** smooth gradients read as a brown box. A grain makes canvas and leather read as material. It is only worth it if the mock shows it reads better and the text still passes rule 4.

## Mocks (now)

- **Made from the real app** running locally, with the proposed CSS and marks applied to a local copy that is never committed.
- **Before and after** at 390 x 844 and 820 x 1180, of:
  - the athlete's Earned panel (A);
  - an empty state on leather and one on paper (B);
  - My Corner (C).
- **Posted on this PR** for Jason. Each spot is a separate pick: he can take A, B and C, any of them, or none.

**Screens and synthetic test accounts:**

| Spot | Screen | Test account |
|---|---|---|
| A, B on paper, C | the athlete's dashboard | `offline-athlete-2` |
| B on leather, with a mark | My Progression | `offline-athlete` |
| B on leather, title only | Stopped Coming | `offline-coach` |

**What the mocks showed (measured on the local copy, 2026-12-16):**
- **Text is unchanged everywhere:** 19.1 px, and the same contrast before and after (empty titles 13.45:1 on paper and 10.41:1 on leather; My Corner's labels 8.69:1). No sideways scroll at either size.
- **A:** the marks read at 44 px beside the track name. The page grows about 85 px.
  - **Found, older than this plan:** the track name itself ("SHOWING UP", "ENGINE") measures 2.14:1 on the paper, below 4.5:1.
  - Recommended: VIS-1 a darkens it, as part of the same heading.
- **B:** the medallion and the rule show on paper and leather. A title-only empty state gets the rule alone.
- **C:** the grain is faint at both sizes; the difference is hard to see. Recommended: drop C, or ask for a stronger grain and mock again.
- **Measure's limit:** contrast is measured against each element's base colour; the grain over it is not counted.

## After Jason picks

**Picked (2026-12-16):**

- **A1:** the marks, and the track names darkened from 2.14:1 to at least 4.5:1.
- **B1:** the empty states as mocked.
- **C1:** the grain is dropped, so there is no VIS-1 c.

These are built on the cloud accounts, not the design lane's. Correction from writing the brief: the five track keys are `consistency`, `conditioning`, `craft`, `community` and `competition`. The mock keyed The Room as `room`, so its mark never drew in the mocks.

Small build PRs, each about 400 lines or fewer outside tests, each with before and after pictures:

- **VIS-1 a, the path marks.** Tests:
  - every track has a mark;
  - each mark is `aria-hidden`;
  - each track's name stays as text;
  - the family view uses the ink colour.
- **VIS-1 b, the empty states.** Tests:
  - the clinic, board and file rooms are untouched;
  - the gym tablet's type floor (`kioskTypeFloor.test.ts`) still holds.
- ~~**VIS-1 c, My Corner's grain.**~~ Dropped (C1).

## History

The first plan (commit 2d016fe1d) was to spend the xAI console credit on generated pictures:
- **Spend:** one test image was made, for $0.04.
- **What it showed:** pictures could be saved from the console, at 1024 x 1024 JPEG with 4:2:0 colour.
- **Why it stopped:** Jason's "disregaurd grok credit" ended that route.
