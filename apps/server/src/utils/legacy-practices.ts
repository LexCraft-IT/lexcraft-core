/**
 * The practices made on the web before 1.82.0 (T196, `src/pratica/legacyPractices.ts`), run by hand on the online
 * server, inside the server's container (the image holds the compiled `dist`; and only there does `PRATICA_FILES_DIR`
 * name the files' store, so that the files on disk go too):
 *
 *   node dist/utils/legacy-practices.js list                                   # how many people, how many practices
 *   node dist/utils/legacy-practices.js notify --delete-on YYYY-MM-DD          # prints one notice, sends nothing
 *   node dist/utils/legacy-practices.js notify --delete-on YYYY-MM-DD --send   # sends them (the owner approves first)
 *   node dist/utils/legacy-practices.js notify --delete-on YYYY-MM-DD --send --only <userId,…>   # again, to these
 *   node dist/utils/legacy-practices.js delete --delete-on YYYY-MM-DD [--skip <userId,…>]
 *
 * `--delete-on` is the day the notice promises, at least thirty days after it is sent; `delete` refuses before that
 * day. A notice that fails is named by the account's id: send it again with `--only`, or keep that person's
 * practices with `--skip`. The output carries counts, dates and ids, never an address. In development
 * `npm run practices:legacy -- …` runs the same from the sources.
 */
import dotenv from 'dotenv';
import { prisma } from '../lib/prisma';
import { sendMail } from '../auth/mailer';
import { NOTICE_DAYS, dayStart, deleteLegacyPractices, legacyPracticeOwners, legacyPracticesMail } from '../pratica/legacyPractices';

dotenv.config();

const DAY_MS = 24 * 60 * 60 * 1000;

function value(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

function dayArg(args: string[], name: string): Date {
  const day = value(args, name);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) throw new Error(`${name} YYYY-MM-DD is required.`);
  return dayStart(day!);
}

function idsArg(args: string[], name: string): string[] {
  const list = value(args, name);
  if (list === undefined) return [];
  const ids = list.split(',').map((id) => id.trim()).filter(Boolean);
  if (ids.length === 0) throw new Error(`${name} needs one or more account ids, separated by commas.`);
  return ids;
}

async function main(args: string[]): Promise<void> {
  const [command] = args;
  if (command === 'list') {
    const owners = await legacyPracticeOwners();
    console.log(`${owners.length} people, ${owners.reduce((n, o) => n + o.practices, 0)} practices.`);
    return;
  }
  if (command === 'notify') {
    const deleteOn = dayArg(args, '--delete-on');
    if (deleteOn.getTime() < Date.now() + NOTICE_DAYS * DAY_MS - DAY_MS) {
      throw new Error(`--delete-on must be at least ${NOTICE_DAYS} days from today.`);
    }
    const only = new Set(idsArg(args, '--only'));
    const owners = (await legacyPracticeOwners()).filter((owner) => only.size === 0 || only.has(owner.userId));
    if (!args.includes('--send')) {
      console.log(`Would mail ${owners.length} people. The notice, for one practice:\n`);
      console.log(legacyPracticesMail('persona@example.test', 1, deleteOn).text);
      return;
    }
    // Without the key the mailer writes the mail to the log and answers as if it went.
    if (!(process.env.RESEND_API_KEY ?? '').trim()) throw new Error('RESEND_API_KEY is not set: no notice can go.');
    const failed: string[] = [];
    for (const owner of owners) {
      try {
        await sendMail(legacyPracticesMail(owner.email, owner.practices, deleteOn));
      } catch (error) {
        failed.push(owner.userId);
        console.error(`A notice failed (${error instanceof Error ? error.name : typeof error}).`);
      }
    }
    console.log(`Sent ${owners.length - failed.length} of ${owners.length} notices. Delete on ${value(args, '--delete-on')}.`);
    if (failed.length > 0) console.log(`Not sent, by account id: ${failed.join(',')}`);
    return;
  }
  if (command === 'delete') {
    const deleteOn = dayArg(args, '--delete-on');
    const skip = idsArg(args, '--skip');
    const deleted = await deleteLegacyPractices(deleteOn, { skipUserIds: skip });
    console.log(`Deleted ${deleted} practices${skip.length > 0 ? `, kept those of ${skip.length} people` : ''}.`);
    return;
  }
  throw new Error('Usage: list | notify --delete-on YYYY-MM-DD [--send] [--only ids] | delete --delete-on YYYY-MM-DD [--skip ids]');
}

main(process.argv.slice(2))
  .catch((error: unknown) => {
    // Our own refusals say what to do; any other error is named by its kind: a database error may quote the rows.
    console.error(error instanceof Error ? (error.name === "Error" ? error.message : error.name) : typeof error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    // The rate limiter's Redis client, opened by the mailer's imports, would keep the process alive: the command ends here.
    process.exit();
  });
