import { describe, expect, it } from 'vitest';
import { addMember, changesOf, computedEvent, handEvent, lawyer, made, noLostDates, onLocalFile, prisma, ref, selfMember } from './support';

noLostDates();

const NEW_RULE = { code: 'MIA-REGOLA-12', description: 'Un termine dello studio', reference: 'prassi', direction: 'forward', quantity: 12, unit: 'days', summerSuspension: true, holidayPolicy: 'extend', saturdayIsHoliday: true, followsPostponement: false };

describe.skipIf(!onLocalFile)('rules (spec §2.5, §4.6)', () => {
  it('keeps a rule out of the trash while a practice that uses it is in the trash, so the practice comes back with its dates', async () => {
    const api = await lawyer();
    await api.post('/rules', NEW_RULE);
    const { practice, proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const c = await computedEvent(api, proceeding.code, h.code, 'MIA-REGOLA-12');
    expect((await api.del(`/practices/${practice.code}?version=${practice.version}`)).status).toBe(200);
    const refused = await api.del('/rules/MIA-REGOLA-12?version=1');
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toMatch(/cestino/);
    expect((await api.post(`/practices/${practice.code}/restore`, { version: practice.version + 1 })).status).toBe(200);
    expect((await api.get(`/events/${c.code}`)).body.computedDate).toBe('2027-03-22');
  });

  it('restores a rule no event uses, and recomputes nothing wrongly (a rule in use cannot reach the trash)', async () => {
    const api = await lawyer();
    await api.post('/rules', NEW_RULE);
    const gone = await api.del('/rules/MIA-REGOLA-12?version=1');
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    expect((await api.post('/events', { proceeding: proceeding.code, type: 'deadline', title: 'x', origin: h.code, rule: 'MIA-REGOLA-12' })).status).toBe(400);
    expect((await api.post('/rules/MIA-REGOLA-12/restore', { version: gone.body.version })).status).toBe(200);
    expect((await computedEvent(api, proceeding.code, h.code, 'MIA-REGOLA-12')).computedDate).toBe('2027-03-22');
  });

  it('adds a rule of the firm, unvalidated, that computes at once and says so', async () => {
    const api = await lawyer();
    const res = await api.post('/rules', NEW_RULE);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ code: 'MIA-REGOLA-12', origin: 'firm', validated: false, validatedAt: null, validatedBy: null, validatedByText: null, version: 1 });
    expect((await api.post('/rules', NEW_RULE)).status).toBe(409);
    expect((await api.post('/rules', { ...NEW_RULE, code: 'minuscolo' })).status).toBe(400);
    expect((await api.post('/rules', { ...NEW_RULE, code: 'ALTRA', unit: 'weeks' })).status).toBe(400);
    expect((await api.post('/rules', { ...NEW_RULE, code: 'ALTRA', origin: 'lexcraft' })).status).toBe(400);

    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const c = await computedEvent(api, proceeding.code, h.code, 'MIA-REGOLA-12');
    expect(c.computedDate).toBe('2027-03-22');
    expect(c.ruleValidated).toBe(false);
    expect(c.marks.map((mark: { code: string }) => mark.code)).toContain('rule-unvalidated');
    expect(c.marks.find((mark: { code: string }) => mark.code === 'rule-unvalidated').text).toBe('Regola non validata');
  });

  it('reads, lists and previews the dates a rule would give for an origin day', async () => {
    const api = await lawyer();
    expect((await api.get('/rules/COST-CONV-70')).body).toMatchObject({ quantity: 70, validated: true });
    expect((await api.get('/rules/NOPE')).status).toBe(404);
    const preview = await api.get('/rules/COST-CONV-70/preview?origin=2027-03-10&suspension=yes');
    expect(preview.body).toMatchObject({ ok: true, day: '2026-12-30', marks: [] });
    const notStated = await api.get('/rules/COST-CONV-70/preview?origin=2027-09-20');
    expect(notStated.body.marks.map((mark: { code: string }) => mark.code)).toContain('suspension-not-stated');
    expect((await api.get('/rules/COST-CONV-70/preview?origin=2027-09-20&suspension=no')).body.day).toBe('2027-07-12');
    // Written to a court's holiday: the preview reads the firm's holidays for it.
    await api.put('/holidays', { items: [{ date: '2026-12-30', label: 'Patrono', court: 'Tribunale di Roma' }] });
    expect((await api.get('/rules/COST-CONV-70/preview?origin=2027-03-10&suspension=yes&court=Tribunale%20di%20Roma')).body.day).toBe('2026-12-29');
    expect((await api.get('/rules/COST-CONV-70/preview?origin=2027-03-10&suspension=yes')).body.day).toBe('2026-12-30');
    expect((await api.get('/rules/COST-CONV-70/preview')).status).toBe(400);
    await api.post('/rules', { ...NEW_RULE, code: 'FWD-MESI', unit: 'months', quantity: 1, summerSuspension: false });
    expect((await api.get('/rules/FWD-MESI/preview?origin=2027-03-31')).body.day).toBe('2027-04-30');
    // The PEC receipt from 21:00 starts the term the next day.
    const pec = await api.get('/rules/FWD-MESI/preview?origin=2027-03-10&time=21:30&pec=true');
    expect(pec.body.marks.map((mark: { code: string }) => mark.code)).toContain('pec-after-21');
  });

  it('validates a rule and writes a diary entry on each practice that has an event computed by it', async () => {
    const api = await lawyer();
    await api.post('/rules', NEW_RULE);
    const one = await made(api);
    const two = await made(api);
    const idle = await made(api);
    for (const scene of [one, two]) {
      const h = await handEvent(api, scene.proceeding.code, '2027-03-10');
      await computedEvent(api, scene.proceeding.code, h.code, 'MIA-REGOLA-12');
      // A second event of the same rule in one practice gives one entry, not two.
      await computedEvent(api, scene.proceeding.code, h.code, 'MIA-REGOLA-12');
    }
    // A trashed event does not count: this practice has none live.
    const h3 = await handEvent(api, idle.proceeding.code, '2027-03-10');
    const c3 = await computedEvent(api, idle.proceeding.code, h3.code, 'MIA-REGOLA-12');
    await api.del(`/events/${c3.code}?version=${c3.version}`);

    const bianchi = await addMember(api, 'Avv. Bianchi');
    expect((await api.post('/rules/MIA-REGOLA-12/validate', { version: 9, validatedByMemberId: bianchi })).status).toBe(409);
    // A name written as text is no longer a validator, nor is a member that is not there.
    expect((await api.post('/rules/MIA-REGOLA-12/validate', { version: 1, validatedBy: 'Avv. Bianchi' })).status).toBe(400);
    expect((await api.post('/rules/MIA-REGOLA-12/validate', { version: 1, validatedByMemberId: '00000000-0000-4000-8000-000000000000' })).status).toBe(400);
    const res = await api.post('/rules/MIA-REGOLA-12/validate', { version: 1, validatedByMemberId: bianchi });
    expect(res.status).toBe(200);
    expect(res.body.practices).toBe(2);
    expect(res.body.rule).toMatchObject({ validated: true, validatedBy: ref(bianchi, 'Avv. Bianchi'), validatedByText: null, version: 2 });
    expect(res.body.rule.validatedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    for (const code of [one.practice.code, two.practice.code]) {
      const diary = (await api.get(`/diary?practice=${code}`)).body.entries;
      expect(diary).toHaveLength(1);
      // Who validated it is the entry's author, a member: the text does not carry his name.
      expect(diary[0]).toMatchObject({ kind: 'rule_validation', author: ref(bianchi, 'Avv. Bianchi'), authorText: null, text: 'Regola MIA-REGOLA-12 validata.' });
    }
    expect((await api.get(`/diary?practice=${idle.practice.code}`)).body.entries).toHaveLength(0);
    // The events' marks follow the validation.
    const events = (await api.get('/events')).body.events as Array<{ rule: string | null; ruleValidated: boolean | null; marks: Array<{ code: string }> }>;
    for (const event of events.filter((e) => e.rule)) {
      expect(event.ruleValidated).toBe(true);
      expect(event.marks.map((mark) => mark.code)).not.toContain('rule-unvalidated');
    }
    expect(await changesOf('rule', 'MIA-REGOLA-12')).toEqual(expect.arrayContaining([['validatedByMemberId', null, bianchi]]));
  });

  it('is validated by the session\'s member when none is named, and a catalogue rule the firm validates loses the catalogue\'s mark', async () => {
    const api = await lawyer();
    const self = await selfMember(api);
    const catalogue = (await api.get('/rules/MEM-171TER-1')).body;
    expect(catalogue).toMatchObject({ validated: true, validatedBy: null, validatedByText: 'LexCraft (G-633)' });
    // Changed, it is no longer the catalogue's to answer for: nobody validated it.
    const changed = await api.patch('/rules/MEM-171TER-1', { version: catalogue.version, quantity: 41 });
    expect(changed.body).toMatchObject({ validated: false, validatedBy: null, validatedByText: null });
    const validated = await api.post('/rules/MEM-171TER-1/validate', { version: changed.body.version });
    expect(validated.status).toBe(200);
    expect(validated.body.rule).toMatchObject({ validated: true, validatedBy: ref(self, 'avvocato'), validatedByText: null });
  });

  it('sends a validated rule back to unvalidated when a computing setting changes, and not for the rest', async () => {
    const api = await lawyer();
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const c = await computedEvent(api, proceeding.code, h.code, 'MEM-171TER-1');
    expect(c.ruleValidated).toBe(true);
    // A description is not a computing setting: still validated.
    const text = await api.patch('/rules/MEM-171TER-1', { version: 1, description: 'Memoria n. 1 (art. 171-ter)', notes: 'una nota' });
    expect(text.body).toMatchObject({ validated: true, version: 2 });
    const changes: object[] = [{ quantity: 41 }, { holidayPolicy: 'extend' }, { saturdayIsHoliday: false }, { summerSuspension: false }, { direction: 'forward' }, { followsPostponement: false }];
    for (const change of changes) {
      const rule = (await api.get('/rules/MEM-171TER-1')).body;
      if (!rule.validated) await api.post('/rules/MEM-171TER-1/validate', { version: rule.version });
      const current = (await api.get('/rules/MEM-171TER-1')).body;
      expect(current.validated).toBe(true);
      const res = await api.patch('/rules/MEM-171TER-1', { version: current.version, ...change });
      expect({ change, validated: res.body.validated, validatedBy: res.body.validatedBy }).toEqual({ change, validated: false, validatedBy: null });
    }
    const after = (await api.get(`/events/${c.code}`)).body;
    expect(after.ruleValidated).toBe(false);
    expect(after.marks.map((mark: { code: string }) => mark.code)).toContain('rule-unvalidated');
    expect(await changesOf('rule', 'MEM-171TER-1')).toEqual(expect.arrayContaining([['validatedAt', expect.any(String), null]]));
  });

  it('keeps the rule\'s code, refuses stale versions and a rule used by an event in the trash, and restores', async () => {
    const api = await lawyer();
    await api.post('/rules', NEW_RULE);
    expect((await api.patch('/rules/MIA-REGOLA-12', { version: 1, code: 'ALTRO' })).status).toBe(400);
    expect((await api.patch('/rules/MIA-REGOLA-12', { version: 4, quantity: 3 })).status).toBe(409);
    const { proceeding } = await made(api);
    const h = await handEvent(api, proceeding.code, '2027-03-10');
    const c = await computedEvent(api, proceeding.code, h.code, 'MIA-REGOLA-12');
    expect((await api.del('/rules/MIA-REGOLA-12?version=1')).status).toBe(409);
    // Even an event in the trash, which may come back, keeps the rule from the trash.
    await api.del(`/events/${c.code}?version=1`);
    expect((await api.del('/rules/MIA-REGOLA-12?version=1')).status).toBe(409);
    await prisma.workEvent.deleteMany({ where: { code: c.code } });
    const gone = await api.del('/rules/MIA-REGOLA-12?version=1');
    expect(gone.status).toBe(200);
    expect((await api.get('/rules/MIA-REGOLA-12')).status).toBe(404);
    expect((await api.get('/rules?trashed=true')).body.rules.map((r: { code: string }) => r.code)).toEqual(['MIA-REGOLA-12']);
    expect((await api.post('/rules', NEW_RULE)).status).toBe(409);
    expect((await api.post('/rules/MIA-REGOLA-12/restore', { version: 99 })).status).toBe(409);
    expect((await api.post('/rules/MIA-REGOLA-12/restore', { version: gone.body.version })).status).toBe(200);
    expect(await prisma.workRule.count({ where: { code: 'MIA-REGOLA-12', deletedAt: null } })).toBe(1);
  });
});
