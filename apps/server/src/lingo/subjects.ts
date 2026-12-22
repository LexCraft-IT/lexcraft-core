import type { LingoMateria } from '../lib/db';

/**
 * The branches of law Learn, the traces, the glosse and the Forum's communities are sorted by: the one table that
 * names them. The database's enum (`LingoMateria`, prisma/schema.prisma) holds the same ids, and `satisfies` below
 * plus tests/lingoSubjects.test.ts fail when the two differ. The web and the MCP server hold copies checked against
 * conventions/contract/pins.json (`study_subjects`), which scripts/contract/build.mjs reads from this file: one
 * subject per line, in the order the interfaces show them.
 *
 * To add a subject: a value in the enum with its migration, a line here, `node scripts/contract/build.mjs`. A value
 * is never removed: PostgreSQL cannot drop one, and cards and courses may hold it.
 */
export const SUBJECT_AREAS = {
  PRIVATO: 'Diritto privato',
  PUBBLICO: 'Diritto pubblico',
  PENALE: 'Diritto penale',
  PROCESSO: 'Processo e professione',
  EUROPEO_INTERNAZIONALE: 'Diritto europeo e internazionale',
  TECNOLOGIE: 'Innovazione e tecnologie',
  FONDAMENTI: 'Storia, teoria e altro',
} as const;

export type SubjectArea = keyof typeof SUBJECT_AREAS;

export const SUBJECTS = [
  { id: 'DIRITTO_CIVILE', label: 'Diritto civile', area: 'PRIVATO' },
  { id: 'DIRITTO_FAMIGLIA_SUCCESSIONI', label: 'Famiglia, minori e successioni', area: 'PRIVATO' },
  { id: 'DIRITTO_COMMERCIALE', label: 'Diritto commerciale e societario', area: 'PRIVATO' },
  { id: 'DIRITTO_CRISI_IMPRESA', label: 'Crisi d’impresa e insolvenza', area: 'PRIVATO' },
  { id: 'DIRITTO_BANCARIO_FINANZIARIO', label: 'Diritto bancario, finanziario e assicurativo', area: 'PRIVATO' },
  { id: 'DIRITTO_LAVORO', label: 'Lavoro e previdenza sociale', area: 'PRIVATO' },
  { id: 'DIRITTO_AGRARIO', label: 'Diritto agrario e alimentare', area: 'PRIVATO' },
  { id: 'DIRITTO_NAVIGAZIONE_TRASPORTI', label: 'Navigazione e trasporti', area: 'PRIVATO' },
  { id: 'DIRITTO_SPORTIVO', label: 'Diritto sportivo', area: 'PRIVATO' },
  { id: 'DIRITTO_AMMINISTRATIVO', label: 'Diritto amministrativo', area: 'PUBBLICO' },
  { id: 'DIRITTO_COSTITUZIONALE', label: 'Diritto costituzionale', area: 'PUBBLICO' },
  { id: 'DIRITTO_TRIBUTARIO', label: 'Diritto tributario', area: 'PUBBLICO' },
  { id: 'DIRITTO_AMBIENTE_URBANISTICA', label: 'Ambiente, urbanistica ed edilizia', area: 'PUBBLICO' },
  { id: 'DIRITTO_IMMIGRAZIONE', label: 'Immigrazione, asilo e cittadinanza', area: 'PUBBLICO' },
  { id: 'DIRITTO_SANITARIO', label: 'Diritto sanitario e biodiritto', area: 'PUBBLICO' },
  { id: 'DIRITTO_ECCLESIASTICO_CANONICO', label: 'Diritto ecclesiastico e canonico', area: 'PUBBLICO' },
  { id: 'DIRITTO_PENALE', label: 'Diritto penale', area: 'PENALE' },
  { id: 'DIRITTO_PROCESSUALE_CIVILE', label: 'Diritto processuale civile', area: 'PROCESSO' },
  { id: 'DIRITTO_PROCESSUALE_PENALE', label: 'Diritto processuale penale', area: 'PROCESSO' },
  { id: 'ORDINAMENTO_DEONTOLOGIA_FORENSE', label: 'Ordinamento e deontologia forense', area: 'PROCESSO' },
  { id: 'DIRITTO_UNIONE_EUROPEA', label: 'Diritto dell’Unione europea', area: 'EUROPEO_INTERNAZIONALE' },
  { id: 'DIRITTO_INTERNAZIONALE', label: 'Diritto internazionale pubblico', area: 'EUROPEO_INTERNAZIONALE' },
  { id: 'DIRITTO_INTERNAZIONALE_PRIVATO', label: 'Diritto internazionale privato', area: 'EUROPEO_INTERNAZIONALE' },
  { id: 'DIRITTO_COMPARATO', label: 'Diritto comparato', area: 'EUROPEO_INTERNAZIONALE' },
  { id: 'PROPRIETA_INTELLETTUALE', label: 'Proprietà intellettuale e industriale', area: 'TECNOLOGIE' },
  { id: 'DATI_PERSONALI_TECNOLOGIE', label: 'Protezione dei dati e diritto delle tecnologie', area: 'TECNOLOGIE' },
  { id: 'STORIA_DEL_DIRITTO', label: 'Diritto romano e storia del diritto', area: 'FONDAMENTI' },
  { id: 'TEORIA_DEL_DIRITTO', label: 'Filosofia e teoria del diritto', area: 'FONDAMENTI' },
  { id: 'ALTRA_MATERIA', label: 'Altra materia', area: 'FONDAMENTI' },
] as const satisfies readonly { id: LingoMateria; label: string; area: SubjectArea }[];

/** A value of the enum with no line above is a type error here. */
type Missing = Exclude<LingoMateria, (typeof SUBJECTS)[number]['id']>;
const everySubject: [Missing] extends [never] ? true : Missing = true;
void everySubject;

export const SUBJECT_IDS = SUBJECTS.map((subject) => subject.id) as [LingoMateria, ...LingoMateria[]];
