import { afterEach, describe, expect, it } from 'vitest';
import { app, authHeader, createTestUser, request } from '../helpers';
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

// With the switch on, every dossier answer asks for the notes of its entries: SQLite takes 999 bound values in a query.
it('lists the dossiers of an account with more than a thousand norms, the note of the last one counted', async () => {
  await prisma.appSwitch.upsert({ where: { key: 'assistant_passages' }, create: { key: 'assistant_passages', enabled: true }, update: { enabled: true } });
  const user = await createTestUser('many-norms');
  const dossier = await prisma.dossier.create({ data: { kind: 'studio', name: '[PROVA] Archivio', userId: user.id } });
  await prisma.dossierItem.createMany({
    data: Array.from({ length: 1200 }, (_, position) => ({ id: `norm-${position}`, dossierId: dossier.id, itemType: 'norm', title: `Art. ${position}`, content: {}, position })),
  });
  await prisma.dossierItem.create({
    data: { dossierId: dossier.id, itemType: 'note', title: '[PROVA]', content: '[PROVA]', position: 1200, aboutItemId: 'norm-1199', noteState: 'proposed', assistantNote: '[PROVA]', createdByClientId: 'prova' },
  });
  const listed = await request(app).get('/api/dossiers').set(authHeader(user));
  expect(listed.status).toBe(200);
  const items = listed.body.flatMap((d: { items: { id: string; assistant_notes: unknown }[] }) => d.items);
  expect(items.find((i: { id: string }) => i.id === 'norm-1199').assistant_notes).toEqual({ proposed: 1, validated: 0, review: 0 });
});
