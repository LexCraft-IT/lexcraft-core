import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../src/lib/db';
import { prisma } from '../../src/lib/prisma';
import { authenticate } from '../../src/middleware/auth';
import { MerltServerError } from '../../src/services/merlt/merltClient';
import { errorForLog } from '../../src/utils/errorForLog';
import { generateAccessToken } from '../../src/utils/jwt';

/** What a caught error leaves in the log: its kind, code and status, never its message nor what it carries. */
const PRIVATE = 'mario.rossi@example.test';

describe('errorForLog', () => {
  it('drops the arguments a Prisma error quotes, and keeps its code', () => {
    const invalid = new Prisma.PrismaClientValidationError(`Invalid invocation: { email: "${PRIVATE}" }`, { clientVersion: '7' });
    expect(errorForLog(invalid)).toBe('PrismaClientValidationError');
    const unreachable = new Prisma.PrismaClientKnownRequestError(`Can't reach database server at ${PRIVATE}`, { code: 'P1001', clientVersion: '7' });
    expect(errorForLog(unreachable)).toBe('PrismaClientKnownRequestError, code P1001');
  });

  it('drops the command a Redis error carries: a limiter key holds the caller\'s address', () => {
    const reply = Object.assign(new Error('ERR boom'), { name: 'ReplyError', command: { name: 'eval', args: ['rl:anon:203.0.113.7'] } });
    expect(errorForLog(reply)).toBe('ReplyError');
  });

  it('drops the answer a MERL-T error quotes, and keeps its status', () => {
    expect(errorForLog(new MerltServerError(`MERL-T 502 on /x: ${PRIVATE}`, 502))).toBe('MerltServerError, status 502');
  });

  it('stays on one line, and never prints a thrown value that is not an Error', () => {
    expect(errorForLog(new Error(`one\ntwo ${PRIVATE}`))).toBe('Error');
    expect(errorForLog(PRIVATE)).toBe('a thrown string, not an Error');
  });
});

describe('the log of a session check the database could not answer', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names the failure, not the message', async () => {
    vi.spyOn(prisma.user, 'findUnique').mockRejectedValueOnce(new Error(`query on ${PRIVATE}`));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const req = { headers: { authorization: `Bearer ${generateAccessToken('user-1', 'user@example.test', 0)}` } };
    await authenticate(req as unknown as Request, res as unknown as Response, vi.fn());
    expect(res.status).toHaveBeenCalledWith(503);
    expect(error.mock.calls).toEqual([['authenticate: could not load the user:', 'Error']]);
  });
});

describe('the server\'s sources', () => {
  // Run by hand at a terminal, never by the server.
  const COMMANDS = ['importLingoCards.ts', 'importLingoTracce.ts', 'legacy-practices.ts', 'reset-admin-password.ts', 'seed.ts'].map((name) => join('utils', name));
  const src = join(__dirname, '../../src');

  it('log no caught error whole, nor its message', () => {
    const offenders: string[] = [];
    for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      const name = relative(src, path);
      if (!entry.isFile() || !name.endsWith('.ts') || name.startsWith('generated') || COMMANDS.includes(name)) continue;
      // A call may span lines: from `console.x(` to the statement's end.
      for (const [call] of readFileSync(path, 'utf8').matchAll(/console\.(?:error|warn|info|log)\([\s\S]*?\);?\n/g)) {
        if (/\b(?:err|error|e|\w+Err)\.message\b|,\s*(?:err|error|e|\w+Err)\s*\)/.test(call)) offenders.push(`${name}: ${call.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
