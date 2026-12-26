import { readFile } from 'node:fs/promises';
import { productImagePath } from '@/lib/admin/product-image-path';

const contentTypes = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ filename: string }> },
) {
  const { filename } = await params;
  const match =
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$/.exec(
      filename,
    );
  if (!match) {
    return new Response(null, { status: 404 });
  }
  try {
    const bytes = await readFile(productImagePath(filename));
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': contentTypes[match[1] as keyof typeof contentTypes],
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return new Response(null, { status: 404 });
  }
}
