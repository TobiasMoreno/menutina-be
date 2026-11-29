import 'dotenv/config';
import { readConfig } from '../dist/config.js';
import { createDb } from '../dist/db/client.js';
import { createSupabaseAdmin } from '../dist/auth/infrastructure/supabase-admin.js';
import { AccountService } from '../dist/users/application/account.service.js';
import { PrismaAccountStore } from '../dist/users/infrastructure/prisma-account.store.js';
// Reintenta la eliminación en Supabase Auth de cuentas cuyos datos ya se purgaron.
const config = readConfig();
const db = createDb(config.databaseUrl);
try {
  const service = new AccountService(
    new PrismaAccountStore(db),
    createSupabaseAdmin(config.issuer, config.secretKey),
  );
  const result = await service.purgePending();
  console.log(
    'Purgas completadas: ' +
      result.completed +
      ', pendientes: ' +
      result.pending,
  );
  if (result.pending) process.exitCode = 1;
} finally {
  await db.$disconnect();
}
