# Project journal

A dated log of what changed, what went live and what comes next. Newest first. For the full
state of the code see [build-status.md](build-status.md); for choices made on the owner's behalf
see [decisions.md](decisions.md).

## Next tasks

In order. Tick off here when done and add a dated entry below.

1. **Production database update (owner, on the Mac).** Wave 2 code is live and needs migrations
   0150 to 0153. Steps: `cd ~/ecom-delumart`, `git pull origin claude/dreamy-cerf-siuef0`,
   `pnpm install`, set `DATABASE_CA_CERT_FILE` and `DATABASE_URL_OWNER` (no password in it), then
   `pnpm db:migrate:prod --confirm mkyjsmxpuxbrxhsifwpk`; expect 0 FAIL. Until this runs, catalogue
   pages on the live site can error.
2. **Live sign-in (owner).** Supabase answered 500 when sending the sign-in email. Most likely the
   Gmail app password in Supabase → Authentication → Emails → SMTP; check Supabase → Logs → Auth.
3. **Wave 2 follow-up: mega menu.** Multi-level department menu on desktop and phone, built on the
   new sub-categories (decision #27).
4. **Wave 3.** In-site notifications (order delivered, Delulu Plus ending, back in stock),
   back-in-stock alerts on sold-out products, "also bought" on the product page and cart, an order
   notes field at checkout.
5. **Wave 4.** Console-managed home banners and staff-picked shelves, shareable wishlist (public
   shelf), product details accordion and read-more, redirect rules.
6. **Held back, needs a design decision:** "Newest" sort and a "New" badge need a public
   publication day (decision #26).
7. **Owner decisions still open:** email service and domain, legal review of the draft policies,
   SMS provider, social media accounts (for footer links), scheduled jobs more than once a day.

The full gap list against the OmniShop feature matrix, with what was ruled out, is the shared
"DeluluMart feature check" page.

## 2026-11-29 to 2026-12-02: waves 1 and 2, page redesign, quick cart, all-pages tests

**Live**
- **New product, home and category pages:**
  - Product page: bento gallery, dark price bar with "Buy now", reviews card, Description and
    Delivery panels, related rail.
  - Home page: hero carousel with pause, category icon row, hot picks, promo bento, shop row,
    hand-picked tabs.
  - Category page: banner and refreshed cards.
- **Quick cart bar:** appears only when the cart has items. Totals come from the server; signed out
  it says totals appear after sign-in. The button goes to the cart.
- **Wave 1:**
  - Search engines: sitemap, robots, canonical links, Product, Breadcrumb, Organization and
    WebSite structured data, Open Graph tags.
  - Filters: in stock, on sale, shop, Zap, with Favourites and On sale sorts.
  - Ratings on cards; usual price and "You save" on cart lines.
- **Wave 2** (pushed; needs migrations 0150 to 0153 on the live database):
  - Sub-categories (decision #27), with a studio picker that defaults to "More <department>".
  - Store news through the 24-hour queue.
  - Contact form with an encrypted reply address, Turnstile and rate limits, and a console
    Messages page.
  - FAQ help centre with search and FAQPage data, an honest cookie and storage notice, a grid or
    list view toggle, and a Contact link in the footer.
- **Screening fix (0153):** card and phone numbers are caught whatever separates the digits,
  "CVV 123"-style codes are refused, and spelled-out links are refused. It applies in core and in
  every SQL backstop.
- **Sign-in fixes:**
  - A request that carries the one-use Turnstile token is never resent; a busy sign-in service now
    shows its real message instead of "complete the check".
  - No focus ring on headings that take focus only for screen readers.
- **Owner terminal tools:** the hidden prompt survives a paste that starts with a line break,
  invisible characters or a label. A password with symbols is encoded. The connection string may
  leave the password out; it is then asked for separately.

**Tests added**
- `tests/e2e/pages.spec.mjs` visits every page as visitor, buyer, newcomer, seller and Super Admin
  at 1280 and 390 px. It fails if a page route is not listed.
- Also new: `seo`, `filters`, `contact`, `store-news` and `help-notice` specs.
- `pnpm e2e` runs every browser test and the accessibility audit.
- Last full run: unit and database suites green, 235 page checks, accessibility audit 0 issues.

**Reviews:** wave 2's guarded part had one independent review (1 major, the separator bypass,
fixed in 0153).

**Lessons recorded in CLAUDE.md:**
- Restart the dev server with a clean `.next` before browser tests, or it loops on reloads.
- Anchor screen-reader-only text inside its own row (`relative`), or the page scrolls sideways.
- Never push code that needs a migration before the owner can run it.

## 2026-11-22 to 2026-11-28: deployment, checkout, usernames, team, analytics, reconciliation

- **Production:** on Vercel (`ecom-delumart-web.vercel.app`, region bom1) with Supabase.
  - Migrations to 0143 applied by the owner (`db:doctor`: 102 applied, 0 FAIL).
  - Phone mode is `unverified`.
  - Google sign-in is hidden (`GOOGLE_SIGN_IN` off).
- **Single-page checkout:** section cards with a sticky summary.
- **Header and sign-in:** account menu, mini cart, two-column sign-in page.
- **Usernames:** chosen once at sign-up (decision #25).
- **Shop team and seller analytics:** decisions #23 and #24.
- **Daily reconciliation:** its own cron, with a fail-closed purchase switch (decision #22). It went
  through three review rounds.
