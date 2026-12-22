import { describe, expect, it } from 'vitest';
import { addMember, changesOf, computedEvent, handEvent, lawyer, made, noLostDates, onLocalFile, prisma, ref } from './support';

noLostDates();

/** The actions of an event (spec §7.2): done, held, postpone, recheck, payment. */

describe.skipIf(!onLocalFile)('done, filed, accepted, not due', () => {
  it('closes a deadline with the date it was done, and logs it', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const d = await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline', title: 'Deposito memoria' });
    const res = await api.post(`/events/${d.code}/done`, { version: 1, status: 'filed', date: '2027-03-08' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'filed', doneDate: '2027-03-08', open: false, alarm: null, version: 2 });
    expect(await changesOf('event', d.code)).toEqual(expect.arrayContaining([['status', 'to_do', 'filed'], ['doneDate', null, '2027-03-08']]));
    const accepted = await api.post(`/events/${d.code}/done`, { version: 2, status: 'accepted', date: '2027-03-09' });
    expect(accepted.body).toMatchObject({ status: 'accepted', doneDate: '2027-03-09' });
  });

  it('needs the date unless the event is not due, refuses a hearing, and answers 409 to an old version', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const d = await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline' });
    const h = await handEvent(api, proceeding.code, '2027-03-11');
    expect((await api.post(`/events/${d.code}/done`, { version: 1, status: 'done' })).status).toBe(400);
    expect((await api.post(`/events/${h.code}/done`, { version: 1, status: 'done', date: '2027-03-11' })).status).toBe(400);
    expect((await api.post(`/events/${d.code}/done`, { version: 5, status: 'done', date: '2027-03-09' })).status).toBe(409);
    expect((await api.post(`/events/${d.code}/done`, { version: 1, status: 'held', date: '2027-03-09' })).status).toBe(400);
    const notDue = await api.post(`/events/${d.code}/done`, { version: 1, status: 'not_due' });
    expect(notDue.body).toMatchObject({ status: 'not_due', doneDate: null, open: false });
    expect((await api.post(`/events/${h.code}/done`, { version: 1, status: 'not_due' })).status).toBe(200);
  });
});

describe.skipIf(!onLocalFile)('a hearing held', () => {
  it('needs an outcome for a judicial hearing', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const refused = await api.post(`/events/${h.code}/held`, { version: 1 });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toBe("Per un'udienza giudiziale serve l'esito.");
    expect((await api.post(`/events/${h.code}/held`, { version: 1, outcome: '   ' })).status).toBe(400);
    expect((await api.get(`/events/${h.code}`)).body.status).toBe('to_do');
    const res = await api.post(`/events/${h.code}/held`, { version: 1, outcome: 'Rinvio per precisazione delle conclusioni' });
    expect(res.status).toBe(200);
    expect(res.body.nextHearing).toBeNull();
    expect(res.body.event).toMatchObject({ status: 'held', hearingOutcome: 'Rinvio per precisazione delle conclusioni', open: false, alarm: null, version: 2 });
    expect((await api.post(`/events/${h.code}/held`, { version: 2, outcome: 'x' })).status).toBe(409);
  });

  it('follows the area of the proceeding\'s type: out of court needs no outcome, an unlisted type still does', async () => {
    const api = await lawyer();
    await api.put('/lists/proceeding_types', { items: [{ value: 'Mediazione', extra: { area: 'out_of_court' } }, { value: 'Giudizio ordinario', extra: { area: 'judicial' } }] });
    const { proceeding } = await made(api, {}, { type: 'Mediazione' });
    const judicial = await api.post('/proceedings', { practice: 'P-001', type: 'Giudizio ordinario' });
    const unlisted = await api.post('/proceedings', { practice: 'P-001', type: 'Altro' });
    const a = await handEvent(api, proceeding.code, '2027-03-10');
    const b = await handEvent(api, judicial.body.code, '2027-03-10');
    const c = await handEvent(api, unlisted.body.code, '2027-03-10');
    expect((await api.post(`/events/${a.code}/held`, { version: 1 })).status).toBe(200);
    expect((await api.post(`/events/${b.code}/held`, { version: 1 })).status).toBe(400);
    expect((await api.post(`/events/${c.code}/held`, { version: 1 })).status).toBe(400);
  });

  it('only a hearing is held, and a next hearing is created with it when given', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const d = await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline' });
    expect((await api.post(`/events/${d.code}/held`, { version: 1, outcome: 'x' })).status).toBe(400);
    const verdi = await addMember(api, 'Verdi');
    const h = await handEvent(api, proceeding.code, '2027-03-11', { title: 'Udienza istruttoria', mode: 'remote', responsibleMemberId: verdi, noticeDays: 5 });
    const res = await api.post(`/events/${h.code}/held`, { version: 1, outcome: 'Ammessa la prova', nextHearing: { date: '2027-05-20', time: '10:00' } });
    expect(res.status).toBe(200);
    expect(res.body.nextHearing).toMatchObject({ code: 'E-0003', type: 'hearing', title: 'Udienza istruttoria', date: '2027-05-20', time: '10:00', mode: 'remote', responsible: ref(verdi, 'Verdi'), noticeDays: 5, status: 'to_do', origin: null });
  });
});

describe.skipIf(!onLocalFile)('a hearing postponed (spec §4.6)', () => {
  async function scene() {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const verdi = await addMember(api, 'Verdi');
    const h = await handEvent(api, proceeding.code, '2027-03-10', { title: 'Prima udienza', mode: 'in_person', responsibleMemberId: verdi });
    // Follows the hearing when it moves: MEM-171TER-1 (true); does not: COST-CONV-70 (false, counted from the writ).
    const follows = await computedEvent(api, proceeding.code, h.code, 'MEM-171TER-1');
    const stays = await computedEvent(api, proceeding.code, h.code, 'COST-CONV-70');
    return { api, proceeding, h, follows, stays };
  }

  it('closes the old hearing as postponed, creates the new one, and relinks the rules that follow a postponement', async () => {
    const { api, h, follows, stays } = await scene();
    expect([follows.computedDate, stays.computedDate]).toEqual(['2027-01-29', '2026-12-30']);
    const res = await api.post(`/events/${h.code}/postpone`, { version: 1, date: '2027-06-16', time: '09:00' });
    expect(res.status).toBe(200);
    expect(res.body.event).toMatchObject({ code: h.code, status: 'postponed', open: false, version: 2 });
    expect(res.body.nextHearing).toMatchObject({ code: 'E-0004', type: 'hearing', date: '2027-06-16', time: '09:00', title: 'Prima udienza', mode: 'in_person', responsible: { name: 'Verdi' }, status: 'to_do' });
    expect(res.body.relinked).toEqual([follows.code]);
    expect(res.body.notRelinked).toEqual([stays.code]);
    const moved = (await api.get(`/events/${follows.code}`)).body;
    // 40 days back from Wednesday 16 June 2027, August not met: 7 May; the term follows the new hearing.
    expect(moved).toMatchObject({ origin: 'E-0004', computedDate: '2027-05-07' });
    const stayed = (await api.get(`/events/${stays.code}`)).body;
    expect(stayed).toMatchObject({ origin: h.code, computedDate: '2026-12-30' });
    expect(await changesOf('event', follows.code)).toEqual(expect.arrayContaining([['origin', h.code, 'E-0004'], ['computedDate', '2027-01-29', '2027-05-07']]));
  });

  it('takes the client\'s list over the default', async () => {
    const { api, h, follows, stays } = await scene();
    const res = await api.post(`/events/${h.code}/postpone`, { version: 1, date: '2027-06-16', follow: [stays.code] });
    expect(res.status).toBe(200);
    expect(res.body.relinked).toEqual([stays.code]);
    expect(res.body.notRelinked).toEqual([follows.code]);
    expect((await api.get(`/events/${stays.code}`)).body.origin).toBe('E-0004');
    expect((await api.get(`/events/${follows.code}`)).body.origin).toBe(h.code);
    // An empty list moves nothing at all.
    const second = await api.post(`/events/E-0004/postpone`, { version: 1, date: '2027-09-15', follow: [] });
    expect(second.body.relinked).toEqual([]);
    expect(second.body.nextHearing.code).toBe('E-0005');
  });

  it('refuses a code that does not start from the hearing, a closed hearing, an event that is not a hearing', async () => {
    const { api, h, follows } = await scene();
    expect((await api.post(`/events/${h.code}/postpone`, { version: 1, date: '2027-06-16', follow: ['E-0099'] })).status).toBe(400);
    expect((await api.post(`/events/${follows.code}/postpone`, { version: 1, date: '2027-06-16' })).status).toBe(400);
    expect((await api.post(`/events/${h.code}/postpone`, { version: 9, date: '2027-06-16' })).status).toBe(409);
    expect(await prisma.workEvent.count()).toBe(3);
    await api.post(`/events/${h.code}/postpone`, { version: 1, date: '2027-06-16' });
    expect((await api.post(`/events/${h.code}/postpone`, { version: 2, date: '2027-07-16' })).status).toBe(409);
  });

  it('does not relink a dependent that is already closed', async () => {
    const { api, h, follows } = await scene();
    await api.post(`/events/${follows.code}/done`, { version: 1, status: 'filed', date: '2027-01-20' });
    const res = await api.post(`/events/${h.code}/postpone`, { version: 1, date: '2027-06-16' });
    expect(res.body.relinked).toEqual([]);
    expect((await api.get(`/events/${follows.code}`)).body).toMatchObject({ origin: h.code, computedDate: '2027-01-29' });
  });
});

describe.skipIf(!onLocalFile)('recheck and payment', () => {
  it('gives a check a new date to look on, or closes it', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const m = await handEvent(api, proceeding.code, '2027-03-10', { type: 'check', title: 'Verifica notifica' });
    const next = await api.post(`/events/${m.code}/recheck`, { version: 1, recheckOn: '2027-03-20' });
    expect(next.body).toMatchObject({ recheckOn: '2027-03-20', status: 'to_do', version: 2 });
    expect((await api.post(`/events/${m.code}/recheck`, { version: 2 })).status).toBe(400);
    expect((await api.post(`/events/${m.code}/recheck`, { version: 2, recheckOn: '2027-03-21', close: true })).status).toBe(400);
    const closed = await api.post(`/events/${m.code}/recheck`, { version: 2, close: true });
    expect(closed.body).toMatchObject({ status: 'done', recheckOn: null, open: false });
    const d = await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline' });
    expect((await api.post(`/events/${d.code}/recheck`, { version: 1, recheckOn: '2027-03-20' })).status).toBe(400);
  });

  it('adds a partial payment to what was paid, and closes the event on a full one', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const rata = await handEvent(api, proceeding.code, '2027-03-31', { type: 'deadline', title: 'Rata 1', expectedAmountCents: 100000 });
    const partial = await api.post(`/events/${rata.code}/payment`, { version: 1, date: '2027-03-15', amount: 30000, full: false });
    expect(partial.body).toMatchObject({ paidAmountCents: 30000, status: 'to_do', doneDate: null, open: true, version: 2 });
    const full = await api.post(`/events/${rata.code}/payment`, { version: 2, date: '2027-03-30', amount: 70000, full: true });
    expect(full.body).toMatchObject({ paidAmountCents: 100000, status: 'done', doneDate: '2027-03-30', open: false });
    expect(await changesOf('event', rata.code)).toEqual(expect.arrayContaining([['paidAmountCents', null, '30000'], ['paidAmountCents', '30000', '100000']]));
    const other = await handEvent(api, proceeding.code, '2027-04-30', { type: 'deadline' });
    expect((await api.post(`/events/${other.code}/payment`, { version: 1, date: '2027-04-01', amount: 0, full: false })).status).toBe(400);
    expect((await api.post(`/events/${other.code}/payment`, { version: 1, date: '2027-04-01', amount: -5, full: false })).status).toBe(400);
    expect((await api.post(`/events/${other.code}/payment`, { version: 3, date: '2027-04-01', amount: 5, full: false })).status).toBe(409);
    const hearing = await handEvent(api, proceeding.code, '2027-04-30');
    expect((await api.post(`/events/${hearing.code}/payment`, { version: 1, date: '2027-04-01', amount: 5, full: false })).status).toBe(400);
  });
});
