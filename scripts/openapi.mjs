import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createApp } from '../dist/app.js';
import { contract } from '../dist/openapi.js';
const app = await createApp({
  issuer: 'http://127.0.0.1:55431/auth/v1',
  origin: 'http://127.0.0.1:5173',
  probe: async () => {},
  db: {},
  authAdmin: {},
  storage: {},
});
try {
  const file = 'openapi/openapi.json';
  const content = JSON.stringify(contract(app), null, 2) + '\n';
  if (process.argv.includes('--check')) {
    if ((await readFile(file, 'utf8')).replaceAll('\r\n', '\n') !== content)
      throw Error('Contrato desactualizado: pnpm api:export');
  } else {
    await mkdir('openapi', { recursive: true });
    await writeFile(file, content);
  }
} finally {
  await app.close();
}
