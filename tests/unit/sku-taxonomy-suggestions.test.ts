import { describe, expect, it } from 'vitest';
import { suggestTaxonomyCodes } from '@/lib/catalogue/sku-taxonomy-suggestions';
import { skuPreview, uncategorisedSkuCode } from '@/lib/catalogue/sku-preview';

describe('SKU taxonomy preflight suggestions', () => {
  it('uses approved codes and rejects unknown IDs, reserved codes and duplicates', () => {
    const rows = [
      { id: '1', name: 'Cleansers' },
      { id: '2', name: 'Face Wash' },
    ];
    expect(
      suggestTaxonomyCodes(rows, 'category', { '2': 'CLN' }).map(
        ({ code }) => code,
      ),
    ).toEqual(['CLN2', 'CLN']);
    expect(() =>
      suggestTaxonomyCodes(rows, 'category', { '2': 'UNC' }),
    ).toThrow(/invalid/i);
    expect(() =>
      suggestTaxonomyCodes(rows, 'category', { '3': 'MST' }),
    ).toThrow(/invalid/i);
    expect(() =>
      suggestTaxonomyCodes(rows, 'category', { '1': 'CLN', '2': 'CLN' }),
    ).toThrow(/duplicate/i);
  });
  it('suggests the documented examples', () => {
    expect(
      suggestTaxonomyCodes(
        [
          { id: '1', name: 'CeraVe' },
          { id: '2', name: 'COSRX' },
          { id: '3', name: 'The Ordinary' },
        ],
        'brand',
      ).map((row) => row.code),
    ).toEqual(['CER', 'CSX', 'ORD']);
    expect(
      suggestTaxonomyCodes(
        [
          { id: '1', name: 'Cleansers' },
          { id: '2', name: 'Moisturizers' },
          { id: '3', name: 'Serums' },
        ],
        'category',
      ).map((row) => row.code),
    ).toEqual(['CLN', 'MST', 'SRM']);
  });

  it('handles collisions, accents, punctuation and empty normalization deterministically', () => {
    const input = [
      { id: '4', name: '!!!' },
      { id: '3', name: '東京' },
      { id: '2', name: 'Éclair' },
      { id: '1', name: 'Eclair' },
      { id: '5', name: 'uncategorised' },
    ];
    const result = suggestTaxonomyCodes(input, 'category');
    expect(result.map((row) => row.code)).toEqual([
      'ECL',
      'ECL2',
      'XXX',
      'XXX2',
      'UNC2',
    ]);
    expect(result.filter((row) => row.collision)).toHaveLength(3);
    expect(suggestTaxonomyCodes([...input].reverse(), 'category')).toEqual(
      result,
    );
  });
});

describe('provisional SKU display', () => {
  it('uses chosen codes with a placeholder and UNC for an unassigned category', () => {
    expect(skuPreview('CER', 'CLN')).toBe('CER-CLN-XXXX-01');
    expect(skuPreview('CER', uncategorisedSkuCode)).toBe('CER-UNC-XXXX-01');
  });

  it('waits for valid persisted codes', () => {
    expect(skuPreview(undefined, 'CLN')).toBeNull();
    expect(skuPreview('CER', undefined)).toBeNull();
    expect(skuPreview('CER-VE', 'CLN')).toBeNull();
    expect(skuPreview('CER', 'A'.repeat(13))).toBeNull();
  });
});
