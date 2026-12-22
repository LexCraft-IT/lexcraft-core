import { describe, expect, it } from 'vitest';
import { noticeItems, noticeLine, noticeText, type NoticeItem } from '../../src/work/notice';
import type { RaisedAlert } from '../../src/work/alerts';

/** The text of the sidecar's notification and its line on stdout (spec §6.3): counts by kind, never a name. Pure. */

const item = (kind: NoticeItem['kind'], eventType: string, daysLeft: number | null): NoticeItem => ({ kind, eventType, daysLeft });

describe('the text of the notification', () => {
  it('counts by kind and by day, in Italian', () => {
    expect(noticeText([item('due', 'deadline', 0), item('due', 'deadline', 0), item('due', 'hearing', 1)])).toBe('2 scadenze oggi, 1 udienza domani');
    expect(noticeText([item('overdue', 'deadline', -3)])).toBe('1 scadenza scaduta');
    expect(noticeText([item('overdue', 'deadline', -3), item('overdue', 'deadline', -1), item('overdue', 'check', -1)])).toBe('2 scadenze scadute, 1 monitoraggio scaduto');
  });

  it('puts what is already wrong first, then what is near, then the rest', () => {
    const text = noticeText([
      item('receipt_to_archive', 'deadline', 5), item('no_date', 'deadline', null), item('due', 'hearing', 4), item('due', 'deadline', 0),
      item('hearing_without_outcome', 'hearing', -2), item('held_without_outcome', 'hearing', -9), item('overdue', 'deadline', -1),
      item('recheck', 'check', 2), item('receipt_missing', 'deadline', 5), item('receipt_missing', 'deadline', 5),
    ]);
    expect(text).toBe('1 scadenza scaduta, 2 udienze senza esito, 1 scadenza oggi, 1 udienza nei prossimi giorni, 1 monitoraggio da ricontrollare, 1 evento senza data, 2 depositi senza accettazione, 1 ricevuta da archiviare');
  });

  it('is empty when nothing is new, and uses the plural from two', () => {
    expect(noticeText([])).toBe('');
    expect(noticeText([item('no_date', 'deadline', null), item('no_date', 'hearing', null)])).toBe('2 eventi senza data');
    expect(noticeText([item('receipt_to_archive', 'deadline', 1), item('receipt_to_archive', 'deadline', 1)])).toBe('2 ricevute da archiviare');
  });

  it('names no client, no counterparty and no event, whatever the alerts carry', () => {
    const canaries = ['CANARIO-CLIENTE-Rossi', 'CANARIO-CONTROPARTE-Bianchi', 'CANARIO-TITOLO-Memoria', 'CANARIO-PRATICA-P001', 'CANARIO-RESPONSABILE-Verdi'];
    const alert = (kind: RaisedAlert['kind'], type: string, daysLeft: number): Pick<RaisedAlert, 'kind' | 'daysLeft' | 'event'> => ({
      kind, daysLeft,
      event: { code: 'E-0001', title: canaries[2], type, practice: canaries[3], proceeding: canaries[0], time: null, peremptory: false, responsible: canaries[4], marks: [{ code: 'x', text: canaries[1] }] },
    });
    const text = noticeText(noticeItems([alert('due', 'deadline', 0), alert('overdue', 'deadline', -1), alert('due', 'hearing', 1), alert('recheck', 'check', 0)]));
    expect(text).not.toBe('');
    for (const canary of canaries) expect(text).not.toContain(canary);
    expect(noticeItems([alert('due', 'deadline', 0)])).toEqual([{ kind: 'due', eventType: 'deadline', daysLeft: 0 }]);
    expect(JSON.stringify(noticeItems([alert('due', 'deadline', 0)]))).not.toContain('CANARIO');
  });
});

describe('the line for the shell', () => {
  it('is LEXCRAFT_NOTIFY, the count and the base64 of the UTF-8 text, on one line', () => {
    const line = noticeLine(3, '2 scadenze oggi, 1 udienza domani — è più');
    expect(line).toMatch(/^LEXCRAFT_NOTIFY count=3 text=[A-Za-z0-9+/]+={0,2}\n$/);
    expect(line.split('\n')).toHaveLength(2);
    const encoded = /text=(\S+)\n$/.exec(line)![1];
    expect(Buffer.from(encoded, 'base64').toString('utf8')).toBe('2 scadenze oggi, 1 udienza domani — è più');
  });
});
