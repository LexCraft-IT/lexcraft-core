# Limited seats, and «La fine della beta»

Date: 23 December 2026. Decision G-874. Status: **in construction; it ships with no limit set**. The owner, 23 December:
«Diamo un blocco tale che non si possano iscrivere nuovi utenti se il carico sulle macchine non li può reggere. Crea una
pagina di cortesia La fine della beta e chiedi di attendere per l'adeguamento dell'infrastruttura per il rilascio di
nuovi posti.»

The number of seats and the load limit are the owner's to approve, from the load test (§6). Until then both are empty,
and an empty limit closes nothing.

## 1. The rule

`POST /api/auth/register` answers **403 `signup_closed`** when any of these holds:

- **seats**: the seats taken have reached the seats an administrator set;
- **pending**: the sign-ups nobody confirmed hold a fifth of the seats, the most they may (§2);
- **load**: the machine has been over the load limit for five minutes. It opens again by itself after ten minutes below
  the limit less 20 points. With no measurement (none yet, one older than two minutes, a system that has none) only the
  seats count.

One answer, one code, for every cause and for every address. The public status (`GET /api/auth/signup-status` →
`{ open }`) says no more: neither the cause nor a number.

Everything else is untouched: sign-in, confirming an address, a new confirmation link, the password's recovery, the
desktop app's connection, MCP. An administrator still creates accounts from the panel, over the limit too.

## 2. What takes a seat

Every confirmed account; **for 24 hours from the sign-up, every unconfirmed one**, as long as its first link works; and,
for the same 24 hours, **every username held by a sign-up whose email already had an account** (`username_holds`). The
last is what keeps the seats from telling who has an account: with one seat left, someone could register another
person's address and look whether sign-up had closed. Closed would mean a new account, open an existing one, and the
same seat would answer again and again. So every accepted sign-up takes exactly one seat for exactly 24 hours, whatever
its address: one that meets an unconfirmed account restarts that account's 24 hours, and the name it leaves keeps the
earlier sign-up's seat to its own end. Asking for another link never prolongs a seat.

**The pending ones, accounts and names together, hold at most a fifth of the seats** (`PENDING_SHARE`). Past it sign-up
waits for a confirmation or for a term to end.

The account itself lives as before (`auth/unverifiedSweep.ts`: seven days from the last link). Confirmed after its 24
hours, it needs a free seat: without one the answer is a 403 `seats_full` that says so, and the link stays usable. The
load and the pending share do not count there.

**In a day**, one address may have 20 sign-ups accepted (`SIGNUPS_PER_ADDRESS_PER_DAY`), and an IPv6 /64, which one
subscriber holds whole, 40; past it a 429 `signup_daily_limit`. An office fits. A class signing up together from a
university's one address does not: raise the variable for that day, or create the accounts from the panel. The ten an
hour that every route that sends a mail already had stay.

## 3. No race

The count and the write it allows run in one transaction, under one advisory lock (`signup-seats`), which a confirmation takes too: two sign-ups at once
take their turn, and the second counts the first. The branch for an address that has an account goes through the same
lock and the same count.

The refusal comes twice. First at the door, before the limits on failed attempts: those are shared with sign-in, and
five refused sign-ups from an office must not stop its colleagues from signing in. Then under the lock, which decides.

## 4. Settings, panel, alerts

`signup_settings`, one row: `seats` and `load_limit` (percent of the processors, one-minute average), both nullable;
`alerted`, the last seats alert sent. `GET` and `PUT /api/admin/signup`, administrators only, never delegated.

The panel («Amministrazione», «Iscrizioni») shows the seats taken, how many still wait for a confirmation, the seats, the
load, how many seats wait for a confirmation out of how many may, whether sign-up is open and why not.

A check every 30 seconds measures the load and sends an ntfy message at 80% of the seats, when they are finished, when the pending ones reach their share, and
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

- **False sign-ups can still stop sign-up, never take the seats.** They no longer use up the seats: they hold a fifth at
  most, for a day. But at that fifth everyone waits: with 300 seats that is 60 pending, so three or four addresses that
  start again every day are enough. The alert says so at once. What would stop it is a cost for each sign-up (a proof of
  work computed by the browser, with no third party): proposed, not built. Whoever controls many mailboxes can confirm
  what they register, 20 a day from an address: only the panel's list of users shows it.
- **IPv6 past a /64.** Someone who holds a larger block has many /64. To settle before the site answers on IPv6.
- The load is the whole machine's, so another service on it can close sign-up.
- The load's memory is the process's: a restart opens sign-up until five more minutes are over the limit.
- **A waiting list** («avvisami quando riaprite») is only a proposal: an address, one purpose, one message, deletion
  after it; it needs a line in the privacy notice and both owners' yes.
