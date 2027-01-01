import { describe, it } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const src = read("visit.js"), DAY = 864e5, T0 = 1798800000000;
function browser() {   // one visitor: storage and cookies survive from page to page
  const store = {}, b = { store, cookie: "", gpc: undefined, blocked: false };
  b.open = (search, now = T0) => {
    class D extends Date { static now() { return now; } }
    const c = vm.createContext({ URLSearchParams, Date: D, location: { search }, navigator: { globalPrivacyControl: b.gpc }, document: { get cookie() { return b.cookie; } },
      localStorage: { getItem: k => { if (b.blocked) throw new Error("blocked"); return store[k] ?? null; }, setItem: (k, v) => { if (b.blocked) throw new Error("blocked"); store[k] = v; }, removeItem: k => { delete store[k]; } } });
    const v = vm.runInContext(src + ";phVisit", c);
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
  it("returns no ad IDs and stores nothing with Global Privacy Control", () => {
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
    assert.match(ad, /if \(regular\(f\) && window\.fbq\)/);
    assert.match(ad, /\{ eventID: leadId \}/); assert.match(ad, /event_id: leadId/); assert.match(ad, /keepalive: true/);
  });
  it("loads visit.js before the code that uses it", () => {
    for (const p of ["first-episode.html", "book.html"]) { const h = read(p); assert.ok(h.indexOf('src="visit.js') > 0 && h.indexOf('src="visit.js') < h.indexOf("phVisit."), p); }
    assert.match(read("index.html"), /src="visit\.js/);
  });
  it("keeps the approved wording", () => { assert.match(ad, /Check if my show qualifies/); assert.match(ad, /approval link/); });
});
