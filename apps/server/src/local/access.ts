/**
 * The access the desktop app's shell gives the local server for the sources (G-659): a short-lived token, held in
 * memory only, and the one line the server writes when it needs another. The contract is in `src/local/main.ts`'s
 * header; the forwarding that uses it is `src/local/sources.ts`.
 */

/** A token is usable until this long before it expires: a request that starts now must find it valid upstream. */
export const USABLE_MARGIN_MS = 30_000;
/** At most one `LEXCRAFT_ACCESS_NEEDED` line in this window; the later ones are dropped. */
export const NEEDED_WINDOW_MS = 5_000;

/**
 * Why a token is asked for. `quiet` is the glosse's (contract §7.3): the shell renews with the refresh token it holds,
 * and never opens a sign-in for it. A shell that does not know it ignores the line.
 */
export type NeededReason = 'missing' | 'expired' | 'refused' | 'quiet';
/**
 * How long a lawyer's request without a usable token waits for the shell's answer to `LEXCRAFT_ACCESS_NEEDED` (G-678
 * §6 #4): the shell renews only when a search needs it, so the first search after a pause waits for one renewal
 * instead of failing. A sign-in takes longer: the request then answers its 503 and the page asks again later.
 */
export const ACCESS_WAIT_MS = 8_000;
/** The lawyer's own «Collega» in the page (contract §7.2): throttled on its own, at most one per this window. */
export const USER_NEEDED_WINDOW_MS = 2_000;

/** The page's asks to open a page of LexCraft online in the system browser: at most one per this window. */
export const OPEN_WEB_WINDOW_MS = 1_000;

/** The longest path the page may ask to open online. */
export const OPEN_WEB_MAX_LENGTH = 512;

/**
 * A path of LexCraft online the page may ask the shell to open (Guglielmo 13/12: any page of the web, the origin's
 * constraint kept): a string of printable ASCII, no space or backslash, starting with one `/` (never `//`, which a
 * browser reads as another host), at most `OPEN_WEB_MAX_LENGTH` characters. The page percent-encodes anything else.
 * Null for anything else; the shell checks it again before it joins it to the origin.
 */
export function webPagePath(path: unknown): string | null {
  if (typeof path !== 'string' || path.length < 1 || path.length > OPEN_WEB_MAX_LENGTH) return null;
  if (!/^\/(?![/\\])[\x21-\x7e]*$/.test(path) || path.includes('\\')) return null;
  return path;
}

/** The scope that lets the app read the community's glosse (G-659, glosse (b)). */
export const COMMUNITY_READ_SCOPE = 'community:read';
/** The scope that lets the app publish in the community (G-850), given only by the box on the web's page. */
export const COMMUNITY_WRITE_SCOPE = 'community:write';

export type AccessLine = { kind: 'set'; token: string; expires: number; scopes: string[] } | { kind: 'clear' };

/**
 * One stdin line after the launch line: `access=<token> expires=<unix seconds>`, optionally followed by
 * ` scopes=<scope>[,<scope>…]` (contract §7.1; each scope `[a-z:]+`, at most 8; without it, `sources:read` only), or
 * `access=` alone (signed out). The token is base64url, at most 512 characters. Anything else is null.
 */
export function parseAccessLine(line: string): AccessLine | null {
  const text = line.trim();
  if (text === 'access=') return { kind: 'clear' };
  const match = /^access=([A-Za-z0-9_-]{1,512}) expires=(\d{1,15})(?: scopes=([a-z:]{1,40}(?:,[a-z:]{1,40}){0,7}))?$/.exec(text);
  if (!match) return null;
  const expires = Number(match[2]);
  if (!Number.isSafeInteger(expires)) return null;
  const scopes = match[3] ? [...new Set(match[3].split(','))] : ['sources:read'];
  return { kind: 'set', token: match[1], expires, scopes };
}

/**
 * The online origin the shell names in LEXCRAFT_ONLINE_ORIGIN: https, a host and nothing else. Returns the origin, or
 * null (the server then answers as it did before G-659). Never a default, never another variable.
 */
export function parseOnlineOrigin(value: string | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
  return url.origin;
}

/**
 * What main.ts does with its environment: the origin to forward to, or null with the warning to write on stderr. A
 * process told not to verify TLS certificates does not forward: the token would go to whoever answers.
 */
export function onlineFromEnv(env: NodeJS.ProcessEnv): { origin: string | null; warning: string | null } {
  if (!env.LEXCRAFT_ONLINE_ORIGIN) return { origin: null, warning: null };
  const origin = parseOnlineOrigin(env.LEXCRAFT_ONLINE_ORIGIN);
  if (!origin) return { origin: null, warning: 'LEXCRAFT_ONLINE_ORIGIN is not an https origin: the sources stay offline' };
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    return { origin: null, warning: 'NODE_TLS_REJECT_UNAUTHORIZED=0: the sources stay offline (a token is never sent without certificate checks)' };
  }
  return { origin, warning: null };
}

export type Access = { ok: true; token: string } | { ok: false; reason: 'missing' | 'expired' };

export interface AccessHolderOptions {
  /** Writes a line to the shell (stdout, newline included). */
  write: (line: string) => void;
  now?: () => number;
}

/** The token, its time and the throttled request for another. Nothing here is ever logged or written to a file. */
export class AccessHolder {
  private token: string | null = null;
  private expiresAtMs = 0;
  private lastNeededAt = Number.NEGATIVE_INFINITY;
  /** The glosse's own window: a quiet ask never swallows a search's, which may open the sign-in. */
  private lastQuietNeededAt = Number.NEGATIVE_INFINITY;
  private lastUserNeededAt = Number.NEGATIVE_INFINITY;
  private lastOpenWebAt = Number.NEGATIVE_INFINITY;
  private scopes: string[] = [];
  private readonly write: (line: string) => void;
  private readonly now: () => number;
  private readonly onSetListeners: Array<() => void> = [];
  private readonly onClearListeners: Array<() => void> = [];
  private readonly waiters = new Set<() => void>();
  /** The shell said `access=`: the lawyer signed out, and no renewal will come until a new sign-in. */
  private signedOut = false;

  constructor({ write, now = Date.now }: AccessHolderOptions) {
    this.write = write;
    this.now = now;
  }

  set(token: string, expiresUnixSeconds: number, scopes: string[] = ['sources:read']): void {
    this.token = token;
    this.expiresAtMs = expiresUnixSeconds * 1000;
    this.scopes = [...scopes];
    this.signedOut = false;
    this.wake();
    for (const listener of this.onSetListeners) {
      try {
        listener();
      } catch {
        // A listener's trouble (warming a connection, say) never touches the token.
      }
    }
  }

  /** Called at each new token (the forwarder warms its connection then: 2b). */
  onSet(listener: () => void): void {
    this.onSetListeners.push(listener);
  }

  clear(): void {
    this.token = null;
    this.expiresAtMs = 0;
    this.scopes = [];
    this.signedOut = true;
    this.wake();
    for (const listener of this.onClearListeners) listener();
  }

  /** Called when the shell says the account is signed out (its connection is given back there). */
  onClear(listener: () => void): void {
    this.onClearListeners.push(listener);
  }

  /**
   * Whether a request without a usable token may wait for the shell: before the first token of this launch (the shell
   * renews only when asked) and once the held one is past its time; never after the lawyer signed out.
   */
  renewalMayCome(): boolean {
    return !this.signedOut;
  }

  private wake(): void {
    const waiting = [...this.waiters];
    this.waiters.clear();
    for (const resolve of waiting) resolve();
  }

  /**
   * What `current()` says after the shell's next line (a token, or signed out), or after `ms`, or as soon as `signal`
   * aborts (the web gave up): never longer. Several requests may wait at once; one line answers them all.
   */
  waitForChange(ms: number, signal?: AbortSignal): Promise<{ access: Access; answered: boolean }> {
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      const finish = (answered: boolean) => () => {
        clearTimeout(timer);
        this.waiters.delete(onLine);
        signal?.removeEventListener('abort', onGone);
        resolve({ access: this.current(), answered });
      };
      // `answered`: the shell wrote a line meanwhile. Without one, the renewal did not come in time (no network, the
      // online server slow): the caller says the network is needed, not that the lawyer must sign in.
      const onLine = finish(true);
      const onGone = finish(false);
      if (signal?.aborted) return onGone();
      timer = setTimeout(onGone, ms);
      timer.unref?.();
      this.waiters.add(onLine);
      signal?.addEventListener('abort', onGone, { once: true });
    });
  }

  /** Whether the held token, usable, may read the glosse (contract §7.3: what `GET /api/local/online` says). */
  readsGlosse(): boolean {
    return this.current().ok && this.scopes.includes(COMMUNITY_READ_SCOPE);
  }

  /** Whether the held token was granted the publishing (its time apart: `current()` says that). */
  mayPublish(): boolean {
    return this.scopes.includes(COMMUNITY_WRITE_SCOPE);
  }

  /**
   * The page asked to open a path of LexCraft online (`POST /api/local/online/open`): the shell is told with one line,
   * `LEXCRAFT_OPEN_WEB path=<the path>`, at most one per `OPEN_WEB_WINDOW_MS`. The path is already checked
   * (`webPagePath`: printable ASCII, no space, so it is the line's last field as it stands); the origin is the shell's,
   * never the page's.
   */
  openWebAsked(path: string): boolean {
    const at = this.now();
    if (at - this.lastOpenWebAt < OPEN_WEB_WINDOW_MS) return false;
    this.lastOpenWebAt = at;
    this.write(`LEXCRAFT_OPEN_WEB path=${path}\n`);
    return true;
  }

  /** The lawyer pressed «Collega» (contract §7.2): the shell starts the sign-in at once. At most one per 2 s. */
  signInAsked(): void {
    const at = this.now();
    if (at - this.lastUserNeededAt < USER_NEEDED_WINDOW_MS) return;
    this.lastUserNeededAt = at;
    this.write('LEXCRAFT_ACCESS_NEEDED reason=user\n');
  }

  /** The token to send, or why there is none. A token past its usable time is kept until the shell replaces it. */
  current(): Access {
    if (this.token === null) return { ok: false, reason: 'missing' };
    if (this.now() >= this.expiresAtMs - USABLE_MARGIN_MS) return { ok: false, reason: 'expired' };
    return { ok: true, token: this.token };
  }

  /**
   * Tells the shell a token is needed, at most once per window whatever the reason; the glosse's `quiet` has a window
   * of its own, so that it never keeps a search from asking (a search may open the sign-in, a quiet ask never does).
   */
  needed(reason: NeededReason): void {
    const at = this.now();
    if (reason === 'quiet') {
      if (at - this.lastQuietNeededAt < NEEDED_WINDOW_MS || at - this.lastNeededAt < NEEDED_WINDOW_MS) return;
      this.lastQuietNeededAt = at;
    } else {
      if (at - this.lastNeededAt < NEEDED_WINDOW_MS) return;
      this.lastNeededAt = at;
    }
    this.write(`LEXCRAFT_ACCESS_NEEDED reason=${reason}\n`);
  }

  /**
   * Applies one stdin line. Returns false for a line that is not an access line; the caller warns, with nothing of the
   * line in the message (it may hold a token).
   */
  apply(line: string): boolean {
    const parsed = parseAccessLine(line);
    if (!parsed) return false;
    if (parsed.kind === 'clear') this.clear();
    else this.set(parsed.token, parsed.expires, parsed.scopes);
    return true;
  }
}
