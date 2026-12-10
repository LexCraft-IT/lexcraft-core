import type { DocumentTemplateDetail, TemplatePlaceFound } from '../contract';
import type { WorkTx } from '../service/common';
import { paragraphsOf, type TemplateBody } from './body';

/**
 * What a template may not carry out of this computer (spec 2026-12-10-work-document-templates-design §7.4): anything the
 * address book, the members and the firm are known by, and anything shaped like a tax code, a VAT number, an IBAN or an
 * e-mail. Answers where it is and of what kind, never what it says. A name this computer does not know is not found: the
 * page has the lawyer read the whole text.
 */

type Kind = TemplatePlaceFound['kind'];

/** Letters and digits only, lower case, no accents, one space between words: «ROSSI,  Mario» and «Rossi Mario» are one. */
const flat = (text: string): string => ` ${text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

const SHAPES: ReadonlyArray<readonly [Kind, RegExp]> = [
  ['contact', /[^\s@<>«»"']+@[^\s@<>«»"']+\.[a-z]{2,}/i],
  ['code', /\b[a-z]{6}\s?[0-9lmnpqrstuv]{2}\s?[abcdehlmprst][0-9lmnpqrstuv]{2}\s?[a-z][0-9lmnpqrstuv]{3}[a-z]\b/i],
  ['code', /(?<!\d)\d{11}(?!\d)/],
  ['code', /\bit\s?\d{2}\s?[a-z]\s?(?:\d\s?){10}(?:[0-9a-z]\s?){12}\b/i],
];

/** Shorter than this, a name is also a word of any act. */
const MIN_NAME = 4;
/** Names that name nobody: what the app calls a firm and a member until the lawyer writes their own. They are words of any act. */
const GENERIC: ReadonlySet<string> = new Set(['avvocato', 'titolare', 'studio', 'studio legale', 'cliente', 'controparte', 'profilo locale']);

async function known(tx: WorkTx): Promise<Array<readonly [Kind, string]>> {
  const out: Array<readonly [Kind, string]> = [];
  const add = (kind: Kind, value: string | null) => {
    const text = value === null ? '' : flat(value);
    if (text.trim().length >= MIN_NAME && !GENERIC.has(text.trim())) out.push([kind, text]);
  };
  /** Both ways round: «Mario Rossi» and «Rossi Mario». */
  const addName = (value: string | null) => {
    add('name', value);
    const parts = (value ?? '').trim().split(/\s+/);
    if (parts.length === 2) add('name', `${parts[1]} ${parts[0]}`);
  };
  type Card = { name: string; taxCode: string | null; vatNumber: string | null; address: string | null; phone: string | null; email: string | null; pec: string | null };
  const card = (who: Card) => {
    addName(who.name);
    add('code', who.taxCode);
    add('code', who.vatNumber);
    add('address', who.address);
    add('contact', who.phone);
    add('contact', who.email);
    add('contact', who.pec);
  };
  const select = { name: true, taxCode: true, vatNumber: true, address: true, phone: true, email: true, pec: true } as const;
  // The trash too: a subject put away is still a person.
  for (const subject of await tx.workSubject.findMany({ select })) card(subject);
  for (const alias of await tx.workSubjectAlias.findMany({ select: { name: true } })) addName(alias.name);
  for (const member of await tx.workMember.findMany({ select: { ...select, shortName: true } })) {
    card({ ...member, name: member.name.replace(/^(?:prof\.?(?:ssa)?\s+)?avv\.?(?:to|ssa)?\.?\s+(?=\S)/i, '') });
    add('name', member.shortName);
  }
  for (const organisation of await tx.workOrganisation.findMany({ select: { name: true } })) add('name', organisation.name);
  return out;
}

/** Each block's whole text: a name cut by a bold word, or by a line end, is one name all the same. */
function* textsOf(body: TemplateBody): Generator<readonly [block: number, text: string]> {
  for (const [at, block] of body.content.entries()) {
    for (const paragraph of paragraphsOf([block])) {
      yield [at, paragraph.content.map((node) => (node.type === 'text' ? node.text : node.type === 'ask' ? ` ${node.label} ` : ' ')).join('')];
    }
  }
}

export async function placesOf(tx: WorkTx, template: Pick<DocumentTemplateDetail, 'name' | 'description' | 'body'>): Promise<TemplatePlaceFound[]> {
  const values = await known(tx);
  const found = new Map<string, TemplatePlaceFound>();
  const look = (where: TemplatePlaceFound['where'], block: number | null, text: string) => {
    const words = flat(text);
    const kinds = new Set<Kind>();
    for (const [kind, value] of values) if (words.includes(value)) kinds.add(kind);
    for (const [kind, shape] of SHAPES) if (shape.test(text)) kinds.add(kind);
    for (const kind of kinds) found.set(`${where}|${block}|${kind}`, { where, block, kind });
  };
  look('name', null, template.name);
  look('description', null, template.description ?? '');
  for (const [block, text] of textsOf(template.body)) look('text', block, text);
  return [...found.values()];
}
