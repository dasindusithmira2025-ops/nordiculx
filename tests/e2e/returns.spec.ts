import { test, expect, type Page } from '@playwright/test';
import {
  createCustomerFixture,
  createCustomerOrderFixture,
  signInCustomer,
} from './customer-fixtures';

const OWNER = { email: 'owner@nordiclux.test', password: 'DevOwner!2026' };

async function openFixtureOrder(
  page: Page,
  delivery: 'delivered' | 'pending' | 'expired',
) {
  const customer = await createCustomerFixture();
  const { reference } = await createCustomerOrderFixture(customer, delivery);
  await signInCustomer(page, customer);
  await page.goto('/account/orders');
  const link = page.locator(`a[href="/account/orders/${reference}"]`).first();
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(`/account/orders/${reference}`);
  return reference;
}

test.describe('returns', () => {
  test('an undelivered order offers no return', async ({ page }) => {
    await openFixtureOrder(page, 'pending');

    await expect(
      page.getByText(/returns open once your order has been delivered/i),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: /request a return/i }),
    ).toHaveCount(0);
  });

  test('another customer cannot open this order at all', async ({
    page,
    browser,
  }) => {
    const reference = await openFixtureOrder(page, 'delivered');

    // A separate context rather than a sign-out: a second session is what an
    // attacker actually has, and it cannot inherit anything from the first.
    const stranger = await browser.newContext();
    const strangerPage = await stranger.newPage();
    await strangerPage.goto('/account/login');
    await strangerPage
      .getByLabel('Email address')
      .fill('customer@nordiclux.test');
    await strangerPage.getByLabel('Password').fill('DevCustomer!2026');
    await strangerPage.getByRole('button', { name: /^sign in$/i }).click();
    await expect(strangerPage).toHaveURL(/\/account$/);

    // A 404, not a 403: a 403 would confirm the reference exists.
    const response = await strangerPage.goto(`/account/orders/${reference}`);
    expect(response?.status()).toBe(404);
    await stranger.close();
  });

  test('a delivered order can be returned and progressed by staff', async ({
    page,
  }) => {
    const reference = await openFixtureOrder(page, 'delivered');

    await page.getByRole('button', { name: /request a return/i }).click();

    const form = page
      .locator('form')
      .filter({ hasText: /reason/i })
      .first();
    await form.locator('input[type="number"]').first().fill('1');
    await form.getByLabel('Reason').selectOption('Item is faulty');
    await form.getByLabel(/anything else/i).fill('The pump does not prime.');
    await form.getByRole('button', { name: /submit return request/i }).click();

    const confirmation = page.getByRole('status');
    await expect(confirmation).toContainText(/NLR-/);
    const returnRef = (await confirmation.innerText()).match(
      /NLR-[2-9A-Z]{4}-[2-9A-Z]{4}/,
    )![0];

    // Staff see it, and can move it along its workflow.
    await page.goto('/admin/login');
    await page.getByLabel('Email address').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: /^sign in$/i }).click();
    await expect(page).toHaveURL(/\/admin(\?|$)/);

    await page.goto('/admin/returns');
    const queued = page.getByRole('listitem').filter({ hasText: returnRef });
    await expect(queued).toBeVisible();
    await expect(queued).toContainText('Item is faulty');
    await expect(queued).toContainText(reference);

    await queued.getByLabel('Move to').selectOption('approved');
    await queued.getByLabel('Note to customer').fill('Send it back to us.');
    await queued.getByRole('button', { name: /^apply$/i }).click();
    // The row leaves the requested queue once the action lands; navigating
    // before then races the write.
    await expect(queued).toHaveCount(0);

    await page.goto('/admin/returns?status=approved');
    await expect(page.getByText(returnRef)).toBeVisible();

    // The customer sees the new status and the note.
    await page.goto(`/account/orders/${reference}`);
    await expect(page.getByText(returnRef)).toBeVisible();
    await expect(page.getByText('Approved').first()).toBeVisible();
    await expect(page.getByText('Send it back to us.')).toBeVisible();
  });

  test('a delivered order outside the return window offers no return', async ({
    page,
  }) => {
    await openFixtureOrder(page, 'expired');
    await expect(page.getByText(/return window.*closed/i)).toBeVisible();
    await expect(
      page.getByRole('button', { name: /request a return/i }),
    ).toHaveCount(0);
  });

  test('a return with nothing selected is refused', async ({ page }) => {
    await openFixtureOrder(page, 'delivered');

    const trigger = page.getByRole('button', { name: /request a return/i });
    await expect(trigger).toBeVisible();
    await trigger.click();

    const form = page
      .locator('form')
      .filter({ hasText: /reason/i })
      .first();
    await form.getByLabel('Reason').selectOption('Changed my mind');
    await form.getByRole('button', { name: /submit return request/i }).click();

    await expect(form.getByRole('alert')).toContainText(/at least one item/i);
  });
});
