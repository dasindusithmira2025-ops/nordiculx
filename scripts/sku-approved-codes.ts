import { readFileSync } from 'node:fs';
import { z } from 'zod';

const codeMap = z.record(
  z.uuid().transform((id) => id.toLowerCase()),
  z.string().regex(/^[A-Z0-9]{1,12}$/),
);
const mapping = z.strictObject({
  brands: codeMap.optional(),
  categories: codeMap.optional(),
});

export function readApprovedSkuCodes() {
  const file = process.env.SKU_APPROVED_CODES_FILE;
  return file ? mapping.parse(JSON.parse(readFileSync(file, 'utf8'))) : {};
}
