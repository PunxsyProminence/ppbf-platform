// The training tracks a coach may start an athlete on (lane W6-TRK, TRK-2).
//
// ONE LIST, ONE PLACE, so widening or narrowing it later is a one-line change.
// Jason, 2026-11-28 (relayed by OVERWATCH on PR 2268): "all six, also the plans
// can be sequential not tied directly to specific days if they dont make every
// practice". A track listed here is startable where every one of its blocks has
// a week count; a track not listed is not (the start refuses it by name).
//
// KEYED BY LINEAGE, NOT BY TRACK ID. A track is versioned: a later version
// re-mints its id and keeps its lineage (training-tracks migration, header). The
// start reads the CURRENT version of the lineage the caller named, so a new
// version of a listed track stays startable without an edit here.
//
// carriesLoadOrTaper IS HAND-KEPT, NOT DERIVED. It cannot be read off the text
// by pattern (percent signs occur in five of the six tracks' text), so a person
// sets it. OVERWATCH, PR 2268, O-TICK A: set on Eight-week camp, Phase 1 and
// Block Templates; not on the 8-week non-contact program, the 48-session youth
// track or First 90 Days. For an athlete under 18, or with no date of birth on
// file (which counts as under 18, OD-2026-10-04-010), a flagged track needs the
// coach's per-athlete tick on the start request, the same principle as
// OD-2026-10-04-014 for load-bearing block templates. The tick is never stored.

export interface StartableTrack {
  /** The backbone trk_ id the track keeps in every version (training_tracks.lineage_id). */
  readonly lineageId: string;
  /** For messages only; the database's own name is what the coach sees on Class plans. */
  readonly label: string;
  /** Hand-kept. True: an athlete under 18 or with no date of birth needs the coach's tick. */
  readonly carriesLoadOrTaper: boolean;
}

export const STARTABLE_TRACKS: readonly StartableTrack[] = [
  { lineageId: 'trk_d104860a7eccef', label: '8-Week Non-Contact Boxing Pilot Program', carriesLoadOrTaper: false },
  { lineageId: 'trk_a5e16184502c0f', label: 'Eight-week camp', carriesLoadOrTaper: true },
  { lineageId: 'trk_c517c15740fb41', label: '48-Session Fully Scripted Youth Coaching', carriesLoadOrTaper: false },
  { lineageId: 'trk_2e224d9fc9f63c', label: 'The First 90 Days', carriesLoadOrTaper: false },
  { lineageId: 'trk_eaa2ecb5091bff', label: 'Phase 1 - Foundation / Novice', carriesLoadOrTaper: true },
  { lineageId: 'trk_89c3ba325a7e0d', label: 'Block Templates - Copy and Adapt', carriesLoadOrTaper: true },
];

export function startableTrackFor(lineageId: string): StartableTrack | null {
  return STARTABLE_TRACKS.find((track) => track.lineageId === lineageId) ?? null;
}
