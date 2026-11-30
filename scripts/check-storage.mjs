import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import {
  createSupabaseStorage,
  sharpProcessor,
} from '../dist/recipes/infrastructure/images.js';
// Prueba el adaptador real contra Supabase Storage local con un objeto efímero.
const storageUrl = (
  process.env.SUPABASE_ISSUER ?? 'http://127.0.0.1:55431/auth/v1'
).replace(/\/auth\/v1$/, '/storage/v1');
const secret = process.env.SUPABASE_SECRET_KEY;
assert.ok(secret, 'Falta SUPABASE_SECRET_KEY');
const storage = createSupabaseStorage(storageUrl, secret);

// 1. Imagen sintética con EXIF re-codificada como en producción.
const original = await sharp({
  create: { width: 1200, height: 800, channels: 3, background: '#386641' },
})
  .withExif({ IFD0: { Artist: 'Persona de prueba' } })
  .jpeg()
  .toBuffer();
const webp = await sharpProcessor.toWebp(original, 1600);
assert.equal((await sharp(webp.bytes).metadata()).exif, undefined);

// 2. Crea el bucket privado si falta, sube, descarga, verifica y borra.
const path = 'checks/' + randomUUID() + '.webp';
await storage.put(path, webp.bytes, 'image/webp');
try {
  const read = await storage.get(path);
  assert.ok(read && read.equals(webp.bytes), 'El objeto leído difiere.');
  // 3. El bucket no es público: sin clave no se puede leer.
  const anonymous = await fetch(
    storageUrl + '/object/public/recipe-images/' + path,
  );
  assert.ok(!anonymous.ok, 'El bucket no debe ser público.');
  const bucket = await fetch(storageUrl + '/bucket/recipe-images', {
    headers: { apikey: secret, Authorization: 'Bearer ' + secret },
  });
  const info = await bucket.json();
  assert.equal(info.public, false);
  assert.deepEqual(info.allowed_mime_types, ['image/webp']);
} finally {
  await storage.remove(path);
}
assert.equal(await storage.get(path), null);
console.log(
  'Storage local comprobado: bucket privado, subida, lectura y borrado.',
);
