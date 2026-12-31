/**
 * @jest-environment jsdom
 */

// WHAT IS KEPT UP WHILE THE REST OF THE GYM WEARS: nothing about somebody's health, safety or
// consent, and no warning, may look neglected. And what wears keeps its own marks for as
// long as it is there. How the marks are drawn is wallWear.test.tsx.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

import { HEALTH } from './wear/kept';
import { staysClean } from './wear/marks';
import { OWN_BRASS, OWN_CARDS, OWN_FRAMES, OWN_SHEETS, OWN_STEEL, stamp, WAYS } from './wear/stamp';

const WEB = path.join(__dirname, '../..');

/* ------------------------------------------------------- in the sources: every sheet there is */

/** What an identifier says, in words: AthleteCyclePanel, training_hold and sleep-trend are three things to read. */
const inWords = (code: string) => code.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/([a-z])-(?=[a-z])/g, '$1 ');
const HOUSE_SHEET = /(?:^|[\s'"`{])(?:mat-leather(?:--raised|--worn)?|mat-paper|mat-wood|pap|note-torn|tile|stat|chalkboard)(?=$|[\s'"`$}])/;
const OWN = [...OWN_SHEETS, ...OWN_CARDS, ...OWN_FRAMES, ...OWN_BRASS, ...OWN_STEEL, ['CoachHome', 'door'], ['CoachHome', 'tag'], ['AthleteCornerRoom', 'pad']];

/** Everything that wears (stamp.ts) but a button, whose words come with it, in a file whose code speaks of one of these things and that does not say `data-kept`: on itself, on what it stands on, or on something on it. */
function unmarked(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const own = new Map([...text.matchAll(/import (\w+) from '[^']*\/(\w+)\.module\.css'/g)].map(([, name, sheet]) => [sheet, name]));
  // Classes are often put together once, at the top, and used by name.
  const named = new Map<string, string>(); const found: string[] = [];
  const names = (node: ts.Node) => { if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) { const is = node.initializer.getText(); if (is.length < 400 && /['"`]/.test(is)) named.set(node.name.text, is); } ts.forEachChild(node, names); };
  names(source);
  /** The code of a part, without what is said about it in comments and without what a press does. */
  const said = (node: ts.Node): string => {
    if ((ts.isJsxAttribute(node) && /^on[A-Z]/.test(node.name.getText())) || (ts.isJsxExpression(node) && !node.expression)) return '';
    const children: ts.Node[] = []; ts.forEachChild(node, (child) => { children.push(child); });
    return children.length ? children.map(said).join(' ') : node.getText();
  };
  const walk = (node: ts.Node, on: 'nothing' | 'a sheet') => {
    let standsOn = on;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const { properties } = (ts.isJsxElement(node) ? node.openingElement : node).attributes;
      const called = (name: string) => properties.some((one) => ts.isJsxAttribute(one) && one.name.getText() === name);
      if (called('data-kept') || called('data-session-bar')) return;
      let classes = properties.filter((one) => ts.isJsxSpreadAttribute(one) || one.name.getText() === 'className').map((one) => one.getText()).join(' ');
      for (const [name, is] of named) if (new RegExp(`\\b${name}\\b`).test(classes)) classes += ` ${is}`;
      const isSheet = HOUSE_SHEET.test(classes) || OWN.some(([sheet, name]) => own.has(sheet) && new RegExp(`\\b${own.get(sheet)}\\.${name}\\b`).test(classes));
      if (isSheet && on === 'nothing') {
        standsOn = 'a sheet';
        const words = inWords(said(node));
        // A mark on something it holds does for the whole of it (stamp.ts).
        const [word] = words.match(HEALTH) ?? [];
        if (word && !/\bdata kept\b/.test(words)) found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${word}`);
      }
    }
    ts.forEachChild(node, (child) => walk(child, standsOn));
  };
  walk(source, 'nothing');
  return found;
}

describe('every sheet in the app that speaks of health, safety or consent', () => {
  const files = ['components', 'app'].flatMap((top) => (readdirSync(path.join(WEB, top), { recursive: true }) as string[]).map((file) => path.join(top, file).replaceAll('\\', '/')))
    .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
    // A page that is clean from wall to wall needs no mark on its sheets.
    .filter((file) => !(file.startsWith('app/') && staysClean(`/${path.dirname(file).slice(4)}`)));

  it('says so in the markup, so that it is clean before its words have come', () => {
    expect(files.length).toBeGreaterThan(400);
    expect(files.flatMap((file) => unmarked(file, readFileSync(path.join(WEB, file), 'utf8')))).toEqual([]);
  }, 60_000);

  it('is found when somebody writes a new one', () => {
    const page = (inside: string, on = "<section className=\"mat-paper p-4\">") => unmarked('new.tsx', `const PANEL = 'mat-leather p-4';\nimport s from './GearDesk.module.css';\nexport default () => <main>${on}${inside}</section></main>;`);
    for (const inside of ['<h3>Safeguarding</h3>', '<p>Coach authorization required</p>', '<h3>Knockout counts</h3>', '<AthleteCyclePanel />', '<p>{row.sleep_hours}</p>', '<p>When were you last sick?</p>', '<label>Medication</label>', '<EmergencyContacts of={athlete} />', '{active.training_hold && <p>Talk to your coach</p>}']) expect([inside, page(inside).length]).toEqual([inside, 1]);
    for (const on of ['<section className={PANEL}>', '<section className={`${PANEL} mt-4`}>', "<section className={open ? 'tile' : 'stat'}>", '<section className={s.card}>', '<section className="chalkboard p-4">']) expect([on, page('<h3>Injury Flags</h3>', on).length]).toEqual([on, 1]);
    expect(page('<h3>Injury Flags</h3>', '<section data-kept="" className="mat-paper">')).toEqual([]);
    expect(page('<div data-kept=""><h3>Injury Flags</h3></div>')).toEqual([]);
    // An ordinary one: what a comment says and what a press does are not on the sheet.
    for (const inside of ['<h3>Class tonight</h3><p>Hold the jab. The gym holds two bags.</p>', '{/* not the injury list */}<h3>Bags</h3>', '<button onClick={() => setPain(null)}>Go</button>']) expect([inside, page(inside)]).toEqual([inside, []]);
  });

  it.each([
    'components/RefusalStamp.tsx', 'components/SafetyAttentionBadge.tsx', 'components/MedicalRestrictionNotice.tsx', 'components/MedicalRestrictionsPanel.tsx', 'components/TrainingHoldBanner.tsx', 'components/PastTrainingHolds.tsx',
    'components/PainReportsPanel.tsx', 'components/PainNoteReader.tsx', 'components/MyInjuries.tsx', 'components/ReturnPlanBlock.tsx', 'components/AthletePhysicalsPanel.tsx', 'components/SparringIncidentsPanel.tsx', 'components/SparringSymptomCheck.tsx',
    'components/SessionContactLevels.tsx', 'components/MinorLimitsPanel.tsx', 'components/AthleteMediaConsentPanel.tsx', 'components/UsabMembershipPanel.tsx', 'components/BoutRecordsPanel.tsx', 'components/AthleteNutritionLog.tsx', 'components/AthleteCheckInPanel.tsx',
    // The Morning check on the gym office; the Safety & Consent card on the family home; what needs a coach.
    'components/GymOfficeSafetyStrip.tsx', 'components/ParentHub.tsx', 'components/FamilyFridge.tsx', 'components/CoachNeedsYouStrip.tsx', 'components/CoachHomeBoard.tsx', 'app/shadow/scout/page.tsx',
  ])('is marked in %s, also where it is no sheet of its own', (file) => {
    expect(readFileSync(path.join(WEB, file), 'utf8')).toMatch(/\bdata-kept=""/);
  });

  it.each([
    ['components/AthleteWorkspace.tsx', ['Pain/Soreness Report', 'Soreness Details', '<AthleteCyclePanel />', '<AthleteMediaConsentPanel']],
    ['components/CoachWorkspace.tsx', ['>Injury Flags<', '>Wellness Check-In<']],
  ])('is marked round each of these in %s', (file, parts) => {
    const text = readFileSync(path.join(WEB, file), 'utf8');
    // The last sheet that is opened before it says it is kept.
    for (const part of parts) { const before = text.slice(0, text.lastIndexOf(part)); const sheet = before.slice(Math.max(before.lastIndexOf('className={PANEL'), before.lastIndexOf('mat-leather')) - 220); expect([part, sheet.includes('data-kept=""')]).toEqual([part, true]); }
  });
});

/* ------------------------------------------------------------ on the page: what is marked */

/** What a browser says of the size of each sheet, by hand. */
let told: (width: number, height: number) => void = () => {};
beforeEach(() => {
  const watched = new Set<Element>();
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    constructor(tell: (entries: unknown[]) => void) { told = (inlineSize, blockSize) => tell([...watched].map((target) => ({ target, borderBoxSize: [{ inlineSize, blockSize }] }))); }
    observe(one: Element) { watched.add(one); }
    unobserve(one: Element) { watched.delete(one); }
    disconnect() { watched.clear(); }
  };
});
let stop = () => {};
afterEach(() => { stop(); stop = () => {}; document.body.innerHTML = ''; });
/** What has been asked for, to be drawn. */
let needed: string[] = [];
function open(inside: string) {
  document.body.innerHTML = `<div data-room="floor"><main>${inside}</main></div>`;
  needed = [];
  stop = stamp(document.querySelector<HTMLElement>('[data-room]')!, 'floor', (mark) => { needed.push(mark); });
}
const main = () => document.querySelector('main')!;
/** What the browser has been told of by now is looked at. */
const settle = () => new Promise((done) => { setTimeout(done, 0); });
const worn = () => Object.fromEntries([...document.querySelectorAll('[data-worn]')].map((one) => [one.id || one.textContent, one.getAttribute('data-worn')]));
const paper = (id: string, title: string, inside = '') => `<section class="mat-paper" id="${id}"><h3>${title}</h3>${inside}</section>`;

describe('what is worn', () => {
  it('is every loose sheet and its buttons, and not what is printed on a sheet, the bar, or a page', () => {
    open(`<header class="mat-leather" data-session-bar="" id="bar"><a class="btn" id="out">Logout</a></header>${paper('one', 'Class tonight', '<div class="mat-paper" id="in">a box</div><a class="btn" id="go">Go</a><button class="btn btn--danger" id="off">Delete</button>')}<div class="tile" id="two">Bags</div>`);
    expect(Object.keys(worn())).toEqual(['one', 'go', 'two']);
    expect(worn()).toEqual({ one: expect.stringMatching(/^sheet-[0-6]$/), go: expect.stringMatching(/^button-[0-2]$/), two: expect.stringMatching(/^sheet-[0-6]$/) });
    expect(new Set([worn().one, worn().two]).size).toBe(2);
  });

  it('keeps its marks whatever is opened, added or taken away beside it', async () => {
    open(['Class tonight', 'Bags', 'Ropes', 'Mitts', 'Ring', 'Your week', 'Goals', 'The wall'].map((title, i) => paper(`s${i}`, title)).join(''));
    const before = worn();
    expect(Object.keys(before)).toHaveLength(8);
    main().insertAdjacentHTML('afterbegin', paper('new', 'Then and now') + paper('newer', 'News'));
    document.getElementById('s3')!.insertAdjacentHTML('afterend', paper('between', 'Drills'));
    document.getElementById('s5')!.remove();
    document.getElementById('s2')!.querySelector('h3')!.textContent = 'Ropes (4)';
    await settle();
    const now = worn();
    for (const id of ['s0', 's1', 's2', 's3', 's4', 's6', 's7']) expect([id, now[id]]).toEqual([id, before[id]]);
    // What has come is worn too, and unlike the ones beside it.
    expect(now.new).toMatch(/^sheet-/);
    expect(new Set([now.newer, now.s0, now.new]).size).toBe(3);
    expect(new Set([now.between, now.s3, now.s4]).size).toBe(3);
  });

  it('comes back the same when it is shut and opened again', async () => {
    open(paper('one', 'Class tonight') + paper('two', 'Bags'));
    const before = worn();
    document.getElementById('two')!.remove();
    await settle();
    main().insertAdjacentHTML('beforeend', paper('two', 'Bags'));
    await settle();
    expect(worn()).toEqual(before);
  });

  it('differs from the five before it, also where all are called alike', () => {
    open(Array.from({ length: 30 }, (_, i) => paper(`s${i}`, 'Demo item')).join(''));
    const ways = Object.values(worn());
    expect(ways).toHaveLength(30);
    ways.forEach((way, i) => expect([i, ways.slice(Math.max(0, i - 5), i).includes(way)]).toEqual([i, false]));
    expect(new Set(ways).size).toBe(WAYS);
  });

  it('is told how wide it is, and is not worn at all where nothing would fit', () => {
    open(paper('one', 'Class tonight'));
    const fit = () => document.getElementById('one')!.getAttribute('data-worn-fit');
    for (const [width, height, is] of [[1186, 92, 'wide'], [323, 92, 'narrow'], [100, 92, ''], [323, 40, '']] as const) { told(width, height); expect([width, height, fit()]).toEqual([width, height, is]); }
  });

  it('asks for the picture of each thing that is worn: a sheet once its width is known, for that width, and nothing for what is clean', async () => {
    open(`${paper('one', 'Class tonight', '<a class="btn" id="go">Go</a>')}<div class="chalkboard" id="two">Bags</div>${paper('three', 'Injuries')}`);
    const { one, go, two } = worn();
    expect([...needed].sort()).toEqual([go, two].sort());
    told(323, 92);
    told(323, 40); // too low for any
    told(1186, 92);
    expect(needed.slice(2)).toEqual([`${one}/narrow`, `${one}/wide`]);
    main().insertAdjacentHTML('beforeend', paper('four', 'News'));
    await settle();
    told(323, 92);
    expect(needed.slice(4)).toEqual([`${one}/narrow`, `${worn().four}/narrow`]);
  });

  it('listens to nothing once the wear is gone', async () => {
    open(paper('one', 'Class tonight'));
    stop();
    main().insertAdjacentHTML('beforeend', paper('two', 'Bags'));
    told(323, 92);
    await settle();
    expect(worn()).toEqual({});
    expect(document.querySelectorAll('[data-worn-fit]')).toHaveLength(0);
  });

  it('is left as it was found when the wear goes', () => {
    open(paper('one', 'Class tonight', '<a class="btn">Go</a>'));
    const found = '<section class="mat-paper" id="one"><h3>Class tonight</h3><a class="btn">Go</a></section>';
    expect(main().innerHTML).not.toBe(found);
    stop();
    expect(main().innerHTML).toBe(found);
  });
});

describe('what is kept clean on a page that wears', () => {
  it.each([
    ['a part that says so', '<section data-kept=""></section>'],
    ['the medical stop', '<span class="badge badge--locked">Stop</span>'],
    ['a restriction', '<span class="badge badge--restricted">Stop</span>'],
    ['a warning', '<div class="alert alert--warning"></div>'],
    ['a critical notice', '<div class="alert alert--critical"></div>'],
    ['words in the colour of a warning', '<p class="text-[color:var(--restricted-ink)]">Not saved</p>'],
    ...['Pain', 'Injuries', 'How sore are you?', 'Symptoms', 'Concussion', 'KO losses', 'Knocked out', 'Weight class', 'Sleep', 'Wellness', 'My cycle', 'Medication', 'Supplements', 'Emergency contact', 'Photo consent', 'Waivers', 'Training hold', 'Holds expiring', 'Restrictions', 'How I feel today', 'Readiness Alerts', 'Safeguarding', 'Open sparring', 'Conditioned contact', 'Light technical contact in 2 of 5 blocks', 'Coach authorization required'].map((words) => [`the words "${words}"`, `<dl><dt>${words}</dt><dd>0</dd></dl>`]),
    ...['/parent/safety', '/parent/consent', '/admin/waiver-status', '/coach/medical-restrictions', '/coach/injuries', '/coach/sparring-caps', '/admin/compliance-center', '/admin/escalations', '/coach/athlete-limits', '/coach/credentials'].map((to) => [`a way to ${to}`, `<a href="${to}">Open</a>`]),
  ])('is a sheet with %s on it, and the buttons on that sheet', (_what, inside) => {
    open(paper('one', 'Today', `${inside}<a class="btn" id="go">Go</a>`) + paper('two', 'Bags'));
    expect(Object.keys(worn())).toEqual(['two']);
  });

  it.each([
    ['a notice', '<div class="alert mat-paper">On</div>'], ['something that is called out', '<div role="alert" class="mat-paper">On</div>'], ['a sheet inside a part that is kept', '<section data-kept=""><div class="mat-paper">On</div></section>'],
    ['a sheet inside a notice', '<div class="alert"><div class="mat-paper">On</div></div>'], ['a sheet that leads to safety', '<a href="/coach/athlete-safety" class="tile">On</a>'], ['a sheet that is called for it', '<section class="mat-paper" aria-label="Pain reports">On</section>'],
    ['a button that is about it', '<button class="btn">Report pain or soreness</button>'], ['a button that leads there', '<a class="btn" href="/coach/injuries">Open</a>'],
  ])('is %s', (_what, inside) => {
    open(inside);
    expect(worn()).toEqual({});
  });

  it('is a board with somebody\'s reading on it, frame and all, and not the board beside it', () => {
    open('<div class="chalkboard" id="one"><h3>Readiness</h3><p>Demo Athlete: 4 of 10</p></div><div class="chalkboard" id="two"><h3>Next session</h3></div>');
    expect(Object.keys(worn())).toEqual(['two']);
  });

  it('is that board from then on when the readings come later, as when it opens on them', async () => {
    const readings = '<section><h3>Readiness</h3><p>Demo Athlete: 4 of 10</p></section>';
    for (const board of ['<div class="chalkboard" id="one"><p>Tonight</p></div>', '<div class="CoachHome-module__x__slate" id="one"><p>Tonight</p></div>']) {
      open(board);
      expect(Object.keys(worn())).toEqual(['one']);
      document.getElementById('one')!.innerHTML = readings;
      await settle();
      expect(worn()).toEqual({});
      document.getElementById('one')!.innerHTML = '<p>Tonight</p>';
      await settle();
      expect(worn()).toEqual({});
      stop();
    }
  });

  it('is not an ordinary sheet', () => {
    for (const plain of ['', '<a href="/schedule">Open Schedule</a>', '<span class="badge badge--filed">Filed</span>', '<span class="badge badge--cleared">Done</span>', '<p role="alert">Not saved.</p>', '<p>Hold the jab. This gym holds itself to it.</p>', '<p>Painted boards, and the wall of names.</p>', '<p>Contact: No contact</p>', '<p>Contact us about the gym. Coaches are authorized by the gym.</p>']) {
      open(paper('one', 'Class tonight', plain));
      expect([plain, Object.keys(worn())]).toEqual([plain, ['one']]);
      stop();
    }
  });

  it.each([
    ['words that come later', (sheet: Element) => { sheet.insertAdjacentHTML('beforeend', '<p>Sprained wrist, an injury from Tuesday</p>'); }],
    ['a word that is changed for another', (sheet: Element) => { sheet.querySelector('h3')!.firstChild!.nodeValue = 'Symptoms'; }],
    ['a tag that comes later', (sheet: Element) => { sheet.insertAdjacentHTML('beforeend', '<p><span class="badge badge--restricted">!</span></p>'); }],
    ['a tag that turns', (sheet: Element) => { sheet.querySelector('.badge')!.className = 'badge badge--locked'; }],
    ['a way there that comes later', (sheet: Element) => { sheet.querySelector('a')!.setAttribute('href', '/coach/injuries'); }],
  ])('is a sheet from then on, with %s', async (_what, comes) => {
    open(paper('one', 'Today', '<span class="badge badge--filed">Filed</span><a class="btn" id="go" href="/schedule">Go</a>') + paper('two', 'Bags'));
    expect(Object.keys(worn())).toEqual(['one', 'go', 'two']);
    comes(document.getElementById('one')!);
    await settle();
    expect(Object.keys(worn())).toEqual(['two']);
    // And whatever comes on it after that.
    document.getElementById('one')!.insertAdjacentHTML('beforeend', '<a class="btn" id="more">More</a>');
    await settle();
    expect(Object.keys(worn())).toEqual(['two']);
  });
});
