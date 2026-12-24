/**
 * Which tables of the local file «Esporta tutto» writes into `lexcraft-work.json`, and which it leaves out and why (spec
 * 2026-12-17-desktop-export-all-design.md, «lexcraft-work.json»; plan 2026-12-18-desktop-export-all.md). Every model of
 * `prisma/local/schema.prisma` is in exactly one of the two lists: `tests/work/archiveTables.test.ts` fails on one that is
 * in neither, so a table added later is decided, never forgotten.
 *
 * For an exported table: `omit`, the columns that never leave (the keys bound to this computer: the file is in
 * `documenti/`, its `sha256` in the row); `nulled`, the links to a table that is not in the archive (a bookmark, a Forum
 * suggestion, another author), written as null. A link to the local profile (`User`) is written as `"<profile>"`, and a
 * link to another user as null. The test holds these lists to the schema's relations too.
 */

/** The value that stands for the local profile's id in the archive. */
export const PROFILE = '<profile>';

export type ExportedTable = {
  /** Columns never written: keys bound to this computer's database key. */
  omit?: readonly string[];
  /** Links to a table the archive does not hold, written as null. */
  nulled?: readonly string[];
  /** Links to a user: the local profile is written as `"<profile>"`, another user as null. */
  users?: readonly string[];
};

/**
 * In the order the import writes them (a table after those it points to; the rows of a table that points to itself are in
 * no order, and the import checks the foreign keys at its commit). The rows of every Work table are all the profile's; the
 * others are partial, those of the practices' dossiers (`collect.ts`), and `collect.ts` writes as null a link of theirs
 * to a row it leaves out (a task moved to a study dossier).
 */
export const EXPORTED = {
  WorkOrganisation: {},
  WorkMember: { users: ['userId'] },
  WorkGroup: {},
  WorkGroupMember: {},
  WorkRegister: { users: ['userId'] },
  WorkRule: {},
  WorkHoliday: {},
  WorkListItem: {},
  WorkTaskTemplate: {},
  WorkSubject: {},
  WorkSubjectAlias: {},
  Dossier: { nulled: ['sourceSuggestionId', 'originalAuthorId'], users: ['userId'] },
  DossierItem: {},
  DossierSnapshot: {},
  WorkPractice: {},
  WorkProceeding: {},
  WorkInsolvency: {},
  WorkEvent: {},
  WorkDiaryEntry: {},
  WorkParty: {},
  WorkFeeDocument: {},
  WorkEntry: {},
  WorkCollection: {},
  WorkQuote: {},
  WorkDocument: {},
  WorkDocumentVersion: { omit: ['wrappedKey'] },
  WorkDocumentDraft: { omit: ['wrappedKey'] },
  WorkDocumentTemplate: {},
  WorkDocumentTemplateVersion: {},
  WorkLetterhead: {},
  WorkChange: {},
  Task: { users: ['userId', 'assigneeId'] },
  Atto: { users: ['userId'] },
  PraticaIstruzioni: { users: ['userId'] },
  PraticaFile: { omit: ['chiaveCifrata'], users: ['userId'] },
  Annotation: { nulled: ['bookmarkId', 'sourceSuggestionId', 'originalAuthorId'], users: ['userId'] },
  Highlight: { nulled: ['bookmarkId', 'sourceSuggestionId', 'originalAuthorId'], users: ['userId'] },
  AssistantNoteVersion: { users: ['userId'] },
  TrashEntry: { users: ['userId'] },
} as const satisfies Record<string, ExportedTable>;

export type ExportedModel = keyof typeof EXPORTED;
export const EXPORTED_MODELS = Object.keys(EXPORTED) as ExportedModel[];

const ONLINE = 'not Work (sign-in, Forum, Learn, MERL-T, the authorisation server): the archive carries Work only';
const PERSONAL = "the profile's own data, not Work: in dati-personali.json, not imported";
const OWN = "the profile's own, not Work: not in the archive (a new computer starts without it)";

/** Every other model, with the reason it is not in `lexcraft-work.json`. */
export const LEFT_OUT: Record<string, string> = {
  WorkMcpConnection: "an AI application's token, bound to this computer",
  WorkMcpEvent: "an AI application's events, bound to its token",
  WorkUpgrade: 'the one-time steps of this file, made again on the other',
  WorkActivity: "this computer's typed events",
  WorkAlertState: "this computer's snoozes and marks of the alerts, made again",
  WorkFolderFile: 'what the folder job wrote on this computer, written again on the other',
  PraticaFileAccesso: "the AI applications' accesses to the atti's files, bound to this computer",
  User: 'the profile itself: the other computer has its own',
  AuthToken: ONLINE,
  UsernameHold: ONLINE,
  WebSession: ONLINE,
  AppSwitch: 'a switch of this installation',
  SignupSettings: ONLINE,
  Folder: PERSONAL,
  Bookmark: PERSONAL,
  SearchHistory: PERSONAL,
  QuickNorm: PERSONAL,
  CustomAlias: PERSONAL,
  Environment: PERSONAL,
  NormaWatch: OWN,
  NormaChangeNotification: OWN,
  Feedback: OWN,
  MerltUserPreference: ONLINE,
  MerltConsentAudit: ONLINE,
  MerltErasureRequest: ONLINE,
  MerltUserAuthorityCache: ONLINE,
  MerltIngestionJob: ONLINE,
  MerltExtractionJob: ONLINE,
  MerltQaJob: ONLINE,
  ArticleThread: ONLINE,
  ArticleComment: ONLINE,
  ArticleThreadVote: ONLINE,
  ArticleCommentVote: ONLINE,
  ArticleThreadReport: ONLINE,
  ArticleCommentReport: ONLINE,
  ForumNotification: ONLINE,
  ForumModerationLog: ONLINE,
  ForumProfile: ONLINE,
  ForumSubjectRole: ONLINE,
  ForumValidation: ONLINE,
  ForumAppeal: ONLINE,
  ForumProfileReport: ONLINE,
  SharedEnvironment: ONLINE,
  SharedEnvironmentLike: ONLINE,
  SharedEnvironmentReport: ONLINE,
  EnvironmentSuggestion: ONLINE,
  SuggestionItem: ONLINE,
  SharedEnvironmentVersion: ONLINE,
  OAuthClient: ONLINE,
  OAuthAuthorizationRequest: ONLINE,
  OAuthAuthorizationCode: ONLINE,
  OAuthGrant: ONLINE,
  OAuthToken: ONLINE,
  LingoTraccia: ONLINE,
  LingoCard: ONLINE,
  LingoCardAncora: ONLINE,
  // The community's cards (T209): a card's decisions, the votes, reports and additions to one's review.
  LingoCardSentenza: ONLINE,
  LingoVotoComunita: ONLINE,
  LingoSegnalazioneCard: ONLINE,
  LingoSchedaAggiunta: ONLINE,
  LingoValidazioneCard: ONLINE,
  LingoTestoVersione: ONLINE,
  LingoAccettazioneTesto: ONLINE,
  LingoStatoRipasso: ONLINE,
  LingoRevisioneSRS: ONLINE,
  LingoPreferenzeStudio: ONLINE,
  LingoGiornataStudio: ONLINE,
  LingoCreditoXp: ONLINE,
  LingoLezione: ONLINE,
  LingoImpostazione: ONLINE,
  LingoImpostazioneLog: ONLINE,
  LingoCorso: ONLINE,
  LingoCorsoCompetenza: ONLINE,
  LingoCorsoModulo: ONLINE,
  LingoCorsoModuloCompetenza: ONLINE,
  LingoCorsoBlocco: ONLINE,
  LingoCorsoEsame: ONLINE,
  LingoCorsoDomanda: ONLINE,
  LingoCorsoDomandaCompetenza: ONLINE,
  LingoCorsoIscrizione: ONLINE,
  LingoCorsoModuloStato: ONLINE,
  LingoCorsoEsito: ONLINE,
  LingoCorsoTentativo: ONLINE,
  LingoCardCompetenza: ONLINE,
};
