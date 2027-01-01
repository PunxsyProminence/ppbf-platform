import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { listBehaviourKeys, listBehaviourReadingsForEvaluation } from '@/src/server/pilot/behaviourObservations';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { listActiveLearningPolicies } from '@/src/server/pilot/learningPolicies';
import { activeStaffIds, pairDoubleReadShares, type PairDoubleReadShare } from '@/src/server/pilot/pairDoubleReadShare';
import { standingBars } from '@/src/server/pilot/patterns/fromStore';
import { staffNamesByAccount } from '@/src/server/pilot/staffNameLookup';
import { addGymDays, gymDayIso, parseInstantAsGymTime } from '@/src/lib/gymTime';

export const runtime = 'nodejs';

// HOW CLOSE THE CALLER'S OWN COACH PAIRS ARE TO THE DOUBLE-CODING SHARE
// (ALGO-PAIR-SHARE-WARN, PunxsyProminence/ppbf-platform#3005; audit SIA-27).
// Read only: the rule is the engine's and is not changed here
// (pairDoubleReadShare.ts).
//
// STAFF ONLY, the roles that read the pattern review (behaviour-patterns).
// Only pairs the caller is in, with a colleague who is still active staff of
// this gym. No athlete, account id, tap or verdict leaves; a behaviour's label,
// the colleague's name and two session counts do. The pattern review's own
// answer still carries no coach-pair figure.
//
// AS OF THE END OF THE LAST GYM DAY THAT HAS ENDED, like the review beside it:
// not live, so today's sessions are not in it.

const DOUBLE_READ_ROLES = ['coach', 'organization_admin', 'admin'] as const;

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DOUBLE_READ_ROLES]);
    const organizationId = principal.organizationId;

    // One instant for both, so the day named and the day counted cannot straddle gym midnight.
    const now = new Date();
    const asOfDay = gymDayIso(addGymDays(now, -1));
    const todayStart = parseInstantAsGymTime(`${gymDayIso(now)}T00:00:00`);
    if (!asOfDay || !todayStart) throw new Error('The gym day could not be read.');
    const asOf = new Date(todayStart.getTime() - 1).toISOString();

    const { notEvaluated, bars, bar, calibration } = standingBars(await listActiveLearningPolicies(organizationId));
    const found: { behaviour: string; share: PairDoubleReadShare }[] = [];
    if (bar && calibration) {
      for (const key of await listBehaviourKeys(organizationId)) {
        const gymReadings = await listBehaviourReadingsForEvaluation(organizationId, key.behaviour_key);
        for (const share of pairDoubleReadShares({
          organizationId, behaviourKey: key.behaviour_key, gymReadings, bar, calibration, asOf, accountId: principal.accountId,
        })) found.push({ behaviour: key.label, share });
      }
    }

    const colleagueOf = (share: PairDoubleReadShare) => share.observers.find((id) => id !== principal.accountId)!;
    const active = await activeStaffIds(organizationId, [...new Set(found.map(({ share }) => colleagueOf(share)))]);
    const listed = found.filter(({ share }) => active.has(colleagueOf(share)));
    const names = await staffNamesByAccount(organizationId, listed.map(({ share }) => colleagueOf(share)));

    return NextResponse.json({
      ok: true,
      asOfDay,
      notEvaluated,
      calibrationBarInForce: bars.calibration !== null,
      minimumShare: calibration?.ongoingDoubleCodedShare ?? null,
      windowDays: bar?.currentWithinDays ?? null,
      pairs: listed.map(({ behaviour, share }) => ({
        behaviour,
        colleague: names.get(colleagueOf(share)),
        sharedSessions: share.sharedSessions,
        sessions: share.sessions,
        moreAllowed: share.moreAllowed,
        state: share.state,
      })),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
