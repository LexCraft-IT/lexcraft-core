/**
 * Imported by a test file that never reads or writes the test database (a pure one: bytes, text, functions). The
 * setup's `beforeEach` then does not empty every table before each of its tests: on the desktop app's encrypted local
 * file, on a slow runner (Windows), that emptying alone took over the 30 s hook limit for a file of pure tests, which
 * failed the run for nothing a test did. Each test file runs in a fork of its own (`vitest.config.mts`), so the mark is
 * this file's and no other's. A file that touches the database must never import this.
 */
(globalThis as { __lexcraftNoDatabase?: boolean }).__lexcraftNoDatabase = true;

export {};
