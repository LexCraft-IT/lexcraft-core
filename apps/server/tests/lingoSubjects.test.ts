import { describe, expect, it } from 'vitest';
import { LingoMateria } from '../src/lib/db';
import { SUBJECT_AREAS, SUBJECT_IDS, SUBJECTS } from '../src/lingo/subjects';

describe('the subjects of Learn', () => {
  it('are the values of the database enum, each named once', () => {
    expect([...SUBJECT_IDS].sort()).toEqual(Object.values(LingoMateria).sort());
    expect(new Set(SUBJECTS.map((s) => s.label)).size).toBe(SUBJECTS.length);
  });

  it('leave no area empty, and keep an area together', () => {
    const areas = SUBJECTS.map((s) => s.area).filter((area, i, all) => area !== all[i - 1]);
    expect(areas).toEqual(Object.keys(SUBJECT_AREAS));
  });
});
