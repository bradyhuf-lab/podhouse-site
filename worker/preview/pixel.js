/* Stands in for Meta's fbevents.js on the preview. Sets the same first-party cookies and keeps a list of events in this tab (sessionStorage.ph_preview_pixel). Sends nothing. */
(() => {
  const get = n => (document.cookie.match(new RegExp("(?:^|; )" + n + "=([^;]*)")) || [])[1], set = (n, v) => { document.cookie = `${n}=${v}; Path=/; Max-Age=7776000; SameSite=Lax; Secure`; };
  const id = new URLSearchParams(location.search).get("fbclid");
  if (id && (get("_fbc") || "").split(".").slice(3).join(".") !== id) set("_fbc", `fb.1.${Date.now()}.${id}`);
  if (!get("_fbp")) set("_fbp", `fb.1.${Date.now()}.${Math.floor(Math.random() * 1e18)}`);
  let held = false;   // like the real one: after consent is revoked, nothing is sent
  const log = (...a) => { if (a[0] === "consent") held = a[1] === "revoke"; if (held) return; const all = JSON.parse(sessionStorage.ph_preview_pixel || "[]"); all.push({ at: Date.now(), page: location.pathname, call: a }); sessionStorage.ph_preview_pixel = JSON.stringify(all); };
  fbq.callMethod = log; fbq.queue.splice(0).forEach(a => log(...a));
})();
