import { canonicalRow, type CellInput } from './canonical';
import type { FileSpec } from './types';

// WHAT CHANGES IN A REVISED ITEM (27A-F1), for the preview. Pure.
//
// Both sides are read with canonical.ts canonicalRow, the reading the content
// hash takes, so a field is listed only when it is part of what made the item
// read as changed, and a re-written list or a blank for its default is not.
// Nothing here is in the plan hash or written anywhere.

export interface FieldChange {
  field: string;
  before: string;
  after: string;
}

/** One child row (a template step, a drill's cue) that was added, removed or edited. */
export interface RowChange {
  row: string;
  change: 'added' | 'removed' | 'changed';
  fields: FieldChange[];
}

export interface UnitChanges {
  changes: FieldChange[];
  rows: RowChange[];
}

type Row = Readonly<Record<string, CellInput>>;
type Shown = (field: string, value: string) => string;

const asIs: Shown = (_field, value) => value;

export function fieldChanges(spec: FileSpec, before: Row, after: Row, shown: Shown = asIs): FieldChange[] {
  const was = canonicalRow(spec, before);
  const is = canonicalRow(spec, after);
  // In spec order; a blank label cell is absent from canonicalRow, so it reads as ''.
  return spec.columns
    .map((column) => column.name)
    .filter((field) => (was[field] ?? '') !== (is[field] ?? ''))
    .map((field) => ({ field, before: shown(field, was[field] ?? ''), after: shown(field, is[field] ?? '') }));
}

/** An added or removed row: only what it says. A blank, or a column left at its default, is not listed. */
function wholeRow(spec: FileSpec, row: Row, side: 'before' | 'after', shown: Shown): FieldChange[] {
  const says = canonicalRow(spec, row);
  const blank = canonicalRow(spec, {});
  return Object.entries(says)
    .filter(([field, value]) => value !== '' && value !== blank[field])
    .map(([field, value]) => ({ field, before: '', after: '', [side]: shown(field, value) }));
}

/**
 * Rows that are the same on both sides are set aside first; what is left is
 * paired by `keyOf` (the file's own key: a step's ordinal, a cue's text). A row
 * with no partner was added or removed, so a reworded cue is one of each.
 */
export function rowChanges(
  spec: FileSpec,
  before: readonly Row[],
  after: readonly Row[],
  keyOf: (row: Row) => string,
  shown: Shown = asIs,
): RowChange[] {
  const text = (row: Row) => JSON.stringify(canonicalRow(spec, row));
  const left = [...before];
  const added = after.filter((row) => {
    const same = left.findIndex((candidate) => text(candidate) === text(row));
    if (same < 0) return true;
    left.splice(same, 1);
    return false;
  });
  const out: RowChange[] = [];
  for (const row of added) {
    const at = left.findIndex((candidate) => keyOf(candidate) === keyOf(row));
    const [was] = at < 0 ? [] : left.splice(at, 1);
    out.push(was
      ? { row: keyOf(row), change: 'changed', fields: fieldChanges(spec, was, row, shown) }
      : { row: keyOf(row), change: 'added', fields: wholeRow(spec, row, 'after', shown) });
  }
  for (const row of left) out.push({ row: keyOf(row), change: 'removed', fields: wholeRow(spec, row, 'before', shown) });
  return out.sort((a, b) => a.row.localeCompare(b.row, 'en', { numeric: true }));
}
