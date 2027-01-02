// PodHouse checkout worker (Cloudflare Workers, free plan).
//
//   POST /checkout  <- booking page sends the order; we re-price it here (never trust the browser),
//                      create a Stripe Checkout Session for the exact total and return its URL.
//   POST /price     <- the booking page and the portal ask whether an email still gets the $595 first Weekly month. The answer is a price and nothing else.
//   POST /webhook   <- Stripe calls this after payment; we add a row to your Notion "Bookings" database.
//
// Secrets (set with `npx wrangler secret put NAME`):
//   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, NOTION_TOKEN, NOTION_DB_ID
//   META_CAPI_TOKEN (optional: turns on the server-side Meta Lead and Purchase; off until it exists)
//   META_TEST_EVENT_CODE (optional: shows our own tests in Events Manager as TestLead and TestPurchase; without it they send nothing)
// Plain vars (wrangler.toml): SITE_URL, ALLOWED_ORIGIN, WEEKLY_LAUNCH_COUPON (Stripe coupon ID, $255 off once), META_PIXEL_ID
//
// Keep these prices identical to the PRICES block in book.html and src/prices.js in the portal.

const PLANS = {
  episode: { name: "Per episode", price: 350 },
  weekly:  { name: "Weekly show", price: 850, recurring: true },
  launch:  { name: "Show launch", price: 1500, episodes: 2 },
  fifth:   { name: "Fifth episode this month, Weekly show", price: 213 },   // from the client portal only, for the client who owns an active Weekly show and has used its 4 episodes
  extras:  { name: "Extras for a free episode", price: 0 },   // from the client portal only: add-ons for an episode they earned by referring a show. The episode was already booked there
};
const LENGTH = { "60": 0, "90": 75, "120": 150 };   // extra per episode
const RUSH = 100;                                   // per episode
const EXTRA_CAM = 35;                               // per camera angle over 3, per episode
const ADDONS = {
  social: { name: "Grow on Social bundle (5 captioned clips + thumbnail)", price: 219, max: 10 },
  teaser: { name: "Episode teaser (60-second opener)", price: 125, max: 10 },
  clip:  { name: "Vertical clips", price: 50, max: 20 },
  thumb: { name: "Custom thumbnail", price: 40, max: 10 },
  caps:  { name: "Captions + SRT", price: 40, max: 10 },
  lower: { name: "Lower thirds & graphics", price: 50, max: 10 },
  notes: { name: "Show notes", price: 50, max: 10 },
  pub:   { name: "Distribution to Apple, Spotify & YouTube", price: 40, max: 10 },   // single episodes only: Weekly show includes it, see WEEKLY_PUB
};
const WEEKLY_PUB = 4;                                 // Weekly show: distribution for up to 4 episodes a month, never charged
const TRIAL_EXTRAS = { thumb: 1, notes: 1 };          // included in every $199 first episode, never charged
const LAUNCH_PRICES = { episode: 199, weekly: 595, launch: 999 };  // launch pricing for new clients (Per episode: first episode only; Weekly show: first month only, and always for a client whose only order is a first episode)
const LAUNCH_MS = 18.5 * 36e5;                      // Weekly show and Show launch only: 17h 30m countdown from a visitor's first visit + 1h grace for checkout (soft check)
const PROMO_CODES = ["LAUNCH", "FIRST149", "FIRST99"];   // past codes, so the repeat check still finds old bookings

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const cors = {
      "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    try {
      if (req.method === "POST" && url.pathname === "/checkout") { await limit(req, env, ctx); return json(await checkout(await req.json(), env, req), 200, cors); }
      if (req.method === "POST" && url.pathname === "/price") { await limit(req, env, ctx); return json(await weeklyPrice(await req.json(), env), 200, cors); }
      if (req.method === "POST" && url.pathname === "/webhook") return await webhook(req, env, ctx);
      if (req.method === "POST" && url.pathname === "/lead") return json(await lead(await req.json(), env, req, ctx), 200, cors);
      if (req.method === "GET" && url.pathname === "/session") return json(await sessionStatus(url.searchParams.get("session_id"), env), 200, cors);
      return new Response("Not found", { status: 404 });
    } catch (e) {
      if (!e.expose) console.error(url.pathname, e.stack || e.message);   // shows in Cloudflare > Observability; never the client's details
      return json({ error: e.expose ? e.message : "Checkout failed. Please email hello@podhouse.media.", code: e.code }, e.expose ? e.status || 400 : 500, cors);
    }
  },
};

// ---------- our own tests ----------
// Same rules as testing.js on the site: the page's flag, an automated browser or script, or a test address. A test never sends Meta a live Lead or Purchase, and never changes a price.
const TEST_EMAIL = /[@.]example\.(com|org|net)$|\.(test|example|invalid)$|@mail\.grokbot\.com$/i;
const BOT = /Headless|Playwright|Puppeteer|PhantomJS|Selenium|WebDriver|Cypress|^(curl|wget|python|node|undici|axios)\b/i;
const isTest = (o, req) => o.test === true || BOT.test(req.headers.get("User-Agent") || "") || BOT.test(req.headers.get("Sec-CH-UA") || "") || TEST_EMAIL.test(String(o.email || "").trim());

// ---------- checkout ----------
async function checkout(o, env, req) {
  const plan = PLANS[o.plan];
  if (o.plan === "fifth") o = await fifthOrder(o, env);   // who, which show and what's in it come from the portal, not from the request
  if (!plan || (o.plan === "extras" && (o.from !== "portal" || !int(o.project)))) throw userErr("Please pick a plan.");
  if (!/^\S+@\S+\.\S+$/.test(o.email || "")) throw userErr("Please enter a valid email.");
  const eps = o.plan === "episode" ? clamp(int(o.episodes), 1, 12) : (plan.episodes || 1);
  const lenX = LENGTH[String(o.length)] ?? 0;
  const rush = o.speed === "rush";
  const items = [];                     // { name, cents, qty, recurring }
  const add = (name, dollars, qty = 1, recurring = false) => qty > 0 && items.push({ name, cents: Math.round(dollars * 100), qty, recurring });

  const code = String(o.coupon || "").toUpperCase();
  let codeUsed = "", trial = false, first = null;   // first: the order number of the first episode that earns this client the $595 month
  const launchOk = code === "LAUNCH" && LAUNCH_PRICES[o.plan] !== undefined;
  if (o.plan === "weekly") {
    const offer = await weeklyOffer(o, env);
    if (launchOk && !showKey(o.show)) throw userErr("Please add your show name to use launch pricing.");
    if (launchOk && offer.no) throw noLaunch(offer.no);
    if (!launchOk && offer.first) { const e = userErr(`You started with a first episode, so your first month is $${LAUNCH_PRICES.weekly}, not $${plan.price}. Check your new total, then continue.`); e.code = "first_month"; throw e; }   // never charge them $850 because a page didn't know
    first = offer.first;
  } else if (launchOk) {
    if (o.plan !== "episode" && late(o)) throw noLaunch("Launch pricing has ended.");
    if (!showKey(o.show)) throw userErr("Please add your show name to use launch pricing.");
    if ((await customers(o.email, env)).length) throw noLaunch("Launch pricing is for new clients only.");
    if ((await priorIntro(env, { show: showKey(o.show) }).catch(() => [])).length) throw noLaunch("Launch pricing has already been used for this show.");   // Notion down: allow, the webhook re-checks
  }
  if (launchOk) {
    codeUsed = "LAUNCH"; trial = o.plan === "episode";   // every $199 first episode gets TRIAL_EXTRAS, whichever page they came from
  }
  if (o.plan === "episode") {
    const free = Math.floor(eps / 4), paid = eps - free;
    if (launchOk) add("First episode edit (launch pricing)", LAUNCH_PRICES.episode, 1);
    add(free ? `Episode edit (buy 3, get 1 free: ${free} free)` : "Episode edit", plan.price, launchOk ? paid - 1 : paid);
  } else if (o.plan === "weekly") {
    add("Weekly show (up to 4 episodes a month, distribution included, 3-month minimum)", plan.price, 1, true);
  } else if (o.plan === "fifth") {
    add(plan.name, plan.price);
  } else if (o.plan === "launch") {
    add(`Show launch${launchOk ? " (launch pricing)" : ""} (2 episodes, show look, cover art, intro/outro music, 5 clips, hosting setup, distribution to top 9 platforms)`, launchOk ? LAUNCH_PRICES.launch : plan.price);
  }
  if (lenX) add(`Extra length (${o.length === "120" ? "90–120" : "60–90"} min)`, lenX, eps);
  if (rush) add("Rush 24-hour turnaround", RUSH, eps);
  const xc = clamp(int(o.extra_cams), 0, 6);
  if (xc) add(`Extra camera angles (${xc} per episode)`, EXTRA_CAM * xc, eps);
  for (const [id, q] of Object.entries(o.addons || {})) {
    const a = ADDONS[id]; if (a && !(id === "pub" && o.plan === "weekly")) add(a.name, a.price, clamp(int(q), 0, a.max));
  }

  if (o.plan === "extras" && !items.length) throw userErr("Pick at least one extra.");

  // A full booking at $0, to check Stripe, Notion and the portal end to end. Off unless the TEST_KEY secret exists: `npx wrangler secret put TEST_KEY` turns it on, `secret delete` turns it off.
  const test = !!env.TEST_KEY && env.TEST_KEY.length >= 32 && o.test_key === env.TEST_KEY;
  if (test) { if (o.plan === "weekly") throw userErr("Test bookings are for one-time plans."); items.forEach(i => { i.cents = 0; }); }

  const ours = test || isTest(o, req);   // wider than `test` above: these pay the normal price unless TEST_KEY made them $0, and the mark keeps the sale out of Meta
  const orderId = "PH-" + Date.now().toString(36).toUpperCase();
  const make = { ...(o.addons || {}) };   // what we have to deliver: extras they bought, plus the trial's. The portal reads "Name xN" as the work to do and the note at the end as the part that was $0, so keep both formats.
  if (trial) for (const [id, n] of Object.entries(TRIAL_EXTRAS)) make[id] = Math.max(0, int(make[id])) + n;
  const distribution = ["weekly", "fifth", "launch"].includes(o.plan) ? "included" : int(make.pub) > 0 ? "added" : "none";   // the portal and Stripe both get this
  if (o.plan === "weekly") make.pub = WEEKLY_PUB; if (o.plan === "fifth") make.pub = 1;
  const extras = Object.entries(make).filter(([id, q]) => ADDONS[id] && int(q) > 0).map(([id, q]) => `${ADDONS[id].name} x${int(q)}`).join(", ") + (trial ? " (1 thumbnail and 1 show notes included in the trial at $0)" : "") + (["weekly", "fifth"].includes(o.plan) ? " (distribution included in Weekly show at $0)" : "");
  const meta = {
    order_id: orderId, plan: o.plan, term: o.term || "", episodes: String(eps), raw_length: String(o.length || "60"),
    cameras: o.cameras || "", turnaround: rush ? "Rush 24h" : "Standard 72h", extras: extras || "None", promo: codeUsed, distribution, ...(first ? { first_order: first } : {}), ...(o.plan === "fifth" ? { fifth: o.pass, title: o.title } : {}),
    name: `${o.first_name || ""} ${o.last_name || ""}`.trim(), phone: o.phone || "", show: o.show || "", hosts: o.hosts || "",
    file_link: o.files_later ? "" : (o.file_link || ""), files_later: o.files_later ? "yes" : "no",
    reference: o.reference || "", heard: o.heard || "", notes: o.notes || "", sms_consent: o.sms_consent ? "yes" : "no",
    utm: Object.entries(o.utm || {}).map(([k, v]) => `${k}=${v}`).join("&"),
    show_key: showKey(o.show), terms_version: String(o.terms_version || ""), terms_accepted_at: String(o.terms_accepted_at || ""),
    renewal_consent: o.renewal_consent ? "yes" : "no", ...(o.plan === "extras" ? { project: String(int(o.project)) } : {}), ...(/^[A-HJ-NP-Z2-9]{6}$/.test(o.ref || "") ? { ref: o.ref, ...(/^[a-f0-9]{32}$/.test(o.ref_v || "") ? { ref_v: o.ref_v } : {}) } : {}), ...(ours ? { ph_test: "yes" } : {}),   // who sent them. The portal gives the credit
  };

  const p = new URLSearchParams();
  const recurring = items.some(i => i.recurring);
  p.set("mode", recurring ? "subscription" : "payment");
  const weeklyOff = launchOk && o.plan === "weekly" ? plan.price - LAUNCH_PRICES.weekly : 0;   // first month only, via a Stripe coupon
  const totalDollars = items.reduce((t, i) => t + i.cents * i.qty, 0) / 100 - weeklyOff;
  if (!test && o.total !== undefined && Math.abs(Number(o.total) - totalDollars) > 0.5) throw userErr("Prices have changed since this page loaded. Please refresh the page and try again.");   // never charge a different amount than the page showed
  p.set("success_url", `${env.SITE_URL}/book.html?paid=1&v=${totalDollars}&p=${encodeURIComponent(o.plan)}&s=${int(o.addons?.social) > 0 ? 1 : 0}&session_id={CHECKOUT_SESSION_ID}${test ? "&test=1" : ""}${ours ? "&ph_test=1" : ""}`);
  p.set("cancel_url", `${env.SITE_URL}/book.html`);
  if (o.from === "portal" && env.PORTAL_URL) { p.set("success_url", `${env.PORTAL_URL}/#paid`); p.set("cancel_url", `${env.PORTAL_URL}/#book`); }
  if (o.plan === "extras" && env.PORTAL_URL) for (const k of ["success_url", "cancel_url"]) p.set(k, `${env.PORTAL_URL}/#project/${int(o.project)}`);   // returning clients go back to their portal
  if (!test) p.set("customer_email", o.email);   // in a test, whoever opens the page types their own
  p.set("client_reference_id", orderId);
  if (o.plan === "fifth") p.set("expires_at", String(Math.floor(Date.now() / 1000) + 1860));   // Stripe's shortest is 30 minutes, so an old link can't be paid next month
  p.set("billing_address_collection", "auto");
  if (!recurring) p.set("invoice_creation[enabled]", "true");   // gives the client an invoice + receipt
  items.forEach((it, i) => {
    p.set(`line_items[${i}][quantity]`, String(it.qty));
    p.set(`line_items[${i}][price_data][currency]`, "usd");
    p.set(`line_items[${i}][price_data][unit_amount]`, String(it.cents));
    p.set(`line_items[${i}][price_data][product_data][name]`, it.name);
    if (it.recurring) p.set(`line_items[${i}][price_data][recurring][interval]`, "month");
  });
  for (const [k, v] of Object.entries(meta)) {
    p.set(`metadata[${k}]`, String(v).slice(0, 500));
    if (recurring) p.set(`subscription_data[metadata][${k}]`, String(v).slice(0, 500));
  }
  // For the server-side Meta Purchase. Website bookings only, and never when the browser opts out of ad tracking.
  if (o.ad && o.from !== "portal" && req.headers.get("Sec-GPC") !== "1") {
    const ad = { fb_ua: req.headers.get("User-Agent"), fb_ip: req.headers.get("CF-Connecting-IP"), fbp: o.ad.fbp, fbc: o.ad.fbc };
    for (const [k, v] of Object.entries(ad)) if (v && String(v).length <= 500) p.set(`metadata[${k}]`, String(v));   // a cut-off ID is useless, so skip it
  }
  if (recurring) {
    if (!o.renewal_consent) throw userErr("Please confirm the monthly renewal terms.");
    const mo = items.find(i => i.recurring);
    if (weeklyOff) p.set("discounts[0][coupon]", env.WEEKLY_LAUNCH_COUPON || "WEEKLY595");
    p.set("custom_text[submit][message]", `${weeklyOff ? `Launch pricing: your first month is $${mo.cents / 100 - weeklyOff}. ` : ""}Weekly show bills $${mo.cents / 100}/month with a 3-month minimum ($${(mo.cents / 100 * 3 - weeklyOff).toLocaleString("en-US")} in all), then renews monthly until you cancel. Cancel online anytime from the link in your receipt emails, or email hello@podhouse.media.`);
  }
  if (!o.terms_version) throw userErr("Please accept the Terms.");
  const s = await stripe("POST", "/v1/checkout/sessions", env, p, test ? { "Stripe-Version": "2023-08-16" } : {});   // the first version that allows a $0 total
  return { url: s.url, order_id: orderId };
}

const late = o => Date.now() - Number(o.first_seen || Date.now()) > LAUNCH_MS;
async function customers(email, env) {
  const q = new URLSearchParams({ query: `email:'${String(email).replace(/['\\]/g, "")}'`, limit: "100" });
  return (await stripe("GET", `/v1/customers/search?${q}`, env)).data || [];
}

// ---------- the first month of Weekly show ----------
// New clients get $595 during the countdown. A client whose only order is a first episode always gets it, once. Every other returning client pays $850.
// This is the only discount: a checkout carries one coupon or none, and there is no first-episode credit to add to it.
async function weeklyOffer(o, env) {
  const who = await customers(o.email, env), first = who.length ? await onlyFirstEpisode(who, env) : null, show = showKey(o.show);
  if (who.length && !first) return { no: "Launch pricing is for new clients, and for clients whose only order is a first episode." };
  if (!first && late(o)) return { no: "Launch pricing has ended." };
  const used = show ? await priorIntro(env, { show, exclude: first }).catch(() => []) : [];   // Notion down: allow, the webhook re-checks
  if (first ? used.some(isWeekly) : used.length) return { no: first ? "This show has already had its $595 month." : "Launch pricing has already been used for this show." };
  return { first };
}
// Their paid checkouts, from Stripe. Extras for a free episode and the 5-clip offer aren't orders. Any other order (a second episode, Weekly show, Show launch) ends the $595 offer, so nobody gets it twice.
async function onlyFirstEpisode(who, env) {
  const pages = await Promise.all(who.slice(0, 30).map(c => stripe("GET", `/v1/checkout/sessions?${new URLSearchParams({ customer: c.id, limit: "100" })}`, env)));
  const all = pages.flatMap(p => p.data || []).filter(s => s.status === "complete" && s.metadata?.order_id && s.metadata.plan !== "extras");
  const sure = all.filter(s => s.payment_status !== "unpaid" || s.metadata.plan !== "episode"), orders = sure.length ? sure : all;   // a bank payment that failed and was booked again isn't a second order
  const m = orders[0]?.metadata;
  return orders.length === 1 && m.plan === "episode" && (PROMO_CODES.includes(m.promo) || m.episodes === "1") ? m.order_id : null;
}
// Anyone can ask this about any email, so it gives one price and no reason. $850 means a stranger, a returning client or a used offer alike, and the countdown is left out: it would tell them apart.
async function weeklyPrice(o, env) {
  if (!/^\S+@\S+\.\S+$/.test(o.email || "")) throw userErr("Please enter a valid email.");
  return { first_month: (await weeklyOffer({ email: o.email, show: o.show, first_seen: 1 }, env)).first ? LAUNCH_PRICES.weekly : PLANS.weekly.price };
}
// /price and /checkout both answer differently for some emails, so nobody gets to try a long list. Counted per visitor and path by the LOOKUPS binding in wrangler.toml. Without the binding, or if it fails, booking carries on.
// The portal asks from its own server, where many clients can share one address, so each signed-in client is counted on their own. ctx.props proves it's the portal: Cloudflare sets it from the portal's own wrangler.toml, and nothing sent over the internet can. X-Portal-Client alone, or any other header, proves nothing.
// Don't turn on placement for this Worker: Cloudflare then drops ctx.props, and portal clients would share one limit again.
async function limit(req, env, ctx) {
  const client = ctx?.props?.caller === "portal" && /^\d{1,15}$/.test(req.headers.get("X-Portal-Client") || "") ? "portal:" + req.headers.get("X-Portal-Client") : "";
  const ip = req.headers.get("CF-Connecting-IP") || "", [a, b] = ip.split("::"), left = a.split(":"), right = b ? b.split(":") : [];
  const who = ip.includes(":") ? [...left, ...(b === undefined ? [] : Array(Math.max(0, 8 - left.length - right.length)).fill("0")), ...right].slice(0, 4).join(":") : ip;   // one IPv6 home or office is a whole /64
  const r = await env.LOOKUPS?.limit({ key: `${new URL(req.url).pathname}|${client || who}` }).catch(() => null);
  if (r?.success === false) throw Object.assign(userErr("Too many tries. Wait a minute, then try again."), { status: 429 });
}

// ---------- a fifth episode, for Weekly show clients ----------
// The portal knows who owns which show and how many episodes are used. It signs a pass for that client, and we ask it whether the pass is good before opening a checkout.
async function fifthOrder(o, env) {
  const r = o.from === "portal" && env.PORTAL_URL && /^[\w.]{20,200}$/.test(o.pass || "") && await fetch(`${env.PORTAL_URL}/api/fifth/pass`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pass: o.pass }) }).catch(() => null);
  const j = r && await r.json().catch(() => null);
  if (!r || !r.ok || !j?.ok) throw userErr(j?.error || "A fifth episode can only be booked from your portal, on an active Weekly show.");
  const t = (v, n = 500) => String(v || "").slice(0, n), [first_name, ...rest] = t(j.name, 120).split(" ");
  return { plan: "fifth", from: "portal", pass: o.pass, email: j.email, first_name, last_name: rest.join(" "), show: j.show, title: t(o.title, 200), notes: t(o.notes), file_link: t(o.file_link), files_later: !o.file_link,
    cameras: "Up to 3 cameras", heard: "Returning client", terms_version: o.terms_version, terms_accepted_at: o.terms_accepted_at, total: o.total };
}

// ---------- webhook -> Notion ----------
async function webhook(req, env, ctx) {
  const body = await req.text();
  if (!(await verifyStripe(body, req.headers.get("Stripe-Signature") || "", env.STRIPE_WEBHOOK_SECRET))) {
    if (req.headers.get("Stripe-Signature")) console.error("Stripe signature rejected: check STRIPE_WEBHOOK_SECRET");
    return new Response("Bad signature", { status: 400 });
  }
  const evt = JSON.parse(body);
  const ok = ["checkout.session.completed", "checkout.session.async_payment_succeeded"];
  if (!ok.includes(evt.type)) return new Response("ignored");
  const s = evt.data.object;
  // ACH: "completed" arrives first with payment_status "unpaid"; log it as pending, the second event marks it paid.
  const paid = s.payment_status === "paid" || s.payment_status === "no_payment_required";
  const m = s.metadata || {};
  // Same moment the Pixel fires (bank payments count when booked, not days later when they clear), so Meta can match the pair.
  if (evt.type === "checkout.session.completed") ctx.waitUntil(metaPurchase(s, evt.created, env).catch(e => console.error("Meta purchase:", e.message)));
  const existing = await findBooking(m.order_id, env);
  const props = notionProps(s, m, paid);
  if (PROMO_CODES.includes(m.promo)) Object.assign(props, await introCheck(s, m, env).catch(() => ({ "Status": { select: { name: "Check promo" } } })));   // never lose a booking over the check
  if (existing) await saveRow("PATCH", `/v1/pages/${existing}`, env, {}, props, m.ph_test === "yes");
  else await saveRow("POST", "/v1/pages", env, { parent: { database_id: env.NOTION_DB_ID } }, props, m.ph_test === "yes");
  return new Response("ok");
}

// ---------- Meta Conversions API: the same Lead and Purchase the Pixel sends, from our server ----------
// Each pair shares an event name and ID (the form's lead ID, or the Stripe session ID), so Meta counts it once.
const pixelId = env => env.META_PIXEL_ID || "1155623054026915";
const metaOn = env => !!(env.META_CAPI_TOKEN && pixelId(env));
async function metaPurchase(s, at, env) {
  const m = s.metadata || {};
  if (!metaOn(env) || !m.fb_ua) return;                                        // not switched on, opted out, or not a website booking
  if (!(s.amount_total > 0) && m.ph_test !== "yes") return;                    // $0 isn't a sale. Our own $0 test goes on to metaSend, which only ever sends it as TestPurchase
  await metaSend(env, m.ph_test === "yes", { event_name: "Purchase", event_time: at, event_id: s.id, event_source_url: `${env.SITE_URL}/book.html`,
    custom_data: { currency: "USD", value: (s.amount_total || 0) / 100, order_id: m.order_id } },
    { email: s.customer_details?.email || s.customer_email, name: m.name, phone: m.phone, ua: m.fb_ua, ip: m.fb_ip, fbp: m.fbp, fbc: m.fbc });
}

// Thank-you page asks this before the Pixel fires Purchase, so a made-up ?paid=1 URL or the $150 clip-offer click cannot count as a sale.
async function sessionStatus(id, env) {
  if (!/^cs_(test_|live_)?[A-Za-z0-9]+$/.test(id || "")) throw userErr("Missing checkout session.");
  const s = await stripe("GET", `/v1/checkout/sessions/${encodeURIComponent(id)}`, env);
  const complete = s.status === "complete";
  const value = (s.amount_total || 0) / 100;
  return { ok: complete && value > 0, paid: s.payment_status === "paid" || s.payment_status === "no_payment_required", value, currency: String(s.currency || "usd").toUpperCase(), id: s.id };
}
async function metaLead(o, env, req) {
  const h = n => req.headers.get(n) || "";
  if (!metaOn(env) || !o.ad || h("Sec-GPC") === "1" || !h("User-Agent")) return;                       // not switched on, or opted out of ad tracking
  if (!/^lead_[\w-]{8,60}$/.test(o.event_id || "") || !["qualified", "qualified-surcharge", "manual-review"].includes(o.route)) return;   // same rule as the Pixel: weekly or every-2-weeks shows
  const t = v => String(v || "").slice(0, 60);
  await metaSend(env, isTest(o, req), { event_name: "Lead", event_time: Math.floor(Date.now() / 1000), event_id: o.event_id, event_source_url: `${env.SITE_URL}/first-episode`,
    custom_data: { currency: "USD", value: 199, content_name: "Qualified $199 trial lead", publish_frequency: t(o.cadence), camera_count: t(o.cameras), length_bucket: t(o.length) } },
    { email: o.email, name: o.name, ua: h("User-Agent"), ip: h("CF-Connecting-IP"), fbp: o.ad.fbp, fbc: o.ad.fbc });
}
async function metaSend(env, test, event, who) {   // names, emails and phones are hashed before they leave
  // Meta still counts events that carry a test code, so our tests go out under another name, and only when META_TEST_EVENT_CODE is set. META_TEST_CODE alone never sends them.
  if (test && !env.META_TEST_EVENT_CODE) return;
  const code = test ? env.META_TEST_EVENT_CODE : env.META_TEST_CODE;
  if (test) event = { ...event, event_name: "Test" + event.event_name };
  const hash = async v => { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join(""); };
  const [first, ...rest] = String(who.name || "").toLowerCase().split(/\s+/).map(w => w.replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  let phone = String(who.phone || "").replace(/\D/g, "").replace(/^0+/, ""); if (phone.length === 10) phone = "1" + phone;
  const id = v => (v && String(v).length <= 500 ? String(v) : undefined);
  const user = { client_user_agent: who.ua, client_ip_address: who.ip || undefined, fbp: id(who.fbp), fbc: id(who.fbc) };
  const secret = { em: String(who.email || "").trim().toLowerCase(), ph: phone.length >= 11 ? phone : "", fn: first || "", ln: rest.join("") };
  for (const [k, v] of Object.entries(secret)) if (v) user[k] = [await hash(v)];
  const r = await fetch(`https://graph.facebook.com/v25.0/${pixelId(env)}/events`, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      access_token: env.META_CAPI_TOKEN, ...(code ? { test_event_code: code } : {}),
      data: [{ ...event, action_source: "website", user_data: user }],
    }),
  });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(`${r.status} ${j.error?.message || ""}`); }
}

// ---------- /first-episode eligibility form: save every answer as a Notion row (Status "Lead") ----------
async function lead(o, env, req, ctx) {
  if (o.website) return { ok: true };                                   // honeypot: bots fill the hidden field
  const email = String(o.email || "").trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw userErr("Please enter a valid email.");
  ctx.waitUntil(metaLead(o, env, req).catch(e => console.error("Meta lead:", e.message)));   // on its own, so a Meta or Notion problem never blocks the other
  const t = v => String(v || "").slice(0, 300);
  const text = v => ({ rich_text: v ? [{ text: { content: String(v).slice(0, 2000) } }] : [] });
  const answers = [
    `Publishes: ${t(o.cadence)}`, `Cameras: ${t(o.cameras)}`, `Raw length: ${t(o.length)}`,
    `Edits now: ${t(o.editor)}`, `Wants it back: ${t(o.timing)}`, `Route: ${t(o.route)}`, o.notes ? `Notes: ${t(o.notes)}` : "",
  ].filter(Boolean).join("\n");
  const props = {
    "Name": { title: [{ text: { content: `Lead · ${t(o.show) || t(o.name) || email}` } }] },
    "Client": text(t(o.name)),
    "Email": { email },
    "Status": { select: { name: "Lead" } },
    "Reference": { url: /^https?:\/\//.test(o.link || "") ? String(o.link).slice(0, 500) : null },
    "Notes": text(answers),
    "UTM": text(t(o.utm)),
    "Booked at": { date: { start: new Date().toISOString() } },
  };
  await saveRow("POST", "/v1/pages", env, { parent: { database_id: env.NOTION_DB_ID } }, props, isTest(o, req));
  return { ok: true };
}

// Saves a booking or lead. Our own tests get "TEST" in the name, "test=true" in the notes, and a tick in the "Test" checkbox when the database has one.
async function saveRow(method, path, env, rest, props, test) {
  if (!test) return notion(method, path, env, { ...rest, properties: props });
  const before = (text, v) => [{ text: { content: text } }, ...v];
  const marked = { ...props, "Name": { title: before("TEST · ", props.Name.title) }, "Notes": { rich_text: before("test=true\n", props.Notes.rich_text) } };
  try { return await notion(method, path, env, { ...rest, properties: { ...marked, "Test": { checkbox: true } } }); }
  catch (e) { if (e.status !== 400) throw e; }   // 400: nothing was saved, most likely because there is no "Test" checkbox
  return notion(method, path, env, { ...rest, properties: marked });
}

function notionProps(s, m, paid) {
  const text = v => ({ rich_text: v ? [{ text: { content: String(v).slice(0, 2000) } }] : [] });
  const sel = v => (v ? { select: { name: String(v).slice(0, 100) } } : { select: null });
  const url = v => ({ url: /^https?:\/\//.test(v || "") ? v : null });
  const planName = { episode: "Per episode", weekly: "Weekly show", launch: "Show launch", fifth: "Weekly show, 5th episode", extras: "Extras" }[m.plan] || m.plan;
  return {
    "Name": { title: [{ text: { content: `${m.show || m.name || "New booking"} · ${m.order_id}` } }] },
    "Order ID": text(m.order_id),
    "Client": text(m.name),
    "Email": { email: s.customer_details?.email || s.customer_email || null },
    "Phone": { phone_number: m.phone || null },
    "Plan": sel(planName + (m.term ? ` (${m.term === "monthly" ? "month to month" : "3-month"})` : "")),
    "Episodes": { number: Number(m.episodes) || 1 },
    "Raw length": sel(m.raw_length === "120" ? "90–120 min" : m.raw_length === "90" ? "60–90 min" : "Up to 60 min"),
    "Cameras": sel(m.cameras),
    "Turnaround": sel(m.turnaround),
    "Extras": text(m.extras),
    "Promo": text(m.promo),
    "Total": { number: (s.amount_total || 0) / 100 },
    "Payment": sel(paid ? "Paid" : "ACH pending"),
    "Status": sel("Booked"),
    "File link": url(m.file_link),
    "Files later": { checkbox: m.files_later === "yes" },
    "Hosts & guests": text(m.hosts),
    "Reference": url(m.reference),
    "Heard about us": sel(m.heard),
    "Notes": text(m.notes),
    "SMS consent": { checkbox: m.sms_consent === "yes" },
    "UTM": text(m.utm),
    "Stripe": url(s.subscription ? `https://dashboard.stripe.com/subscriptions/${s.subscription}` : s.payment_intent ? `https://dashboard.stripe.com/payments/${s.payment_intent}` : `https://dashboard.stripe.com/checkout/sessions/${s.id}`),
    "Booked at": { date: { start: new Date((s.created || Date.now() / 1000) * 1000).toISOString() } },
  };
}

async function findBooking(orderId, env) {
  if (!orderId) return null;
  const r = await notion("POST", `/v1/databases/${env.NOTION_DB_ID}/query`, env, {
    filter: { property: "Order ID", rich_text: { equals: orderId } }, page_size: 1,
  });
  return r.results?.[0]?.id || null;
}

// ---------- launch pricing repeat check ----------
// One launch price per person, business and show, plus one $595 Weekly month for a client who started with a first episode. Changing the email doesn't help: we also match the
// card/bank fingerprint Stripe gives every payment method and a normalized show name.
// Matches are flagged in Notion ("Promo check") so Brady can charge the difference or cancel before editing.
function showKey(name) {
  return String(name || "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/).filter(w => w && !["the", "podcast", "pod", "show", "a"].includes(w)).join("");
}
async function payFingerprint(s, env) {
  if (!s.payment_intent && !s.subscription) return "";
  try {
    const pm = (s.payment_intent ? (await stripe("GET", `/v1/payment_intents/${s.payment_intent}?expand[]=payment_method`, env)).payment_method
      : (await stripe("GET", `/v1/subscriptions/${s.subscription}?expand[]=default_payment_method`, env)).default_payment_method) || {};
    return pm.card?.fingerprint || pm.us_bank_account?.fingerprint || "";
  } catch { return ""; }
}
const isWeekly = row => /^Weekly/.test(row.properties?.Plan?.select?.name || "");
async function priorIntro(env, { show, fp, email, exclude }) {   // past bookings at a launch price, for the same show, card or email
  const or = [];
  if (show) or.push({ property: "Show key", rich_text: { equals: show } });
  if (fp) or.push({ property: "Pay fingerprint", rich_text: { equals: fp } });
  if (email) or.push({ property: "Email", email: { equals: email } });
  if (!or.length) return [];
  await ensureCheckProps(env);
  const and = [{ or: PROMO_CODES.map(c => ({ property: "Promo", rich_text: { equals: c } })) }, { or }];
  if (exclude) and.push({ property: "Order ID", rich_text: { does_not_equal: exclude } });
  const r = await notion("POST", `/v1/databases/${env.NOTION_DB_ID}/query`, env, { filter: { and }, page_size: 100 });
  return r.results || [];
}
async function introCheck(s, m, env) {
  const fp = await payFingerprint(s, env), weekly = m.plan === "weekly";
  const past = await priorIntro(env, { show: m.show_key, fp, email: weekly ? s.customer_details?.email || s.customer_email : "", exclude: m.order_id });
  const hit = m.first_order ? past.some(isWeekly) : past.length > 0;   // a first-episode client's own $199 booking is expected. A second $595 month isn't
  const txt = v => ({ rich_text: v ? [{ text: { content: v } }] : [] });
  return {
    "Pay fingerprint": txt(fp), "Show key": txt(m.show_key || ""),
    "Promo check": { select: { name: hit ? "Possible repeat launch pricing" : "OK" } },
    ...(hit ? { "Status": { select: { name: "Check promo" } } } : {}),
  };
}
let checkPropsReady = false;   // adds the 3 columns to the Bookings database the first time they're needed
async function ensureCheckProps(env) {
  if (checkPropsReady) return;
  await notion("PATCH", `/v1/databases/${env.NOTION_DB_ID}`, env, { properties: {
    "Pay fingerprint": { rich_text: {} }, "Show key": { rich_text: {} },
    "Promo check": { select: { options: [{ name: "OK", color: "green" }, { name: "Possible repeat launch pricing", color: "red" }] } },
  } });
  checkPropsReady = true;
}

// ---------- helpers ----------
async function stripe(method, path, env, params, extra = {}) {
  const r = await fetch("https://api.stripe.com" + path, {
    method,
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded", ...extra },
    body: method === "GET" ? undefined : params.toString(),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`Stripe: ${j.error?.message || r.status}`);
  return j;
}

async function notion(method, path, env, body) {
  const r = await fetch("https://api.notion.com" + path, {
    method,
    headers: { Authorization: `Bearer ${env.NOTION_TOKEN}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(`Notion: ${j.message || r.status}`), { status: r.status });
  return j;
}

async function verifyStripe(payload, header, secret) {
  const items = String(header || "").split(",").map(kv => kv.split("="));
  const t = (items.find(([k]) => k === "t") || [])[1];
  const sigs = items.filter(([k]) => k === "v1").map(([, v]) => v).filter(Boolean);
  if (!t || !sigs.length || !secret) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;   // 5-minute tolerance
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`));
  const hex = [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, "0")).join("");
  return sigs.some(sig => timingSafeEqual(hex, sig));
}
function timingSafeEqual(a, b) { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }
function noLaunch(msg) { const e = userErr(msg); e.code = "no_launch"; return e; }   // the page switches to regular prices
function userErr(msg) { const e = new Error(msg); e.expose = true; return e; }
function int(v) { return Math.trunc(Number(v) || 0); }
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
function json(obj, status, headers) { return new Response(JSON.stringify(obj), { status, headers: { ...headers, "Content-Type": "application/json" } }); }

export { verifyStripe, sessionStatus, pixelId, metaOn };
