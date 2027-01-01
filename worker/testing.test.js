// Our own tests never send Meta a live Lead or Purchase, and never change what a booking costs.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import worker from "./worker.js";

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36", REAL = "ada@podhouse.media";
const env = extra => ({ ALLOWED_ORIGIN: "https://podhouse.media", SITE_URL: "https://podhouse.media", STRIPE_SECRET_KEY: "x", STRIPE_WEBHOOK_SECRET: "whsec", NOTION_TOKEN: "x", NOTION_DB_ID: "db", META_CAPI_TOKEN: "tok", ...extra });
let real, meta, rows, stripe, notion;
beforeEach(() => {
  real = globalThis.fetch; meta = []; rows = []; stripe = null; notion = () => 200;
  globalThis.fetch = async (url, o) => {
    const u = new URL(String(url)), ok = (x, status = 200) => new Response(JSON.stringify(x), { status });
    if (u.hostname === "graph.facebook.com") { meta.push(JSON.parse(o.body)); return ok({}); }
    if (u.pathname.startsWith("/v1/pages")) { const p = JSON.parse(o.body).properties, status = notion(p); rows.push({ p, status }); return ok({ message: "x" }, status); }
    if (u.hostname === "api.notion.com") return ok({ results: [] });
    if (u.pathname === "/v1/customers/search") return ok({ data: [] });
    if (u.pathname === "/v1/checkout/sessions") { stripe = new URLSearchParams(o.body); return ok({ url: "https://checkout.stripe.com/x" }); }
    throw new Error("Unexpected request: " + u);
  };
});
afterEach(() => { globalThis.fetch = real; });
async function post(path, body, { headers, extra, raw } = {}) {
  const jobs = [], r = await worker.fetch(new Request("https://checkout.podhouse.media" + path, { method: "POST", headers: { "Content-Type": "application/json", "User-Agent": CHROME, ...headers }, body: raw || JSON.stringify(body) }), env(extra), { waitUntil: p => jobs.push(p) });
  await Promise.all(jobs); return r;
}
const lead = (o, x) => post("/lead", { email: REAL, name: "Ada Lovelace", show: "Weekly Show", cadence: "Weekly", cameras: "2", length: "Up to 60 minutes", route: "qualified", event_id: "lead_abcdefgh", ad: { fbp: "fb.1.1.1" }, ...o }, x);
const book = (o, x) => post("/checkout", { plan: "episode", episodes: 1, length: "60", email: REAL, show: "Weekly Show", terms_version: "t", addons: {}, coupon: "LAUNCH", total: 199, ad: { fbp: "fb.1.1.1" }, ...o }, x);
async function paid(extra, cents = 19900) {   // Stripe's webhook for the checkout just made
  const metadata = Object.fromEntries([...stripe].filter(([k]) => k.startsWith("metadata[")).map(([k, v]) => [k.slice(9, -1), v])), t = Math.floor(Date.now() / 1000), e = new TextEncoder();
  const raw = JSON.stringify({ type: "checkout.session.completed", created: t, data: { object: { id: "cs_test_1", payment_status: "paid", amount_total: cents, metadata } } });
  const key = await crypto.subtle.importKey("raw", e.encode("whsec"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), sig = Buffer.from(await crypto.subtle.sign("HMAC", key, e.encode(`${t}.${raw}`))).toString("hex");
  return post("/webhook", null, { raw, extra, headers: { "Stripe-Signature": `t=${t},v1=${sig}` } });
}
const TESTS = {
  "the page's flag": [{ test: true }], "headless Chrome": [{}, { headers: { "User-Agent": CHROME.replace("Chrome", "HeadlessChrome") } }], "a hidden headless browser": [{}, { headers: { "Sec-CH-UA": '"HeadlessChrome";v="143"' } }],
  "a Playwright user agent": [{}, { headers: { "User-Agent": "Playwright/1.63" } }], "a script": [{}, { headers: { "User-Agent": "python-requests/2.32" } }],
  "the address in 2 of the 5 weekly tests of December 30": [{ email: "test@example.com" }], "the bot's address in the other 3": [{ email: "Someone@mail.grokbot.com " }],
};

describe("our own tests: Lead", () => {
  for (const [name, args] of Object.entries(TESTS)) it(`${name}: saved and marked, nothing sent to Meta, with or without META_TEST_CODE`, async () => {
    for (const extra of [{}, { META_TEST_CODE: "TEST1" }]) {
      rows = []; assert.equal((await lead(args[0], { ...args[1], extra })).status, 200);
      assert.equal(meta.length, 0); assert.equal(rows.length, 1); assert.deepEqual(rows[0].p.Test, { checkbox: true });
      assert.match(rows[0].p.Name.title.map(t => t.text.content).join(""), /^TEST · Lead · /); assert.match(rows[0].p.Notes.rich_text.map(t => t.text.content).join(""), /^test=true\nPublishes: Weekly/);
    }
  });
  it("still saves when Notion has no Test column, and never saves twice after any other error", async () => {
    notion = p => p.Test ? 400 : 200; assert.equal((await lead({ test: true })).status, 200); assert.deepEqual(rows.map(r => r.status), [400, 200]); assert.equal("Test" in rows[1].p, false); assert.match(JSON.stringify(rows[1].p), /test=true/);
    rows = []; notion = () => 502; const e = console.error; console.error = () => {}; assert.equal((await lead({ test: true })).status, 500); console.error = e; assert.equal(rows.length, 1);
  });
  it("with META_TEST_EVENT_CODE: sent as TestLead with that code, never as Lead", async () => {
    await lead({ test: true }, { extra: { META_TEST_EVENT_CODE: "TEST2", META_TEST_CODE: "TEST1" } }); assert.equal(meta.length, 1); assert.equal(meta[0].data[0].event_name, "TestLead"); assert.equal(meta[0].test_event_code, "TEST2");
  });
});

describe("our own tests: booking and Purchase", () => {
  it("costs the same, is marked in Stripe and Notion, and sends no Purchase", async () => {
    await book(); const plain = new Map(stripe); await book({ test: true }); const flagged = new Map(stripe);
    assert.equal(flagged.get("metadata[ph_test]"), "yes"); assert.match(flagged.get("success_url"), /&ph_test=1$/); assert.doesNotMatch(flagged.get("success_url"), /&test=1/);
    const skip = ["metadata[ph_test]", "success_url", "metadata[order_id]", "client_reference_id"]; for (const m of [plain, flagged]) skip.forEach(k => m.delete(k));
    assert.deepEqual(flagged, plain); assert.equal(plain.get("line_items[0][price_data][unit_amount]"), "19900");
    for (const extra of [{}, { META_TEST_CODE: "TEST1" }]) { rows = []; await paid(extra); assert.equal(meta.length, 0); assert.deepEqual(rows[0].p.Test, { checkbox: true }); assert.match(rows[0].p.Name.title[0].text.content, /^TEST/); }
    await paid({ META_TEST_EVENT_CODE: "TEST2" }); assert.equal(meta[0].data[0].event_name, "TestPurchase");
  });
  it("can't be used to pay less", async () => { for (const total of [0, 1]) { stripe = null; assert.equal((await book({ test: true, total })).status, 400); assert.equal(stripe, null); } });
  it("an automated browser or a test address is caught at checkout too", async () => { for (const args of Object.values(TESTS)) { await book(...args); assert.equal(stripe.get("metadata[ph_test]"), "yes"); } });
});

describe("real visitors", () => {
  it("send Lead and Purchase as before, with no test marks anywhere", async () => {
    await lead(); assert.equal(meta[0].data[0].event_name, "Lead"); assert.equal("test_event_code" in meta[0], false); assert.doesNotMatch(JSON.stringify(rows), /test/i); assert.equal("Test" in rows[0].p, false);
    meta = []; rows = []; await book(); assert.equal(stripe.has("metadata[ph_test]"), false); await paid(); assert.equal(meta[0].data[0].event_name, "Purchase"); assert.equal(meta[0].data[0].custom_data.value, 199); assert.equal("Test" in rows[0].p, false);
  });
  it("META_TEST_CODE and META_TEST_EVENT_CODE don't rename or stop their events", async () => { await lead({}, { extra: { META_TEST_CODE: "TEST1", META_TEST_EVENT_CODE: "TEST2" } }); assert.equal(meta[0].data[0].event_name, "Lead"); assert.equal(meta[0].test_event_code, "TEST1"); });
  it("a real address that only looks like a test still counts", async () => { for (const email of ["test@gmail.com", "me@myexample.com", "host@testing.fm", "hi@contest.com"]) { meta = []; await lead({ email }); assert.equal(meta.length, 1, email); } });
});

describe("testing.js", () => {
  const src = readFileSync(new URL("../testing.js", import.meta.url), "utf8"), tab = {};
  const open = (search, { webdriver = false, ua = CHROME, brands, store = tab } = {}) => { const c = vm.createContext({ URLSearchParams, location: { search }, navigator: { webdriver, userAgent: ua, userAgentData: brands && { brands } }, sessionStorage: new Proxy(store, { get: (t, k) => k === "removeItem" ? n => { delete t[n]; } : t[k] }) }); c.window = c; vm.runInContext(src, c); return c.phTest; };
  it("remembers ?ph_test=1 for the tab until ?ph_test=0", () => { assert.equal(open("").on, false); assert.equal(open("?ph_test=1").on, true); assert.equal(open("?plan=episode").on, true); assert.equal(open("?ph_test=0").on, false); assert.equal(open("").on, false); });
  it("spots automated browsers, and leaves others alone", () => { for (const o of [{ webdriver: true }, { ua: CHROME.replace("Chrome", "HeadlessChrome") }, { brands: [{ brand: "HeadlessChrome" }] }]) assert.equal(open("", { store: {}, ...o }).on, true); assert.equal(open("", { store: {}, brands: [{ brand: "Google Chrome" }] }).is(REAL), false); });
  it("uses the same test addresses as the Worker", () => { const rule = s => s.match(/TEST_EMAIL = (.*?);/)[1]; assert.equal(rule(src), rule(readFileSync(new URL("./worker.js", import.meta.url), "utf8"))); assert.equal(open("", { store: {} }).is(" a@Example.com "), true); });
});

describe("a $0 booking made with TEST_KEY", () => {
  const TEST_KEY = "k".repeat(32), zero = extra => book({ test_key: TEST_KEY }, { extra: { TEST_KEY, ...extra } });
  it("is marked as a test, and META_TEST_CODE alone never sends it", async () => {
    const extra = { META_TEST_CODE: "TEST1" }; await zero(extra);
    assert.equal(stripe.get("metadata[ph_test]"), "yes");
    await paid(extra, 0); assert.equal(meta.length, 0); assert.match(JSON.stringify(rows.at(-1).p), /test=true/);
  });
  it("goes out only as TestPurchase, when META_TEST_EVENT_CODE is set", async () => {
    const extra = { META_TEST_EVENT_CODE: "TEST2" }; await zero(extra); await paid(extra, 0);
    assert.deepEqual(meta.map(m => [m.data[0].event_name, m.test_event_code]), [["TestPurchase", "TEST2"]]);
  });
  it("a wrong key changes nothing: normal price, no mark", async () => {
    await book({ test_key: "x".repeat(32) }, { extra: { TEST_KEY } });
    assert.equal(stripe.get("metadata[ph_test]"), null);
    assert.ok([...stripe].some(([k, v]) => /unit_amount/.test(k) && Number(v) > 0));
  });
  it("an unmarked $0 session sends nothing", async () => {
    await book(); await paid({ META_TEST_CODE: "TEST1" }, 0); assert.equal(meta.length, 0);
  });
});
