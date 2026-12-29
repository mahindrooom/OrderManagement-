// T-023: requirements that only the screens can prove: login choices, install banner, back button, remembered login.
import { test, expect, devices } from '@playwright/test';
import { ADMIN, SOURCING, SUPPLIERS, openPage } from './server.js';

test('FR-39 AC1/AC2: login offers "Already a supplier" (sign-in methods) and "New vendor" (steps + onboarding form)', async ({ browser }) => {
  const page = await openPage(browser);
  await page.goto('/');
  await page.getByRole('button', { name: 'New vendor' }).click();
  await expect(page.getByText('Demo access')).toHaveCount(0);
  await page.getByRole('button', { name: 'Already a supplier' }).click();
  await expect(page.getByText('Demo access'), 'FR-39 AC1 sign-in methods shown').toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with Google (test)' }), 'FR-39 AC1 Google sign-in shown').toBeVisible();
  await page.getByRole('button', { name: 'New vendor' }).click();
  await expect(page.getByText(/finance reviews it/), 'FR-39 AC2 steps shown').toBeVisible();
  await expect(page.getByRole('link', { name: 'Open vendor onboarding form' }), 'FR-39 AC2 opens the Zoho form').toHaveAttribute('href', /^https:\/\/forms\.zohopublic\.in\//);
});

test('FR-35 AC1: with the browser install prompt available, the button opens it; accepting hides the banner', async ({ browser }) => {
  const page = await openPage(browser, devices['Pixel 7']);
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
  const page = await openPage(browser, devices['iPhone 13']);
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

test('FR-46 AC1/AC2/AC4/AC5: Back moves between screens; login survives reopening; signing out, or signing in as someone else, in one tab applies to every tab', async ({ browser }) => {
  const page = await openPage(browser);
  const ctx = page.context();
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
  await again.evaluate(() => (ServiceWorkerContainer.prototype.getRegistration = () => new Promise(() => {}))); // FR-46 AC5: a phone whose push lookup never answers can still sign out
  await again.getByRole('button', { name: 'Sign out' }).click();
  await expect(again.getByRole('button', { name: 'Sign out on all devices' }), 'FR-46 AC5 asks which devices').toBeVisible();
  await again.getByRole('button', { name: 'Sign out on this device' }).click();
  await expect(other.getByRole('button', { name: 'Already a supplier' }), 'FR-46 AC4 the other tab is signed out too').toBeVisible();
  await again.getByTitle(SOURCING).click(); // someone else signs in on the first tab
  await expect(other.getByText(SOURCING, { exact: true }), 'FR-46 AC4 the other tab follows the new login').toBeVisible();
});

test('FR-46 AC5: "all devices" signs out a lost phone that has the app open; without a connection it says so and nobody is signed out', async ({ browser }) => {
  const signIn = async () => {
    const page = await openPage(browser);
    await page.goto('/');
    await page.getByTitle(ADMIN).click();
    await expect(page.getByText('Live', { exact: true })).toBeVisible();
    return page;
  };
  const [mine, lost] = [await signIn(), await signIn()]; // two devices, not two tabs
  await mine.route('**/api/auth/logout', (r) => r.abort());
  await mine.getByRole('button', { name: 'Sign out' }).click();
  await mine.getByRole('button', { name: 'Sign out on all devices' }).click();
  await expect(mine.getByText(/No device was signed out/)).toBeVisible();
  await mine.unroute('**/api/auth/logout');
  await expect(lost.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await mine.getByRole('button', { name: 'Sign out on all devices' }).click();
  await expect(mine.getByRole('button', { name: 'Already a supplier' }), 'signed out here').toBeVisible();
  await expect(lost.getByRole('button', { name: 'Already a supplier' }), 'the lost phone goes to the login page by itself').toBeVisible({ timeout: 3000 });
});

test('FR-03 AC7 + FR-32 AC1 + FR-34 AC1/AC3: a new vendor signs in with Google, applies, and then sees "under approval" with the form link', async ({ browser }) => {
  const page = await openPage(browser, devices['Pixel 7']);
  await page.goto('/');
  await expect(page.getByText('Account not in the list?'), 'FR-03 AC7').toBeVisible();
  await expect(page.getByRole('link', { name: 'accounts.google.com' })).toHaveAttribute('href', 'https://accounts.google.com');
  await page.evaluate(() => (window.__googleEmail = 'new.vendor@gmail.com'));
  await page.getByRole('button', { name: 'Sign in with Google (test)' }).click();
  await expect(page.getByText('Apply to supply Pluckk'), 'FR-32 AC1 unknown Google sign-in opens the application').toBeVisible();
  await expect(page.getByRole('link', { name: 'Open vendor onboarding form' }), 'FR-34 AC1 form link carries the verified email').toHaveAttribute('href', /[?&]Email=new\.vendor%40gmail\.com$/);
  await page.getByLabel('Business name *').fill('New Vendor Traders');
  await page.getByLabel('Phone (WhatsApp) *').fill('+919811111111');
  await page.getByRole('radio', { name: 'Mumbai' }).check();
  await page.getByLabel('What do you supply? *').fill('Potato, onion from Vashi');
  await page.getByRole('checkbox', { name: 'I have submitted the vendor onboarding form' }).check();
  await page.getByRole('button', { name: 'Submit application' }).click();
  await expect(page.getByText('Your application is under approval')).toBeVisible();

  await page.getByRole('button', { name: 'Back to sign-in' }).click();
  await page.getByRole('button', { name: 'Sign in with Google (test)' }).click(); // signing in again while pending
  await expect(page.getByText('Your application is under approval'), 'FR-34 AC3 sign-in while pending shows "under approval"').toBeVisible();
  await expect(page.getByRole('link', { name: /Open it/ }), 'FR-34 AC3 with the form link again').toHaveAttribute('href', /^https:\/\/forms\.zohopublic\.in\/.*Email=new\.vendor%40gmail\.com$/);
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0); // no session
});

test('FR-36 AC4/AC5/AC6: an alert registration with an old server key is replaced; the test alert says what was accepted', async ({ browser }) => {
  const page = await openPage(browser, devices['Pixel 7']);
  // Stands in for the browser's push service: starts with a registration made with another key.
  await page.addInitScript(() => {
    const make = (name, key) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, options: { applicationServerKey: key },
      unsubscribe: async () => ((window.__sub = null), true), toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'p', auth: 'a' } }; } });
    window.__sub = make('old-key', new Uint8Array([4, 1, 2, 3]).buffer);
    PushManager.prototype.getSubscription = async () => window.__sub;
    PushManager.prototype.subscribe = async (o) => (window.__sub = make('new-key', o.applicationServerKey.buffer));
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    Notification.requestPermission = async () => 'granted';
  });
  const registered = [];
  page.on('request', (r) => r.url().endsWith('/push/subscribe') && registered.push(r.postDataJSON().subscription.endpoint.split('/').pop()));
  await page.goto('/');
  await page.getByTitle(SOURCING).click();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => registered.at(-1), 'AC5 replaced on app load').toBe('new-key');
  await page.getByRole('button', { name: 'Send a test alert' }).click();
  await expect(page.getByText('Test alert sent to 1 device')).toBeVisible();
  await expect(page.getByText(/This message is not the alert/), 'FR-36 AC4').toBeVisible();
  await page.getByText('Alerts only come when the app is open?').click();
  await expect(page.getByText(/Allow background activity/), 'FR-36 AC6 steps for a phone that pauses the app').toBeVisible();
  await page.route('**/api/push/test', (r) => r.fulfill({ json: { sent: 0, failed: 1 } }));
  await page.getByRole('button', { name: 'Send a test alert' }).click();
  await expect(page.getByText('The alert was refused for 1 device')).toBeVisible();
  await page.route('**/api/push/test', (r) => r.fulfill({ status: 409, json: { error: 'No phone registered' } }));
  await page.getByRole('button', { name: 'Send a test alert' }).click();
  await page.unroute('**/api/push/test');
  await page.getByRole('button', { name: 'Turn on alerts' }).click(); // FR-36 AC1: offered again when the server has no registration
  await expect(page.getByRole('button', { name: 'Send a test alert' }), 'FR-36 AC1 on again').toBeVisible();
  expect(new Set(registered), 'AC5 the old registration is never used').toEqual(new Set(['new-key']));
});

test('FR-26 AC4/AC5: the catalogue has "My catalogue" and "Add products"; unsaved ticks survive a switch and a live update; one Save applies both', async ({ browser }) => {
  const page = await openPage(browser, devices['Pixel 7']);
  await page.goto('/');
  const socket = page.waitForEvent('websocket', (w) => w.url().includes('socket.io'));
  await page.getByTitle(SUPPLIERS[2]).click();
  const ws = await socket;
  await page.getByRole('button', { name: 'My catalogue' }).click();
  const product = (name) => page.getByRole('checkbox', { name });
  const section = (name) => page.getByRole('tab', { name });

  await expect(product('Potato Agra Fresh'), 'AC4 opens on the saved products').toBeChecked();
  await expect(page.getByRole('checkbox'), 'AC4 and nothing else').toHaveCount(2);
  await product('Onion Nashik Red').uncheck();
  await section('Add products').click();
  await expect(product('Potato Agra Fresh'), 'AC4 saved products are not offered again').toHaveCount(0);
  await product('Tomato Hybrid Grade-A').check();
  await expect(page.getByText('1 to add, 1 to remove'), 'AC5 says what Save will do').toBeVisible();

  const update = ws.waitForEvent('framereceived', (f) => String(f.payload).includes('["board"'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // as when the phone is unlocked: the server sends the board again
  await update;
  await page.waitForTimeout(200); // let the screen redraw with it
  await expect(product('Tomato Hybrid Grade-A'), 'AC5 tick kept after a live update').toBeChecked();
  await section('My catalogue').click();
  await expect(product('Onion Nashik Red'), 'AC5 kept after switching section').not.toBeChecked();

  await page.getByRole('button', { name: 'Save catalogue' }).click();
  await expect(product('Tomato Hybrid Grade-A'), 'AC5 one Save added it').toBeChecked();
  await expect(product('Onion Nashik Red'), 'AC5 and removed this one').toHaveCount(0);

  for (const name of ['Potato Agra Fresh', 'Tomato Hybrid Grade-A']) await product(name).uncheck();
  await page.getByRole('button', { name: 'Save catalogue' }).click();
  await expect(page.getByText('No products yet')).toBeVisible();
  await page.reload();
  await expect(section('Add products'), 'AC4 an empty catalogue opens on Add products').toHaveAttribute('aria-selected', 'true');
});

test('FR-26 AC4/AC6: staff see the same two sections; a staff save keeps what the supplier added meanwhile; a product list that fails to load says so', async ({ browser }) => {
  const [staff, supplier] = [await openPage(browser), await openPage(browser, devices['Pixel 7'])];
  await staff.goto('/');
  await staff.getByTitle(ADMIN).click();
  await staff.getByRole('button', { name: /^Suppliers/ }).click();
  const row = staff.locator('div').filter({ hasText: SUPPLIERS[0] }).filter({ has: staff.getByRole('button', { name: 'Catalogue', exact: true }) }).last();
  await expect(row).toBeVisible(); // staff's supplier list is loaded before the supplier's change

  await supplier.routeWebSocket(/socket\.io/, (ws) => ws.close()); // the supplier's live connection is down throughout
  await supplier.route('**/socket.io/**', (r) => r.abort());
  await supplier.goto('/');
  await supplier.getByTitle(SUPPLIERS[0]).click();
  await supplier.getByRole('button', { name: 'My catalogue' }).click();
  await supplier.getByRole('tab', { name: 'Add products' }).click();
  await supplier.getByRole('checkbox', { name: 'Tomato Hybrid Grade-A' }).check();
  await supplier.getByRole('button', { name: 'Save catalogue' }).click();
  await expect(supplier.getByRole('tab', { name: 'My catalogue (3)' })).toBeVisible();

  await row.getByRole('button', { name: 'Catalogue', exact: true }).click();
  await expect(staff.getByRole('tab', { name: /In catalogue/ }), 'AC4 staff').toHaveAttribute('aria-selected', 'true');
  await expect(staff.getByRole('checkbox', { name: 'Potato Agra Fresh' }), 'AC4 saved products are ticked').toBeChecked();
  await staff.getByRole('tab', { name: 'Add products' }).click();
  await staff.getByRole('checkbox', { name: 'Garlic Desi Regular' }).check();
  await staff.getByRole('button', { name: 'Save catalogue' }).click();
  await expect(staff.getByRole('tab', { name: /In catalogue/ })).toHaveCount(0); // saved: the window closes

  await supplier.getByRole('checkbox', { name: 'Capsicum Green Shimla' }).check(); // this screen does not know about the garlic
  await supplier.getByRole('tab', { name: /My catalogue/ }).click();
  await supplier.getByRole('checkbox', { name: 'Tomato Hybrid Grade-A' }).uncheck();
  await supplier.getByRole('button', { name: 'Save catalogue' }).click();
  await expect(supplier.getByText('No changes to save'), 'AC5 a saved change is not offered again').toBeVisible();
  await supplier.reload();
  await expect(supplier.getByRole('checkbox', { name: 'Potato Agra Fresh' })).toBeChecked();
  await expect(supplier.getByRole('checkbox', { name: 'Tomato Hybrid Grade-A' }), 'AC6 removed by its own second save').toHaveCount(0);
  for (const name of ['Onion Nashik Red', 'Garlic Desi Regular', 'Capsicum Green Shimla']) await expect(supplier.getByRole('checkbox', { name }), `AC6 ${name}`).toBeChecked();

  await supplier.route('**/api/sku-master', (r) => r.abort());
  await supplier.reload();
  await expect(supplier.getByText(/products did not load/), 'AC4 never shown as an empty catalogue').toBeVisible();
});

test('FR-52 AC1/AC3/AC4: Daily prices page: upload, preview, save; the indent upload then shows those targets', async ({ browser }) => {
  const page = await openPage(browser);
  const csv = (name, text) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
  await page.goto('/');
  await page.getByTitle(ADMIN).click();
  await page.getByRole('button', { name: 'Mumbai' }).click();
  await page.getByRole('button', { name: 'Daily prices' }).click();
  await expect(page.getByText('No price list for Mumbai yet')).toBeVisible();
  await page.getByRole('button', { name: 'Upload price list' }).click();
  await page.locator('input[type=file]').setInputFiles(csv('bad.csv', 'sku_code,price\nPLK-VEG-POT-01,abc\nPLK-VEG-ONI-02,30\n'));
  await expect(page.getByText(/price "abc" is not a valid number/), 'AC4 the bad row is named').toBeVisible();
  await expect(page.getByRole('button', { name: /Save 1 prices/ }), 'AC4 and nothing can be saved').toBeDisabled();
  await page.locator('input[type=file]').setInputFiles(csv('prices.csv', 'sku_code,price\nPLK-VEG-POT-01,23.5\n'));
  await page.getByRole('button', { name: 'Save 1 prices for Mumbai' }).click();
  await expect(page.getByRole('row', { name: /Potato Agra Fresh.*₹23.5\/kg/ }), 'AC1 the saved list is shown').toBeVisible();

  await page.getByRole('button', { name: 'Live indent' }).click();
  await page.getByRole('button', { name: /Upload indent|Replace with new indent/ }).click();
  await page.locator('input[type=file]').setInputFiles(csv('indent_mumbai.csv', 'sku_code,required_qty\nPLK-VEG-POT-01,10\nPLK-VEG-TOM-03,5\n'));
  await expect(page.getByText('1 target from Daily prices')).toBeVisible();
  await expect(page.getByRole('row', { name: /Potato Agra Fresh/ }).last(), 'AC1 target from the list').toContainText('₹23.5');
  await expect(page.getByText(/1 product\(s\) are not in the Mumbai price list: Tomato/), 'AC3').toBeVisible();
});
