import { expect, test, type Page } from '@playwright/test';

async function staffSignIn(page: Page) {
  await page.goto('/admin/login');
  await page.getByLabel('Email address').fill('owner@nordiclux.test');
  await page.getByLabel('Password').fill('DevOwner!2026');
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await expect(page).toHaveURL(/\/admin(\?|$)/);
}

test('Shop All opens the full catalogue and hair links resolve to separate categories', async ({
  page,
  isMobile,
}) => {
  await page.goto('/');
  if (isMobile) await page.getByRole('button', { name: 'Open menu' }).click();
  const nav = page.getByRole('navigation', {
    name: isMobile ? 'Menu' : 'Primary',
    exact: true,
  });
  await nav.getByRole('link', { name: 'Shop All', exact: true }).click();
  await expect(page).toHaveURL(/\/shop$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Shop all' }),
  ).toBeVisible();
  await expect(
    page.locator('article a[href^="/product/"]').first(),
  ).toBeVisible();

  await page.goto('/category/shampoo');
  await expect(
    page.getByRole('heading', { name: 'Shampoo & Conditioner', exact: true }),
  ).toBeVisible();
  await expect(
    page.locator('a[href="/product/bjork-shampoo"]').first(),
  ).toBeVisible();
  await expect(
    page.locator('a[href="/product/bjork-scalp-treatment"]'),
  ).toHaveCount(0);
  await page.goto('/category/hair-treatments');
  await expect(
    page.locator('a[href="/product/bjork-scalp-treatment"]').first(),
  ).toBeVisible();
  await expect(page.locator('a[href="/product/bjork-shampoo"]')).toHaveCount(0);
});

test('admin publishes a pre-order item with a generated SKU and both hair categories', async ({
  page,
}, info) => {
  await staffSignIn(page);
  await page.goto('/admin/products/new');
  const category = page.getByRole('combobox', {
    name: 'Category',
    exact: true,
  });
  const treatment = category
    .locator('option')
    .filter({ hasText: 'Hair Treatments' });
  const shampoo = category
    .locator('option')
    .filter({ hasText: 'Shampoo & Conditioner' });
  await expect(treatment).toHaveCount(1);
  await expect(shampoo).toHaveCount(1);

  const name = `Synthetic preorder ${info.project.name}`;
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page
    .getByRole('combobox', { name: 'Brand', exact: true })
    .selectOption({ index: 1 });
  await category.selectOption((await shampoo.getAttribute('value')) ?? '');
  await page.getByLabel('LKR price').fill('2990');
  await page.getByLabel('Opening stock').fill('12');
  await page.getByRole('checkbox', { name: /pre-order only/i }).check();
  await page
    .getByRole('combobox', { name: 'Status', exact: true })
    .selectOption('published');
  await page.getByRole('button', { name: 'Add product', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/products\/[0-9a-f-]+\/edit$/);
  await expect(page.locator('[data-variant-sku]').first()).toHaveText(
    /^[A-Z0-9]+-[A-Z0-9]+-\d{4,}-01$/,
  );

  await page.goto(`/shop?q=${encodeURIComponent(name)}`);
  const product = page.getByRole('link', { name, exact: true }).first();
  await product.click();
  await expect(
    page.getByText('Pre-order Only.', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Pre-order Only', exact: true }),
  ).toBeDisabled();
});

test('brand logo upload, replacement and removal reach the public page', async ({
  page,
}, info) => {
  await staffSignIn(page);
  const suffix = info.project.name;
  const slug =
    suffix === 'desktop' ? 'cerave' : `synthetic-photo-brand-${suffix}`;
  const brandName =
    slug === 'cerave' ? 'CeraVe' : `Synthetic Photo Brand ${suffix}`;
  const brandUrl = `/brands/${slug}`;
  await page.goto('/admin/brands/new');
  await page.getByLabel('Brand name', { exact: true }).fill(brandName);
  await page.getByLabel('URL slug', { exact: true }).fill(slug);
  await page
    .getByRole('combobox', { name: 'Status', exact: true })
    .selectOption('published');
  const upload = page.locator('input[name="logoFile"]');
  await upload.setInputFiles('public/media/brands/cerave.png');
  await page.getByRole('button', { name: 'Create brand' }).click();
  await page.getByRole('link', { name: 'Edit brand', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/brands\/[0-9a-f-]+\/edit$/);
  const editor = page.url();
  await page.goto(brandUrl);
  const mark = page.locator('header img[src^="/media/uploads/"]');
  await expect
    .poll(async () =>
      mark.evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);
  const initial = await mark.getAttribute('src');

  await page.goto(editor);
  await page
    .locator('input[name="logoFile"]')
    .setInputFiles('public/media/brands/cosrx.png');
  await page.getByRole('button', { name: 'Save brand' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await page.goto(brandUrl);
  await expect(mark).not.toHaveAttribute('src', initial!);
  await expect
    .poll(async () =>
      mark.evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);

  if (slug === 'cerave') {
    await page.goto(editor);
    await page
      .getByLabel('Logo URL', { exact: true })
      .fill('/media/brands/missing-cerave.png');
    await page.getByRole('button', { name: 'Save brand' }).click();
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
    await page.goto(brandUrl);
    const recovered = page.locator(
      'header img[src="/media/brands/cerave.svg"]',
    );
    await expect
      .poll(async () =>
        recovered.evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBeGreaterThan(0);
  }

  await page.goto(editor);
  await page.getByRole('checkbox', { name: /remove logo/i }).check();
  await page.getByRole('button', { name: 'Save brand' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await page.goto(brandUrl);
  await expect(mark).toHaveCount(0);
  await expect(
    page.getByRole('heading', { level: 1, name: brandName }),
  ).toBeVisible();
});

test('published concern and homepage media can be saved with the CMS', async ({
  page,
}, info) => {
  await staffSignIn(page);
  // Use different content records per browser to avoid two writers on one row.
  if (info.project.name === 'mobile') {
    await page.goto('/admin/content?tab=concerns');
    const concern = page
      .getByRole('region', { name: 'Skin Concern images' })
      .locator('form')
      .first();
    const name = await concern.getByRole('heading').textContent();
    await concern
      .getByLabel('Image URL')
      .fill('/media/editorial/hero-secondary.webp');
    await concern.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(concern.getByRole('status')).toHaveText('Saved.');
    await page.goto('/concern');
    const tile = page
      .getByRole('link')
      .filter({ hasText: name! })
      .filter({
        has: page.locator('img[src*="hero-secondary.webp"]'),
      });
    await expect(tile.first()).toBeVisible();
  } else {
    await page.goto('/admin/content?tab=homepage');
    const hero = page
      .getByRole('region', { name: 'Homepage sections' })
      .locator('form')
      .filter({
        has: page.getByText('Hero', { exact: true }),
      });
    await hero
      .getByLabel('Image URL')
      .fill('/media/editorial/hero-secondary.webp');
    await hero.getByLabel('Image alt text').fill('Synthetic hero alt');
    await hero.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(hero.getByRole('status')).toHaveText('Saved.');
    await page.goto('/');
    await expect(
      page.getByRole('img', { name: 'Synthetic hero alt' }),
    ).toBeVisible();
  }
});
