# PodHouse checkout: setup (about 30 minutes, $0/month)

The booking page (book.html) sends each order here. The worker re-prices it, opens a Stripe
Checkout for the exact total, and after payment adds a row to your Notion "Bookings" database.

## 1. Notion database
Create a full-page database called **Bookings** with these properties (exact names and types):

| Property | Type |
|---|---|
| Name | Title |
| Order ID | Text |
| Client | Text |
| Email | Email |
| Phone | Phone |
| Plan | Select |
| Episodes | Number |
| Raw length | Select |
| Cameras | Select |
| Turnaround | Select |
| Extras | Text |
| Promo | Text |
| Total | Number (format: US dollar) |
| Payment | Select (Paid, ACH pending) |
| Status | Select (Booked, Files in, Editing, Producer review, Review sent, Revisions, Delivered, Editor paid) |
| File link | URL |
| Files later | Checkbox |
| Hosts & guests | Text |
| Reference | URL |
| Heard about us | Select |
| Notes | Text |
| SMS consent | Checkbox |
| UTM | Text |
| Stripe | URL |
| Booked at | Date |

Then: notion.so/my-integrations → New integration → copy the secret. Open the database → ••• →
Connections → add your integration. Copy the database ID from its link.

To get pinged on each booking: in the database, ••• → Notifications / automations, or rely on Stripe's
"Successful payments" email (Stripe → Settings → Notifications).

## 2. Cloudflare Worker
1. Free Cloudflare account. Install Node, then in this folder: `npx wrangler login`
2. `npx wrangler deploy`
3. Add secrets: `npx wrangler secret put STRIPE_SECRET_KEY` (repeat for STRIPE_WEBHOOK_SECRET, NOTION_TOKEN, NOTION_DB_ID)
4. Optional: Workers → your worker → Settings → Domains → add `checkout.podhouse.media`
5. Optional: secret `META_CAPI_TOKEN` turns on the server-side Meta Lead and Purchase (Events Manager → your dataset → Settings → Conversions API → Generate access token). Off without it. Each one shares its event ID with the Pixel (the form's lead ID, or the Stripe session ID), so Meta counts it once.

### Meta Conversions API (server-side Lead and Purchase)
The checkout worker already owns `/webhook` and `/lead`. Keep CAPI on this same worker so Stripe signatures stay on the raw body and the Pixel can share event IDs.

1. In `worker/`: `npx wrangler secret put META_CAPI_TOKEN`  
   Paste the token from Events Manager → dataset `1155623054026915` → Settings → Conversions API → Generate access token. Never put this token in HTML, `site.js`, or `wrangler.toml`.
2. Confirm `META_PIXEL_ID = "1155623054026915"` in `wrangler.toml` (the worker also defaults to that ID).
3. `npx wrangler deploy`
4. Stripe → Developers → Webhooks: endpoint `https://checkout.podhouse.media/webhook`  
   Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`.  
   Signing secret goes in `npx wrangler secret put STRIPE_WEBHOOK_SECRET`.
5. Leave `META_TEST_CODE` unset. It puts a test code on every event, real ones too, and Meta still counts those in your ads data.
6. The thank-you page calls `GET /session?session_id=cs_…` and fires Pixel `Purchase` only after Stripe confirms a completed paid session. The `$150` clip-offer button does not fire `Purchase`.

### Our own tests never count as leads or sales
`testing.js` (site) and `isTest` in `worker.js` treat a visit as a test when any of these is true:
- the address of `/first-episode` or `/book` has `?ph_test=1` (the other pages don't load `testing.js`). It lasts for that browser tab, through booking and Stripe. `?ph_test=0` ends it.
- the browser says it's automated: Playwright, Puppeteer, Selenium, headless Chrome, or a script such as curl.
- the email is a test address: `example.com`, `.test`, `.invalid`, or a bot mailbox (`mail.grokbot.com`). Keep the rule the same in both files.

Always use `?ph_test=1` as well. A bot using an ordinary Chrome window looks like a person, and only the flag or its email gives it away.

A test sends no Lead, Purchase or `generate_lead`. PageView, InitiateCheckout and Google's page views still send. The form and booking still save, with `TEST` in the name and `test=true` in the notes. Add a checkbox called **Test** to the Bookings database to filter them; saving works without it. Prices don't change, and a flagged booking is a real charge (Stripe metadata `ph_test: yes`).

Optional: the secret `META_TEST_EVENT_CODE` also sends tests to Events Manager > Test events, as `TestLead` and `TestPurchase`. They keep those names because Meta counts events that carry a test code.

### Checking tracking changes safely
`worker/preview/` runs the whole site with the real checkout worker, but Meta, Stripe, Notion and the portal are all mocked and there are no secrets. In that folder: `npx wrangler dev`, then open `/first-episode?fbclid=TEST123`. Browser events are listed in `sessionStorage.ph_preview_pixel`, and each `/api/lead` or `/api/checkout` answer includes `preview_meta`, the exact payload Meta would have received, and `preview_saved`, the Notion rows. It deploys as `podhouse-tracking-preview`, never as `podhouse-checkout`.

`node build.mjs` writes `dist/worker.mjs`, one self-contained file that can also be uploaded by hand as a Worker with no bindings. `node test.mjs <preview URL>` checks Meta and Google Analytics tracking in a real browser with every tracking request intercepted; it refuses to run on podhouse.media.

## 3. Stripe
1. Settings → Payment methods: turn on Cards and ACH Direct Debit (US bank account).
2. Developers → Webhooks → Add endpoint: `https://<your-worker-url>/webhook`
   Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`. Copy the signing secret into step 2.3.
3. Settings → Notifications: turn on emails for successful payments.
4. Create one Payment Link for the "5 clips for $150" one-time offer; paste it into `clipOfferLink` in book.html.

## 4. Connect the page
In book.html, CONFIG: set `checkoutApi` to your worker URL. Test with Stripe test keys first
(card 4242 4242 4242 4242), then switch to live keys.

Prices live in two places: the PRICES block in book.html (what clients see) and the top of worker.js
(what Stripe charges). Change both together.


## Terms acceptance record (added 2026-12-21)
Every checkout now stores `terms_version`, `terms_accepted_at` and `renewal_consent` in the Stripe Checkout Session metadata (and the subscription's metadata for Weekly show). That is your proof the client ticked the boxes. Optional Notion properties if you want them visible there too: **Terms version** (text), **Terms accepted** (date), **Renewal consent** (checkbox).
Redeploy the worker after pulling this change (`wrangler deploy`).

## FIRST149 repeat check (added 2026-12-21)
FIRST149 needs a show name. Checkout refuses it if that show (normalized, e.g. "The Morning Build Podcast" = "morning build") already used FIRST149.
After payment the webhook also compares the card/bank fingerprint against past FIRST149 bookings. A match sets **Promo check = Possible repeat FIRST149** and **Status = Check promo** in Notion.
The worker adds the 3 columns (Pay fingerprint, Show key, Promo check) to the Bookings database by itself the first time. If the Notion integration isn't allowed to edit the database, add them by hand: two Text properties and one Select.
Tip: make a Notion view filtered to Status = Check promo.

## Trial extras (added 2026-12-29)
A $199 first episode booked through /first-episode includes 1 custom thumbnail and show notes (`TRIAL_EXTRAS` in worker.js). They're never charged; they're added to the order's **Extras** so Notion and the portal list them as work to deliver. Any the client buys are added on top. The note at the end, `(1 thumbnail and 1 show notes included in the trial at $0)`, is how the portal knows which ones weren't paid for, so keep its wording. Redeploy the worker (`wrangler deploy`) before publishing the page that promises them.

## Launch pricing (replaces FIRST149, 2026-12-21)
New clients within the 17h 30m countdown from their first visit get Weekly show's first month at $595 and Show launch at $999. Per episode is always $350, with the first episode covered by the money-back guarantee.
- Needs a Stripe coupon with ID `WEEKLY595`: $255 off, duration Once (Stripe > Product catalog > Coupons).
- **First-episode clients** get the $595 month after the countdown too, once. The worker reads their past checkouts from Stripe: exactly one order, and it was a $199 first episode or a single episode. Any other order ends it. `POST /price` tells the booking page and the portal whether an email still gets it; `/checkout` decides again. If the Stripe key is restricted, it needs read access to Customers, Checkout Sessions and Subscriptions.
- **What `/price` gives away:** one price. $595 means the email still has the offer. $850 covers everyone else, so it doesn't say who is a client. The booking page only asks after the countdown. `/price` and `/checkout` each take 10 tries a minute per visitor (`LOOKUPS` in wrangler.toml), then answer 429. Cloudflare's count is approximate and per location. Portal clients are counted one by one: the portal calls through a service binding with `props.caller = "portal"`, which nobody outside can set, and names the signed-in client in `X-Portal-Client`. On any other request that header is ignored.
- One discount only: a checkout carries the `WEEKLY595` coupon or nothing. There is no first-episode credit.
- **Distribution** is never charged on Weekly show. The order's **Extras** gets `Distribution to Apple, Spotify & YouTube x4 (distribution included in Weekly show at $0)` and the metadata gets `distribution: included`. The portal reads both, so keep the wording.
- **A fifth episode** (`plan: fifth`, $213) can only be opened by the portal. It sends a signed pass, and the worker asks `PORTAL_URL/api/fifth/pass` whether it's good before creating the checkout.
- Same repeat rules as before for everyone else: show name required, new customers only, one per show (Notion check + card fingerprint flag "Possible repeat launch pricing").
- The worker refuses any order whose total doesn't match what the page showed, so a stale page can never be charged a different amount.
