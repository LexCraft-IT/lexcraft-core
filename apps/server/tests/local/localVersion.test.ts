import { describe, expect, it } from 'vitest';
import { localAbout, localVersion } from '../../src/local/sources';

// «Impostazioni → Informazioni» in the app (Guglielmo, 17 Dec 2026): the app's version and its parts, never «local».
describe('the local /version', () => {
  it('names the app\'s version, the day it was built and the core\'s, from the shell\'s environment and the bundle', () => {
    const about = localAbout({ LEXCRAFT_APP_VERSION: '0.4.2', LEXCRAFT_APP_BUILT: '2026-12-17' }, '1.83.2');
    expect(about).toEqual({ app: '0.4.2', built: '2026-12-17', core: '1.83.2', updates: false });
    const body = localVersion('local', about);
    // the product's version, which the users' notes are named after; the app's own is in `app`
    expect(body.version).toBe('1.83.2');
    expect(body.app).toEqual(about);
    // the online shape the web's settings read stays
    expect(typeof body.git.branch).toBe('string');
    expect(typeof body.git.commit.hash).toBe('string');
    expect(body.changelog).toEqual([]);
  });

  it('says that the app updates itself only when the shell says exactly so', () => {
    expect(localAbout({ LEXCRAFT_APP_UPDATES: '1' }, null).updates).toBe(true);
    for (const odd of ['0', 'true', '', ' 1']) expect(localAbout({ LEXCRAFT_APP_UPDATES: odd }, null).updates).toBe(false);
  });

  it('falls back to the caller\'s version without the core\'s, and echoes nothing that is not a version or a day', () => {
    expect(localVersion('local', localAbout({ LEXCRAFT_APP_VERSION: '0.4.2' }, '1.83.2')).version).toBe('1.83.2');
    expect(localVersion('local', localAbout({}, null)).version).toBe('local');
    expect(localAbout({ LEXCRAFT_APP_VERSION: '<script>', LEXCRAFT_APP_BUILT: 'ieri' }, 'x')).toEqual({ app: null, built: null, core: null, updates: false });
  });
});
