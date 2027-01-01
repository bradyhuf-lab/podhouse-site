// Builds dist/worker.mjs: one self-contained Worker (no bindings, flags or secrets) with the site's pages, the real checkout worker and the mocks.
// Every live endpoint in the pages is swapped for the preview's own. Stops if one would be left in. Images and videos load from the live site, except new ones.
import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const here = import.meta.dirname, root = join(here, "../.."), dist = join(here, "dist"), read = (...p) => readFileSync(join(...p), "utf8");
const SWAP = [
  ["https://connect.facebook.net/en_US/fbevents.js", "/preview-pixel.js"],
  ["https://www.facebook.com/tr", "/api/meta"],        // the no-JavaScript pixel
  ["https://checkout.podhouse.media", "/api"],
  ["https://portal.podhouse.media", "/api/portal"],     // these answer "switched off on the preview"
  ["https://buy.stripe.com", "/api/stripe"], ["https://billing.stripe.com", "/api/stripe"],
  ["https://calendar.app.google", "/api/calendar"], ["https://podhouse.media/call", "/call"],
];
// Links to read, not endpoints. Only these exact links are allowed; anything else on the same hosts still stops the build.
const READ_ONLY = ['<a href="https://www.facebook.com/privacy/policy/" target="_blank" rel="noopener">'];
const pages = { "/preview-pixel.js": read(here, "pixel.js") };
for (const f of readdirSync(root).filter(f => /\.(html|js|css|webmanifest)$/.test(f))) {
  let s = read(root, f);
  for (const [a, b] of SWAP) s = s.replaceAll(a, b);
  if (/facebook\.(com|net)|stripe\.com|notion\.|calendar\.app\.google|(checkout|portal)\.podhouse\.media/.test(READ_ONLY.reduce((t, link) => t.replaceAll(link, ""), s))) throw new Error(f + " still points at a live endpoint");
  pages["/" + f] = s;
}
// Images that are new on this branch, so the live site doesn't have them yet. Everything else under img/ and previews/ loads from the live site.
const images = Object.fromEntries(["previews/vsl-brady.webp"].map(f => ["/" + f, readFileSync(join(root, f)).toString("base64")]));
// The checkout worker as a function of fetch, so each request gets its own mocks and the real fetch is out of its reach.
let checkout = read(root, "worker/worker.js");
for (const [a, b] of [[/^export default \{/m, "const handler = {"], [/^export \{[^}]*\};\s*$/m, ""]]) { if (!a.test(checkout)) throw new Error("worker.js changed shape: update build.mjs"); checkout = checkout.replace(a, b); }
if (/^\s*(import|export)\s/m.test(checkout)) throw new Error("worker.js has imports or exports build.mjs doesn't know");
const git = c => execSync("git " + c, { cwd: root, encoding: "utf8" }).trim(), commit = git("rev-parse HEAD") + (git("status --porcelain") ? "-modified" : "");
rmSync(dist, { recursive: true, force: true }); mkdirSync(dist);
writeFileSync(join(dist, "worker.mjs"), `// PodHouse tracking preview, built from commit ${commit} by worker/preview/build.mjs. Upload as is: no bindings, flags or secrets.
const COMMIT = ${JSON.stringify(commit)};
const PAGES = ${JSON.stringify(pages)};
const IMAGES = ${JSON.stringify(images)};
function createCheckout(fetch) {
${checkout}
return handler;
}
${read(here, "worker.js")}`);
