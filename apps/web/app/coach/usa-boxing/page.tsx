'use client';

import { useEffect, useRef, useState } from 'react';

import AthletePhysicalsPanel from '@/components/AthletePhysicalsPanel';
import ClusterNav from '@/components/ClusterNav';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import UsabMembershipPanel from '@/components/UsabMembershipPanel';
import WorkAxis from '@/components/WorkAxis';
import { takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { apiBase } from '@/src/lib/apiBase';

// USA BOXING (Backbone P12; lane BB-2, PR BB2-11): one member's USA Boxing
// membership and physicals, recorded by staff, in the clinic beside Athlete
// Safety and linked from the Clearance Board. Staff only (coach and gym admin;
// plan #2309 "Permissions"); no member or parent view. The member arrives in
// page memory, never in the address (#1474 Q2 = C), and is chosen only if the
// roster the server answers lists them. Each panel is its own: the routes
// decide standing and every rule, and nothing here holds any other save.

const USA_BOXING_PAGE = '/coach/usa-boxing';

interface RosterAthlete { athlete_id: string; full_name?: string }

const isRosterAthlete = (value: unknown): value is RosterAthlete =>
  !!value && typeof (value as RosterAthlete).athlete_id === 'string';

export default function UsaBoxingPage() {
  const [roster, setRoster] = useState<RosterAthlete[] | null>(null);
  const [rosterFailed, setRosterFailed] = useState(false);
  const [athleteId, setAthleteId] = useState('');
  // A panel with a write out locks the pick, so its answer always lands on the member it was sent for.
  const [membershipBusy, setMembershipBusy] = useState(false);
  const [physicalsBusy, setPhysicalsBusy] = useState(false);
  // A member handed over by a link, taken once (a second effect run must not take it again).
  const arrivalRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (arrivalRef.current === undefined) arrivalRef.current = takeArrivalAthlete(USA_BOXING_PAGE);
    let live = true;
    void (async () => {
      try {
        const res = await fetch(`${apiBase()}/api/pilot/athletes/list`, { method: 'GET', credentials: 'include' });
        const payload = res.ok ? ((await res.json()) as { items?: unknown } | null) : null;
        if (!payload || !Array.isArray(payload.items)) throw new Error('roster');
        if (!live) return;
        const all = payload.items.filter(isRosterAthlete);
        setRoster(all);
        const arriving = arrivalRef.current;
        arrivalRef.current = null;
        if (arriving && all.some((a) => a.athlete_id === arriving)) setAthleteId(arriving);
      } catch {
        if (live) setRosterFailed(true);
      }
    })();
    return () => { live = false; };
  }, []);

  const chosen = (roster ?? []).find((a) => a.athlete_id === athleteId);
  const name = chosen ? chosen.full_name || chosen.athlete_id : '';
  const locked = membershipBusy || physicalsBusy;

  return (
    <RoleStandaloneView roleLabel="Coach Workspace" routeLabel={USA_BOXING_PAGE} allowedRoles={['coach', 'admin']} room="clinic" showShellHeader={false}>
      <div className="mx-auto max-w-4xl">
        <div className="mat-wood mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s5)]">
          <p className="t-eyebrow text-[color:var(--brass-200)]">Sports Medicine</p>
          <h1 className="t-gothic mt-[var(--s3)] text-[color:var(--bone-100)]" style={{ fontSize: 'var(--t-2xl)' }}>USA Boxing and Physicals</h1>
          <ClusterNav cluster="clinic" />
          <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
            A member’s USA Boxing membership and physicals, as staff record them. The app stores the details, never the form
            image.
          </p>
        </div>

        {rosterFailed ? (
          <div className="alert alert--warning mb-[var(--s4)]" role="alert">
            <span className="alert-icon" aria-hidden="true">▲</span>
            <div className="alert-body">
              <p className="alert-title" style={{ fontSize: 'var(--t-md)', lineHeight: 1.25 }}>Not loaded</p>
              <p className="alert-msg" style={{ fontSize: 'var(--t-md)' }}>Your roster could not be loaded. Reload to try again.</p>
            </div>
          </div>
        ) : (
          <div className="mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]">
            <div className="field">
              <label className="t-label" htmlFor="usa-boxing-athlete">Member</label>
              <select id="usa-boxing-athlete" className="select input--kiosk" value={athleteId} disabled={!roster || locked}
                onChange={(event) => setAthleteId(event.target.value)}>
                <option value="">{!roster ? 'Loading roster…' : roster.length ? 'Choose a member' : 'No athletes in your gym'}</option>
                {(roster ?? []).map((a) => <option key={a.athlete_id} value={a.athlete_id}>{a.full_name || a.athlete_id}</option>)}
              </select>
            </div>
          </div>
        )}

        {athleteId && (
          <>
            <section id="usab-membership" className="mb-[var(--s5)] space-y-[var(--s3)]">
              <div className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
                <h2 className="t-command text-[length:var(--t-lg)]">USA Boxing Membership: {name}</h2>
              </div>
              <UsabMembershipPanel key={athleteId} athleteId={athleteId} athleteName={name} locked={physicalsBusy} onBusy={setMembershipBusy} />
            </section>
            <section id="physicals" className="mb-[var(--s5)] space-y-[var(--s3)]">
              <div className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
                <h2 className="t-command text-[length:var(--t-lg)]">Physicals: {name}</h2>
              </div>
              <AthletePhysicalsPanel key={athleteId} athleteId={athleteId} athleteName={name} locked={membershipBusy} onBusy={setPhysicalsBusy} />
            </section>
          </>
        )}
        <WorkAxis />
      </div>
    </RoleStandaloneView>
  );
}
