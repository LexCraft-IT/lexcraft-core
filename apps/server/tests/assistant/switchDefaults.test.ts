import { afterEach, describe, expect, it } from 'vitest';
import { prisma } from '../../src/lib/prisma';
import { isSwitchOn, listSwitches } from '../../src/assistant/switches';

// G-839: in the desktop app's local mode, which has no administrator and no panel, the assistant's glosses and the
// side that validates them are on by default, as online. A row written in the file still wins; online nothing changes.
describe('a switch with no row', () => {
  const saved = process.env.LEXCRAFT_MODE;
  afterEach(() => {
    process.env.LEXCRAFT_MODE = saved;
  });

  it('is off online, every one of them', async () => {
    process.env.LEXCRAFT_MODE = '';
    expect(await isSwitchOn('assistant_glosses')).toBe(false);
    expect(await isSwitchOn('assistant_passages')).toBe(false);
    expect((await listSwitches()).every((s) => !s.enabled)).toBe(true);
  });

  it('is on in local mode for the glosses and the passages only', async () => {
    process.env.LEXCRAFT_MODE = 'local';
    expect(await isSwitchOn('assistant_glosses')).toBe(true);
    expect(await isSwitchOn('assistant_passages')).toBe(true);
    expect(await isSwitchOn('lingo_courses')).toBe(false);
    expect(await isSwitchOn('forum_identity')).toBe(false);
    const listed = Object.fromEntries((await listSwitches()).map((s) => [s.key, s.enabled]));
    expect(listed).toMatchObject({ assistant_glosses: true, assistant_passages: true, lingo_courses: false, article_parts: false });
  });

  it('yields to a row in local mode: one turned off stays off', async () => {
    process.env.LEXCRAFT_MODE = 'local';
    await prisma.appSwitch.create({ data: { key: 'assistant_glosses', enabled: false } });
    expect(await isSwitchOn('assistant_glosses')).toBe(false);
    expect(await isSwitchOn('assistant_passages')).toBe(true);
  });
});
