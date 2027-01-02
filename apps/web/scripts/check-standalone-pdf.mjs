// Reads a made-up two-page PDF with nothing but what `next build` packed, for each
// route that loads the PDF reader. Run after the build.
// Why: next.config.ts, PDF_READER_FILES.
//
// The read loads the canvas binary of the machine it runs on. The image is Alpine
// and loads the musl one, so that one is looked for by name.
//
// The files are copied out of the checkout first. Inside it, Node finds a package
// the build left out in the repository's node_modules and the check passes wrongly.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(app, '..', '..');
const standalone = path.join(app, '.next', 'standalone');

// The reader, used as libraryPdfText.ts uses it. Runs inside the copy, and refuses
// to load any file from outside it.
const READ = `
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
const copy = pathToFileURL(process.env.COPY + '/').href;
registerHooks({ resolve(specifier, context, next) {
  const found = next(specifier, context);
  if (found.url.startsWith('file:') && !found.url.startsWith(copy)) throw new Error('resolved outside the copy: ' + found.url);
  return found;
} });
const { PDFParse } = await import('pdf-parse');
const parser = new PDFParse({ data: readFileSync(0) });
for (const num of [1, 2]) {
  const { total, pages } = await parser.getText({ partial: [num] });
  if (total !== 2 || !pages[0].text.includes('Made-up page ' + num)) throw new Error('page ' + num + ' was not read');
}
await parser.destroy();
`;

if (!existsSync(standalone)) throw new Error(`No standalone output at ${standalone}. Run the build first.`);

const fixture = spawnSync(process.execPath, [path.join(app, 'src/server/pilot/libraryPdfFixture.mjs')], {
  input: JSON.stringify(['Made-up page 1', 'Made-up page 2']),
  encoding: 'utf8',
});
if (fixture.status !== 0) throw new Error(`Could not make the test PDF:\n${fixture.stderr}`);

for (const route of ['pdf-text', 'archive-original']) {
  const traceFile = path.join(app, '.next/server/app/api/pilot/shadow/library', route, 'route.js.nft.json');
  const copy = realpathSync(mkdtempSync(path.join(tmpdir(), 'standalone-pdf-')));
  let packedForAlpine = false;
  try {
    // Only the packages this route's own trace lists, taken from the standalone output.
    for (const entry of JSON.parse(readFileSync(traceFile, 'utf8')).files) {
      const file = path.relative(repo, path.resolve(path.dirname(traceFile), entry));
      const packed = path.join(standalone, file);
      if (file.includes('node_modules') && existsSync(packed)) {
        cpSync(packed, path.join(copy, file), { recursive: true });
        packedForAlpine ||= /canvas-linux-x64-musl\/[^/]+\.node$/.test(file);
      }
    }
    const cwd = path.join(copy, 'apps/web');
    mkdirSync(cwd, { recursive: true });
    const read = spawnSync(process.execPath, ['--input-type=module', '-e', READ], {
      cwd,
      env: { COPY: copy },
      input: Buffer.from(fixture.stdout, 'base64'),
      encoding: 'utf8',
    });
    if (read.status !== 0 || !packedForAlpine) {
      console.error(read.stderr);
      if (!packedForAlpine) console.error('The canvas binary that Alpine loads (canvas-linux-x64-musl) is not packed.');
      console.error(`FAIL: /api/pilot/shadow/library/${route} cannot read a PDF with the files the build packed.`);
      console.error('See outputFileTracingIncludes in apps/web/next.config.ts.');
      process.exitCode = 1;
    } else {
      console.log(`ok: ${route} reads a PDF with the packed files alone`);
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
