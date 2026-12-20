import 'server-only';
import { join } from 'node:path';
import { env } from '@/lib/env';

export function productImagePath(filename: string) {
  return join(env.STORAGE_LOCAL_PATH, 'product-images', filename);
}
