import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceUnavailable, postLegalApi } from '../../src/norms/resolveReference';

// A source that refused the API is left alone for a while (services/visualex, source_pause.py): the
// answer says until when, and the person is told in Rome's time.
const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
afterEach(() => { vi.unstubAllGlobals(); });

describe('a source in pause after a refusal', () => {
  it.each([
    ['a law', { error: 'x', code: 'source_refused', retry_at: '2026-12-24T11:40:00Z' }, '12:40'],
    ['a decision, in summer time', { esito: 'fonte_non_raggiungibile', fonte: 'cassazione', riprova_alle: '2026-07-01T11:40:00Z' }, '13:40'],
  ])('is unavailable until the time the API gives: %s', async (_what, body, at) => {
    answer(503, body);
    const error = await postLegalApi('/x', {}).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(SourceUnavailable);
    expect((error as SourceUnavailable).copy).toBe(`La fonte in questo momento rifiuta le richieste: riprova dopo le ${at}.`);
  });

  it('sends the person to the official site when its reading is suspended', async () => {
    answer(503, { esito: 'fonte_non_raggiungibile', fonte: 'giustizia_amministrativa', sospesa: true });
    const error = await postLegalApi('/x', {}).then(() => null, (e: unknown) => e);
    expect((error as SourceUnavailable).copy).toBe('La lettura automatica di questa fonte è sospesa: cerca il testo sul sito ufficiale.');
  });

  it.each([
    [503, { esito: 'fonte_non_raggiungibile', fonte: 'cassazione' }],
    [503, { esito: 'fonte_non_raggiungibile', riprova_alle: 'presto <b>' }],
    [503, { esito: 'fonte_non_raggiungibile', riprova_alle: '2026-99-99T99:99:99Z' }],
    [200, { riprova_alle: '2026-12-24T11:40:00Z' }],
  ])('leaves any other answer as it is: %s %j', async (status, body) => {
    answer(status, body);
    expect(await postLegalApi('/x', {})).toEqual({ status, data: body });
  });
});
