// Tracking preview: the site's pages and the real checkout worker behind mocks. build.mjs puts COMMIT, PAGES, IMAGES and createCheckout above this.
// This Worker never calls fetch() itself, and the checkout code only gets mockFetch, so nothing here can reach Notion, Stripe, Meta or the portal.
const ok = o => new Response(JSON.stringify(o), { headers: { "Content-Type": "application/json" } });
const mockFetch = seen => async (url, opts = {}) => {
  const u = new URL(String(url));
  if (u.hostname === "graph.facebook.com") { const { access_token, ...body } = JSON.parse(opts.body); seen.meta.push(body); return ok({ events_received: 1 }); }
  if (u.hostname === "api.notion.com") { if (u.pathname.startsWith("/v1/pages")) seen.saved.push(JSON.parse(opts.body).properties); return ok({ id: "preview", results: [] }); }
  // Made-up clients, by email. first-episode@example.com has only had a $199 first episode. returning@example.com has had two orders. weekly@example.com has already had the $595 month. Anyone else is new.
  if (u.hostname === "api.stripe.com" && u.pathname === "/v1/customers/search") { const who = (u.searchParams.get("query").match(/'(first-episode|returning|weekly)@example\.com'/i) || [])[1]; return ok({ data: who ? [{ id: "cus_" + who.toLowerCase() }] : [] }); }
  if (u.hostname === "api.stripe.com" && u.pathname === "/v1/checkout/sessions" && u.searchParams.get("customer")) {
    const order = (order_id, o) => ({ status: "complete", payment_status: "paid", metadata: { order_id, plan: "episode", episodes: "1", promo: "", ...o } }), first = order("PH-FIRST", { promo: "LAUNCH" });
    return ok({ data: { "cus_first-episode": [first], cus_returning: [first, order("PH-SECOND")], cus_weekly: [first, order("PH-WEEKLY", { plan: "weekly", promo: "LAUNCH" })] }[u.searchParams.get("customer")] });
  }
  if (u.hostname === "api.stripe.com" && u.pathname === "/v1/checkout/sessions") {
    const p = new URLSearchParams(opts.body); let cents = 0;
    for (let i = 0; p.has(`line_items[${i}][quantity]`); i++) cents += p.get(`line_items[${i}][quantity]`) * p.get(`line_items[${i}][price_data][unit_amount]`);
    if (p.has("discounts[0][coupon]")) cents -= 25500;
    const id = `cs_test_preview${cents}x${crypto.randomUUID().replaceAll("-", "")}`;   // the amount travels in the ID, so nothing has to be stored
    seen.stripe = Object.fromEntries(p); seen.session = { id, amount_total: cents, payment_status: "paid", customer_email: p.get("customer_email"), metadata: Object.fromEntries([...p].filter(([k]) => k.startsWith("metadata[")).map(([k, v]) => [k.slice(9, -1), v])) };
    return ok({ id, url: p.get("success_url").replace("{CHECKOUT_SESSION_ID}", id) });   // skips the payment page
  }
  const m = u.hostname === "api.stripe.com" && u.pathname.match(/^\/v1\/checkout\/sessions\/(cs_test_preview(\d+)x[a-f0-9]{32})$/);
  if (m) return ok({ id: m[1], status: "complete", payment_status: "paid", amount_total: +m[2], currency: "usd" });
  throw new Error("The preview blocks requests to " + u.hostname);
};

const GA = "https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com";
const CLARITY = "https://*.clarity.ms https://c.bing.com";   // Microsoft's own list for Clarity; loads only after Accept
const CSP = `default-src 'self'; script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://*.clarity.ms; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https://podhouse.media ${GA} ${CLARITY}; media-src 'self' https://podhouse.media; connect-src 'self' ${GA} ${CLARITY}; frame-src https://www.youtube-nocookie.com; form-action 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`;
const guard = r => { const h = new Headers(r.headers); for (const [k, v] of Object.entries({ "Content-Security-Policy": CSP, "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin", "Cache-Control": "no-store", "X-Preview-Commit": COMMIT })) h.set(k, v); return new Response(r.body, { status: r.status, headers: h }); };
const TYPES = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", webmanifest: "application/manifest+json" };

export default {
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) return guard(await api(req, url));
    if (req.method !== "GET" && req.method !== "HEAD") return guard(new Response("Not allowed", { status: 405 }));
    let path = url.pathname === "/" ? "/index.html" : url.pathname;
    if (Object.hasOwn(IMAGES, path)) return guard(new Response(Uint8Array.from(atob(IMAGES[path]), c => c.charCodeAt(0)), { headers: { "Content-Type": "image/webp" } }));
    if (/^\/(img|previews)\/[\w-]+\.\w+$|^\/(favicon\.ico|apple-touch-icon\.png)$/.test(path)) return guard(new Response(null, { status: 302, headers: { Location: "https://podhouse.media" + path } }));
    if (!/\.\w+$/.test(path)) path += ".html";                        // as GitHub Pages does: /first-episode
    if (!Object.hasOwn(PAGES, path)) return guard(new Response("Not found", { status: 404 }));
    return guard(new Response(req.method === "HEAD" ? null : PAGES[path], { headers: { "Content-Type": TYPES[path.split(".").pop()] } }));
  },
};

async function api(req, url) {
  const path = url.pathname.slice(4);
  if (!["/lead", "/checkout", "/price", "/session"].includes(path)) return new Response(JSON.stringify({ error: "This is switched off on the preview." }), { status: 404, headers: { "Content-Type": "application/json" } });
  if (req.method === "POST" && req.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403 });
  const secret = crypto.randomUUID(), env = { SITE_URL: url.origin, ALLOWED_ORIGIN: url.origin, META_PIXEL_ID: "preview", META_CAPI_TOKEN: "preview", STRIPE_SECRET_KEY: "preview", STRIPE_WEBHOOK_SECRET: secret, NOTION_TOKEN: "preview", NOTION_DB_ID: "preview" };
  const seen = { meta: [], saved: [], session: null, stripe: undefined }, checkout = createCheckout(mockFetch(seen)), jobs = [], ctx = { waitUntil: p => jobs.push(p) };
  const r = await checkout.fetch(new Request(url.origin + path + url.search, req), env, ctx);
  if (!(r.headers.get("Content-Type") || "").includes("json")) return r;
  if (seen.session) {   // what Stripe would send after payment, signed the way Stripe signs it
    const t = Math.floor(Date.now() / 1000), body = JSON.stringify({ type: "checkout.session.completed", created: t, data: { object: { ...seen.session, created: t } } }), e = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", e.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, e.encode(`${t}.${body}`)))].map(b => b.toString(16).padStart(2, "0")).join("");
    await checkout.fetch(new Request(url.origin + "/webhook", { method: "POST", headers: { "Stripe-Signature": `t=${t},v1=${sig}` }, body }), env, ctx);
  }
  await Promise.all(jobs);
  return new Response(JSON.stringify({ ...(await r.json()), preview_meta: seen.meta, preview_saved: seen.saved, preview_stripe: seen.stripe }), { status: r.status, headers: r.headers });   // the exact payloads Meta would have received, minus the token, and the rows Notion would have saved
}
