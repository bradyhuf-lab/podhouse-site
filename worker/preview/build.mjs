// Copies the public site into dist/ with every live endpoint swapped for the preview's own mocks. Stops if a live endpoint would be left in.
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const here = import.meta.dirname, root = join(here, "../.."), dist = join(here, "dist"), MAX = 5 * 1024 * 1024;   // bigger videos are streamed from the live site (see worker.js)
const SWAP = [
  ["https://connect.facebook.net/en_US/fbevents.js", "/preview-pixel.js"],
  ["https://www.facebook.com/tr", "/api/meta"],        // the no-JavaScript pixel
  ["https://checkout.podhouse.media", "/api"],
  ["https://portal.podhouse.media", "/api/portal"],     // these answer "switched off on the preview"
  ["https://buy.stripe.com", "/api/stripe"], ["https://billing.stripe.com", "/api/stripe"],
];
rmSync(dist, { recursive: true, force: true }); mkdirSync(dist);
for (const f of readdirSync(root)) {
  if (!/\.(html|js|css|png|ico|webmanifest)$/.test(f)) continue;
  if (!/\.(html|js)$/.test(f)) { cpSync(join(root, f), join(dist, f)); continue; }
  let s = readFileSync(join(root, f), "utf8");
  for (const [a, b] of SWAP) s = s.replaceAll(a, b);
  if (/facebook\.(com|net)|stripe\.com|notion\.|(checkout|portal)\.podhouse\.media/.test(s)) throw new Error(f + " still points at a live endpoint");
  writeFileSync(join(dist, f), s);
}
for (const d of ["img", "previews"]) cpSync(join(root, d), join(dist, d), { recursive: true, filter: p => statSync(p).isDirectory() || statSync(p).size <= MAX });
cpSync(join(here, "pixel.js"), join(dist, "preview-pixel.js"));
