# PodHouse website

Static site for **podhouse.media**, hosted on GitHub Pages.

- `index.html`: landing page (prices and CONFIG block near the bottom)
- `book.html`: booking flow (prices and CONFIG block near the bottom)
- `worker/`: Cloudflare Worker that creates the Stripe Checkout for the exact total and logs paid bookings to Notion. Setup in `worker/README.md`.

Keep the prices in `book.html` and `worker/worker.js` the same.
