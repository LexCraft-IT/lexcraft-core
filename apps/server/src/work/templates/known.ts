import type { DocumentTemplateDetail, LetterheadLine, TemplatePlaceFound } from '../contract';
import { UNNAMED_ORGANISATION, UNNAMED_SELF } from '../names';
import type { WorkTx } from '../service/common';
import { paragraphsOf, type TemplateBody } from './body';

/**
 * What a template may not carry out of this computer (spec 2026-12-10-work-document-templates-design §7.4): anything the
 * address book, the members, the firm and its letterhead are known by, and anything shaped like a tax code, a VAT number, an
 * IBAN or an e-mail. Answers where it is and of what kind, never what it says. A name this computer does not know is not
 * found: the page has the lawyer read the whole text.
 *
 * Known data are looked for as people write them: a name in any order and with any company form («S.r.l.», «Srl»), a code
 * and a phone with or without spaces. Every search is linear in the text.
 */

type Kind = TemplatePlaceFound['kind'];

/** A text's words: no case, no accents, no signs; the single letters of «S.r.l.» are one word. `upper`: it had a capital. */
function wordsOf(text: string): Array<{ word: string; upper: boolean }> {
  const raw = text.normalize('NFKD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const out: Array<{ word: string; upper: boolean }> = [];
  let letters = '';
  const flush = () => {
    if (letters) out.push({ word: letters.toLowerCase(), upper: letters !== letters.toLowerCase() });
    letters = '';
  };
  for (const word of raw) {
    if (/^\p{L}$/u.test(word)) letters += word;
    else {
      flush();
      out.push({ word: word.toLowerCase(), upper: /^\p{Lu}/u.test(word) });
    }
  }
  flush();
  return out;
}
const compact = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, '').toUpperCase();
/** A phone's own digits, without the Italian prefix. */
const phoneDigits = (text: string): string => text.replace(/^\s*(?:\+|00)39/, '').replace(/\D/g, '');

const COMPANY_FORMS = new Set(['srl', 'srls', 'spa', 'sapa', 'snc', 'sas', 'ss', 'soc', 'coop', 'scarl', 'scrl', 'onlus', 'stp', 'sta']);
const TITLES = new Set(['avv', 'avvocato', 'avvocata', 'dott', 'dottor', 'dottssa', 'dr', 'prof', 'professor', 'ssa', 'sig', 'signor', 'signora', 'ing', 'arch', 'geom', 'rag']);
/** Names that name nobody: what the app calls a firm and a member until the lawyer writes their own, and words of any act. */
const GENERIC = new Set([UNNAMED_SELF, UNNAMED_ORGANISATION, 'avvocato', 'titolare', 'studio', 'studio legale', 'cliente', 'controparte', 'profilo locale'].map((name) => wordsOf(name).map((row) => row.word).join(' ')));
/** Shorter than this, a one-word name is also a word of any act. */
const MIN_NAME = 4;

interface Known {
  /** Names by their words, sorted and joined, under how many they are: «de luca mario» is «Mario De Luca». */
  names: Map<number, Set<string>>;
  /** Addresses, as a run of words in their order. */
  addresses: Set<string>;
  codes: Set<string>;
  phones: Set<string>;
}

async function known(tx: WorkTx): Promise<Known> {
  const out: Known = { names: new Map(), addresses: new Set(), codes: new Set(), phones: new Set() };
  const addWords = (words: string[]) => {
    if (words.length === 0 || GENERIC.has(words.join(' ')) || words.join('').length < MIN_NAME) return;
    const set = out.names.get(words.length) ?? new Set<string>();
    set.add([...words].sort().join(' '));
    out.names.set(words.length, set);
  };
  const addName = (value: string | null) => {
    const words = wordsOf(value ?? '').map((row) => row.word);
    while (words.length > 1 && TITLES.has(words[0])) words.shift();
    addWords(words);
    // «Alfa S.r.l.» is «Alfa» too.
    addWords(words.filter((word) => !COMPANY_FORMS.has(word)));
  };
  const addAddress = (value: string | null) => {
    const words = wordsOf(value ?? '').map((row) => row.word);
    // The street and its number are the address, whatever town and postcode follow.
    const number = words.findIndex((word, at) => at > 0 && /^\d+[a-z]?$/.test(word));
    const part = number > 0 ? words.slice(0, number + 1) : words;
    if (part.length > 1) out.addresses.add(` ${part.join(' ')} `);
  };
  const addPhone = (value: string | null) => {
    const digits = phoneDigits(value ?? '');
    if (digits.length >= 6) out.phones.add(digits);
  };
  type Card = { name: string; taxCode: string | null; vatNumber: string | null; address: string | null; phone: string | null };
  const card = (who: Card) => {
    addName(who.name);
    for (const code of [who.taxCode, who.vatNumber]) if (code) out.codes.add(compact(code));
    addAddress(who.address);
    addPhone(who.phone);
  };
  // An e-mail and a PEC are found by their shape, known or not.
  const select = { name: true, taxCode: true, vatNumber: true, address: true, phone: true } as const;
  // The trash too: a subject put away is still a person.
  for (const subject of await tx.workSubject.findMany({ select })) card(subject);
  for (const alias of await tx.workSubjectAlias.findMany({ select: { name: true } })) addName(alias.name);
  for (const member of await tx.workMember.findMany({ select: { ...select, shortName: true } })) {
    card(member);
    addName(member.shortName);
  }
  for (const organisation of await tx.workOrganisation.findMany({ select: { name: true } })) addName(organisation.name);
  for (const letterhead of await tx.workLetterhead.findMany({ select: { above: true, below: true } })) {
    for (const line of [...(letterhead.above as unknown as LetterheadLine[]), ...(letterhead.below as unknown as LetterheadLine[])]) {
      for (const part of line.text.split(/\s[-–|·]\s/)) {
        if (/\d/.test(part)) {
          addAddress(part);
          addPhone(/(?:\+|00)?\d[\d\s./()-]{4,}\d/.exec(part)?.[0] ?? null);
        } else addName(part);
      }
    }
  }
  return out;
}

// --- Shapes ---------------------------------------------------------------------------------------------------------

const EMAIL = /[^\s@<>«»"'(),;:]{1,64}@[^\s@<>«»"'(),;:]{1,200}\.[a-z]{2,}/i;
const TAX_CODE = /\b[a-z]{3}\s?[a-z]{3}\s?[0-9lmnpqrstuv]{2}\s?[abcdehlmprst]\s?[0-9lmnpqrstuv]{2}\s?[a-z]\s?[0-9lmnpqrstuv]{3}\s?[a-z]\b/i;
const VAT = /(?<!\d)\d{11}(?!\d)/;
/** An IBAN's length by its country: where it ends, whatever words follow it. */
const IBAN_LENGTH: Record<string, number> = { AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GR: 27, HR: 21, HU: 28, IE: 22, IT: 27, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MT: 31, NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24, SM: 27, VA: 22 };
function hasIban(text: string): boolean {
  for (const start of text.matchAll(/\b([a-z]{2})\s?\d{2}/gi)) {
    const length = IBAN_LENGTH[start[1].toUpperCase()];
    if (length === undefined) continue;
    const code = compact(text.slice(start.index, start.index + length * 2)).slice(0, length);
    if (code.length !== length) continue;
    // ISO 13616: the first four go last, letters are numbers, and the whole leaves 1 when divided by 97.
    let rest = 0;
    for (const char of code.slice(4) + code.slice(0, 4)) rest = /\d/.test(char) ? (rest * 10 + Number(char)) % 97 : (rest * 100 + char.charCodeAt(0) - 55) % 97;
    if (rest === 1) return true;
  }
  return false;
}

function kindsIn(text: string, data: Known): Set<Kind> {
  const kinds = new Set<Kind>();
  const words = wordsOf(text);
  for (const [size, names] of data.names) {
    for (let at = 0; at + size <= words.length; at += 1) {
      // One word alone is a name only with its capital: «Sala», not «la sala riunioni».
      if (size === 1 ? !words[at].upper || !names.has(words[at].word) : !names.has(words.slice(at, at + size).map((row) => row.word).sort().join(' '))) continue;
      kinds.add('name');
      break;
    }
  }
  const run = ` ${words.map((row) => row.word).join(' ')} `;
  for (const address of data.addresses) if (run.includes(address)) kinds.add('address');
  const letters = compact(text);
  for (const code of data.codes) if (letters.includes(code)) kinds.add('code');
  for (const phone of text.matchAll(/(?:\+|00)?\d(?:[\s./()-]{0,3}\d){5,20}/g)) {
    const digits = phoneDigits(phone[0]);
    for (const own of data.phones) if (digits.includes(own)) kinds.add('contact');
  }
  if (EMAIL.test(text)) kinds.add('contact');
  if (TAX_CODE.test(text) || VAT.test(text) || hasIban(text)) kinds.add('code');
  return kinds;
}

/** Each paragraph's whole text: a name cut by a bold word is one name all the same; what a field says is not there. */
function* textsOf(body: TemplateBody): Generator<readonly [block: number, text: string]> {
  for (const [at, block] of body.content.entries()) {
    for (const paragraph of paragraphsOf([block])) {
      yield [at, paragraph.content.map((node) => (node.type === 'text' ? node.text : node.type === 'ask' ? ` | ${node.label} | ` : ' | ')).join('')];
    }
  }
}

export async function placesOf(tx: WorkTx, template: Pick<DocumentTemplateDetail, 'name' | 'description' | 'body'>): Promise<TemplatePlaceFound[]> {
  const data = await known(tx);
  const found = new Map<string, TemplatePlaceFound>();
  const look = (where: TemplatePlaceFound['where'], block: number | null, text: string) => {
    for (const kind of kindsIn(text, data)) found.set(`${where}|${block}|${kind}`, { where, block, kind });
  };
  look('name', null, template.name);
  look('description', null, template.description ?? '');
  for (const [block, text] of textsOf(template.body)) look('text', block, text);
  return [...found.values()];
}
