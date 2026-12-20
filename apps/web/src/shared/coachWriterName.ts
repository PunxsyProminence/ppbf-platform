// The writer's name on a row the COACH readers return (NUTRI-2 N2-11a, A2; docs/current/NUTRI2_PLAN.md 2.7: "Corrected by <name> on <date>"). The server sends `written_by_name`: a name when a staff member wrote the row
// and can be named, and null for a row the athlete wrote AND for a writer who cannot be named (A1, #2906). ONE rule on the screens: a staff row with a non-empty name says the name, a staff row with none says "a coach".
// No string is ever matched (the server decides who is nameable). The key may be absent (an older server): that reads as no name. Any other type means the row is not what the route promises: the caller refuses the part.

export type WriterName = { readonly ok: true; readonly name: string | null } | { readonly ok: false };

export function readWriterName(raw: Record<string, unknown>): WriterName {
  const value = raw.written_by_name;
  if (value === undefined || value === null) return { ok: true, name: null };
  if (typeof value !== 'string') return { ok: false };
  return { ok: true, name: value.trim() === '' ? null : value };
}
