/**
 * The looks and where a device keeps its choice. NOT a client module: the root
 * layout builds a script out of these on the server (houseLookScript.ts), and
 * anything a server file imports from a 'use client' module arrives there as
 * undefined.
 */
export type RoomLook = 'old' | 'new';

/**
 * What has a new look, and what everybody sees of it: `house` is every page's
 * walls, paper and lettering, the rest are rooms rebuilt on top of that.
 *
 * A finished room goes live right away: the pull request that brings it sets it to
 * 'new' (Jason, 2026-12-28: "let it go live right away not turn off or on"). No
 * page offers people a choice of looks. 'old' is a room nobody has rebuilt yet;
 * setting one back to 'old' is the quick way to undo it.
 *
 * HOW A ROOM IS REBUILT (nothing in this folder, and no shared sheet, is edited):
 *  1. Draw the new layout as a component of its own, with a `.module.css` of its
 *     own. The page's reads, actions, refusals and guards stay where they are and
 *     are handed to it, as app/coach/drills/page.tsx does for the cabinet.
 *  2. Where the page draws, choose: useRoomLook('coachHome') === 'new'. A page the
 *     server renders uses <RoomSwitch>. The old drawing stays whole.
 *  3. Stand on the house look: its wall, .btn, .badge, .alert, .mat-paper, fields
 *     and tables are drawn already. What the room draws itself goes inside
 *     `data-own`, where buttons and fields are the room's to draw too, and only
 *     tags and stamps keep the house look. Its own sheet of paper says `data-paper`.
 *     Write a link's own colour with its class twice, at rest and under the pointer
 *     (.tile.tile, .tile.tile:hover): the family and public pages colour links
 *     harder than one class does. Put the room in a <div> of its own, inside the
 *     one a page may already have (.ge-family > div has no ground or border), and
 *     its pictures beside its sheet, not in public/look.
 *  4. While you build, leave it 'old' here and look at it with ?look=try. The last
 *     commit sets it to 'new'.
 */
export const LOOK_FOR_EVERYBODY = {
  house: 'new',
  drills: 'new',
  coachHome: 'new',
  classTimer: 'new',
  athleteCorner: 'new',
  checkIn: 'new',
  familyHome: 'new',
  frontWindow: 'new',
  signIn: 'new',
  frontDesk: 'new',
  safetyDesk: 'new',
  schedule: 'new',
  gearStore: 'new',
  donate: 'new',
  myCard: 'new',
  wallNames: 'new',
  officeHome: 'new',
  myFilm: 'new',
  bookshelf: 'new',
  coachPlans: 'new',
  athleteBook: 'new',
  goodWork: 'new',
  coachCards: 'new',
  backOffice: 'new',
  boardRoom: 'new',
  gymSetup: 'new',
  gearDesk: 'new',
  filmRoom: 'new',
  filmIt: 'new',
  athleteFiles: 'new',
  attendanceBook: 'new',
  noticeBoard: 'new',
  myProfile: 'new',
  helpDesk: 'new',
  myWorkspace: 'new',
  lockers: 'new',
  headGame: 'new',
  visualization: 'new',
  firstTimeIn: 'new',
  coachGroups: 'new',
  onePercent: 'new',
  stoppedComing: 'new',
  testDay: 'new',
  attemptLog: 'new',
  keyBoard: 'new',
  doorRegister: 'new',
  suggestionBox: 'new',
  sayings: 'new',
  floorHours: 'new',
  helpers: 'new',
  coachCover: 'new',
  operations: 'new',
  awayDays: 'new',
  assessments: 'new',
  sessionScripts: 'new',
  filmLibrary: 'new',
  familyFilm: 'new',
  passbookGaps: 'new',
  gettingHere: 'new',
  houseRules: 'new',
  myBlocks: 'new',
  childsPath: 'new',
  allGyms: 'new',
  platformDesk: 'new',
  grants: 'new',
  boardSeats: 'new',
  myPapers: 'new',
  myPath: 'new',
  coachGrowth: 'new',
  chalkTalk: 'new',
  gearPegs: 'new',
  figures: 'new',
  transferCheck: 'new',
  paperwork: 'new',
  contentImport: 'new',
  evidence: 'new',
  redString: 'new',
  retroLab: 'new',
  cornerNotes: 'new',
  coachPath: 'new',
  trainingPlan: 'new',
  programPhases: 'new',
  callers: 'new',
  adultPath: 'new',
  boilerRoom: 'new',
  simulator: 'new',
  auditTrail: 'new',
  researchDesk: 'new',
  cornerWork: 'new',
  portraits: 'new',
  learningRules: 'new',
  calibrationDesk: 'new',
  decisionLoop: 'new',
  teachShadow: 'new',
  teachCut: 'new',
  labellingTablet: 'new',
  labelAgreement: 'new',
  trainingExport: 'new',
  ringCorner: 'new',
  wireDesk: 'new',
  printRoom: 'new',
  chalkBoards: 'new',
  stampCounter: 'new',
  boardTotals: 'new',
  waitingBell: 'new',
  shadowReviews: 'new',
  shadowDesk: 'new',
} as const satisfies Record<string, RoomLook>;
export type LookRoom = keyof typeof LOOK_FOR_EVERYBODY;

/**
 * What a device can ask for, once, for the whole building, with `?look=` on any
 * address (for whoever builds or checks a room; no page says so): 'old' everywhere; 'new', which is what everybody sees; or 'try',
 * which is that and every room still at 'old' above.
 */
export type LookAsked = RoomLook | 'try';
export const LOOK_KEY = 'ppbf.look';
export const isLookAsked = (value: unknown): value is LookAsked => value === 'old' || value === 'new' || value === 'try';

/** The look a room wears on a device that asked for `asked`, or never asked. */
export function lookOf(room: LookRoom, asked: LookAsked | null): RoomLook {
  if (asked === 'old') return 'old';
  return asked === 'try' ? 'new' : LOOK_FOR_EVERYBODY[room];
}
