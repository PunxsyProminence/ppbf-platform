import { plannedContactWords, plansContact } from './sessionContactWords';

const NONE6 = ['none', 'none', 'none', 'none', 'none', 'none'];

describe('plannedContactWords (WEEKONE-1 PR b)', () => {
  it('names the highest level and how many blocks hold any contact', () => {
    // Week 1 Monday: one light technical block of seven, stored as 'contact'.
    expect(plannedContactWords('contact', ['none', 'none', 'none', 'light_technical', 'none', 'none', 'none']))
      .toBe('Light technical contact in 1 of 7 blocks');
    expect(plannedContactWords('contact', ['light_technical', 'controlled_sparring', 'none', 'conditioned']))
      .toBe('Controlled sparring in 3 of 4 blocks');
    expect(plannedContactWords('split_non_contact_then_contact', ['none', 'none', 'open_sparring', 'conditioned']))
      .toBe('Open sparring in 2 of 4 blocks');
  });

  it('ranks by the contact ladder, not by block order or spelling', () => {
    expect(plannedContactWords('contact', ['conditioned', 'light_technical'])).toBe('Conditioned contact in 2 of 2 blocks');
    expect(plannedContactWords('contact', ['light_technical', 'conditioned'])).toBe('Conditioned contact in 2 of 2 blocks');
  });

  it('keeps the stored words where the blocks say nothing, so the page never says less than the record', () => {
    // An imported plan: the label says contact and no block carries a level.
    expect(plannedContactWords('contact', NONE6)).toBe('contact');
    expect(plannedContactWords('split_non_contact_then_contact', [])).toBe('split non contact then contact');
    expect(plannedContactWords('contact', null)).toBe('contact');
    expect(plannedContactWords('contact', undefined)).toBe('contact');
  });

  it('keeps the stored words when a block level is off the ladder (it cannot be ranked)', () => {
    expect(plannedContactWords('contact', ['none', 'light-technical'])).toBe('contact');
    expect(plannedContactWords('contact', ['open_sparring', 'full_contact'])).toBe('contact');
  });

  it('reads a non-contact plan as it always has', () => {
    expect(plannedContactWords('non_contact', NONE6)).toBe('non contact');
    expect(plannedContactWords('non_contact', [])).toBe('non contact');
  });
});

it('plansContact: by the label or by any block, and in doubt it does', () => {
  for (const label of ['contact', 'split_non_contact_then_contact', 'something_new']) for (const levels of [[], null, undefined, NONE6]) expect([label, plansContact(label, levels)]).toEqual([label, true]);
  for (const label of ['non_contact', 'observation_only']) {
    for (const levels of [[], null, NONE6]) expect([label, plansContact(label, levels)]).toEqual([label, false]);
    expect(plansContact(label, ['none', 'light_technical'])).toBe(true);
  }
});
