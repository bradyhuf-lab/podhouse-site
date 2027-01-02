import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker, { verifyStripe, pixelId, metaOn } from "./worker.js";

const ORIGIN = "https://podhouse.media";
const SECRET = "whsec_test_secret";

async function sign(payload, secret, t = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`));
  const hex = [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, "0")).join("");
  return `t=${t},v1=${hex}`;
}

function env(extra = {}) {
  return {
    ALLOWED_ORIGIN: ORIGIN,
    PORTAL_URL: "https://portal.podhouse.media", SITE_URL: ORIGIN,
    STRIPE_SECRET_KEY: "sk_test_dummy",
    STRIPE_WEBHOOK_SECRET: SECRET,
    NOTION_TOKEN: "ntn_dummy",
    NOTION_DB_ID: "db_dummy",
    META_PIXEL_ID: "1155623054026915",
    ...extra,
  };
}

const ctx = { waitUntil() {} };

describe("worker basics", () => {
  it("defaults the Meta pixel ID and keeps CAPI off without a token", () => {
    assert.equal(pixelId({}), "1155623054026915");
    assert.equal(metaOn({ META_PIXEL_ID: "1155623054026915" }), false);
    assert.equal(metaOn({ META_CAPI_TOKEN: "tok", META_PIXEL_ID: "1155623054026915" }), true);
  });

  it("restricts CORS to podhouse.media", async () => {
    const r = await worker.fetch(new Request("https://checkout.podhouse.media/lead", { method: "OPTIONS" }), env(), ctx);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("Access-Control-Allow-Origin"), ORIGIN);
    assert.match(r.headers.get("Access-Control-Allow-Methods"), /GET/);
  });
});

describe("Stripe webhook signatures", () => {
  it("accepts a signature over the raw body and rejects a tampered body", async () => {
    const body = '{"id":"evt_1","type":"ping"}';
    const header = await sign(body, SECRET);
    assert.equal(await verifyStripe(body, header, SECRET), true);
    assert.equal(await verifyStripe(body + " ", header, SECRET), false);
    assert.equal(await verifyStripe(body, header, "wrong"), false);
    assert.equal(await verifyStripe(body, "", SECRET), false);
  });

  it("rejects unsigned webhook posts before parsing JSON", async () => {
    const r = await worker.fetch(new Request("https://checkout.podhouse.media/webhook", {
      method: "POST", body: '{"type":"checkout.session.completed"}',
    }), env(), ctx);
    assert.equal(r.status, 400);
    assert.equal(await r.text(), "Bad signature");
  });
});

describe("verified Purchase lookup", () => {
  let originalFetch;
  beforeEach(() => { originalFetch = globalThis.fetch; });
  afterEach(() => { globalThis.fetch = originalFetch; });

  it("refuses a missing or made-up session id", async () => {
    const r = await worker.fetch(new Request("https://checkout.podhouse.media/session?session_id=paid"), env(), ctx);
    assert.equal(r.status, 400);
    const j = await r.json();
    assert.match(j.error, /checkout session/i);
  });

  it("returns the Stripe amount only for a completed paid session", async () => {
    globalThis.fetch = async (url) => {
      assert.match(String(url), /\/v1\/checkout\/sessions\/cs_test_abc123/);
      return new Response(JSON.stringify({
        id: "cs_test_abc123", status: "complete", payment_status: "paid", amount_total: 19900, currency: "usd",
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const r = await worker.fetch(new Request("https://checkout.podhouse.media/session?session_id=cs_test_abc123"), env(), ctx);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("Access-Control-Allow-Origin"), ORIGIN);
    assert.deepEqual(await r.json(), { ok: true, paid: true, value: 199, currency: "USD", id: "cs_test_abc123" });
  });

  it("does not treat a $0 test session as a sale", async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({
      id: "cs_test_zero", status: "complete", payment_status: "no_payment_required", amount_total: 0, currency: "usd",
    }), { status: 200, headers: { "Content-Type": "application/json" } });
    const r = await worker.fetch(new Request("https://checkout.podhouse.media/session?session_id=cs_test_zero"), env(), ctx);
    const j = await r.json();
    assert.equal(j.ok, false);
    assert.equal(j.value, 0);
  });
});

describe("qualified Lead conditioning", () => {
  let originalFetch, calls;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
    calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url: String(url), body: opts?.body });
      if (String(url).includes("api.notion.com")) return new Response(JSON.stringify({ id: "page" }), { status: 200 });
      if (String(url).includes("graph.facebook.com")) return new Response(JSON.stringify({ events_received: 1 }), { status: 200 });
      return originalFetch(url, opts);
    };
  });
  afterEach(() => { globalThis.fetch = originalFetch; });

  it("does not send a Meta Lead for monthly or not-yet-publishing shows", async () => {
    const pending = [];
    const r = await worker.fetch(new Request("https://checkout.podhouse.media/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Test", Origin: ORIGIN },
      body: JSON.stringify({
        email: "skip@example.com", name: "Skip Lead", show: "Monthly Show",
        cadence: "Monthly", cameras: "2", length: "Up to 60 minutes",
        route: "not-eligible", event_id: "lead_abcdefgh", ad: { fbp: "fb.1.1.1", fbc: "" },
      }),
    }), env({ META_CAPI_TOKEN: "tok" }), { waitUntil(p) { pending.push(p); } });
    assert.equal(r.status, 200);
    await Promise.all(pending);
    assert.equal(calls.some(c => c.url.includes("graph.facebook.com")), false);
  });

  it("sends a Meta Lead with the same event_id for a weekly show", async () => {
    const pending = [];
    const r = await worker.fetch(new Request("https://checkout.podhouse.media/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Test", "CF-Connecting-IP": "1.2.3.4", Origin: ORIGIN },
      body: JSON.stringify({
        email: " Lead@PodHouse.media ", name: "Ada Lovelace", show: "Weekly Show",
        cadence: "Weekly", cameras: "3", length: "Up to 60 minutes",
        route: "qualified", event_id: "lead_abcdefgh", ad: { fbp: "fb.1.1.1", fbc: "fb.1.1.click" },
      }),
    }), env({ META_CAPI_TOKEN: "tok" }), { waitUntil(p) { pending.push(p); } });
    assert.equal(r.status, 200);
    await Promise.all(pending);
    const capi = calls.find(c => c.url.includes("graph.facebook.com"));
    assert.ok(capi);
    assert.match(capi.url, /\/v25\.0\/1155623054026915\/events$/);
    const payload = JSON.parse(capi.body);
    assert.equal(payload.data[0].event_name, "Lead");
    assert.equal(payload.data[0].event_id, "lead_abcdefgh");
    assert.equal(payload.access_token, "tok");
    assert.ok(Array.isArray(payload.data[0].user_data.em));
    assert.equal(payload.data[0].user_data.em[0].length, 64);
    const { event_time, user_data: u, ...e } = payload.data[0];
    assert.ok(Math.abs(Date.now() / 1000 - event_time) < 60);
    assert.deepEqual([u.fbp, u.fbc, u.client_ip_address, u.client_user_agent], ["fb.1.1.1", "fb.1.1.click", "1.2.3.4", "Test"]);
    assert.equal(u.em[0], createHash("sha256").update("lead@podhouse.media").digest("hex"));
    assert.equal(e.action_source, "website");
    assert.equal(e.event_source_url, ORIGIN + "/first-episode");
    assert.strictEqual(e.custom_data.value, 199); assert.equal(e.custom_data.currency, "USD");
  });
});

describe("verified Stripe Purchase to CAPI", () => {
  let originalFetch, calls;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
    calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url: String(url), body: opts?.body });
      if (String(url).includes("api.notion.com")) {
        if (String(url).includes("/query")) return new Response(JSON.stringify({ results: [] }), { status: 200 });
        return new Response(JSON.stringify({ id: "page" }), { status: 200 });
      }
      if (String(url).includes("graph.facebook.com")) return new Response(JSON.stringify({ events_received: 1 }), { status: 200 });
      return originalFetch(url, opts);
    };
  });
  afterEach(() => { globalThis.fetch = originalFetch; });

  it("sends Purchase with the Stripe session ID after a signed webhook", async () => {
    const event = {
      id: "evt_1", type: "checkout.session.completed", created: 1798400000,
      data: { object: {
        id: "cs_test_paid1", payment_status: "paid", amount_total: 19900, customer_email: "buyer@example.com",
        customer_details: { email: "buyer@example.com" }, created: 1798400000,
        metadata: { order_id: "PH-TEST", name: "Ada Lovelace", phone: "4805550100", fb_ua: "TestUA", fb_ip: "1.2.3.4", fbp: "fb.1.1.1", fbc: "fb.1.1.click", plan: "episode", episodes: "1" },
      } },
    };
    const body = JSON.stringify(event);
    const pending = [];
    const r = await worker.fetch(new Request("https://checkout.podhouse.media/webhook", {
      method: "POST", headers: { "Stripe-Signature": await sign(body, SECRET) }, body,
    }), env({ META_CAPI_TOKEN: "tok" }), { waitUntil(p) { pending.push(p); } });
    assert.equal(await r.text(), "ok");
    await Promise.all(pending);
    const capi = calls.find(c => c.url.includes("graph.facebook.com"));
    assert.ok(capi);
    const payload = JSON.parse(capi.body);
    assert.equal(payload.data[0].event_name, "Purchase");
    assert.equal(payload.data[0].event_id, "cs_test_paid1");
    assert.strictEqual(payload.data[0].custom_data.value, 199);
    assert.equal(payload.data[0].custom_data.currency, "USD");
    assert.equal(payload.data[0].action_source, "website");
    assert.equal(payload.data[0].event_source_url, ORIGIN + "/book.html");
    assert.equal(payload.data[0].user_data.client_ip_address, "1.2.3.4");
    assert.equal(payload.data[0].user_data.client_user_agent, "TestUA");
    assert.equal(payload.data[0].user_data.fbp, "fb.1.1.1");
    assert.equal(payload.data[0].user_data.fbc, "fb.1.1.click");
    assert.equal(payload.data[0].user_data.em[0].length, 64);
    assert.equal(payload.data[0].user_data.ph[0].length, 64);
    assert.equal(payload.data[0].user_data.fn[0].length, 64);
    assert.equal(payload.data[0].user_data.ln[0].length, 64);
  });
});

describe("trial extras at checkout", () => {
  let originalFetch, sent;
  beforeEach(() => {
    originalFetch = globalThis.fetch; sent = null;
    globalThis.fetch = async (url, opts) => {
      const u = String(url), ok = o => new Response(JSON.stringify(o), { status: 200 });
      if (u.includes("/v1/customers/search")) return ok({ data: u.includes("returning") ? [{ id: "cus_1" }] : [] });
      if (u.includes("/v1/checkout/sessions")) { sent = new URLSearchParams(opts.body); return ok({ url: "https://checkout.stripe.com/x" }); }
      if (u.includes("api.notion.com")) return ok({ results: [] });
      throw new Error("Unexpected request: " + u);
    };
  });
  afterEach(() => { globalThis.fetch = originalFetch; });

  const book = o => worker.fetch(new Request("https://checkout.podhouse.media/checkout", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ plan: "episode", episodes: 1, length: "60", email: "new@example.com", show: "Trial Show", terms_version: "t", addons: {}, ...o }),
  }), env(), ctx);
  const cents = () => { let t = 0; for (let i = 0; sent.has(`line_items[${i}][quantity]`); i++) t += sent.get(`line_items[${i}][quantity]`) * sent.get(`line_items[${i}][price_data][unit_amount]`); return t; };
  const trial = { coupon: "LAUNCH", offer: "first-episode" }, extras = () => sent.get("metadata[extras]");

  it("lists the included thumbnail and show notes on a trial order and still charges $199", async () => {
    assert.equal((await book({ ...trial, total: 199 })).status, 200);
    assert.equal(cents(), 19900);
    assert.equal(extras(), "Custom thumbnail x1, Show notes x1 (1 thumbnail and 1 show notes included in the trial at $0)");
  });

  it("charges only for the ones bought on top, and lists the full number to deliver", async () => {
    assert.equal((await book({ ...trial, addons: { notes: 2, thumb: 1 }, total: 339 })).status, 200);
    assert.equal(cents(), 33900);
    assert.match(extras(), /Show notes x3/);
    assert.match(extras(), /Custom thumbnail x2/);
    assert.match(extras(), / \(1 thumbnail and 1 show notes included in the trial at \$0\)$/);
  });

  it("sells the episode teaser at $125, on its own or on a trial", async () => {
    assert.equal((await book({ ...trial, addons: { teaser: 1 }, total: 324 })).status, 200);
    assert.equal(cents(), 32400);
    assert.match(extras(), /Episode teaser \(60-second opener\) x1/);
    assert.doesNotMatch(extras(), /Vertical clips/);
  });

  it("adds one set to a multi-episode trial order", async () => {
    assert.equal((await book({ ...trial, episodes: 2, total: 549 })).status, 200);
    assert.match(extras(), /Custom thumbnail x1, Show notes x1/);
  });

  it("keeps the $199 first episode after the countdown, but not the timed plans", async () => {
    const old = Date.now() - 30 * 864e5;
    for (const first_seen of ["", old]) {
      assert.equal((await book({ coupon: "LAUNCH", first_seen, total: 199 })).status, 200);
      assert.equal(cents(), 19900);
      assert.match(extras(), /^Custom thumbnail x1, Show notes x1 /);   // from the homepage too, not only the ad page
    }
    for (const [plan, total] of [["weekly", 595], ["launch", 999]]) {
      const r = await book({ coupon: "LAUNCH", plan, first_seen: old, total, renewal_consent: true });
      assert.notEqual(r.status, 200);
      assert.equal((await r.json()).code, "no_launch");
    }
  });

  it("gives nothing extra to orders that aren't a $199 first episode", async () => {
    for (const o of [{ total: 350 }, { offer: "first-episode", total: 350 }, { ...trial, plan: "launch", total: 999 }]) {
      assert.equal((await book(o)).status, 200);
      assert.equal(extras(), "None");
    }
  });

  it("still refuses returning clients and totals that don't match", async () => {
    assert.equal((await (await book({ ...trial, email: "returning@example.com" })).json()).code, "no_launch");
    assert.equal((await book({ ...trial, total: 109 })).status, 400);
    assert.equal(sent, null);
  });

  it("passes a referral code on to the portal, and drops anything that isn't one", async () => {
    const ref = () => new URLSearchParams(sent).get("metadata[ref]");
    assert.equal((await book({ ref: "MAYA7K", total: 350 })).status, 200); assert.equal(ref(), "MAYA7K");
    await book({ ref: "MAYA7K", ref_v: "a".repeat(32), total: 350 }); assert.equal(new URLSearchParams(sent).get("metadata[ref_v]"), "a".repeat(32)); await book({ ref: "MAYA7K", ref_v: "x", total: 350 }); assert.equal(new URLSearchParams(sent).get("metadata[ref_v]"), null);
    for (const bad of ["", "maya7k", "MAYA7K<script>", "OOOOOO"]) { await book({ ref: bad, total: 350 }); assert.equal(ref(), null); }
  });

  it("sells extras for a free episode at full price, and never the episode or a discount", async () => {
    const x = { plan: "extras", from: "portal", project: 41, addons: { clip: 2, notes: 1 }, speed: "rush", length: "90", extra_cams: 1, total: 360 }, lines = () => [...new URLSearchParams(sent)].filter(([k]) => /unit_amount/.test(k)).map(([, v]) => +v);
    assert.equal((await book(x)).status, 200); assert.deepEqual(lines().sort((a, b) => a - b), [3500, 5000, 5000, 7500, 10000]); assert.equal(new URLSearchParams(sent).get("metadata[project]"), "41"); assert.match(extras(), /Vertical clips x2, Show notes x1/); assert.match(new URLSearchParams(sent).get("success_url"), /#project\/41$/);
    for (const bad of [{ ...x, from: "" }, { ...x, project: 0 }, { ...x, project: "x" }, { ...x, addons: {}, speed: "standard", length: "60", extra_cams: 0, total: 0 }, { ...x, total: 1 }]) { sent = null; assert.equal((await book(bad)).status, 400); assert.equal(sent, null); }
    assert.equal((await book({ ...x, coupon: "LAUNCH" })).status, 200); assert.equal(lines().reduce((a, b) => a + b, 0) , 31000);
  });
});

describe("Weekly show: distribution, the $595 month and the fifth episode", () => {
  let originalFetch, sent, past, rows, asked, pass;
  const order = (order_id, o = {}) => ({ status: "complete", payment_status: "paid", metadata: { order_id, plan: "episode", episodes: "1", promo: "", ...o } }), first = order("PH-1", { promo: "LAUNCH" });
  const weeklyRow = { properties: { Plan: { select: { name: "Weekly show (3-month)" } } } }, episodeRow = { properties: { Plan: { select: { name: "Per episode" } } } };
  beforeEach(() => {
    originalFetch = globalThis.fetch; sent = null; past = null; rows = []; asked = []; pass = null;
    globalThis.fetch = async (url, opts = {}) => {
      const u = new URL(url), ok = (o, status = 200) => new Response(JSON.stringify(o), { status });
      if (u.pathname === "/v1/customers/search") return ok({ data: past ? [{ id: "cus_1" }] : [] });
      if (u.pathname === "/v1/checkout/sessions" && opts.method === "GET") return ok({ data: past });
      if (u.pathname === "/v1/checkout/sessions") { sent = new URLSearchParams(opts.body); return ok({ url: "https://checkout.stripe.com/x" }); }
      if (u.pathname.startsWith("/v1/subscriptions/")) return ok({ default_payment_method: { card: { fingerprint: "fp_sub" } } });
      if (u.hostname === "api.notion.com") { asked.push([opts.method, u.pathname, JSON.parse(opts.body)]); return ok({ results: /query$/.test(u.pathname) && asked.at(-1)[2].filter.and ? rows : [] }); }
      if (u.href === "https://portal.podhouse.media/api/fifth/pass") return pass && JSON.parse(opts.body).pass === pass ? ok({ ok: true, email: "owner@show.co", name: "Wes Kay", show: "Weekly Wes" }) : ok({ error: "No." }, 400);
      throw new Error("Unexpected request: " + u);
    };
  });
  afterEach(() => { globalThis.fetch = originalFetch; });
  const post = (path, o) => worker.fetch(new Request("https://checkout.podhouse.media" + path, { method: "POST", body: JSON.stringify(o) }), env(), ctx);
  const old = Date.now() - 30 * 864e5, weekly = o => post("/checkout", { plan: "weekly", email: "c@show.co", show: "My Show", terms_version: "t", renewal_consent: true, addons: {}, coupon: "LAUNCH", first_seen: old, total: 595, ...o });
  const lines = () => [...sent].filter(([k]) => /^line_items.*\[name\]$/.test(k)).map(([k, v]) => [v, +sent.get(k.replace("[product_data][name]", "[unit_amount]")) / 100]);

  it("includes distribution in Weekly show without charging, whatever the page sends", async () => {
    assert.equal((await weekly({ coupon: "", first_seen: old, total: 850, addons: { pub: 4 } })).status, 200);
    assert.deepEqual(lines(), [["Weekly show (up to 4 episodes a month, distribution included, 3-month minimum)", 850]]);
    for (const k of ["metadata", "subscription_data[metadata]"]) assert.equal(sent.get(k + "[distribution]"), "included");
    assert.equal(sent.get("metadata[extras]"), "Distribution to Apple, Spotify & YouTube x4 (distribution included in Weekly show at $0)");
    sent = null; assert.equal((await weekly({ coupon: "", total: 890, addons: { pub: 1 } })).status, 400); assert.equal(sent, null);   // an old page that added $40
  });
  it("still sells distribution at $40 on single episodes, only when picked", async () => {
    const ep = o => post("/checkout", { plan: "episode", episodes: 1, email: "c@show.co", show: "My Show", terms_version: "t", ...o });
    assert.equal((await ep({ addons: { pub: 1 }, total: 390 })).status, 200); assert.deepEqual(lines().at(-1), ["Distribution to Apple, Spotify & YouTube", 40]); assert.equal(sent.get("metadata[distribution]"), "added");
    assert.equal((await ep({ addons: {}, total: 350 })).status, 200); assert.equal(lines().length, 1); assert.equal(sent.get("metadata[distribution]"), "none");
  });
  it("gives a first-episode client $595 after the countdown, even though the show used the $199 price", async () => {
    past = [first]; rows = [episodeRow];
    assert.equal((await weekly()).status, 200);
    assert.equal(sent.get("discounts[0][coupon]"), "WEEKLY595"); assert.equal(sent.get("metadata[first_order]"), "PH-1");
    assert.deepEqual(await (await post("/price", { email: "c@show.co", show: "My Show", first_seen: old })).json(), { first_month: 595 });
    for (const o of [order("PH-1"), order("PH-1", { promo: "LAUNCH", episodes: "4" }), { ...first, payment_status: "unpaid" }]) { past = [o]; assert.equal((await weekly()).status, 200); }
    past = [first, { status: "open", metadata: { order_id: "PH-2", plan: "weekly" } }, { status: "complete", metadata: {} }, order("PH-3", { plan: "extras" }), { ...first, payment_status: "unpaid" }]; assert.equal((await weekly()).status, 200);   // none of these is another order
  });
  it("never charges a first-episode client $850 for month one", async () => {
    past = [first]; const r = await weekly({ coupon: "", total: 850 }); assert.equal(r.status, 400); assert.equal((await r.json()).code, "first_month"); assert.equal(sent, null);
  });
  it("gives $595 once, and never to other returning clients", async () => {
    for (const p of [[first, order("PH-2", { plan: "weekly" })], [first, order("PH-2")], [order("PH-2", { plan: "launch" })], [order("PH-2", { plan: "weekly" })], [order("PH-2", { episodes: "4" })], []]) for (const first_seen of [old, Date.now()]) {
      past = p; const r = await weekly({ first_seen }); assert.equal((await r.json()).code, "no_launch"); assert.equal(sent, null);
      assert.equal((await (await post("/price", { email: "c@show.co", first_seen })).json()).first_month, 850);
    }
    past = [first]; rows = [weeklyRow]; assert.equal((await (await weekly()).json()).code, "no_launch");   // another email already used it for this show
  });
  it("keeps $595 for new clients during the countdown only", async () => {
    assert.equal((await weekly({ first_seen: Date.now() })).status, 200); assert.equal((await (await weekly()).json()).code, "no_launch");
  });
  it("/price gives one price and nothing that tells a stranger from a returning client", async () => {
    const ask = async o => { const r = await post("/price", { email: "c@show.co", show: "My Show", ...o }); return [r.status, await r.json()]; }, answers = [];
    for (const p of [null, [], [first, order("PH-2")], [order("PH-2", { plan: "weekly" })]]) for (const first_seen of [undefined, old, Date.now()]) { past = p; answers.push(await ask({ first_seen })); }
    past = [first]; rows = [weeklyRow]; answers.push(await ask());
    for (const a of answers) assert.deepEqual(a, [200, { first_month: 850 }]);
  });
  it("stops someone trying a list of emails on /price or /checkout, and carries on if the counter is missing or fails", async () => {
    const keys = [], ask = (path, ip, LOOKUPS) => worker.fetch(new Request("https://checkout.podhouse.media" + path, { method: "POST", headers: { "CF-Connecting-IP": ip }, body: JSON.stringify({ plan: "weekly", email: "c@show.co", show: "My Show", terms_version: "t", renewal_consent: true, coupon: "LAUNCH", total: 595 }) }), env({ LOOKUPS }), ctx);
    const count = { limit: async ({ key }) => { keys.push(key); return { success: keys.filter(k => k === key).length <= 2 }; } };
    for (const path of ["/price", "/checkout"]) {
      assert.deepEqual([(await ask(path, "1.2.3.4", count)).status, (await ask(path, "1.2.3.4", count)).status], [200, 200]); sent = null;
      const r = await ask(path, "1.2.3.4", count); assert.equal(r.status, 429); assert.match((await r.json()).error, /Wait a minute/); assert.equal(sent, null); assert.equal((await ask(path, "5.6.7.8", count)).status, 200);
      for (const broken of [undefined, { limit: async () => { throw new Error("down"); } }]) assert.equal((await ask(path, "1.2.3.4", broken)).status, 200);
    }
    keys.length = 0; for (const ip of ["2001:db8::1", "2001:db8:0:0:9:8:7:6", "2001:db8:0:1::1"]) await ask("/price", ip, count); assert.deepEqual(keys, ["/price|2001:db8:0:0", "/price|2001:db8:0:0", "/price|2001:db8:0:1"]);
  });
  it("counts each portal client on their own, and only believes the portal's binding about who is asking", async () => {
    const keys = [], LOOKUPS = { limit: async ({ key }) => { keys.push(key); return { success: keys.filter(k => k === key).length <= 2 }; } };
    const ask = async (headers, props, path = "/price") => (await worker.fetch(new Request("https://checkout.podhouse.media" + path, { method: "POST", headers, body: JSON.stringify({ plan: "weekly", email: "c@show.co", show: "My Show", terms_version: "t", renewal_consent: true, coupon: "LAUNCH", total: 595 }) }), env({ LOOKUPS }), { ...ctx, props })).status;
    const portal = { caller: "portal" }, shared = "2a06:98c0:3600::103";
    for (const path of ["/price", "/checkout"]) {
      for (const id of ["7", "8"]) for (const want of [200, 200, 429]) assert.equal(await ask({ "X-Portal-Client": id, "CF-Connecting-IP": shared }, portal, path), want);   // one client running out doesn't stop the next
      assert.ok(keys.includes(path + "|portal:7") && keys.includes(path + "|portal:8"));
    }
    keys.length = 0; let n = 0;   // an ordinary visitor, trying every header they can: always the same counter
    for (const props of [undefined, {}]) for (const h of [{}, { "X-Portal-Client": String(++n) }, { "X-Portal-Client": "9", Origin: "https://portal.podhouse.media", "CF-Worker": "podhouse.media", "X-Real-IP": "9.9.9.9", "X-Forwarded-For": "8.8.8.8", "ctx-props": '{"caller":"portal"}' }]) assert.equal(await ask({ ...h, "CF-Connecting-IP": "1.2.3.4" }, props), keys.length <= 2 ? 200 : 429);
    assert.deepEqual([...new Set(keys)], ["/price|1.2.3.4"]);
    keys.length = 0; await ask({ "X-Portal-Client": "7|x", "CF-Connecting-IP": "1.2.3.4" }, portal); await ask({ "X-Portal-Client": "7", "CF-Connecting-IP": "1.2.3.4" }, { caller: "other" }); assert.deepEqual(keys, ["/price|1.2.3.4", "/price|1.2.3.4"]);
  });
  it("someone with no orders, like a client added to the portal by hand, doesn't get $595 from the portal's first_seen: 1", async () => {
    for (past of [null, []]) {   // not in Stripe at all, or in Stripe without an order
      sent = null; const r = await post("/price", { email: "c@show.co", show: "My Show", first_seen: 1 }); assert.deepEqual(await r.json(), { first_month: 850 });
      for (const from of ["portal", undefined]) { const no = await weekly({ from, first_seen: 1, coupon: "LAUNCH", total: 595 }); assert.equal(no.status, 400); assert.equal((await no.json()).code, "no_launch"); assert.equal(sent, null); }
      assert.equal((await weekly({ from: "portal", first_seen: 1, coupon: "", total: 850 })).status, 200); assert.equal(sent.has("discounts[0][coupon]"), false);
    }
    past = [first]; assert.deepEqual(await (await post("/price", { email: "c@show.co", show: "My Show", first_seen: 1 })).json(), { first_month: 595 });
  });
  it("never combines $595 with a first-episode credit", async () => {
    past = [first]; assert.equal((await weekly({ credit: 199, total: 396 })).status, 400); assert.equal(sent, null);
    assert.equal((await weekly({ credit: 199, discounts: ["X"], promotion_code: "X" })).status, 200);
    assert.deepEqual([...sent.keys()].filter(k => /discount|promotion/.test(k)), ["discounts[0][coupon]"]);
  });
  it("flags a second $595 month after payment, but not the client's own first episode", async () => {
    const paid = async (row, m = {}) => { rows = row; asked = []; const body = JSON.stringify({ type: "checkout.session.completed", data: { object: { id: "cs_1", subscription: "sub_1", payment_status: "paid", amount_total: 59500, customer_details: { email: "c@show.co" }, metadata: { order_id: "PH-9", plan: "weekly", term: "3mo", promo: "LAUNCH", show_key: "my", first_order: "PH-1", ...m } } } });
      await worker.fetch(new Request("https://checkout.podhouse.media/webhook", { method: "POST", headers: { "Stripe-Signature": await sign(body, SECRET) }, body }), env(), ctx); return asked.find(a => a[1] === "/v1/pages")[2].properties; };
    assert.equal((await paid([episodeRow]))["Promo check"].select.name, "OK"); const q = asked.find(a => /query$/.test(a[1]) && a[2].filter.and)[2].filter.and[1].or; assert.ok(q.some(x => x.email?.equals === "c@show.co") && q.some(x => x.rich_text?.equals === "fp_sub"));
    assert.equal((await paid([episodeRow, weeklyRow])).Status.select.name, "Check promo"); assert.equal((await paid([episodeRow], { first_order: undefined })).Status.select.name, "Check promo");
  });
  it("sells a fifth episode at $213, only with a pass the portal accepts, for the client the portal names", async () => {
    const fifth = o => post("/checkout", { plan: "fifth", from: "portal", pass: "1.2.3.4.aaaaaaaaaaaaaaaaaaaa", email: "evil@x.co", show: "Other", title: "Ep 5", terms_version: "t", addons: { clip: 2 }, speed: "rush", ...o });
    for (const o of [{}, { from: "" }, { pass: "" }]) { assert.equal((await fifth(o)).status, 400); assert.equal(sent, null); }
    pass = "1.2.3.4.aaaaaaaaaaaaaaaaaaaa"; assert.equal((await fifth({ total: 1 })).status, 400); assert.equal(sent, null);
    assert.equal((await fifth({ total: 213 })).status, 200); assert.deepEqual(lines(), [["Fifth episode this month, Weekly show", 213]]); assert.equal(sent.get("mode"), "payment"); assert.equal(sent.get("customer_email"), "owner@show.co"); assert.equal(sent.get("metadata[show]"), "Weekly Wes"); assert.equal(sent.get("metadata[fifth]"), pass); assert.equal(sent.get("metadata[distribution]"), "included");
  });
});
