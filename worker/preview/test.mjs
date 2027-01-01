// Browser test for the tracking preview:  node test.mjs https://podhouse-tracking-preview.example.workers.dev [screenshot-folder]
// Checks Meta tracking and GA4 end to end. Google's real gtag.js loads, but every collect request is answered here and never leaves this computer.
// Needs Chrome and puppeteer-core. Set CHROME and PUPPETEER_DIR (a folder whose node_modules has puppeteer-core) if they aren't in the usual places.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
const BASE = (process.argv[2] || "").replace(/\/+$/, ""), SHOTS = process.argv[3], GA = "G-F0P0Q0KQS5";
if (!/^https?:\/\/[^/]+$/.test(BASE)) { console.error("Usage: node preview-test.mjs <base URL> [screenshot folder]"); process.exit(2); }
if (/(^|\.)podhouse\.media$/.test(new URL(BASE).hostname)) { console.error("This is the live site. The test submits forms, so it only runs on a preview."); process.exit(2); }
const load = dir => { try { return createRequire(join(dir, "x.js"))("puppeteer-core"); } catch { return null; } };
const puppeteer = load(process.env.PUPPETEER_DIR || import.meta.dirname) || load("/workspace/ph-podhouse-deploy/tools");
if (!puppeteer) { console.error("puppeteer-core not found. Set PUPPETEER_DIR."); process.exit(2); }

const OUT = ["facebook.com", "facebook.net", "google-analytics.com", "analytics.google.com", "doubleclick.net", "stripe.com", "notion.com", "checkout.podhouse.media", "portal.podhouse.media", "calendar.app.google"];
const is = (h, d) => h === d || h.endsWith("." + d), sleep = ms => new Promise(r => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--disable-blink-features=AutomationControlled", "--host-resolver-rules=" + OUT.flatMap(d => [`MAP ${d} 127.0.0.1:9`, `MAP *.${d} 127.0.0.1:9`]).join(",")] });   // second lock: these names go nowhere
let fails = 0; const leaks = new Set(), ok = (n, c, x) => { if (!c) fails++; console.log(`${c ? "PASS" : "FAIL"} ${n}${c ? "" : " " + (JSON.stringify(x) || "").slice(0, 900)}`); };
const probe = await (await b.newPage()).goto(BASE + "/first-episode"); await sleep(300);
if (probe.status() !== 200 || !probe.headers()["x-preview-commit"]) { console.error(`STOPPED: ${BASE} answered ${probe.status()}${probe.headers()["cf-mitigated"] ? " with Cloudflare's bot check" : " and doesn't look like the preview"}. Nothing was tested.`); await b.close(); process.exit(2); }
console.log("preview built from", probe.headers()["x-preview-commit"]);

const Q = "?utm_source=meta&utm_medium=paid&utm_campaign=ph_l1&utm_content=h4_recorded_tuesday&fbclid=TEST123", ME = { show: "Mock Show Zebra", name: "Mockname Person", email: "mock.person@podhouse.media" };   // not an example.com address: testing.js and the Worker treat those as tests
const UA = (await b.userAgent()).replace("Headless", ""), V = UA.match(/Chrome\/(\d+)/)[1], HINTS = { brands: [{ brand: "Chromium", version: V }, { brand: "Google Chrome", version: V }], platform: "Linux", platformVersion: "", architecture: "x86", model: "", mobile: false };
const normal = p => p.setUserAgent(UA, HINTS);   // looks like an ordinary visitor: automated browsers never send a Lead or Purchase
async function open({ noPixel, noGa, gpc, leadDelay = 0, w = 1440, h = 900 } = {}) {
  const c = await b.createBrowserContext(), p = await c.newPage(); await normal(p); await p.setViewport({ width: w, height: h, isMobile: w < 500, hasTouch: w < 500 });
  p.errs = []; p.ga = []; p.tags = []; p.posts = [];
  p.on("pageerror", e => p.errs.push(e.message)); p.on("console", m => { if (m.type() === "error") p.errs.push(m.text() + " " + (m.location()?.url || "")); });
  if (gpc) { await p.setExtraHTTPHeaders({ "Sec-GPC": "1" }); await p.evaluateOnNewDocument(() => Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { get: () => true })); }
  await p.evaluateOnNewDocument(() => { const f = window.fetch; window.fetch = async (u, o) => { const r = await f(u, o); if (String(u).startsWith("/api/")) { const all = JSON.parse(sessionStorage.t_posts || "[]"); all.push({ path: String(u).split("?")[0], status: r.status, sent: o?.body, body: await r.clone().json().catch(() => null) }); sessionStorage.t_posts = JSON.stringify(all); } return r; }; });
  await p.setRequestInterception(true);
  p.on("request", async r => {
    const u = new URL(r.url()), d = /^http/.test(u.protocol) && OUT.find(d => is(u.hostname, d));
    if (u.hostname === "www.googletagmanager.com") { if (noGa) return r.abort(); if (u.pathname === "/gtag/js") p.tags.push(u.searchParams.get("id")); else return r.respond({ status: 204 }); }
    if (d && /google/.test(d) && d !== "calendar.app.google" && /\/collect$/.test(u.pathname)) {   // one request can carry several events, one per body line
      const body = r.postData() || (r.hasPostData() ? await r.fetchPostData().catch(() => "") : "") || "";
      for (const line of body ? body.split(/\r?\n/) : [""]) { const q = new URLSearchParams(u.search + "&" + line); p.ga.push({ at: Date.now(), ev: q.get("en"), tid: q.get("tid"), dl: q.get("dl"), dr: q.get("dr"), q, raw: r.url() + "\n" + line }); }
      return r.respond({ status: 204, headers: { "Access-Control-Allow-Origin": new URL(BASE).origin, "Access-Control-Allow-Credentials": "true" } }).catch(() => {});
    }
    if (d) { leaks.add(u.origin + u.pathname); return r.abort().catch(() => {}); }
    if (noPixel && u.pathname === "/preview-pixel.js") return r.abort();
    if (u.pathname === "/api/lead" && leadDelay) await sleep(leadDelay);
    r.continue().catch(() => {});
  });
  p.sync = async () => p.posts = await p.evaluate(() => JSON.parse(sessionStorage.t_posts || "[]"));
  p.px = () => p.evaluate(() => JSON.parse(sessionStorage.ph_preview_pixel || "[]")); p.done = () => c.close(); return p;
}
const fill = (p, cad, cams = "2") => p.evaluate((cad, cams, me) => { for (const [n, v] of [["cadence", cad], ["cameras", cams], ["length", "Up to 60 minutes"]]) [...document.querySelectorAll(`[name=${n}]`)].find(x => x.value === v).click(); for (const [i, v] of Object.entries(me)) document.getElementById(i).value = v; document.getElementById("eligBtn").click(); }, cad, cams, ME);
const until = async (f, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) { const v = await f().catch(() => null); if (v) return v; } return null; };
const go = (p, path) => p.goto(BASE + path, { waitUntil: "domcontentloaded", timeout: 30000 }).then(() => sleep(500));
const ev = (px, n) => px.filter(x => x.call[1] === n), srv = p => p.posts.find(x => x.path === "/api/lead"), saved = p => until(async () => { await p.sync(); return srv(p); }), ga = (p, n) => p.ga.filter(x => x.ev === n);
const hashes = [ME.email, "mockname", "person"].flatMap(v => { const d = createHash("sha256").update(v).digest(); return [d.toString("hex"), d.toString("base64"), d.toString("base64url")]; });   // Google can send contact details hashed, as em=tv.1~em.<hash>
const clean = p => p.ga.filter(x => { const raw = decodeURIComponent(x.raw); return /mock|zebra|example\.com|session_id|cs_test|fbclid|TEST123|tv\.1~|[?&\n](em|eme)=/i.test(raw) || hashes.some(h => raw.includes(h)) || x.tid !== GA; });

async function full() { const p = await open(); await go(p, "/first-episode" + Q); await until(async () => ga(p, "page_view").length);
  const pv = ga(p, "page_view")[0], fbc0 = await p.evaluate(() => (document.cookie.match(/_fbc=([^;]*)/) || [])[1]);
  ok("GA4: page_view with the property ID and the ad's UTMs", pv?.tid === GA && /utm_source=meta/.test(pv.dl) && /utm_content=h4_recorded_tuesday/.test(pv.dl), pv);
  ok("landing: _fbc cookie is fb.1.<ms>.TEST123", /^fb\.1\.\d{13}\.TEST123$/.test(fbc0), fbc0);
  await fill(p, "Weekly"); await until(() => p.evaluate(() => /book\.html/.test(location.pathname) && document.readyState === "complete")); await until(async () => ga(p, "generate_lead").length, 8000); await p.sync();
  const g = ga(p, "generate_lead"), L = ev(await p.px(), "Lead"), s = srv(p), m = s?.body?.preview_meta?.[0]?.data?.[0], u = m?.user_data || {};
  ok("GA4: exactly one generate_lead request, sent even though the page moves on to booking", g.length === 1 && g[0].tid === GA, p.ga.map(x => x.ev));
  ok("GA4: generate_lead has value 199, USD and the three show answers", g[0]?.q.get("epn.value") === "199" && g[0].q.get("cu") === "USD" && g[0].q.get("ep.publish_frequency") === "Weekly" && (g[0].q.get("ep.camera_count") || g[0].q.get("epn.camera_count")) === "2" && g[0].q.get("ep.length_bucket") === "Up to 60 minutes", g[0]?.raw);
  if (g[0]) console.log("     collect:", g[0].raw.split("?")[0], Object.fromEntries([...g[0].q].filter(([k]) => /^(tid|en|cu|dl|ep)/.test(k))));
  ok("Meta: one browser Lead and one server Lead, same event_id", L.length === 1 && s?.body.preview_meta.length === 1 && L[0].call[3].eventID === m.event_id, [L, s]);
  ok("Meta: Lead is 199 (number) USD on both sides", L[0]?.call[2].value === 199 && L[0].call[2].currency === "USD" && m?.custom_data.value === 199 && m.custom_data.currency === "USD", [L, m]);
  ok("Meta: server Lead has fbc, fbp, ip, ua, hashed email, url, source", u.fbc === fbc0 && /^fb\.1\.\d+\.\d+/.test(u.fbp) && !!u.client_ip_address && /Chrome/.test(u.client_user_agent) && /^[a-f0-9]{64}$/.test(u.em?.[0]) && !/mock\.person@/.test(JSON.stringify(m)) && m.action_source === "website" && m.event_source_url === new URL(BASE).origin + "/first-episode", m);
  ok("booking URL keeps fbclid and UTMs", /fbclid=TEST123/.test(p.url()) && /utm_content=h4_recorded_tuesday/.test(p.url()), p.url());
  await sleep(500); await p.evaluate(() => document.getElementById("later").click()); await p.evaluate(() => document.getElementById("nextBtn").click()); await sleep(400);
  await p.evaluate(() => { document.getElementById("terms").click(); document.getElementById("nextBtn").click(); });
  const P = await until(async () => { const e = ev(await p.px(), "Purchase"); return e.length && e; }); await p.sync(); const co = p.posts.find(x => x.path === "/api/checkout"), sm = co?.body?.preview_meta?.[0]?.data?.[0];
  ok("Meta: browser and server Purchase share the session ID, 199 (number) USD", P?.length === 1 && sm?.event_name === "Purchase" && P[0].call[3].eventID === sm.event_id && P[0].call[2].value === 199 && P[0].call[2].currency === "USD" && sm.custom_data.value === 199 && sm.custom_data.currency === "USD", [P, co]);
  ok("Meta: server Purchase has fbc, fbp, ip, ua, email", sm?.user_data.fbc === fbc0 && !!sm.user_data.fbp && !!sm.user_data.client_ip_address && !!sm.user_data.client_user_agent && /^[a-f0-9]{64}$/.test(sm.user_data.em[0]), sm);
  const links = await p.evaluate(() => [CONFIG.clipOfferLink, ...[...document.querySelectorAll("a[href]")].map(a => a.href)].filter(h => /stripe\.com|(portal|checkout)\.podhouse|calendar\.app/.test(h)));
  ok("paid page: no link to real Stripe, portal, checkout or calendar", !links.length, links);
  await until(async () => ga(p, "page_view").length >= 3); const n = p.ga.length; await p.reload({ waitUntil: "domcontentloaded" }); await until(async () => p.ga.length > n); await sleep(1000);
  ok("refresh: Purchase doesn't count twice", ev(await p.px(), "Purchase").length === 1);
  ok("GA4: no name, email (plain or hashed), show, Stripe session or click ID in any request", p.ga.length > 3 && !clean(p).length, clean(p).map(x => x.raw)); ok("GA4: a paid booking isn't logged as a site search", !ga(p, "view_search_results").length, p.ga.map(x => x.ev)); ok("full flow: no page errors", !p.errs.length, p.errs); await p.done(); }
async function others(cad) { const p = await open(); await go(p, "/first-episode" + Q); await until(async () => ga(p, "page_view").length); await fill(p, cad); await until(async () => /book\.html/.test(p.url())); await until(async () => ga(p, "page_view").length > 1); await sleep(5500); await p.sync();   // GA4 can hold events for 5 seconds
  ok(`${cad}: saved, but no Lead and no generate_lead`, srv(p)?.status === 200 && !srv(p).body.preview_meta.length && !ev(await p.px(), "Lead").length && !ga(p, "generate_lead").length, [p.posts, p.ga.map(x => x.ev)]); await p.done(); }
async function review() { const p = await open({ w: 390, h: 844 }); await go(p, "/first-episode" + Q); await fill(p, "Every 2 weeks", "6+"); await saved(p); await until(async () => ga(p, "generate_lead").length, 9000);
  ok("every 2 weeks, 6+ cameras, phone: Lead on both sides, one generate_lead, review message shown", ev(await p.px(), "Lead").length === 1 && srv(p)?.body.preview_meta.length === 1 && ga(p, "generate_lead").length === 1 && !clean(p).length && await p.evaluate(() => document.getElementById("routeReview").style.display === "block"), [p.posts, p.ga.map(x => x.ev)]); await p.done(); }
async function wander() { const p = await open({ noPixel: true, noGa: true }); await go(p, "/first-episode" + Q); const t = Date.now(); await sleep(1000); await go(p, "/"); await go(p, "/first-episode"); await fill(p, "Weekly"); await saved(p); const u = srv(p)?.body.preview_meta[0]?.data[0].user_data, at = +(u?.fbc || "").split(".")[2];
  ok("Pixel and Google blocked, homepage and back: server Lead still has fbc, dated at the click", /^fb\.1\.\d{13}\.TEST123$/.test(u?.fbc) && at <= t, [u, t]); ok("...the UTMs are still saved and the form still works", /utm_source=meta.*fbclid=TEST123/.test(JSON.parse(srv(p)?.sent || "{}").utm) && !!await until(async () => /book\.html/.test(p.url())), srv(p)); await p.done(); }
async function gpc() { const p = await open({ gpc: true }); await go(p, "/first-episode" + Q); await fill(p, "Weekly"); await saved(p); await until(async () => /book\.html/.test(p.url())); await sleep(1500);
  ok("Global Privacy Control: lead saved, nothing for Meta or Google, nothing stored", srv(p)?.body.ok && !srv(p).body.preview_meta.length && !(await p.px()).length && !p.tags.length && !p.ga.length && await p.evaluate(() => !localStorage.ph_visit && !/_fb|_ga/.test(document.cookie)), [p.posts, p.tags, p.ga.length]); await p.done(); }
async function leave() { const p = await open({ leadDelay: 4000 }); await go(p, "/first-episode" + Q); await fill(p, "Weekly"); await sleep(300); await p.sync(); ok("slow save (4s): browser Lead is already out at 0.3s", ev(await p.px(), "Lead").length === 1 && !srv(p)); await p.done(); }
async function smoke(w, h) { await Promise.all(["/first-episode", "/", "/book.html", "/partners.html", "/refer.html"].map(async path => { const p = await open({ w, h }); await p.goto(BASE + path, { waitUntil: "load", timeout: 40000 }); await until(async () => ga(p, "page_view").length);
    const r = await p.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, h1: document.querySelector("h1")?.textContent.trim().slice(0, 50), ph: (document.body.innerText.match(/\[[A-Z ]{2,}\]|TBD|lorem/gi) || []) }));
    ok(`${w}px ${path}: renders cleanly; gtag ${GA} loads and sends one page_view`, r.over <= 0 && !!r.h1 && !r.ph.length && !p.errs.length && p.tags.join() === GA && ga(p, "page_view").length === 1 && !clean(p).length, [r, p.errs, p.tags, p.ga.map(x => x.ev)]);
    if (SHOTS) await p.screenshot({ path: join(SHOTS, `${w}-${path.replace(/\W/g, "") || "home"}.png`) }); await p.done(); })); }
async function hostile() { const p = await open(); await go(p, "/book.html?paid=1&p=episode&s=1&session_id=cs_test_bad&ref=MAYA7K&email=mock@example.com&q=Mockname&search=zebra&plan=zebra&from=Mockname&utm_source=meta#ref=MAYA7K"); await until(async () => p.ga.length); await sleep(5500);
  ok("odd links: nothing but the UTMs reaches Google, and no search is logged", p.ga.length > 0 && !clean(p).length && !p.ga.some(x => /MAYA7K/.test(x.raw)) && !ga(p, "view_search_results").length && /utm_source=meta/.test(p.ga[0].dl), p.ga.map(x => x.raw));
  const hidden = () => p.evaluate(() => document.getElementById("oto").style.display === "none"), a = await hidden(); await p.reload({ waitUntil: "domcontentloaded" }); await sleep(500); ok("paid page: clips offer stays hidden for someone who bought them, also after a refresh", a && await hidden()); await p.done(); }
async function redirects() { const p = await open(); for (const x of ["privacy", "terms"]) { await go(p, "/" + x); ok(`/${x} still opens the ${x} pop-up, and carries the tag`, !!await until(() => p.evaluate(x => location.hash === "#" + x && document.getElementById("dlg-" + x).open, x), 5000) && (await p.evaluate(async x => (await fetch("/" + x)).text(), x)).includes("/ga.js"), p.url()); } await p.done(); }
const r = await Promise.allSettled([full(), others("Monthly"), others("Not publishing yet"), review(), wander(), gpc(), leave(), redirects(), hostile(), smoke(1440, 900).then(() => smoke(390, 844))]);
r.forEach((x, i) => { if (x.status === "rejected") ok("scenario " + i + " finished", false, x.reason.stack); });
const evil = await fetch(BASE + "/api/lead", { method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" }); ok("API refuses other sites", evil.status === 403, evil.status);
ok("no page tried to reach Meta, Stripe, Notion, the portal, the calendar or live checkout", !leaks.size, [...leaks]);
console.log(fails ? `${fails} FAILED` : "ALL PASSED"); await b.close(); process.exit(fails ? 1 : 0);
