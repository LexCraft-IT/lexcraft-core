import { Resolver } from 'node:dns/promises';
import type { Lookup } from './address';

/**
 * The name resolution of the CIMD fetch (spec 2026-12-05-mcp-2026-07-28-design, §5.2). Not the system's
 * `getaddrinfo` (`dns.lookup`), for three reasons, each found by a review of this fetch:
 *
 * - `getaddrinfo` runs on libuv's pool of four threads and cannot be interrupted: a name whose DNS server never
 *   answers holds a thread long after the fetch has given up, and a few such names a minute stall everything
 *   else that uses the pool (file reads, the look-ups of the server's own connections). A `Resolver` asks the
 *   DNS from the event loop, with a timeout of its own, and `cancel()` ends it at the fetch's deadline;
 * - `getaddrinfo` reads `/etc/hosts` and adds the search domains of the network the server sits in, so a
 *   stranger's name could come to mean a machine of that network. Here the name is asked as it is, with the dot
 *   that says it is complete;
 * - both families are asked, and the answer is every address of both: the check that follows refuses the name
 *   when any of them is not public.
 */
export const DNS_TIMEOUT_MS = 2_000;
export const DNS_TRIES = 2;

/** The DNS says the name, or this family of it, has no address: an answer, not a failure. */
const noAddress = (reason: unknown): boolean => ['ENODATA', 'ENOTFOUND'].includes((reason as { code?: string } | null)?.code ?? '');

export function createDnsLookup(options: { /** The DNS servers to ask, for the tests; the system's otherwise. */ servers?: string[]; timeoutMs?: number; tries?: number } = {}): Lookup {
  return async (hostname, signal) => {
    signal?.throwIfAborted();
    const resolver = new Resolver({ timeout: options.timeoutMs ?? DNS_TIMEOUT_MS, tries: options.tries ?? DNS_TRIES });
    if (options.servers) resolver.setServers(options.servers);
    const cancel = () => resolver.cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const name = `${hostname}.`;
      const [v4, v6] = await Promise.allSettled([resolver.resolve4(name), resolver.resolve6(name)]);
      // A family that could not be asked (a timeout, a refusal, the deadline) leaves the name's addresses unknown:
      // «every address is public» cannot be said of half an answer.
      for (const family of [v4, v6]) if (family.status === 'rejected' && !noAddress(family.reason)) throw new Error('the name could not be resolved');
      return [
        ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 })) : []),
        ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 })) : []),
      ];
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  };
}
