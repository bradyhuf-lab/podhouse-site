# PodHouse website

Static site for **podhouse.media**, hosted on GitHub Pages.

- `index.html`: homepage (CONFIG block near the bottom; plan prices are in the pricing section)
- `first-episode.html`: the ad landing page and its eligibility form
- `site.css`, `site.js`: the look and behaviour both of those pages share. After changing either, bump the `?v=` number in both pages.
- `book.html`: booking flow (prices and CONFIG block near the bottom)
- `worker/`: Cloudflare Worker that creates the Stripe Checkout for the exact total and logs paid bookings to Notion. Setup in `worker/README.md`.

Keep the prices in `book.html` and `worker/worker.js` the same.

The look before the December 26, 2026 redesign is saved as the git tag `before-new-look`.
