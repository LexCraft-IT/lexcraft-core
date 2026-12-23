#!/usr/bin/env node
// The desktop app's local server, built (`npm run build:local`), driven as the app's shell and its window would drive
// it (spec §6 and §8), on a temporary data folder with a key made for the run. The trial's flow, kept as the local CI
// job's smoke test: the port's checks, the shell's exchange, Work written and read, the trash, a restart that finds
// everything again, one process per data folder. Each check prints one line; any failure exits 1.
//   npm run local:flow
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = path.join(root, 'dist-local/main.cjs');
if (!existsSync(MAIN)) {
  console.error('[local-flow] dist-local/main.cjs is missing: run `npm run build:local` first');
  process.exit(1);
}

const work = mkdtempSync(path.join(tmpdir(), 'lexcraft-flow-'));
const dataDir = path.join(work, 'data');
const webDir = path.join(work, 'web');
const folderDir = path.join(work, 'cartella');
mkdirSync(webDir, { recursive: true });
writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>LexCraft</title>');
const keyHex = randomBytes(32).toString('hex');
const preferredPort = 20000 + Math.floor(Math.random() * 30000);
const running = new Set();

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'ok' : 'NOT OK'} ${passed + failed} - ${name}${ok || !detail ? '' : `: ${detail}`}`);
}

/** Starts the server as the shell does; resolves at READY, or with the exit and stderr if it ends first. */
function start(launchSecret) {
  const child = spawn(process.execPath, [MAIN], {
    cwd: work,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LEXCRAFT_DATA_DIR: dataDir, LEXCRAFT_FOLDER_DIR: folderDir, LEXCRAFT_WEB_DIR: webDir, LEXCRAFT_PORT: String(preferredPort) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  running.add(child);
  let out = '';
  let err = '';
  child.stderr.on('data', (chunk) => { err += chunk; });
  const exited = new Promise((resolve) => child.once('exit', (code) => { running.delete(child); resolve(code); }));
  child.stdin.write(`key=${keyHex} launch=${launchSecret}\n`);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ child, exited, ready: false, stderr: () => err, why: 'no READY within 60 s' }), 60_000);
    child.stdout.on('data', (chunk) => {
      out += chunk;
      const ready = /^LEXCRAFT_READY port=(\d+) ready_ms=(\d+)$/m.exec(out);
      if (ready) {
        clearTimeout(timer);
        resolve({ child, exited, ready: true, port: Number(ready[1]), readyMs: Number(ready[2]), stderr: () => err, stdout: () => out });
      }
    });
    void exited.then((code) => { clearTimeout(timer); resolve({ child, exited, ready: false, stderr: () => err, why: `exited ${code}` }); });
  });
}

/** Polls `read` until it answers something, or gives up. */
async function waitFor(read, timeoutMs) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > until) return null;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function stop(server) {
  const t0 = Date.now();
  server.child.stdin.end();
  const code = await server.exited;
  return { code, ms: Date.now() - t0 };
}

function call(port, { method = 'GET', path: target = '/', headers = {}, body } = {}) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const sent = { host: `127.0.0.1:${port}`, ...headers };
  if (payload !== undefined) Object.assign(sent, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, method, path: target, headers: sent, agent: false }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: response.statusCode, headers: response.headers, text, json });
      });
    });
    request.on('error', reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}

/** The shell's exchange; returns the Cookie header the window will send. */
async function openWindow(port, launchSecret) {
  const answer = await call(port, { method: 'POST', path: '/__lexcraft/session', headers: { authorization: `Bearer ${launchSecret}` } });
  const cookies = answer.json?.cookies ?? [];
  return { status: answer.status, count: cookies.length, cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') };
}

async function flow() {
  // 1. Start, READY.
  const launch1 = randomBytes(32).toString('base64url');
  const first = await start(launch1);
  check('the server answers READY on 127.0.0.1', first.ready, first.why ?? first.stderr());
  if (!first.ready) return;
  const port = first.port;

  // 2-5. The port's checks, before the window exists.
  check('no window cookie: 403', (await call(port, { path: '/api/health' })).status === 403);
  check('another Host: 421', (await call(port, { path: '/api/health', headers: { host: `localhost:${port}` } })).status === 421);
  check('a foreign Origin: 403', (await call(port, { path: '/api/health', headers: { origin: 'http://evil.example' } })).status === 403);
  check('the launch secret in a URL: 403', (await call(port, { path: `/__lexcraft/session?k=${launch1}` })).status === 403);

  // 6-7. The shell's exchange, then the window's session is the local profile.
  const window1 = await openWindow(port, launch1);
  check("the shell's exchange gives the window its two cookies", window1.status === 200 && window1.count === 2, `status ${window1.status}`);
  const me = await call(port, { path: '/api/auth/me', headers: { cookie: window1.cookie } });
  check('the window is the local profile', me.status === 200 && me.json?.username === 'profilo-locale', `status ${me.status}`);

  // 8-11. Work, as the web writes it (its header on every write).
  const web = { cookie: window1.cookie, 'x-visualex-client': 'web', origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' };
  const dossier = await call(port, { method: 'POST', path: '/api/dossiers', headers: web, body: { name: 'Pratica Kowalczyk' } });
  check('a practice is created', dossier.status === 201, `status ${dossier.status}`);
  const dossierId = dossier.json?.id;
  const entry = await call(port, { method: 'POST', path: `/api/dossiers/${dossierId}/items`, headers: web, body: { itemType: 'note', title: 'Appunto', content: 'Termine per la memoria: 20 giorni.' } });
  check('an entry is added to it', entry.status === 201, `status ${entry.status}`);
  const note = await call(port, { method: 'POST', path: `/api/dossiers/${dossierId}/notes`, headers: web, body: { text: 'Sentire il cliente lunedì.' } });
  check('a note is added to it', note.status === 201, `status ${note.status}`);
  const highlight = await call(port, {
    method: 'POST',
    path: '/api/highlights',
    headers: web,
    body: { normaKey: 'codice-civile--262--1942-03-16--1453::art::1453', text: 'risoluzione', color: 'yellow', startOffset: 10, endOffset: 21 },
  });
  check('a highlight is made', highlight.status === 201, `status ${highlight.status}`);

  // 12-13. The trash: an entry goes, and comes back.
  const trashed = await call(port, { method: 'POST', path: `/api/dossiers/${dossierId}/trash-items`, headers: web, body: { itemIds: [entry.json?.id] } });
  const trashId = trashed.json?.trashId;
  const afterTrash = await call(port, { path: `/api/dossiers/${dossierId}`, headers: { cookie: window1.cookie } });
  const titles = (answer) => (answer.json?.items ?? []).map((item) => item.title);
  check('an entry goes to the trash', trashed.status === 200 && Boolean(trashId) && !titles(afterTrash).includes('Appunto'), `status ${trashed.status}`);
  const restored = await call(port, { method: 'POST', path: `/api/trash/${trashId}/restore`, headers: web, body: {} });
  const afterRestore = await call(port, { path: `/api/dossiers/${dossierId}`, headers: { cookie: window1.cookie } });
  check('it comes back from the trash', restored.status === 200 && titles(afterRestore).includes('Appunto'), `status ${restored.status}`);

  // Work in three levels, in the bundle: the router is mounted, the classes travel inside it, the engine computes a term.
  const workStatus = await call(port, { path: '/api/work/status', headers: { cookie: window1.cookie } });
  check('Work answers in the app: /api/work/status', workStatus.status === 200 && workStatus.json?.register?.kind === 'main', `status ${workStatus.status}`);
  // The one-time steps (spec 2026-12-03 §4) ran behind the gate, started by the answer to the shell's exchange: the
  // firm and the user's own member are there before the first request reaches Work, and the address book is empty.
  const stepLines = (text) => [...text.matchAll(/^\[lexcraft\] (work upgrade [^\r\n]*)\r?$/gm)].map((m) => m[1]);
  const org = await call(port, { path: '/api/work/org', headers: { cookie: window1.cookie } });
  const members = await call(port, { path: '/api/work/members', headers: { cookie: window1.cookie } });
  const member = members.json?.members?.[0];
  check(
    'a new file has its firm «Studio» and the user as its one member, «Titolare»',
    org.status === 200 && org.json?.name === 'Studio' && org.json?.selfUnclaimed === false
      && members.status === 200 && members.json?.members?.length === 1 && member?.name === 'Titolare' && member?.role === 'owner' && member?.isSelf === true && org.json?.self === member?.id,
    `org ${org.status} ${org.json?.name}, members ${members.status} ${members.json?.members?.length} ${member?.name}`,
  );
  const workClasses = await call(port, { path: '/api/work/classes', headers: { cookie: window1.cookie } });
  check(
    'the classes of the Work fields are in the bundle',
    workClasses.status === 200 && (workClasses.json?.classes ?? []).some((c) => c.model === 'WorkEvent' && c.field === 'date' && c.mirror === 'confirm'),
    `status ${workClasses.status}`,
  );
  const workPractice = await call(port, { method: 'POST', path: '/api/work/practices', headers: web, body: {} });
  // The practice's client is a subject of the address book, and a party of the practice (spec 2026-12-03 §2).
  const subject = await call(port, { method: 'POST', path: '/api/work/subjects', headers: web, body: { kind: 'person', name: 'Mario Kowalczyk' } });
  const party = await call(port, { method: 'POST', path: `/api/work/practices/${workPractice.json?.code}/parties`, headers: web, body: { subjectId: subject.json?.id, role: 'client' } });
  const withClient = await call(port, { path: `/api/work/practices/${workPractice.json?.code}`, headers: { cookie: window1.cookie } });
  check(
    'a subject is written in the address book and is the practice\'s client',
    subject.status === 201 && party.status === 201 && party.json?.side === 'ours' && withClient.json?.parties?.client === 'Mario Kowalczyk',
    `subject ${subject.status}, party ${party.status}, practice ${withClient.status} ${JSON.stringify(withClient.json?.parties)}`,
  );
  const workProceeding = await call(port, { method: 'POST', path: '/api/work/proceedings', headers: web, body: { practice: workPractice.json?.code, summerSuspension: 'yes' } });
  const hearing = await call(port, { method: 'POST', path: '/api/work/events', headers: web, body: { proceeding: workProceeding.json?.code, type: 'hearing', title: 'Prima udienza', date: '2027-03-10' } });
  const term = await call(port, { method: 'POST', path: '/api/work/events', headers: web, body: { proceeding: workProceeding.json?.code, type: 'deadline', title: 'Costituzione', origin: hearing.json?.code, rule: 'COST-CONV-70' } });
  check('a term is computed from a hearing by a catalogue rule', term.status === 201 && term.json?.computedDate === '2026-12-30', `status ${term.status}, ${term.json?.computedDate}`);

  // The practice folder (spec §8, LEXCRAFT_FOLDER_DIR): the job is in the bundle, writes the folder after the write above, and
  // the routes say so. A rewrite takes no path.
  const written = () => existsSync(path.join(folderDir, 'Pratiche')) && readdirSync(path.join(folderDir, 'Pratiche')).some((name) => existsSync(path.join(folderDir, 'Pratiche', name, 'Eventi', 'E-0002.md')));
  for (let tries = 0; tries < 60 && !written(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 250));
  const folder = await call(port, { path: '/api/work/folder', headers: { cookie: window1.cookie } });
  const rewritten = await call(port, { method: 'POST', path: '/api/work/folder/rewrite', headers: web, body: { path: path.join(work, 'altrove') } });
  const practiceFolders = existsSync(path.join(folderDir, 'Pratiche')) ? readdirSync(path.join(folderDir, 'Pratiche')) : [];
  check(
    'the practice folder is written: guides, schemas, the practice and its event',
    folder.status === 200 && folder.json?.enabled === true && existsSync(path.join(folderDir, 'AGENTS.md')) && existsSync(path.join(folderDir, '_lexcraft/schema/evento.json')) && practiceFolders.length === 1 && existsSync(path.join(folderDir, 'Pratiche', practiceFolders[0], 'Eventi', 'E-0002.md')),
    `status ${folder.status}, ${JSON.stringify(folder.json)}`,
  );
  check('a rewrite writes nothing new and takes no path', rewritten.status === 200 && rewritten.json?.lastReport?.written === 0 && !existsSync(path.join(work, 'altrove')), `status ${rewritten.status}`);

  // The alert job's line for the shell (spec §6.3, the contract in src/local/main.ts): a deadline due today, written by the
  // web, is told at once, in counts, with no name of the client or of the event.
  const rome = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
  await call(port, { method: 'POST', path: '/api/work/events', headers: web, body: { proceeding: workProceeding.json?.code, type: 'deadline', title: 'Memoria riservata Wojtkiewicz', date: rome } });
  const notices = () => [...first.stdout().matchAll(/^LEXCRAFT_NOTIFY count=(\d+) text=([A-Za-z0-9+/]+={0,2})$/gm)].map((m) => ({ count: Number(m[1]), text: Buffer.from(m[2], 'base64').toString('utf8') }));
  const romeHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  if (romeHour < 7) {
    // The night is quiet: between 00:00 and 07:00 in Rome the sidecar tells nothing, whatever is due.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    check('at night (before 07:00 in Rome) the sidecar writes no LEXCRAFT_NOTIFY line', notices().length === 0, JSON.stringify(notices()));
  } else {
    const notice = await waitFor(() => notices().find((line) => /\bscadenz[ae] oggi\b/.test(line.text)), 10_000);
    check('a deadline due today makes the sidecar write a LEXCRAFT_NOTIFY line', Boolean(notice) && notice.count >= 1, `got: ${JSON.stringify(notices())}`);
    // Whole words with their capitals, and surnames that no Italian word holds: «nei prossimi giorni», said when a date
    // above is less than a week away, holds «rossi».
    check('no notification text names a client or an event', notices().length > 0 && notices().every((line) => !/\b(?:Kowalczyk|Wojtkiewicz|Memoria|Pratica|Prima udienza|Costituzione)\b/.test(line.text)), JSON.stringify(notices()));
  }

  // The export through the shell's pick channel (spec §5.8, §5.10; the contract in src/local/main.ts): the sidecar writes a
  // LEXCRAFT_PICK line, the shell answers on stdin, the file lands where the shell said, and the page never names a path.
  const picks = () => [...first.stdout().matchAll(/^LEXCRAFT_PICK id=([0-9a-f-]{36}) mode=(?:save|open) name=([A-Za-z0-9+/]+={0,2}) ext=xlsx$/gm)];
  const exportFile = path.join(work, 'esportazione.xlsx');
  const exporting = call(port, { method: 'POST', path: '/api/work/excel/export', headers: web, body: {} });
  const asked = await waitFor(() => picks()[0], 10_000);
  const askedName = asked ? Buffer.from(asked[2], 'base64').toString('utf8') : '';
  check('the export asks the shell for a file with a LEXCRAFT_PICK line that names no client', /^LexCraft-registro-\d{4}-\d{2}-\d{2}\.xlsx$/.test(askedName), `got: ${first.stdout().slice(-300)}`);
  if (asked) first.child.stdin.write(`pick id=${asked[1]} path=${Buffer.from(exportFile, 'utf8').toString('base64')}\n`);
  const exported = await exporting;
  check(
    "the shell's answer on stdin writes the file it chose, and the page gets its name only",
    exported.status === 200 && exported.json?.written === true && exported.json?.name === 'esportazione.xlsx' && existsSync(exportFile) && readFileSync(exportFile).subarray(0, 2).toString() === 'PK',
    `status ${exported.status}, ${exported.text.slice(0, 200)}`,
  );
  const refusedPath = await call(port, { method: 'POST', path: '/api/work/excel/export', headers: web, body: { path: path.join(work, 'dalla-pagina.xlsx') } });
  check('a path in the body is refused: 400, nothing asked, nothing written', refusedPath.status === 400 && picks().length === 1 && !existsSync(path.join(work, 'dalla-pagina.xlsx')), `status ${refusedPath.status}`);
  const cancelling = call(port, { method: 'POST', path: '/api/work/excel/export', headers: web, body: {} });
  const askedAgain = await waitFor(() => picks()[1], 10_000);
  if (askedAgain) first.child.stdin.write(`pick id=${askedAgain[1]} cancel\n`);
  const cancelled = await cancelling;
  check('a cancel from the shell ends the export with a 409', cancelled.status === 409 && cancelled.json?.detail === 'Esportazione annullata.', `status ${cancelled.status}, ${cancelled.text.slice(0, 200)}`);

  // The import of that same file, through the same channel with mode=open: the preview finds nothing to change, nothing is
  // written, and a file of no bytes is refused as not available.
  const importing = call(port, { method: 'POST', path: '/api/work/excel/import/preview', headers: web, body: {} });
  const opened = await waitFor(() => picks()[2], 10_000);
  const openLine = opened ? first.stdout().split('\n').find((line) => line.startsWith(`LEXCRAFT_PICK id=${opened[1]} `)) : '';
  check('the import asks the shell for an existing file with mode=open', Boolean(opened) && / mode=open /.test(openLine ?? '') && !/Kowalczyk|Wojtkiewicz/.test(openLine ?? ''), `got: ${openLine}`);
  if (opened) first.child.stdin.write(`pick id=${opened[1]} path=${Buffer.from(exportFile, 'utf8').toString('base64')}\n`);
  const previewed = await importing;
  check(
    "the preview of the export finds nothing to create, update or skip, and holds a plan the page can apply",
    previewed.status === 200 && previewed.json?.canApply === true && previewed.json?.totals?.create === 0 && previewed.json?.totals?.update === 0 && previewed.json?.totals?.invalid === 0 && previewed.json?.totals?.conflict === 0 && previewed.json?.totals?.unchanged > 0,
    `status ${previewed.status}, ${previewed.text.slice(0, 300)}`,
  );
  const appliedImport = await call(port, { method: 'POST', path: `/api/work/excel/import/${previewed.json?.previewId}/apply`, headers: web, body: {} });
  check('the import is applied, and changes nothing', appliedImport.status === 200 && appliedImport.json?.applied === true && appliedImport.json?.created === 0 && appliedImport.json?.updated === 0, `status ${appliedImport.status}, ${appliedImport.text.slice(0, 200)}`);
  const emptyFile = path.join(work, 'vuoto.xlsx');
  writeFileSync(emptyFile, '');
  const emptyImport = call(port, { method: 'POST', path: '/api/work/excel/import/preview', headers: web, body: {} });
  const emptyAsked = await waitFor(() => picks()[3], 10_000);
  if (emptyAsked) first.child.stdin.write(`pick id=${emptyAsked[1]} path=${Buffer.from(emptyFile, 'utf8').toString('base64')}\n`);
  const emptied = await emptyImport;
  check('a file of no bytes is refused as not available, never read as an empty workbook', emptied.status === 409 && /non è disponibile/.test(emptied.json?.detail ?? ''), `status ${emptied.status}, ${emptied.text.slice(0, 200)}`);

  // 14-15. What M1 does not do says so.
  const source = await call(port, { method: 'POST', path: '/fetch_article_text', headers: web, body: { act_type: 'codice civile', article: '1453' } });
  check('a source needs the network: 503', source.status === 503 && source.json?.detail === 'Per questo testo serve la rete.', `status ${source.status}`);
  const forum = await call(port, { path: '/api/forum/communities', headers: { cookie: window1.cookie } });
  check('an online section: 503', forum.status === 503, `status ${forum.status}`);

  // 16. One process per data folder.
  const second = await start(randomBytes(32).toString('base64url'));
  check('a second process on the data folder is refused', !second.ready && /another LexCraft process/.test(second.stderr()), second.ready ? 'it started' : second.stderr());
  if (second.ready) await stop(second);

  // 17. The shell closes: the server stops by itself.
  const stopped = await stop(first);
  check('closing stdin stops the server within 3 s', stopped.code === 0 && stopped.ms < 3000, `exit ${stopped.code} after ${stopped.ms} ms`);
  const said = stepLines(first.stderr());
  check(
    'the four one-time steps said what they did once, in numbers',
    said.length === 4 && /^work upgrade members_from_names: organisations=1 members=1( [A-Za-z]+=\d+)*$/.test(said[0]) && /^work upgrade subjects_from_names: subjects=0( [A-Za-z]+=\d+)*$/.test(said[1])
      && /^work upgrade event_tasks_from_events: events=0( [A-Za-z]+=\d+)*$/.test(said[2])
      && /^work upgrade draft_fees_without_expenses: drafts=0( [A-Za-z]+=\d+)*$/.test(said[3]),
    JSON.stringify(said),
  );

  // 18-19. A new launch finds everything; the old window's cookies open nothing.
  const launch2 = randomBytes(32).toString('base64url');
  const again = await start(launch2);
  if (!again.ready) {
    check('a restart answers READY', false, again.why ?? again.stderr());
    return;
  }
  check("the earlier launch's cookies open nothing", (await call(again.port, { path: '/api/auth/me', headers: { cookie: window1.cookie } })).status === 403);
  const window2 = await openWindow(again.port, launch2);
  const kept = await call(again.port, { path: `/api/dossiers/${dossierId}`, headers: { cookie: window2.cookie } });
  const marks = await call(again.port, { path: `/api/highlights?normaKey=${encodeURIComponent('codice-civile--262--1942-03-16--1453::art::1453')}`, headers: { cookie: window2.cookie } });
  const keptText = JSON.stringify(kept.json ?? '');
  const found = {
    entry: titles(kept).includes('Appunto'),
    note: keptText.includes('Sentire il cliente lunedì.'),
    highlight: JSON.stringify(marks.json ?? '').includes('risoluzione'),
  };
  check(
    'after a restart the practice, its entry, its note and the highlight are there',
    kept.status === 200 && marks.status === 200 && found.entry && found.note && found.highlight,
    `status ${kept.status}, highlights ${marks.status}, ${JSON.stringify(found)}`,
  );
  const membersAgain = await call(again.port, { path: '/api/work/members', headers: { cookie: window2.cookie } });
  await stop(again);
  check(
    'a second launch runs no step: the same member, and not a line',
    membersAgain.status === 200 && membersAgain.json?.members?.length === 1 && membersAgain.json.members[0].id === member?.id && stepLines(again.stderr()).length === 0,
    `members ${membersAgain.status} ${membersAgain.json?.members?.length}, ${JSON.stringify(stepLines(again.stderr()))}`,
  );
}

try {
  await flow();
} catch (error) {
  check('the flow ran to its end', false, error instanceof Error ? error.message : String(error));
} finally {
  for (const child of running) child.kill();
  // Retried: on Windows a file a process has just let go can still be busy for a moment.
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`${passed} / ${passed + failed} checks passed`);
process.exit(failed === 0 ? 0 : 1);
