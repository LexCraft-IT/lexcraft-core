import bcrypt from 'bcryptjs';
import { prisma } from '../src/lib/prisma';
async function main() {
  const password = await bcrypt.hash('prova-prova-1', 10);
  const make = (username: string, extra = {}) => prisma.user.upsert({ where: { username }, update: {}, create: { email: `${username}@prova.local`, username, password, isVerified: true, isActive: true, ...extra } });
  const me = await make('prova-guglielmo', { lingoValidatore: true, forumModerator: true });
  const other = await make('prova-autrice');
  await prisma.forumProfile.upsert({ where: { userId: other.id }, update: {}, create: { userId: other.id, identity: 'pseudonym', pseudonym: '[PROVA] Ulpiana', qualification: 'studente' } });
  const v2 = await prisma.lingoTestoVersione.findFirstOrThrow({ where: { chiave: 'PROPOSTA_SCHEDA' }, orderBy: { versione: 'desc' } });
  const base = { autoreId: other.id, materia: 'DIRITTO_CIVILE' as const, propostaTestoId: v2.id, senzaDatiPersonaliIl: new Date() };
  await prisma.lingoCard.createMany({ data: [
    { ...base, istituto: '[PROVA] Risoluzione', stato: 'VALIDATA', domanda: 'Quando si può chiedere la risoluzione del contratto per inadempimento?', risposta: 'Quando l’inadempimento di una parte non è di scarsa importanza (art. 1455 c.c.).' },
    { ...base, istituto: '[PROVA] Risoluzione', stato: 'PROPOSTA_COMMUNITY', formato: 'VERO_FALSO', vero: false, domanda: 'Si può risolvere il contratto anche per un inadempimento di scarsa importanza.', risposta: 'Falso: l’art. 1455 c.c. lo esclude.' },
    { ...base, istituto: '[PROVA] Caparra', stato: 'PROPOSTA_COMMUNITY', formato: 'COMPLETAMENTO', domanda: 'La caparra [[confirmatoria]] è disciplinata dall’art. [[1385]] c.c.', risposta: 'La caparra confirmatoria è disciplinata dall’art. 1385 c.c.' },
  ] });
  console.log('ok', me.id);
}
main().finally(() => prisma.$disconnect());
