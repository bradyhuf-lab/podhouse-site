# PodHouse website

Static site for **podhouse.media**, hosted on GitHub Pages.

- `index.html`: homepage (CONFIG block near the bottom; plan prices are in the pricing section)
- `first-episode.html`: the ad landing page and its eligibility form
- `site.css`, `site.js`: the look and behaviour the pages share (`book.html` and `partners.html` use `site.css` only). After changing either, bump the `?v=` number in every page that loads it.
- `previews/vsl-1080.mp4`, `vsl-720.mp4` (phones), `vsl.webp` (cover): the main video at the top of `index.html` and `first-episode.html`, captions already in the picture. To swap it, replace the files under the same names and raise the `?v=` number after the video names in both pages.
- `book.html`: booking flow (prices and CONFIG block near the bottom). Look comes from `site.css` plus its own style block. The old look is in commit `a6eedc7`.
- The Weekly show questions (`data-weekly-q`) are the same on `index.html`, `first-episode.html` and `book.html`. Change all three together.
- `partners.html`: partner program. Look comes from `site.css` plus its own style block.
- `refer.html`: referral page for clients (their link itself lives in the portal, under Refer a show).
- `ga.js`: Google Analytics 4 (`G-F0P0Q0KQS5`), in the head of every page. Off under Global Privacy Control. The ad form sends `generate_lead` together with Meta's Lead.
- `testing.js`: spots our own tests (`?ph_test=1`, automated browsers, test addresses) so they never send a live Lead or Purchase. Details in `worker/README.md`.
- `visit.js`: remembers the Meta click ID and UTMs from an ad link for 90 days, so the form and checkout can pass them on from any page. Off under Global Privacy Control.
- `ref.js`: remembers a referral link (`/?ref=CODE`) for 60 days and shows who sent the visitor. `book.html` passes the code to checkout, and the portal gives the credit.
- `rewards.js`, `rewards.css`: the pictures and sliders on `partners.html` and `refer.html`, copied from the portal repo's `public/`. Keep them the same.
- `worker/`: Cloudflare Worker that creates the Stripe Checkout for the exact total, logs paid bookings to Notion, and sends server-side Meta Lead and Purchase events. Setup in `worker/README.md`.

Keep the prices in `book.html`, `worker/worker.js` and the portal's `src/prices.js` the same.

- Distribution is $40 on single episodes and included in Weekly show. The worker adds it to every Weekly order at $0.
- A client whose only order is a first episode always gets $595 for the first month of Weekly show. The worker decides (`/price` and `/checkout`); the page only shows its answer.

The look before the December 26, 2026 redesign is commit `eaf25a9` in this repo.
