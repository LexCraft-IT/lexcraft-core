import { describe, it, expect } from 'vitest';
import { promoteRequestSchema } from '../../../src/schemas/merlt/contrib';
import {
  articleViewedRequestSchema,
  citationClickedRequestSchema,
  dossierBookmarkRequestSchema,
  highlightAnnotationRequestSchema,
} from '../../../src/schemas/merlt/events';
import { ingestRequestSchema, MAX_ARTICLE_URN } from '../../../src/schemas/merlt/graph';

const uuid = '11111111-1111-1111-1111-111111111111';
const ok = 'urn:nir:stato:codice.civile:1942-03-16;262~art2043';

/** The requests that carry an article's address, by the field that does. */
const requests = {
  'graph/ingest': (urn: string) => ingestRequestSchema.safeParse({ urn }),
  'article-viewed': (urn: string) => articleViewedRequestSchema.safeParse({ articleUrn: urn, dwellMs: 1, scrollMaxPct: 1, sessionId: uuid }),
  'highlight-annotation': (urn: string) => highlightAnnotationRequestSchema.safeParse({ kind: 'highlight', anchorText: 'a', startOffset: 0, articleUrn: urn }),
  'dossier-bookmark': (urn: string) => dossierBookmarkRequestSchema.safeParse({ kind: 'bookmark', articleUrn: urn }),
  'citation-clicked, source': (urn: string) => citationClickedRequestSchema.safeParse({ sourceArticleUrn: urn, targetArticleUrn: null, citationText: 'a' }),
  'citation-clicked, target': (urn: string) => citationClickedRequestSchema.safeParse({ sourceArticleUrn: ok, targetArticleUrn: urn, citationText: 'a' }),
};

describe("an article's address has a limit", () => {
  it.each(Object.entries(requests))('%s', (_name, parse) => {
    expect(parse(ok).success).toBe(true);
    expect(parse(ok.padEnd(MAX_ARTICLE_URN, 'a')).success).toBe(true);
    expect(parse(ok.padEnd(MAX_ARTICLE_URN + 1, 'a')).success).toBe(false);
  });
});

describe("a proposal's article address fits MERL-T's column", () => {
  const words = { nome: 'a', tipo: 'a', descrizione: 'a', fonte: 'a', attested: true };
  const proposals = {
    entity: (urn: string) => promoteRequestSchema.safeParse({ ...words, candidateType: 'entity', articleUrn: urn }),
    relation: (urn: string) => promoteRequestSchema.safeParse({ ...words, candidateType: 'relation', articleUrn: urn, sourceUrn: ok, targetEntityId: ok, tipoRelazione: 'a' }),
  };
  it.each(Object.entries(proposals))('%s', (_name, parse) => {
    expect(parse(ok.padEnd(300, 'a')).error?.issues ?? []).toEqual([]);
    expect(parse(ok.padEnd(301, 'a')).success).toBe(false);
  });
});
