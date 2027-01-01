# Class board pictures

The pictures behind the coach's class board (CHALKBOARD-1). They were cut from
a generated picture made for this app, delivered on branch
`overwatch/lane-briefs` in `docs/lane-briefs/chalkboard/pieces/` and copied
here byte for byte (no re-encode). No picture has words or numbers in it; every
word on the board is live text from `apps/web/components/class-board/words.ts`.

They are not room plates: the plate laws (`AGENT_KERNEL.md`, "Binary assets
(plates)") cover the JPEG room plates in `public/plates/`, and these are WebP
textures and props. Each one is named once, as a custom property at the top of
`design-system/current/ppbf-class-board.css`, so swapping a picture is one edit.
The drill cabinet hangs the same `wood-wall.webp`
(`apps/web/app/coach/drills/DrillCabinet.module.css`).

| File | What it is | Size (px) | Bytes |
|---|---|---|---|
| `wood-wall.webp` | Wood plank wall behind the board | 1334 x 1104 | 28,174 |
| `board-frame.webp` | Wooden picture frame, used as a border image | 640 x 640 | 4,978 |
| `slate.webp` | Chalk slate the board is written on | 1488 x 768 | 9,422 |
| `paper-strip-and-tag.webp` | Aged paper, used for the safety tags, name tags and alert row | 848 x 218 | 4,062 |
| `brass-plate-button.webp` | Brass plate, the big Start / Next button and the phone's clock bar | 1200 x 240 | 16,188 |
| `brass-dial.webp` | Brass dial housing behind each gauge | 400 x 370 | 14,020 |
| `bag-plain.webp` | Leather bag, nothing waiting | 485 x 365 | 16,240 |
| `bag-yellow.webp` | Leather bag, something waiting | 485 x 365 | 20,052 |
| `bag-red.webp` | Leather bag, a safety item waiting | 485 x 365 | 16,282 |
| `notice-1.webp` | Pinned paper notice | 379 x 446 | 10,850 |
| `notice-2.webp` | Pinned paper notice | 379 x 475 | 10,798 |
| `notice-3.webp` | Pinned paper notice | 370 x 470 | 10,032 |
