import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';
import { createApp } from './app.js';
import { readConfig } from './config.js';
const config = readConfig();
const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: config.databaseUrl,
    connectionTimeoutMillis: 2500,
    statement_timeout: 2500,
  }),
});
const app = await createApp({
  ...config,
  docs: process.env.NODE_ENV === 'development',
  probe: async () => {
    await prisma.$transaction([
      prisma.user.findFirst({ select: { id: true } }),
      prisma.shoppingCategory.findFirst({ select: { code: true } }),
    ]);
  },
});
await app.listen(config.port, process.env.HOST ?? '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, async () => {
    await app.close();
    await prisma.$disconnect();
  });
