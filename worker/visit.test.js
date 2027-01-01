import { describe, it } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync, readdirSync } from "node:fs";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const src = read("visit.js"), DAY = 864e5, T0 = 1798800000000;
function browser() {   // one visitor: storage and cookies survive from page to page
  const store = {}, b = { store, cookie: "", gpc: undefined, blocked: false };
  b.open = (search, now = T0) => {
    class D extends Date { static now() { return now; } }
    const c = vm.createContext({ URLSearchParams, Date: D, location: { search }, phConsent: { off: !!b.gpc }, document: { get cookie() { return b.cookie; } },
      localStorage: { getItem: k => { if (b.blocked) throw new Error("blocked"); return store[k] ?? null; }, setItem: (k, v) => { if (b.blocked) throw new Error("blocked"); store[k] = v; }, removeItem: k => { delete store[k]; } } });
    c.window = c; const v = vm.runInContext(src + ";phVisit", c);
    return { ids: () => JSON.parse(JSON.stringify(v.adIds())), pass: JSON.parse(JSON.stringify(v.pass)) };
  };
  return b;
}

describe("visit.js", () => {
  it("builds fbc as fb.1.<ms>.<fbclid> when the Pixel is blocked, without changing the click ID", () => {
    assert.deepEqual(browser().open("?utm_source=meta&fbclid=IwAR_aB-c.D").ids(), { fbp: "", fbc: `fb.1.${T0}.IwAR_aB-c.D` });
  });
  it("keeps the click, its first-seen time and the UTMs on later pages", () => {
    const b = browser(); b.open("?utm_source=meta&fbclid=TEST123");
    const later = b.open("?plan=episode", T0 + 3 * DAY);
    assert.equal(later.ids().fbc, `fb.1.${T0}.TEST123`);
    assert.deepEqual(later.pass, [["utm_source", "meta"], ["fbclid", "TEST123"]]);
    assert.equal(b.open("?fbclid=TEST123", T0 + DAY).ids().fbc, `fb.1.${T0}.TEST123`);
  });
  it("uses the Pixel's cookies when they match, and a newer click when they don't", () => {
    const b = browser(); b.cookie = `_fbp=fb.1.5.9; _fbc=fb.1.${T0 - 40}.TEST123`;
    assert.deepEqual(b.open("?fbclid=TEST123").ids(), { fbp: "fb.1.5.9", fbc: `fb.1.${T0 - 40}.TEST123` });
    assert.equal(b.open("?fbclid=NEW", T0 + DAY).ids().fbc, `fb.1.${T0 + DAY}.NEW`);
    b.cookie = `_fbc=fb.1.${T0 + 2 * DAY}.NEWEST`;
    assert.equal(b.open("", T0 + 3 * DAY).ids().fbc, `fb.1.${T0 + 2 * DAY}.NEWEST`);
  });
  it("forgets after 90 days, and invents nothing without an ad click", () => {
    const b = browser(); b.open("?fbclid=OLD");
    const v = b.open("", T0 + 91 * DAY);
    assert.deepEqual([v.ids(), v.pass], [{ fbp: "", fbc: "" }, []]);
  });
  it("returns no ad IDs and stores nothing after Decline or with Global Privacy Control", () => {
    const b = browser(); b.open("?fbclid=A"); b.gpc = true;
    assert.equal(b.open("?utm_source=meta&fbclid=B").ids(), null);
    assert.deepEqual(b.store, {});
  });
  it("still works with storage blocked or damaged", () => {
    const b = browser(); b.blocked = true; assert.equal(b.open("?fbclid=A").ids().fbc, `fb.1.${T0}.A`);
    for (const bad of ["{", "5", "null", '{"click":5,"link":{"at":1e99}}', `{"click":{"at":${T0}},"link":{"at":${T0},"params":"x"}}`, `{"link":{"at":${T0},"params":[null]}}`]) { const c = browser(); c.store.ph_visit = bad; assert.deepEqual(c.open("").pass, []); assert.equal(c.open("").ids().fbc, ""); }
  });
});

describe("pages", () => {
  const ad = read("first-episode.html");
  it("fires the browser Lead before waiting on the server, with the server's event ID", () => {
    const lead = ad.indexOf('fbq("track", "Lead"'), post = ad.indexOf("await fetch(CONFIG.leadApi");
    assert.ok(lead > 0 && post > lead);
    assert.match(ad, /if \(regular\(f\) && !test\) \{[^\n]*\n\s+if \(window\.fbq\) fbq\("track", "Lead"[^\n]*\n\s+if \(window\.gtag\) gtag\("event", "generate_lead"[^\n]*\n\s+\}/);
    assert.match(ad, /\{ eventID: leadId \}/); assert.match(ad, /event_id: leadId/); assert.match(ad, /keepalive: true/);
  });
  it("loads visit.js before the code that uses it", () => {
    for (const p of ["first-episode.html", "book.html"]) { const h = read(p); assert.ok(h.indexOf('src="visit.js') > 0 && h.indexOf('src="visit.js') < h.indexOf("phVisit."), p); }
    assert.match(read("index.html"), /src="visit\.js/);
  });
  it("has Google Analytics in the head of every page", () => { for (const p of readdirSync(new URL("../", import.meta.url)).filter(f => f.endsWith(".html"))) { const h = read(p); assert.ok(h.indexOf('src="/ga.js') > 0 && h.indexOf('src="/ga.js') < h.indexOf("</head>"), p); } });
  it("loads consent.js before anything that tracks", () => { for (const p of readdirSync(new URL("../", import.meta.url)).filter(f => f.endsWith(".html"))) { const h = read(p), at = h.indexOf('src="/consent.js'); assert.ok(at > 0 && at < h.indexOf('src="/ga.js') && !(h.indexOf("fbevents.js") < at && h.includes("fbevents.js")), p); } });
  it("masks every form and field from Clarity, and has Cookie settings in every footer", () => { for (const p of readdirSync(new URL("../", import.meta.url)).filter(f => f.endsWith(".html"))) { const h = read(p).replace(/<script\b[\s\S]*?<\/script>/g, ""); for (const [t] of h.matchAll(/<(form|input|select|textarea)\b[^>]*>/g)) assert.match(t, /data-clarity-mask="true"/, p); if (h.includes("<footer")) assert.match(h.slice(h.indexOf("<footer")), /data-cookies>Cookie settings/, p); } });
  it("gives every form a plain address, since Google's form events report it", () => { for (const p of readdirSync(new URL("../", import.meta.url)).filter(f => f.endsWith(".html"))) for (const [f] of read(p).matchAll(/<form[^>]*>/g)) assert.match(f, / action="\/[\w-]*"/, p); });
  it("keeps the approved wording", () => { assert.match(ad, /Check if my show qualifies/); assert.match(ad, /approval link/); });
});

describe("ga.js", () => {
  const run = (href, { gpc, referrer = "" } = {}) => { const u = new URL(href), added = [], w = { URL, URLSearchParams, Date, location: { href, origin: u.origin }, history: { replaceState: (s, t, h) => { w.location.href = h; } }, phConsent: { off: !!gpc }, document: { referrer, createElement: () => ({}), head: { append: s => added.push(s.src) } } }; w.window = w; vm.runInContext(read("ga.js"), vm.createContext(w)); return { added, calls: (w.dataLayer || []).map(a => JSON.parse(JSON.stringify([...a]))), gtag: w.gtag, href: w.location.href }; };
  it("loads the property's tag and reports the campaign", () => {
    const g = run("https://podhouse.media/first-episode?utm_source=meta&utm_content=h4&fbclid=X");
    assert.deepEqual(g.added, ["https://www.googletagmanager.com/gtag/js?id=G-F0P0Q0KQS5"]);
    assert.deepEqual(g.calls[0], ["set", { page_location: "https://podhouse.media/first-episode?utm_source=meta&utm_content=h4" }]);
    assert.equal(g.calls[1][0], "js"); assert.deepEqual(g.calls[2], ["config", "G-F0P0Q0KQS5"]);   // "set" must come first or Google reports the full address
  });
  it("keeps session IDs, referral codes and emails out of page addresses", () => {
    const g = run("https://podhouse.media/book.html?paid=1&v=199&p=episode&session_id=cs_live_abc&ref=MAYA7K&email=a@b.co&utm_term=a%40b.co&plan=weekly", { referrer: "https://podhouse.media/book.html?session_id=cs_live_abc&from=trial" });
    assert.deepEqual(g.calls[0][1], { page_location: "https://podhouse.media/book.html?plan=weekly", page_referrer: "https://podhouse.media/book.html?from=trial" });
  });
  it("limits plan and from to known values, and drops the #part", () => {
    assert.equal(run("https://podhouse.media/book.html?plan=Ada&from=Ada#ref=MAYA7K").calls[0][1].page_location, "https://podhouse.media/book.html");
    assert.equal(run("https://podhouse.media/book.html?plan=episode&from=trial").calls[0][1].page_location, "https://podhouse.media/book.html?plan=episode&from=trial");
  });
  it("moves the checkout's s out of the address bar, where Google would log a site search, and keeps the rest", () => {
    assert.equal(run("https://podhouse.media/book.html?paid=1&v=199&p=episode&s=1&session_id=cs_live_abc&q=Ada").href, "https://podhouse.media/book.html?paid=1&v=199&p=episode&session_id=cs_live_abc&b=1");
    assert.equal(run("https://podhouse.media/?utm_content=a%20b").href, "https://podhouse.media/?utm_content=a%20b");
    assert.match(read("book.html"), /\(qs\.get\("b"\) \|\| qs\.get\("s"\)\) === "1"/);
  });
  it("does nothing after Decline or with Global Privacy Control", () => { const g = run("https://podhouse.media/", { gpc: true }); assert.deepEqual([g.added, g.calls, g.gtag], [[], [], undefined]); });
});
