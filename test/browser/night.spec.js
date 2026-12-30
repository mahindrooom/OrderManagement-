// T-022 (D-012): one full night through the real screens. Sourcing works on a desktop browser,
// suppliers on phone-sized browsers. Only the clock is moved by the test (server.js /__test/clock).
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect, devices } from '@playwright/test';
import { ADMIN, SOURCING, SUPPLIERS, PUNE_SOURCING, PUNE_SUPPLIER, openPage } from './server.js';

const POT = 'Potato Agra Fresh';
const phone = devices['Pixel 7'];

async function signIn(browser, email, device = {}) {
  const page = await openPage(browser, device);
  await page.goto('/');
  await page.getByTitle(email).click(); // FR-31 one-tap demo login (each button carries its email as title)
  return page;
}
// The smallest box that holds both the product name and the given control.
const card = (page, name, control) => page.locator('div').filter({ hasText: name }).filter({ has: control }).last();

test('FR-05 FR-08 FR-09 FR-11 FR-14 FR-17: full night in the browser, staff on desktop, suppliers on phones', async ({ browser }) => {
  const staff = await signIn(browser, SOURCING);

  await test.step('FR-40 AC1: Sourcing picks one city on first use', async () => {
    await staff.getByRole('radio', { name: 'Mumbai' }).check();
    await staff.getByRole('button', { name: 'Save cities' }).click();
  });

  await test.step('FR-05: upload the indent, preview, publish', async () => {
    await staff.getByRole('button', { name: 'Upload indent' }).click();
    await staff.locator('input[type=file]').setInputFiles(fileURLToPath(new URL('../../samples/sample-indent.csv', import.meta.url)));
    await staff.getByRole('button', { name: /Publish \d+ lines to Mumbai suppliers/ }).click();
    await expect(staff.getByText(POT).first()).toBeVisible();
  });

  const [v1, v2, v3] = await Promise.all(SUPPLIERS.map((e) => signIn(browser, e, phone)));

  await test.step('FR-08 FR-09: each supplier sees only catalogue items and submits a quote on a phone', async () => {
    for (const [page, rate, qty] of [[v2, 29, 100], [v1, 27, 50], [v3, 28, 100]]) {
      await expect(page.getByText(POT).first()).toBeVisible(); // board loaded
      await expect(page.getByText('Tomato Hybrid Grade-A')).toHaveCount(0); // not in their catalogue
      const c = card(page, POT, page.getByLabel(/Your rate/));
      await c.getByLabel(/Your rate/).fill(String(rate));
      await c.getByLabel(/Quantity/).fill(String(qty));
      await c.getByRole('button', { name: 'Submit quote' }).click();
      await expect(c.getByText(/Your quote/)).toBeVisible();
    }
  });

  await test.step('FR-11: 05:00 IST cut-off awards lowest rates first', async () => {
    const r = await staff.request.post('/__test/clock?to=2026-11-30T23:31:00Z'); // 05:01 IST
    expect(r.ok()).toBeTruthy();
    for (const tab of ['Live bidding', 'My orders', 'Order history', 'My catalogue']) await expect(v3.getByRole('button', { name: new RegExp(tab) }), 'FR-18 phone menu shows every section').toBeVisible();
    await v3.getByRole('button', { name: /My orders/ }).click();
    await expect(card(v3, POT, v3.getByRole('button', { name: 'Short on stock? Report shortfall' }))).toContainText(/Confirmed.*100 kg/);
    await v2.reload();
    await expect(v2.getByText('Not awarded')).toBeVisible();
  });

  await test.step('FR-14: supplier V3 reports a 20 kg shortfall after cut-off', async () => {
    await v3.getByRole('button', { name: 'Short on stock? Report shortfall' }).click();
    await v3.getByLabel(/Quantity you cannot supply/).fill('20');
    await v3.getByRole('button', { name: 'Confirm' }).click();
    await expect(v3.getByText(/You released 20 kg of 100 kg/)).toBeVisible();
  });

  await test.step('FR-17: Round 2 offers the gap; supplier V2 applies; Sourcing accepts', async () => {
    const c = card(v2, POT, v2.getByRole('button', { name: 'Apply now' }));
    await expect(c).toContainText('Need 20 kg');
    await c.getByLabel(/Quantity/).fill('20');
    await c.getByLabel(/Rate/).fill('29');
    await c.getByRole('button', { name: 'Apply now' }).click();
    await expect(v2.getByText(/#1 in queue/)).toBeVisible();

    await staff.getByRole('button', { name: 'Gaps & Round 2', exact: true }).click(); // the alert button on Live indent
    await expect(staff.getByText(/gap\(s\) no supplier carries: .*Tomato Hybrid Grade-A/), 'FR-33 AC3 gaps no supplier carries are listed separately').toBeVisible();
    await staff.getByRole('button', { name: 'Accept' }).click();
    await expect(staff.getByText(/Accepted/).first()).toBeVisible();
  });

  await test.step('Per-supplier PO (po.csv) lists every order, Round 2 included', async () => {
    await staff.getByRole('button', { name: 'Live indent' }).click();
    await expect(staff.getByRole('button', { name: 'Re-open bidding' }), 'FR-12 Sourcing can re-open its own city').toBeVisible();
    const [dl] = await Promise.all([staff.waitForEvent('download'), staff.getByRole('button', { name: 'Order details' }).click()]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    expect(csv).toMatch(/Vendor V1,.*PLK-VEG-POT-01,.*,kg,50,27,1350/);
    expect(csv).toMatch(/Vendor V3,.*PLK-VEG-POT-01,.*,kg,80,28,2240/);
    expect(csv).toMatch(/Vendor V2,.*PLK-VEG-POT-01,.*,kg,20,29,580,.*Round 2/);

    await expect(staff.getByText(/No vendor code in the PO file for: .*Vendor V1/), 'FR-53 AC2').toBeVisible();
    await staff.getByRole('button', { name: 'Suppliers', exact: true }).click();
    await card(staff, 'v1@supplier.test', staff.getByRole('button', { name: 'Edit' })).getByRole('button', { name: 'Edit' }).click();
    await staff.getByLabel(/Vendor code/).fill('1270YX');
    await staff.getByRole('button', { name: 'Save' }).click();
    await expect(staff.getByText(/code 1270YX/)).toBeVisible();
    await staff.getByRole('button', { name: 'Live indent' }).click();
    const [po] = await Promise.all([staff.waitForEvent('download'), staff.getByRole('button', { name: 'PO file' }).click()]);
    expect(fs.readFileSync(await po.path(), 'utf8'), 'FR-53 AC1 with the code just added').toMatch(/^"Vendor_Name",.*\n"Vendor V1","1270YX","2026-12-01 08:30:00","PLK-VEG-POT-01",.*,27,50,"kg",,$/m);
  });
});

// Runs after the Mumbai night (same server and clock: 05:01 IST, 1 Dec), so this Pune indent closes at 05:00 on 2 Dec.
test('FR-45 AC3 + FR-50 AC1/AC2/AC3: no indent until the hub is filled in; Round 2 shows Complete once every gap is filled; then closed for good with confirm, time and who', async ({ browser }) => {
  const desk = await signIn(browser, PUNE_SOURCING);
  await desk.getByRole('radio', { name: 'Pune' }).check();
  await desk.getByRole('button', { name: 'Save cities' }).click();
  const upload = async () => {
    await desk.getByRole('button', { name: 'Upload indent' }).click();
    await desk.locator('input[type=file]').setInputFiles({ name: 'pune.csv', mimeType: 'text/csv', buffer: Buffer.from('sku_code,required_qty\nPLK-VEG-POT-01,10\n') });
  };
  const publish = desk.getByRole('button', { name: /Publish 1 lines to Pune suppliers/ });
  await upload();
  await expect(desk.getByText('Pune has no delivery hub. Fill it in under Settings first.'), 'FR-45 AC3 says what is missing').toBeVisible();
  await expect(publish).toBeDisabled();
  await desk.getByRole('button', { name: 'Cancel' }).click();
  await desk.getByRole('button', { name: 'Settings', exact: true }).click();
  const save = desk.getByRole('button', { name: 'Save Pune settings' });
  await save.click();
  await expect(desk.getByLabel('Delivery hub'), 'FR-45 AC3 an empty hub is not saved').toBeFocused();
  await desk.getByLabel('Delivery hub').fill('Hadapsar DC');
  await save.click();
  await expect(desk.getByText('Pune settings saved')).toBeVisible();
  await desk.getByRole('button', { name: 'Live indent' }).click();
  await upload();
  await expect(desk.getByLabel('Delivery hub')).toHaveValue('Hadapsar DC');
  await publish.click();

  const v4 = await signIn(browser, PUNE_SUPPLIER, phone);
  const q = card(v4, POT, v4.getByLabel(/Your rate/));
  await q.getByLabel(/Your rate/).fill('25');
  await q.getByLabel(/Quantity/).fill('6');
  await q.getByRole('button', { name: 'Submit quote' }).click();
  await expect(q.getByText(/Your quote/)).toBeVisible();

  expect((await desk.request.post('/__test/clock?to=2026-12-01T23:31:00Z')).ok()).toBeTruthy(); // 05:01 IST, 2 Dec
  await desk.getByRole('button', { name: /Gaps & Round 2/ }).first().click();
  await expect(desk.getByText(/^1 SKU\(s\) short\. Applications/), 'FR-50 AC1 not complete while a gap is open').toBeVisible();

  await v4.reload();
  const r2 = card(v4, POT, v4.getByRole('button', { name: 'Apply now' }));
  await expect(r2).toContainText('Need 4 kg');
  await r2.getByLabel(/Rate/).fill('26');
  await r2.getByRole('button', { name: 'Apply now' }).click();
  await desk.getByRole('button', { name: 'Accept' }).click();
  await expect(desk.getByText('Complete', { exact: true }), 'FR-50 AC1 every gap filled: Round 2 complete').toBeVisible();

  let asked = '';
  desk.once('dialog', (d) => ((asked = d.message()), d.accept()));
  await desk.getByRole('button', { name: 'Close Round 2 for good' }).click();
  expect(asked, 'FR-50 AC2 closing for good asks for confirmation').toMatch(/^Close Round 2 for good for this indent\?/);
  await expect(desk.getByText('Closed for good', { exact: true })).toBeVisible();
  await expect(desk.getByText(/Round 2 was closed for this indent at \d{2}:\d{2} (am|pm) by pune\.desk@pluckk\.in/), 'FR-50 AC3 shows when and by whom').toBeVisible();
  await expect(desk.getByRole('button', { name: /Open Round 2|Close Round 2 for good/ }), 'FR-50 AC3 Open buttons hidden').toHaveCount(0);
});

test('FR-45 AC3: Admin switching city in the upload window cannot publish with the other city\'s hub', async ({ browser }) => {
  const admin = await signIn(browser, ADMIN);
  await admin.getByRole('button', { name: 'Upload indent' }).or(admin.getByRole('button', { name: 'Replace with new indent' })).first().click();
  await admin.locator('input[type=file]').setInputFiles({ name: 'mumbai.csv', mimeType: 'text/csv', buffer: Buffer.from('sku_code,required_qty\nPLK-VEG-POT-01,10\n') });
  const hub = admin.getByLabel('Delivery hub');
  await expect(hub).toHaveValue(/Turbhe/);
  let release;
  const held = new Promise((r) => (release = r));
  await admin.route('**/api/staff/indents/preview', async (r) => (await held, r.continue()));
  await admin.getByRole('combobox', { name: 'City' }).selectOption('Pune');
  await expect(admin.getByRole('button', { name: /^Publish/ }), 'not while the new city loads').toBeDisabled();
  release();
  await expect(admin.getByRole('button', { name: /^Publish .* to Pune suppliers/ })).toBeVisible();
  await expect(hub).not.toHaveValue(/Turbhe/);
  await admin.unroute('**/api/staff/indents/preview');
  await admin.route('**/api/staff/indents/preview', (r) => r.abort());
  await admin.getByRole('combobox', { name: 'City' }).selectOption('Mumbai');
  await expect(admin.getByRole('combobox', { name: 'City' }), 'a failed switch stays on the old city').toHaveValue('Pune');
  await admin.locator('input[type=file]').setInputFiles({ name: 'corrected.csv', mimeType: 'text/csv', buffer: Buffer.from('unreadable') });
  await expect(admin.getByRole('button', { name: /^Publish/ }), 'FR-05 a file that cannot be read never publishes the previous one').toHaveCount(0);
});
