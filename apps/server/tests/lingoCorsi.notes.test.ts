import { beforeEach, describe, expect, it } from 'vitest';
import { authHeader, createTestUser, type TestUser } from './helpers';
import { CORSI, acceptDeclaration, app, course, delegatedAs, prisma, request, switchCourses, type Headers } from './corsiHelpers';
import { moduleUrl } from './corsiStudyHelpers';
import { deleteUserAccount } from '../src/lingo/deleteUserAccount';
import { LIMITS } from '../src/schemas/lingo/corso';

// The learner's own notes on a lesson (spec 2026-12-22-learn-courses-community-design §4): written, read with the module,
// edited and deleted by their author's session alone; in the trash, the export and the account's deletion with the course.

let alice: TestUser;
let bob: TestUser;
let token: Headers;
let a: Headers;
let b: Headers;

beforeEach(async () => {
  alice = await createTestUser('alice_note');
  bob = await createTestUser('bob_note');
  await switchCourses(true);
  await acceptDeclaration(alice);
  token = await delegatedAs(alice);
  a = authHeader(alice);
  b = authHeader(bob);
});

async function ready() {
  const c = await course(alice, token, 1, { moduliPrevisti: 1 });
  const url = moduleUrl(c.id, c.moduleIds[0]);
  const read = (await request(app).get(url).set(a)).body;
  const body = { bloccoId: read.blocchi[0].id as string, inizio: 3, citazione: 'parole del testo', testo: 'Da rivedere\ncon il caso.' };
  const add = (over: object = {}, as: Headers = a) => request(app).post(`${url}/note`).set(as).send({ ...body, ...over });
  return { ...c, url, body, add, noteUrl: (id: string) => `${CORSI}/${c.id}/note/${id}` };
}

describe('a note on a lesson', () => {
  it('is written, read with its module in the order of the text, edited and deleted', async () => {
    const { add, body, url, noteUrl } = await ready();
    const later = await add({ inizio: 40 });
    expect(later.status).toBe(201);
    const first = await add();
    expect(first.body).toMatchObject(body);
    expect(first.body).not.toHaveProperty('iscrizioneId');
    expect((await request(app).get(url).set(a)).body.note.map((n: { id: string }) => n.id)).toEqual([first.body.id, later.body.id]);
    const edited = await request(app).patch(noteUrl(first.body.id)).set(a).send({ testo: '  Rivista ' });
    expect(edited.body).toMatchObject({ id: first.body.id, testo: 'Rivista', citazione: body.citazione });
    expect((await request(app).delete(noteUrl(first.body.id)).set(a)).status).toBe(204);
    expect((await request(app).delete(noteUrl(first.body.id)).set(a)).status).toBe(404);
    expect((await request(app).get(url).set(a)).body.note).toHaveLength(1);
  });

  it('refuses an empty or too long note, no words, a control character, an unknown field', async () => {
    const { add } = await ready();
    for (const over of [{ testo: '  ' }, { testo: 'x'.repeat(LIMITS.noteChars + 1) }, { citazione: ' ' }, { citazione: 'x'.repeat(LIMITS.noteQuoteChars + 1) }, { inizio: -1 }, { testo: 'a\u0000b' }, { pubblica: true }]) {
      expect((await add(over)).status, JSON.stringify(over).slice(0, 40)).toBe(400);
    }
    expect(await prisma.lingoCorsoNota.count()).toBe(0);
  });

  it('refuses a block of another module or course, and one note over the limit', async () => {
    const { add, body, id } = await ready();
    const other = await course(alice, token, 1, { moduliPrevisti: 1 });
    const block = await prisma.lingoCorsoBlocco.findFirstOrThrow({ where: { moduloId: other.moduleIds[0] } });
    expect((await add({ bloccoId: block.id })).status).toBe(404);
    const enrolment = await prisma.lingoCorsoIscrizione.findFirstOrThrow({ where: { corsoId: id } });
    await prisma.lingoCorsoNota.createMany({ data: Array.from({ length: LIMITS.notesPerModule }, () => ({ iscrizioneId: enrolment.id, ...body })) });
    expect((await add()).status).toBe(409);
  });
});

describe('whose it is', () => {
  it('another user: 404 to write, edit and delete, by the course or by the note’s id in a course of theirs', async () => {
    const { add, noteUrl, url } = await ready();
    const note = (await add()).body;
    await acceptDeclaration(bob);
    const theirs = await course(bob, await delegatedAs(bob), 1, { moduliPrevisti: 1 });
    expect((await add({}, b)).status).toBe(404);
    expect((await request(app).get(url).set(b)).status).toBe(404);
    for (const at of [noteUrl(note.id), `${CORSI}/${theirs.id}/note/${note.id}`]) {
      expect((await request(app).patch(at).set(b).send({ testo: 'Mia' })).status).toBe(404);
      expect((await request(app).delete(at).set(b)).status).toBe(404);
    }
    expect(await prisma.lingoCorsoNota.findUniqueOrThrow({ where: { id: note.id } })).toMatchObject({ testo: note.testo });
  });

  it('a connected application: 403 on every route, and none in the structure it reads', async () => {
    const { add, noteUrl, id } = await ready();
    const note = (await add({ testo: 'Solo mia' })).body;
    expect((await add({}, token)).status).toBe(403);
    expect((await request(app).patch(noteUrl(note.id)).set(token).send({ testo: 'x' })).status).toBe(403);
    expect((await request(app).delete(noteUrl(note.id)).set(token)).status).toBe(403);
    const structure = await request(app).get(`${CORSI}/${id}/struttura`).set(token);
    expect(structure.status).toBe(200);
    expect(structure.text).not.toContain('Solo mia');
  });

  it('with the switch off: 404, and the note stays', async () => {
    const { add } = await ready();
    await add();
    await switchCourses(false);
    expect((await add()).status).toBe(404);
    expect(await prisma.lingoCorsoNota.count()).toBe(1);
  });
});

describe('with its course', () => {
  it('goes to the trash and comes back as it was; so does a module’s', async () => {
    const { add, id, moduleIds } = await ready();
    await add();
    const before = await prisma.lingoCorsoNota.findMany();
    for (const target of [`${CORSI}/${id}`, `${CORSI}/${id}/moduli/${moduleIds[0]}`]) {
      const { body } = await request(app).delete(target).set(a);
      expect(await prisma.lingoCorsoNota.count()).toBe(0);
      expect((await request(app).post(`/api/trash/${body.trashId}/restore`).set(a)).status).toBe(200);
      // `updatedAt` too: a restore writes the row as it was.
      expect(await prisma.lingoCorsoNota.findMany()).toEqual(before);
    }
  });

  it('is in both exports, and gone with the account', async () => {
    const { add, id, body } = await ready();
    await add();
    const one = await request(app).get(`${CORSI}/${id}/export`).set(a);
    expect(one.body.corso.iscrizione.note).toMatchObject([body]);
    const all = await request(app).get('/api/auth/export').set(a);
    expect(all.body.data.lingoCorsi[0].iscrizione.note).toMatchObject([body]);
    await deleteUserAccount(alice.id);
    expect(await prisma.lingoCorsoNota.count()).toBe(0);
  });
});
