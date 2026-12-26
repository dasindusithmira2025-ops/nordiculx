import 'server-only';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { env } from '@/lib/env';
import { readImageHeader } from './image-header';
import { productImagePath } from './product-image-path';

const maxBytes = 8 * 1024 * 1024;
const maxPixels = 40_000_000;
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

  const { bytes, extension } = await processImage(
    Buffer.from(await file.arrayBuffer()),
  );

  const filename = `${randomUUID()}.${extension}`;
  const path = productImagePath(filename);
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { flag: 'wx' });
  } catch (error) {
    console.error('Could not store product image', error);
    throw new Error(
      'The image could not be saved. Ask your administrator to check media storage.',
    );
  }
  return { url: `/media/uploads/${filename}`, path };
}

const invalidImage =
  'Choose a valid JPEG, PNG or WebP image up to 40 megapixels.';

async function processImage(source: Buffer) {
  // Load the native/WASM bindings through Node inside this catch boundary.
  // Turbopack's async external loader can reject outside the awaiting action.
  let sharp: typeof import('sharp').default;
  try {
    sharp = requireFromServer('sharp');
  } catch (error) {
    // Some older CPUs can run neither build. Store the upload as it is.
    console.warn('Sharp is unavailable; storing the image unprocessed', error);
    const header = readImageHeader(source);
    if (!header || header.width * header.height > maxPixels) {
      throw new Error(invalidImage);
    }
    return { bytes: source, extension: header.extension };
  }

  try {
    const image = sharp(source, { limitInputPixels: maxPixels });
    const { format } = await image.metadata();
    if (!format || !['jpeg', 'png', 'webp'].includes(format)) {
      throw new Error('Unsupported image format');
    }
    const bytes = await image
      .rotate()
      .resize(2000, 2000, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer();
    return { bytes, extension: 'webp' };
  } catch {
    throw new Error(invalidImage);
  }
}

export async function discardProductImage(image: { path: string } | null) {
  if (image) {
    await unlink(image.path).catch((error) => {
      console.error('Could not clean up product image', error);
    });
  }
}
