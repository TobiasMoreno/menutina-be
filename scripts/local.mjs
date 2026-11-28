import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { generateKeyPair, exportJWK } from 'jose';

const command = process.argv[2];
if (!['start', 'stop', 'status'].includes(command))
  throw new Error('Operación local desconocida.');
const dir = '.local/supabase';
const network = 'menutina-local-loopback';
if (command === 'start') {
  const networkInfo = () =>
    spawnSync(
      'docker',
      ['network', 'inspect', network, '--format', '{{json .Options}}'],
      { encoding: 'utf8' },
    );
  if (networkInfo().status !== 0) {
    const created = spawnSync(
      'docker',
      [
        'network',
        'create',
        '--opt',
        'com.docker.network.bridge.host_binding_ipv4=127.0.0.1',
        network,
      ],
      { stdio: 'inherit' },
    );
    if (created.status !== 0)
      throw new Error('No se pudo crear la red Docker local.');
  }
  if (
    JSON.parse(networkInfo().stdout)[
      'com.docker.network.bridge.host_binding_ipv4'
    ] !== '127.0.0.1'
  )
    throw new Error('La red de desarrollo debe publicar sólo en loopback.');
  await mkdir(dir, { recursive: true });
  const hasId = Boolean(process.env.GOOGLE_CLIENT_ID);
  if (hasId !== Boolean(process.env.GOOGLE_CLIENT_SECRET))
    throw new Error('Configurá ambas credenciales Google.');
  const template = (await readFile('supabase/config.toml', 'utf8')).replaceAll(
    '\r\n',
    '\n',
  );
  const config = hasId
    ? template.replace(
        '[auth.external.google]\nenabled = false',
        '[auth.external.google]\nenabled = true',
      )
    : template;
  await writeFile(dir + '/config.toml', config);
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const key = {
    ...(await exportJWK(privateKey)),
    kid: randomUUID(),
    alg: 'ES256',
    use: 'sig',
    key_ops: ['sign', 'verify'],
  };
  try {
    await writeFile(dir + '/signing_keys.json', JSON.stringify([key]), {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}
const result = spawnSync(
  process.execPath,
  [
    'node_modules/supabase/dist/supabase.js',
    command,
    '--network-id',
    network,
    '--workdir',
    '.local',
  ],
  { stdio: ['inherit', 'ignore', 'inherit'] },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
if (result.status === 0)
  console.log('Supabase local: ' + command + ' completado.');
