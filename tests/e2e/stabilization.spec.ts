import { expect, test, type Page } from '@playwright/test';
import { addToBag, signInFreshCustomer } from './fixtures';

const widths = [
  320, 360, 375, 390, 431, 432, 768, 1024, 1279, 1280, 1348, 1440, 1535, 1536,
  1920, 2560,
];

async function measureWidth(page: Page) {
  const width = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(width.document).toBeLessThanOrEqual(width.viewport);
  return width;
}

test('primary commerce controls fit at all requested widths', async ({
  page,
}, testInfo) => {
  await page.goto('/shop');
  const measurements = [];
  const navigation = page.getByRole('navigation', { name: 'Primary' });
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    measurements.push({ requested: width, ...(await measureWidth(page)) });
    await expect(
      navigation.getByRole('button', { name: 'Search' }),
    ).toBeInViewport();
    await expect(
      navigation.getByRole('button', { name: /^bag,/i }),
    ).toBeInViewport();
    await expect(
      navigation.getByRole('link', { name: 'Sign in' }),
    ).toBeInViewport();
    await expect(
      navigation.getByRole('link', { name: /wishlist/i }),
    ).toBeInViewport();
  }
  await testInfo.attach('responsive-measurements', {
    body: JSON.stringify(measurements, null, 2),
    contentType: 'application/json',
  });
  await page.setViewportSize({ width: 320, height: 900 });
  await navigation.getByRole('button', { name: 'Open menu' }).focus();
  await page.keyboard.press('Enter');
  const drawer = page.getByRole('dialog', { name: 'Menu' });
  await expect(drawer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).not.toBeVisible();
  await expect(
    navigation.getByRole('button', { name: 'Open menu' }),
  ).toBeFocused();
});

test('policy, routine and empty results fit on a narrow screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  for (const route of [
    '/privacy',
    '/cookies',
    '/routine-finder',
    '/shop?q=synthetic-no-matching-product',
  ]) {
    await page.goto(route);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await measureWidth(page);
  }
});

test('the header fits the effective layout viewport at 200% zoom', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 720, height: 450 },
    deviceScaleFactor: 2,
  });
  try {
    const page = await context.newPage();
    await page.goto('/shop');
    await measureWidth(page);
    await expect(
      page
        .getByRole('navigation', { name: 'Primary' })
        .getByRole('button', { name: 'Open menu' }),
    ).toBeInViewport();
  } finally {
    await context.close();
  }
});

test('a guest can sign in and return to checkout with the bag closed', async ({
  page,
}) => {
  await addToBag(page);
  const drawer = page.getByRole('dialog', { name: 'Your bag' });
  await drawer.getByRole('link', { name: 'Sign in to check out' }).click();
  await expect(page).toHaveURL(/\/account\/login\?next=%2Fcheckout$/);
  await expect(drawer).not.toBeVisible();
  await expect(page.locator('html')).not.toHaveClass(/scroll-locked/);
  await page.goBack();
  await expect(drawer).not.toBeVisible();
  await expect(
    page.getByRole('button', { name: /bag, 1 item/i }),
  ).toBeVisible();
});

test('signed-in checkout closes the bag and preserves its contents', async ({
  page,
}) => {
  await signInFreshCustomer(page);
  await addToBag(page);
  const drawer = page.getByRole('dialog', { name: 'Your bag' });
  await drawer.getByRole('link', { name: 'Checkout', exact: true }).click();
  await expect(page).toHaveURL(/\/checkout$/);
  await expect(drawer).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled();
  await page.goBack();
  await page.goForward();
  await expect(drawer).not.toBeVisible();
  await expect(page.locator('html')).not.toHaveClass(/scroll-locked/);
});
