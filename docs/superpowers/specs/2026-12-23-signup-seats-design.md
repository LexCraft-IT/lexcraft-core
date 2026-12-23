# Limited seats, and «La fine della beta»

Date: 23 December 2026. Decision G-874. Status: **in construction; it ships with no limit set**. The owner, 23 December:
«Diamo un blocco tale che non si possano iscrivere nuovi utenti se il carico sulle macchine non li può reggere. Crea una
pagina di cortesia La fine della beta e chiedi di attendere per l'adeguamento dell'infrastruttura per il rilascio di
nuovi posti.»

The number of seats and the load limit are the owner's to approve, from the load test (§6). Until then both are empty,
and an empty limit closes nothing.

## 1. The rule

`POST /api/auth/register` answers **403 `signup_closed`** when either holds:

- **seats**: the seats taken have reached the seats an administrator set;
- **load**: the machine has been over the load limit for five minutes. It opens again by itself after ten minutes below
  the limit less 20 points. With no measurement (none yet, one older than two minutes, a system that has none) only the
  seats count.

One answer, one code, for both causes and for every address. The public status (`GET /api/auth/signup-status` →
`{ open }`) says no more: neither the cause nor a number.

Everything else is untouched: sign-in, confirming an address, a new confirmation link, the password's recovery, the
desktop app's connection, MCP. An administrator still creates accounts from the panel, over the limit too.

## 2. What takes a seat

Every confirmed account; every unconfirmed one for seven days from its sign-up; **and, for the same seven days, every
username held by a sign-up whose email already had an account** (`username_holds`). The last is what keeps the seats from telling who has an
account: with one seat left, someone could register another person's address and look whether sign-up had closed. Closed
would mean a new account, open an existing one, and the same seat would answer again and again. A hold weighs what the
new account would, for the same seven days.

The seat's term runs from the sign-up, not from the last link: an account nobody confirmed may live longer than its seat
(`auth/unverifiedSweep.ts` keeps it seven days from the last link), or asking for another link would prolong a new
account's seat and not a hold's, and tell them apart. If it is confirmed after its seat has gone, it takes one all the
same: the seats can be passed by those few.

## 3. No race

The count and the write it allows run in one transaction, under one advisory lock (`signup-seats`): two sign-ups at once
take their turn, and the second counts the first. The branch for an address that has an account goes through the same
lock and the same count.

The refusal comes twice. First at the door, before the limits on failed attempts: those are shared with sign-in, and
five refused sign-ups from an office must not stop its colleagues from signing in. Then under the lock, which decides.

## 4. Settings, panel, alerts

`signup_settings`, one row: `seats` and `load_limit` (percent of the processors, one-minute average), both nullable;
`alerted`, the last seats alert sent. `GET` and `PUT /api/admin/signup`, administrators only, never delegated.

The panel («Amministrazione», «Iscrizioni») shows the seats taken, how many still wait for a confirmation, the seats, the
load, whether sign-up is open and why not.

A check every 30 seconds measures the load and sends an ntfy message at 80% of the seats, when they are finished, and
when the load closes or reopens sign-up. The address and token are `ALERTS_NTFY_URL` and `ALERTS_NTFY_TOKEN`
(`infra/.env`); without them the alert is only a line in the log. A message holds counts, never a person.

## 5. The page

In «Registrati», in place of the form, titled «La fine della beta». No email is collected: a waiting list is a new
processing of personal data and needs the privacy notice and both owners (§7).

## 6. The load test

`tools/e2e/capacity/`. Results and assumptions: §6.1, written after the run.

## 7. Known limits

- **Seats can be filled by fake sign-ups, from one address too.** Ten an hour are allowed, so about 240 a day, and an
  unconfirmed account holds its seat for seven days. A hundred seats can go in half a day, and whoever goes on keeps them
  taken. The panel shows how many seats wait for a confirmation, the
  alert says it, and an administrator can raise the seats or delete the accounts. Not solved here: a shorter term
  would change the privacy notice. The owner is told before a number is set.
- The load is the whole machine's, so another service on it can close sign-up.
- The load's memory is the process's: a restart opens sign-up until five more minutes are over the limit.
- **A waiting list** («avvisami quando riaprite») is only a proposal: an address, one purpose, one message, deletion
  after it; it needs a line in the privacy notice and both owners' yes.
