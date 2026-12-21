import type { WorkTx } from '../service/common';
import { draftFeesWithoutExpenses } from './draftFeesWithoutExpenses';
import { eventTasksFromEvents } from './eventTasksFromEvents';
import { membersFromNames } from './membersFromNames';
import { subjectsFromNames } from './subjectsFromNames';
import type { UpgradeContext, UpgradeCounts } from './common';

/**
 * The one-time steps of Work (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md §4): what turns
 * the names a firm had written as text into members, then into subjects and parties.
 *
 * - A step runs once per local file, recorded in `work_upgrades`, in the caller's transaction: it runs whole or not at
 *   all, and so does its record.
 * - A step depends on the user and the transaction, never on a request: the first `inWork` of a session is usually
 *   the alert job, not a page.
 * - A step that fails makes the caller fail. So a step never refuses a row for what it holds: a name it cannot keep
 *   as it is (blank, a NUL) is cleaned or left out, never thrown.
 * - A step hands back counts, never a name, and reports nothing itself: its caller reports once the transaction has
 *   committed (`reportUpgrades`), since a line about a step that was then rolled back would be untrue.
 * - **A step is switched on in the pull request that stops the routes from writing the text it reads** (spec §9):
 *   anything written after a step has run would never be migrated. `ENABLED_UPGRADES` below is that switch.
 * - This module reads no database of its own (a step is handed its transaction), so a test of the server job can load
 *   it; `startup.ts`, which opens the transaction, loads only in the desktop app.
 */

export const UPGRADES = ['members_from_names', 'subjects_from_names', 'event_tasks_from_events', 'draft_fees_without_expenses'] as const;
export type UpgradeName = (typeof UPGRADES)[number];

/**
 * The steps that are switched on: the ones `startup.ts` runs behind its gate. **A step goes in this list only in the
 * pull request that stops the routes from writing the text it reads** (spec §9): what is written after a step has run
 * is never migrated.
 *
 * - `members_from_names` is on: no route writes a responsible, a collaborator, a diary's author or a validator as text
 *   any more, and the «persons» list is gone. Its words («Studio», «Titolare») and its one-name rule are the owner's
 *   (G-680, G-681).
 * - `subjects_from_names` is on: no route writes a practice's client, counterparty or counterparty's lawyer, nor a
 *   proceeding's judge, as text any more. They are parties (`service/parties.ts`), of subjects of the address book
 *   (`service/subjects.ts`).
 * - `event_tasks_from_events` is on: every door an event comes through gives it the task that is it (`events.ts`,
 *   `impegni.ts`), so only the events made before need the step, once.
 * - `draft_fees_without_expenses` is on: since the document's lines every route writes a draft's amount as its fee
 *   alone, so only the drafts written before need it (K6; Alfred, 14 December 2026).
 */
export const ENABLED_UPGRADES: readonly UpgradeName[] = ['members_from_names', 'subjects_from_names', 'event_tasks_from_events', 'draft_fees_without_expenses'];
export type { UpgradeContext, UpgradeCounts } from './common';
/** A step that ran, with what it counted. */
export type UpgradeRun = { name: UpgradeName; counts: UpgradeCounts };

type Step = (tx: WorkTx, context: UpgradeContext & { at: Date }) => Promise<UpgradeCounts>;

/** The steps in the order they run: members first, since nothing of a subject depends on it and the order is fixed. */
const STEPS: Record<UpgradeName, Step> = {
  members_from_names: membersFromNames,
  subjects_from_names: subjectsFromNames,
  event_tasks_from_events: eventTasksFromEvents,
  draft_fees_without_expenses: draftFeesWithoutExpenses,
};

/**
 * What a step reports: its name, and for each thing it counted a word of the code and a whole number. A step hands
 * back numbers only (`UpgradeCounts`), so nothing a row holds can enter this line.
 */
export function upgradeReport(name: UpgradeName, counts: UpgradeCounts): string {
  const numbers = Object.entries(counts).map(([what, n]) => `${what}=${Math.trunc(Number(n)) || 0}`);
  return `work upgrade ${name}: ${numbers.join(' ')}`;
}

const toStderr = (message: string): void => void process.stderr.write(`[lexcraft] ${message}\n`);

/** One line per step that ran, on stderr unless told otherwise. For the caller, after its transaction has committed. */
export function reportUpgrades(runs: readonly UpgradeRun[], write: (message: string) => void = toStderr): void {
  for (const run of runs) write(upgradeReport(run.name, run.counts));
}

/**
 * Runs the enabled steps that have not run on this file, in order, and records each. Returns the steps it ran with
 * their counts: none when nothing is enabled or everything has run, which costs one small read.
 */
export async function runUpgrades(tx: WorkTx, context: UpgradeContext, enabled: readonly UpgradeName[]): Promise<UpgradeRun[]> {
  if (enabled.length === 0) return [];
  const done = new Set((await tx.workUpgrade.findMany({ select: { name: true } })).map((row) => row.name));
  const ran: UpgradeRun[] = [];
  for (const name of UPGRADES) {
    if (!enabled.includes(name) || done.has(name)) continue;
    const at = new Date();
    const counts = await STEPS[name](tx, { ...context, at });
    await tx.workUpgrade.create({ data: { name, doneAt: at } });
    ran.push({ name, counts });
  }
  return ran;
}
