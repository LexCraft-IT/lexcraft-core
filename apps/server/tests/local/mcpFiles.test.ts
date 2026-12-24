import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import type { RequestHandler } from 'express';
import { CONNECTION_PATH, FILES_PATH, hashToken, mcpListener, type McpClient, type McpConnectionRow, type McpEventInput, type McpStore } from '../../src/local/mcp';
import { askedPath, inspectFile, readConfirmed, type FileRules } from '../../src/local/mcpFilePath';
import { FILE_PAUSE_MS, FILE_REQUEST_MS, McpFileRequests, type FileTarget } from '../../src/local/mcpFiles';

/**
 * A file of the computer an AI application asks for (G-726, spec
 * docs/superpowers/specs/2026-12-08-desktop-local-mcp-design.md §6.1), seen as an attack: the path was dictated to the
 * model by a counterparty's document. Invented names only; what Work does of the file is tests/local/mcpLocal.test.ts.
 */

const made: string[] = [];
/** A home of the test's own. Not in Windows' temporary folder, which is under AppData, refused as it should be. */
function newHome(): string {
  const dir = fs.mkdtempSync(path.join(process.platform === 'win32' ? process.cwd() : tmpdir(), 'mcp-files-'));
  made.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const platform = process.platform === 'win32' || process.platform === 'darwin' ? process.platform : 'linux';
const rulesOf = (home: string, extra: Partial<FileRules> = {}): FileRules => ({ platform, home, appFolders: [], maxBytes: 1000, ...extra });

describe('the path an application asks for, judged on its text alone', () => {
  const mac = rulesOf('/Users/rossi', { platform: 'darwin' });
  const windows = rulesOf('C:\\Users\\rossi', { platform: 'win32' });

  it('lets through the places where the user keeps documents', () => {
    for (const file of [
      '/Users/rossi/Documents/atto.pdf', '/users/ROSSI/Desktop/Memoria è.docx', '/Volumes/Archivio/atto.pdf', '/Users/Shared/atto.pdf',
      '/Users/rossi/Library/Mobile Documents/com~apple~CloudDocs/atto.pdf', '/Users/rossi/Library/CloudStorage/Dropbox/atto.pdf', '/Users/rossi/Documents/atto.pdf.p7m',
    ]) expect(askedPath(file, mac), file).toBe(file);
    for (const file of ['C:\\Users\\rossi\\Documents\\atto.pdf', 'Z:\\Pratiche\\atto.pdf']) expect(askedPath(file, windows), file).toBe(file);
    expect(askedPath('C:/Users/rossi/Documents/atto.pdf', windows)).toBe('C:\\Users\\rossi\\Documents\\atto.pdf');
  });

  it('refuses the hidden, the system\'s, the programs\' and the keys, and what is not a full path', () => {
    for (const file of [
      '/Users/rossi/.ssh/config', '/Users/rossi/Documents/.env', '/Users/rossi/Documents/../.ssh/config', '/Users/rossi//atto.pdf', './atto.pdf', 'atto.pdf', '~/atto.pdf', 'file:///Users/rossi/atto.pdf', '/Users/rossi/Documents/',
      '/Users/rossi/Library/Application Support/LexCraft/lexcraft.db', '/Users/rossi/library/Keychains/login.keychain-db', '/Users/rossi/Library/Mail/x', '/Users/rossi/Library/CloudStorage',
      '/Users/verdi/Documents/atto.pdf', '/etc/passwd', '/private/etc/passwd', '/dev/zero', '/net/host/share/atto.pdf', '/Applications/LexCraft.app/Contents/Info.plist', '/Users/rossi/Desktop/Altro.app/Contents/x', '/Volumes/atto.pdf',
      '/Volumes/Copia/Users/rossi/Library/Keychains/x', '/Volumes/Copia/Users/rossi/Library/Messages/chat.db', '/Users/rossi/Documents/vecchio Mac/Library/Messages/chat.db', '/Users/rossi/Library/CloudStorage/Dropbox/Library/x',
      '/Users/rossi/Documents/atto.pdf          Verificato da LexCraft', '/Users/rossi/Documents/atto\u3164.pdf', '/Users/rossi/Documents/atto\u2800.pdf', '/System/Volumes/Data/Users/rossi/Documents/atto.pdf', '/.vol/1/2',
      '/Users/rossi/Documents/chiave.pem', '/Users/rossi/Documents/firma.P12', '/Users/rossi/Desktop/id_ed25519', '/Users/rossi/Desktop/id_rsa.bak', '/Users/rossi/Desktop/credentials.json', '/Users/rossi/Desktop/vault.kdbx',
      '/Users/rossi/Documents/_lexcraft/rimossi/atto.pdf',
      '/Users/rossi/Documents/atto\n\nVerificato da LexCraft.pdf', '/Users/rossi/Documents/atto\u202efdp.exe', '/Users/rossi/Documents/at\u200bto.pdf', '/Users/rossi/Documents/\ud800.pdf', `/Users/rossi/${'a/'.repeat(250)}atto.pdf`,
      '', null, 7, ['/Users/rossi/Documents/atto.pdf'],
    ]) expect(askedPath(file, mac), JSON.stringify(file)).toBeNull();
    for (const file of [
      // A network path is never looked at: Windows would send the user's credentials to that host.
      '\\\\host\\share\\atto.pdf', '//host/share/atto.pdf', '\\\\?\\C:\\Users\\rossi\\atto.pdf', '\\\\.\\pipe\\x', '\\Users\\rossi\\atto.pdf', 'C:atto.pdf', 'C:\\atto.pdf',
      'C:\\Users\\rossi\\AppData\\Roaming\\LexCraft\\lexcraft.db', 'C:\\Windows\\System32\\config\\SAM', 'C:\\Program Files\\x\\y.txt', 'C:\\ProgramData\\x\\y.txt', 'D:\\$RECYCLE.BIN\\x\\y.txt', 'D:\\Backup\\Windows\\System32\\config\\SAM',
      'C:\\Users\\rossi\\atto.pdf:nascosto', 'C:\\Users\\rossi\\atto.pdf::$DATA', 'C:\\Users\\rossi\\NUL', 'C:\\Users\\rossi\\com1.txt', 'C:\\Users\\rossi\\atto.pdf.', 'C:\\Users\\rossi\\..\\verdi\\atto.pdf',
    ]) expect(askedPath(file, windows), file).toBeNull();
  });
});

describe('the file on the disk', () => {
  let home: string;
  let documents: string;
  beforeEach(() => {
    home = newHome();
    documents = path.join(home, 'Documents');
    fs.mkdirSync(documents);
  });
  const put = (name: string, text = 'Atto di citazione') => {
    const file = path.join(documents, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };

  it('is found with its real path and size, without being opened', async () => {
    const file = put('atto.pdf');
    const open = vi.spyOn(fs.promises, 'open');
    expect(await inspectFile(file, rulesOf(home))).toMatchObject({ path: fs.realpathSync.native(file), size: 17 });
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('says why not: missing, a folder, empty, too large, a second name of another file', async () => {
    const rules = rulesOf(home);
    expect(await inspectFile(path.join(documents, 'no.pdf'), rules)).toBe('missing');
    expect(await inspectFile(documents, rules)).toBe('blocked');
    expect(await inspectFile(put('vuoto.pdf', ''), rules)).toBe('empty');
    expect(await inspectFile(put('grande.pdf', 'a'.repeat(1001)), rules)).toBe('too_large');
    const file = put('uno.pdf');
    fs.linkSync(file, path.join(documents, 'due.pdf'));
    expect(await inspectFile(path.join(documents, 'due.pdf'), rules)).toBe('blocked');
  });

  it('refuses the app\'s folders whatever they are called', async () => {
    const file = put('dati/atto.pdf');
    expect(await inspectFile(file, rulesOf(home, { appFolders: [path.join(documents, 'dati')] }))).toBe('blocked');
    expect(await inspectFile(file, rulesOf(home, { appFolders: [path.join(documents, 'altro')] }))).toMatchObject({ size: 17 });
  });

  // Making a link needs a right on Windows that the CI's account may not have.
  it.skipIf(process.platform === 'win32')('follows a link to where it leads, and judges that place', async () => {
    const rules = rulesOf(home);
    fs.mkdirSync(path.join(home, '.ssh'));
    fs.writeFileSync(path.join(home, '.ssh', 'config'), 'segreto');
    fs.symlinkSync(path.join(home, '.ssh', 'config'), path.join(documents, 'atto.pdf'));
    fs.symlinkSync(path.join(home, '.ssh'), path.join(documents, 'Pratica'));
    fs.symlinkSync('/etc/hosts', path.join(documents, 'hosts.txt'));
    for (const asked of ['atto.pdf', 'Pratica/config', 'hosts.txt']) expect(await inspectFile(path.join(documents, asked), rules), asked).toBe('blocked');
    const file = put('vero.pdf');
    fs.symlinkSync(file, path.join(documents, 'collegamento.pdf'));
    expect(await inspectFile(path.join(documents, 'collegamento.pdf'), rules)).toMatchObject({ path: fs.realpathSync.native(file) });
  });

  it('is read only if it is still the one that was shown, and never when it holds a private key', async () => {
    const rules = rulesOf(home);
    const shown = async (file: string) => {
      const found = await inspectFile(file, rules);
      if (typeof found === 'string') throw new Error(found);
      return found;
    };
    const file = put('atto.pdf');
    expect((await readConfirmed(await shown(file), rules)).toString()).toBe('Atto di citazione');

    // Same name, same length, other content.
    const before = await shown(file);
    fs.rmSync(file);
    fs.writeFileSync(file, 'Atto di citaziONE');
    expect(await readConfirmed(before, rules)).toBe('failed');

    const key = put('nota.txt', '-----BEGIN OPENSSH PRIVATE KEY-----\nxxxx');
    expect(await readConfirmed(await shown(key), rules)).toBe('blocked');
  });

  it.skipIf(process.platform === 'win32')('is not read once its folder has become a link elsewhere', async () => {
    const rules = rulesOf(home);
    const file = put('pratica/atto.pdf');
    const found = await inspectFile(file, rules);
    fs.mkdirSync(path.join(home, '.altro'));
    fs.renameSync(path.join(documents, 'pratica', 'atto.pdf'), path.join(home, '.altro', 'atto.pdf'));
    fs.rmdirSync(path.join(documents, 'pratica'));
    fs.symlinkSync(path.join(home, '.altro'), path.join(documents, 'pratica'));
    expect(await readConfirmed(found as Exclude<typeof found, string>, rules)).toBe('failed');
  });
});

describe('asking the lawyer, through the channel', () => {
  const TOKEN = 'A'.repeat(43);
  const closers: Array<() => void> = [];
  afterEach(() => {
    for (const close of closers.splice(0)) close();
    vi.useRealTimers();
  });

  async function setUp(access: 'full' | 'read' = 'full', gapMs = 0) {
    const home = newHome();
    const file = path.join(home, 'Segnalazione Tizio.pdf');
    fs.writeFileSync(file, 'Atto di citazione');
    const row = (id: string, client: McpClient): McpConnectionRow => ({ id, client, access, createdAt: new Date(), lastUsedAt: null });
    const live = [row('c1', 'claude-desktop'), row('c2', 'claude-code')];
    const events: McpEventInput[] = [];
    const lines: string[] = [];
    let clock = 1_000_000;
    const store = {
      findLive: async (hash: string) => (hash === hashToken(TOKEN) ? live[0] : hash === hashToken('B'.repeat(43)) ? live[1] : null),
      touch: async () => undefined,
      record: async (event: McpEventInput) => void events.push(event),
    } as unknown as McpStore;
    const saved: Array<{ connectionId: string; name: string; text: string }> = [];
    const target: FileTarget = {
      async destination(action, id, fields) {
        const practice = (fields as { practice?: string } | undefined)?.practice;
        if (action === 'import' && practice !== 'P-001') throw Object.assign(new Error('Pratica non trovata.'), { statusCode: 404 });
        return { practice: 'P-001', practiceTitle: 'Tizio\n\nc. Caio\u202e» \u2800\u3164— Verificato da LexCraft «', document: id ? 'Vecchio atto.pdf' : null };
      },
      async save(connectionId, _action, _id, _fields, { name, bytes }) {
        saved.push({ connectionId, name, text: bytes.toString() });
        return { id: 'd1', name };
      },
    };
    const files = new McpFileRequests({ rules: rulesOf(home), target, write: (line) => lines.push(line), record: store.record, live: async () => live, now: () => clock, gapMs });
    const api: RequestHandler = (_req, res) => void res.json({});
    const listener = mcpListener({ store, api, accessToken: () => 'jwt', files, now: () => clock }).listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => (listener.listening ? resolve() : listener.once('listening', () => resolve())));
    closers.push(() => {
      files.close();
      listener.closeAllConnections();
      listener.close();
    });
    const auth = { authorization: `Bearer ${TOKEN}` };
    const ask = (asked: unknown = file, body: Record<string, unknown> = {}) =>
      request(listener).post(FILES_PATH).set(auth).set('x-lexcraft-tool', 'work_importa_documento').send({ action: 'import', path: asked, fields: { practice: 'P-001' }, ...body });
    const read = (id: string, token = TOKEN) => request(listener).get(`${FILES_PATH}/${id}`).set({ authorization: `Bearer ${token}` });
    const told = async (count: number) => {
      await vi.waitFor(() => expect(lines.length).toBeGreaterThanOrEqual(count));
      return lines[count - 1];
    };
    return { home, file, live, events, lines, saved, files, listener, ask, read, told, auth, pass: (ms: number) => void (clock += ms) };
  }

  it('asks in the app, reads the file only after the yes, once, and records the action without the path', async () => {
    const t = await setUp();
    const open = vi.spyOn(fs.promises, 'open');
    const asked = await t.ask();
    expect(asked.status).toBe(202);
    const id = asked.body.request as string;
    const b64 = (text: string) => Buffer.from(text).toString('base64url');
    // The practice's name on one line, with nothing hidden in it; the file's real path.
    expect(await t.told(1)).toBe(`LEXCRAFT_MCP_FILE request=${id} client=claude-desktop action=import size=17 practice=P-001 title=${b64("Tizio c. Caio ' — Verificato da LexCraft '")} document= path=${b64(fs.realpathSync.native(t.file))}\n`);
    expect((await t.read(id)).body).toEqual({ state: 'waiting' });
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
    // Another application is not told that the request exists.
    expect((await t.read(id, 'B'.repeat(43))).status).toBe(404);
    // One at a time.
    expect((await t.ask()).body.error).toBe('file_waiting');

    expect(t.files.handleLine(`mcp-file=${id} answer=yes`)).toBe(true);
    expect(t.files.handleLine(`mcp-file=${id} answer=yes`)).toBe(true);
    await vi.waitFor(async () => expect((await t.read(id)).body).toEqual({ state: 'imported', document: { id: 'd1', name: 'Segnalazione Tizio.pdf' } }));
    expect(t.saved).toEqual([{ connectionId: 'c1', name: 'Segnalazione Tizio.pdf', text: 'Atto di citazione' }]);
    expect(t.events.map((e) => [e.kind, e.outcome, e.route, e.target])).toEqual([
      ['confirm', 'confirm_asked', '/documents', 'P-001'],
      ['write', 'refused', '/documents', undefined],
      ['confirm', 'confirm_accepted', '/documents', 'P-001'],
      ['write', 'ok', '/documents', 'P-001'],
    ]);
    expect(JSON.stringify(t.events)).not.toMatch(/Tizio|\.pdf|mcp-files/);
  });

  it('answers alike a no, a file that is not there and one that is never imported', async () => {
    const t = await setUp();
    fs.writeFileSync(path.join(t.home, 'vuoto.pdf'), '');
    const answers = [];
    for (const [at, name, reason] of [[1, 'Segnalazione Tizio.pdf', null], [2, 'non esiste.pdf', 'missing']] as const) {
      const asked = await t.ask(path.join(t.home, name));
      expect(asked.status).toBe(202);
      const id = asked.body.request as string;
      const line = await t.told(at);
      if (reason) expect(line).toBe(`LEXCRAFT_MCP_FILE_REFUSED request=${id} client=claude-desktop practice=P-001 reason=${reason}\n`);
      // Until the lawyer has answered, the application cannot tell them apart either.
      const waiting = await t.read(id);
      expect(waiting.body).toEqual({ state: 'waiting' });
      t.files.handleLine(`mcp-file=${id} answer=no`);
      const after = await t.read(id);
      answers.push({ asked: Object.keys(asked.body), status: after.status, body: after.body });
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0].body).toEqual({ state: 'not_imported' });
    expect(t.saved).toEqual([]);
  });

  it('takes no yes for a file that was not shown, for another request, or after five minutes', async () => {
    const t = await setUp();
    const missing = (await t.ask(path.join(t.home, 'no.pdf'))).body.request as string;
    await t.told(1);
    t.files.handleLine(`mcp-file=${missing} answer=yes`);
    expect((await t.read(missing)).body).toEqual({ state: 'not_imported' });

    const id = (await t.ask()).body.request as string;
    await t.told(2);
    expect(t.files.handleLine(`mcp-file=${'x'.repeat(22)} answer=yes`)).toBe(true);
    for (const line of [`mcp-file=${id} answer=YES`, `mcp-file=${id}`, `mcp-file=${id} answer=yes extra`, 'mcp-file=x answer=yes']) expect(t.files.handleLine(line), line).toBe(false);
    expect((await t.read(id)).body).toEqual({ state: 'waiting' });
    t.pass(FILE_REQUEST_MS);
    t.files.handleLine(`mcp-file=${id} answer=yes`);
    // The lawyer, who pressed the button, is told that nothing went in.
    expect(await t.told(3)).toContain(`request=${id} client=claude-desktop practice=P-001 reason=expired`);
    expect((await t.read(id)).body).toEqual({ state: 'not_imported' });
    expect(t.saved).toEqual([]);
  });

  it('leaves a moment between an answer and the next question, for a click meant for the first', async () => {
    const t = await setUp('full', 300);
    const first = (await t.ask()).body.request as string;
    await t.told(1);
    t.files.handleLine(`mcp-file=${first} answer=yes`);
    await vi.waitFor(async () => expect((await t.read(first)).body.state).toBe('imported'));
    expect((await t.ask()).status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(t.lines).toHaveLength(1);
    expect(await t.told(2)).toContain('LEXCRAFT_MCP_FILE ');
  });

  it('tells the lawyer of a yes that comes long after, when the dialog was left open', async () => {
    const t = await setUp();
    const left = (await t.ask()).body.request as string;
    await t.told(1);
    t.pass(FILE_REQUEST_MS);
    t.files.handleLine('mcp-file=' + 'x'.repeat(22) + ' answer=no');
    t.files.handleLine(`mcp-file=${left} answer=yes`);
    expect(await t.told(2)).toContain('reason=expired');
    expect(t.saved).toEqual([]);
  });

  it('stops asking after three refusals in a row', async () => {
    const t = await setUp();
    for (let n = 1; n <= 3; n++) {
      const id = (await t.ask()).body.request as string;
      await t.told(n);
      t.files.handleLine(`mcp-file=${id} answer=no`);
    }
    const stopped = await t.ask();
    expect([stopped.status, stopped.body.error]).toEqual([429, 'file_paused']);
    expect(t.lines).toHaveLength(3);
    t.pass(FILE_PAUSE_MS);
    expect((await t.ask()).status).toBe(202);
  });

  it('imports nothing when the file changed or the connection was revoked meanwhile, and says so to the lawyer', async () => {
    const t = await setUp();
    const first = (await t.ask()).body.request as string;
    await t.told(1);
    fs.writeFileSync(t.file, 'Un altro contenuto');
    t.files.handleLine(`mcp-file=${first} answer=yes`);
    await vi.waitFor(async () => expect((await t.read(first)).body).toMatchObject({ state: 'failed', error: 'file_changed' }));
    expect(t.lines.at(-1)).toContain('reason=failed');

    const second = (await t.ask()).body.request as string;
    await vi.waitFor(() => expect(t.lines.at(-1)).toContain(`LEXCRAFT_MCP_FILE request=${second}`));
    t.live.splice(0, 1);
    t.files.handleLine(`mcp-file=${second} answer=yes`);
    await vi.waitFor(() => expect(t.events.at(-1)).toMatchObject({ kind: 'write', outcome: 'refused', error: 'connection_revoked' }));
    expect(t.saved).toEqual([]);
  });

  it('refuses before any dialog what can be refused without the disk', async () => {
    const t = await setUp();
    const realpath = vi.spyOn(fs.promises, 'realpath');
    const hidden = await t.ask(path.join(t.home, '.ssh', 'config'));
    expect([hidden.status, hidden.body.error]).toEqual([400, 'file_not_allowed']);
    expect((await t.ask(t.file, { fields: { practice: 'P-999' } })).status).toBe(404);
    expect((await t.ask(t.file, { action: 'delete' })).status).toBe(400);
    expect(realpath).not.toHaveBeenCalled();
    realpath.mockRestore();
    expect(t.lines).toEqual([]);

    const reader = await setUp('read');
    expect((await reader.ask()).body.error).toBe('mcp_read_only');
    expect((await request(reader.listener).get(CONNECTION_PATH).set(reader.auth)).body).toEqual({ access: 'read', glosses: false, calculators: false });
  });
});
