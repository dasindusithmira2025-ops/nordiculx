/** Read-only suggestions for review; these do not allocate or persist codes. */
export type TaxonomySuggestionInput = { id: string; name: string };
export type TaxonomySuggestion = TaxonomySuggestionInput & {
  code: string;
  collision: boolean;
};
export type ApprovedSkuCodes = {
  brands?: Record<string, string>;
  categories?: Record<string, string>;
};

const knownBrandCodes: Record<string, string> = {
  CERAVE: 'CER',
  COSRX: 'CSX',
  THEORDINARY: 'ORD',
};
const knownCategoryCodes: Record<string, string> = {
  CLEANSERS: 'CLN',
  MOISTURIZERS: 'MST',
  MOISTURISERS: 'MST',
  SERUMS: 'SRM',
};

function normalizedName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[^\x00-\x7F]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/** Stable for the same complete set of inputs; UUID resolves equal names. */
export function suggestTaxonomyCodes(
  rows: TaxonomySuggestionInput[],
  kind: 'brand' | 'category',
  approved: Record<string, string> = {},
): TaxonomySuggestion[] {
  const used = new Set(kind === 'category' ? ['UNC'] : []);
  const known = kind === 'brand' ? knownBrandCodes : knownCategoryCodes;
  const ids = new Set(rows.map(({ id }) => id));
  for (const [id, code] of Object.entries(approved)) {
    if (
      !ids.has(id) ||
      typeof code !== 'string' ||
      !/^[A-Z0-9]{1,12}$/.test(code) ||
      used.has(code)
    ) {
      throw new Error(`Invalid or duplicate approved ${kind} code for ${id}`);
    }
    used.add(code);
  }
  const preferred = (name: string) => known[normalizedName(name)];
  return [...rows]
    .sort(
      (a, b) =>
        Number(!preferred(a.name)) - Number(!preferred(b.name)) ||
        a.id.localeCompare(b.id, 'en'),
    )
    .map((row) => {
      const assigned = approved[row.id];
      if (assigned) return { ...row, code: assigned, collision: false };
      const key = normalizedName(row.name);
      const base = known[key] ?? (key.slice(0, 3) || 'XXX');
      let code = base;
      let suffix = 2;
      while (used.has(code) && suffix <= 100000) code = `${base}${suffix++}`;
      if (used.has(code))
        throw new Error(`SKU code space exhausted for ${row.name}`);
      const collision = code !== base;
      used.add(code);
      return { ...row, code, collision };
    });
}
