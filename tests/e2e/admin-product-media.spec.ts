import { test, expect } from '@playwright/test';
import sharp from 'sharp';

test('uploads and replaces a product photo and preserves it on a metadata-only save', async ({
  page,
}) => {
  await page.goto('/admin/login');
  await page.getByLabel('Email address').fill('owner@nordiclux.test');
  await page.getByLabel('Password').fill('DevOwner!2026');
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await expect(page).toHaveURL(/\/admin(\?|$)/);

  await page.goto('/admin/products');
  await page
    .locator('a[href^="/admin/products/"][href$="/edit"]')
    .first()
    .click();
  const media = page.getByRole('region', { name: 'Photos and video' });
  await media.getByText('Add a photo or video', { exact: true }).click();
  const add = media.locator('details form');
  const saveNew = add.getByRole('button', { name: 'Save photo or video' });
  await saveNew.click();
  await expect(add.getByRole('alert')).toHaveText(
    'Choose a photo or enter an image URL.',
  );

  await add.getByLabel('Upload photo').setInputFiles({
    name: 'empty.png',
    mimeType: 'image/png',
    buffer: Buffer.alloc(0),
  });
  await saveNew.click();
  await expect(add.getByRole('alert')).toHaveText(
    'The selected image is empty.',
  );

  await add.getByLabel('Upload photo').setInputFiles([]);
  await add.getByLabel('URL', { exact: true }).fill('javascript:alert(1)');
  await saveNew.click();
  await expect(add.getByRole('alert')).toHaveText(
    'Enter a valid media URL starting with /, http:// or https://.',
  );
  await add.getByLabel('URL', { exact: true }).clear();

  const photo = await sharp({
    create: { width: 24, height: 12, channels: 3, background: '#9d7a5d' },
  })
    .png()
    .toBuffer();
  const upload = { name: 'photo.png', mimeType: 'image/png', buffer: photo };
  const alt = `Product photo ${test.info().project.name} ${Date.now()}`;
  await add.getByLabel('Upload photo').setInputFiles(upload);
  await add.getByLabel('Alt text').fill(alt);
  await saveNew.click();
  await expect(add.getByRole('status')).toHaveText('Saved.');

  // Find the saved row by its persistent ID, then read it back after reloads.
  const created = media.locator('form').filter({
    has: page.locator(`input[name="alt"][value="${alt}"]`),
  });
  const id = await created.locator('[name="id"]').inputValue();
  expect(id).toBeTruthy();
  const row = media.locator(`form:has(input[name="id"][value="${id}"])`);
  const imageUrl = row.getByLabel('URL', { exact: true });
  const original = await imageUrl.inputValue();
  expect(original).toMatch(/^\/media\/uploads\/[\w-]+\.webp$/);

  await row.getByLabel('Upload photo').setInputFiles(upload);
  const save = row.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await expect(row.getByRole('status')).toHaveText('Saved.');
  await page.reload();
  const replacement = await imageUrl.inputValue();
  expect(replacement).toMatch(/^\/media\/uploads\/[\w-]+\.webp$/);
  expect(replacement).not.toBe(original);

  await imageUrl.clear();
  await row.getByLabel('Alt text').fill(`${alt} updated`);
  await row.getByLabel('Position').fill('9');
  await save.click();
  await expect(row.getByRole('status')).toHaveText('Saved.');
  await page.reload();
  await expect(imageUrl).toHaveValue(replacement);
  await expect(row.getByLabel('Alt text')).toHaveValue(`${alt} updated`);
  await expect(row.getByLabel('Position')).toHaveValue('9');

  for (const url of [original, replacement]) {
    const response = await page.request.get(url);
    expect(response.ok()).toBeTruthy();
    expect(response.headers()['content-type']).toBe('image/webp');
    expect(await sharp(await response.body()).metadata()).toMatchObject({
      format: 'webp',
      width: 24,
      height: 12,
    });
  }
});
