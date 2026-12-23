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

`tools/e2e/capacity/run.py`: a stack to throw away, the sources faked with their measured times behind the real queues,
a stand-in for citex as slow as on the host. An active person does something every 15 seconds: half the time reads an
article (four in ten of them not in the cache), else searches, keeps a dossier, writes a note, opens the Forum or Learn.

### 6.1 Results (23 December 2026, one run of 60 seconds a step, on an Apple M4 busy with other work)

| Active at once | Server | Python API | Postgres | Article in the cache, p50 / p95 | Article to fetch, p50 / p95 | Asked of Normattiva a minute |
| --- | --- | --- | --- | --- | --- | --- |
| 50 | 9% | 8% | 7% | 0.02 / 0.09 s | 0.6 / 1.0 s | 46 |
| 200 | 16% | 21% | 13% | 0.01 / 0.06 s | 10.8 / 16.2 s | 115 |
| 600 | 28% | 38% | 26% | 0.04 / 1.2 s | 19.5 / 44.6 s | 116 |

Processor time in percent of one M4 core. No request failed.

1. **citex goes first**, and harmlessly: at 50 it is already busy all the time (about 25 texts a minute) and falls
   behind. The page keeps its own links meanwhile.
2. **Then the queue toward the source**: Normattiva is asked at most twice a second, whatever the machine. **More
   machines do not move this limit**; what moves it is the cache (the nightly preparation).
3. **The processor comes far later**: with the host's core taken as four times slower, the Python API's one process would
   fill at about 400 active people, the server's at about 500.

**The number: about 60 active at once.** The queue fills at about 130 when an article costs one request, as here; the
structure of the article can cost a second one, which halves it. **Seats, a prudent estimate: 300**, if one in five is
active at the busiest moment (a launch day); at one in ten it would be 600. **Load limit: 85%.** citex alone keeps the
host near 50% when busy, and sign-up reopens at 65%.

Assumed, not measured: the host's speed (from a benchmark on another Intel machine and the two clocks), the share of
people active at once, how often people read an article nobody has read that day. Not in the test: the search of
decisions (its sources have slow queues of their own), the PDF export, MERL-T, the ingress and the home line toward the
public server. The latencies are the busy M4's.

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
