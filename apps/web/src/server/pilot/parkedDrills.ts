// DRILLS TAKEN OUT OF THE APP FOR NOW (Jason, 2026-12-28: "remove these from the app for now").
//
// Outside research found no published source for how these are run. They are hidden, not withdrawn:
// a withdrawal (drillLibraryWithdraw.ts) cannot be undone, and this is "for now". Nothing is deleted.
//
// HIDDEN FROM every list of the reference library: the coach library and its pickers, the cue library, the
// athlete library, the constraint library, recorded easier-drill links and the content-import prompt.
// STILL READ BY ID, on purpose: work already issued on one, with its stop rules, keeps opening (OD-2026-09-19-002).
// NOT HIDDEN: a drill the gym had already promoted stays in the gym's own drills, and can be assigned from
// there, until a coach retires it.
//
// TO BRING ONE BACK, delete its line, and its name in parkedDrills.test.ts. It changes SHADOW's gather list, so
// give that a new version too (improvementDrafts.ts). Keyed by LINEAGE, so an edited or re-imported version stays hidden.

export const PARKED_DRILL_LINEAGES: Readonly<Record<string, string>> = {
  drl_2268ec918e08c5: 'Roll Under',
  drl_464b8ff7d556f9: 'Slip the Line',
  drl_0485b7a8023ef4: 'Base Under Light Push',
  drl_e3a1b88c8d90a6: 'Off-Balance Recovery',
  drl_f98704fda3b068: 'Loaded Transfer Hold',
  drl_105923e88c4fff: 'Weight Shift Metronome',
  drl_7f812fecacfee4: 'Touch to Reposition',
  drl_0c72ef57315f70: 'Chaos Recognition',
  drl_47df49e2316ef0: 'Single-Arm Adaptation',
};

const ids = Object.keys(PARKED_DRILL_LINEAGES);
// The ids are written into the SQL, so only the minted shape is let through.
for (const id of ids) if (!/^drl_[0-9a-f]{14}$/.test(id)) throw new Error(`Not a drill id: ${id}`);

/** For a pilot.drill_library row under the given alias. Always true when nothing is parked. */
export const notParked = (alias: 'd' | 'r'): string => (ids.length === 0 ? ' true' : ` ${alias}.lineage_id not in (${ids.map((id) => `'${id}'`).join(', ')})`);
export const NOT_PARKED = notParked('d');
