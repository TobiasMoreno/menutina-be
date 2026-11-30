import 'dotenv/config';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { createDb } from './db/client.js';
import { createSupabaseAdmin } from './auth/infrastructure/supabase-admin.js';
import { createSupabaseStorage } from './recipes/infrastructure/images.js';
const config = readConfig();
const db = createDb(config.databaseUrl);
const app = await createApp({
  ...config,
  db,
  authAdmin: createSupabaseAdmin(config.issuer, config.secretKey),
  storage: createSupabaseStorage(
    config.issuer.replace(/\/auth\/v1$/, '/storage/v1'),
    config.secretKey,
  ),
  docs: process.env.NODE_ENV === 'development',
  probe: async () => {
    await db.$transaction([
      db.user.findFirst({ select: { id: true } }),
      db.shoppingCategory.findFirst({ select: { code: true } }),
    ]);
  },
});
await app.listen(config.port, process.env.HOST ?? '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, async () => {
    await app.close();
    await db.$disconnect();
  });
