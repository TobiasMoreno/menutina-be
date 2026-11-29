import 'dotenv/config';
import { parseArgs } from 'node:util';
import { createDb } from '../dist/db/client.js';
import {
  expiry,
  normalizeEmail,
} from '../dist/invitations/domain/invitation.js';
// Operación de quien administra la base: crea una invitación (por ejemplo, el primer ADMIN).
// Uso: pnpm invite -- --email persona@dominio --role ADMIN --days 14
const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    role: { type: 'string', default: 'USER' },
    days: { type: 'string', default: '14' },
  },
});
if (!values.email) throw new Error('Indicá --email.');
if (!['USER', 'ADMIN'].includes(values.role)) throw new Error('Rol inválido.');
if (!process.env.DATABASE_URL) throw new Error('Falta DATABASE_URL.');
const db = createDb(process.env.DATABASE_URL);
try {
  const invitation = await db.$transaction(async (tx) => {
    const created = await tx.betaInvitation.create({
      data: {
        email: normalizeEmail(values.email),
        role: values.role,
        expiresAt: expiry(new Date(), Number(values.days)),
      },
      select: { id: true, role: true, expiresAt: true },
    });
    await tx.auditLog.create({
      data: {
        actorId: null,
        action: 'invitation.created',
        targetType: 'invitation',
        targetId: created.id,
      },
    });
    return created;
  });
  console.log(
    'Invitación ' +
      invitation.role +
      ' creada, vence ' +
      invitation.expiresAt.toISOString(),
  );
} catch (error) {
  if (error?.code === 'P2002')
    throw new Error('Ya existe una invitación pendiente para ese email.', {
      cause: error,
    });
  throw error;
} finally {
  await db.$disconnect();
}
