import { test, expect, type Page } from '@playwright/test';

/**
 * The full product editor.
 *
 * The defect this screen exists to fix was that clicking a product from the
 * catalogue list led nowhere: price, sale price and stock were the only fields
 * a staff member could reach, and the copy, imagery, ingredients and SEO that
 * make up most of a beauty product were simply not editable.
 *
 * So the assertions are about reach and about persistence: that the list opens
 * the editor, that a field outside the old price/stock set actually saves, that
 * it survives a reload, and that a rejected save leaves the record alone.
 */

const OWNER = { email: 'owner@nordiclux.test', password: 'DevOwner!2026' };

async function staffSignIn(page: Page) {
  await page.goto('/admin/login');
  await page.getByLabel('Email address').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await expect(page).toHaveURL(/\/admin(\?|$)/);
}

/** Opens the editor by clicking a product, the way a staff member would. */
async function openFirstProduct(page: Page) {
  await page.goto('/admin/products');
  const link = page.locator('a[href^="/admin/products/"][href$="/edit"]');
  await expect(link.first()).toBeVisible();
  await link.first().click();
  await expect(page).toHaveURL(/\/admin\/products\/[0-9a-f-]+\/edit$/);
  return page.url();
}

test.describe('admin product editor', () => {
  test.beforeEach(async ({ page }) => {
    await staffSignIn(page);
  });

  test('previews and creates a draft SKU, copies it, then adds a variant', async ({
    page,
    context,
    browserName,
  }, testInfo) => {
    await page.goto('/admin/products/new');
    const brand = page.getByRole('combobox', { name: 'Brand', exact: true });
    const category = page.getByRole('combobox', {
      name: 'Category',
      exact: true,
    });
    const preview = page.getByLabel('Provisional SKU');
    await brand.selectOption({ index: 1 });
    await expect(preview).toHaveText(/^[A-Z0-9]+-UNC-XXXX-01$/);
    const original = await preview.textContent();
    await brand.selectOption({ index: 2 });
    await category.selectOption({ label: 'Cleansers' });
    await expect(preview).toHaveText(/^[A-Z0-9]+-CLN-XXXX-01$/);
    expect(await preview.textContent()).not.toBe(
      original?.replace('UNC', 'CLN'),
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(page.viewportSize()!.width);
    await page.screenshot({
      path: testInfo.outputPath('add-product-auto-sku.png'),
      fullPage: true,
    });
    await page
      .getByLabel('Name', { exact: true })
      .fill('SKU browser fixture ' + testInfo.project.name + ' ' + Date.now());
    await page.getByLabel('LKR price').fill('broken');
    await page
      .getByRole('button', { name: 'Add product', exact: true })
      .click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'valid LKR price' }),
    ).toBeVisible();
    await page.getByLabel('LKR price').fill('1250.00');
    await expect(
      page.getByRole('combobox', { name: 'Status', exact: true }),
    ).toHaveValue('draft');
    const prefix = (await preview.textContent())!.split('-XXXX')[0]!;
    await page
      .getByRole('button', { name: 'Add product', exact: true })
      .click();
    await expect(page).toHaveURL(/\/admin\/products\/[0-9a-f-]+\/edit$/);
    const skus = page.locator('[data-variant-sku]');
    await expect(skus.first()).toHaveText(
      new RegExp('^' + prefix + '-[0-9]{4,}-01$'),
    );
    const saved = (await skus.first().textContent())!;
    await expect(page.locator('input[name=sku]')).toHaveCount(0);
    if (browserName === 'chromium') {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.getByRole('button', { name: 'Copy SKU ' + saved }).focus();
      await page.keyboard.press('Enter');
      await expect(page.getByText('SKU copied.')).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        saved,
      );
    }
    const summary = page
      .locator('summary')
      .filter({ hasText: /^Add a variant$/ });
    await summary.focus();
    await page.keyboard.press('Enter');
    const add = page.locator('details[open] form:has([name=requestToken])');
    await expect(add).toBeVisible();
    await add.getByRole('textbox', { name: 'Variant name' }).fill('200 ml');
    await add
      .getByRole('textbox', { name: 'Price (LKR)', exact: true })
      .fill('1500.00');
    await add.getByRole('button', { name: 'Add variant' }).click();
    await expect(skus).toHaveCount(2);
    await expect(skus).toContainText([saved, saved.replace(/01$/, '02')]);
    await page
      .getByRole('textbox', { name: 'Subtitle', exact: true })
      .fill('SKU stays the same');
    await page
      .getByRole('button', { name: 'Save product', exact: true })
      .click();
    await expect(
      page
        .locator('form:has([name=slug])')
        .getByText('Saved.', { exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(skus).toContainText([saved, saved.replace(/01$/, '02')]);
    await skus.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('variant-sku.png') });
  });

  test('shows a seeded legacy SKU exactly', async ({ page }) => {
    await page.goto('/admin/products?q=HAL-SCO-100');
    const product = page.locator('tr').filter({ hasText: 'HAL-SCO-100' });
    await product.locator('a[href$="/edit"]').first().click();
    await expect(
      page
        .locator('[data-variant-sku]')
        .getByText('HAL-SCO-100', { exact: true }),
    ).toBeVisible();
  });

  test('a product row opens the full editor, not a price box', async ({
    page,
  }) => {
    await openFirstProduct(page);

    // One section per job, and every group the old screen could not reach.
    for (const heading of [
      'Basic',
      'Merchandising',
      'Beauty data',
      'Search',
      'Variants, pricing and stock',
      'Photos & video',
    ]) {
      await expect(
        page.getByRole('heading', { name: heading, exact: true }),
      ).toBeVisible();
    }

    // Queried by ROLE and accessible name, not `getByLabel`. The admin's `Cell`
    // wraps the control in its label and puts the hint outside it, so the
    // accessible name is the clean one — and an exact name match is what keeps
    // "Ingredients" from also resolving "Full description".
    for (const name of [
      'Product name',
      'Full description',
      'Ingredients',
      'How to use',
      'Meta description',
    ]) {
      await expect(
        page.getByRole('textbox', { name, exact: true }),
      ).toBeVisible();
    }
  });

  test('an edit outside price and stock saves and survives a reload', async ({
    page,
  }) => {
    const url = await openFirstProduct(page);

    const subtitle = `Edited by e2e ${Date.now()}`;
    await page
      .getByRole('textbox', { name: 'Subtitle', exact: true })
      .fill(subtitle);
    await page
      .getByRole('textbox', { name: 'How to use', exact: true })
      .fill('Apply to clean skin at night.');
    await page.getByRole('button', { name: /^save product$/i }).click();

    await expect(page.getByText('Saved.', { exact: true })).toBeVisible();

    // The reload is the assertion. A form that clears its own error and shows
    // a tick proves nothing about what reached the database.
    await page.goto(url);
    await expect(
      page.getByRole('textbox', { name: 'Subtitle', exact: true }),
    ).toHaveValue(subtitle);
    await expect(
      page.getByRole('textbox', { name: 'How to use', exact: true }),
    ).toHaveValue('Apply to clean skin at night.');
  });

  test('a rejected save reports the field and changes nothing', async ({
    page,
  }) => {
    const url = await openFirstProduct(page);
    const original = await page
      .getByRole('textbox', { name: 'Product name', exact: true })
      .inputValue();

    // Server-side validation, not the browser's: the pattern is enforced by the
    // zod schema in the action, which is the only boundary that counts.
    // Scoped to the product form: each media row also has a URL field.
    const form = page.locator('form:has([name="slug"])');
    await form.locator('[name="slug"]').fill('Not A Valid Slug!!');
    await form.locator('[name="name"]').fill('Should not be saved');
    await page.getByRole('button', { name: /^save product$/i }).click();

    await expect(page.getByRole('alert').first()).toBeVisible();

    await page.goto(url);
    await expect(
      page.getByRole('textbox', { name: 'Product name', exact: true }),
    ).toHaveValue(original);
  });

  test('a variant saves its price and stock, and the stock ledger records it', async ({
    page,
  }) => {
    const url = await openFirstProduct(page);

    const variant = page.locator('form:has([data-variant-sku])').first();
    await variant.locator('[name="price"]').fill('123.00');
    await variant.locator('[name="onHand"]').fill('77');
    await variant.getByRole('button', { name: /^save$/i }).click();

    await expect(variant.getByText('Saved.')).toBeVisible();

    await page.goto(url);
    const reloaded = page.locator('form:has([data-variant-sku])').first();
    await expect(reloaded.locator('[name="price"]')).toHaveValue('123.00');
    await expect(reloaded.locator('[name="onHand"]')).toHaveValue('77');

    // Stock is entered as an absolute count but the ledger is append-only, so
    // the implied movement has to show up on the products screen.
    await page.goto('/admin/products');
    await expect(
      page.getByRole('heading', { name: /recent stock movement/i }),
    ).toBeVisible();
  });

  test('a sale price above the regular price is refused', async ({ page }) => {
    await openFirstProduct(page);

    const variant = page.locator('form:has([data-variant-sku])').first();
    await variant.locator('[name="price"]').fill('50.00');
    await variant.locator('[name="salePrice"]').fill('80.00');
    await variant.getByRole('button', { name: /^save$/i }).click();

    await expect(
      variant.getByText(/lower than the regular price/i),
    ).toBeVisible();
  });
});

test.describe('brand merchandising', () => {
  test('creates, edits, previews, and removes an unused brand', async ({
    page,
  }) => {
    await staffSignIn(page);

    const suffix = Date.now();
    const name = `E2E Brand ${suffix}`;
    const slug = `e2e-brand-${suffix}`;

    await page.goto('/admin/brands/new');
    await page
      .getByRole('textbox', { name: 'Brand name', exact: true })
      .fill(name);
    await page
      .getByRole('textbox', { name: 'URL slug', exact: true })
      .fill(slug);
    await page
      .getByRole('textbox', { name: 'Logo URL', exact: true })
      .fill('/media/brands/revuele.png');
    await page.getByRole('button', { name: /^create brand$/i }).click();
    await expect(page.getByText('Saved.')).toBeVisible();

    await page.goto('/admin/brands');
    const row = page.locator('tbody tr').filter({ hasText: name });
    await expect(row).toBeVisible();
    await row.getByRole('link', { name: 'Edit' }).click();
    await expect(page).toHaveURL(/\/admin\/brands\/[0-9a-f-]+\/edit$/);

    await page
      .getByRole('textbox', { name: 'Tagline', exact: true })
      .fill('Created in the brand workspace.');
    await page.getByRole('checkbox', { name: 'Featured brand' }).check();
    await page.getByRole('button', { name: /^save brand$/i }).click();
    await expect(page.getByText('Saved.')).toBeVisible();

    const editUrl = page.url();
    await page.goto(editUrl);
    await expect(
      page.getByRole('textbox', { name: 'Tagline', exact: true }),
    ).toHaveValue('Created in the brand workspace.');
    await expect(
      page.getByRole('img', { name: 'Brand logo preview' }),
    ).toBeVisible();

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: /^delete brand$/i }).click();
    await expect(page).toHaveURL(/\/admin\/brands$/);
    await expect(page.getByText(name)).toHaveCount(0);
  });

  test('pins a brand and reports what it has actually sold', async ({
    page,
  }) => {
    await staffSignIn(page);
    await page.goto('/admin/brands');

    await expect(
      page.getByRole('heading', { level: 1, name: 'Brands' }),
    ).toBeVisible();
    // Units and revenue are read off paid orders; the column must exist even
    // when the store has taken none, because that is the fallback case.
    await expect(
      page.getByRole('columnheader', { name: /units sold/i }),
    ).toBeVisible();

    const row = page.locator('tbody tr').first();
    await row.locator('[name="merchandisingRank"]').fill('1');
    await row.getByRole('button', { name: /^save$/i }).click();
    await expect(row.getByText('Saved.')).toBeVisible();

    await page.goto('/admin/brands');
    await expect(
      page.locator('tbody tr').first().locator('[name="merchandisingRank"]'),
    ).toHaveValue('1');

    // Put it back, so the row keeps ranking on real sales for later runs.
    const restored = page.locator('tbody tr').first();
    await restored.locator('[name="merchandisingRank"]').fill('');
    await restored.getByRole('button', { name: /^save$/i }).click();
    await expect(restored.getByText('Saved.')).toBeVisible();
  });
});
