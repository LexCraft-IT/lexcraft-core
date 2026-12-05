import { describe, expect, it } from 'vitest';
import { isPublicAddress, resolvePublic } from '../../../src/oauth/cimd/address';

// Only public addresses are fetched (spec §5.2; the draft's §10.7: never a special-use address, RFC 6890).
describe('isPublicAddress', () => {
  it('accepts public IPv4 and IPv6 addresses', () => {
    for (const address of ['8.8.8.8', '1.1.1.1', '93.184.215.14', '160.79.104.10', '100.63.255.255', '100.128.0.0', '172.15.255.255', '172.32.0.0', '192.167.255.255', '223.255.255.255', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '2001:4860:4860::8888']) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });

  it('refuses every special-use IPv4 range', () => {
    for (const address of [
      '0.0.0.0', '0.1.2.3',
      '10.0.0.1', '10.255.255.255',
      '100.64.0.1', '100.127.255.255',
      '127.0.0.1', '127.255.255.254',
      '169.254.0.1', '169.254.169.254',
      '172.16.0.1', '172.31.255.255',
      '192.0.0.1', '192.0.0.170',
      '192.0.2.1',
      '192.31.196.1', '192.52.193.1', '192.88.99.1', '192.175.48.1',
      '192.168.0.1', '192.168.255.255',
      '198.18.0.1', '198.19.255.255',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1', '239.255.255.255',
      '240.0.0.1', '255.255.255.255',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
  });

  it('refuses every IPv6 address outside the global unicast space, and the special ranges inside it', () => {
    for (const address of [
      '::', '::1',
      '::ffff:127.0.0.1', '::ffff:8.8.8.8', '::ffff:7f00:1',
      '::127.0.0.1', '::8.8.8.8',
      '64:ff9b::7f00:1', '64:ff9b::808:808', '64:ff9b:1::1',
      '100::1',
      '2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:2::1', '2001:10::1', '2001:20::1',
      '2001:db8::1',
      '2002:7f00:1::1', '2002:808:808::1',
      '3fff::1',
      '5f00::1',
      'fc00::1', 'fd12:3456:789a::1',
      'fe80::1', 'fe80::1%eth0', 'febf::1',
      'fec0::1',
      'ff02::1', 'ff0e::1',
      '4000::1', '8000::1', 'e000::1',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
  });

  it('refuses what is not an address', () => {
    for (const address of ['', 'client.example', '999.1.1.1', '1.2.3', '1.2.3.4.5', '0x7f.0.0.1', '010.0.0.1', '8.8.8.8 ', ':::', 'g::1', undefined, null, 7]) {
      expect(isPublicAddress(address as string), String(address)).toBe(false);
    }
  });
});

describe('resolvePublic', () => {
  const lookup = (records: { address: string; family: number }[] | Error) => async () => {
    if (records instanceof Error) throw records;
    return records;
  };

  it('gives the addresses of a name whose every record is public', async () => {
    const result = await resolvePublic('client.example', lookup([{ address: '93.184.215.14', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }]));
    expect(result).toEqual({ ok: true, addresses: [{ address: '93.184.215.14', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }] });
  });

  it('refuses a name when any of its records is not public, wherever it sits in the list', async () => {
    for (const records of [
      [{ address: '127.0.0.1', family: 4 }],
      [{ address: '93.184.215.14', family: 4 }, { address: '10.0.0.5', family: 4 }],
      [{ address: '169.254.169.254', family: 4 }, { address: '93.184.215.14', family: 4 }],
      [{ address: '93.184.215.14', family: 4 }, { address: '::1', family: 6 }],
      [{ address: '93.184.215.14', family: 4 }, { address: 'fd00::1', family: 6 }],
    ]) {
      expect(await resolvePublic('client.example', lookup(records))).toEqual({ ok: false, reason: 'not_public' });
    }
  });

  it('refuses a record whose family does not match its address, or that is not an address', async () => {
    expect(await resolvePublic('client.example', lookup([{ address: '93.184.215.14', family: 6 }]))).toEqual({ ok: false, reason: 'not_public' });
    expect(await resolvePublic('client.example', lookup([{ address: 'other.example', family: 4 }]))).toEqual({ ok: false, reason: 'not_public' });
  });

  it('refuses records that are not records', async () => {
    for (const records of [[null], [{}], [{ address: 7, family: 4 }], [{ address: '93.184.215.14' }]]) {
      expect(await resolvePublic('client.example', async () => records as never)).toEqual({ ok: false, reason: 'not_public' });
    }
    expect(await resolvePublic('client.example', async () => 'nonsense' as never)).toEqual({ ok: false, reason: 'unresolved' });
  });

  it('passes the deadline on to the look-up', async () => {
    const signal = AbortSignal.timeout(1000);
    let seen: AbortSignal | undefined;
    await resolvePublic('client.example', async (_host, given) => ((seen = given), [{ address: '93.184.215.14', family: 4 }]), signal);
    expect(seen).toBe(signal);
  });

  it('a name with no address, or that cannot be resolved, is unresolved (it may pass)', async () => {
    expect(await resolvePublic('client.example', lookup([]))).toEqual({ ok: false, reason: 'unresolved' });
    expect(await resolvePublic('client.example', lookup(new Error('ENOTFOUND')))).toEqual({ ok: false, reason: 'unresolved' });
  });
});
