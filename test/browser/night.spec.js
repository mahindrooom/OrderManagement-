// T-022 (D-012): one full night through the real screens. Sourcing works on a desktop browser,
// suppliers on phone-sized browsers. Only the clock is moved by the test (server.js /__test/clock).
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, devices } from '@playwright/test';
import { SOURCING, SUPPLIERS } from './server.js';

const POT = 'Potato Agra Fresh';
const phone = devices['Pixel 7'];

async function signIn(browser, email, device = {}) {
  const ctx = await browser.newContext(device);
  const page = await ctx.newPage();
  await page.goto('/');
  await page.getByTitle(email).click(); // FR-31 one-tap demo login (each button carries its email as title)
  return page;
}
// The smallest box that holds both the product name and the given control.
const card = (page, name, control) => page.locator('div').filter({ hasText: name }).filter({ has: control }).last();

test('FR-05 FR-08 FR-09 FR-11 FR-14 FR-16 FR-17 FR-23: full night in the browser, staff on desktop, suppliers on phones', async ({ browser }) => {
  const staff = await signIn(browser, SOURCING);

  await test.step('FR-40 AC1: Sourcing picks one city on first use', async () => {
    await staff.getByRole('radio', { name: 'Mumbai' }).check();
    await staff.getByRole('button', { name: 'Save cities' }).click();
  });

  await test.step('FR-05 FR-06: upload the indent, preview, publish', async () => {
    await staff.getByRole('button', { name: 'Upload indent' }).click();
    await staff.locator('input[type=file]').setInputFiles(path.resolve('samples/sample-indent.csv'));
    await staff.getByRole('button', { name: /Publish \d+ lines to Mumbai suppliers/ }).click();
    await expect(staff.getByText(POT).first()).toBeVisible();
  });

  const [v1, v2, v3] = await Promise.all(SUPPLIERS.map((e) => signIn(browser, e, phone)));

  await test.step('FR-08 FR-09: each supplier sees only catalogue items and quotes on a phone', async () => {
    for (const [page, rate, qty] of [[v2, 29, 100], [v1, 27, 50], [v3, 28, 100]]) {
      await expect(page.getByText('Tomato Hybrid Grade-A')).toHaveCount(0); // not in their catalogue
      const c = card(page, POT, page.getByRole('button', { name: 'Submit quote' }));
      await c.getByLabel(/Your rate/).fill(String(rate));
      await c.getByLabel(/Quantity/).fill(String(qty));
      await c.getByRole('button', { name: 'Submit quote' }).click();
      await expect(c.getByText(/Your quote/)).toBeVisible();
    }
  });

  await test.step('FR-11: 05:00 IST cut-off awards lowest rates first', async () => {
    const r = await staff.request.post('/__test/clock?to=2026-11-30T23:31:00Z'); // 05:01 IST
    expect(r.ok()).toBeTruthy();
    await v3.getByRole('button', { name: /My orders/ }).click();
    await expect(card(v3, POT, v3.getByRole('button', { name: 'Short on stock? Report shortfall' }))).toContainText(/Confirmed.*100 kg/);
    await v2.reload();
    await expect(v2.getByText('Not awarded')).toBeVisible();
  });

  await test.step('FR-14 FR-16: supplier V3 reports a 20 kg shortfall; Round 2 opens', async () => {
    await v3.getByRole('button', { name: 'Short on stock? Report shortfall' }).click();
    await v3.getByLabel(/Quantity you cannot supply/).fill('20');
    await v3.getByRole('button', { name: 'Confirm' }).click();
    await expect(v3.getByText(/You released 20 kg of 100 kg/)).toBeVisible();
  });

  await test.step('FR-17: supplier V2 applies in Round 2; Sourcing accepts', async () => {
    const c = card(v2, POT, v2.getByRole('button', { name: 'Apply now' }));
    await expect(c).toContainText('Need 20 kg');
    await c.getByLabel(/Quantity/).fill('20');
    await c.getByLabel(/Rate/).fill('29');
    await c.getByRole('button', { name: 'Apply now' }).click();
    await expect(v2.getByText(/#1 in queue/)).toBeVisible();

    await staff.getByRole('button', { name: 'Gaps & Round 2', exact: true }).click(); // the alert button on Live indent
    await staff.getByRole('button', { name: 'Accept' }).click();
    await expect(staff.getByText(/Accepted/).first()).toBeVisible();
  });

  await test.step('FR-23: the PO lists every supplier order', async () => {
    await staff.getByRole('button', { name: 'Live indent' }).click();
    const [dl] = await Promise.all([staff.waitForEvent('download'), staff.getByRole('button', { name: 'PO (per supplier)' }).click()]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    expect(csv).toMatch(/Vendor V1,.*PLK-VEG-POT-01,.*,kg,50,27,1350/);
    expect(csv).toMatch(/Vendor V3,.*PLK-VEG-POT-01,.*,kg,80,28,2240/);
    expect(csv).toMatch(/Vendor V2,.*PLK-VEG-POT-01,.*,kg,20,29,580,.*Round 2/);
  });
});
