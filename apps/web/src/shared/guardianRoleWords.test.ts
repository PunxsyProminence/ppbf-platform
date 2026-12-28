import { isGuardianRoleWordOnly } from './guardianRoleWords';

describe('isGuardianRoleWordOnly', () => {
  test.each(['Guardian', '  PARENT ', 'parent / Guardian', 'Parent-Guardian', 'Ｇuardian'])('%p names nobody', (name) => {
    expect(isGuardianRoleWordOnly(name)).toBe(true);
  });

  test.each(['Test Guardian', 'Parentson', 'Coach', '-', ''])('%p is not only a role word', (name) => {
    expect(isGuardianRoleWordOnly(name)).toBe(false);
  });
});
