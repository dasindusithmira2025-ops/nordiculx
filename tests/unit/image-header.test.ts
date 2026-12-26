import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { readImageHeader } from '@/lib/admin/image-header';

const source = () =>
  sharp({
    create: { width: 320, height: 44, channels: 3, background: 'white' },
  });

describe('readImageHeader', () => {
  it.each([
    ['jpg', () => source().jpeg()],
    ['jpg', () => source().jpeg({ progressive: true }).withMetadata()],
    ['png', () => source().png()],
    ['webp', () => source().webp()],
    ['webp', () => source().webp({ lossless: true })],
    ['webp', () => source().ensureAlpha(0.5).webp()],
  ] as const)('reads the size of a %s image (%#)', async (extension, make) => {
    expect(readImageHeader(await make().toBuffer())).toEqual({
      extension,
      width: 320,
      height: 44,
    });
  });

  it('rejects data that is not a supported image', () => {
    expect(readImageHeader(Buffer.from('not a PNG'))).toBeNull();
    expect(readImageHeader(Buffer.from([0xff, 0xd8, 0xff]))).toBeNull();
  });
});
