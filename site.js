/* PodHouse website: behaviour shared by the homepage and the ad page (before/after slider, sample episodes, question list, call links). */
const PH_CALL = "https://calendar.app.google/s12xae7urwRAH2TH7";   // Google Calendar booking page for the free 30-minute call

/* Drag anywhere on `box`: it follows the finger 1:1, keeps the grab offset, still lets the page scroll up and down, and works from the keyboard through the hidden range input. */
function phDrag(box, input, set, span) {
  let off = 0, id = null;
  const area = span || box, at = x => { const r = area.getBoundingClientRect(); return (x - r.left) / r.width * 100; };
  const go = v => { v = Math.max(0, Math.min(100, v)); input.value = v; set(v); };
  box.addEventListener("pointerdown", e => {
    if (e.button) return;
    const v = at(e.clientX), near = Math.abs(v - input.value) * area.getBoundingClientRect().width / 100 < 32;
    id = e.pointerId; off = near ? v - input.value : 0; box.setPointerCapture(id); box.classList.add("on");
    if (!near && e.pointerType === "mouse") go(v);
  });
  box.addEventListener("pointermove", e => { if (e.pointerId === id) go(at(e.clientX) - off); });
  const end = e => { if (e.pointerId !== id) return; if (e.type === "pointerup") go(at(e.clientX) - off); id = null; box.classList.remove("on"); };
  box.addEventListener("pointerup", end); box.addEventListener("pointercancel", end);
  input.addEventListener("input", () => set(+input.value)); set(+input.value);
}

/* Before / after */
{ const box = document.getElementById("ba"), after = document.getElementById("baAfter"), bar = box.querySelector(".bar"), grip = box.querySelector(".grip");
  phDrag(box, document.getElementById("baRange"), v => { after.style.clipPath = `inset(0 0 0 ${v}%)`; bar.style.left = grip.style.left = v + "%"; }); }

/* Sample episodes: play a short preview right on the card. "Watch full episode" opens the whole episode in a full-screen player on this page (Esc or × closes it).
   data-full can be a video file on this site (now: previews/overflow-full.mp4, 1080p) or a YouTube link. */
const player = document.getElementById("player"), pv = document.getElementById("pVideo");
function ytId(u) { if (!/youtu/.test(u)) return null; const m = u.match(/(?:youtu\.be\/|v=|embed\/|shorts\/)([\w-]{11})/); return m && m[1]; }
function openFull(url, title) {
  document.querySelectorAll(".ep video").forEach(v => v.pause());
  document.getElementById("pTitle").textContent = title || "";
  player.querySelector("iframe")?.remove(); document.getElementById("pNote").style.display = "none";
  const yt = ytId(url), link = document.getElementById("pYT"); link.href = url; link.hidden = !yt;   // the YouTube link only shows for a YouTube video
  if (yt) {
    pv.style.display = "none"; pv.removeAttribute("src");
    const f = document.createElement("iframe"); f.allow = "autoplay; fullscreen; picture-in-picture"; f.allowFullscreen = true;
    f.src = `https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&rel=0&modestbranding=1`; player.appendChild(f);
  } else {
    pv.style.display = ""; pv.onerror = () => { if (pv.getAttribute("src")) document.getElementById("pNote").style.display = "block"; };
    pv.src = url; pv.play().catch(() => {});
  }
  player.showModal(); document.documentElement.style.overflow = "hidden";
}
function closeFull() { pv.pause(); pv.removeAttribute("src"); pv.load(); player.querySelector("iframe")?.remove(); document.documentElement.style.overflow = ""; if (player.open) player.close(); }
if (player) { player.querySelector(".pclose").addEventListener("click", closeFull); player.addEventListener("close", closeFull); }
document.querySelectorAll(".ep").forEach(card => {
  const v = card.querySelector("video"), full = card.querySelector("[data-full]");
  if (full) full.addEventListener("click", () => openFull(full.dataset.full, full.dataset.title));
  card.querySelector(".ep-screen").addEventListener("click", () => {
    if (card.classList.contains("playing")) return;        // once playing, the video's own controls take over
    document.querySelectorAll(".ep.playing video").forEach(o => { if (o !== v) o.pause(); });
    card.classList.add("playing"); v.controls = true; v.play().catch(() => {}); v.focus({ preventScroll: true });
  });
});

/* Questions: the first few show, the rest open with one tap */
document.querySelectorAll("[data-all]").forEach(btn => {
  const rest = document.querySelectorAll(".faq .rest, .faq .rest-m"), small = matchMedia("(max-width:760px)");
  const fold = () => rest.forEach(d => { d.hidden = d.classList.contains("rest") || small.matches; });
  const open = () => { small.removeEventListener("change", fold); rest.forEach(d => { d.hidden = false; }); btn.parentElement.hidden = true; };
  fold(); small.addEventListener("change", fold);
  btn.addEventListener("click", () => { open(); (small.matches ? rest[0] : [...rest].find(d => d.classList.contains("rest"))).querySelector("summary").focus({ preventScroll: true }); });
});

/* "See Weekly show questions": shows the whole list, opens the first of them and goes there */
document.querySelectorAll("[data-weekly-faq]").forEach(a => a.addEventListener("click", e => {
  e.preventDefault(); const q = document.getElementById("weekly-questions"), all = document.querySelector("[data-all]");
  if (!all.parentElement.hidden) all.click();
  q.open = true; q.scrollIntoView({ block: "start" }); q.querySelector("summary").focus({ preventScroll: true });
}));

document.querySelectorAll("[data-booking]").forEach(a => { a.href = PH_CALL; a.target = "_blank"; a.rel = "noopener"; a.addEventListener("click", () => { if (window.fbq) fbq("track", "Contact"); }); });

/* Folds animate only after the page has set which ones start open */
requestAnimationFrame(() => setTimeout(() => document.documentElement.classList.add("ready"), 300));
