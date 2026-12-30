/* Referral links: podhouse.media/?ref=CODE. Remembers who sent this visitor for 60 days, says so at the top of the page, and book.html passes the code to checkout.
   The portal answers with a first name and nothing else. If it can't be reached, the code still counts. */
const PH_PORTAL = "https://portal.podhouse.media";
const phRef = (() => {
  const KEY = "ph_ref", DAYS = 60 * 864e5, read = () => { try { const r = JSON.parse(localStorage[KEY] || "null"); return r && Date.now() - r.at < DAYS ? r : null; } catch { return null; } }, save = r => { try { r ? localStorage[KEY] = JSON.stringify(r) : delete localStorage[KEY]; } catch {} };
  const client = () => { try { return localStorage.ph_client === "1" || localStorage.ph_intro_used === "1" || /(?:^|; )ph_client=1/.test(document.cookie); } catch { return false; } };
  const code = (new URLSearchParams(location.search).get("ref") || "").toUpperCase(), good = /^[A-HJ-NP-Z2-9]{6}$/.test(code); let cur = read();
  function bar() {
    if (!cur?.name || client() || document.querySelector(".refbar")) return;
    const b = document.createElement("div"), p = document.createElement("p"), n = document.createElement("b"); b.className = "refbar dark"; n.textContent = `${cur.name} sent you.`;
    p.append(n, ` Your first episode is $199, normally $350. ${cur.name} ${cur.partner ? "earns a commission" : "earns toward a free episode"} if you book.`); b.append(p); document.body.prepend(b);
  }
  let v = ""; try { v = localStorage.ph_v || ""; } catch {}
  if (good && !client() && window.top === window) {          // never from inside someone else's page, so nobody can plant their code by hiding our site in a frame
    try { v = localStorage.ph_v ||= [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, "0")).join(""); } catch {}   // a random number, so one person isn't counted twice
    if (cur?.code !== code) { cur = { code, at: Date.now() }; save(cur); }
    fetch(PH_PORTAL + "/api/ref", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, visitor: v }) }).then(r => r.json()).then(r => { if (r.ok) { cur = { code, at: Date.now(), name: r.name, partner: r.partner }; save(cur); bar(); } else { cur = null; save(null); } }).catch(() => {});
  }
  bar(); return { get code() { return cur && !client() ? cur.code : ""; }, get visitor() { return cur ? v : ""; }, bar };
})();
