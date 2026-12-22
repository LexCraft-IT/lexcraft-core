import { isIPv6 } from 'node:net';

/**
 * Only public addresses are fetched (spec 2026-12-05-mcp-2026-07-28-design, §5.2; the CIMD draft's §10.7: never a
 * special-use address, RFC 6890). An address is judged in its binary form, never as text: what a name resolves
 * to is what a connection goes to.
 */

/** IPv4 blocks that are not the public internet (IANA's special-purpose registry, plus multicast and the reserved space). */
const IPV4_NOT_PUBLIC: [string, number][] = [
  ['0.0.0.0', 8], // «this network»
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (a cloud's metadata service lives here)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.31.196.0', 24], // AS112
  ['192.52.193.0', 24], // AMT
  ['192.88.99.0', 24], // 6to4 relays (deprecated)
  ['192.168.0.0', 16], // private
  ['192.175.48.0', 24], // AS112
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, and broadcast
];

/** A dotted IPv4 address as a number; nothing else is one (no octal, hex or short forms, no leading zero). */
function ipv4ToNumber(address: string): number | undefined {
  if (typeof address !== 'string') return undefined;
  const parts = address.split('.');
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return undefined;
    const octet = Number(part);
    if (octet > 255) return undefined;
    value = value * 256 + octet;
  }
  return value;
}

const IPV4_BLOCKS = IPV4_NOT_PUBLIC.map(([base, bits]) => ({ base: ipv4ToNumber(base)!, size: 2 ** (32 - bits) }));

/** The eight 16-bit groups of an IPv6 address, or undefined when it is not one (a zone id is not accepted). */
function ipv6Groups(address: string): number[] | undefined {
  if (typeof address !== 'string' || address.includes('%') || !isIPv6(address)) return undefined;
  let text = address;
  // An IPv4 tail (`::ffff:1.2.3.4`) is the last two groups.
  const tail = text.lastIndexOf(':');
  if (text.includes('.')) {
    const v4 = ipv4ToNumber(text.slice(tail + 1));
    if (v4 === undefined) return undefined;
    text = `${text.slice(0, tail + 1)}${Math.floor(v4 / 65536).toString(16)}:${(v4 % 65536).toString(16)}`;
  }
  const [head, rest, ...more] = text.split('::');
  if (more.length > 0) return undefined;
  const parse = (part: string) => (part === '' ? [] : part.split(':').map((group) => parseInt(group, 16)));
  const left = parse(head);
  const right = rest === undefined ? [] : parse(rest);
  const missing = 8 - left.length - right.length;
  if (rest === undefined ? missing !== 0 : missing < 1) return undefined;
  const groups = [...left, ...Array<number>(missing).fill(0), ...right];
  return groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : undefined;
}

/**
 * Whether an address is one of the public internet. IPv6: only the global unicast space (2000::/3), less the
 * blocks set apart inside it; so the loopback, the unspecified address, the unique-local, link-local and
 * multicast spaces, and every form that carries an IPv4 address (mapped, compatible, NAT64) are out without
 * being listed, and so are 6to4 and Teredo, which are listed.
 */
export function isPublicAddress(address: string): boolean {
  if (typeof address !== 'string') return false;
  const v4 = ipv4ToNumber(address);
  if (v4 !== undefined) return !IPV4_BLOCKS.some(({ base, size }) => v4 >= base && v4 < base + size);
  const groups = ipv6Groups(address);
  if (!groups) return false;
  const [first, second] = groups;
  if (first < 0x2000 || first > 0x3fff) return false;
  if (first === 0x2001 && second < 0x0200) return false; // 2001::/23, IETF protocol assignments (Teredo, ORCHID, benchmarking)
  if (first === 0x2001 && second === 0x0db8) return false; // documentation
  if (first === 0x2002) return false; // 6to4: carries an IPv4 address
  if (first === 0x3fff && second < 0x1000) return false; // documentation (3fff::/20)
  return true;
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
/** Every address of a name, of both families. `signal` is the fetch's deadline: a look-up that can stop, stops. */
export type Lookup = (hostname: string, signal?: AbortSignal) => Promise<{ address: string; family: number }[]>;
export type Resolution = { ok: true; addresses: ResolvedAddress[] } | { ok: false; reason: 'not_public' | 'unresolved' };

/**
 * The addresses a name resolves to, if every one of them is public. One record that is not refuses the name: a
 * name that answers both a public and a private address is how a fetch is steered inside. `unresolved` may
 * pass (the name has no address now); `not_public` does not.
 */
export async function resolvePublic(hostname: string, lookup: Lookup, signal?: AbortSignal): Promise<Resolution> {
  let records: { address: string; family: number }[];
  try {
    records = await lookup(hostname, signal);
  } catch {
    return { ok: false, reason: 'unresolved' };
  }
  if (!Array.isArray(records) || records.length === 0) return { ok: false, reason: 'unresolved' };
  const addresses: ResolvedAddress[] = [];
  for (const record of records) {
    const address = record?.address;
    const actual = ipv4ToNumber(address) !== undefined ? 4 : ipv6Groups(address) ? 6 : 0;
    if (actual === 0 || actual !== record.family || !isPublicAddress(address)) return { ok: false, reason: 'not_public' };
    addresses.push({ address, family: actual });
  }
  return { ok: true, addresses };
}
