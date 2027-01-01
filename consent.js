/* Cookie choice, first in the head of every page. Everything that tracks asks phConsent.off before it runs.
   No choice yet: Google Analytics, the Meta Pixel and visit.js run; Microsoft Clarity doesn't. Accept: Clarity runs too.
   Decline: all of them stop now and stay off for 12 months, and their cookies and storage are cleared.
   Global Privacy Control: always off, whatever was clicked. */
window.phConsent = (() => {
  const KEY = "ph_consent", YEAR = 365 * 864e5, GA = "G-F0P0Q0KQS5", CLARITY = "102cvzllwju", gpc = !!navigator.globalPrivacyControl;
  const read = () => { try { const c = JSON.parse(localStorage.getItem(KEY)); return c && Date.now() - c.at < YEAR && /^(accept|decline)$/.test(c.choice) ? c.choice : ""; } catch { return ""; } };
  let choice = read(), off = gpc || choice === "decline", box = null, opener = null;

  // Stripe sends people back with a session ID in the address. Take it out before any tracking script can read it there, or pass it on as the next page's referrer.
  // It stays in this tab's history entry, so book.html can still confirm the sale, also after a refresh.
  const SESSION = /\bcs_(test_|live_)?[A-Za-z0-9]{8,}/;
  try { const u = new URL(location.href), id = u.searchParams.get("session_id"); if (id !== null) { u.searchParams.delete("session_id"); history.replaceState({ ...history.state, ph_session: id }, "", u.href); } } catch {}
  try { if (SESSION.test(document.referrer)) { const clean = new URL(document.referrer).origin + "/"; Object.defineProperty(document, "referrer", { configurable: true, get: () => clean }); } } catch {}

  // Google's tag holds events for a few seconds and would still send those after Decline. These are wrapped before it loads, so its requests (and Clarity's) end here instead.
  const dropped = u => { try { return off && /(^|\.)(google-analytics\.com|googletagmanager\.com|analytics\.google\.com|doubleclick\.net|clarity\.ms)$/.test(new URL(u?.url || u, location.href).hostname); } catch { return false; } };
  const send = window.fetch, beacon = navigator.sendBeacon;
  window.fetch = function (u) { return dropped(u) ? Promise.resolve(new Response(null, { status: 204 })) : send.apply(window, arguments); };
  if (beacon) navigator.sendBeacon = function (u) { return dropped(u) || beacon.apply(navigator, arguments); };
  const held = new AbortController(), later = window.fetchLater;   // Chrome sends these when the page closes, unless they're cancelled. Google's tag uses it.
  if (later) window.fetchLater = (u, o = {}) => later.call(window, u, { ...o, signal: o.signal ? AbortSignal.any([o.signal, held.signal]) : held.signal });

  function clear() {
    const names = document.cookie.split("; ").map(c => c.split("=")[0]).filter(n => /^(_fbc|_fbp|_ga|_ga_.*|_clck|_clsk)$/.test(n)), parts = location.hostname.split(".");
    for (const n of names) for (const d of ["", ...parts.map((_, i) => "; Domain=" + parts.slice(i).join("."))]) document.cookie = `${n}=; Path=/; Max-Age=0${d}`;
    try { localStorage.removeItem("ph_visit"); } catch {}
    try { sessionStorage.removeItem("_cltk"); const t = JSON.parse(sessionStorage.getItem("ph_trial")); if (t?.utm) { delete t.utm; sessionStorage.setItem("ph_trial", JSON.stringify(t)); } } catch {}   // the booking details stay, the ad tags go
  }
  function stop() {   // works whether each script is running, still loading or was never added
    off = true; held.abort();
    window["ga-disable-" + GA] = true; window.gtag = () => {};
    if (window.fbq?.queue) { if (!fbq.callMethod) fbq.queue.length = 0; fbq("consent", "revoke"); }   // never granted again on this page, so nothing held back is sent later
    if (window.clarity) { if (clarity.q) { clarity.q.length = 0; clarity.t = true; } else { clarity("consentv2", { ad_Storage: "denied", analytics_Storage: "denied" }); clarity("stop"); } }
    clear();
  }
  function record() {   // Microsoft Clarity: only after Accept
    if (gpc || choice !== "accept" || window.clarity || SESSION.test(location.href + " " + document.referrer)) return;   // never with a Stripe session ID in reach
    window.clarity = function () { (clarity.q = clarity.q || []).push(arguments); };
    clarity("consentv2", { ad_Storage: "denied", analytics_Storage: "granted" });
    const s = document.createElement("script"); s.async = true; s.src = "https://www.clarity.ms/tag/" + CLARITY; document.head.append(s);
  }
  function choose(c) {
    choice = c; try { localStorage.setItem(KEY, JSON.stringify({ choice: c, at: Date.now() })); } catch {}
    if (c === "decline") stop(); else record();
    close();
  }
  function sync() {   // the choice was changed in another tab, or before coming back with the Back button
    const c = read(); if (!c || c === choice) return;
    choice = c; if (c === "decline") stop(); else record(); close();
  }

  const html = document.documentElement;
  let watch = null;
  function place() {   // sits above the page's own bottom bar, and steps aside while a form's button is where the banner would be
    if (!box) return;
    const bar = [...document.querySelectorAll(".mbar,.stick")].find(b => b.offsetHeight && !b.classList.contains("hide"));
    html.style.setProperty("--bar", (bar ? bar.offsetHeight : 0) + "px"); html.style.setProperty("--cookies", box.offsetHeight + 32 + "px");
    const gap = parseFloat(getComputedStyle(box).bottom), left = box.offsetLeft, over = new Set(), w = html.clientWidth, h = innerHeight;
    watch?.disconnect();
    watch = new IntersectionObserver(es => { es.forEach(e => over[e.isIntersecting ? "add" : "delete"](e.target)); box?.classList.toggle("aside", !!over.size); },
      { rootMargin: `${-Math.max(0, Math.floor(h - gap - box.offsetHeight - 12))}px ${-Math.max(0, w - left - box.offsetWidth)}px 0px ${-left}px` });
    document.querySelectorAll("form:not([method=dialog]) .btn, #nextBtn").forEach(b => watch.observe(b));
  }
  function open(from) {
    if (!box) {
      box = document.createElement("section"); box.className = "cookies"; box.tabIndex = -1; box.setAttribute("aria-label", "Cookie choices");
      const now = gpc ? "Your browser sends Global Privacy Control, so all of these stay off, whatever you choose here." : choice === "accept" ? "You accepted these on this browser." : choice === "decline" ? "You declined these on this browser." : "Recordings only start if you accept.";
      box.innerHTML = `<p>We use cookies for analytics, ads and session recordings to improve this site. ${now} <a href="/#privacy" target="_blank" rel="noopener">Privacy</a></p><div><button type="button" data-choice="decline">Decline</button><button type="button" data-choice="accept">Accept</button></div>`;
      box.querySelectorAll("button").forEach(b => b.addEventListener("click", () => choose(b.dataset.choice)));
      const policy = document.getElementById("dlg-privacy");   // on the homepage the policy opens right here
      if (policy) box.querySelector("a").addEventListener("click", e => { e.preventDefault(); policy.showModal(); });
      box.addEventListener("keydown", e => { if (e.key === "Escape" && opener) close(); });
      document.body.prepend(box); html.classList.add("has-cookies"); place();
    }
    if (from) { opener = from; box.focus({ preventScroll: true }); }
  }
  function close() {
    if (!box) return;
    watch?.disconnect(); box.remove(); box = null; html.classList.remove("has-cookies");
    if (opener?.isConnected) opener.focus({ preventScroll: true }); opener = null;
  }

  if (off) clear(); else record();
  addEventListener("storage", e => { if (e.key === KEY) sync(); });
  addEventListener("pageshow", e => { if (e.persisted) sync(); });
  document.addEventListener("DOMContentLoaded", () => {
    const links = document.querySelectorAll("[data-cookies]"); if (!links.length) return;   // the redirect pages have no banner
    links.forEach(b => b.addEventListener("click", () => { const d = b.closest("dialog"); d?.close(); open(d ? document.querySelector("footer [data-cookies]") : b); }));
    const bars = new MutationObserver(place); [document.body, ...document.querySelectorAll(".mbar,.stick")].forEach(b => bars.observe(b, { attributeFilter: ["class"] })); addEventListener("resize", place); document.fonts?.ready.then(place);
    if (!choice && !gpc) open();
  });
  return { get off() { return off; }, get session() { return history.state?.ph_session || ""; } };
})();
