'use client';

import type { ChangeEvent, ComponentProps } from 'react';

const maxEdge = 2000;

/** Re-draws the photo at most 2000px wide or tall. Returns null if it cannot. */
async function shrink(file: File) {
  const bitmap = await createImageBitmap(file, {
    imageOrientation: 'from-image',
  });
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/webp', 0.9),
  );
  // Browsers that cannot encode WebP hand back a PNG instead.
  if (!blob || blob.size >= file.size) return null;
  const extension = blob.type === 'image/webp' ? 'webp' : 'png';
  return new File([blob], `photo.${extension}`, { type: blob.type });
}

/** File input that shrinks the chosen photo before the form is sent. */
export function PhotoInput(props: ComponentProps<'input'>) {
  async function onChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const smaller = await shrink(file);
      // The selection may have changed while this one was being processed.
      if (!smaller || input.files?.[0] !== file) return;
      const transfer = new DataTransfer();
      transfer.items.add(smaller);
      input.files = transfer.files;
    } catch {
      // Keep the original; the server validates it either way.
    }
  }

  return <input {...props} type="file" onChange={onChange} />;
}
