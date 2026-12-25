import 'server-only';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { env } from '@/lib/env';
import { productImagePath } from './product-image-path';

const maxBytes = 8 * 1024 * 1024;
const requireFromServer = createRequire(import.meta.url);

export async function prepareProductImage(
  file: FormDataEntryValue | null,
  kind: 'image' | 'video' = 'image',
) {
  // Multipart decoders may omit an unselected file input or send a placeholder.
  if (file === null || file === '') return null;
  if (!(file instanceof File))
    throw new Error('Choose an image file to upload.');
  // React's Node multipart decoder can turn an unnamed part into a generic Blob.
  if (
    file.size === 0 &&
    (file.name === '' ||
      (file.name === 'blob' && file.type === 'application/octet-stream'))
  ) {
    return null;
  }
  if (kind === 'video') {
    throw new Error('Choose Image to upload a photo. For video, enter a URL.');
  }
  if (file.size === 0) throw new Error('The selected image is empty.');
  if (file.size > maxBytes) throw new Error('Choose an image up to 8 MB.');
  if (env.STORAGE_DRIVER !== 'local') {
    throw new Error(
      'Image uploads are unavailable with the current storage configuration. Enter an image URL.',
    );
  }

  // Load the native/WASM bindings through Node inside this catch boundary.
  // Turbopack's async external loader can reject outside the awaiting action.
  let sharp: typeof import('sharp').default;
  try {
    sharp = requireFromServer('sharp');
  } catch (error) {
    console.error('Could not initialize the product image processor', error);
    throw new Error(
      'Image processing is unavailable. Try again later or enter an image URL.',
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
    await mkdir(dirname(path), {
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
