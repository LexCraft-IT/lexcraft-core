// «Calcolatori per la tua IA» (spec 2026-12-21-app-calculators-design §3, §4.1; G-837, G-838): which of mcp-legal-it's
// tools the lawyer's AI may use, where the choice is made, and the folder of the files four of them write.
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CALCULATOR_GROUPS, CALCULATOR_PROFILES } from '../../src/local/calculators/catalog';
import { Calculators, readBundled } from '../../src/local/calculators/choice';
import { CalculatorFiles, KEEP_DAYS } from '../../src/local/calculators/files';
import { OPEN_FOLDER_LINE, OPEN_WINDOW_MS, calculatorRoutes, calculatorsForMcp } from '../../src/local/calculators/routes';
import { call } from './http';

const ALL = CALCULATOR_GROUPS.flatMap((group) => group.tools.map((tool) => tool.name));
const WRITERS = ['esporta_atto_docx', 'genera_procura_liti_docx', 'genera_quotazione_docx', 'genera_report_fornitori'];
const toolsOf = (id: string) => CALCULATOR_GROUPS.find((group) => group.id === id)!.tools.map((tool) => tool.name);

let base: string;
const servers: http.Server[] = [];
beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'lxcalc-')); });
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  fs.rmSync(base, { recursive: true, force: true });
});

/** The build's catalogue: the whole allow-list but for `without`, and what else the bundle has. */
function bundled(without: string[] = [], more: string[] = []) {
  const file = path.join(base, 'catalog.json');
  const names = [...ALL.filter((name) => !without.includes(name)), ...more];
  fs.writeFileSync(file, JSON.stringify({
    version: '3.0.0',
    tools: names.map((name) => ({ name, tables: name === 'interessi_mora' ? ['tassi_mora', 'tassi_legali'] : name === 'calcolo_inflazione' ? ['indici_foi'] : [], writes: WRITERS.includes(name), superseded: name === 'termini_183_190_cpc' })),
    tables: { indici_foi: { updated: null, until: '2026-10-31', grace: 92 }, tassi_mora: { updated: null, until: '2026-12-31' }, tassi_legali: { updated: '2026-12-22', until: '2027-12-31' } },
  }));
  return readBundled(file)!;
}

function make(kept: string | null = null, from = bundled(), now = new Date(2026, 11, 22)) {
  const state = { kept };
  const calculators = new Calculators({ bundled: from, read: async () => state.kept, save: async (value) => { state.kept = value; }, now: () => now });
  return { calculators, state };
}

describe('the allow-list', () => {
  it('has the 171 local tools in fifteen groups, each once, with a line the page can hold', () => {
    expect(CALCULATOR_GROUPS).toHaveLength(15);
    expect(ALL).toHaveLength(171);
    expect(new Set(ALL).size).toBe(171);
    for (const { tools } of CALCULATOR_GROUPS) for (const tool of tools) expect(tool.line.length, tool.name).toBeLessThanOrEqual(90);
    // mcp-legal-it's own server and the two network tools that live in the local modules.
    for (const name of ['stato_server', 'verbale_mensile', 'backlog_riconciliazione', 'verifica_partita_iva_vies', 'verifica_dpa_fornitore', 'cite_law']) expect(ALL).not.toContain(name);
  });

  it('gives every profile existing groups, and the two common ones', () => {
    const ids = CALCULATOR_GROUPS.map((group) => group.id);
    for (const { id, groups } of CALCULATOR_PROFILES) {
      expect(new Set(groups).size, id).toBe(groups.length);
      for (const group of [...groups, 'utilita', 'modelli']) expect(ids, id).toContain(group);
      expect(groups, id).toEqual(expect.arrayContaining(['utilita', 'modelli']));
    }
    expect(CALCULATOR_PROFILES[0]).toMatchObject({ id: 'tutti', groups: ids });
  });
});

describe('what is on', () => {
  it('is everything until the lawyer chooses (G-837)', async () => {
    const { calculators } = make();
    expect(await calculators.on()).toEqual(ALL);
    expect((await calculators.view()).chosenProfiles).toEqual(['tutti']);
  });

  it('never names a tool the bundle lacks, nor one of the bundle outside the allow-list', async () => {
    const { calculators } = make(null, bundled(['calcolo_imu'], ['cite_law', 'stato_server']));
    const on = await calculators.on();
    expect(on).toHaveLength(170);
    expect(on).not.toContain('calcolo_imu');
    expect(on).not.toContain('cite_law');
    const edited = make(JSON.stringify({ profiles: [], groups: ['fonti'], tools: ['cite_law', 'interessi_legali'] }), bundled([], ['cite_law']));
    expect(await edited.calculators.on()).toEqual(['interessi_legali']);
  });

  it('is nothing when the kept choice cannot be read, never everything', async () => {
    for (const kept of ['', '{', 'null', '[]', '{"profiles":[],"groups":[]}', '{"profiles":[],"groups":[],"tools":[1]}']) {
      expect(await make(kept).calculators.on(), kept).toEqual([]);
    }
  });

  it('brings a later version\'s tool on with a group on as a whole, and with no other', async () => {
    const before = make(null, bundled(['fine_pena', 'calcolo_naspi']));
    const penale = toolsOf('penale').filter((name) => name !== 'fine_pena');
    expect(await before.calculators.choose({ profiles: [], groups: ['penale'], tools: [...penale, 'costo_lavoro'] })).toBe(true);
    const after = make(before.state.kept);
    expect(new Set(await after.calculators.on())).toEqual(new Set([...penale, 'fine_pena', 'costo_lavoro']));
  });

  it('refuses a name it does not know and a group said to be whole that is not', async () => {
    const { calculators, state } = make();
    for (const body of [null, {}, [], { profiles: [], groups: [] }, { profiles: ['x'], groups: [], tools: [] }, { profiles: [], groups: ['x'], tools: [] },
      { profiles: [], groups: [], tools: ['cite_law'] }, { profiles: [], groups: ['penale'], tools: ['fine_pena'] }, { profiles: [], groups: [], tools: 'fine_pena' }]) {
      expect(await calculators.choose(body), JSON.stringify(body)).toBe(false);
    }
    expect(state.kept).toBeNull();
    expect(await calculators.choose({ profiles: [], groups: [], tools: [] })).toBe(true);
    expect(await calculators.on()).toEqual([]);
  });

  it('says until when the tables hold: the first to run out, in warning once past', async () => {
    const find = async (now: Date, name = 'interessi_mora') => (await make(null, bundled(), now).calculators.view()).groups.flatMap((group) => group.tools).find((tool) => tool.name === name);
    expect(await find(new Date(2026, 11, 31))).toMatchObject({ until: '2026-12-31', updated: '2026-12-22', expired: false });
    expect(await find(new Date(2027, 0, 1))).toMatchObject({ until: '2026-12-31', expired: true });
    // ISTAT publishes in arrears: past its last month by fewer than its 92 days is not stale.
    expect(await find(new Date(2027, 0, 31), 'calcolo_inflazione')).toMatchObject({ until: '2026-10-31', expired: false });
    expect(await find(new Date(2027, 1, 1), 'calcolo_inflazione')).toMatchObject({ expired: true });
  });

  it('has no calculators without a readable catalogue', () => {
    expect(readBundled(path.join(base, 'none.json'))).toBeNull();
    fs.writeFileSync(path.join(base, 'bad.json'), '{"version":"3.0.0","tools":[{"name":"../x","tables":[]}],"tables":{}}');
    expect(readBundled(path.join(base, 'bad.json'))).toBeNull();
  });
});

describe('the folder of the files', () => {
  it('is made for the user alone, and refused with wider permissions or a link in its place', () => {
    const files = new CalculatorFiles(base);
    expect(files.ready()).toBe(path.join(base, 'calcolatori'));
    if (process.platform === 'win32') return;
    expect(fs.statSync(files.dir).mode & 0o777).toBe(0o700);
    fs.chmodSync(files.dir, 0o755);
    expect(files.ready()).toBeNull();
    // Refused for a new file, and still emptied; the system's own files are not counted.
    for (const name of ['procura.docx', '.DS_Store', '~$ocura.docx']) fs.writeFileSync(path.join(files.dir, name), 'x');
    expect(files.count()).toBe(1);
    expect(files.clean(true)).toBe(0);
    expect(fs.readdirSync(files.dir)).toEqual([]);
    fs.rmdirSync(files.dir);
    const elsewhere = path.join(base, 'elsewhere');
    fs.mkdirSync(elsewhere, { mode: 0o700 });
    fs.writeFileSync(path.join(elsewhere, 'mine.docx'), 'x');
    fs.symlinkSync(elsewhere, files.dir);
    expect(files.ready()).toBeNull();
    expect(files.count()).toBe(0);
    expect(files.clean(true)).toBe(0);
    expect(fs.existsSync(path.join(elsewhere, 'mine.docx'))).toBe(true);
  });

  it('loses the files past seven days and keeps the newer ones, following no link', () => {
    const now = Date.now();
    const files = new CalculatorFiles(base, () => now);
    const dir = files.ready()!;
    const outside = path.join(base, 'outside.docx');
    fs.writeFileSync(outside, 'x');
    const aged = (name: string, days: number) => {
      fs.writeFileSync(path.join(dir, name), 'x');
      const at = new Date(now - days * 24 * 60 * 60 * 1000);
      fs.utimesSync(path.join(dir, name), at, at);
    };
    aged('old.docx', KEEP_DAYS + 0.1);
    aged('new.docx', KEEP_DAYS - 0.1);
    if (process.platform !== 'win32') fs.symlinkSync(outside, path.join(dir, 'link.docx'));
    expect(files.clean()).toBe(0);
    expect(fs.existsSync(path.join(dir, 'old.docx'))).toBe(false);
    expect(files.count()).toBe(1);
    files.clean(true);
    expect(files.count()).toBe(0);
    expect(fs.existsSync(outside)).toBe(true);
  });
});

describe('the page\'s routes', () => {
  async function start(calculators: Calculators | null) {
    const lines: string[] = [];
    const clock = { at: 1_000_000 };
    const files = new CalculatorFiles(base);
    const app = express();
    app.use(calculatorRoutes({ calculators, files, write: (line) => { lines.push(line); }, now: () => clock.at }));
    const server = http.createServer(app);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const ask = (method: string, at = '', body?: unknown, headers: Record<string, string> = { 'x-visualex-client': 'web' }) => call(port, { method, path: `/api/local/calculators${at}`, headers, body });
    return { ask, lines, files, clock };
  }

  it('shows the choice and keeps it, for the web\'s own requests only', async () => {
    const { calculators } = make();
    const { ask } = await start(calculators);
    const choice = { profiles: ['privacy'], groups: ['privacy'], tools: toolsOf('privacy') };
    expect((await ask('PUT', '', choice, {})).status).toBe(403);
    expect((await ask('PUT', '', { ...choice, tools: ['cite_law'] })).status).toBe(400);
    expect((await ask('PUT', '', choice)).status).toBe(204);
    const seen = JSON.parse((await ask('GET')).text);
    expect(seen).toMatchObject({ available: true, version: '3.0.0', chosenProfiles: ['privacy'], files: 0 });
    expect(seen.groups.flatMap((group: { tools: Array<{ on: boolean; name: string }> }) => group.tools).filter((tool: { on: boolean }) => tool.on).map((tool: { name: string }) => tool.name)).toEqual(toolsOf('privacy'));
  });

  it('asks the shell to show the folder with a line that names nothing, and deletes the files at once', async () => {
    const { ask, lines, files, clock } = await start(make().calculators);
    expect((await ask('POST', '/files/open', undefined, {})).status).toBe(403);
    expect((await ask('DELETE', '/files', undefined, {})).status).toBe(403);
    expect((await ask('POST', '/files/open')).status).toBe(202);
    expect((await ask('POST', '/files/open')).status).toBe(429);
    clock.at += OPEN_WINDOW_MS;
    expect((await ask('POST', '/files/open')).status).toBe(202);
    expect(lines).toEqual([OPEN_FOLDER_LINE, OPEN_FOLDER_LINE]);
    fs.writeFileSync(path.join(files.dir, 'a.docx'), 'x');
    expect(JSON.parse((await ask('DELETE', '/files')).text)).toEqual({ left: 0 });
    expect(files.count()).toBe(0);
  });

  it('says there are none in a build without them', async () => {
    const { ask } = await start(null);
    expect(JSON.parse((await ask('GET')).text)).toEqual({ available: false });
    expect((await ask('PUT', '', { profiles: [], groups: [], tools: [] })).status).toBe(409);
  });
});

describe('what the MCP process is told', () => {
  it('names every calculator with its switch, and none that writes a file without a folder for it', async () => {
    const { calculators } = make(JSON.stringify({ profiles: [], groups: ['penale'], tools: toolsOf('penale') }));
    const files = new CalculatorFiles(base);
    const told = await calculatorsForMcp(calculators, files, true);
    expect(told.folder).toBe(files.dir);
    expect(told.tools.map((tool) => tool.name)).toEqual(ALL);
    expect(told.tools.filter((tool) => tool.on).map((tool) => tool.name)).toEqual(toolsOf('penale'));
    expect(told.tools.find((tool) => tool.name === 'fine_pena')).toEqual({ name: 'fine_pena', title: 'Fine pena', line: 'La data, anche con la liberazione anticipata', group: 'Penale', on: true, writes: false, superseded: false });
    const reading = await calculatorsForMcp(calculators, files, false);
    expect(reading.folder).toBeNull();
    expect(reading.tools.map((tool) => tool.name)).toEqual(ALL.filter((name) => !WRITERS.includes(name)));
    expect(await calculatorsForMcp(null, files, true)).toEqual({ tools: [], folder: null });
    if (process.platform === 'win32') return;
    fs.chmodSync(files.dir, 0o755);
    expect((await calculatorsForMcp(calculators, files, true)).tools.some((tool) => tool.writes)).toBe(false);
  });
});
