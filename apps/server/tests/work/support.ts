import { afterEach, expect } from 'vitest';
import { request, app, prisma, createTestUser, authHeader, type TestUser } from '../helpers';
import { isLocalRun } from '../localRun';
import { setWorkClock } from '../../src/work/clock';

/**
 * Work's route tests (spec §10 «Routes»): the database ones run on the desktop app's encrypted local file only
 * (`npm run test:local`); the server job, on Postgres, skips them (Work's tables exist only locally).
 */
export const onLocalFile = isLocalRun();

// The one-time steps every test of Work starts behind (spec 2026-12-03 §4): the ones that are switched on
// (`ENABLED_UPGRADES`). In the app the answer to the shell's exchange passes the gate (`src/work/upgrade/startup.ts`)
// before any request reaches Work; here there is no local server in front of `app`, so a lawyer's first request
// passes it itself.

export { app, prisma, request, createTestUser, authHeader, type TestUser };

/**
 * A signed-in lawyer and the verbs of `/api/work`, each answering supertest's response. The first request passes the
 * gate of the switched-on steps, as the shell's exchange does in the app; `gate: false` leaves the file as it is.
 */
export async function lawyer(name = 'avvocato', { gate = true }: { gate?: boolean } = {}) {
  const user = await createTestUser(name);
  const headers = authHeader(user);
  const at = (path: string) => `/api/work${path}`;
  const opened = gate && onLocalFile ? (await import('../../src/work/upgrade/startup')).upgradeGate(user.id, undefined, () => undefined) : null;
  const through = async <T>(send: () => PromiseLike<T>): Promise<T> => {
    await opened?.pass();
    return send();
  };
  return {
    user,
    get: (path: string) => through(() => request(app).get(at(path)).set(headers)),
    post: (path: string, body: unknown = {}) => through(() => request(app).post(at(path)).set(headers).send(body as object)),
    patch: (path: string, body: unknown) => through(() => request(app).patch(at(path)).set(headers).send(body as object)),
    put: (path: string, body: unknown) => through(() => request(app).put(at(path)).set(headers).send(body as object)),
    del: (path: string) => through(() => request(app).delete(at(path)).set(headers)),
  };
}

export type Lawyer = Awaited<ReturnType<typeof lawyer>>;

/** A member of the firm, added through the route: its id. Invented names only. */
export async function addMember(api: Lawyer, name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await api.post('/members', { name, role: 'collaborator', ...extra });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

/** A subject of the address book, added through the route: its id. Invented names only. */
export async function addSubject(api: Lawyer, name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await api.post('/subjects', { kind: 'person', name, ...extra });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

/** A party of a practice, added through the route: the party as answered. */
export async function addParty(api: Lawyer, practice: string, subjectId: string, role: string, extra: Record<string, unknown> = {}) {
  const res = await api.post(`/practices/${practice}/parties`, { subjectId, role, ...extra });
  expect(res.status).toBe(201);
  return res.body as { id: string; version: number; position: number; role: string; side: string; proceeding: string | null; subject: { id: string; name: string } };
}

/** The session's member: the one that holds the lawyer's account. */
export async function selfMember(api: Lawyer): Promise<string> {
  const res = await api.get('/org');
  expect(res.status).toBe(200);
  return res.body.self as string;
}

/** A member as an answer carries it. */
export const ref = (id: string, name: string, state = 'active') => ({ id, name, shortName: null, state });

/** A practice, one proceeding and the rows a test then adds to. Each call answers the created row, which a test may rely on. */
export async function made(api: Lawyer, practice: Record<string, unknown> = {}, proceeding: Record<string, unknown> = {}) {
  const p = await api.post('/practices', practice);
  expect(p.status).toBe(201);
  const a = await api.post('/proceedings', { practice: p.body.code, type: 'Giudizio ordinario', court: 'Tribunale di Roma', summerSuspension: 'yes', ...proceeding });
  expect(a.status).toBe(201);
  return { practice: p.body, proceeding: a.body };
}

/** A hand-dated event. */
export async function handEvent(api: Lawyer, proceeding: string, date: string, extra: Record<string, unknown> = {}) {
  const res = await api.post('/events', { proceeding, type: 'hearing', title: 'Prima udienza', date, ...extra });
  expect(res.status).toBe(201);
  return res.body;
}

/** An event computed from `origin` by `rule`. */
export async function computedEvent(api: Lawyer, proceeding: string, origin: string, rule: string, extra: Record<string, unknown> = {}) {
  const res = await api.post('/events', { proceeding, type: 'deadline', title: 'Termine', origin, rule, ...extra });
  expect(res.status).toBe(201);
  return res.body;
}

/** The change log rows of a code, oldest first, as `[field, before, after]`. */
export async function changesOf(entity: string, code: string) {
  const rows = await prisma.workChange.findMany({ where: { entity, code }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
  return rows.map((row) => [row.field, row.before, row.after] as const);
}

/**
 * After every test of the file: no live computed event has lost its date. A missing origin or rule must refuse the
 * operation that would cause it, never leave `computedDate` null behind (review of PR 3). Registered by the files whose
 * tests do not null a date by hand on purpose.
 */
export function noLostDates(): void {
  if (!onLocalFile) return;
  afterEach(async () => {
    const lost = await prisma.workEvent.findMany({ where: { originEventId: { not: null }, computedDate: null, deletedAt: null }, select: { code: true } });
    expect(lost).toEqual([]);
  });
}

/**
 * Puts the server's clock for the alerts at an instant, for the test's next requests (no request can name it, spec §6.3).
 * Registered by the files that use it, which reset it after every test.
 */
export const fixClock = (iso: string | null): void => setWorkClock(iso === null ? null : () => new Date(iso));
export function resetClockAfterEach(): void {
  afterEach(() => setWorkClock(null));
}
