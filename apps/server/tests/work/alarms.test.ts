import { describe, expect, it } from 'vitest';
import { CLOSING_STATES, effectiveDay, eventAlarm, isClosingState, isOpenEvent } from '../../src/work/alarms';

/** The legal alarms of an event, a pure function (spec §6.1, first bullets), shared with the alerts of PR 4. */

const TODAY = '2027-03-10';
const open = { status: 'active' };
const event = (overrides: Partial<Parameters<typeof eventAlarm>[0]> = {}): Parameters<typeof eventAlarm>[0] => ({
  type: 'deadline', status: 'to_do', date: '2027-03-20', manualOverride: null, computedDate: null, hearingOutcome: null, ...overrides,
});

describe('which states close an event', () => {
  it('are the last six of the fixed list, and the first two are open', () => {
    expect([...CLOSING_STATES]).toEqual(['done', 'filed', 'accepted', 'held', 'postponed', 'not_due']);
    expect(isClosingState('to_do')).toBe(false);
    expect(isClosingState('draft')).toBe(false);
    for (const state of CLOSING_STATES) expect(isClosingState(state)).toBe(true);
  });

  it('keeps a closed practice\'s events closed, whatever their state', () => {
    expect(isOpenEvent({ status: 'to_do' }, open)).toBe(true);
    expect(isOpenEvent({ status: 'draft' }, { status: 'waiting' })).toBe(true);
    expect(isOpenEvent({ status: 'to_do' }, { status: 'closed' })).toBe(false);
    expect(isOpenEvent({ status: 'filed' }, open)).toBe(false);
  });
});

describe('the effective date', () => {
  it('is the override, then the computed day, then the hand-written one', () => {
    expect(effectiveDay({ date: '2027-01-01', manualOverride: null, computedDate: null })).toBe('2027-01-01');
    expect(effectiveDay({ date: null, manualOverride: null, computedDate: '2027-02-02' })).toBe('2027-02-02');
    expect(effectiveDay({ date: null, manualOverride: '2027-03-03', computedDate: '2027-02-02' })).toBe('2027-03-03');
    expect(effectiveDay({ date: null, manualOverride: null, computedDate: null })).toBeNull();
  });
});

describe('the alarm of an event', () => {
  it('is none for a date that is today or ahead, and «scaduto» for a deadline of yesterday', () => {
    expect(eventAlarm(event({ date: TODAY }), open, TODAY)).toBeNull();
    expect(eventAlarm(event({ date: '2027-03-11' }), open, TODAY)).toBeNull();
    expect(eventAlarm(event({ date: '2027-03-09' }), open, TODAY)).toEqual({ code: 'overdue', text: 'Scaduto', daysPast: 1 });
    expect(eventAlarm(event({ type: 'check', date: '2027-02-08' }), open, TODAY)).toMatchObject({ code: 'overdue', daysPast: 30 });
  });

  it('is «udienza senza esito» for a hearing whose date is past and that is still open', () => {
    expect(eventAlarm(event({ type: 'hearing', date: '2027-03-01' }), open, TODAY)).toEqual({ code: 'hearing_without_outcome', text: 'Udienza senza esito', daysPast: 9 });
    expect(eventAlarm(event({ type: 'hearing', date: '2027-03-12' }), open, TODAY)).toBeNull();
  });

  it('is «senza data» for an event with no effective date', () => {
    expect(eventAlarm(event({ date: null }), open, TODAY)).toEqual({ code: 'no_date', text: 'Senza data' });
    expect(eventAlarm(event({ date: null, computedDate: '2027-04-01' }), open, TODAY)).toBeNull();
  });

  it('counts the override and the computed day, not the hand-written one that is gone', () => {
    expect(eventAlarm(event({ date: null, computedDate: '2027-03-01', manualOverride: '2027-03-30' }), open, TODAY)).toBeNull();
    expect(eventAlarm(event({ date: null, computedDate: '2027-03-30', manualOverride: '2027-03-01' }), open, TODAY)).toMatchObject({ code: 'overdue' });
  });

  it('is raised for a hearing held with no outcome written, though «tenuta» closes it', () => {
    expect(eventAlarm(event({ type: 'hearing', status: 'held', date: '2027-03-01', hearingOutcome: null }), open, TODAY)).toEqual({ code: 'held_without_outcome', text: 'Udienza tenuta senza esito scritto' });
    expect(eventAlarm(event({ type: 'hearing', status: 'held', date: '2027-03-01', hearingOutcome: '  ' }), open, TODAY)).toMatchObject({ code: 'held_without_outcome' });
    expect(eventAlarm(event({ type: 'hearing', status: 'held', date: '2027-03-01', hearingOutcome: 'Rinvio' }), open, TODAY)).toBeNull();
  });

  it('is none for a closing state or a closed practice', () => {
    for (const status of CLOSING_STATES.filter((state) => state !== 'held')) {
      expect(eventAlarm(event({ status, date: '2027-01-01' }), open, TODAY)).toBeNull();
      expect(eventAlarm(event({ status, date: null }), open, TODAY)).toBeNull();
    }
    expect(eventAlarm(event({ date: '2027-01-01' }), { status: 'closed' }, TODAY)).toBeNull();
    expect(eventAlarm(event({ date: null }), { status: 'closed' }, TODAY)).toBeNull();
    expect(eventAlarm(event({ type: 'hearing', status: 'held', date: '2027-03-01' }), { status: 'closed' }, TODAY)).toBeNull();
  });
});
