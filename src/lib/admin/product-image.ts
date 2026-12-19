import 'server-only';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { env } from '@/lib/env';

const maxBytes = 8 * 1024 * 1024;

export function productImagePath(filename: string) {
  return join(env.STORAGE_LOCAL_PATH, 'product-images', filename);
}

export async function prepareProductImage(file: FormDataEntryValue | null) {
  if (!(file instanceof File) || file.size === 0) return null;
  if (file.size > maxBytes) throw new Error('Choose an image under 8 MB.');
  if (env.STORAGE_DRIVER !== 'local') {
    throw new Error(
      'Image uploads are unavailable with the current storage configuration. Enter an image URL.',
    );
  }

  let bytes: Buffer;
  try {
    const image = sharp(Buffer.from(await file.arrayBuffer()), {
      limitInputPixels: 40_000_000,
    });
    const { format } = await image.metadata();
    if (!format || !['jpeg', 'png', 'webp'].includes(format)) {
      throw new Error('Unsupported image format');
    }
    bytes = await image
      .rotate()
      .resize(2000, 2000, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer();
  } catch {
    throw new Error(
      'Choose a valid JPEG, PNG or WebP image up to 40 megapixels.',
    );
  }

  const filename = `${randomUUID()}.webp`;
  const path = productImagePath(filename);
  try {
    await mkdir(join(env.STORAGE_LOCAL_PATH, 'product-images'), {
      recursive: true,
    });
    await writeFile(path, bytes, { flag: 'wx' });
  } catch (error) {
    console.error('Could not store product image', error);
    throw new Error(
      'The image could not be saved. Ask your administrator to check media storage.',
    );
  }
  return { url: `/media/uploads/${filename}`, path };
}

export async function discardProductImage(image: { path: string } | null) {
  if (image) {
    await unlink(image.path).catch((error) => {
      console.error('Could not clean up product image', error);
    });
  }
}
