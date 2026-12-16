/**
 * The practices made on the web before 1.82.0 (T196, `src/pratica/legacyPractices.ts`), run by hand on the online
 * server, in this order:
 *
 *   npm run practices:legacy -- list                                  # how many people, how many practices
 *   npm run practices:legacy -- notify --delete-on YYYY-MM-DD         # prints one notice, sends nothing
 *   npm run practices:legacy -- notify --delete-on YYYY-MM-DD --send  # sends the notices (the owner approves first)
 *   npm run practices:legacy -- delete --notice-sent-on YYYY-MM-DD    # thirty days after the notices, not before
 *
 * The output carries counts and dates, never an address: it may end up in a terminal's scrollback or a log.
 */
import dotenv from 'dotenv';
import { prisma } from '../lib/prisma';
import { sendMail } from '../auth/mailer';
import { NOTICE_DAYS, deleteLegacyPractices, deletionDate, legacyPracticeOwners, legacyPracticesMail } from '../pratica/legacyPractices';

dotenv.config();

const DAY_MS = 24 * 60 * 60 * 1000;

function dateArg(args: string[], name: string): Date {
  const value = args[args.indexOf(name) + 1];
  if (!args.includes(name) || !/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) throw new Error(`${name} YYYY-MM-DD is required.`);
  return new Date(`${value}T00:00:00Z`);
}

async function main(args: string[]): Promise<void> {
  const [command] = args;
  if (command === 'list') {
    const owners = await legacyPracticeOwners();
    console.log(`${owners.length} people, ${owners.reduce((n, o) => n + o.practices, 0)} practices.`);
    return;
  }
  if (command === 'notify') {
    const deleteOn = dateArg(args, '--delete-on');
    if (deleteOn.getTime() < Date.now() + NOTICE_DAYS * DAY_MS - DAY_MS) {
      throw new Error(`--delete-on must be at least ${NOTICE_DAYS} days from today.`);
    }
    const owners = await legacyPracticeOwners();
    if (!args.includes('--send')) {
      console.log(`Would mail ${owners.length} people. The notice, for one practice:\n`);
      console.log(legacyPracticesMail('persona@example.test', 1, deleteOn).text);
      return;
    }
    let sent = 0;
    for (const owner of owners) {
      try {
        await sendMail(legacyPracticesMail(owner.email, owner.practices, deleteOn));
        sent += 1;
      } catch (error) {
        console.error(`A notice failed: ${error instanceof Error ? error.name : typeof error}`);
      }
    }
    console.log(`Sent ${sent} of ${owners.length} notices. Delete from ${deleteOn.toISOString().slice(0, 10)}.`);
    return;
  }
  if (command === 'delete') {
    const noticeSentOn = dateArg(args, '--notice-sent-on');
    const deleted = await deleteLegacyPractices(noticeSentOn);
    console.log(`Deleted ${deleted} practices (notices of ${noticeSentOn.toISOString().slice(0, 10)}, from ${deletionDate(noticeSentOn).toISOString().slice(0, 10)}).`);
    return;
  }
  throw new Error('Usage: list | notify --delete-on YYYY-MM-DD [--send] | delete --notice-sent-on YYYY-MM-DD');
}

main(process.argv.slice(2))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
