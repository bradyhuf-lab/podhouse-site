// The story rings, months-ahead picture and season of frames from the portal (podhouse-portal/public/rewards.js). Keep the two files the same below this line.
// Everything earned is shown as solid. Anything that hasn't happened yet is an outline and says so.
const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.filter(k => k != null && k !== false)); return e; };
export const still = () => matchMedia("(prefers-reduced-motion:reduce)").matches;
const money = c => "$" + (c / 100).toLocaleString("en-US", { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });

export function countUp(node, from, to, ms = 1100, show = money) {   // always ends on the exact number
  const run = node.run = (node.run || 0) + 1; node.dataset.value = to; if (still() || from === to) { node.textContent = show(to); return; }
  const t0 = performance.now(), step = t => { if (node.run !== run) return; const k = Math.min(1, (t - t0) / ms), e = 1 - (1 - k) ** 4; node.textContent = show(k === 1 ? to : Math.round((from + (to - from) * e) / 100) * 100); if (k < 1) requestAnimationFrame(step); }; requestAnimationFrame(step);
}
export const confetti = () => { const p = el("div", "party"); p.setAttribute("aria-hidden", "true"); if (!still()) for (let i = 0; i < 40; i++) { const x = el("i", "k" + i % 4); x.style.left = (i * 61 + (i * i) % 23) % 100 + "%"; x.style.animationDelay = (i * i * 17) % 700 + "ms"; x.style.animationDuration = 1900 + (i * 131) % 1100 + "ms"; p.append(x); } setTimeout(() => p.remove(), 4000); return p; };

// A ring for each show, like stories. It glows until it's been opened.
export function ring({ name, mark, fresh, add, half, onclick }) { const face = el("span", "face", el("b", "", mark)), b = el("button", `ring${fresh ? " fresh" : ""}${add ? " add" : ""}${half ? " half" : ""}`, face, el("span", "ring-n", name)); b.type = "button"; b.setAttribute("aria-label", add ? name : `${name}${half ? ", halfway" : ""}${fresh ? ", new" : ""}`); b.addEventListener("click", onclick); return b; }

// Full-screen cards, one at a time. Tap the right side for the next, the left to go back, hold to pause.
export function stories(slides, { from = 0, done } = {}) {
  let i = -1, t0 = 0, spent = 0, raf = 0, held = false; const MS = 4200, auto = !still() && slides.length > 1;
  const bars = slides.map(() => el("i", "", el("b"))), stage = el("div", "st-stage"), x = el("button", "st-x", "×"), back = el("button", "st-go l"), next = el("button", "st-go r"), d = el("dialog", "story", el("div", "st-box", el("div", "st-bars", ...bars), x, back, next, stage));
  for (const [b, l] of [[x, "Close"], [back, "Previous"], [next, "Next"]]) { b.type = "button"; b.setAttribute("aria-label", l); } d.setAttribute("aria-label", "What's new"); stage.setAttribute("aria-live", "polite");
  const go = n => { if (n >= slides.length) return d.close(); i = Math.max(0, n); spent = 0; t0 = performance.now(); bars.forEach((b, k) => { b.firstChild.style.transform = `scaleX(${k < i ? 1 : 0})`; }); const s = slides[i], big = el("p", "st-big", s.big || ""); stage.replaceChildren(el("div", "st-in", s.top && el("p", "st-top", s.top), big, el("p", "st-text", s.text || ""), s.extra)); if (s.count != null) countUp(big, s.from || 0, s.count, 900, v => (s.sign || "") + money(v)); if (s.party) stage.append(confetti()); back.hidden = i === 0; next.classList.toggle("last", i === slides.length - 1); };
  const tick = now => { if (!d.open) return; if (auto && !held && i < slides.length - 1) { const k = Math.min(1, (spent + now - t0) / MS); bars[i].firstChild.style.transform = `scaleX(${k})`; if (k === 1) go(i + 1); } else if (i === slides.length - 1) bars[i].firstChild.style.transform = "scaleX(1)"; raf = requestAnimationFrame(tick); };
  const hold = on => { if (on === held) return; held = on; const n = performance.now(); if (on) spent += n - t0; else t0 = n; };
  let down = 0; for (const b of [back, next]) { b.addEventListener("pointerdown", () => { down = performance.now(); hold(true); }); for (const e of ["pointerup", "pointercancel", "pointerleave"]) b.addEventListener(e, () => hold(false)); b.addEventListener("click", () => { if (down && performance.now() - down > 350) { down = 0; return; } down = 0; go(i + (b === next ? 1 : -1)); }); }
  stage.addEventListener("focusin", () => hold(true)); d.addEventListener("keydown", e => { if (e.key === "ArrowRight") go(i + 1); if (e.key === "ArrowLeft") go(i - 1); }); x.addEventListener("click", () => d.close());
  d.addEventListener("close", () => { cancelAnimationFrame(raf); d.remove(); done?.(); }); document.body.append(d); d.showModal(); go(from); raf = requestAnimationFrame(tick); return d;
}

// One column for each month. Solid is money that landed. The outlines are what's lined up, and what more shows could add.
export function months(cols, { label = "Earnings by month", height = 230, stairs = false } = {}) {   // cols: [{ name, full, won: [cents], ahead: [cents] }]
  const fig = el("div", "wave"), bars = el("div", "mcols"), read = el("p", "read"); fig.append(bars, read); fig.setAttribute("role", "group"); fig.setAttribute("aria-label", label); read.setAttribute("role", "status"); bars.style.setProperty("--h", height + "px"); let more = 0, each = 0, picked = null;
  const now = cols.findIndex(c => c.now), sum = a => a.reduce((n, x) => n + x, 0), extra = i => stairs ? Math.min(more, i + 1) : i > now && i <= now + 12 ? more : 0;   // stairs: one new show joins each month
  const say = c => { const i = cols.indexOf(c), w = sum(c.won), a = sum(c.ahead), x = extra(i) * each; return [w && `${money(w)} landed`, a && `${money(a)} lined up if they stay`, x && stairs ? `${money(x)} from ${extra(i)} ${extra(i) === 1 ? "show" : "shows"}` : `${money(x)} more with ${more} new ${more === 1 ? "show" : "shows"}`].filter(Boolean).join(", ") || "Nothing yet"; };
  const nodes = cols.map((c, i) => { const stack = el("span", "pile"), b = el("button", "col" + (c.now ? " now" : ""), stack, el("span", "m", c.name)); b.type = "button"; const on = () => { picked = c; bars.querySelectorAll(".col.pick").forEach(z => z.classList.remove("pick")); b.classList.add("pick"); read.replaceChildren(el("b", "", c.full + ": "), say(c) + "."); }; b.addEventListener("click", on); b.addEventListener("pointerenter", e => { if (e.pointerType === "mouse") on(); }); bars.append(b); return { c, i, b, stack }; });
  function draw() {
    const top = Math.max(1, ...cols.map((c, i) => sum(c.won) + sum(c.ahead) + extra(i) * each)); nodes.forEach(({ c, i, b, stack }) => {
      const want = [...c.won.map(v => ["won", v]), ...c.ahead.map(v => ["ahead", v]), ...Array(extra(i)).fill(["maybe", each])];
      while (stack.children.length > want.length) stack.lastChild.remove(); want.forEach(([k, v], n) => { let s = stack.children[n]; const px = Math.max(5, v / top * height) + "px"; if (!s) { s = el("i"); s.style.height = "0px"; stack.append(s); s.offsetHeight; s.style.transitionDelay = still() ? "" : Math.max(0, i - now) * 22 + "ms"; } s.className = k; s.style.height = px; }); b.setAttribute("aria-label", `${c.full}: ${say(c)}`); });
    if (picked) read.replaceChildren(el("b", "", picked.full + ": "), say(picked) + ".");
  }
  draw(); return { el: fig, more(n, cents) { more = n; each = cents; draw(); } };
}

// A season of episodes. Solid frames are free ones already earned. A half-filled one is waiting for that show to book again.
export function season(n, { won = [], next = "Your next show" } = {}) {
  const frames = Array.from({ length: n }, (_, i) => { const f = el("div", "frame", el("b"), el("span")); return f; }), box = el("div", "season-row", ...frames); box.setAttribute("role", "img"); let more = 0;
  const draw = () => { frames.forEach((f, i) => { const w = won[i], maybe = !w && i < won.length + more; f.className = "frame" + (w ? `${w.half ? " half" : " on"}${w.used ? " used" : ""}` : maybe ? " maybe" : ""); f.style.transitionDelay = maybe && !still() ? (i - won.length) * 45 + "ms" : ""; f.children[0].textContent = w ? w.name : maybe ? "Free" : ""; f.children[1].textContent = w ? w.note : maybe ? "$350" : i === won.length ? next : `Ep ${i + 1}`; }); box.setAttribute("aria-label", `${won.filter(w => !w.half).length} of ${n} episodes earned${won.some(w => w.half) ? `, ${won.filter(w => w.half).length} halfway there` : ""}${more ? `, and ${more} more if you send ${more} ${more === 1 ? "show" : "shows"}` : ""}`); };
  draw(); return { el: box, more(k) { more = Math.max(0, Math.min(n - won.length, k)); draw(); } };
}

// "What if I sent a few more?" Drag it, or use the arrow keys.
export function whatIf({ max, value = 1, label, words, change }) {
  const r = el("input"), out = el("p", "if-say"), box = el("div", "what-if", el("label", "", label, r), out); r.type = "range"; r.dataset.clarityMask = "true"; r.min = 1; r.max = max; r.value = value; out.setAttribute("aria-live", "polite");
  const set = () => { const v = +r.value; r.style.setProperty("--p", (v - 1) / Math.max(1, max - 1) * 100 + "%"); r.setAttribute("aria-valuetext", `${v} ${v === 1 ? "show" : "shows"}`); out.replaceChildren(...words(v)); change(v); }; r.addEventListener("input", set); set(); return box;
}

// Badges: a ring fills as they get closer, so the next one is always in sight.
export const badges = list => el("div", "medals", ...list.map(b => { const k = Math.min(1, b.have / b.need), c = el("span", "disc", el("b", "", b.mark)); c.style.setProperty("--k", k * 360 + "deg"); return el("div", "medal" + (k === 1 ? " got" : ""), c, el("b", "", b.name), el("span", "", k === 1 ? b.got : b.left)); }));
