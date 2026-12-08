import dgram from 'node:dgram';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDnsLookup } from '../../../src/oauth/cimd/dns';
import { resolvePublic } from '../../../src/oauth/cimd/address';

// The name resolution of the CIMD fetch (spec 2026-12-05-mcp-2026-07-28-design, §5.2), against a DNS server on
// this machine: nothing here asks a real one. It answers what `zone` says, and nothing at all for `silent.`.
type Records = { A?: string[]; AAAA?: string[]; CNAME?: string };
const zone: Record<string, Records> = {
  'client.example': { A: ['93.184.215.14'], AAAA: ['2606:4700:4700::1111'] },
  'v4only.example': { A: ['93.184.215.14', '93.184.215.15'] },
  'inside.example': { A: ['10.0.0.5'] },
  'mixed.example': { A: ['93.184.215.14', '192.168.1.7'] },
  'alias.example': { CNAME: 'inside.example' },
  // What the system's resolver would find by adding a search domain: a name of the network the server sits in.
  'client.example.cluster.local': { A: ['10.96.0.10'] },
};
let server: dgram.Socket;
let port: number;
let questions: string[] = [];

const encodeName = (name: string) => Buffer.concat([...name.split('.').filter(Boolean).map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)])), Buffer.from([0])]);
const ipv6Bytes = (address: string) => {
  const [head, tail = ''] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  return Buffer.concat(groups.map((group) => Buffer.from(parseInt(group, 16).toString(16).padStart(4, '0'), 'hex')));
};
function answer(query: Buffer): Buffer | undefined {
  let offset = 12;
  const labels: string[] = [];
  while (query[offset] !== 0) {
    labels.push(query.subarray(offset + 1, offset + 1 + query[offset]).toString());
    offset += query[offset] + 1;
  }
  const name = labels.join('.').toLowerCase();
  const type = query.readUInt16BE(offset + 1);
  const question = query.subarray(12, offset + 5);
  questions.push(`${type === 1 ? 'A' : type === 28 ? 'AAAA' : type} ${name}`);
  if (name.startsWith('silent')) return undefined;
  const records: Buffer[] = [];
  const record = (owner: string, rrType: number, data: Buffer) => {
    const head = Buffer.alloc(10);
    head.writeUInt16BE(rrType, 0);
    head.writeUInt16BE(1, 2);
    head.writeUInt32BE(60, 4);
    head.writeUInt16BE(data.length, 8);
    records.push(Buffer.concat([encodeName(owner), head, data]));
  };
  let owner = name;
  let found = zone[owner];
  if (found?.CNAME) {
    record(owner, 5, encodeName(found.CNAME));
    owner = found.CNAME;
    found = zone[owner];
  }
  if (type === 1) for (const address of found?.A ?? []) record(owner, 1, Buffer.from(address.split('.').map(Number)));
  if (type === 28) for (const address of found?.AAAA ?? []) record(owner, 28, ipv6Bytes(address));
  const header = Buffer.alloc(12);
  query.copy(header, 0, 0, 2);
  // A response, recursion available; NXDOMAIN for a name the zone does not hold.
  header.writeUInt16BE(0x8180 | (zone[name] ? 0 : 3), 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(records.length, 6);
  return Buffer.concat([header, question, ...records]);
}

beforeAll(async () => {
  server = dgram.createSocket('udp4');
  server.on('message', (message, from) => {
    const response = answer(message);
    if (response) server.send(response, from.port, from.address);
  });
  await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve));
  port = server.address().port;
});
afterAll(() => void server.close());

const lookup = (options: { timeoutMs?: number; tries?: number } = {}) => createDnsLookup({ servers: [`127.0.0.1:${port}`], timeoutMs: 300, tries: 1, ...options });

describe('createDnsLookup', () => {
  it('asks the DNS for both families and gives every address', async () => {
    questions = [];
    const records = await lookup()('client.example');
    expect(records).toEqual(expect.arrayContaining([{ address: '93.184.215.14', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }]));
    expect(records).toHaveLength(2);
    expect(questions.sort()).toEqual(['A client.example', 'AAAA client.example']);
  });

  it('a name with one family only gives that family', async () => {
    expect(await lookup()('v4only.example')).toEqual([{ address: '93.184.215.14', family: 4 }, { address: '93.184.215.15', family: 4 }]);
  });

  it('asks for the name as it is, never with a search domain of the network the server sits in', async () => {
    questions = [];
    expect(await lookup()('nowhere.example')).toEqual([]);
    expect(questions.every((question) => question.endsWith(' nowhere.example'))).toBe(true);
    // `client.example.cluster.local` exists in the zone: the name asked is still `client.example`.
    questions = [];
    await lookup()('client.example');
    expect(questions.some((question) => question.includes('cluster.local'))).toBe(false);
  });

  it('follows an alias to whatever it points at, so the address check sees the real address', async () => {
    expect(await lookup()('alias.example')).toEqual([{ address: '10.0.0.5', family: 4 }]);
    expect(await resolvePublic('alias.example', lookup())).toEqual({ ok: false, reason: 'not_public' });
    expect(await resolvePublic('mixed.example', lookup())).toEqual({ ok: false, reason: 'not_public' });
    expect(await resolvePublic('client.example', lookup())).toMatchObject({ ok: true });
    expect(await resolvePublic('nowhere.example', lookup())).toEqual({ ok: false, reason: 'unresolved' });
  });

  it('gives up on a server that never answers, within its own time', async () => {
    const started = Date.now();
    await expect(lookup({ timeoutMs: 200, tries: 1 })('silent.example')).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('is cancelled by the fetch’s deadline: nothing keeps waiting, and nothing is held', async () => {
    const started = Date.now();
    const controller = new AbortController();
    const pending = lookup({ timeoutMs: 5000, tries: 3 })('silent.example', controller.signal);
    setTimeout(() => controller.abort(), 100);
    await expect(pending).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(1500);
    // Already past its deadline: not even asked.
    questions = [];
    await expect(lookup()('client.example', AbortSignal.abort())).rejects.toThrow();
    expect(questions).toEqual([]);
  });
});
