import express from 'express';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { app, authHeader, bearerHeader, cookieOnly, createTestUser, prisma, request } from './helpers';
import { ANONYMOUS_NORM_ROUTES, ANONYMOUS_READING_ROUTES, addressKey, anonymousPath, createScrapeGate, scrapeCost, type ScrapeGateOptions } from '../src/middleware/scrapeGate';

// A small app around the gate alone, with the limits a test needs. One persistent listening
// server, for the reason tests/helpers.ts gives for the real app.
function gateApp(options: ScrapeGateOptions): Server {
  const gate = express();
  gate.set('trust proxy', 1);
  gate.get('/verify', ...createScrapeGate(options));
  const server = gate.listen(0, '127.0.0.1');
  server.unref();
  return server;
}

const roomy: ScrapeGateOptions = { userPoints: 1000, windowSeconds: 60, ipPoints: 1000 };

describe('scrapeCost', () => {
  it('prices a route by its path, whatever the query string', () => {
    expect(scrapeCost('/export_pdf')).toBe(20);
    expect(scrapeCost('/export_pdf?x=1')).toBe(20);
    expect(scrapeCost('/stream_article_text')).toBe(3);
    expect(scrapeCost('/fetch_all_data')).toBe(5);
    expect(scrapeCost('/health/detailed')).toBe(5);
    expect(scrapeCost('/fetch_decision')).toBe(2);
    expect(scrapeCost('/fetch_measure')).toBe(2);
    expect(scrapeCost('/search_measures')).toBe(1);
    expect(scrapeCost('/search_corte_cost_massime')).toBe(1);
    expect(scrapeCost('/parse_query_batch')).toBe(3);
    expect(scrapeCost('/fetch_norm_links')).toBe(5);
    expect(scrapeCost('/parse_query')).toBe(1);
    expect(scrapeCost('/fetch_article_text')).toBe(1);
  });

  it('prices a route the way the scrapers read it: escapes decoded, path normalised', () => {
    expect(scrapeCost('/export%5Fpdf')).toBe(20);
    expect(scrapeCost('/%65xport_pdf')).toBe(20);
    expect(scrapeCost('//export_pdf')).toBe(20);
    expect(scrapeCost('/x/../export_pdf')).toBe(20);
    expect(scrapeCost('/./export_pdf')).toBe(20);
    expect(scrapeCost('/export%5Fpdf?x=1')).toBe(20);
    expect(scrapeCost('/stream%5Farticle_text')).toBe(3);
    expect(scrapeCost('/fetch_article_text')).toBe(1);
  });

  it('does not throw on a malformed escape, and prices it as it stands', () => {
    expect(() => scrapeCost('/export%ZZpdf')).not.toThrow();
    expect(scrapeCost('/export%ZZpdf')).toBe(1);
  });

  it('costs 1 when the ingress did not say what was asked', () => {
    expect(scrapeCost(undefined)).toBe(1);
    expect(scrapeCost('')).toBe(1);
  });
});

describe('the scrape gate', () => {
  it('answers 401 without a token, and with something that is not a token', async () => {
    const server = gateApp(roomy);

    expect((await request(server).get('/verify')).status).toBe(401);
    expect((await request(server).get('/verify').set('Authorization', 'Bearer nonsense')).status).toBe(401);
  });

  it('answers 401 for an account that is no longer active', async () => {
    const user = await createTestUser('gate-inactive');
    await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });

    expect((await request(gateApp(roomy)).get('/verify').set(authHeader(user))).status).toBe(401);
  });

  it('answers 204 with no body to a signed-in user', async () => {
    const user = await createTestUser('gate-ok');

    const response = await request(gateApp(roomy)).get('/verify').set(authHeader(user));

    expect(response.status).toBe(204);
    expect(response.text).toBe('');
  });

  it('gives each user a quota of their own, and answers 429 with Retry-After beyond it', async () => {
    const server = gateApp({ ...roomy, userPoints: 3 });
    const a = await createTestUser('gate-a');
    const b = await createTestUser('gate-b');

    for (let i = 0; i < 3; i += 1) {
      expect((await request(server).get('/verify').set(authHeader(a))).status).toBe(204);
    }
    const over = await request(server).get('/verify').set(authHeader(a));

    expect(over.status).toBe(429);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    expect((await request(server).get('/verify').set(authHeader(b))).status).toBe(204);
  });

  it('charges a request by the route the ingress says it is for', async () => {
    const server = gateApp({ ...roomy, userPoints: 30 });
    const user = await createTestUser('gate-cost');
    const pdf = () =>
      request(server).get('/verify').set(authHeader(user)).set('X-Forwarded-Uri', '/export_pdf');

    expect((await pdf()).status).toBe(204); // 20 points of 30
    expect((await pdf()).status).toBe(429); // 20 more do not fit
  });

  it('caps one address, so a flood without a token stops at the door', async () => {
    const server = gateApp({ ...roomy, ipPoints: 3 });
    const statuses: number[] = [];

    for (let i = 0; i < 5; i += 1) {
      statuses.push((await request(server).get('/verify')).status);
    }

    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });
});

describe('GET /api/auth/verify on the real app', () => {
  it('answers 401 without a token', async () => {
    expect((await request(app).get('/api/auth/verify')).status).toBe(401);
  });

  it('is counted by its own quota, not by the API’s general one', async () => {
    const user = await createTestUser('gate-real');

    for (let i = 0; i < 5; i += 1) {
      const verify = await request(app).get('/api/auth/verify').set(authHeader(user));
      expect(verify.status).toBe(204);
      expect(verify.headers['ratelimit-limit']).toBeUndefined(); // the general limiter never saw it
    }
    // Any route under the general limiter (not /auth/me, which has its own since G-484).
    const folders = await request(app).get('/api/folders').set(authHeader(user));

    expect(folders.status).toBe(200);
    // 300 a minute for a signed-in user, and this is the first call the general limiter counts.
    expect(folders.headers['ratelimit-remaining']).toBe('299');
  });
});

describe('the norms without a login (G-774)', () => {
  const open: ScrapeGateOptions = { ...roomy, anonymous: { shortPoints: 3, shortWindowSeconds: 600, dayPoints: 5, otherShortPoints: 1000, otherDayPoints: 1000, globalPoints: 1000 } };
  // Each test its own address: the limiters count per address (`trust proxy` 1 reads the last hop's).
  // A gate in its own listening server, waited for: a request sent before it listens would race it.
  const openGate = async (options: ScrapeGateOptions): Promise<Server> => {
    const server = gateApp(options);
    if (!server.listening) await once(server, 'listening');
    return server;
  };
  const from = (server: Server, address: string, uri: string) =>
    request(server).get('/verify').set('X-Forwarded-For', address).set('X-Forwarded-Uri', uri).set('X-Forwarded-Method', 'POST');

  it('lets a reader with no credential read the norms, and nothing else', async () => {
    const server = await openGate(open);
    for (const route of ANONYMOUS_NORM_ROUTES) {
      // A fresh gate per route: the quota is not what this test is about.
      const answer = await from(await openGate(open), '198.51.100.1', route);
      expect(answer.status, `${route} ${JSON.stringify(answer.body)}`).toBe(204);
    }
    for (const route of ['/stream_article_text', '/fetch_tree', '/fetch_rubriche', '/fetch_decision', '/search_decisions', '/search_eu_case_law', '/search_corte_cost_massime', '/export_pdf', '/extract_citations', '/fetch_norm_links', '/fetch_all_data', '/fetch_brocardi_info', '/fetch_rassegne', '/fetch_measure', '/parse_query_batch', '/health/detailed']) {
      expect((await from(server, '198.51.100.2', route)).status, route).toBe(401);
    }
  });

  it('reads the route exactly as written: no escape, query, slash or dots reaches anything without a login', async () => {
    const server = await openGate(open);
    expect(anonymousPath('/fetch_norma_data?x=/fetch_decision')).toBe('/fetch_norma_data');
    for (const uri of ['/fetch_norma_data/../fetch_decision', '/fetch_decision/..%2Ffetch_norma_data', '/fetch_decision?/fetch_norma_data', '/%2e%2e/fetch_decision', '//fetch_decision', '//fetch_norma_data', '/fetch%5Fnorma_data', '/fetch_norma_data/', '/FETCH_NORMA_DATA', '/fetch_norma_data%2F..%2Ffetch_decision', '/export%5Fpdf']) {
      expect((await from(server, '198.51.100.3', uri)).status, uri).toBe(401);
    }
    expect((await from(server, '198.51.100.3', '/fetch_norma_data?x=1')).status).toBe(204);
  });

  it('answers 429 «anonymous_limit» past the short window, and past the day', async () => {
    const short = await openGate(open);
    for (let i = 0; i < 3; i += 1) expect((await from(short, '198.51.100.4', '/fetch_article_text')).status).toBe(204);
    const over = await from(short, '198.51.100.4', '/fetch_article_text');
    expect(over.status).toBe(429);
    expect(over.body.code).toBe('anonymous_limit');
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    // Another address has its own.
    expect((await from(short, '198.51.100.5', '/fetch_article_text')).status).toBe(204);

    const day = await openGate({ ...roomy, anonymous: { shortPoints: 100, shortWindowSeconds: 600, dayPoints: 2, otherShortPoints: 1000, otherDayPoints: 1000, globalPoints: 1000 } });
    for (let i = 0; i < 2; i += 1) expect((await from(day, '198.51.100.6', '/fetch_article_text')).status).toBe(204);
    const tired = await from(day, '198.51.100.6', '/fetch_article_text');
    expect(tired.status).toBe(429);
    expect(tired.body.code).toBe('anonymous_limit');
  });

  it('never reads a credential that fails as «not signed in»: a wrong token, a session cookie that is over', async () => {
    const server = await openGate(open);
    expect((await from(server, '198.51.100.7', '/fetch_norma_data').set('Authorization', 'Bearer nonsense')).status).toBe(401);
    const user = await createTestUser('gate-anon-ended');
    await prisma.webSession.deleteMany({ where: { userId: user.id } });
    expect((await from(server, '198.51.100.7', '/fetch_norma_data').set(cookieOnly(user))).status).toBe(401);
  });

  it('counts an article opened as a reading, and the other requests on a wider cap of their own (Guglielmo 13/12)', async () => {
    expect([...ANONYMOUS_READING_ROUTES].sort()).toEqual(['/fetch_article_text', '/fetch_recitals']);
    const server = await openGate({ ...roomy, anonymous: { shortPoints: 2, shortWindowSeconds: 600, dayPoints: 100, otherShortPoints: 3, otherDayPoints: 100, globalPoints: 1000 } });
    // The search field and the act's data spend nothing of the two readings.
    for (const route of ['/parse_query', '/fetch_norma_data', '/fetch_alias_catalog']) expect((await from(server, '198.51.100.10', route)).status, route).toBe(204);
    expect((await from(server, '198.51.100.10', '/fetch_article_text')).status).toBe(204);
    expect((await from(server, '198.51.100.10', '/fetch_recitals')).status).toBe(204);
    expect((await from(server, '198.51.100.10', '/fetch_article_text')).status).toBe(429);
    // The wider cap is spent too, and says the same limit.
    const other = await from(server, '198.51.100.10', '/parse_query');
    expect(other.status).toBe(429);
    expect(other.body.code).toBe('anonymous_limit');
  });

  it('counts an IPv6 address by its /64, so walking through one subscriber\'s addresses multiplies nothing', async () => {
    expect(addressKey('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(addressKey('::ffff:198.51.100.1')).toBe('198.51.100.1');
    expect(addressKey('198.51.100.1')).toBe('198.51.100.1');
    const server = await openGate(open);
    for (const suffix of ['1', '2', '3']) expect((await from(server, `2001:db8:9:9::${suffix}`, '/fetch_article_text')).status).toBe(204);
    expect((await from(server, '2001:db8:9:9::4', '/fetch_article_text')).status).toBe(429);
  });

  it('caps every reader without a login together, whatever their addresses', async () => {
    const server = await openGate({ ...roomy, anonymous: { shortPoints: 100, shortWindowSeconds: 600, dayPoints: 100, otherShortPoints: 1000, otherDayPoints: 1000, globalPoints: 2 } });
    expect((await from(server, '198.51.100.11', '/parse_query')).status).toBe(204);
    expect((await from(server, '198.51.100.12', '/parse_query')).status).toBe(204);
    const capped = await from(server, '198.51.100.13', '/parse_query');
    expect(capped.status).toBe(429);
    expect(capped.body.code).toBe('anonymous_limit');
  });

  it('keeps a signed-in reader on their own quota, not the address\'s', async () => {
    const user = await createTestUser('gate-anon-user');
    const server = await openGate({ ...roomy, anonymous: { shortPoints: 1, shortWindowSeconds: 600, dayPoints: 1, otherShortPoints: 1000, otherDayPoints: 1000, globalPoints: 1 } });
    for (let i = 0; i < 3; i += 1) {
      expect((await from(server, '198.51.100.8', '/fetch_norma_data').set(authHeader(user))).status).toBe(204);
      expect((await from(server, '198.51.100.8', '/fetch_decision').set(bearerHeader(user))).status).toBe(204);
    }
  });

  it('reads nothing without a login when the reading is shut (no `anonymous`)', async () => {
    expect((await from(await openGate(roomy), '198.51.100.9', '/fetch_norma_data')).status).toBe(401);
  });
});
