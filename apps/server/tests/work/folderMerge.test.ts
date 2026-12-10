import { describe, expect, it } from 'vitest';
import { parseDocument, renderDocument } from '../../src/work/folder/frontMatter';
import { carryObsidianKeys, entryKey, escapeDiaryText, mergeDocs, normBody, parseDiary, practiceNotes, sameDocument, sameValue, type Doc } from '../../src/work/folder/merge';
import { conflictsDocument, reviewId, shown } from '../../src/work/folder/review';

/**
 * The pure half of the folder's read-back (spec §8.2, §8.4): documents compared as data. No database, no disk: this file also
 * runs in the server job.
 */

const doc = (front: Record<string, unknown>, body = ''): Doc => ({ front, body });
const spec = { editable: new Set(['cliente', 'stato', 'esito']), readOnly: (key: string) => !['cliente', 'stato', 'esito'].includes(key), identity: ['codice'] };

describe('the three-way merge', () => {
  const base = doc({ codice: 'P-001', cliente: 'Rossi', stato: 'active', esito: null, calcolato_prossima_data: '2027-03-10' }, 'Appunti.');

  it('applies a field only the file changed, and leaves alone one it did not touch', () => {
    const merged = mergeDocs(base, doc({ ...base.front, cliente: 'Verdi' }, 'Appunti.'), base, spec);
    expect(merged.apply).toEqual([{ key: 'cliente', value: 'Verdi' }]);
    expect(merged.conflicts).toEqual([]);
    expect(merged.body).toBeNull();
  });

  it('calls it a conflict when both sides changed the same field differently, and converged when to the same value', () => {
    const file = doc({ ...base.front, cliente: 'Verdi' }, 'Appunti.');
    const conflict = mergeDocs(base, file, doc({ ...base.front, cliente: 'Bianchi' }, 'Appunti.'), spec);
    expect(conflict.conflicts).toEqual([{ key: 'cliente', file: 'Verdi', database: 'Bianchi' }]);
    expect(conflict.apply).toEqual([]);
    const same = mergeDocs(base, file, doc({ ...base.front, cliente: 'Verdi' }, 'Appunti.'), spec);
    expect(same.conflicts).toEqual([]);
    expect(same.apply).toEqual([]);
  });

  it('merges field by field: one conflict does not hold back another field', () => {
    const file = doc({ ...base.front, cliente: 'Verdi', esito: 'vinta' }, 'Appunti.');
    const ours = doc({ ...base.front, cliente: 'Bianchi' }, 'Appunti.');
    const merged = mergeDocs(base, file, ours, spec);
    expect(merged.apply).toEqual([{ key: 'esito', value: 'vinta' }]);
    expect(merged.conflicts.map((c) => c.key)).toEqual(['cliente']);
  });

  it('applies the file over the app when the lawyer chose it', () => {
    const file = doc({ ...base.front, cliente: 'Verdi' }, 'Nuovo testo.');
    const ours = doc({ ...base.front, cliente: 'Bianchi' }, 'Altro testo.');
    const merged = mergeDocs(base, file, ours, spec, true);
    expect(merged.apply).toEqual([{ key: 'cliente', value: 'Verdi' }]);
    expect(merged.body).toEqual({ apply: 'Nuovo testo.' });
    expect(merged.conflicts).toEqual([]);
    expect(merged.bodyConflict).toBeNull();
  });

  it('merges the body as a whole: only if one side changed it', () => {
    expect(mergeDocs(base, doc(base.front, 'Scritto fuori.'), base, spec).body).toEqual({ apply: 'Scritto fuori.' });
    expect(mergeDocs(base, doc(base.front, 'Scritto fuori.'), doc(base.front, 'Scritto nell’app.'), spec).bodyConflict).toEqual({ file: 'Scritto fuori.', database: 'Scritto nell’app.' });
    expect(mergeDocs(base, doc(base.front, 'Appunti.\n\n'), base, spec).body).toBeNull();
  });

  it('ignores and reports a computed or read-only key, and never applies it', () => {
    const merged = mergeDocs(base, doc({ ...base.front, calcolato_prossima_data: '1999-01-01', pratica: '[[P-009]]' }, 'Appunti.'), base, spec);
    expect(merged.ignored.sort()).toEqual(['calcolato_prossima_data', 'pratica']);
    expect(merged.apply).toEqual([]);
  });

  it('takes a missing key for no change, and an empty value for «none»', () => {
    const { cliente: _gone, ...without } = base.front;
    expect(mergeDocs(base, doc(without, 'Appunti.'), base, spec).apply).toEqual([]);
    expect(mergeDocs(base, doc({ ...base.front, cliente: '' }, 'Appunti.'), base, spec).apply).toEqual([{ key: 'cliente', value: '' }]);
    expect(sameValue('', null)).toBe(true);
    expect(sameValue(undefined, null)).toBe(true);
    expect(sameValue(['a'], ['a'])).toBe(true);
    expect(sameValue(['a'], ['b'])).toBe(false);
  });
});

describe('the practice body, the diary, and sameness', () => {
  it('takes the practice notes out of the app’s blocks, wherever the person wrote them', () => {
    const body = ['Mie note.', '<!-- lexcraft:begin fonti -->\n## Fonti\n\n- [[a]]\n<!-- lexcraft:end -->', 'Altre note.'].join('\n\n');
    expect(practiceNotes(body)).toBe('Mie note.\n\nAltre note.');
    expect(practiceNotes('<!-- lexcraft:begin fonti -->\n## Fonti\n<!-- lexcraft:end -->')).toBe('');
    // A block cut in half is refused, never guessed at.
    expect(practiceNotes('Testo\n<!-- lexcraft:begin fonti -->\n## Fonti')).toBeNull();
    expect(practiceNotes('Testo\n<!-- lexcraft:end -->')).toBeNull();
  });

  it('reads the diary by its headings, with the id, the author and the text', () => {
    const body = ['# Diario', '## 2027-01-05 · nota\n<!-- id:d1 -->\n*Avv. Bianchi*\n\nColloquio.\n## non è un titolo di voce', '## 2027-01-06 · esito\n<!-- id:d2 -->\n\n*in corsivo*', '## 2027-02-01\nNuova voce.'].join('\n\n');
    const entries = parseDiary(body);
    expect(entries).toEqual([
      { id: 'd1', date: '2027-01-05', kind: 'note', author: 'Avv. Bianchi', text: 'Colloquio.\n## non è un titolo di voce' },
      { id: 'd2', date: '2027-01-06', kind: 'outcome', author: null, text: '*in corsivo*' },
      { id: null, date: '2027-02-01', kind: 'note', author: null, text: 'Nuova voce.' },
    ]);
    expect(entryKey(entries[0])).not.toBe(entryKey({ ...entries[0], text: 'Colloquio cambiato.' }));
    expect(entryKey(entries[1])).toBe(entryKey({ ...entries[1], text: '*in corsivo*\n' }));
  });

  it('escapes a line of an entry that looks like a heading so that what is written is what is read, whatever the text holds', () => {
    const text = 'Verbale:\n## 2027-01-04\nudienza.\n\\## 2027-01-03 · esito\n\\\\## 2027-01-02 · nota\n## Non una voce';
    const written = escapeDiaryText(text);
    expect(written.split('\n')).toEqual(['Verbale:', '\\## 2027-01-04', 'udienza.', '\\\\## 2027-01-03 · esito', '\\\\\\## 2027-01-02 · nota', '## Non una voce']);
    const body = `# Diario\n\n## 2027-01-05 · nota\n<!-- id:d1 -->\n\n${written}\n\n## 2027-02-01\nNuova.`;
    expect(parseDiary(body)).toEqual([
      { id: 'd1', date: '2027-01-05', kind: 'note', author: null, text },
      { id: null, date: '2027-02-01', kind: 'note', author: null, text: 'Nuova.' },
    ]);
  });

  it('knows two texts are the same document whatever the quoting, the order, the line ends or Obsidian’s own keys', () => {
    const a = renderDocument({ codice: 'P-001', cliente: 'Rossi', stato: 'active', importo_preventivo: 1500.5 }, 'Testo.');
    const b = '---\r\nstato: "active"\r\ncodice: P-001\r\ncliente: Rossi\r\nimporto_preventivo: 1500.50\r\ntags: [x]\r\n---\r\n\r\nTesto.\r\n\r\n';
    expect(sameDocument(a, b)).toBe(true);
    expect(sameDocument(a, b.replace('Rossi', 'Verdi'))).toBe(false);
    expect(sameDocument(a, 'senza front matter')).toBe(false);
  });

  it('carries the keys Obsidian added over a rewrite, and nothing else a person wrote in the front matter', () => {
    const planned = renderDocument({ codice: 'P-001', cliente: 'Rossi' }, 'Testo.');
    const onDisk = renderDocument({ codice: 'P-001', cliente: 'Verdi', tags: ['urgente'], aliases: 'Rossi c. Mondo' }, 'Testo.');
    const merged = parseDocument(carryObsidianKeys(planned, onDisk));
    expect(merged.front).toEqual({ codice: 'P-001', cliente: 'Rossi', tags: ['urgente'], aliases: 'Rossi c. Mondo' });
    expect(merged.body.trim()).toBe('Testo.');
    expect(carryObsidianKeys(planned, 'rotto')).toBe(planned);
    expect(carryObsidianKeys(planned, planned)).toBe(planned);
    expect(normBody('\n\nTesto.\r\n\r\n')).toBe('Testo.');
  });
});

describe('the lists left for the lawyer', () => {
  it('names a finding by a hash of its path and text, and says no value in the file an agent reads', () => {
    expect(reviewId('conflict', 'Pratiche/P-001/P-001.md', 'a')).toMatch(/^[0-9a-f]{24}$/);
    expect(reviewId('conflict', 'Pratiche/P-001/P-001.md', 'a')).not.toBe(reviewId('conflict', 'Pratiche/P-001/P-001.md', 'b'));
    expect(reviewId('deleted', 'x.md', null)).not.toBe(reviewId('invalid', 'x.md', null));
    const text = conflictsDocument({
      scannedAt: null,
      conflicts: [{ id: 'a', entity: 'practice', code: 'P-001', path: 'Pratiche/P-001/P-001.md', fields: [{ field: 'cliente', file: 'CANARIO-FILE', database: 'CANARIO-APP' }] }],
      invalid: [{ id: 'b', entity: 'event', code: 'E-0001', path: 'Pratiche/P-001/Eventi/E-0001.md', reason: '«data» è una data non valida.' }],
      deletions: [{ id: 'c', entity: 'note', code: 'n', path: 'Pratiche/P-001/Note/Appunto.md', actions: ['trash', 'keep'] }],
      ignored: [{ id: 'd', entity: 'event', code: 'E-0001', path: 'Pratiche/P-001/Eventi/E-0001.md', keys: ['calcolato_data'], at: '2027-01-01T00:00:00.000Z' }],
    });
    expect(text).toContain('campi: cliente');
    expect(text).toContain('«data» è una data non valida.');
    expect(text).toContain('Pratiche/P-001/Note/Appunto.md');
    expect(text).not.toContain('CANARIO');
    expect(conflictsDocument()).toContain('Nessun conflitto in attesa.');
    expect(shown('x'.repeat(5000))?.length).toBe(2001);
    expect(shown('')).toBeNull();
  });
});
