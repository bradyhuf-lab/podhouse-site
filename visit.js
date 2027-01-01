/* Ad visits: remembers the Meta click ID (fbclid) and UTMs from the ad link for 90 days, so a lead or booking still carries them after the visitor
   looks at another page, or when the browser blocks the Pixel and its _fbc cookie. Used by first-episode.html and book.html; index.html only remembers.
   Nothing is stored or returned after Decline on the cookie banner (consent.js), or when the browser sends Global Privacy Control. */
const phVisit = (() => {
  const KEY = "ph_visit", KEEP = 90 * 864e5, now = Date.now(), isOff = () => window.phConsent?.off !== false, off = isOff();
  const inUrl = [...new URLSearchParams(location.search)].filter(([k, v]) => v && (k.startsWith("utm_") || k === "fbclid"));
  const fresh = o => !!o && typeof o.at === "number" && now - o.at < KEEP;
  const cookie = n => (document.cookie.match(new RegExp("(?:^|; )" + n + "=([^;]*)")) || [])[1] || "";
  let saved = {}; try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  let click = !off && fresh(saved.click) && typeof saved.click.id === "string" ? saved.click : null, link = !off && fresh(saved.link) && Array.isArray(saved.link.params) && saved.link.params.every(p => Array.isArray(p) && p.length === 2) ? saved.link : null;
  const id = Object.fromEntries(inUrl).fbclid;
  if (!off) {
    if (id && click?.id !== id) click = { id, at: now };   // Meta wants the time we first saw this click, not the time of the form or the sale
    if (inUrl.length) link = { params: inUrl, at: now };
  }
  try { if (off) localStorage.removeItem(KEY); else if (inUrl.length) localStorage.setItem(KEY, JSON.stringify({ click, link })); } catch {}
  function fbc() {   // the Pixel's own cookie, unless it's missing or belongs to an older click
    const c = cookie("_fbc"), [, , at, ...rest] = c.split(".");
    return click && rest.join(".") !== click.id && !(+at >= click.at) ? `fb.1.${click.at}.${click.id}` : c;
  }
  return { get pass() { return isOff() ? [] : inUrl.length ? inUrl : link ? link.params : []; }, adIds: () => isOff() ? null : { fbp: cookie("_fbp"), fbc: fbc() } };
})();
