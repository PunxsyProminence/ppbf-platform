import fs from 'node:fs';
import path from 'node:path';

/**
 * Which screens may decide a portrait, and through which route.
 *
 * Two routes can move a portrait out of 'pending_review':
 *
 *   api/pilot/admin/portrait-review   lists the whole gym's queue and decides,
 *                                     organization admin only. Called by
 *                                     /admin/portrait-review.
 *
 *   api/pilot/profile/photo/review    admits organization admin, every coach
 *                                     of the athlete's gym (coach_of_subject)
 *                                     and self. Called by /coach/portrait-review
 *                                     and nothing else.
 *
 * HISTORY. On 2026-08-29 the owner decided portrait review stays admin-only and
 * no coach-facing surface is built (this file was then
 * portraitReviewStaysAdminOnly.test.ts and asserted the broader route had no
 * screen). Since then he ruled that a coach must look at a child's portrait
 * before releasing it (OD-2026-10-09-002) and that every coach of the gym is in
 * a minor's photo circle (OD-2026-10-12-016 status note Q5). On 2026-12-03 he
 * answered "A: Build the coach screen (Recommended)" (OD-2026-12-03-015), which replaces the
 * 2026-08-29 decision for the screen (lane PRIV). The rules the screen runs on
 * are the route's, unchanged; the last test below holds them.
 *
 * What this still guards: the admin console stays on the admin route (the two
 * paths are one segment apart and look identical on screen), the only screen
 * on the broader route is the coach's and it is gated to coaches, both doors
 * stay reachable, and the broader route's role line and reviewer expression
 * still read exactly as they did (an added or dropped clause fails here). It
 * reads source text, so it cannot see behaviour: what the gate admits and
 * refuses, the look before a release included, is held by
 * profilePhotoReviewRoute.atomicity.test.ts.
 */

const webRoot = path.resolve(__dirname, '../../..');

/**
 * Every file that could call an API, excluding the routes themselves, tests
 * and runtime-probe manifests (naming a path in a fixture is not a door).
 */
function callerSources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (['node_modules', '.next', '.git'].includes(entry.name)) continue;
        if (full === path.join(webRoot, 'app', 'api')) continue;
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx|mjs|js)$/.test(entry.name)) continue;
      if (entry.name.includes('.test.')) continue;
      if (entry.name.endsWith('.manifest.mjs')) continue;
      out.push(full);
    }
  };
  walk(webRoot);
  return out;
}

const sources = callerSources().map((file) => ({
  file: path.relative(webRoot, file),
  code: fs.readFileSync(file, 'utf8'),
}));

const COACH_SCREEN = path.join('app', 'coach', 'portrait-review', 'page.tsx');
const ADMIN_SCREEN = path.join('app', 'admin', 'portrait-review', 'page.tsx');

describe('portrait review doors', () => {
  it('scanned a plausible number of files, so the assertions below are not vacuous', () => {
    expect(sources.length).toBeGreaterThan(200);
    expect(sources.some((source) => source.code.includes('/api/pilot/admin/portrait-review'))).toBe(true);
  });

  it('gives the broader route exactly one screen: the coach screen', () => {
    const callers = sources
      .filter((source) => source.code.includes('/api/pilot/profile/photo/review'))
      .map((source) => source.file);

    expect(callers).toEqual([COACH_SCREEN]);
  });

  it('gates the coach screen to coaches and nobody else', () => {
    const screen = sources.find((source) => source.file === COACH_SCREEN);
    expect(screen).toBeDefined();
    expect(screen?.code).toContain("<RoleSessionGate allowedRoles={['coach']}>");
    // It looks through the review-only route that records the look, never the
    // released read path.
    expect(screen?.code).toContain('/api/pilot/admin/portrait-review/photo/');
    // Any profile/photo path but the decision itself is the released read path.
    expect(screen?.code).not.toMatch(/\/api\/pilot\/profile\/photo\/(?!review\b)/);
  });

  it('keeps the admin console pointed at the admin route, not the broader one', () => {
    const console_ = sources.find((source) => source.file === ADMIN_SCREEN);
    expect(console_).toBeDefined();
    expect(console_?.code).toContain('/api/pilot/admin/portrait-review');
    expect(console_?.code).not.toContain('/api/pilot/profile/photo/review');
  });

  it('keeps both doors reachable, each for its own role', () => {
    const buildingMap = sources.find((source) => source.file.endsWith(path.join('components', 'buildingMap.ts')));
    expect(buildingMap).toBeDefined();
    expect(buildingMap?.code).toMatch(/href: '\/admin\/portrait-review',[^\n]*roles: \['admin'\]/);
    expect(buildingMap?.code).toMatch(/href: '\/coach\/portrait-review',[^\n]*roles: \['coach'\]/);
  });

  it("leaves the broader route's gate as it was", () => {
    const route = fs.readFileSync(
      path.join(webRoot, 'app/api/pilot/profile/photo/review/route.ts'),
      'utf8',
    );
    expect(route).toContain("requireRole(principal, ['organization_admin', 'admin', 'coach'])");
    // The whole reviewer expression, to its semicolon: a clause added to it
    // (another relationship) or taken from it fails here.
    expect(route).toMatch(
      /const mayReview = isOrganizationAdminRole\(principal\.role\)\s*\|\| relationship === 'coach_of_subject'\s*\|\| relationship === 'self';/,
    );
    // The look before a non-self release is the rule the coach screen rests on.
    expect(route).toContain("decision === 'release' && relationship !== 'self'");
    expect(route).toContain("'portrait_review_image_viewed'");
  });
});
