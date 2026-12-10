import type { TemplateBody, TemplateInline, TemplateParagraph } from '../body';

/**
 * The templates that come with the app (spec 2026-12-10-work-document-templates-design §7), read-only: «Copia e modifica»
 * makes one of the firm's. A change of a text here raises its `number`.
 *
 * **Where the words come from.** The powers of attorney and the formal notices are the texts composed by mcp-legal-it 2.17.1
 * (commit 889fdc09, Copyright 2025-2026 capazme, Apache License 2.0: `LICENSE-mcp-legal-it`, beside this file). Changed
 * here: the tools' variables and blanks are fields and questions, and «Avv.» comes from the lawyer's card; what each template changes besides is in its `source`.
 * The engagement letter and the statement of defence have no text there: they are built on what the cited norms ask, and
 * every choice of merit is a question to the lawyer.
 *
 * **`approvedOn` is null until the owner has read the text** (G-724): the list, the preview and the document say so. The
 * norms were read on Normattiva in the text in force on 10 December 2026.
 */
export interface BuiltinTemplate {
  key: string;
  number: number;
  name: string;
  description: string;
  folder: string;
  letterhead: boolean;
  approvedOn: string | null;
  source: { text: string; licence: string | null; norms: string[] };
  body: TemplateBody;
}

// --- The little language the texts are written in: `{{campo}}`, `{{?Domanda}}`, `{{??Domanda lunga}}` -----------------

function words(text: string, bold = false): TemplateInline[] {
  const marks = bold ? { marks: ['bold' as const] } : {};
  return text
    .split(/(\{\{[^}]+\}\}|\n)/)
    .filter((part) => part !== '')
    .map((part): TemplateInline => {
      if (part === '\n') return { type: 'break' };
      const inside = /^\{\{(\?{0,2})([^}]+)\}\}$/.exec(part);
      if (!inside) return { type: 'text', text: part, ...marks };
      if (inside[1] === '') return { type: 'field', name: inside[2], ...marks };
      return { type: 'ask', label: inside[2], ...(inside[1] === '??' ? { long: true } : {}), ...marks };
    });
}
const p = (text: string, style: TemplateParagraph['style'] = 'text', align?: TemplateParagraph['align']): TemplateParagraph => ({ type: 'paragraph', style, ...(align ? { align } : {}), content: words(text) });
const title = (text: string) => p(text, 'title');
const part = (text: string) => p(text, 'subtitle');
const head = (text: string) => p(text, 'heading');
const body = (...content: TemplateBody['content']): TemplateBody => ({ schemaVersion: 1, content });

const APACHE = 'Apache-2.0';
const FROM = 'mcp-legal-it 2.17.1 (commit 889fdc09)';
const LAWYER = "{{avvocato.nome}}, C.F. {{avvocato.codice_fiscale}}, del Foro di {{avvocato.foro}}, con studio in {{avvocato.indirizzo}}, PEC: {{avvocato.pec}}";

// --- Procura alle liti ---------------------------------------------------------------------------------------------

const procura = (heading: string, powers: string): TemplateBody =>
  body(
    title(heading),
    p('Il/La sottoscritto/a {{cliente.nome}}, nato/a a {{?Luogo di nascita del cliente}} il {{?Data di nascita del cliente}}, C.F. {{cliente.codice_fiscale}}, residente in {{cliente.indirizzo}},'),
    head('delega'),
    p(`${LAWYER}, a rappresentarlo/a e difenderlo/a nel giudizio avente ad oggetto: {{??Oggetto della causa}},`),
    p(powers),
    p("Elegge domicilio presso lo studio del predetto difensore e, ai fini delle comunicazioni e notificazioni, all'indirizzo PEC dello stesso risultante da pubblici elenchi."),
    p("Dichiara di essere stato/a informato/a che, ove l'incarico comprenda prestazioni rientranti nell'art. 3 co. 4 lett. c) del D.Lgs. 231/2007 (operazioni finanziarie o immobiliari), il difensore è tenuto all'identificazione e all'adeguata verifica ai fini antiriciclaggio ai sensi degli artt. 17 ss. dello stesso decreto."),
    p("Prende atto che i dati personali sono trattati dal difensore per l'esecuzione dell'incarico professionale (art. 6 par. 1 lett. b Reg. UE 2016/679) e, per le categorie particolari di dati eventualmente coinvolte, per l'accertamento, l'esercizio o la difesa di un diritto in sede giudiziaria (art. 9 par. 2 lett. f Reg. UE 2016/679), senza necessità di consenso."),
    p("Dichiara di aver ricevuto l'informativa ai sensi dell'art. 13 del Reg. UE 2016/679."),
    p('Luogo e data _______________', 'text', 'left'),
    p('Firma _______________\n({{cliente.nome}})', 'signature'),
    p('È vera la firma apposta in mia presenza.\n{{avvocato.nome}} _______________', 'text', 'left'),
  );
const PROCURA_NORMS = ['artt. 83 e 84 c.p.c.', 'art. 3, comma 4, lett. c), e art. 17 D.Lgs. 231/2007', 'art. 6, par. 1, lett. b), art. 9, par. 2, lett. f), e art. 13 Reg. UE 2016/679'];

// --- Diffida di pagamento -------------------------------------------------------------------------------------------

const DIFFIDA_START = [
  p('{{controparte.nome}}\n{{controparte.indirizzo}}', 'text', 'left'),
  p('Egr. {{controparte.nome}},', 'text', 'left'),
  p('con la presente siamo a ricordarVi che alla data odierna risulta ancora insoluto il pagamento di Euro {{?Importo insoluto}}, scaduto in data {{?Data di scadenza del pagamento}}.'),
  p('Ad oggi il ritardo ammonta a {{?Giorni di ritardo}} giorni.'),
];
const DIFFIDA_END = [
  p('La presente vale come messa in mora, ad ogni effetto di legge (art. 1219 c.c.).'),
  p('Il pagamento dovrà pervenire entro e non oltre 15 giorni dal ricevimento della presente.'),
  p('In difetto, ci vedremo costretti ad adire le vie legali per il recupero del credito, con aggravio di spese a Vostro carico.'),
  p('Distinti saluti,\n{{cliente.nome}}', 'signature'),
];

// --- Comparsa -------------------------------------------------------------------------------------------------------

const section = (heading: string, question: string) => [part(heading), p(`{{??${question}}}`)];

export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = [
  {
    key: 'lexcraft.procura-ogni-grado',
    number: 1,
    name: 'Procura alle liti, per ogni stato e grado',
    description: 'In calce a un atto, con la firma certificata dal difensore. Vale per una causa, in ogni stato e grado.',
    folder: 'Procure',
    letterhead: false,
    approvedOn: null,
    source: { text: `${FROM}, procura_alle_liti, tipo «generale». Cambiato: il nome, perché la procura generale chiede un atto pubblico o una scrittura privata autenticata (art. 83, secondo comma).`, licence: APACHE, norms: PROCURA_NORMS },
    body: procura('Procura alle liti', 'con ogni più ampio potere in ogni stato e grado del giudizio, ivi compreso il potere di conciliare, transigere, incassare, rinunciare agli atti e accettare la rinuncia, chiamare in causa terzi, proporre domande riconvenzionali e impugnare.'),
  },
  {
    key: 'lexcraft.procura-giudizio',
    number: 1,
    name: 'Procura alle liti, per un solo giudizio',
    description: 'In calce a un atto, con la firma certificata dal difensore. Vale per il solo grado in corso.',
    folder: 'Procure',
    letterhead: false,
    approvedOn: null,
    source: { text: `${FROM}, procura_alle_liti, tipo «speciale».`, licence: APACHE, norms: PROCURA_NORMS },
    body: procura('Procura speciale alle liti', 'con ogni più ampio potere per il presente giudizio, ivi compreso il potere di conciliare, transigere, incassare, rinunciare agli atti e accettare la rinuncia, chiamare in causa terzi, proporre domande riconvenzionali.'),
  },
  {
    key: 'lexcraft.incarico',
    number: 1,
    name: 'Lettera di incarico',
    description: "Conferimento dell'incarico con il costo prevedibile per iscritto e le informazioni su mediazione e negoziazione assistita.",
    folder: 'Incarichi',
    letterhead: true,
    approvedOn: null,
    source: { text: 'Scritto da LexCraft sulle norme indicate: mcp-legal-it non ha un testo per questo atto.', licence: null, norms: ['art. 13 L. 247/2012', 'art. 4, comma 3, D.Lgs. 28/2010', 'art. 2, comma 7, D.L. 132/2014, conv. L. 162/2014'] },
    body: body(
      title('Lettera di incarico professionale'),
      p(`Tra {{cliente.nome}}, C.F. {{cliente.codice_fiscale}}, con residenza o sede in {{cliente.indirizzo}} («il Cliente»), e ${LAWYER} («l'Avvocato»).`),
      ...section("Oggetto dell'incarico", "Oggetto dell'incarico"),
      part("Complessità dell'incarico e oneri ipotizzabili"),
      p("L'Avvocato ha reso noto al Cliente il livello della complessità dell'incarico e gli ha fornito le informazioni utili circa gli oneri ipotizzabili dal momento del conferimento alla conclusione dell'incarico (art. 13, comma 5, L. 247/2012):"),
      p("{{??Complessità dell'incarico e oneri ipotizzabili}}"),
      part('Prevedibile misura del costo della prestazione'),
      {
        type: 'table',
        headerRow: true,
        rows: [
          [[p('Voce')], [p('Misura prevedibile')]],
          [[p('Oneri')], [p('{{?Oneri prevedibili}}')]],
          [[p('Spese, anche forfetarie')], [p('{{?Spese prevedibili, anche forfetarie}}')]],
          [[p('Compenso professionale')], [p('{{?Compenso prevedibile}}')]],
        ],
      },
      part('Compenso'),
      p("Il compenso è pattuito per iscritto all'atto del conferimento dell'incarico (art. 13, comma 2, L. 247/2012), nei termini seguenti:"),
      p('{{??Compenso pattuito e modo di calcolo}}'),
      p("Oltre al compenso sono dovuti all'Avvocato il rimborso delle spese effettivamente sostenute e degli oneri e contributi eventualmente anticipati nell'interesse del Cliente, e una somma per il rimborso delle spese forfetarie nella misura di {{?Misura delle spese forfetarie}} (art. 13, comma 10, L. 247/2012)."),
      part('Informazione sulla mediazione'),
      p("L'Avvocato ha informato il Cliente, ai sensi dell'art. 4, comma 3, del D.Lgs. 28/2010, della possibilità di avvalersi del procedimento di mediazione disciplinato dallo stesso decreto e delle agevolazioni fiscali di cui agli articoli 17 e 20, nonché dei casi in cui l'esperimento del procedimento di mediazione è condizione di procedibilità della domanda giudiziale. Per questo incarico: {{??Mediazione: è condizione di procedibilità? Perché}}"),
      part('Informazione sulla negoziazione assistita'),
      p("L'Avvocato ha informato il Cliente della possibilità di ricorrere alla convenzione di negoziazione assistita (art. 2, comma 7, D.L. 132/2014, convertito dalla L. 162/2014)."),
      p('{{?Luogo della firma}}, {{oggi}}', 'text', 'left'),
      p('Il Cliente _______________\n{{cliente.nome}}', 'signature'),
      p("L'Avvocato _______________\n{{avvocato.nome}}", 'signature'),
    ),
  },
  {
    key: 'lexcraft.diffida-imprese',
    number: 1,
    name: 'Diffida di pagamento tra imprese',
    description: 'Con gli interessi di mora e i 40 euro del D.Lgs. 231/2002: solo se il debitore è un’impresa, un professionista o una pubblica amministrazione.',
    folder: 'Corrispondenza',
    letterhead: true,
    approvedOn: null,
    source: { text: `${FROM}, sollecito_pagamento (sollecito_formale_mora). Cambiato: gli importi e i periodi degli interessi sono domande, perché un modello non calcola.`, licence: APACHE, norms: ['art. 1219 c.c.', 'artt. 1-6 D.Lgs. 231/2002'] },
    body: body(
      ...DIFFIDA_START,
      p("Vi invitiamo pertanto a provvedere al pagamento dell'importo complessivo di Euro {{?Importo complessivo, con gli interessi}}, così composto:"),
      { type: 'list', ordered: false, items: [{ content: [p('Capitale: Euro {{?Importo insoluto}}')] }, { content: [p('Interessi di mora ({{?Giorni di ritardo}} giorni): Euro {{?Interessi di mora}}'), p('{{??Periodi e tassi degli interessi}}')] }] },
      p('Spetta inoltre il rimborso dei costi di recupero, con un importo forfettario di Euro 40,00 (art. 6 D.Lgs. 231/2002), salva la prova del maggior danno.'),
      ...DIFFIDA_END,
    ),
  },
  {
    key: 'lexcraft.diffida',
    number: 1,
    name: 'Diffida di pagamento',
    description: 'Per un debitore che non è un’impresa, o quando il D.Lgs. 231/2002 non si applica: chiede il capitale e vale come messa in mora.',
    folder: 'Corrispondenza',
    letterhead: true,
    approvedOn: null,
    source: { text: `${FROM}, sollecito_pagamento (sollecito_formale_mora). Cambiato: tolti gli interessi e i 40 euro del D.Lgs. 231/2002, che valgono solo nelle transazioni commerciali (art. 2).`, licence: APACHE, norms: ['art. 1219 c.c.', 'art. 2 D.Lgs. 231/2002'] },
    body: body(...DIFFIDA_START, p("Vi invitiamo pertanto a provvedere al pagamento dell'importo di Euro {{?Importo insoluto}}."), ...DIFFIDA_END),
  },
  {
    key: 'lexcraft.comparsa',
    number: 1,
    name: 'Comparsa di costituzione e risposta',
    description: "La struttura dell'art. 167 c.p.c.: ogni parte è una domanda. Le parti che non servono si tolgono dal documento.",
    folder: 'Atti',
    letterhead: false,
    approvedOn: null,
    source: { text: 'Scritto da LexCraft sulle norme indicate: mcp-legal-it non ha un testo per questo atto.', licence: null, norms: ['artt. 38, 83, 125, 166, 167 e 269 c.p.c.'] },
    body: body(
      head('{{procedimento.ufficio}}'),
      p('Sezione {{procedimento.sezione}} – R.G. {{procedimento.ruolo_generale}} – Giudice {{giudice.nome}}', 'text', 'center'),
      title('Comparsa di costituzione e risposta'),
      p('Per {{cliente.nome}}, C.F. {{cliente.codice_fiscale}}, con residenza o sede in {{cliente.indirizzo}}, rappresentato/a e difeso/a, in forza di procura {{?Dove si trova la procura}}, da {{avvocato.nome}}, C.F. {{avvocato.codice_fiscale}}, PEC: {{avvocato.pec}},'),
      p('convenuto/a', 'signature'),
      p('contro {{controparte.nome}}, C.F. {{controparte.codice_fiscale}}, rappresentato/a e difeso/a da {{avvocato_controparte.nome}},'),
      p('attore/attrice', 'signature'),
      p('Oggetto: {{procedimento.oggetto}}'),
      ...section('Sui fatti posti a fondamento della domanda', "Posizione su ciascun fatto affermato dall'attore"),
      ...section('Difese', 'Difese in diritto'),
      ...section('Eccezione di incompetenza', 'Incompetenza, con il giudice ritenuto competente (art. 38 c.p.c.)'),
      ...section('Eccezioni processuali e di merito', "Eccezioni non rilevabili d'ufficio (a pena di decadenza, art. 167)"),
      ...section('Domanda riconvenzionale', 'Riconvenzionale, con oggetto e titolo (a pena di decadenza, art. 167)'),
      ...section('Chiamata di un terzo', 'Terzo da chiamare, e spostamento della prima udienza (art. 269)'),
      ...section('Mezzi di prova', 'Mezzi di prova di cui si intende valersi'),
      ...section('Documenti offerti in comunicazione', 'Documenti, numerati'),
      ...section('Conclusioni', 'Conclusioni'),
      p('{{?Luogo della firma}}, {{oggi}}', 'text', 'left'),
      p('{{avvocato.nome}}', 'signature'),
    ),
  },
];

const BY_KEY: ReadonlyMap<string, BuiltinTemplate> = new Map(BUILTIN_TEMPLATES.map((template) => [template.key, template]));
export const builtinTemplate = (key: string): BuiltinTemplate | null => BY_KEY.get(key) ?? null;
export const BUILTIN_KEY = /^lexcraft\.[a-z-]{1,60}$/;

/** What the document made from a template nobody approved opens with (§7.2). */
export const NOT_APPROVED = 'Modello di LexCraft da approvare: non ancora riletto da un avvocato di LexCraft. Rileggere per intero.';
