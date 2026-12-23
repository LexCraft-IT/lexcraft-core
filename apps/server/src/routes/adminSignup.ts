import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { requireAdmin } from '../middleware/admin';
import { hostLoad } from '../auth/hostLoad';
import { mailRoom, mailsPerDay, mailsToday } from '../auth/mailQuota';
import { SIGNUP_SETTINGS_ID, countSeats, forgetSignupStatus, readLimits, signupState } from '../auth/signupSeats';
import { alertsConfigured } from '../utils/ntfy';

/**
 * The seats, for an administrator (spec 2026-12-23-signup-seats-design §4): what is taken, the two limits, whether
 * sign-up is open and why not. Mounted on its own path with its own checks; never in the delegated table.
 */
const router = Router();
router.use(authenticate, requireAdmin);

async function answer() {
  const now = new Date();
  const [limits, seats, { closedBy }, mails, mailLeft] = await Promise.all([
    readLimits(), countSeats(), signupState(prisma, now), mailsToday(now), mailRoom('signup', now),
  ]);
  return {
    accounts: seats.accounts,
    unconfirmed: seats.unconfirmed,
    taken: seats.taken,
    seats: limits.seats,
    loadLimit: limits.loadLimit,
    load: hostLoad.reading(now.getTime()),
    mails,
    mailsPerDay: mailsPerDay(),
    open: closedBy.length === 0 && mailLeft,
    closedBy: mailLeft ? closedBy : [...closedBy, 'mail'],
    alerts: alertsConfigured(),
  };
}

router.get('/', async (_req, res) => {
  res.json(await answer());
});

const whole = (name: string, min: number, max: number) => {
  const message = `${name}: un numero intero da ${min} a ${max}, oppure vuoto.`;
  return z.number({ error: message }).int(message).min(min, message).max(max, message).nullable();
};
const limitsSchema = z.object({
  seats: whole('Posti', 0, 1_000_000),
  loadLimit: whole('Soglia di carico', 30, 400),
}).strict();

router.put('/', async (req, res) => {
  const limits = limitsSchema.parse(req.body);
  const data = { ...limits, updatedBy: req.user!.id, updatedAt: new Date() };
  await prisma.signupSettings.upsert({
    where: { id: SIGNUP_SETTINGS_ID }, create: { id: SIGNUP_SETTINGS_ID, ...data }, update: data,
  });
  forgetSignupStatus();
  res.json(await answer());
});

export default router;
