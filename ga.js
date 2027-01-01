/* Google Analytics 4, in the head of every page. Skipped after Decline on the cookie banner (consent.js) or with Global Privacy Control, like the Meta Pixel.
   Google's standard tag, except that it reports a trimmed page address: campaign tags and the plan stay, everything else
   (Stripe session IDs, referral codes, Meta click IDs, anything that looks like an email) never reaches Google. */
if (window.phConsent && !phConsent.off) {
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { dataLayer.push(arguments); };
  (id => {
    const keep = ([k, v]) => /^(utm_\w+|gad_\w+|gclid|gbraid|wbraid|dclid|_gl)$/.test(k) ? !v.includes("@") : k === "plan" ? /^(episode|weekly|launch)$/.test(v) : k === "from" && v === "trial";
    const trim = address => { const u = new URL(address); u.search = new URLSearchParams([...u.searchParams].filter(keep)); u.hash = ""; return u.href; };
    // Google logs a site search when it finds one of these in the address bar, and the checkout's return link has an "s" (clips bundle bought or not). book.html reads it as "b" too.
    const bar = new URL(location.href), q = bar.searchParams, search = ["q", "s", "search", "query", "keyword"].filter(k => q.has(k));
    if (search.length) { if (q.has("s")) q.set("b", q.get("s")); search.forEach(k => q.delete(k)); history.replaceState(history.state, "", bar.href); }
    // "set" has to come before "js": with the property's own tag settings, Google ignores an address given in "config"
    gtag("set", { page_location: trim(location.href), ...(document.referrer.startsWith(location.origin + "/") ? { page_referrer: trim(document.referrer) } : {}) });
    gtag("js", new Date());
    gtag("config", id);
    const s = document.createElement("script"); s.async = true; s.src = "https://www.googletagmanager.com/gtag/js?id=" + id; document.head.append(s);
  })("G-F0P0Q0KQS5");
}
