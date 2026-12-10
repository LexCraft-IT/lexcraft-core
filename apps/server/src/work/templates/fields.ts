/**
 * The fields a document's template may use (spec 2026-12-10-work-document-templates-design §5.2): a closed list, so that a
 * template never reaches a note, an outcome, a rate or a fee. `name` is what a template stores, `label` what the editor and
 * a gap in a document say, `group` the heading of the menu. Pure.
 */
export interface TemplateFieldInfo {
  name: string;
  label: string;
  group: string;
}

const CARD = [
  ['nome', 'nome'],
  ['codice_fiscale', 'codice fiscale'],
  ['partita_iva', 'partita IVA'],
  ['indirizzo', 'indirizzo'],
  ['telefono', 'telefono'],
  ['email', 'e-mail'],
  ['pec', 'PEC'],
] as const;
const group = (prefix: string, title: string, of: string, rows: ReadonlyArray<readonly [string, string]>): TemplateFieldInfo[] =>
  rows.map(([key, label]) => ({ name: `${prefix}.${key}`, label: `${label} ${of}`, group: title }));

export const TEMPLATE_FIELDS: readonly TemplateFieldInfo[] = [
  ...group('studio', 'Studio e avvocato', 'dello studio', [['nome', 'nome']]),
  ...group('avvocato', 'Studio e avvocato', "dell'avvocato", [['titolo', 'titolo'], ...CARD, ['foro', 'foro']]),
  ...group('cliente', 'Cliente', 'del cliente', CARD),
  ...group('clienti', 'Cliente', 'di tutti i clienti', [['nomi', 'nomi']]),
  ...group('controparte', 'Controparte', 'della controparte', CARD),
  ...group('controparti', 'Controparte', 'di tutte le controparti', [['nomi', 'nomi']]),
  ...group('avvocato_controparte', 'Controparte', "dell'avvocato di controparte", CARD.filter(([key]) => ['nome', 'indirizzo', 'email', 'pec'].includes(key))),
  ...group('pratica', 'Pratica', 'della pratica', [['codice', 'codice'], ['titolo', 'titolo']]),
  ...group('procedimento', 'Procedimento', 'del procedimento', [
    ['tipo', 'tipo'],
    ['rito', 'rito'],
    ['grado', 'grado'],
    ['ufficio', 'ufficio giudiziario'],
    ['sezione', 'sezione'],
    ['ruolo_generale', 'numero di ruolo generale'],
    ['provvedimento', 'provvedimento'],
    ['oggetto', 'oggetto'],
    ['valore', 'valore'],
    ['ruolo_cliente', 'ruolo del cliente'],
  ]),
  ...group('giudice', 'Procedimento', 'del giudice', [['nome', 'nome']]),
  ...group('ctu', 'Procedimento', 'del consulente tecnico', [['nome', 'nome']]),
  ...group('evento', 'Evento', "dell'evento", [['titolo', 'titolo'], ['data', 'data'], ['ora', 'ora']]),
  { name: 'oggi', label: 'data di oggi', group: 'Documento' },
];

const BY_NAME: ReadonlyMap<string, TemplateFieldInfo> = new Map(TEMPLATE_FIELDS.map((field) => [field.name, field]));
export const isTemplateField = (name: string): boolean => BY_NAME.has(name);
export const fieldLabel = (name: string): string => BY_NAME.get(name)?.label ?? name;
