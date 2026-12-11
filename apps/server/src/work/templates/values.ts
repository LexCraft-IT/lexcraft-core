import { AppError } from '../../middleware/errorHandler';
import { nameKey, UNNAMED_ORGANISATION, UNNAMED_SELF } from '../names';
import { romeDay, workNow } from '../clock';
import { placeOf } from '../service/entries';
import { type WorkTx } from '../service/common';
import { livePractice } from '../service/read';
import { TEMPLATE_FIELDS } from './fields';
import { dayInWords, euroInWords, namesInWords, timeInWords, type Values } from './fill';

/**
 * What each field of the list says for a practice (spec 2026-12-10-work-document-templates-design §5.2). A value comes from
 * one named place or is null: nothing here guesses, computes a term, or reads a note, an outcome, a rate or a fee.
 */
export interface TemplatePlace {
  practice: string;
  proceeding?: string | null;
  event?: string | null;
  /** A member's id; left out: the practice's responsible. */
  signer?: string | null;
}
export interface ReadValues {
  values: Values;
  practice: { id: string; code: string };
  place: { proceeding: string | null; event: string | null };
  eventType: string | null;
  signer: boolean;
  clients: number;
  counterparties: number;
}

const TITLES = /^(?:(?:(?:prof|dott|dr)(?:\.?\s?ssa)?|avv(?:ocat[oa]|\.?\s?t[oa]|\.?\s?ssa)?)(?:\.\s*|\s+))+(?=\p{L})/iu;
/**
 * How a lawyer is written in a document (§8): the title of the card before the name. A name that has a title written in it
 * gives way to the card's; with no title on the card it stays as it is written. The templates never write «Avv.» themselves.
 */
export const signingName = (name: string, title: string | null): string => (title === null ? name : `${title} ${name.replace(TITLES, '')}`);

/** The names the app gives a firm and a member until the lawyer writes theirs: they name nobody, and are a gap. */
const named = (name: string | null | undefined, unnamed: string): string | null => (name && nameKey(name) !== nameKey(unnamed) ? name : null);

const SUBJECT = { name: true, taxCode: true, vatNumber: true, address: true, phone: true, email: true, pec: true } as const;

export async function readValues(tx: WorkTx, registerId: string, asked: TemplatePlace): Promise<ReadValues> {
  const practice = await livePractice(tx, registerId, asked.practice);
  const place = await placeOf(tx, practice.id, asked.proceeding ?? null, asked.event ?? undefined);
  const proceedingId = place.proceedingId ?? null;
  const dossier = await tx.dossier.findUnique({ where: { id: practice.dossierId }, select: { name: true } });
  const proceeding = proceedingId === null ? null : await tx.workProceeding.findUnique({ where: { id: proceedingId } });
  const event = place.eventId ? await tx.workEvent.findUnique({ where: { id: place.eventId }, select: { title: true, date: true, time: true, type: true } }) : null;

  const signerId = asked.signer ?? practice.responsibleMemberId;
  // One who left the firm signs nothing: the old practice that still names them shows its gaps.
  const signer = signerId === null ? null : await tx.workMember.findFirst({ where: { id: signerId, deletedAt: null, state: { not: 'left' } }, include: { organisation: { select: { name: true } } } });
  if (asked.signer && !signer) throw new AppError(400, 'Chi firma non è un membro dello studio.');
  const organisation = signer?.organisation ?? (await tx.workOrganisation.findFirst({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { name: true } }));

  // The proceeding's own parties first, then the whole practice's, each in the lawyer's order.
  const rows = await tx.workParty.findMany({
    where: { practiceId: practice.id, deletedAt: null, OR: [{ proceedingId: null }, ...(proceedingId === null ? [] : [{ proceedingId }])] },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: { role: true, proceedingId: true, subjectId: true, subject: { select: SUBJECT } },
  });
  const parties = [...rows.filter((row) => row.proceedingId !== null), ...rows.filter((row) => row.proceedingId === null)];
  /** Each subject once: the same one may stand in the practice and in its proceeding. */
  const of = (role: string) => [...new Map(parties.filter((row) => row.role === role).map((row) => [row.subjectId, row.subject])).values()];
  const clients = of('client');
  const others = of('counterparty');

  const values = new Map<string, string | null>(TEMPLATE_FIELDS.map((field) => [field.name, null]));
  const set = (name: string, value: string | null | undefined) => {
    if (!values.has(name)) throw new Error('a value for a field that is not in the list');
    values.set(name, value ?? null);
  };
  const card = (prefix: string, who: (typeof clients)[number] | undefined, only?: readonly string[]) => {
    if (!who) return;
    const all = { nome: who.name, codice_fiscale: who.taxCode, partita_iva: who.vatNumber, indirizzo: who.address, telefono: who.phone, email: who.email, pec: who.pec };
    for (const [key, value] of Object.entries(all)) if (!only || only.includes(key)) set(`${prefix}.${key}`, value);
  };

  set('studio.nome', named(organisation?.name, UNNAMED_ORGANISATION));
  if (signer) {
    card('avvocato', signer);
    const name = named(signer.name, UNNAMED_SELF);
    set('avvocato.nome', name === null ? null : signingName(name, signer.title));
    set('avvocato.foro', signer.bar);
  }
  card('cliente', clients[0]);
  set('clienti.nomi', namesInWords(clients.map((client) => client.name)));
  card('controparte', others[0]);
  set('controparti.nomi', namesInWords(others.map((other) => other.name)));
  const theirs = of('counterparty_lawyer')[0];
  card('avvocato_controparte', theirs, ['nome', 'indirizzo', 'email', 'pec']);
  set('pratica.codice', practice.code);
  set('pratica.titolo', dossier?.name);
  set('giudice.nome', of('judge')[0]?.name);
  set('ctu.nome', of('expert')[0]?.name);
  if (proceeding) {
    set('procedimento.tipo', proceeding.type);
    set('procedimento.rito', proceeding.rite);
    set('procedimento.grado', proceeding.degree);
    set('procedimento.ufficio', proceeding.court);
    set('procedimento.sezione', proceeding.section);
    set('procedimento.ruolo_generale', proceeding.docketNumber);
    set('procedimento.provvedimento', proceeding.decisionNumber);
    set('procedimento.oggetto', proceeding.subject);
    set('procedimento.valore', proceeding.valueIndeterminable ? 'indeterminabile' : proceeding.valueCents === null ? null : euroInWords(proceeding.valueCents));
    set('procedimento.ruolo_cliente', proceeding.clientRole);
  }
  if (event) {
    set('evento.titolo', event.title);
    set('evento.data', event.date === null ? null : dayInWords(event.date));
    set('evento.ora', event.time === null ? null : timeInWords(event.time));
  }
  set('oggi', dayInWords(romeDay(workNow())));

  return {
    values,
    practice: { id: practice.id, code: practice.code },
    place: { proceeding: place.proceedingCode ?? null, event: place.eventCode ?? null },
    eventType: event?.type ?? null,
    signer: asked.signer !== undefined && asked.signer !== null,
    clients: clients.length,
    counterparties: others.length,
  };
}
