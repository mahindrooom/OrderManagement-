// T-023: requirements that only the screens can prove: login choices, install banner, back button, remembered login.
import { test, expect, devices } from '@playwright/test';
import { ADMIN } from './server.js';

test('FR-39 AC1/AC2: login offers "Already a supplier" (sign-in methods) and "New vendor" (steps + onboarding form)', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Already a supplier' }).click();
  await expect(page.getByText('Demo access'), 'FR-39 AC1 sign-in methods shown').toBeVisible();
  await page.getByRole('button', { name: 'New vendor' }).click();
  await expect(page.getByText(/finance reviews it/), 'FR-39 AC2 steps shown').toBeVisible();
  await expect(page.getByRole('link', { name: 'Open vendor onboarding form' }), 'FR-39 AC2 opens the Zoho form').toHaveAttribute('href', /^https:\/\/forms\.zohopublic\.in\//);
});

test('FR-35 AC1: with the browser install prompt available, the button opens it; accepting hides the banner', async ({ browser }) => {
  const page = await (await browser.newContext(devices['Pixel 7'])).newPage();
  await page.goto('/');
  await page.evaluate(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true });
    e.prompt = () => (window.__prompted = true);
    e.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(e);
  });
  await page.getByRole('button', { name: 'Install app' }).click();
  expect(await page.evaluate(() => window.__prompted), 'FR-35 AC1 install prompt opened').toBe(true);
  await expect(page.getByText(/Install the Pluckk app/), 'FR-35 AC1 banner hidden after accepting').toHaveCount(0);
});

test('FR-35 AC2/AC3: without a prompt the button shows Add to Home Screen steps; "Not now" hides it; manifest has PNG icons', async ({ browser }) => {
  const page = await (await browser.newContext(devices['iPhone 13'])).newPage();
  await page.goto('/');
  await page.getByRole('button', { name: 'How to install' }).click();
  await expect(page.getByText(/Add to Home Screen/), 'FR-35 AC2 steps shown').toBeVisible();
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByText(/Install the Pluckk app/)).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(/Install the Pluckk app/), 'FR-35 AC3 "Not now" holds for the session').toHaveCount(0);
  const icons = (await (await page.request.get('/manifest.json')).json()).icons;
  for (const size of ['192x192', '512x512']) expect(icons.some((i) => i.sizes === size && i.type === 'image/png'), `FR-35 AC3 ${size} PNG icon`).toBe(true);
});

test('FR-46 AC1/AC2/AC4: Back moves between screens; login survives reopening; signing out in one tab signs out every tab', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/');
  await page.getByTitle(ADMIN).click();
  const tab = (name) => page.getByRole('navigation').getByRole('button', { name, exact: true });
  await tab('Suppliers').click();
  await tab('Audit log').click();
  await expect(tab('Audit log')).toHaveClass(/bg-brand-600/);
  await page.goBack();
  await expect(tab('Suppliers'), 'FR-46 AC1 Back returns to the previous screen').toHaveClass(/bg-brand-600/);

  const again = await ctx.newPage(); // like closing and reopening the app
  await page.close();
  await again.goto('/');
  await expect(again.getByRole('button', { name: 'Sign out' }), 'FR-46 AC2 still signed in after reopening').toBeVisible();

  const other = await ctx.newPage();
  await other.goto('/');
  await expect(other.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await again.getByRole('button', { name: 'Sign out' }).click();
  await expect(other.getByRole('button', { name: 'Already a supplier' }), 'FR-46 AC4 the other tab is signed out too').toBeVisible();
});
