# Limited seats, and «La fine della beta»

Date: 23 December 2026. Decision G-874. Status: **in construction; it ships with no limit set**. The owner, 23 December:
«Diamo un blocco tale che non si possano iscrivere nuovi utenti se il carico sulle macchine non li può reggere. Crea una
pagina di cortesia La fine della beta e chiedi di attendere per l'adeguamento dell'infrastruttura per il rilascio di
nuovi posti.»

The number of seats and the load limit are the owner's to approve, from the load test (§6). Until then both are empty,
and an empty limit closes nothing.

## 1. The rule

`POST /api/auth/register` answers **403 `signup_closed`** when any of these holds:

- **seats**: the confirmed accounts have reached the seats an administrator set;
- **load**: the machine has been over the load limit for five minutes. It opens again by itself after ten minutes below
  the limit less 20 points. With no measurement (none yet, one older than two minutes, a system that has none) only the
  seats count.

One answer, one code, for both causes and for every address. The public status (`GET /api/auth/signup-status` →
`{ open, few }`) says no more: neither the cause nor a number; `few` when a tenth of the seats, or five, are left.

Everything else is untouched: sign-in, the password's recovery, the desktop app's connection, MCP. An administrator still creates accounts from the panel, over the limit too.

## 2. The seat comes with the confirmation

Only a confirmed account takes a seat. A sign-up takes none, so false ones hold nothing, and the number of seats left
moves only when someone who owns a mailbox confirms it: it tells nobody whether an address has an account.

The confirmation counts and writes in one transaction, under one advisory lock (`withSeat`): the seats are never passed.
Without a seat it answers 403 `seats_full`, says so, and leaves the link usable. The price: with few seats left someone
may sign up, get the mail and find none. So when few are left the form says it first: «Il posto si prenota quando
confermi l'indirizzo». The load does not stop a confirmation.

With no seat left nothing is mailed: the sign-up is refused, and so is asking for another link, for every address.

The refusal comes at the door, before the limits on failed attempts: those are shared with sign-in, and five refused
sign-ups from an office must not stop its colleagues from signing in.

**In a day**, one address may have 20 sign-ups accepted (`SIGNUPS_PER_ADDRESS_PER_DAY`), and an IPv6 /64, which one
subscriber holds whole, 40; past it a 429 `signup_daily_limit`. An office fits. A class signing up together from a
university's one address does not: raise the variable for that day, or create the accounts from the panel. The ten an
hour that every route that sends a mail already had stay.

## 3. The mails are a limit too

Every sign-up sends a mail, through Resend. Its public documentation («Account quotas and limits», «Rate limit», read on
23 December 2026): the free plan sends 100 mails a day and 3,000 a month, every mail of the account together, received
ones included, the day turning at midnight UTC; a paid plan has no daily limit. Past it the API answers 429
`daily_quota_exceeded` or `monthly_quota_exceeded` and the mail is lost. It also takes ten requests a second.

Before, a mail refused was a line in the log, and the person waited for it. Now (`auth/mailQuota.ts`, `MAILS_PER_DAY`,
100 by default, 0 for a plan without a daily limit):

- sign-ups have 70% of the day, other links 10%, forgotten passwords 20%, so false sign-ups cannot stop the last;
- a sign-up takes its mail before it is written. With none left, or once the provider has refused, it is refused with a
  503 `mail_quota` that says to come back later, tomorrow at most, and nothing is written. One is taken for every address, with an
  account or not, so the count tells nothing;
- another link or a reset past its share is dropped and logged, with the answer of every day: a different one would tell
  who has an account. For the same reason only a sign-up refused by the provider stops the mails, for an hour;
- one account may ask for five resets a day, on a plan with a daily limit;
- over ten a second a mail is asked again, up to four times.

The first sign-up to meet a refusal nobody foresaw (mails sent by something else on the same account) is accepted and
gets no mail; signing up again the next day sends it.

## 4. Settings, panel, alerts

`signup_settings`, one row: `seats` and `load_limit` (percent of the processors, one-minute average), both nullable;
`alerted`, the last seats alert sent. `GET` and `PUT /api/admin/signup`, administrators only, never delegated.

The panel («Amministrazione», «Iscrizioni») shows the seats taken, how many still wait for a confirmation, the seats, the
load, the mails of the day, whether sign-up is open and why not.

A check every 30 seconds measures the load and sends an ntfy message at 80% of the seats, when they are finished, when half of the day's mails have gone, when the sign-ups' or the passwords' are finished, and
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

- **False sign-ups hold no seat, but each costs a mail.** On a plan with a daily limit they can end the day's sign-ups;
  without one they cannot. The alert says it.
- **Who owns many mailboxes can confirm what they register**, within the day's limits. The panel's list of users shows it;
  a deactivated account keeps its seat, a deleted one gives it back.
- **IPv6**: the wider count is to be looked at again before the site answers on IPv6.
- The load is the whole machine's, so another service on it can close sign-up.
- The load's memory is the process's: a restart opens sign-up until five more minutes are over the limit.
- **A waiting list** («avvisami quando riaprite») is only a proposal: an address, one purpose, one message, deletion
  after it; it needs a line in the privacy notice and both owners' yes.
