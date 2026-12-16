# VIS-1: pictures for the signed-in app (plan)

**Status:** this is a plan only. No picture goes into the app until App Overwatch says GO here and Jason has picked from mocks.

**Lane:** App screens design lane (inside the app).

**Money:** the xAI console credit.
- Jason's words (OD-2026-12-15-004, App Overwatch's records draft):
  - "i want to use this resource"
  - "make sure over watch knows it has that resource, i want to spend it on ui ux and visuals in the app"
- In this lane he answered "Yes, use it" to: one test image now, then up to $50 after Overwatch's GO, stopping there to report.

## Spend

| | Images | Spend | Running total |
|---|---|---|---|
| Test image (leather texture, 1:1, 1k) | 1 | $0.04 | $0.04 |

- The console's Usage page showed $0.04 and 1 request after the test (OBSERVED, 2026-12-16 02:31Z).
- **Rule:** I stop and post on the PR when the running total reaches $50.
- Every STEP line on the PR gives the running total.

## What the tool can do here

| Step | Answer | Evidence |
|---|---|---|
| Make an image in the console playground | CAN | One image made, 9.1 s, model `grok-imagine-image-2.0` (OBSERVED) |
| Save its bytes to disk | CAN | (see notes below the table) |
| Fetch the full-size picture from inside the page | CAN'T | The picture's own host refused the page's request ("Failed to fetch"). The Download button is the way. |
| Output format | 1024 x 1024 JPEG, 4:2:0 colour | Read from the file's frame header: Y 2x2, Cb 1x1, Cr 1x1 (OBSERVED) |
| Other shapes (16:9, 9:16) and their pixel sizes | NOT SURE | The first step after GO makes one of each ($0.08) |
| Batch runs by script | Waits | Waits for the fresh key Jason makes and stores himself (OD-2026-12-15-004, keys answer B). Until then, the playground only. |

**How the test image was saved:**
- The viewer's Download button saved the original: 1024 x 1024 JPEG, 518,733 bytes, sha256 `ef557e143126205813f96f5035a802b9f51f4367d9ee7ed371c2f47bf2dbf0a2`.
- I moved it out of Downloads into the lane's scratch folder.

**What the format means:**
- A room plate must be 1280 x 720 or 810 x 1440 at 4:4:4 (`design-system/plate-contract.json:3-6`; `AGENT_KERNEL.md:160-168`).
- So this tool's pictures cannot be plates as they come.
- The pictures this plan uses are not plates (see "Rules" 8).

## Rules every picture follows

1. **Hard floor** (OD-2026-12-15-004):
   - No athlete photos, video, voices or names go to xAI.
   - No AI picture is shown as a real athlete or a real gym scene.
   - So no prompt names a member, and no reference photo of a person is ever sent.
2. **No people, not even drawn.** The photo slots' rule (`apps/web/src/shared/gymPhotos.ts:55-56`) and the reference lock's ban on fictional athletes (`docs/REAL-GYM-REFERENCE-LOCK.md:88`) are applied to every VIS-1 picture.
   - VIS-1 pictures are objects and materials: leather, brass, chalk, canvas, tape, wood, a bell, a glove on a hook. No faces, hands or bodies.
3. **No words in a picture.**
   - Every word stays live text in the app, as on the class board (`apps/web/public/class-board/README.md:6-7`).
   - Invented or garbled lettering is refused (OD-2026-10-02-001).
4. **Not passed off as the gym.** No picture is a photoreal scene shown as Jason's gym. A still life of an object reads as art, not as a place.
5. **Readable on top.**
   - Text over or beside a picture meets the 19.1 px text floor and the 55 px tap floor (`design-system/README.md:89-91`).
   - It must read against what is behind it (`AGENT_KERNEL.md:110-113`); I measure 4.5:1 at each placement.
   - A picture never sits behind body text unless that measure passes.
6. **Looked at before it is kept.**
   - Every picture is opened at full size and checked for lettering, faces, hands, logos, crests and anything that reads as a real place.
   - This is because the plate byte gate once passed chalk scrawl and an invented crest (`apps/web/public/plates/README.md:149-150` holds the same rule for plates).
   - A rejected picture is never committed.
7. **Every prompt in the repo.**
   - Each kept picture's exact prompt, settings, date and sha256 go in `apps/web/public/art/README.md`, so it can be remade.
   - The original files are kept outside the repo, in `Documents\PPBF-overwatch\app-design\vis1\originals\`.
8. **Not plates.** These are pictures and textures in the class board's sense: "They are not room plates" (`apps/web/public/class-board/README.md:9-11`).
   - Each is named once as a CSS custom property, so a swap is one edit.
   - The plate rules, the reference lock and the plate folder are untouched.
9. **Rooms that stay plain.** The clinic, board and file rooms get no new art (OD-2026-10-08-010, ruling 3).
10. **Small on a phone.**
    - Each picture is converted to WebP at the size it is shown, with a byte budget per file, and the conversion is declared in the README table.
    - This is the format-only conversion the kernel allows for plates (`AGENT_KERNEL.md:183-193`), applied here by choice: the original is kept, and nothing is cropped or retouched.

## Which screens get what, and why (round 1)

The pictures go where a screen is plain text today, and where a picture says the meaning faster to a child or a parent than the words do.

### A. The athlete's "Earned" path: four path marks

**Where:** `AthleteAchievements.tsx`, the four paths: showing up, conditioning (Engine), craft, the room.

**What:** one brass or leather mark per path, with no words. The app writes the path name beside it. The earned seal stays the existing one (`--e-stamp`).

**Why:**
- Today the panel is rows of text ("0 of 10"), all the same weight.
- A mark per path lets a young athlete find "craft" without reading.

**Rules kept:** the panel's own "no streak, no rank, no gap" (`AthleteAchievements.tsx:53-57`). A mark is the same for everyone and never compares two athletes.

**Spend:** about 4 marks x 6 tries = 24 images, about $0.96.

### B. Empty states: one small still life per kind of empty

**Where:** the shared empty-state pattern.
- `.empty-title`, about 80 distinct titles across the app (counted on main, 77c57af76).
- Also the athlete lines "No injuries on record." (`MyInjuries.tsx:147`) and "You're not counted on the floor right now." (`OnTheFloorFamilyLine.tsx:49`).

**What:** six to eight object pictures, one per kind of empty.

| Kind of empty | Picture |
|---|---|
| Nothing posted | a clean chalk slate |
| Nothing logged | an empty hook |
| Nothing waiting | a quiet bell |
| Nothing booked | a folded towel on a bench |
| Records clear | a closed ledger |
| Not here right now | a hung-up pair of gloves |

**Why:**
- An empty screen with one grey line reads as broken.
- A calm picture reads as "nothing here yet, and that's fine".
- One class serves every screen, so a few pictures cover about 80 places.

**Rules kept:**
- No picture is added to the clinic, board or file rooms' screens.
- A safety or medical empty state (for example a hold) keeps its words only. No picture may soften a stop.

**Spend:** about 8 pictures x 5 tries = 40 images, about $1.60.

### C. Materials for the athlete's corner (only if the mock beats the CSS)

**Where:** My Corner's leather panel, brass rail and chalk board.
- Today they are drawn in CSS; I found no texture images in `ppbf-golden-era.css`.

**What:** leather, brass and chalk textures, like the test image, tried in a mock against the CSS.

**Why:** a real material can make the corner read as a gym's leather and brass rather than a brown box. That is only worth it if the mock shows it reads better and the text still passes rule 5.

**Spend:** about 6 x 4 = 24 images, about $0.96.

### Not in round 1

- **Room plates and the gym TV wall** (the wall uses floor plates, `app/wall/layout.tsx:22`).
  - New plate work waits "unless a current variation opening exists in the app" (OD-2026-10-08-010, ruling 7).
  - The output also needs a declared conversion to reach 4:4:4.
  - See question 1.
- **Avatars** (CAP-W-013).
  - Jason's "w-013 it could be an avatar" (OD-2026-12-15-001) allows an avatar to show a child.
  - The same record says building one needs its own lane and his go.
  - An avatar that draws a person would also meet rule 2.
  - Not asked now; it is a separate item for Jason with mocks.
- **Anything outside the app**, such as promo video or Facebook graphics. This needs Jason's own yes.

## Steps after GO

Each step gets a STEP line with the running spend before it starts.

1. **Shapes.** One image at 16:9 and one at 9:16, to learn their pixel sizes. About $0.08.
2. **Make round 1.** A, then B, then C, in the playground, or by script once Jason's key is in place.
   - Each kept picture is looked at full size (rule 6) and its prompt recorded (rule 7).
   - Round 1 should total about $3.50 and is capped at $10.
3. **Mocks.**
   - The chosen pictures are placed into pictures of the real screens at 390 x 844 and 820 x 1180, in `Documents\PPBF-overwatch\app-design\vis1\`.
   - Jason picks: "Yes, as mocked" or changes.
4. **Build after his pick,** in small PRs of about 400 lines or fewer outside tests, each with:
   - a test that every named picture exists on disk and stays under its byte budget;
   - alt text, or `alt=""` for decoration;
   - before and after pictures.
   - VIS-1 a: the path marks. VIS-1 b: the empty states. VIS-1 c: the materials, if picked.

## Questions

**QUESTION FOR App Overwatch: does Jason's credit ruling (OD-2026-12-15-004) count as the "current variation opening" for new plates (OD-2026-10-08-010, ruling 7)?**
- **A (recommended):** No, not for round 1. Plates stay out, and the question goes to Jason after round 1 with a sample.
- **B:** Yes. Add plate variations for the floor and office rooms through a declared 4:4:4 conversion.

*Plain English:* an old ruling said no new room backgrounds unless there's a reason in the app. I'd leave the backgrounds alone for now and use the credit on the smaller pictures first.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (OD-2026-10-08-010, OD-2026-10-02-001) and App Overwatch's records draft (OD-2026-12-15-001, -004).

**QUESTION FOR App Overwatch: may non-plate pictures be converted to WebP at their shown size, declared in the folder's README with the original kept outside the repo?**
- **A (recommended):** Yes, declared as rule 10 says.
- **B:** No. Commit the 1024 px JPEG as received, about 500 KB each.

*Plain English:* the pictures come out about half a megabyte each. Shrinking them to the size the screen shows makes the app load faster on a phone. Nothing in the picture changes.

Checked, not answered in: `AGENT_KERNEL.md` "Binary assets (plates)" (covers plates only) and `apps/web/public/class-board/README.md` (copied byte for byte).

## Test-image log

| # | Date (UTC) | Model, shape, size | Prompt | Result |
|---|---|---|---|---|
| 1 | 2026-12-16 02:30 | Image 2.0, 1:1, 1k, 1 image | "Close-up texture of worn dark brown leather, like an old boxing heavy bag, soft warm light from the side, even and calm, no text, no letters, no logos, no people." | Looked at full size: plain leather, no lettering, faces or logos. Kept outside the repo; not for the app. |
