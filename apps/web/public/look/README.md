# New-look pictures

Walls, papers and marks for the new look of every page
(`apps/web/app/house-look.css`). Nothing here loads unless a device asks for that
look (`?look=new`).

**No photograph is in any of them**, of the gym or of anyone. They were drawn for
this app by code: papers, tape, dirt, blood, coffee and torn corners from seamless
noise, and the walls rendered in Blender from textures drawn the same way. No
picture has words, numbers, people or a logo in it.

They are not room plates: the plate laws (`AGENT_KERNEL.md`, "Binary assets
(plates)") cover the JPEG room plates in `public/plates/`. These are WebP
textures, like `public/class-board/`, whose `wood-wall.webp` two rooms here share.

| Files | What they are |
|---|---|
| `wall-*.webp` | One wall per kind of room; `roomOf.ts` says which page stands in which room |
| `bone` `white` `manila` `kraft` `ledger` `news` | Card and paper stock, 512 px, tiles without a seam |
| `tape` | Cloth tape, the labels in the menu bar |
| `duct` `corner` `ring` `blood` `dirt` | What a sheet has picked up |

`apps/web/app/houseLookSheet.test.ts` fails if a picture is missing, unused or
over 70 KB.
