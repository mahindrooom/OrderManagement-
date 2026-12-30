# Night runbook - Pluckk Procurement

Status: DRAFT (T-035), 2026-12-22. Fill every `____` and walk through it with the night owners before go-live.
Times are IST. Button names are in **bold**, exactly as on screen.

## 1. Who does what (Q-4)

| Job | When | Mumbai | Pune | Bangalore | Backup |
|---|---|---|---|---|---|
| Upload the indent | ~00:30 | City's Sourcing | City's Sourcing | City's Sourcing | Same city's Sourcing |
| Watch the cut-off, review Round 2 | cut-off to ~06:00 | City's Sourcing | City's Sourcing | City's Sourcing | Same city's Sourcing |
| Send the PO file to the hub | after Round 2 | ____ | ____ | ____ | ____ |
| Admin on call (settings, logins) | all night | ____ | same | same | ____ |
| Server on call | all night | ____ | same | same | ____ |

- Live on day one: Mumbai, Pune and Bangalore. Cut-offs start at 05:00 for every product; each city's Sourcing changes its own in Settings (D-018).
- A Sourcing login sees one city only. A backup from another city needs an Admin to change their city first (**Sourcing team**), or must be an Admin.
- Keep outside the app, one per city: a supplier phone list, and that night's indent file. You need both if the app is down.

## 2. Every night

**During the day**
1. **Daily prices** > **Upload price list**: choose the day's file, check the preview, **Save**. These become tonight's target prices. The indent preview warns if the list is missing or not from today.

**Before 00:30**
1. Open the app. The top of the page must say **Live**, not "Reconnecting…".
2. Tap **Send a test alert to this phone**. No alert: see section 6.

**~00:30 Upload**
1. **Live indent** > **Upload indent** (or **Replace with new indent** if last night's is still showing). Choose the file.
2. Check the preview before publishing:
   - the city and its delivery hub are right. "Pune has no delivery hub": fill it in under **Settings**, then upload again
   - the number of lines looks normal
   - the "close at" times are right
   - rejected rows: fix the file and choose it again; you cannot publish with rejected rows
   - lines with 0 suppliers: no supplier will see them, so arrange those by phone
3. **Publish**. Suppliers are alerted.

> **Upload before the first cut-off.** A line uploaded after its cut-off time closes the NEXT day, and the preview does not warn you. After publishing, check the "Next auto-award" countdown: it should show hours, not almost a day. If it is wrong, see section 4.

**Until the cut-off**
- Watch **Short** in the SKU table. The megaphone button sends an urgent alert to every supplier who carries that item.
- Suppliers can change or withdraw quotes until the cut-off.

**At the cut-off**
- The app awards each line by itself, lowest rate first. Nobody presses anything. Staff get "Cut-off: ... awarded".
- If a line has not changed to "awarded" 2 minutes after its cut-off, go to section 3.

**After the cut-off: Round 2**
1. Open **Gaps & Round 2**. Round 2 opens by itself for short items (if that is on in Settings).
2. Review the first supplier in line: **Accept** or **Reject** (the supplier sees your reason). The next one then moves up.
3. Few applications? Use the **WhatsApp** button beside each supplier. It opens a ready message with only their gaps; you press send.
4. Finished buying: **Close Round 2 for good**. It cannot be opened again for this indent. **Stop Round 2** is the version you can undo.

**After Round 2**
1. **Live indent** > **PO file**, and send it the way POs go out today: how and to whom ____. If the page names suppliers without a vendor code, add it under **Suppliers** > **Edit** first. **Order details** has phone numbers, hub and amounts.
2. If a supplier reports a shortfall later, the quantity changes. Download the PO file again and resend it.
3. Do not upload the next indent while deliveries are still being sorted out. It archives this one, and suppliers can then no longer report a shortfall on it.

## 3. The app is down

First check: open `____/api/health` on mobile data. `"ok":true` means the server is up and the problem is your phone or network.

| When | Do this |
|---|---|
| Before upload | Call the server on-call. Not back by ____ (proposed 01:30): run that city on WhatsApp tonight. |
| During bidding | Quotes already submitted are saved. Tell suppliers on WhatsApp to wait. |
| At the cut-off | Do nothing in the app. When the server starts it awards the overdue lines by itself, within a minute. The header says "Auto-lock ran N min late" when it is over a minute. |
| Not back by ____ (proposed 05:20) | Go manual: confirm quantities and rates by WhatsApp, and write them in one sheet per city. |

**Once a city goes manual, the manual list is final for that night.** Suppliers must be told so: when the server comes back, the app still awards the saved quotes and sends "Your Pluckk order is confirmed". Send this:

> Pluckk: the app was down tonight. Your order is the one we confirmed here on WhatsApp. Please ignore the app's order alert for tonight.

If the server was down in the last minutes of bidding and came back quickly, Sourcing or an Admin can give suppliers another chance: **Re-open bidding**, and type the minutes. It deletes every award and all Round 2 activity for that indent, so do it before suppliers start buying.

**Server on call**
1. Production (EC2): restart steps ____, logs ____, uptime alert goes to ____ (T-027).
2. Test site (Render): service > **Manual Deploy** > **Restart service**. On the free plan it sleeps when idle; the first page can show a 502 error and take about 20 seconds. Cut-offs do not run while it sleeps, so it is not for real nights.
3. Never run two servers on the same database, not even for a minute. Each keeps its own copy in memory and overwrites the other. Stop one before you start the other.

## 4. Mistakes and how to undo them

| What happened | Fix |
|---|---|
| Wrong file, nothing awarded yet | **Replace with new indent** with the right file. Existing quotes do not carry over; suppliers must quote again. |
| Indent should not run, nothing awarded yet | **Cancel indent** with a reason. Suppliers who quoted are told. |
| Wrong file, some lines awarded | You cannot cancel. Call the suppliers who won, then replace the indent. |
| Uploaded late, lines close tomorrow | Collect quotes, then **Close all open lines now** at the time you choose. It awards immediately. Tell suppliers the time first. |
| Closed bidding too early | **Re-open bidding** with minutes. Left empty, it closes at the next normal cut-off, which may be tomorrow. |
| Round 2 stopped by mistake | **Open Round 2 for all gaps**. The suppliers who were waiting must apply again. |
| Accepted the wrong Round 2 offer | There is no undo for staff. Ask the supplier to report a shortfall in **My orders**; the item is short again. |

The **Audit log** tab shows who did what and when.

## 5. A bad release (rollback)

- No releases from 22:00 until Round 2 is finished. Proposed rule, confirm: ____.
- Rolling back the code never rolls back data. Orders and quotes stay as they are.
- Production (EC2): ____ (T-027).
- Test site (Render): service > **Deploys** > **Rollback** beside the last good deploy. This switches off automatic deploys. When the fix is in, turn them back on: **Settings** > **Auto-Deploy** > **After CI Checks Pass**.
- Lost or damaged data: restore from backup. **Not ready:** no backup has been tested yet (T-027). Until one is, do not run real orders.

## 6. Supplier support

| Supplier says | Do this |
|---|---|
| "It says this Google account is not a Pluckk supplier yet" | They used another Google account. Compare it with **Suppliers** > their email. Really new: they fill in the application on that screen. |
| "I applied but cannot get in" | **Suppliers** > Applications waiting for review. Approve only after finance has approved their vendor form. |
| "This supplier account is inactive" | **Suppliers** > **Edit**, and switch them on, if they should be active. |
| "I don't see any items" | Their catalogue has none of tonight's items. They fix it in **My catalogue** > **Add products**, or you do under **Suppliers** > **Catalogue**. Check their city too. |
| "I don't get alerts" | They tap **Turn on alerts**, then **Send a test alert to this phone**. iPhone: first Share > Add to Home Screen, and open it from there. Android from a WhatsApp link: first open it in Chrome. Alerts only while the app is open (seen on OnePlus / Oppo / Realme): follow the steps under the test alert button, then restart the phone. Still nothing: call or WhatsApp them every night. |
| "I can't supply what I won" | **My orders** > report the shortfall, with quantity and reason. The gap goes to Round 2. |
| "My quote was too late" | It cannot be added after the cut-off. If the item is short, they apply in Round 2. |
| "Wrong login email" | The email cannot be edited. **Onboard** them again with the right one. Then **Remove** the old entry (refused while it has live quotes or orders; switch it inactive instead). |

A Sourcing person who cannot sign in, or is in the wrong city: Admin > **Sourcing team**.

## 7. First week

- Keep the WhatsApp groups open next to the app.
- Each morning, write down per city: the fill at cut-off, final fill, anything late, and every support call. The first two are in **Indent history**.
- Stop and call the Admin if awards are over 2 minutes late, a supplier sees someone else's quote, or the PO does not match the awards.
