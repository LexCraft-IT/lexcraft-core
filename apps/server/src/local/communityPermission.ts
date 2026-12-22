import express, { Router, type Request, type Response } from 'express';
import type { AccessHolder } from './access';

/** The key of `_lexcraft_meta` that keeps a withdrawal of the permission to publish. */
export const WITHDRAWN_KEY = 'community_write_withdrawn';
const WEB_HEADER = 'x-visualex-client';

/**
 * Whether the app may publish in the community (G-850, spec 2026-12-22-app-community-writes-design §4). The yes is not
 * kept here: it is the token's `community:write`, given on the web's page. The no is: «Togli il permesso» holds at once,
 * without the network too, and across launches.
 *
 * - `null`: nothing withdrawn here; the token decides.
 * - `pending`: withdrawn here, LexCraft online not told yet. Nothing is published, whatever the token says, and each new
 *   token tries again to tell it (a withdrawal may be repeated by the app on its own; a publication never is).
 * - `done`: withdrawn there too. From then on a renewed token no longer holds the scope: one that does comes from a new
 *   consent, and lifts the block.
 */
type Withdrawn = 'pending' | 'done' | null;

export interface CommunityPermissionOptions {
  access: AccessHolder;
  /** Tells LexCraft online, with this token: true once it has confirmed (or the connection is gone there). */
  withdrawOnline: (token: string) => Promise<boolean>;
  save: (value: string) => Promise<void>;
  /** What the last launch kept. */
  kept: string | null;
}

export class CommunityPermission {
  private withdrawn: Withdrawn;
  /** A token not to be believed again: the one in hand when the permission was withdrawn, or refused online. */
  private distrusted: string | null = null;
  private telling: Promise<boolean> | null = null;

  constructor(private readonly options: CommunityPermissionOptions) {
    this.withdrawn = options.kept === 'pending' || options.kept === 'done' ? options.kept : null;
    options.access.onSet(() => void this.onToken());
    // Signed out: the shell gives the whole connection back, the permission with it. Nothing is left to tell, and a new
    // consent after a new sign-in must not be undone by the old withdrawal.
    options.access.onClear(() => {
      if (this.withdrawn !== 'pending') return;
      this.withdrawn = 'done';
      void options.save('done').catch(() => undefined);
    });
    // A token that came with the launch line, before this was made.
    void this.onToken();
  }

  /** Whether a write may go now: the token in hand holds the scope and nothing was withdrawn. */
  holds(): boolean {
    const held = this.options.access.current();
    return this.withdrawn === null && held.ok && held.token !== this.distrusted && this.options.access.mayPublish();
  }

  /** LexCraft online refused the token in hand for want of the permission. */
  refused(): void {
    const held = this.options.access.current();
    if (held.ok) this.distrusted = held.token;
  }

  /** «Togli il permesso»: blocked at once, kept, then told. True when LexCraft online has confirmed. */
  async withdraw(): Promise<boolean> {
    this.withdrawn = 'pending';
    await this.options.save('pending');
    return this.tell();
  }

  /**
   * Before the lawyer goes to the web's page to give the permission: a withdrawal still to be told is told first, or the
   * next token would tell it after the new consent and undo it. False when it could not be.
   */
  async readyForConsent(): Promise<boolean> {
    return this.withdrawn === 'pending' ? this.tell() : true;
  }

  private tell(): Promise<boolean> {
    this.telling ??= (async () => {
      const held = this.options.access.current();
      if (!held.ok) return false;
      if (!(await this.options.withdrawOnline(held.token).catch(() => false))) return false;
      this.distrusted = held.token;
      this.withdrawn = 'done';
      await this.options.save('done');
      return true;
    })().finally(() => { this.telling = null; });
    return this.telling;
  }

  private async onToken(): Promise<void> {
    if (this.withdrawn === 'pending') {
      await this.tell().catch(() => undefined);
      return;
    }
    const held = this.options.access.current();
    if (this.withdrawn === 'done' && held.ok && held.token !== this.distrusted && this.options.access.mayPublish()) {
      this.withdrawn = null;
      await this.options.save('').catch(() => undefined);
    }
  }
}

/**
 * The page's part (Impostazioni → Dati e privacy, and the reader's «Continua nel browser»), behind the window's guards:
 * - `POST /api/local/community/withdraw`: 200 `{ confirmed }`; the block holds either way;
 * - `POST /api/local/community/allow`: the shell opens the web's page (`reason=user`), where the box is. 503
 *   `network_needed` while an earlier withdrawal cannot be told. It gives no permission by itself.
 */
export function communityPermissionRoutes(permission: CommunityPermission, access: AccessHolder, freshToken: () => Promise<unknown>): Router {
  const router = Router();
  const fromPage = (req: Request, res: Response): boolean => {
    if (req.header(WEB_HEADER) === 'web') return true;
    res.status(403).json({ code: 'csrf_refused' });
    return false;
  };
  router.use('/api/local/community', express.json({ limit: '1kb' }));
  router.post('/api/local/community/withdraw', async (req, res) => {
    if (!fromPage(req, res)) return;
    let confirmed = await permission.withdraw();
    // A token past its time: the block holds already; a renewal (which `onToken` uses too) may let it be told now.
    if (!confirmed) {
      await freshToken();
      confirmed = await permission.readyForConsent();
    }
    res.json({ confirmed });
  });
  router.post('/api/local/community/allow', async (req, res) => {
    if (!fromPage(req, res)) return;
    if (!(await permission.readyForConsent())) {
      await freshToken();
      if (access.renewalMayCome() && !(await permission.readyForConsent())) {
        return void res.status(503).json({ code: 'network_needed' });
      }
    }
    access.signInAsked();
    res.status(202).json({});
  });
  return router;
}
