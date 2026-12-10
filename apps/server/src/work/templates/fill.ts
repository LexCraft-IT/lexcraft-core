import { clean, paragraphsOf, usesOf, type TemplateBody, type TemplateInline, type TemplateParagraph } from './body';
import { fieldLabel } from './fields';

/**
 * A template with a practice's values in place (spec 2026-12-10-work-document-templates-design §5.3, §6.2). Pure. A value is
 * text, never markup nor another field: it goes in a text node, and what it says is not read again. What has no value stays
 * the field or the question it was, which the page marks and the Word writer writes as «[manca: …]».
 */

const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
/** «10 dicembre 2026», «1° marzo 2027», from `YYYY-MM-DD`. */
export function dayInWords(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  return `${date === 1 ? '1°' : date} ${MONTHS[month - 1]} ${year}`;
}
/** «9:30», from `09:30`. */
export const timeInWords = (time: string): string => time.replace(/^0/, '');
/** «€ 1.234,56», from whole cents. */
export function euroInWords(cents: number): string {
  const digits = String(Math.abs(cents)).padStart(3, '0');
  return `€ ${cents < 0 ? '-' : ''}${digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, '.')},${digits.slice(-2)}`;
}
/** «A», «A e B», «A, B e C». */
export const namesInWords = (names: readonly string[]): string | null => (names.length === 0 ? null : names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`);

export type Values = ReadonlyMap<string, string | null>;

/** A value's lines as nodes: its line ends are kept, with the marks of the field it takes the place of. */
function nodesOf(value: string, marks: Extract<TemplateInline, { type: 'field' }>['marks']): TemplateInline[] {
  return value
    .split(/\r\n|\r|\n/)
    .flatMap((line, i): TemplateInline[] => [...(i > 0 ? [{ type: 'break' as const }] : []), { type: 'text', text: clean(line), ...(marks ? { marks } : {}) }]);
}
const present = (value: string | null | undefined): value is string => typeof value === 'string' && clean(value).trim() !== '';

export interface Filled {
  body: TemplateBody;
  /** The fields and the questions left without a value, each once. */
  missing: { fields: string[]; asks: string[] };
}

export function fill(template: TemplateBody, values: Values, answers: ReadonlyMap<string, string>): Filled {
  const body = structuredClone(template);
  for (const paragraph of paragraphsOf(body.content)) {
    (paragraph as TemplateParagraph).content = paragraph.content.flatMap((node): TemplateInline[] => {
      const value = node.type === 'field' ? values.get(node.name) : node.type === 'ask' ? answers.get(node.label) : undefined;
      return present(value) && (node.type === 'field' || node.type === 'ask') ? nodesOf(value.trim(), node.marks) : [node];
    });
  }
  const left = usesOf(body);
  return { body, missing: { fields: left.fields, asks: left.asks.map((ask) => ask.label) } };
}

/** How a gap reads in a document (§6.2). */
export const gapText = (node: Extract<TemplateInline, { type: 'field' | 'ask' }>): string => `[manca: ${node.type === 'field' ? fieldLabel(node.name) : node.label}]`;
