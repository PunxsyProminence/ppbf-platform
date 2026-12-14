// Writes design-system/components/class-board.html from the class board parts.
// Run from the repo root: npx tsx apps/web/scripts/build-class-board-specimen.tsx
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { specimenHtml } from '../components/class-board/specimen';

const out = join(__dirname, '..', '..', '..', 'design-system', 'components', 'class-board.html');
writeFileSync(out, specimenHtml());
console.log(`wrote ${out}`);
