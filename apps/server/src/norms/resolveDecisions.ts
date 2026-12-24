/**
 * Court decisions from references in words («Cass. civ., sez. un., n. 31310/2024»), read and
 * checked by the Python API before anything is stored (design
 * docs/superpowers/specs/2026-10-12-decisions-mcp-and-eu-courts-design.md §2): `/parse_decision`
 * reads the words, `/fetch_decision` confirms the decision at its source. A decision that cannot
 * be confirmed is reported, never stored; a source that cannot answer is never "does not exist".
 *
 * The same words may name a measure of an authority (the Garante privacy, CONSOB; design
 * docs/superpowers/specs/2026-12-12-authorities-soft-law-design.md §7): `/parse_decision` reads it
 * first, as `provvedimento`, and `/fetch_measure` confirms it. One tool and one route store both
 * (the owner, 13 October 2026).
 */
import { mapLimited, postLegalApi, SourceUnavailable } from './resolveReference';
import { citeDecision, shortDecision, type CitableDecision } from './decisionCitation';
import { decisionItemContentSchema, withDecisionLabel, type DecisionItemContent } from '../schemas/decisionItem';
import { EU_CASE, EU_SECTION, isEuCourt } from './euCourts';
import { ADMIN_SECTION, PROVVEDIMENTO, SEATS, isAdminCourt, isSeat, kindFamily } from './adminCourts';
import { EDU_APPLICATION, EDU_SECTION, eduLabelName, isEduCourt, isoDay } from './eduCourt';
import { BOLLETTINO_PAGE, MAX_DOCWEB, citeMeasure, isAuthority, isConsobGenre, isConsobKind, measureKeyOf } from './measures';
import { measureItemContentSchema, realDay, withMeasureLabel, type MeasureItemContent } from '../schemas/measureItem';

export type DecisionOutcome =
  | 'resolved'
  | 'not_recognised'
  | 'court_not_supported'
  | 'not_storable'
  | 'ambiguous'
  | 'does_not_exist'
  | 'unavailable';

export interface DecisionResolution {
  outcome: DecisionOutcome;
  /** The item content to store, labelled by the server (`resolved` only). */
  decision?: DecisionItemContent;
  /** A measure of an authority to store in place of a decision (`resolved` only): a `provvedimento` item. */
  measure?: MeasureItemContent;
  /** Its key, `cassazione:civile:31310:2024` (`resolved` only): duplicates are told by it. */
  key?: string;
  /** The court the words name when VisuaLex has no reader for it (`court_not_supported`). */
  court?: string;
  /** The candidates' citations (`ambiguous`, when the source listed them): a client names them without reading `detail`. */
  candidates?: string[];
  /** Why it was not stored, in Italian, for the person reading the answer; for a decision
   *  stored, what the reader should know (a TAR's seat deduced from its region). */
  detail?: string;
  /** The source refused us (`unavailable` only): asking again before the time `detail` gives is pointless. */
  refused?: true;
}

/**
 * The whole call's budget and how many lookups run at once. A cold Corte costituzionale lookup can
 * take minutes and the MCP server waits 120 s for the call: past the budget a lookup is
 * `unavailable` and nothing is stored for it. Mutable for the tests only.
 */
export const decisionLookup = { budgetMs: 100_000, concurrency: 2 };

const SEZIONI = new Set(['1', '2', '3', '4', '5', '6', '7', 'L', 'U', 'F']);
const TIPI = new Set(['sentenza', 'ordinanza', 'ordinanza interlocutoria', 'decreto']);
const ISO_DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const COURTS = new Set(['cassazione', 'corte_costituzionale', 'corte_giustizia_ue', 'tribunale_ue', 'consiglio_di_stato', 'cgars', 'tar', 'corte_edu']);
const ARCHIVES = new Set(['civile', 'penale']);

const NOT_RECOGNISED =
  'Non riconosco una sentenza: servono la corte, il numero e l\'anno (es. «Cass. civ., sez. III, n. 10787/2024», «Corte cost. n. 71/2020»).';
const UNAVAILABLE = 'Fonte non raggiungibile: riprova più tardi.';
const TOO_SLOW = 'La fonte non ha risposto in tempo: riprova tra qualche minuto.';

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The decision's key, as the web's `decisionKey` writes it. */
export function decisionKeyOf(d: {
  corte: string; numero: number; anno: number; archivio?: string | null; sede?: string | null; provvedimento?: string | null;
  data?: string | null;
}): string {
  if (isEduCourt(d.corte)) return `${d.corte}:${d.numero}:${d.anno}:${d.data}`;
  if (d.corte === 'cassazione') return `cassazione:${d.archivio}:${d.numero}:${d.anno}`;
  if (d.corte === 'tar') return `tar:${d.sede}:${d.provvedimento}:${d.numero}:${d.anno}`;
  if (isAdminCourt(d.corte)) return `${d.corte}:${d.provvedimento}:${d.numero}:${d.anno}`;
  return `${d.corte}:${d.numero}:${d.anno}`;
}

/** An identity the route sent back, read from closed values only; null when it is not one. */
function identityFrom(raw: unknown): CitableDecision & { corte: string; numero: number; anno: number } | null {
  if (!isObject(raw)) return null;
  const { corte, numero, anno, archivio } = raw;
  if (typeof corte !== 'string' || !COURTS.has(corte)) return null;
  if (typeof numero !== 'number' || !Number.isInteger(numero) || typeof anno !== 'number' || !Number.isInteger(anno)) return null;
  if (corte === 'cassazione') {
    if (typeof archivio !== 'string' || !ARCHIVES.has(archivio)) return null;
    return { corte, numero, anno, archivio };
  }
  if (isAdminCourt(corte)) {
    const { sede, provvedimento } = raw;
    if (typeof provvedimento !== 'string' || !PROVVEDIMENTO.test(provvedimento)) return null;
    if (corte === 'tar' && !isSeat(sede)) return null;
    return { corte, numero, anno, provvedimento, ...(corte === 'tar' ? { sede: sede as string } : {}) };
  }
  if (isEduCourt(corte)) {
    // the day of the judgment is part of the identity: without a real one this is not an identity
    const data = isoDay(raw.data);
    return data ? { corte, numero, anno, data } : null;
  }
  return { corte, numero, anno };
}

/** The item a decision found becomes: its identity and the attributes the item schema accepts
 *  (the server's `sentenzaFromDecision`), labelled by the server. */
function itemFrom(identityRaw: unknown, attributesRaw: unknown): DecisionItemContent | null {
  const identity = identityFrom(identityRaw);
  if (!identity) return null;
  const attrs = isObject(attributesRaw) ? attributesRaw : {};
  const { sezione, tipo, data_deposito: deposit } = attrs;
  if (isAdminCourt(identity.corte)) {
    const admin = decisionItemContentSchema.safeParse({
      corte: identity.corte, numero: identity.numero, anno: identity.anno,
      provvedimento: identity.provvedimento,
      ...(identity.sede ? { sede: identity.sede } : {}),
      ...(typeof sezione === 'string' && ADMIN_SECTION.test(sezione) ? { sezione } : {}),
      ...(typeof tipo === 'string' && tipo === kindFamily(identity.provvedimento) ? { tipo } : {}),
      ...(typeof deposit === 'string' && ISO_DAY.test(deposit) ? { data_deposito: deposit } : {}),
      etichetta: '-',
    });
    return admin.success ? withDecisionLabel(admin.data) : null;
  }
  if (isEduCourt(identity.corte)) {
    const { cause_riunite: joined, parti } = attrs;
    // the case's name: the source's own answer, through the one gate a name passes (a name that does not hold is left out)
    const name = eduLabelName(parti);
    const applications = Array.isArray(joined) ? joined.filter((c): c is string => typeof c === 'string' && EDU_APPLICATION.test(c)) : [];
    const edu = decisionItemContentSchema.safeParse({
      corte: identity.corte, numero: identity.numero, anno: identity.anno, data: identity.data,
      ...(typeof sezione === 'string' && EDU_SECTION.test(sezione) ? { sezione } : {}),
      ...(typeof tipo === 'string' && TIPI.has(tipo) ? { tipo } : {}),
      // the citation only says «e altri»: of a judgment on more than 30 applications the first 30 are kept
      ...(applications.length > 1 ? { cause_riunite: applications.slice(0, 30) } : {}),
      ...(name ? { parti: name } : {}),
      etichetta: '-',
    });
    return edu.success ? withDecisionLabel(edu.data) : null;
  }
  if (isEuCourt(identity.corte)) {
    const { data_decisione: delivered, cause_riunite: joined } = attrs;
    const eu = decisionItemContentSchema.safeParse({
      corte: identity.corte, numero: identity.numero, anno: identity.anno,
      ...(typeof sezione === 'string' && EU_SECTION.test(sezione) ? { sezione } : {}),
      ...(typeof tipo === 'string' && TIPI.has(tipo) ? { tipo } : {}),
      ...(typeof delivered === 'string' && ISO_DAY.test(delivered) ? { data_decisione: delivered } : {}),
      // more than 30 joined cases: the citation names the case alone, as the item schema keeps at most 30
      ...(Array.isArray(joined) && joined.length > 1 && joined.length <= 30 && joined.every((c) => typeof c === 'string' && EU_CASE.test(c))
        ? { cause_riunite: joined } : {}),
      etichetta: '-',
    });
    return eu.success ? withDecisionLabel(eu.data) : null;
  }
  // Through the item schema here, not only in the transaction: an identity out of range is this
  // reference's `unavailable`, never a 400 that drops every decision of the call.
  const parsed = decisionItemContentSchema.safeParse({
    corte: identity.corte as DecisionItemContent['corte'],
    numero: identity.numero,
    anno: identity.anno,
    ...(identity.archivio ? { archivio: identity.archivio as 'civile' | 'penale' } : {}),
    ...(identity.corte === 'cassazione' && typeof sezione === 'string' && SEZIONI.has(sezione)
      ? { sezione: sezione as DecisionItemContent['sezione'] } : {}),
    ...(typeof tipo === 'string' && TIPI.has(tipo) ? { tipo: tipo as DecisionItemContent['tipo'] } : {}),
    ...(typeof deposit === 'string' && ISO_DAY.test(deposit) ? { data_deposito: deposit } : {}),
    etichetta: '-',
  });
  return parsed.success ? withDecisionLabel(parsed.data) : null;
}

/** What the reader should add to the words to name one of the candidates; the court is the
 *  one the reference named, so a list the reader could not read still gets that court's advice. */
function tellApart(reference: Json, candidates: DecisionItemContent[]): string {
  const { corte } = reference;
  if (isEduCourt(corte)) return 'Indica la data della sentenza.';
  if (!isAdminCourt(corte)) return 'Indica l\'archivio (civ. o pen.).';
  if (new Set(candidates.map((c) => c.sede)).size > 1) return 'Indica la sede del TAR.';
  // The Adunanza plenaria numbers its own decisions: the section is what tells it from another one.
  if (!reference.sezione && candidates.some((c) => c.sezione === 'plenaria')) return 'Indica la sezione (ad. plen. o sez.).';
  const families = new Set(candidates.map((c) => kindFamily(c.provvedimento)));
  // two kinds of one family (an ordinanza cautelare and a collegiale): the words cannot tell them apart
  if (candidates.length > 1 && families.size === 1 && !families.has(null)) {
    return 'Sono provvedimenti dello stesso tipo: aprili in LexCraft per scegliere quello giusto.';
  }
  return 'Indica il tipo di provvedimento (sent., ord. o decr.).';
}

/** «7 dicembre 2023» → the year an archive starts, for the reader. */
const archiveStart = (iso: unknown): string => (typeof iso === 'string' && /^\d{4}/.test(iso) ? ` (dal ${iso.slice(0, 4)})` : '');

function notFound(data: Json): DecisionResolution {
  const suggestion = identityFrom(data.suggerimento);
  const hint = !suggestion ? ''
    // the ECtHR: the application has one judgment, of another day than the one cited
    : isEduCourt(suggestion.corte) ? ` Su questo ricorso la fonte conosce una sola sentenza: ${citeDecision(suggestion)}.`
    : ` Forse è ${shortDecision(suggestion)}: la Cassazione penale numera per anno di deposito.`;
  if (data.motivo === 'fuori_archivio' || data.motivo === 'anno_parziale') {
    // The source cannot say: never "does not exist".
    const what = data.motivo === 'fuori_archivio'
      ? `È anteriore all'archivio pubblico della fonte${archiveStart(data.archivio_dal)}`
      : `L'archivio pubblico della fonte copre solo in parte quell'anno${archiveStart(data.archivio_dal)}`;
    return { outcome: 'unavailable', detail: `${what}: non verificabile, quindi non aggiunta.${hint}` };
  }
  if (data.motivo === 'inesistente') return { outcome: 'does_not_exist', detail: `La fonte non conosce questa decisione.${hint}` };
  // A reason this route does not know: the source did not say the decision is missing.
  return { outcome: 'unavailable', detail: UNAVAILABLE };
}

/** False for a measure whose kind has no name in a citation: the citation, written again, would name another one. */
const isTellable = (d: DecisionItemContent): boolean => (
  !isAdminCourt(d.corte) || d.sezione === 'plenaria' || kindFamily(d.provvedimento) !== null);

/** The source has that number, but not for the section or the kind the words name: offered, never taken for it. */
function notTheOneCited(decision: DecisionItemContent): DecisionResolution {
  const cited = citeDecision(decision);
  const tellable = isTellable(decision);
  return {
    outcome: 'ambiguous',
    detail: `Con questo numero e anno la fonte dà ${cited}, che non corrisponde a tutta la citazione: `
      + (tellable ? 'se è questa, scrivila così.' : 'se è questa, aprila in LexCraft e salvala da lì.'),
    ...(tellable ? { candidates: [cited] } : {}),
  };
}

async function lookUp(reference: Json, signal: AbortSignal): Promise<DecisionResolution> {
  let answer: { status: number; data: Json };
  try {
    answer = await postLegalApi('/fetch_decision', reference, { signal });
  } catch (error) {
    if (!(error instanceof SourceUnavailable)) throw error;
    if (error.refused) return { outcome: 'unavailable', detail: error.copy ?? UNAVAILABLE, refused: true };
    return { outcome: 'unavailable', detail: signal.aborted ? TOO_SLOW : error.copy ?? UNAVAILABLE };
  }
  const { status, data } = answer;
  if (status === 200 && data.esito === 'trovata') {
    const decision = itemFrom(data.identita, data.attributi);
    if (!decision) return { outcome: 'unavailable', detail: UNAVAILABLE };
    // Another section than the one the words name («sez. un.» on a number the Cassazione gives to the Sesta) can be
    // another decision: the reader sees a notice, a saved item would carry none, so it is asked, never saved.
    if (Array.isArray(data.avvisi) && data.avvisi.some((a) => isObject(a) && a.tipo === 'sezione_diversa')) {
      return notTheOneCited(decision);
    }
    // D3: a TAR named by its region alone is read at a seat the resolver chose; say which. The
    // seat is named from the identity, never from the notice's own words.
    const deduced = Array.isArray(data.avvisi) && data.avvisi.some((a) => isObject(a) && a.tipo === 'sede_dedotta');
    return {
      outcome: 'resolved', decision, key: decisionKeyOf(decision),
      ...(deduced && decision.sede ? { detail: `Sede dedotta dalla regione: ${SEATS[decision.sede][0]}.` } : {}),
    };
  }
  if (status === 200 && data.esito === 'ambigua' && Array.isArray(data.candidati)) {
    const candidates = data.candidati
      .map((c) => (isObject(c) ? itemFrom(c.identita, c.attributi) : null))
      .filter((c): c is DecisionItemContent => c !== null);
    if (candidates.length === 1) return notTheOneCited(candidates[0]);
    const cited = candidates.filter(isTellable).map((c) => citeDecision(c));
    const untold = candidates.filter((c) => !isTellable(c)).map((c) => citeDecision(c));
    return {
      outcome: 'ambiguous',
      detail: [
        `Più decisioni con questo numero e anno: ${[...cited, ...untold.map((c) => `${c} (altro tipo di provvedimento)`)].join('; ')}.`,
        tellApart(reference, candidates),
        ...(untold.length ? ['Quella di altro tipo si apre e si salva da LexCraft: la citazione da sola non la distingue.'] : []),
      ].join(' '),
      ...(cited.length ? { candidates: cited } : {}),
    };
  }
  if (status === 404 && data.esito === 'non_trovata') return notFound(data);
  if (status === 400 && data.esito === 'richiesta_non_valida') return { outcome: 'not_recognised', detail: NOT_RECOGNISED };
  // fonte_non_raggiungibile, errore_interno, a rate limit, anything else: the source did not say.
  return { outcome: 'unavailable', detail: UNAVAILABLE };
}

const MEASURE_NOT_KNOWN = 'La fonte non conosce questo provvedimento.';
const MEASURE_NOT_SHOWN =
  'Il sito dell\'autorità non mostra questo documento (numero inesistente, o pubblicato solo come file): non verificabile, quindi non aggiunto.';
const MEASURE_NOT_VERIFIABLE = 'L\'elenco della fonte è troppo lungo per verificarlo: aggiungi la data del provvedimento.';
const MEASURE_UNREADABLE = 'La fonte descrive questo provvedimento in un modo che LexCraft non sa ancora conservare: non aggiunto.';
const MEASURE_NOT_STORABLE =
  'È un documento senza numero né data (per esempio una FAQ): LexCraft lo legge, ma non lo conserva in una pratica.';

const romeToday = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());

/** The item a measure found becomes: its identity and what opens it at the source, read from
 *  closed values only and labelled by the server; null when the answer names none. */
function measureFrom(identityRaw: unknown, attributesRaw: unknown): MeasureItemContent | null {
  if (!isObject(identityRaw)) return null;
  const { autorita, tipo, data, genere } = identityRaw;
  const numero = identityRaw.numero ?? undefined; // a null number is an absent one
  if (!isAuthority(autorita) || typeof data !== 'string') return null;
  if (numero !== undefined && typeof numero !== 'string') return null;
  const attrs = isObject(attributesRaw) ? attributesRaw : {};
  const consob = autorita === 'consob';
  // A document with no number is identified by what opens it (G-752, G-753): read it from the identity.
  const numbered = typeof numero === 'string';
  const docweb = numbered ? attrs.docweb : identityRaw.docweb;
  const pagina = numbered ? attrs.pagina : identityRaw.pagina;
  const { data_pubblicazione: published } = attrs;
  const parsed = measureItemContentSchema.safeParse({
    autorita, data,
    ...(numbered ? { numero } : {}),
    ...(consob && numbered && isConsobKind(tipo) ? { tipo } : {}),
    ...(consob && !numbered && isConsobGenre(genere) ? { genere } : {}),
    ...(!consob && typeof docweb === 'number' && Number.isInteger(docweb) && docweb >= 1 && docweb <= MAX_DOCWEB ? { docweb } : {}),
    ...(consob && typeof pagina === 'string' && pagina.length <= 200 && BOLLETTINO_PAGE.test(pagina) ? { pagina } : {}),
    // a publication date the schema would refuse (in the future, before the act) is dropped, never the measure
    ...(consob && typeof published === 'string' && realDay(published) && published >= data && published <= romeToday()
      ? { data_pubblicazione: published } : {}),
    etichetta: '-',
  });
  return parsed.success ? withMeasureLabel(parsed.data) : null;
}

/** A measure the words name, confirmed at its source by `/fetch_measure`. */
async function lookUpMeasure(reference: Json, signal: AbortSignal): Promise<DecisionResolution> {
  let answer: { status: number; data: Json };
  try {
    answer = await postLegalApi('/fetch_measure', reference, { signal });
  } catch (error) {
    if (!(error instanceof SourceUnavailable)) throw error;
    return { outcome: 'unavailable', detail: signal.aborted ? TOO_SLOW : error.copy ?? UNAVAILABLE };
  }
  const { status, data } = answer;
  if (status === 200 && data.esito === 'trovata') {
    // read and without an identity: a document that bears no day (an FAQ)
    if (data.identita === null) return { outcome: 'not_storable', detail: MEASURE_NOT_STORABLE };
    const measure = measureFrom(data.identita, data.attributi);
    // the source answered, with an identity the item schema refuses: retrying would not help
    if (!measure) return { outcome: 'unavailable', detail: MEASURE_UNREADABLE };
    return { outcome: 'resolved', measure, key: measureKeyOf(measure) };
  }
  if (status === 200 && data.esito === 'ambigua' && Array.isArray(data.candidati)) {
    const cited = data.candidati
      .map((c) => (isObject(c) ? measureFrom(c.identita, c.attributi) : null))
      .filter((c): c is MeasureItemContent => c !== null)
      .map((c) => citeMeasure(c));
    return {
      outcome: 'ambiguous',
      detail: cited.length ? `Più provvedimenti con questo numero: ${cited.join('; ')}. Indica la data.` : 'Più provvedimenti con questo numero. Indica la data.',
      ...(cited.length ? { candidates: cited } : {}),
    };
  }
  if (status === 404 && data.esito === 'non_trovata') {
    if (data.motivo === 'inesistente') return { outcome: 'does_not_exist', detail: MEASURE_NOT_KNOWN };
    // The source did not say it is missing: never "does not exist".
    if (data.motivo === 'non_disponibile') return { outcome: 'unavailable', detail: MEASURE_NOT_SHOWN };
    if (data.motivo === 'non_verificabile') return { outcome: 'unavailable', detail: MEASURE_NOT_VERIFIABLE };
    return { outcome: 'unavailable', detail: UNAVAILABLE };
  }
  if (status === 400 && data.esito === 'richiesta_non_valida') return { outcome: 'not_recognised', detail: NOT_RECOGNISED };
  return { outcome: 'unavailable', detail: UNAVAILABLE };
}

/** What one `/parse_decision` call takes: it refuses the whole call when there are more. */
const CITATIONS_PER_READING = 10;

/** One group's readings, in order, or for each citation why the group could not be read. */
async function readCitations(citations: string[], deadline: AbortSignal): Promise<({ reading: unknown } | { failed: DecisionResolution })[]> {
  const failed = (detail: string) => citations.map(() => ({ failed: { outcome: 'unavailable', detail } as DecisionResolution }));
  try {
    const { status, data } = await postLegalApi('/parse_decision', { citazioni: citations }, { signal: deadline });
    if (status !== 200 || !Array.isArray(data.risultati) || data.risultati.length !== citations.length) return failed(UNAVAILABLE);
    return data.risultati.map((reading: unknown) => ({ reading }));
  } catch (error) {
    if (!(error instanceof SourceUnavailable)) throw error;
    return failed(error.copy ?? UNAVAILABLE);
  }
}

/**
 * One resolution per reference, in order; one that fails never stops the others. The words are
 * read ten at a time, then each decision is looked up, at most `concurrency` at a time, within
 * one budget for the whole call.
 */
export async function resolveDecisionReferences(references: string[]): Promise<DecisionResolution[]> {
  const deadline = AbortSignal.timeout(decisionLookup.budgetMs);
  const groups: string[][] = [];
  for (let i = 0; i < references.length; i += CITATIONS_PER_READING) groups.push(references.slice(i, i + CITATIONS_PER_READING));
  const readings = (await mapLimited(groups, decisionLookup.concurrency, (group) => readCitations(group, deadline))).flat();

  return mapLimited(readings, decisionLookup.concurrency, async (read): Promise<DecisionResolution> => {
    if ('failed' in read) return read.failed;
    const { reading } = read;
    if (!isObject(reading)) return { outcome: 'unavailable', detail: UNAVAILABLE };
    // A measure of an authority: read before a court's name, which the API of the release before
    // this one sent beside it.
    if (isObject(reading.provvedimento)) {
      if (deadline.aborted) return { outcome: 'unavailable', detail: TOO_SLOW };
      return lookUpMeasure(reading.provvedimento, deadline);
    }
    if (typeof reading.corte_non_supportata === 'string') {
      const court = reading.corte_non_supportata.slice(0, 100);
      return {
        outcome: 'court_not_supported',
        court,
        detail: `LexCraft non legge ancora le decisioni di questa corte (${court}): non è stata aggiunta.`,
      };
    }
    if (!isObject(reading.riferimento)) return { outcome: 'not_recognised', detail: NOT_RECOGNISED };
    if (deadline.aborted) return { outcome: 'unavailable', detail: TOO_SLOW };
    return lookUp(reading.riferimento, deadline);
  });
}
