/* Is this visit one of our own tests? Loads before anything that tracks. Tests use the site as normal, but never send a live Lead or Purchase (Meta or Google).
   A visit is a test when any of these is true:
   - the address has ?ph_test=1. Remembered for this tab, so it lasts through booking and Stripe. ?ph_test=0 ends it.
   - the browser says it is automated (Playwright, Puppeteer, Selenium, headless Chrome).
   - the form's email is a test address, see TEST_EMAIL. Keep that rule the same as in worker/worker.js, which checks all of this again. */
window.phTest = (() => {
  const TEST_EMAIL = /[@.]example\.(com|org|net)$|\.(test|example|invalid)$|@mail\.grokbot\.com$/i;   // reserved names nobody can own, and our bots' mailboxes
  const BOT = /Headless|Playwright|Puppeteer|PhantomJS|Selenium|WebDriver|Cypress/i;
  let flag = false;
  try { const q = new URLSearchParams(location.search).get("ph_test"); if (q === "1") sessionStorage.ph_test = "1"; else if (q === "0") sessionStorage.removeItem("ph_test"); flag = sessionStorage.ph_test === "1"; }
  catch { flag = new URLSearchParams(location.search).get("ph_test") === "1"; }   // storage blocked: this page only
  const bot = navigator.webdriver === true || BOT.test(navigator.userAgent) || !!navigator.userAgentData?.brands.some(b => BOT.test(b.brand));
  return { on: flag || bot, is: email => flag || bot || TEST_EMAIL.test(String(email || "").trim()) };
})();
