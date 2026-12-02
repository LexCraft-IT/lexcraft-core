import { describe, expect, it } from 'vitest';
import {
  alertId, mergeAlerts, parseAlertId, raisedKinds, snoozeLatest, snoozeRefusal, sortAlerts, workingDaysPassed,
  SNOOZE_DEADLINE_COPY, SNOOZE_LATER_COPY, SNOOZE_PEREMPTORY_COPY, SNOOZE_SAME_DAY_COPY,
  type AlertTerm, type EventFacts, type RaisedAlert,
} from '../../src/work/alerts';
import { endOfRomeDay, romeInstant } from '../../src/work/clock';
import { isWorkingDay } from '../../src/work/terms/calendar';

/** The conditions of spec §6.1 and the snooze limits of §6.3, as pure functions (they run in the server job too). */

const TODAY = '2027-03-10'; // a Wednesday
const NOW = new Date('2027-03-10T09:00:00Z'); // 10:00 in Rome (winter time)
const open = { status: 'active' };
const working = (extraHolidays: string[] = []) => (day: string) => isWorkingDay(day, { saturdayIsHoliday: true, extraHolidays });

const facts = (overrides: Partial<EventFacts> = {}): EventFacts => ({
  type: 'deadline', status: 'to_do', date: '2027-06-01', time: null, manualOverride: null, computedDate: null, hearingOutcome: null,
  peremptory: false, noticeDays: null, recheckOn: null, doneDate: null, channel: null, receiptsComplete: false, receiptsArchived: false,
  ...overrides,
});
const kinds = (event: EventFacts, practice = open, today = TODAY, isWorking = working()) => raisedKinds(event, practice, today, isWorking).map((raised) => raised.kind);

describe('what raises an alert (spec §6.1)', () => {
  it('is nothing for an open event far from its date', () => {
    expect(kinds(facts())).toEqual([]);
  });

  it('is «scaduto» for a date past, «udienza senza esito» for a hearing, and «senza data» for none', () => {
    expect(kinds(facts({ date: '2027-03-09' }))).toEqual(['overdue']);
    expect(kinds(facts({ type: 'hearing', date: '2027-03-09' }))).toEqual(['hearing_without_outcome']);
    expect(kinds(facts({ date: null }))).toEqual(['no_date']);
    expect(kinds(facts({ date: null, computedDate: '2027-06-01' }))).toEqual([]);
  });

  it('is a hearing held with no outcome, though «tenuta» closes it, and it needs no term', () => {
    const held = facts({ type: 'hearing', status: 'held', date: '2027-03-01' });
    expect(raisedKinds(held, open, TODAY, working())).toEqual([{ kind: 'held_without_outcome', term: null }]);
    expect(kinds({ ...held, hearingOutcome: 'Rinvio' })).toEqual([]);
  });

  it('rings within the notice days of the effective date: 7 when none, the event\'s own otherwise, 0 for the day itself', () => {
    expect(kinds(facts({ date: '2027-03-10' }))).toEqual(['due']);
    expect(kinds(facts({ date: '2027-03-17' }))).toEqual(['due']);
    expect(kinds(facts({ date: '2027-03-18' }))).toEqual([]);
    expect(kinds(facts({ date: '2027-03-18', noticeDays: 8 }))).toEqual(['due']);
    expect(kinds(facts({ date: '2027-03-14', noticeDays: 3 }))).toEqual([]);
    expect(kinds(facts({ date: '2027-03-11', noticeDays: 0 }))).toEqual([]);
    expect(kinds(facts({ date: '2027-03-10', noticeDays: 0 }))).toEqual(['due']);
  });

  it('counts the override and the computed day as the effective date', () => {
    expect(kinds(facts({ date: null, computedDate: '2027-06-01', manualOverride: '2027-03-12' }))).toEqual(['due']);
    expect(kinds(facts({ date: null, computedDate: '2027-03-12', manualOverride: '2027-06-01' }))).toEqual([]);
  });

  it('rings for the recheck date of a check within the notice days, and keeps ringing once it is past', () => {
    expect(kinds(facts({ type: 'check', recheckOn: '2027-03-12' }))).toEqual(['recheck']);
    expect(kinds(facts({ type: 'check', recheckOn: '2027-03-18' }))).toEqual([]);
    expect(kinds(facts({ type: 'check', recheckOn: '2027-03-01' }))).toEqual(['recheck']);
    expect(kinds(facts({ type: 'check', recheckOn: '2027-03-12', noticeDays: 1 }))).toEqual([]);
    // Only a check has one.
    expect(kinds(facts({ type: 'deadline', recheckOn: '2027-03-12' }))).toEqual([]);
    // The recheck is about the recheck date: a term it falls on is not peremptory.
    expect(raisedKinds(facts({ type: 'check', peremptory: true, recheckOn: '2027-03-12' }), open, TODAY, working())[0].term).toEqual({ day: '2027-03-12', time: null, peremptory: false });
  });

  it('is nothing for a closing state (but the held hearing and the receipts), or a closed practice', () => {
    for (const status of ['done', 'filed', 'accepted', 'postponed', 'not_due']) {
      expect(kinds(facts({ status, date: '2027-03-09' }))).toEqual([]);
      expect(kinds(facts({ status, date: null }))).toEqual([]);
      expect(kinds(facts({ status, date: '2027-03-11' }))).toEqual([]);
    }
    expect(kinds(facts({ date: '2027-03-09' }), { status: 'closed' })).toEqual([]);
    expect(kinds(facts({ date: null }), { status: 'closed' })).toEqual([]);
    expect(kinds(facts({ status: 'filed', channel: 'telematic', doneDate: '2027-02-01' }), { status: 'closed' })).toEqual([]);
  });

  it('keeps the term with the alerts about a term: the day, its time, whether it is peremptory', () => {
    expect(raisedKinds(facts({ date: '2027-03-10', time: '12:00', peremptory: true }), open, TODAY, working())).toEqual([{ kind: 'due', term: { day: '2027-03-10', time: '12:00', peremptory: true } }]);
    expect(raisedKinds(facts({ date: '2027-03-01' }), open, TODAY, working())[0].term?.day).toBe('2027-03-01');
    expect(raisedKinds(facts({ date: null }), open, TODAY, working())[0].term).toBeNull();
  });
});

describe('the receipts of a telematic filing (the workbook\'s «MANCA ACCETTAZIONE» and «RICEVUTE DA ARCHIVIARE»)', () => {
  const filed = (overrides: Partial<EventFacts> = {}) => facts({ status: 'filed', channel: 'telematic', date: '2027-03-20', doneDate: '2027-03-02', ...overrides });

  it('counts working days from the filing: 5 for a missing acceptance, 3 for receipts to archive', () => {
    // Filed on Tuesday 2 March: Wed 3, Thu 4, Fri 5 are three working days; Mon 8 and Tue 9 make five.
    expect(kinds(filed(), open, '2027-03-04')).toEqual([]);
    expect(kinds(filed(), open, '2027-03-05')).toEqual(['receipt_to_archive']);
    expect(kinds(filed(), open, '2027-03-08')).toEqual(['receipt_to_archive']);
    expect(kinds(filed(), open, '2027-03-09')).toEqual(['receipt_missing', 'receipt_to_archive']);
    expect(kinds(filed(), open, '2027-03-10')).toEqual(['receipt_missing', 'receipt_to_archive']);
  });

  it('does not count a weekend, a national holiday or one of the court\'s', () => {
    // Filed on Friday 2027-03-05: Saturday and Sunday do not count.
    expect(kinds(filed({ doneDate: '2027-03-05' }), open, '2027-03-11')).toEqual(['receipt_to_archive']);
    expect(kinds(filed({ doneDate: '2027-03-05' }), open, '2027-03-12')).toEqual(['receipt_missing', 'receipt_to_archive']);
    // A holiday of the court on Tuesday the 9th: the fifth working day is the 15th.
    const holiday = working(['2027-03-09']);
    expect(kinds(filed({ doneDate: '2027-03-05' }), open, '2027-03-12', holiday)).toEqual(['receipt_to_archive']);
    expect(kinds(filed({ doneDate: '2027-03-05' }), open, '2027-03-15', holiday)).toEqual(['receipt_missing', 'receipt_to_archive']);
    // Easter Monday 2027 (29 March) is national: filed on Friday 26th, three working days are 30, 31 March and 1 April.
    expect(kinds(filed({ doneDate: '2027-03-26' }), open, '2027-04-01')).toEqual(['receipt_to_archive']);
    expect(kinds(filed({ doneDate: '2027-03-26' }), open, '2027-03-31')).toEqual([]);
  });

  it('counts from the effective date when no filing date was written', () => {
    expect(kinds(filed({ doneDate: null, date: '2027-03-02' }), open, '2027-03-09')).toEqual(['receipt_missing', 'receipt_to_archive']);
    expect(kinds(filed({ doneDate: null, date: null }), open, '2027-03-09')).toEqual([]);
  });

  it('stops when the receipts are complete (the missing one) or archived (the other)', () => {
    expect(kinds(filed({ receiptsComplete: true }), open, TODAY)).toEqual(['receipt_to_archive']);
    expect(kinds(filed({ receiptsArchived: true }), open, TODAY)).toEqual(['receipt_missing']);
    expect(kinds(filed({ receiptsComplete: true, receiptsArchived: true }), open, TODAY)).toEqual([]);
  });

  it('applies to events in their closing states on purpose: «Depositato», «Accettato», «Fatto»', () => {
    expect(kinds(filed({ status: 'accepted' }), open, TODAY)).toEqual(['receipt_to_archive']);
    expect(kinds(filed({ status: 'done' }), open, TODAY)).toEqual(['receipt_to_archive']);
    // A missing acceptance is about a filing still unaccepted.
    expect(kinds(filed({ status: 'accepted', receiptsComplete: false }), open, TODAY)).not.toContain('receipt_missing');
    // Other states and other channels have no receipts to wait for.
    expect(kinds(filed({ status: 'to_do', doneDate: null }), open, TODAY)).toEqual([]);
    expect(kinds(filed({ status: 'held' }), open, TODAY)).toEqual([]);
    expect(kinds(filed({ channel: 'pec' }), open, TODAY)).toEqual([]);
    expect(kinds(filed({ channel: null }), open, TODAY)).toEqual([]);
  });

  it('is about the receipts, not a term: no term, so no limit from a deadline', () => {
    expect(raisedKinds(filed({ peremptory: true }), open, TODAY, working()).every((raised) => raised.term === null)).toBe(true);
  });

  it('counts at most what it is asked, over a long time', () => {
    expect(workingDaysPassed('2020-01-01', '2027-03-10', working(), 5)).toBe(5);
    expect(workingDaysPassed('2027-03-10', '2027-03-10', working(), 5)).toBe(0);
    expect(workingDaysPassed('2027-03-12', '2027-03-10', working(), 5)).toBe(0);
  });
});

describe('the name of an alert', () => {
  it('is its event, day, state and kind, and reads back', () => {
    const id = alertId('E-0001', '2027-03-10', 'to_do', 'due');
    expect(id).toBe('E-0001.2027-03-10.to_do.due');
    expect(parseAlertId(id)).toEqual({ code: 'E-0001', day: '2027-03-10', state: 'to_do', kind: 'due' });
    expect(alertId('E-0042', null, 'accepted', 'receipt_to_archive')).toBe('E-0042.none.accepted.receipt_to_archive');
    expect(parseAlertId('E-0042.none.accepted.receipt_to_archive')).toMatchObject({ day: null, state: 'accepted' });
  });

  it('refuses what is not one', () => {
    for (const id of ['', 'E-1.2027-03-10.to_do.due', 'E-0001.2027-3-10.to_do.due', 'E-0001.2027-03-10.to_do.nope', 'E-0001.2027-03-10.to_do', 'P-001.2027-03-10.to_do.due', 'E-0001.2027-03-10.to_do.due.x', '../E-0001.none.to_do.due']) {
      expect(parseAlertId(id)).toBeNull();
    }
  });
});

describe('one alert across the registers (spec §6.2)', () => {
  const alert = (registerId: string, over: Partial<RaisedAlert> = {}): RaisedAlert => ({
    id: 'E-0001.2027-03-10.to_do.due', kind: 'due', text: 'In scadenza', state: 'to_do', effectiveDate: '2027-03-10', daysLeft: 0, term: null,
    event: { code: 'E-0001', title: 't', type: 'deadline', practice: 'P-001', proceeding: 'P-001-A', time: null, peremptory: false, responsible: null, marks: [] },
    sources: [{ registerId, registerName: `Registro ${registerId}`, eventId: `ev-${registerId}` }], ...over,
  });

  it('merges the same event, day, state and kind into one, naming both registers, and keeps the first copy', () => {
    const merged = mergeAlerts([alert('main', { text: 'primo' }), alert('branch', { text: 'secondo' })]);
    expect(merged).toHaveLength(1);
    expect(merged[0].text).toBe('primo');
    expect(merged[0].sources.map((source) => source.registerId)).toEqual(['main', 'branch']);
    expect(mergeAlerts([alert('main'), alert('main')])[0].sources).toHaveLength(1);
  });

  it('merges the term prudently: peremptory if any copy is, the earliest time, the event\'s own fields following', () => {
    const term = (over: Partial<AlertTerm>): AlertTerm => ({ day: '2027-03-10', time: null, peremptory: false, ...over });
    const copy = (registerId: string, t: AlertTerm | null, peremptory = false) => alert(registerId, { term: t, event: { ...alert('x').event, peremptory, time: t?.time ?? null } });
    const peremptory = mergeAlerts([copy('main', term({}), false), copy('branch', term({ peremptory: true }), true)])[0];
    expect(peremptory.term).toEqual(term({ peremptory: true }));
    expect(peremptory.event.peremptory).toBe(true);
    expect(mergeAlerts([copy('branch', term({ peremptory: true }), true), copy('main', term({}), false)])[0].term?.peremptory).toBe(true);
    const timed = mergeAlerts([copy('main', term({ time: '12:00' })), copy('branch', term({ time: '11:00' }))])[0];
    expect(timed.term?.time).toBe('11:00');
    expect(timed.event.time).toBe('11:00');
    // A copy with no time ends with its day: the time of the other is earlier.
    expect(mergeAlerts([copy('main', term({})), copy('branch', term({ time: '17:30' }))])[0].term?.time).toBe('17:30');
    expect(mergeAlerts([copy('main', null), copy('branch', term({ peremptory: true }))])[0].term?.peremptory).toBe(true);
    expect(mergeAlerts([copy('main', term({ time: '12:00' })), copy('branch', term({ time: '11:00' })), copy('third', term({ time: '10:15' }))])[0].term?.time).toBe('10:15');
    // The merged term is what the snooze limits read.
    expect(snoozeLatest(timed.term, NOW)?.toISOString()).toBe('2027-03-10T10:00:00.000Z');
    expect(snoozeLatest(peremptory.term, NOW)).toBeNull();
  });

  it('keeps apart a different day, state or kind', () => {
    const other = (id: string) => alert('branch', { id });
    expect(mergeAlerts([alert('main'), other('E-0001.2027-03-11.to_do.due')])).toHaveLength(2);
    expect(mergeAlerts([alert('main'), other('E-0001.2027-03-10.draft.due')])).toHaveLength(2);
    expect(mergeAlerts([alert('main'), other('E-0001.2027-03-10.to_do.overdue')])).toHaveLength(2);
  });

  it('sorts what is already wrong first, then by date, nothing dated last', () => {
    const at = (kind: RaisedAlert['kind'], effectiveDate: string | null, code: string) => ({ kind, effectiveDate, event: { code } });
    const sorted = sortAlerts([at('due', '2027-03-12', 'E-0003'), at('no_date', null, 'E-0005'), at('overdue', '2027-03-01', 'E-0002'), at('due', '2027-03-11', 'E-0004'), at('overdue', '2027-03-01', 'E-0001'), at('due', null, 'E-0009')]);
    expect(sorted.map((entry) => entry.event.code)).toEqual(['E-0001', 'E-0002', 'E-0005', 'E-0004', 'E-0003', 'E-0009']);
  });
});

describe('the clock of Rome', () => {
  it('reads a time of day as an instant, in winter and in summer, and on the days the clocks change', () => {
    expect(romeInstant('2027-03-10', '10:00').toISOString()).toBe('2027-03-10T09:00:00.000Z');
    expect(romeInstant('2027-07-10', '10:00').toISOString()).toBe('2027-07-10T08:00:00.000Z');
    // 28 March 2027: at 02:00 the clocks go to 03:00. 12:00 is already summer time.
    expect(romeInstant('2027-03-28', '12:00').toISOString()).toBe('2027-03-28T10:00:00.000Z');
    expect(romeInstant('2027-03-28', '23:30').toISOString()).toBe('2027-03-28T21:30:00.000Z');
    // 31 October 2027: back to 02:00 at 03:00. 12:00 is winter time.
    expect(romeInstant('2027-10-31', '12:00').toISOString()).toBe('2027-10-31T11:00:00.000Z');
    expect(romeInstant('2027-10-31', '00:30').toISOString()).toBe('2027-10-30T22:30:00.000Z');
  });

  it('ends a day on its last millisecond, whatever its length', () => {
    expect(endOfRomeDay('2027-03-10').toISOString()).toBe('2027-03-10T22:59:59.999Z');
    expect(endOfRomeDay('2027-03-28').toISOString()).toBe('2027-03-28T21:59:59.999Z');
    expect(endOfRomeDay('2027-10-31').toISOString()).toBe('2027-10-31T22:59:59.999Z');
  });
});

describe('how far an alert may be snoozed (spec §6.3)', () => {
  const term = (over: Partial<AlertTerm> = {}): AlertTerm => ({ day: TODAY, time: null, peremptory: false, ...over });
  const at = (iso: string) => new Date(iso);

  it('allows a later time on the same day, up to the end of it', () => {
    expect(snoozeRefusal(term(), at('2027-03-10T14:00:00Z'), NOW)).toBeNull();
    expect(snoozeRefusal(term(), endOfRomeDay(TODAY), NOW)).toBeNull();
    expect(snoozeRefusal(null, at('2027-03-10T14:00:00Z'), NOW)).toBeNull();
    expect(snoozeRefusal(term({ day: '2027-03-12' }), at('2027-03-10T14:00:00Z'), NOW)).toBeNull();
  });

  it('refuses a time that is not later, and another day', () => {
    expect(snoozeRefusal(term(), at('2027-03-10T09:00:00Z'), NOW)).toBe(SNOOZE_LATER_COPY);
    expect(snoozeRefusal(term(), at('2027-03-10T08:00:00Z'), NOW)).toBe(SNOOZE_LATER_COPY);
    expect(snoozeRefusal(term(), at('2027-03-10T23:00:00Z'), NOW)).toBe(SNOOZE_SAME_DAY_COPY);
    expect(snoozeRefusal(null, at('2027-03-11T09:00:00Z'), NOW)).toBe(SNOOZE_SAME_DAY_COPY);
  });

  it('never goes past the deadline itself: its time on its day', () => {
    const noon = term({ time: '12:00' }); // 11:00Z
    expect(snoozeRefusal(noon, at('2027-03-10T11:00:00Z'), NOW)).toBeNull();
    expect(snoozeRefusal(noon, at('2027-03-10T11:00:01Z'), NOW)).toBe(SNOOZE_DEADLINE_COPY);
    expect(snoozeLatest(noon, NOW)?.toISOString()).toBe('2027-03-10T11:00:00.000Z');
    // The deadline is already past (an overdue alert): nothing to snooze to.
    expect(snoozeRefusal(term({ day: '2027-03-09' }), at('2027-03-10T14:00:00Z'), NOW)).toBe(SNOOZE_DEADLINE_COPY);
    expect(snoozeRefusal(term({ time: '09:30' }), at('2027-03-10T14:00:00Z'), NOW)).toBe(SNOOZE_DEADLINE_COPY);
    expect(snoozeLatest(term({ day: '2027-03-09' }), NOW)).toBeNull();
  });

  it('never snoozes a peremptory term on its last day (or after it), but does the days before', () => {
    expect(snoozeRefusal(term({ peremptory: true }), at('2027-03-10T14:00:00Z'), NOW)).toBe(SNOOZE_PEREMPTORY_COPY);
    expect(snoozeRefusal(term({ peremptory: true, day: '2027-03-09' }), at('2027-03-10T14:00:00Z'), NOW)).toBe(SNOOZE_PEREMPTORY_COPY);
    expect(snoozeLatest(term({ peremptory: true }), NOW)).toBeNull();
    expect(snoozeRefusal(term({ peremptory: true, day: '2027-03-11' }), at('2027-03-10T14:00:00Z'), NOW)).toBeNull();
    // Not peremptory, same day: allowed.
    expect(snoozeRefusal(term(), at('2027-03-10T14:00:00Z'), NOW)).toBeNull();
  });

  it('answers with fixed texts that repeat nothing sent', () => {
    for (const copy of [SNOOZE_LATER_COPY, SNOOZE_SAME_DAY_COPY, SNOOZE_PEREMPTORY_COPY, SNOOZE_DEADLINE_COPY]) expect(copy).toMatch(/^[A-Z]/);
  });
});
