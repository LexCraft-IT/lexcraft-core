import { describe, expect, it } from 'vitest';
import { changesOf, computedEvent, handEvent, lawyer, made, noLostDates, onLocalFile, prisma } from './support';

noLostDates();

describe.skipIf(!onLocalFile)('holidays (spec §2.5, §4.3)', () => {
  it('lists the firm\'s own days only, in date order, and replaces them under their versions', async () => {
    const api = await lawyer();
    expect((await api.get('/holidays')).body.holidays).toEqual([]);
    const put = await api.put('/holidays', { items: [{ date: '2027-06-29', label: 'Santi Pietro e Paolo', court: 'Tribunale di Roma' }, { date: '2027-12-07', label: 'Sant\'Ambrogio', court: 'Tribunale di Milano' }, { date: '2027-04-10', label: 'Chiusura' }] });
    expect(put.status).toBe(200);
    expect(put.body.holidays.map((h: { date: string }) => h.date)).toEqual(['2027-04-10', '2027-06-29', '2027-12-07']);
    expect(put.body.holidays[0]).toMatchObject({ court: '', version: 1 });
    const [national, rome, milan] = put.body.holidays;
    const next = await api.put('/holidays', { items: [{ ...national, label: 'Chiusura dello studio' }, { ...rome }] });
    expect(next.body.holidays).toHaveLength(2);
    expect(next.body.holidays[0]).toMatchObject({ label: 'Chiusura dello studio', version: 2 });
    expect(next.body.holidays[1]).toMatchObject({ court: 'Tribunale di Roma', version: 1 });
    expect(await changesOf('holiday', '2027-12-07')).toEqual(expect.arrayContaining([['deletedAt', null, expect.any(String)]]));
    // An item naming an old version is a 409 and the whole write is undone.
    const stale = await api.put('/holidays', { items: [{ ...national, label: 'x' }] });
    expect(stale.status).toBe(409);
    expect((await api.get('/holidays')).body.holidays).toHaveLength(2);
    expect(milan.version).toBe(1);
  });

  it('refuses a day written twice, a bad day, an id with no version, and an id that is not there', async () => {
    const api = await lawyer();
    const twice = await api.put('/holidays', { items: [{ date: '2027-04-10', label: 'a' }, { date: '2027-04-10', label: 'b' }] });
    expect(twice.status).toBe(400);
    expect((await api.put('/holidays', { items: [{ date: '2027-02-30', label: 'a' }] })).status).toBe(400);
    expect((await api.put('/holidays', { items: [{ id: 'x', date: '2027-04-10', label: 'a' }] })).status).toBe(400);
    expect((await api.put('/holidays', { items: [{ id: 'x', version: 1, date: '2027-04-10', label: 'a' }] })).status).toBe(404);
    expect((await api.get('/holidays')).body.holidays).toEqual([]);
  });
});

describe.skipIf(!onLocalFile)('holidays of many courts', () => {
  it('takes more than 999 courts in one write (SQLite\'s bound values) and moves the dates of the court that changed', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api, { name: 'Molti uffici' }, { court: 'Tribunale 7' });
    const origin = await handEvent(api, proceeding.code, '2027-03-10');
    const computed = await computedEvent(api, proceeding.code, origin.code, 'MEM-171TER-1');
    const items = Array.from({ length: 1100 }, (_, i) => ({ date: '2027-01-02', label: 'Patrono', court: `Tribunale ${i}` }));
    items[7] = { date: computed.computedDate as string, label: 'Patrono', court: 'Tribunale 7' };
    const put = await api.put('/holidays', { items });
    expect(put.status).toBe(200);
    expect(put.body.holidays).toHaveLength(1100);
    const after = (await api.get(`/events/${computed.code}`)).body;
    expect(after.computedDate).not.toBe(computed.computedDate);
  });
});

describe.skipIf(!onLocalFile)('lists (spec §2.5)', () => {
  it('keeps each list apart, in the order written, with the area of a proceeding type', async () => {
    const api = await lawyer();
    const types = await api.put('/lists/proceeding_types', { items: [{ value: 'Giudizio ordinario', extra: { area: 'judicial' } }, { value: 'Mediazione', extra: { area: 'out_of_court' } }, { value: 'Pignoramento' }] });
    expect(types.status).toBe(200);
    expect(types.body.items.map((i: { value: string; extra: object }) => [i.value, i.extra])).toEqual([['Giudizio ordinario', { area: 'judicial' }], ['Mediazione', { area: 'out_of_court' }], ['Pignoramento', {}]]);
    await api.put('/lists/courts', { items: [{ value: 'Tribunale di Roma' }, { value: 'Tribunale di Milano' }] });
    expect((await api.get('/lists/courts')).body.items.map((i: { value: string }) => i.value)).toEqual(['Tribunale di Roma', 'Tribunale di Milano']);
    expect((await api.get('/lists/rites')).body.items).toEqual([]);
    // Reordering and renaming under the versions.
    const [a, b, c] = types.body.items;
    const next = await api.put('/lists/proceeding_types', { items: [{ ...c, extra: undefined }, { ...a }, { ...b, value: 'Mediazione civile' }] });
    expect(next.status).toBe(200);
    expect(next.body.items.map((i: { value: string; version: number }) => [i.value, i.version])).toEqual([['Pignoramento', 2], ['Giudizio ordinario', 2], ['Mediazione civile', 2]]);
    expect(next.body.items[2].extra).toEqual({ area: 'out_of_court' });
    expect(await changesOf('list', 'proceeding_types')).toEqual(expect.arrayContaining([['value', 'Mediazione', 'Mediazione civile']]));
  });

  it('refuses an unknown list, a value twice, an area outside the types, a bad area, and an old version', async () => {
    const api = await lawyer();
    expect((await api.get('/lists/colours')).status).toBe(400);
    expect((await api.put('/lists/courts', { items: [{ value: 'A' }, { value: 'A' }] })).status).toBe(400);
    expect((await api.put('/lists/courts', { items: [{ value: 'A', extra: { area: 'judicial' } }] })).status).toBe(400);
    expect((await api.put('/lists/proceeding_types', { items: [{ value: 'A', extra: { area: 'nowhere' } }] })).status).toBe(400);
    expect((await api.put('/lists/proceeding_types', { items: [{ value: ' ' }] })).status).toBe(400);
    const first = await api.put('/lists/rites', { items: [{ value: 'Ordinario' }] });
    expect((await api.put('/lists/rites', { items: [{ ...first.body.items[0], version: 5, value: 'Sommario' }] })).status).toBe(409);
    expect((await api.get('/lists/rites')).body.items[0].value).toBe('Ordinario');
  });
});

describe.skipIf(!onLocalFile)('the «persons» list is gone: the members are the list (spec 2026-12-03 §1)', () => {
  it('answers 404 to a read and to a write of it, and writes nothing', async () => {
    const api = await lawyer();
    expect((await api.get('/lists/persons')).status).toBe(404);
    expect((await api.put('/lists/persons', { items: [{ value: 'Elena Marchetti' }] })).status).toBe(404);
    expect(await prisma.workListItem.count({ where: { list: 'persons', deletedAt: null } })).toBe(0);
    // The firm's people are read where they are now.
    expect((await api.get('/members')).body.members.map((member: { name: string }) => member.name)).toEqual(['avvocato']);
  });
});

