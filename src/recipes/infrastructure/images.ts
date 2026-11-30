import sharp from 'sharp';
import { DependencyUnavailable } from '../../shared/errors.js';
import type {
  ImageProcessor,
  ImageStorage,
} from '../application/editorial.service.js';

/** Límite de píxeles decodificados para evitar bombas de descompresión. */
const LIMIT_INPUT_PIXELS = 40_000_000;

/**
 * Decodifica con libvips. La salida WebP no conserva EXIF, GPS ni ICC del archivo original:
 * sharp descarta los metadatos salvo pedido explícito.
 */
export const sharpProcessor: ImageProcessor = {
  async inspect(bytes) {
    const meta = await sharp(bytes, {
      limitInputPixels: LIMIT_INPUT_PIXELS,
      failOn: 'error',
    }).metadata();
    // La orientación EXIF puede intercambiar ancho y alto visibles.
    const rotated = (meta.orientation ?? 1) >= 5;
    return {
      format: meta.format,
      width: rotated ? meta.height : meta.width,
      height: rotated ? meta.width : meta.height,
    };
  },
  async toWebp(bytes, maxSide) {
    const { data, info } = await sharp(bytes, {
      limitInputPixels: LIMIT_INPUT_PIXELS,
      failOn: 'error',
    })
      .rotate()
      .resize({
        width: maxSide,
        height: maxSide,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { bytes: data, width: info.width, height: info.height };
  },
};

const unavailable = () =>
  new DependencyUnavailable(
    'STORAGE_UNAVAILABLE',
    'No pudimos comunicarnos con el almacenamiento de imágenes.',
  );

/**
 * Adaptador de Supabase Storage con la clave secreta del servidor. El bucket es privado:
 * las imágenes se sirven a través de la API tras validar el acceso.
 */
export function createSupabaseStorage(
  storageUrl: string,
  secretKey: string,
  bucket = 'recipe-images',
): ImageStorage {
  const headers = { apikey: secretKey, Authorization: 'Bearer ' + secretKey };
  const call = async (path: string, init: RequestInit = {}) => {
    try {
      return await fetch(storageUrl + path, {
        ...init,
        headers: { ...headers, ...init.headers },
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw unavailable();
    }
  };
  let ready: Promise<void> | null = null;
  const ensureBucket = () =>
    (ready ??= (async () => {
      const res = await call('/bucket', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: bucket,
          name: bucket,
          public: false,
          file_size_limit: 2 * 1024 * 1024,
          allowed_mime_types: ['image/webp'],
        }),
      });
      if (res.ok) return;
      const body = await res.text();
      if (!/already exists|Duplicate/i.test(body)) throw unavailable();
    })().catch((error: unknown) => {
      ready = null;
      throw error;
    }));
  const object = (path: string) =>
    '/object/' +
    bucket +
    '/' +
    path.split('/').map(encodeURIComponent).join('/');
  return {
    async put(path, bytes, contentType) {
      await ensureBucket();
      const res = await call(object(path), {
        method: 'POST',
        headers: { 'content-type': contentType, 'x-upsert': 'false' },
        body: new Uint8Array(bytes),
      });
      if (!res.ok) throw unavailable();
    },
    async get(path) {
      const res = await call(object(path));
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      if (res.status >= 500) throw unavailable();
      return null;
    },
    async remove(path) {
      const res = await call(object(path), { method: 'DELETE' });
      if (!res.ok && res.status >= 500) throw unavailable();
    },
  };
}
