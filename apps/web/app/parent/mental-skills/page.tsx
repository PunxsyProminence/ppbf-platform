'use client';

import BackHome from '@/components/BackHome';
import MentalSkillsSubjectPanel, { entriesFrom, getJson, type SubjectLoaders } from '@/components/MentalSkillsSubjectPanel';
import type { MentalSkillsData } from '@/components/MentalSkillsView';
import m from '@/components/HeadGameMirror.module.css';
import { useRoomLook } from '@/components/look/roomLook';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { VISIBILITY_LINES } from '@/src/lib/mentalSkills/content';

/*
 * A guardian reading one linked child's mental skills (owner decision
 * 2026-10-04: minors may use the track, and a linked guardian reads the log).
 * Read only. The child list is the guardian's own links; every read names the
 * child and the route's per-athlete gate refuses any child not linked.
 */

interface FamilyBlock {
  status?: string;
  objectives?: Array<{ objective_id: string; domain: string; objective: string; status: string }>;
}

const q = (athleteId: string) => `athlete_id=${encodeURIComponent(athleteId)}`;

const LOADERS: SubjectLoaders = {
  rosterPath: '/api/pilot/athletes/list',
  entries: async (athleteId) =>
    entriesFrom(await getJson<Partial<MentalSkillsData>>(`/api/pilot/athlete/mental-skills?${q(athleteId)}`)),
  goals: async (athleteId) => {
    const payload = await getJson<{ blocks?: FamilyBlock[] }>(`/api/pilot/athlete/development-blocks?${q(athleteId)}`);
    if (!Array.isArray(payload.blocks)) throw new Error('shape');
    // Current goals only, as on the athlete's own page.
    return payload.blocks
      .filter((block) => block.status === 'active')
      .flatMap((block) => (block.objectives ?? [])
        .filter((o) => o.domain === 'mental' && o.status === 'active')
        .map((o) => ({ objective_id: o.objective_id, objective: o.objective })));
  },
};

export default function ParentMentalSkillsPage() {
  // The page's own drawing in the new look: the mirror fighters shadow-box in. One page, two drawings: the reads, the
  // actions and the words are the same lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('headGame') === 'new';
  const hang = (old: string, glass: string, paper = false) =>
    newLook ? { className: glass, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  return (
    <RoleStandaloneView
      roleLabel="Mental Skills"
      routeLabel="/parent/mental-skills"
      allowedRoles={['parent']}
      showShellHeader={false}
    >
      <div {...hang('space-y-[var(--s5)]', m.page)}>
        <header {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', m.top)}>
          <p className="t-eyebrow">Parent Hub</p>
          <h1 {...hang('t-command mt-[var(--s3)] text-[length:var(--t-xl)]', 't-command')}>Mental Skills</h1>
          <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', m.seen, true)}>{VISIBILITY_LINES.guardian}</p>
        </header>
        <MentalSkillsSubjectPanel
          loaders={LOADERS}
          pickerLabel="Which child"
          noneText="No child is linked to this account yet. The gym's administrator sets that link up."
          rosterErrorText="Your linked children could not be loaded. This is not a statement that you have none. Reload and try again."
          // The family pages' one picker (FAM-11): it opens on the remembered
          // child, else the only child, and remembers a pick for the next
          // family page. The route checks the link on every read.
          family
          mirror={newLook}
        />
        {/* The one back link (FAM-18), at the foot on the family ground as on
            the film and progress pages. In the leather header above it was ink
            on dark. */}
        <div {...hang('flex flex-wrap gap-[var(--s3)]', m.back)}>
          <BackHome />
        </div>
      </div>
    </RoleStandaloneView>
  );
}
