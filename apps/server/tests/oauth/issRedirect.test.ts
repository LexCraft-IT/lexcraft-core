import { describe, expect, it } from 'vitest';
import { withIss } from '../../src/oauth/issRedirect';

const ISSUER = 'http://localhost:3001';

describe('withIss', () => {
  it('adds iss to a redirect, after what is already there', () => {
    const target = new URL(withIss('http://127.0.0.1:33418/callback?error=invalid_request&state=s', ISSUER));
    expect([...target.searchParams.keys()]).toEqual(['error', 'state', 'iss']);
    expect(target.searchParams.get('iss')).toBe(ISSUER);
  });

  it('sets it once: an iss the target already carried, ours or a registered one, is replaced', () => {
    expect(new URL(withIss(`http://127.0.0.1:33418/callback?iss=${encodeURIComponent(ISSUER)}`, ISSUER)).searchParams.getAll('iss')).toEqual([ISSUER]);
    expect(new URL(withIss('http://127.0.0.1:33418/callback?iss=https%3A%2F%2Fevil.test', ISSUER)).searchParams.getAll('iss')).toEqual([ISSUER]);
  });

  it('writes it in the query, never in a fragment', () => {
    expect(withIss('http://127.0.0.1:33418/callback#part', ISSUER)).toBe(`http://127.0.0.1:33418/callback?iss=${encodeURIComponent(ISSUER)}#part`);
  });

  it('leaves alone what is not an absolute URL', () => {
    expect(withIss('/somewhere', ISSUER)).toBe('/somewhere');
  });
});
