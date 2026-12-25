/**
 * From a reference written by a person or a model ("art. 2043 c.c.") to the
 * norm the dossier stores, checked for existence (MCP spike, spec section 7).
 *
 * Every step asks the Python API, which owns the parsing and the sources:
 * 1. `POST /parse_query`: preset aliases, then the natural-language parser.
 *    Not recognised, or recognised without naming exactly one article of one
 *    identified act, stops here (`not_recognised`, `ambiguous`).
 * 2. `POST /fetch_norma_data`: the norm as the reader stores it (the same
 *    object the web app puts in a dossier), and a first existence check where
 *    the act's tree is known ("Articolo N non presente …").
 * 3. Existence, once per act for the whole batch. A Normattiva act with a
 *    single part is decided on `POST /fetch_act_fingerprints` (an article
 *    exists if its number is a key). An act with annexes is decided on its
 *    tree (`POST /fetch_tree`), which lists (annex, article) pairs: the
 *    fingerprints cover the dominant part only, and art. 40 of the code is not
 *    art. 40 of the preleggi. With neither, the reference is `unavailable`:
 *    the text alone proves nothing, since Normattiva answers a request for a
 *    missing article with the act's art. 1 and a 200. An EU act (no AKN
 *    export) is decided on its article's text, where EUR-Lex does say "not
 *    found".
 * An article that does not exist must never reach a dossier: a previous bug
 * did exactly that. A source that fails, or answers 429 (the Python API limits
 * each address), makes the references it touched `unavailable`, never
 * "missing" or "not recognised".
 */

import { ARTICLE_ORDINAL_SUFFIXES } from '../utils/articleSuffixes';
import { isSwitchOn } from '../assistant/switches';
import { citeArticle } from './citation';

export type ReferenceOutcome = 'resolved' | 'not_recognised' | 'does_not_exist' | 'ambiguous' | 'unavailable';

/** The norm as `fetch_norma_data` returns it and the reader stores it. */
export interface NormaVisitata {
  tipo_atto: string;
  data: string | null;
  numero_atto: string | null;
  numero_articolo: string;
  urn: string;
  url: string;
  allegato?: string | null;
  tipo_atto_reale?: string | null;
  versione?: string | null;
  data_versione?: string | null;
  /** One part of a split article ("701-800", G-387 (a)), when the reference's comma is in it. */
  parte?: string;
}

export interface Resolution {
  outcome: ReferenceOutcome;
  norm?: NormaVisitata;
  /** How the norm reads, for the answer ("Art. 2043 — codice civile"). */
  display?: string;
  /** Why it was not resolved, in Italian, for the person reading the answer. */
  detail?: string;
  /** The source refused us (`unavailable` only): asking again before the time `detail` gives is pointless. */
  refused?: true;
}

const TIMEOUT_MS = 30_000;
const LOCAL_TIMEOUT_MS = 95_000;
export const CONCURRENCY = 5;

const apiBase = (): string => (process.env.LEGAL_API_URL || 'http://localhost:5000').replace(/\/+$/, '');

/** A source that did not answer. `copy`, when set, is the sentence for the person (the desktop app's switch says why). */
export class SourceUnavailable extends Error {
  constructor(message: string, readonly copy?: string) {
    super(message);
  }
  /** The source refused us, and is left alone until the time `copy` gives (`refusedUntil`). */
  get refused(): boolean {
    return this.message === 'source_refused';
  }
}

/**
 * The desktop app's own reads (T216, spec 2026-12-21-local-mcp-sources-design §4): in local mode `postLegalApi` asks
 * the core's internal listener (`local/coreReads.ts`), which reads as the window does, through the lawyer's switch; only
 * for these paths, with this secret. Set once by `local/main.ts`; never in the online server.
 */
interface LocalReads {
  base: string;
  secret: string;
  routes: ReadonlySet<string>;
}
let localReads: LocalReads | null = null;
export function useLocalReads(reads: LocalReads | null): void {
  localReads = reads;
}
const LOCAL_READS_HEADER = 'x-lexcraft-core-reads';
const NETWORK_NEEDED = 'Per questo testo serve la rete.';
/** The local sources' own refusals (`local/sources.ts`): their `detail` is a sentence for the person. */
const LOCAL_REFUSALS = new Set(['network_needed', 'online_sign_in', 'online_unavailable', 'sources_starting', 'computer_needed']);

/** A status that says nothing about the reference: the source is down, slow or limiting us. */
const sourceFailed = (status: number): boolean => status === 429 || status >= 500 || status === 0;

const romeTime = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });

/** The sentence for a source the owners switched off (the API's `SOURCES_OFF`): trying again will not help. */
const SUSPENDED = 'La lettura automatica di questa fonte è sospesa: cerca il testo sul sito ufficiale.';

/** The sentence for a source that refused us and is left alone for a while (the API's `source_pause.py`): when it will
 *  be asked again, from `retry_at` (a law) or `riprova_alle` (a decision, a measure). Null for any other answer. */
export function refusedUntil(data: Record<string, unknown>): string | null {
  if (data.sospesa === true) return SUSPENDED;
  const at = data.retry_at ?? data.riprova_alle;
  if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(at) || Number.isNaN(Date.parse(at))) return null;
  return `La fonte in questo momento rifiuta le richieste: riprova dopo le ${romeTime.format(new Date(at))}.`;
}

/** A POST to the Python API. `signal` replaces the 30-second timeout: a caller with its own budget
 *  (a cold court decision can take minutes) passes it. A network failure, an abort or a
 *  source in pause after a refusal throws `SourceUnavailable`. */
export async function postLegalApi(
  path: string,
  body: unknown,
  options: { signal?: AbortSignal } = {},
): Promise<{ status: number; data: Record<string, unknown> }> {
  // In local mode never the Python API's default address, which another program on the computer could be: only the
  // core's internal listener, for the sources' paths (T216). The rest (the citations' registry, the fingerprints) stays
  // refused, as in the app's first version (spec 2026-11 §6).
  const local = process.env.LEXCRAFT_MODE === 'local';
  if (local && (!localReads || !localReads.routes.has(path))) throw new SourceUnavailable(NETWORK_NEEDED, NETWORK_NEEDED);
  let response: Response;
  try {
    response = await fetch(local ? `${localReads!.base}${path}` : `${apiBase()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(local ? { [LOCAL_READS_HEADER]: localReads!.secret } : {}) },
      body: JSON.stringify(body),
      // On the computer a cold read may take the local sources' whole wait (`LOCAL_HEADERS_TIMEOUT_MS`, 90 s).
      signal: options.signal ?? AbortSignal.timeout(local ? LOCAL_TIMEOUT_MS : TIMEOUT_MS),
    });
  } catch (error) {
    throw new SourceUnavailable(error instanceof Error ? error.message : String(error));
  }
  const data = (await response.json().catch(() => ({}))) as unknown;
  if (local && response.status === 503 && data && typeof data === 'object') {
    const { code, detail } = data as { code?: unknown; detail?: unknown };
    if (typeof code === 'string' && LOCAL_REFUSALS.has(code) && typeof detail === 'string') throw new SourceUnavailable(code, detail);
  }
  if (response.status === 503 && data && typeof data === 'object') {
    const again = refusedUntil(data as Record<string, unknown>);
    if (again) throw new SourceUnavailable('source_refused', again);
  }
  return { status: response.status, data: data && typeof data === 'object' ? (data as Record<string, unknown>) : {} };
}

/** Runs `task` over `items` with at most `limit` in flight, keeping the order. */
export async function mapLimited<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// "2043,2059", "2043 e 2059", "1-3": more than one article in one reference.
const SEVERAL_ARTICLES = /[,;]|\s(e|ed)\s|^\d+\s*-\s*\d+$/i;
const NOT_PRESENT = /non presente/i;

const ORDINALS: ReadonlySet<string> = new Set(ARTICLE_ORDINAL_SUFFIXES);
const SPLIT_ORDINAL = /^(\d+)-([a-z]+)-([a-z]+)\b(.*)$/;

// "2645-bis", "2645 bis", "2645bis" → "2645-bis": the fingerprints, the tree and the norm write it differently.
// An ordinal split in two words is one when the table holds it joined: Normattiva's tree (and the
// codice del consumo's AKN export) writes "135 sex decies", its URN "135sexdecies", and a reference
// either, so both read "135-sexdecies". For comparing only: it is never stored.
export const articleKey = (article: string): string => {
  const key = article.toLowerCase().trim().replace(/[\s-]+/g, '-').replace(/^(\d+)([a-z])/, '$1-$2');
  const split = SPLIT_ORDINAL.exec(key);
  return split && ORDINALS.has(split[2] + split[3]) ? `${split[1]}-${split[2]}${split[3]}${split[4]}` : key;
};

/** The API's sentences for a regional and a provincial law (services/visualex `regional_law.LOCAL_LAW_REFUSALS`). */
const LOCAL_LAW: Readonly<Record<string, string>> = {
  regional_law: 'Le leggi regionali non sono coperte: verifica il testo sul Bollettino ufficiale o sulla banca dati della Regione.',
  provincial_law: 'Le leggi provinciali non sono coperte: verifica il testo sul Bollettino ufficiale o sulla banca dati della Provincia autonoma.',
};

/** «codice dell'ambiente (d.lgs. 3 aprile 2006, n. 152) o testo unico accise (…)» from `/parse_query`'s
 * `ambiguous`, or null when the answer names no such acts. */
function ambiguousActs(choices: unknown): string | null {
  if (!Array.isArray(choices)) return null;
  const named = choices
    .filter((c): c is { name: string; display: string } =>
      typeof c === 'object' && c !== null && typeof c.name === 'string' && typeof c.display === 'string')
    .map((c) => `${c.name} (${c.display})`);
  return named.length > 1 ? named.join(' o ') : null;
}

/** Steps 1 and 2 for one reference: what it names, or why not. */
async function identify(reference: string): Promise<Resolution> {
  const parsed = await postLegalApi('/parse_query', { query: reference });
  if (parsed.status !== 200) throw new SourceUnavailable(`parse_query ${parsed.status}`);
  const params = parsed.data.parsed as Record<string, string> | null | undefined;
  // A regional or a provincial law (G-577): no source covers it, and the API never reads it as the State's law of
  // that number.
  const localLaw = typeof parsed.data.refusal === 'string' ? LOCAL_LAW[parsed.data.refusal] : undefined;
  if (localLaw) {
    return { outcome: 'not_recognised', detail: localLaw };
  }
  // Two articles or two acts («art. 7 l. 241/1990 e art. 2043 c.c.»): the API chooses none, and neither does this.
  if (parsed.data.refusal === 'several_citations') {
    return { outcome: 'ambiguous', detail: 'Ho trovato più citazioni: scrivine una sola.' };
  }
  // A recital clause («considerando 26 GDPR», refused or not): added from the reader, not by reference
  // (spec 2026-11-17 §6.3). Checked first: a refused reading must never fall through to an article.
  if (params?.recital || parsed.data.refusal) {
    return { outcome: 'not_recognised', detail: 'Un considerando si aggiunge al dossier dal lettore di LexCraft, non da qui.' };
  }
  // A name of two acts («art. 1 tua», G-577): the API names them, and the reference must say which.
  const named = ambiguousActs(parsed.data.ambiguous);
  if (named) {
    return { outcome: 'ambiguous', detail: `Il nome indica più atti: ${named}. Indica l’atto per numero e data.` };
  }
  if (!parsed.data.recognized || !params?.act_type) {
    return { outcome: 'not_recognised', detail: 'Riferimento non riconosciuto: indica articolo e atto (es. «art. 2043 c.c.»).' };
  }
  // Python's own label ("Art. 3 — legge") does not name the act: a reference
  // that is not resolved to a norm is answered with no label, and its own text
  // (the `reference` the caller sent) says what was asked.
  const display = undefined;
  if (!params.article) {
    return { outcome: 'ambiguous', display, detail: 'Manca l’articolo: indica un solo articolo per riferimento.' };
  }
  if (SEVERAL_ARTICLES.test(params.article)) {
    return { outcome: 'ambiguous', display, detail: 'Il riferimento indica più articoli: scrivine uno per riferimento.' };
  }

  // The API reads a single article's comma (or a part's label) and answers the part of a split article that holds
  // it (G-387 (a)). Until the web opens a part (the switch `article_parts`), a reference is stored as the article,
  // as before: its comma is not sent on.
  const { comma: _comma, parte: _parte, ...article } = params;
  const fetched = await postLegalApi('/fetch_norma_data', (await isSwitchOn('article_parts')) ? params : article);
  // «Articolo … non presente», and for a part: a comma past the article's last, a range it does not have.
  if (NOT_PRESENT.test(String(fetched.data.error ?? '')) || (fetched.status === 404 && typeof fetched.data.error === 'string')) {
    return { outcome: 'does_not_exist', display, detail: String(fetched.data.error) };
  }
  if (sourceFailed(fetched.status)) throw new SourceUnavailable(`fetch_norma_data ${fetched.status}`);
  if (fetched.status !== 200) {
    return { outcome: 'ambiguous', display, detail: 'Il riferimento non individua un articolo di un atto preciso.' };
  }
  const norms = Array.isArray(fetched.data.norma_data) ? (fetched.data.norma_data as NormaVisitata[]) : [];
  if (norms.length !== 1) {
    return { outcome: 'ambiguous', display, detail: 'Il riferimento non individua un solo articolo.' };
  }
  const norm = norms[0];
  // An act that needs a number and a date and was given neither builds a URN
  // with "None" in it: the type of act is known, the act is not.
  if (!norm.url || /None/.test(norm.url)) {
    return { outcome: 'ambiguous', display, detail: 'Indica numero e data dell’atto (es. «art. 2 l. 241/1990»).' };
  }
  return { outcome: 'resolved', norm, display: citeArticle(norm) };
}

type Verdict = 'exists' | 'missing' | 'unknown';

/** Step 3: one decision per act, for every reference that names it. */
async function confirmExistence(resolutions: Resolution[]): Promise<void> {
  const byAct = new Map<string, Resolution[]>();
  for (const resolution of resolutions) {
    if (resolution.outcome !== 'resolved' || !resolution.norm) continue;
    const act = resolution.norm.url;
    byAct.set(act, [...(byAct.get(act) ?? []), resolution]);
  }

  await mapLimited([...byAct.entries()], CONCURRENCY, async ([act, group]) => {
    let verdicts: Verdict[];
    let refusal: string | undefined;
    try {
      verdicts = act.includes('eur-lex')
        ? await mapLimited(group, CONCURRENCY, (resolution) => euArticleVerdict(resolution.norm!))
        : await normattivaVerdicts(act, group.map((resolution) => resolution.norm!));
    } catch (error) {
      if (!(error instanceof SourceUnavailable)) throw error;
      if (error.refused) refusal = error.copy;
      verdicts = group.map(() => 'unknown');
    }
    group.forEach((resolution, i) => {
      if (verdicts[i] === 'missing') markMissing(resolution);
      else if (verdicts[i] === 'unknown') markUnverifiable(resolution, refusal);
    });
  });
}

/** Fingerprints for a single-part act; the tree, annex by annex, otherwise. */
async function normattivaVerdicts(act: string, norms: NormaVisitata[]): Promise<Verdict[]> {
  // Without the fingerprints (a source that failed, or the desktop app, which does not ask for them) the tree decides.
  const answer = await postLegalApi('/fetch_act_fingerprints', { urn: act }).catch((error: unknown) => {
    if (error instanceof SourceUnavailable) return { status: 0, data: {} as Record<string, unknown> };
    throw error;
  });
  const fingerprints =
    answer.status === 200 && answer.data.available === true && answer.data.fingerprints && typeof answer.data.fingerprints === 'object'
      ? (answer.data.fingerprints as Record<string, unknown>)
      : null;
  const parts = Array.isArray(answer.data.parts) ? answer.data.parts.length : 0;
  if (fingerprints && parts <= 1) {
    const keys = new Set(Object.keys(fingerprints).map(articleKey));
    return norms.map((norm) => (keys.has(articleKey(norm.numero_articolo)) ? 'exists' : 'missing'));
  }

  const tree = await postLegalApi('/fetch_tree', { urn: act, return_metadata: false });
  const articles = tree.status === 200 && Array.isArray(tree.data.articles) ? (tree.data.articles as unknown[]) : null;
  if (!articles) return norms.map(() => 'unknown');
  const pairs = new Set(
    articles
      .filter((a): a is { allegato?: unknown; numero?: unknown } => Boolean(a) && typeof a === 'object')
      .filter((a) => typeof a.numero === 'string')
      .map((a) => `${a.allegato ?? ''}|${articleKey(a.numero as string)}`),
  );
  if (pairs.size === 0) return norms.map(() => 'unknown');
  return norms.map((norm) => (pairs.has(`${norm.allegato ?? ''}|${articleKey(norm.numero_articolo)}`) ? 'exists' : 'missing'));
}

// What EUR-Lex's reader says of an article it cannot find; any other error is the source failing.
const EU_NOT_FOUND = /not found|non trovat|non presente|DocumentNotFound/i;

async function euArticleVerdict(norm: NormaVisitata): Promise<Verdict> {
  const answer = await postLegalApi('/fetch_article_text', {
    act_type: norm.tipo_atto,
    act_number: norm.numero_atto ?? '',
    date: norm.data ?? '',
    article: norm.numero_articolo,
    version: 'vigente',
    show_brocardi_info: false,
  });
  if (answer.status !== 200) return 'unknown';
  // The endpoint answers an array, one entry per article asked; errors ride inside a 200.
  const list: unknown[] = Array.isArray(answer.data) ? answer.data : [];
  const first = list[0] as { article_text?: unknown; error?: unknown } | undefined;
  if (!first) return 'unknown';
  if (first.error) return EU_NOT_FOUND.test(String(first.error)) ? 'missing' : 'unknown';
  return typeof first.article_text === 'string' && first.article_text.trim() ? 'exists' : 'unknown';
}

function markMissing(resolution: Resolution): void {
  resolution.outcome = 'does_not_exist';
  resolution.detail = 'L’articolo non esiste nell’atto indicato.';
  delete resolution.norm;
}

function markUnverifiable(resolution: Resolution, refusal?: string): void {
  resolution.outcome = 'unavailable';
  resolution.detail = refusal ?? 'Impossibile verificare che l’articolo esista: riprova più tardi.';
  if (refusal) resolution.refused = true;
  delete resolution.norm;
}

/**
 * Resolves a batch of references: the outcome of each, in order. A failure of
 * the sources marks the references it touched `unavailable`; it never stops
 * the others, and never lets an unchecked article through.
 */
export async function resolveReferences(references: string[]): Promise<Resolution[]> {
  const resolutions = await mapLimited(references, CONCURRENCY, async (reference) => {
    try {
      return await identify(reference);
    } catch (error) {
      if (!(error instanceof SourceUnavailable)) throw error;
      return { outcome: 'unavailable', detail: error.copy ?? 'Fonte non raggiungibile: riprova più tardi.', ...(error.refused ? { refused: true } : {}) } as Resolution;
    }
  });
  await confirmExistence(resolutions);
  return resolutions;
}

/** One reference (the plan's interface); the batch form is what routes use. */
export async function resolveReference(reference: string): Promise<Resolution> {
  return (await resolveReferences([reference]))[0];
}
