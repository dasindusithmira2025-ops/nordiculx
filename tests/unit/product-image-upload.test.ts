import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/media/uploads/[filename]/route';
import {
  discardProductImage,
  prepareProductImage,
} from '@/lib/admin/product-image';

const { env } = vi.hoisted(() => ({
  env: { STORAGE_DRIVER: 'local', STORAGE_LOCAL_PATH: '' },
}));
vi.mock('@/lib/env', () => ({ env }));

beforeAll(async () => {
  env.STORAGE_LOCAL_PATH = await mkdtemp(join(tmpdir(), 'nordiclux-media-'));
});

afterAll(async () => {
  await rm(env.STORAGE_LOCAL_PATH, { recursive: true, force: true });
});

describe('product image uploads', () => {
  it.each(['jpeg', 'png', 'webp'] as const)(
    'normalizes a %s upload to WebP and serves it at the saved URL',
    async (format) => {
      const source = Uint8Array.from(
        await sharp({
          create: { width: 2200, height: 44, channels: 3, background: 'white' },
        })
          [format]()
          .toBuffer(),
      );
      const image = await prepareProductImage(new File([source], 'photo'));
      expect(image?.url).toMatch(/^\/media\/uploads\/[a-f0-9-]+\.webp$/);
      if (!image) throw new Error('Expected an uploaded image');
      const request = new Request(`http://localhost${image.url}`);
      const context = {
        params: Promise.resolve({ filename: image.url.split('/').pop()! }),
      };
      const response = await GET(request, context);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/webp');
      expect(
        await sharp(Buffer.from(await response.arrayBuffer())).metadata(),
      ).toMatchObject({
        format: 'webp',
        width: 2000,
        height: 40,
      });
      await discardProductImage(image);
      expect((await GET(request, context)).status).toBe(404);
    },
  );

  it.each([
    null,
    '',
    new File([], '', { type: 'application/octet-stream' }),
    new File([], 'blob', { type: 'application/octet-stream' }),
  ])(
    'treats an omitted or empty form input as no upload (%s)',
    async (entry) => {
      expect(await prepareProductImage(entry)).toBeNull();
    },
  );

  it('rejects a selected empty file and a forged text field', async () => {
    await expect(
      prepareProductImage(new File([], 'empty.png')),
    ).rejects.toThrow('The selected image is empty.');
    await expect(prepareProductImage('photo.png')).rejects.toThrow(
      'Choose an image file to upload.',
    );
  });

  it('rejects oversized or unreadable data, even with a valid MIME type', async () => {
    const oversized = new File(
      [new Uint8Array(8 * 1024 * 1024 + 1)],
      'large.png',
    );
    await expect(prepareProductImage(oversized)).rejects.toThrow(
      'Choose an image up to 8 MB.',
    );
    const corrupt = new File(['not a PNG'], 'photo.png', { type: 'image/png' });
    await expect(prepareProductImage(corrupt)).rejects.toThrow(
      'Choose a valid JPEG, PNG or WebP image',
    );
  });
});
