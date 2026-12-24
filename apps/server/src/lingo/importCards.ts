import { createHash } from 'node:crypto';
import { z } from 'zod';
import { LingoMateria, Prisma } from '../lib/db';
import { prisma } from '../lib/prisma';
import { logModeration } from '../forum/moderationLog';
import { moderatesSubject, readRoles } from '../forum/roles';
import { issueMessage } from '../utils/validationMessage';
import { createLingoCard } from './cards';
import { PUBLIC_STATES } from './community';
import { hasNoNul } from './noNul';
import { cardInputSchema, planCards } from './planCards';
import { currentText, hasAccepted } from './texts';

/**
 * Publishes the newsroom's cards, written with AI, as proposals to the community (spec
 * 2026-12-23-ai-generated-label-design §4). The checks are a normal proposal's: the card's own schema, every norm and
 * decision resolved at its source (`planCards`), the current notice accepted by the author from the interface, the
 * declaration on personal data. Only the daily limit is not applied, and no XP is credited.
 *
 * All or nothing: every card is checked before the first is written, in one transaction. A card's id derives from its key,
 * so a second run adds nothing. An old card named by `sostituisce` is hidden, with a reason in the moderation log, in that
 * same transaction and only when its new card is public.
 */

const reference = z.string().trim().min(1).max(200).refine(hasNoNul);
const rowSchema = cardInputSchema
  .omit({ ancore: true, sentenze: true })
  .extend({
    id: z.string().regex(/^[A-Z0-9]+(-[A-Z0-9]+)*$/).max(60),
    // The working file's own field: which group a card is in.
    gruppo: z.string().max(60).optional(),
    ancore: z.array(reference).max(10),
    sentenze: z.array(reference).max(5).default([]),
    /** The public card this one replaces, and why it goes, in the moderators' words. */
    sostituisce: z.string().uuid().optional(),
    motivo: z.string().trim().min(3).max(1000).refine(hasNoNul).optional(),
  })
  .strict()
  .refine((row) => (row.sostituisce === undefined) === (row.motivo === undefined), { path: ['motivo'], message: '«sostituisce» e «motivo» vanno insieme' });
type Row = z.infer<typeof rowSchema>;

export interface ImportCardsOptions {
  author: string;
  /** Who hides the replaced cards; needed only when the file replaces some. */
  moderator?: string;
  /**
   * The name the cards are signed with, as the author's Forum profile: a pseudonym, created with the cards when the
   * author has no profile. «LexCraft — Redazione» (the owner's choice): the Forum's own form refuses its spaces and dash.
   */
  signAs?: string;
  /** The declaration every proposal makes: no personal data of clients or third parties in these cards. */
  noPersonalData: boolean;
  apply: boolean;
  /** How long to wait before asking again a source that did not answer; the reader is shared and has a rate limit. */
  pauseMs?: number;
  /** How long the write may take before it is rolled back and tried again. */
  writeTimeoutMs?: number;
}

export interface ImportCardsReport {
  applied: boolean;
  total: number;
  /** New cards, written or (in a dry run) to be written. */
  created: string[];
  /** Cards an earlier run already published: left as they are. */
  present: string[];
  /** Old cards hidden, or to be hidden. */
  hidden: { id: string; key: string; domanda: string }[];
  /** Why nothing can be written; empty when all is ready. */
  problems: string[];
  /** Each decision as the file cites it beside the label its source gave: to be read by a person. */
  decisions: { key: string; cited: string; label: string }[];
}

/** A card's database id from its key in the file: the same key is always the same card. */
export function cardIdFromKey(key: string): string {
  const bytes = createHash('sha256').update(`lingo-card:${key}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The card as `planCards` takes it: references in words, the first anchor the primary one. */
function inputOf(row: Row) {
  const { id: _id, gruppo: _group, sostituisce: _old, motivo: _why, ancore, sentenze, ...fields } = row;
  return cardInputSchema.parse({ ...fields, ancore: ancore.map((riferimento) => ({ riferimento })), sentenze: sentenze.map((riferimento) => ({ riferimento })) });
}

/** The database's lengths; Latin letters as the Forum's names, and what holds the words of a newsroom's name together. */
const SIGNATURE = /^(?=.{3,30}$)[\p{Script=Latin}0-9]+(?:(?: | — |[._-])[\p{Script=Latin}0-9]+)*$/u;

/** A pseudonym's profile; «altro» is what the Forum calls no qualification of the list, and the cards do not show it. */
const profileOf = (pseudonym: string) => ({ identity: 'pseudonym' as const, pseudonym, qualification: 'altro' as const, materie: [] });

type Tx = Prisma.TransactionClient;
type OldCard = { materia: LingoMateria; istituto: string; stato: string; nascosta_il: Date | null };

/** Why an old card cannot be replaced by this one, or null. An old card already hidden is no problem: nothing is left to do. */
function replacementProblem(row: Row, old: OldCard | undefined): string | null {
  const where = `${row.id}: la scheda da sostituire ${row.sostituisce!}`;
  if (!old) return `${where} non esiste`;
  if (old.materia !== row.materia || old.istituto !== row.istituto) return `${where} è di un’altra materia o di un altro istituto («${old.istituto}»)`;
  if (!old.nascosta_il && !(PUBLIC_STATES as string[]).includes(old.stato)) return `${where} non è pubblica`;
  return null;
}

/** The people and the notice, as a proposal and a moderation need them: read before the sources, and again when writing. */
async function peopleProblems(tx: Tx, rows: Row[], options: ImportCardsOptions) {
  const problems: string[] = [];
  const person = (username: string) => tx.user.findUnique({ where: { username }, select: { id: true, isActive: true } });
  const author = await person(options.author);
  let needsProfile = false;
  const text = await currentText(tx, 'PROPOSTA_SCHEDA');
  if (!author?.isActive) problems.push(`l’account «${options.author}» non esiste o non è attivo`);
  else if (!(await hasAccepted(tx, author.id, text.id))) {
    problems.push(`«${options.author}» non ha accettato la versione ${text.versione} del testo per chi pubblica: va accettata dall’interfaccia`);
  }
  if (author && options.signAs !== undefined) {
    const name = options.signAs;
    const profile = await tx.forumProfile.findUnique({ where: { userId: author.id }, select: { pseudonym: true, nameWithdrawnAt: true } });
    const [other] = await tx.$queryRaw<{ taken: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM forum_profiles WHERE lower(pseudonym) = lower(${name}) AND user_id <> ${author.id})
          OR EXISTS (SELECT 1 FROM users WHERE lower(username) = lower(${name})) AS taken`;
    if (!SIGNATURE.test(name)) problems.push(`«${name}» non può essere uno pseudonimo`);
    else if (other.taken) problems.push(`«${name}» è già il nome di un altro account o profilo`);
    else if (profile && (profile.pseudonym !== name || profile.nameWithdrawnAt)) problems.push(`«${options.author}» ha già un profilo del Forum con un altro nome`);
    needsProfile = !profile;
  }
  if (!options.noPersonalData) problems.push('manca la dichiarazione che le schede non contengono dati personali (--no-personal-data)');
  let moderatorId: string | null = null;
  const replacing = rows.filter((row) => row.sostituisce);
  if (replacing.length > 0) {
    const moderator = options.moderator ? await person(options.moderator) : null;
    if (!moderator?.isActive) problems.push('per nascondere le schede sostituite serve --moderator con un account attivo');
    else {
      const roles = await readRoles(tx, moderator.id);
      const refused = [...new Set(replacing.map((row) => row.materia))].filter((materia) => !moderatesSubject(roles, materia));
      if (refused.length > 0) problems.push(`«${options.moderator}» non modera: ${refused.join(', ')}`);
      moderatorId = moderator.id;
    }
  }
  return { problems, authorId: author?.id ?? null, textId: text.id, moderatorId, needsProfile };
}

/**
 * A citation or a label in its parts: the court with its seat or its civil or criminal side (what comes before the
 * section, the kind or the number), a united or plenary formation, the number after «n.» and the year. Null when a part
 * is missing. A label writes the year in its date, a citation after the number («n. 10/2020»).
 */
function partsOf(text: string) {
  const court = /^(.+?)[\s,]+(?:sez\.|ad\. plen\.|sent\.|ord\.|decr\.|\d|n\.)/i.exec(text)?.[1].toLowerCase().replace(/[\s,]+/g, ' ');
  const cited = /\bn\.\s*(\d+)\/(\d{4})$/.exec(text);
  const label = /\b(\d{4}), n\. (\d+)$/.exec(text);
  const [number, year] = cited ? [cited[1], cited[2]] : label ? [label[2], label[1]] : [];
  if (!court || !number || !year) return null;
  const formation = /ad\. plen\./i.test(text) ? 'plenaria' : /sez\. un\./i.test(text) ? 'unite' : '';
  return [court, formation, Number(number), year].join('|');
}

/**
 * Whether the label a source gave is the decision cited: court, formation, number and year, each against its own. A
 * resolved reference is not enough: one once opened a section's decision for a plenary one with the same number. What
 * cannot be read in parts does not match.
 */
export function labelMatches(cited: string, label: string): boolean {
  const wanted = partsOf(cited);
  return wanted !== null && wanted === partsOf(label);
}

/**
 * Runs the write again when its transaction expired or lost a race (P2028, P2034), as on a loaded machine or behind a
 * long lock: it was rolled back whole, so nothing is doubled; and a card's fixed id would refuse a double anyway.
 */
async function writeAgain<T>(write: () => Promise<T>, pauseMs: number): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write();
    } catch (error) {
      const rolledBack = error instanceof Prisma.PrismaClientKnownRequestError && ['P2028', 'P2034'].includes(error.code);
      if (!rolledBack || attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }
}

// Past the reader's window (1,000 calls in ten minutes; a pass over 150 cards takes about 500).
const ATTEMPTS = 25;

/**
 * `planCards`, asked again after a pause while a source does not answer: the last answer stands. A source that refuses
 * us (403, 429) is never asked again: insisting is what gets a program shut out.
 */
async function planPatiently(group: Row[], pauseMs: number) {
  for (let attempt = 1; ; attempt++) {
    const plan = await planCards(group.map(inputOf));
    if (attempt === ATTEMPTS || plan.failures.some((failure) => failure.refused) || !plan.failures.some((failure) => failure.transient)) return plan;
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
}

// What one call of the reader takes: more decisions than these and `/parse_decision` refuses the whole call.
const MAX_GROUP_REFERENCES = 20;
const MAX_GROUP_DECISIONS = 10;

/** Consecutive groups within what one call checks, references and decisions alike, so the sources are read at their pace. */
function chunks(rows: Row[]): Row[][] {
  const out: Row[][] = [];
  let refs = new Set<string>();
  let decisions = new Set<string>();
  for (const row of rows) {
    const mine = [...row.ancore, ...row.sentenze];
    const last = out[out.length - 1];
    const fits = last && last.length < 10
      && new Set([...refs, ...mine]).size <= MAX_GROUP_REFERENCES
      && new Set([...decisions, ...row.sentenze]).size <= MAX_GROUP_DECISIONS;
    if (fits) last.push(row);
    else {
      out.push([row]);
      refs = new Set();
      decisions = new Set();
    }
    mine.forEach((ref) => refs.add(ref));
    row.sentenze.forEach((ref) => decisions.add(ref));
  }
  return out;
}

export async function importLingoCards(input: unknown, options: ImportCardsOptions): Promise<ImportCardsReport> {
  const list = Array.isArray(input) ? input : (input as { card?: unknown } | null)?.card;
  if (!Array.isArray(list)) throw new Error('The import file must hold an array of cards, or an object with one under «card»');
  const report: ImportCardsReport = { applied: false, total: list.length, created: [], present: [], hidden: [], problems: [], decisions: [] };

  const rows: Row[] = [];
  const keys = new Set<string>();
  const replaced = new Set<string>();
  list.forEach((raw, index) => {
    const parsed = rowSchema.safeParse(raw);
    const key = (raw as { id?: unknown } | null)?.id;
    if (!parsed.success) {
      report.problems.push(`${typeof key === 'string' ? key : `riga ${index + 1}`}: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'scheda'}: ${issueMessage(i)}`).join('; ')}`);
      return;
    }
    if (keys.has(parsed.data.id)) report.problems.push(`${parsed.data.id}: chiave ripetuta nel file`);
    keys.add(parsed.data.id);
    const old = parsed.data.sostituisce;
    if (old && replaced.has(old)) report.problems.push(`${parsed.data.id}: due schede sostituiscono la stessa`);
    if (old) replaced.add(old);
    rows.push(parsed.data);
  });
  if (report.problems.length > 0) return report;

  // Nothing is asked of the sources while a person still has something to do.
  report.problems.push(...(await peopleProblems(prisma, rows, options)).problems);
  if (report.problems.length > 0) return report;
  const stored = await prisma.lingoCard.findMany({
    where: { id: { in: rows.map((row) => cardIdFromKey(row.id)) } },
    select: { id: true },
  });
  const storedIds = new Set(stored.map((card) => card.id));
  const fresh = rows.filter((row) => !storedIds.has(cardIdFromKey(row.id)));
  report.present = rows.filter((row) => storedIds.has(cardIdFromKey(row.id))).map((row) => row.id);

  // Only with the new card's own birth: a later run never hides again what a moderator showed again since. Looked at
  // before the sources, so that a wrong id costs no call.
  const replacing = fresh.filter((row) => row.sostituisce);
  const oldCards = await prisma.lingoCard.findMany({
    where: { id: { in: replacing.map((row) => row.sostituisce!) } },
    select: { id: true, materia: true, istituto: true, domanda: true, stato: true, nascostaIl: true },
  });
  for (const row of replacing) {
    const old = oldCards.find((card) => card.id === row.sostituisce!);
    const problem = replacementProblem(row, old && { ...old, nascosta_il: old.nascostaIl });
    if (problem) report.problems.push(problem);
    else if (!old!.nascostaIl) report.hidden.push({ id: old!.id, key: row.id, domanda: old!.domanda });
  }

  const ready: { row: Row; input: unknown }[] = [];
  for (const group of chunks(fresh)) {
    const { planned, failures, allTransient } = await planPatiently(group, options.pauseMs ?? 30_000);
    const refusal = failures.find((failure) => failure.refused);
    if (refusal) {
      // The cards after these are not checked: the same source would refuse them too.
      report.problems.push(`${group.map((row) => row.id).join(', ')}: «${refusal.reference}»: ${refusal.detail} Il controllo si è fermato qui.`);
      return report;
    }
    if (allTransient) report.problems.push(`${group.map((row) => row.id).join(', ')}: le fonti non rispondono, riprova più tardi`);
    for (const plan of planned) {
      const row = group[plan.index];
      if ('refused' in plan) {
        const anchors = (plan.refused.anchors ?? []).map((a) => `${a.reference}: ${'detail' in a ? a.detail : a.outcome}`);
        report.problems.push(`${row.id}: ${[plan.refused.detail, ...anchors].join(' ')}`);
        continue;
      }
      ready.push({ row, input: plan.input });
      const labels = (plan.input as { sentenze: { etichetta: string }[] }).sentenze;
      if (labels.length !== row.sentenze.length) report.problems.push(`${row.id}: due citazioni portano alla stessa sentenza`);
      else {
        row.sentenze.forEach((cited, i) => {
          report.decisions.push({ key: row.id, cited, label: labels[i].etichetta });
          if (!labelMatches(cited, labels[i].etichetta)) report.problems.push(`${row.id}: «${cited}» porta a un’altra sentenza, ${labels[i].etichetta}`);
        });
      }
    }
  }
  report.created = ready.map(({ row }) => row.id);
  if (report.problems.length > 0 || !options.apply) return report;

  const pauseMs = options.pauseMs ?? 30_000;
  const write = () => prisma.$transaction(
    async (tx) => {
      // Read again where it is written: the sources took minutes, and the notice or a role may have changed.
      const people = await peopleProblems(tx, rows, options);
      if (people.problems.length > 0) throw new Error(people.problems.join('; '));
      if (people.needsProfile) await tx.forumProfile.create({ data: { userId: people.authorId!, ...profileOf(options.signAs!) } });
      const now = new Date();
      for (const { row, input: card } of ready) {
        const { id } = await createLingoCard(people.authorId!, card, tx, null, null, { id: cardIdFromKey(row.id), generataConIa: true });
        await tx.lingoCard.update({ where: { id }, data: { stato: 'PROPOSTA_COMMUNITY', propostaTestoId: people.textId, senzaDatiPersonaliIl: now } });
      }
      const done: string[] = [];
      for (const row of [...replacing].sort((a, b) => (a.sostituisce! < b.sostituisce! ? -1 : 1))) {
        const id = row.sostituisce!;
        const [old] = await tx.$queryRaw<OldCard[]>`SELECT materia, istituto, stato, nascosta_il FROM lingo_cards WHERE id = ${id} FOR UPDATE`;
        const problem = replacementProblem(row, old);
        if (problem) throw new Error(problem);
        if (old.nascosta_il) continue;
        await tx.lingoCard.update({ where: { id }, data: { nascostaIl: now, nascostaMotivo: 'altro' } });
        await logModeration(tx, { actorId: people.moderatorId!, action: 'hide', targetKind: 'card', targetId: id, reason: `Sostituita da una versione corretta. ${row.motivo!}` });
        done.push(id);
      }
      return done;
    },
    { maxWait: 10_000, timeout: options.writeTimeoutMs ?? 120_000 },
  );
  const done = await writeAgain(write, pauseMs);
  return { ...report, applied: true, hidden: report.hidden.filter((old) => done.includes(old.id)) };
}
