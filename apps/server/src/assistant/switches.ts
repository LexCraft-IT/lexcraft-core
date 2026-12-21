import type { Prisma } from '../lib/db';
import { prisma } from '../lib/prisma';

/**
 * Switches an administrator turns on and off at runtime (`app_switches`, one row per key), with no
 * environment variable and no restart. A missing row is off: every switch starts off, and the test
 * reset empties the table. Read at each request that needs it: one row by its key. The desktop app's
 * local mode is the one exception: there no administrator and no panel exist, so a missing row of a
 * key in LOCAL_DEFAULTS_ON reads on (G-839); a row written in the file still wins.
 */
export const APP_SWITCHES = {
  // D7b: the web app's side of what an assistant proposed (its saved passages, its glosses, its notes), validated
  // by hand. Off: the web's proposal routes answer 404 and dossier answers carry no state. Since D8 no application
  // proposes coloured passages any more: the saved ones stay, readable here.
  assistant_passages: 'Proposte e note dell’IA nella pratica, da validare a mano (D7b).',
  // D8: the connected application's side of glosses. Off: the delegated route that proposes them answers 404 and
  // the MCP does not list `lexcraft_glossa_voce` (an entry's text is behind no switch). The route also needs
  // `assistant_passages`, the web app's side where the user validates them. The web shows a gloss as a card and counts
  // it on its block's sign; it never draws one as a coloured mark.
  assistant_glosses: 'Glosse dell’IA sui passaggi, proposte dalle applicazioni collegate (D8).',
  // Gymnasium's courses («Percorsi», A1, spec 2026-10-23 §10.10). Off: every /api/lingo/corsi route and the
  // declaration's accept route answer 404, the card route refuses a module, the trash hides a course and a module
  // (`trash/trash.ts`), the MCP lists none of the tools. Switching off hides, never deletes.
  lingo_courses: 'Percorsi di studio creati dall’assistente (A1).',
  // Exam traces and the correction guide (spec 2026-12-03-learn-exam-traces-design, part 1a). Off: every
  // /api/lingo/simulazioni route answers 404, for a browser session too, and the MCP lists none of the three trace
  // tools. Switching off hides, never deletes.
  lingo_traces: 'Tracce d’esame e guida alla correzione per le applicazioni collegate (parte 1a).',
  // G-387 (a): a part of an article Normattiva splits («art. 1 (commi 701-800)») as an entry of its own. Off: a
  // reference's comma is not sent on and the article is stored, as before (`norms/resolveReference.ts`); an entry
  // already stored as a part is still read as that part. Switch this on only once the web opens parts (3c).
  article_parts: 'Parti di un articolo diviso da Normattiva come voci a sé (G-387).',
  // The Forum's profile (spec 2026-11-14-forum-community-server-design §B, D-246). Off: writing needs no profile,
  // as before (a pseudonym never signs a glossa, and a withdrawn name writes nothing, either way). On: a glossa
  // needs a profile under the real name, a reply or a comment any profile. Switch this on once the web shows the
  // profile page: the reader's panel cannot make one.
  forum_identity: 'Nel Forum si scrive con il profilo: nome vero per le glosse, nome o pseudonimo per le risposte (D-246).',
} as const;

export type AppSwitchKey = keyof typeof APP_SWITCHES;

/**
 * The switches on by default in the desktop app's local mode, as they are online (G-839: «Sì, accese come online»):
 * the glosses an assistant proposes and the side where the user validates them. Read at each call, since the local
 * mode sets LEXCRAFT_MODE when it starts, after this module may have been loaded.
 */
const LOCAL_DEFAULTS_ON: ReadonlySet<AppSwitchKey> = new Set<AppSwitchKey>(['assistant_glosses', 'assistant_passages']);

/** What a key with no row reads: off, but on in local mode for LOCAL_DEFAULTS_ON. */
export const switchDefault = (key: AppSwitchKey): boolean => process.env.LEXCRAFT_MODE === 'local' && LOCAL_DEFAULTS_ON.has(key);

export const isAppSwitchKey = (key: string): key is AppSwitchKey => Object.prototype.hasOwnProperty.call(APP_SWITCHES, key);

type Db = Pick<Prisma.TransactionClient, 'appSwitch'>;

export async function isSwitchOn(key: AppSwitchKey, db: Db = prisma): Promise<boolean> {
  const row = await db.appSwitch.findUnique({ where: { key }, select: { enabled: true } });
  return row?.enabled ?? switchDefault(key);
}

/** How long the public `GET /features` answers from memory: it is called with no token, before every limiter. */
export const PUBLIC_CACHE_MS = 5_000;
const publicCache = new Map<AppSwitchKey, { enabled: boolean; at: number }>();

/**
 * The switch as the public route reads it: from memory for a few seconds. A change made here clears it at
 * once; one made by another process shows within PUBLIC_CACHE_MS. The routes behind the switch read it live.
 */
export async function isSwitchOnCached(key: AppSwitchKey, now: number = Date.now()): Promise<boolean> {
  const hit = publicCache.get(key);
  if (hit && now - hit.at < PUBLIC_CACHE_MS) return hit.enabled;
  const enabled = await isSwitchOn(key);
  publicCache.set(key, { enabled, at: now });
  return enabled;
}

export async function listSwitches(db: Db = prisma) {
  const rows = await db.appSwitch.findMany();
  return (Object.keys(APP_SWITCHES) as AppSwitchKey[]).map((key) => {
    const row = rows.find((r) => r.key === key);
    return { key, description: APP_SWITCHES[key], enabled: row?.enabled ?? switchDefault(key), updatedAt: row?.updatedAt ?? null };
  });
}

export async function setSwitch(key: AppSwitchKey, enabled: boolean, adminId: string, db: Db = prisma) {
  const row = await db.appSwitch.upsert({
    where: { key },
    create: { key, enabled, updatedBy: adminId },
    update: { enabled, updatedBy: adminId, updatedAt: new Date() },
  });
  publicCache.delete(key);
  return { key, description: APP_SWITCHES[key], enabled: row.enabled, updatedAt: row.updatedAt };
}
