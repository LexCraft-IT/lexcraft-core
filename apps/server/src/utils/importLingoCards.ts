/**
 * Publishes a file of Learn's cards written with AI (`lingo/importCards.ts`; docs/server/learn-cards.md).
 *
 *   npx tsx src/utils/importLingoCards.ts <file.json> --author <username> [--sign-as <name>] [--moderator <username>]
 *     [--no-personal-data] [--apply]
 *
 * In the server's container: `node dist/utils/importLingoCards.js …`. Without `--apply` it checks everything, sources
 * included, and writes nothing.
 */
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { prisma } from '../lib/prisma';
import { importLingoCards } from '../lingo/importCards';

const USAGE = 'Usage: importLingoCards <file.json> --author <username> [--sign-as <name>] [--moderator <username>] [--no-personal-data] [--apply]';

/** The command line, returning the exit code: 0 done (or a clean dry run), 1 refused and nothing written, 2 not started. */
export async function runImportCardsCli(argv: string[]): Promise<number> {
  let args;
  let input: unknown;
  try {
    args = parseArgs({
      args: argv.slice(2),
      allowPositionals: true,
      options: { author: { type: 'string' }, 'sign-as': { type: 'string' }, moderator: { type: 'string' }, 'no-personal-data': { type: 'boolean' }, apply: { type: 'boolean' } },
    });
    if (args.positionals.length !== 1 || !args.values.author) throw new Error('a file and --author are required');
    input = JSON.parse(await readFile(args.positionals[0], 'utf8'));
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const { author, moderator, apply = false } = args.values;
  const report = await importLingoCards(input, { author: author!, moderator, signAs: args.values['sign-as'], noPersonalData: args.values['no-personal-data'] ?? false, apply });
  for (const d of report.decisions) console.log(`  ${d.key}: «${d.cited}» → ${d.label}`);
  for (const old of report.hidden) console.log(`  ${old.key} replaces ${old.id}: «${old.domanda}»`);
  for (const problem of report.problems) console.error(`  ${problem}`);
  if (report.problems.length > 0) {
    console.error(`\nRefused: ${report.problems.length} problems over ${report.total} cards. Nothing was written.`);
    return 1;
  }
  console.log(
    `${report.applied ? 'Published' : 'Dry run (nothing written; add --apply)'}: ${report.total} cards, ` +
      `${report.created.length} new, ${report.present.length} already there, ${report.hidden.length} old ones hidden.`,
  );
  return 0;
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  runImportCardsCli(process.argv)
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error('Import failed; run it again, a card already in is not repeated:', error instanceof Error ? error.message : error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
