# Build status

What exists in the codebase, what has been verified, and what is not built. Updated 2 December 2026. The dated log of changes and the next tasks are in [journal.md](journal.md).

## How to check it yourself

PostgreSQL 16 must be running locally and reachable as in `.env.example`.

```bash
pnpm install
```

```bash
pnpm dev:setup
```

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

```bash
pnpm dev
```

`pnpm dev:setup` migrates and seeds a local database and prints the lines for `apps/web/.env.local`. Run it again after `pnpm --filter @delulu/db test`. Then open `http://localhost:3000`. Sign-in in local development needs no email: enter any address; the phone code is `000000`.

Browser journeys (with the dev server running):

```bash
node tests/e2e/journey.spec.mjs
```

```bash
node tests/e2e/cart.spec.mjs
```

```bash
node tests/e2e/selling.spec.mjs
```

```bash
node tests/e2e/studio.spec.mjs
```

```bash
node tests/e2e/merchant.spec.mjs
```

```bash
node tests/e2e/address.spec.mjs
```

```bash
node tests/e2e/analytics.spec.mjs
```

```bash
node tests/e2e/team.spec.mjs
```

```bash
DEV_DB_NAME=delulu_dev node tests/e2e/sale.spec.mjs
```

```bash
node tests/a11y/audit.js
```

## What works end to end, locally

**Buying.** A person can sign in, verify a phone number, enter a date of birth, receive ₹100 crore, set a card PIN, browse and search products, add several to a cart (signed out or in), choose delivery per seller, pay by card with PIN or from bank balance, see a receipt and delivery timeline, and find the order, the statement entry and the item in their account. They can freeze the card, change the PIN, edit their profile, save products, report a listing and block a shop.

**Selling.** A person can unlock creator access by spending or by passing the passport quiz, claim relief, register a shop with a handle, create and submit listings, have them screened by the jobs process and published, set stock, create public and private coupons, and see orders, earnings and inventory in the merchant portal. They can appeal a hidden listing.

**Super Admin.** The console shows the moderation queue, report cases, appeals, the publication switch and an overdue banner, and three analytics screens: an overview with trends and the purchase funnel, usage by place (country, region, city), and top products, shops and categories.

## Built and verified

| Area | What exists | Evidence |
|---|---|---|
| Design system (Daydream) | Tokens for light and dark; atoms, molecules, organisms and page layouts following atomic design | 354 component tests; scripted accessibility audit with 0 issues |
| Domain logic (`core`) | Money, the pricing function, card numbers, PIN rules, identity, delivery schedule, progression, passport quiz, text screening, handle rules including look-alike checks, listing rules | 374 unit and property tests |
| Database (`db`) | 102 migrations (numbered to 0143). Ledger with zero-sum, append-only and sealing rules; row-level security on every table; application roles with no direct writes to money, order, stock or identity tables; all commands as owner-defined functions; acting user derived from a live sign-in session | 1,001 tests on PostgreSQL, including attack-replay suites from nine review rounds |
| Money path | Provisioning, checkout and all-or-nothing pay for multi-seller carts with merchant coupons, stock units, ownership, shipments, creator unlock, relief, company registration, idempotency, per-actor limits | Race tests (last unit, overspend, same key ×10, coupon cap) |
| Card PIN | Set, change, reset and verify inside the database with limits and lockout; the database never sees a PIN | PIN suite including parallel guesses |
| Cart | Storage, add, remove, clear, sign-in merge, priced preview sharing one pricing path with checkout | 50-random-cart preview-equals-checkout test |
| Selling | Passport (quiz graded in the database), shop registration with handle reservation, listing drafts, append-only submission log with a daily cap, screening job, publishing, stock, merchant coupons, seller order and earnings views that do not identify buyers | Listing, company, coupon and merchant suites |
| Safety | Reports with reporter standing, clearances after dismissal or upheld appeal, limits on automatic hiding, appeals, blocks, moderation overdue status | Report-abuse replay tests |
| Analytics | Events with no user id, session, address or search text; a visitor key that rotates daily; place taken from the host's location headers; places under 10 daily visitors folded into their parent; daily rollups; money and order figures read from real tables, not browser events; opted-out accounts and browsers sending a do-not-track signal produce no events | Analytics suites in db and web; dashboards loaded as a real Super Admin against seeded data |
| Delivery addresses | Up to 5 per player, encrypted on the web server, chosen at checkout with the fictional spot pre-selected, copied onto the order, never shown to sellers, never affecting price; deleting one wipes it from past orders | Address suites; address journey |
| Jobs | Signed, replay-protected jobs endpoint; the jobs database role has no direct table access and works only through seven narrow functions; watchdog with a 5-second floor | Generated privilege test over every application table |
| Web server | Typed configuration with server-only secrets, separate database pools per role, opaque session cookie, session-bound CSRF token and origin check, uniform error envelope, database-backed rate limits, content security policy with per-request nonce, private pages uncacheable | 462 web tests against PostgreSQL; production build checked for secrets in browser code |
| Sale price and free delivery | Owner sets and ends a sale (new version at the sale price, list price kept, lowest-price-in-30-days "was" rule from the price history, `REFERENCE_PRICE_INELIGIBLE` on request, daily price-change allowance), Pricing and Shipping portal pages with price history, discount-given column in Earnings (migrations 0080-0083, decisions.md #15) | `sale-price` suite in db, sale routes in `listing` web suite, sale-priced listings in the 50-random-cart test, `tests/e2e/sale.spec.mjs` |
| Ratings and reviews | Owners review what they bought (migrations 0078-0079, decisions.md #14): one per product, versions on edit, delete, screening, public average and bars from integer sums, public from the next reporting day, Super Admin hide and restore; product page section and console page | `reviews` suites in db and web; `tests/e2e/reviews.spec.mjs` |
| DeluluPay | DeluluPay ID (approval in the in-app bank inbox) and net banking (bank page, then a six-digit code from the inbox) beside the card and balance (migrations 0100-0103, decisions.md #17): a hashed, single-use, three-minute code with three tries and a 30-second resend; per-method enabled flag, order, limits and maintenance window changed only through the delayed queue; Created to Captured status and a stored decline reason for each PRD reason, all saying no fictional money moved; test scenarios for staff and staging only; Account Payments and Bank inbox pages; real-payment-data screening of every checkout field | `packages/db/tests/payments.test.ts`, `apps/web/tests/payments.test.ts`, `tests/e2e/payments.spec.mjs` |
| Delulu Plus and platform coupons | Membership (price and period from configuration through the queue, journal to SINK only, one active, renewal in the last 3 days, expiry notices, free Standard delivery, private badge) and Super Admin campaigns through the queue with a MINT-funded discount in the purchase journal, atomic budget, reconciliation identity (migrations 0110-0112, decisions.md #18 and #19); Membership and Promotions console pages | `membership`, `platform-coupons` and `promo-membership-review` suites in db, `membership` suite in web, `tests/e2e/membership.spec.mjs`, `tests/e2e/platform-coupon.spec.mjs`, audit 0 issues |
| Seller analytics and the shop team | Owner-only analytics (coupon performance, delivery-speed mix over complete days, minimum cell size, complementary suppression) and CSV exports of earnings and orders (migrations 0120 and 0123, decisions.md #23). Team: invite by public handle, accept or decline in the invitee's account, remove or leave, draft assignment, worker price proposals the owner approves, a worker view limited to assigned drafts, audit trail; owner, current workers and excluded former workers cannot buy, cart, redeem, review or report the company (migrations 0121-0123, decisions.md #24); pages Analytics, Team, Shop team (account) and Team workspace | `seller-analytics` and `team` suites in db and web, the generated privacy scans of the seventh and eighth reviews extended, `tests/e2e/team.spec.mjs` |
| Daily reconciliation | Its own cron route `/api/cron/reconcile` (migrations 0130 to 0134, decisions.md #22): the supply identity plus journal balance, wallets versus postings, company registrations, unbacked event types, orders against their postings, stock, edition supply, issued units against order lines, and one outcome and one journal per payment (LLD 5.9 items 1 to 5, listed in the decision), judged in one snapshot, run in its own function apart from the jobs run (three short transactions, so a failure or timeout is recorded), stored as an append-only run record (time, ok, failing identities by name, totals); on a mismatch purchases are switched OFF through one narrow audited function (never on) and one outbox alert is written; concurrent runs take turns; a timed-out switch-off never drops a found mismatch, a failed or timed-out run alerts and after three in a row switches purchases off, repeated mismatch rows are throttled, a silent job shows as stale (alert, health, console banner); the per-journal legs and the arithmetic of orders are checked; the jobs role gained one function and lost the identity read; console Reconciliation page with the history and "Turn purchases back on", a banner on every console page while purchases are off because of a run or the reconciliation has gone quiet, `reconciliation` in the admin health answer | `reconciliation` suites in db (each planted mismatch found by name and switched off once, the five reviewed false negatives, ten concurrent runs, purchases racing runs, lock timeout, stale health) and web, `packages/core/src/ledger/reconciliation.test.ts` |
| Super Admin safety | 24-hour delayed, cancellable action queue (migration 0090, decisions.md #16): propose with reason and recent sign-in, cancel, jobs step runs each due action once; versioned configuration changes for four allow-listed fee keys with bounds, applying to future orders only; public announcement banner; console pages Pending actions and Configuration | `admin-actions` suites in db and web; `tests/e2e/admin-actions.spec.mjs` |
| Username in onboarding | A required, once-only public username after the phone step (decisions.md #25, migrations 0140 and 0141): live availability check (rate-limited per account), suggestions from the typed text and a word list, case- and confusable-folded uniqueness, `USERNAME_LOCKED` afterwards, read-only on the profile; provisioning refuses an account with none; accounts that finished onboarding earlier are not blocked | `onboarding-handle` suites in db and web, `handle-suggestions` and `HandleForm` unit tests, `tests/e2e/handle.spec.mjs` (written; not run in this worktree) |
| Screens | Storefront, sign-in and onboarding, cart, checkout, receipt and tracking, account, selling hub, passport, shop registration, public shop page, studio (products, orders, earnings, inventory, coupons, appeals), console (moderation, reports, analytics) | Seven browser journeys (21, 19, 15, 17, 15, 10 and 9 steps) |
| Storefront redesign and quick cart | Product page (bento gallery, price bar, reviews card, Description and Delivery panels, related rail), home (hero carousel with pause, category icons, hot picks, promo bento, shop row, hand-picked tabs), category banner and cards; a quick cart bar shown only when the cart has items, with server totals | ui and web suites; `tests/e2e/cart.spec.mjs`; `tests/e2e/pages.spec.mjs` |
| Wave 1: findability | Sitemap and robots, canonical links, Product, Breadcrumb, Organization and WebSite structured data, Open Graph tags; filters (in stock, on sale, shop, Zap) and Favourites and On sale sorts in the address; ratings on cards; usual price and saving on cart lines (decision #26) | `tests/e2e/seo.spec.mjs`, `tests/e2e/filters.spec.mjs`, web and ui suites |
| Wave 2: content and contact | Sub-categories with a studio picker and `?sub=` filtering (migration 0150); store news through the 24-hour queue (0151); Contact form with encrypted reply address, Turnstile and rate limits, console Messages with audited reveal (0152); stronger screening of numbers, payment codes and spelled-out links in core and every SQL backstop (0153); FAQ help centre with search and FAQPage data; cookie and storage notice; grid or list view (decision #27) | `sub-categories`, `store-news`, `contact`, `screening-backstop` suites in db; `wave2` in web; `tests/e2e/contact.spec.mjs`, `store-news.spec.mjs`, `help-notice.spec.mjs` |
| Every-page browser check | `tests/e2e/pages.spec.mjs` visits every route as visitor, buyer, newcomer, seller and Super Admin at 1280 and 390 px (status, h1, console and page errors, overflow, images, focus, no-store); `pnpm e2e` runs every spec and the accessibility audit | 235 page checks passing; audit 0 issues |
| Process | Standards, test catalogue, review mechanism, project agents with model tiers | `docs/engineering-standards.md`, `CLAUDE.md`, `.claude/agents/` |

Total: 2,191 automated tests passing; lint, typecheck and production build clean.

## Security review history

Nine independent adversarial reviews, each followed by a fix round with tests that replay the attacks.

| Round | Outcome |
|---|---|
| 1 | Blockers: minting, seller-to-self transfers, forged quotes, direct order writes |
| 2 | Blocker: self-declared company scope; stale-price purchases; relief re-dating |
| 3 | Blocker: early-firing checks then extra rows; second grant via planted profile |
| 4 | No blocker. Majors: lock-holding denial of service, coupon guessing, unbounded attempts, over-powerful jobs role |
| 5 | No blocker. Majors: open redirect after sign-in, advisory-lock denial of service, no content security policy, rate-limit bypass |
| 6 | No blocker. Majors: three accounts could repeatedly hide any listing, submission cap bypass by deleting drafts, over-powerful jobs credential, one stale listing paused publishing platform-wide |

| 7 | One blocker: a shop could still be linked to its owner's user id through the listing-version table. Majors: one dismissed junk report gave a listing 30 days of immunity; seller order ids encoded the exact order time |

| 8 | No blocker. Majors: sellers could read exact order times and buyer-side ids by direct SQL; raw analytics events could be tied to a person by someone with full database access |

| 9 | No blocker. Majors: a person could claim someone else's phone number and lock them out of it; sign-in could be shut down for one person or for everyone. Covered delivery addresses, Supabase sign-in and deployment |

**Not independently reviewed:** the tenth fix round (migrations 0074–0077): phone-claim release, the Turnstile check, per-network sign-in limits, app-registered sessions, the sign-in link confirmation page and the extra seller-timing revokes.

## Not built

| Area | Missing |
|---|---|
| Real sign-in | Running on real Supabase with Turnstile. On 29 November the live sign-in email failed with a Supabase 500 (most likely the Gmail SMTP app password); not yet confirmed fixed. Google sign-in is hidden. |
| Deployment | Live on Vercel with Supabase; migrations to 0143 applied in production. Wave 2 needs 0150 to 0153 applied by the owner. Scheduled jobs and reconciliation run once a day (Vercel free plan), so new listings publish the next day. |
| Back office | Console configuration areas beyond the four fee settings (catalogue, delivery, payments). The delayed queue has no kind yet for minting, platform coupon budgets, reversals or research exports; the alert email for queue steps and sign-ins (an outbox row is written, `TODO(email-sender)`) and the passkey are not built. Analytics has no hourly figures and no export. |
| Payments | Warehouse purchases, reversals, pay on delivery, further banks, a console screen for the payment method settings |
| Sale price extras | Scheduled sale end |
| Shopping extras | Public shelf, share cards, Express on seed products, mega menu, notifications, back-in-stock alerts, also-bought, order notes, newest sort and New badge (decision #26) |
| Later phases | Worker draft editing and submission for owner review, brand teams, extra warehouses, collector screens, NPC sandbox, experiments, research dataset |
| Legal | Privacy notice, terms, research wording |

## Known limits

- **Trust in the web server.** The database derives the acting user from a live session id, so a stolen database credential alone cannot act as another user. A fully compromised web server still sees the session ids of users active through it.
- **Phone and age facts** are asserted by the web server until the real sign-in service confirms phone numbers itself.
- **Public pages are rendered per request** since the content security policy was added, so they are no longer cached at the edge for 60 seconds; the public catalog API still is. Page-level caching needs revisiting before real traffic.
- **Lock-holding denial of service** by someone with the payment database credential is bounded by a watchdog, not eliminated, and the watchdog needs scheduling in production.
- **Role-level timeouts and the advisory-lock revoke** depend on the production database owner's privileges; the row locks and watchdog cover the case where they do not apply.
- **Screening verdicts** are decided by the jobs process outside the database, so a compromised jobs credential can still approve pending listing text. It can do nothing else.
- **Owner publishing while publication is off** stays blocked; only the Super Admin's approve and restore work during a pause.
- **Not exercised:** load testing, a restore drill, deployment, real Supabase, two-seller carts in the browser.
- **Usage by place needs the host's location headers,** which exist only once deployed on Vercel; locally everything is "Unknown location" unless `DEV_GEO` is set or synthetic data is seeded with `SEED_ANALYTICS=1 pnpm dev:setup`.
- **A seller can still time a sale** by watching their own wallet balance, which must be live because it pays for their purchases. Anyone can see a product's stock band (in stock, low, sold out) and an exclusive edition's issued count change at the moment of a sale. Exact stock, coupon use and the order itself appear only after the minute ends.
- **One number per account, first claim wins, in unverified phone mode.** A claim by an account that has not finished onboarding lapses after 24 hours; a later SMS-confirmed claim always wins.
- **One web test (`eighth-review`, studio rate limit) failed once in five full runs** and passed alone every time; cause not confirmed.
- **The purchase funnel's last step counts purchases, not people.** Place data rolled up before migration 0061 shows as suppressed.
- **Browser journeys assume a fresh local database.** After many runs, test listings crowd seeded products off the first catalogue page and three journeys fail at setup; drop `delulu_dev` and run `pnpm dev:setup` again.
- **One browser journey (`selling.spec`) timed out once** in a round 7 run and passed on every re-run; treated as flaky, cause not found.
- **Design document drift.** `system-design/low-level-design.md` predates much of the code; the migrations and tests are the source of truth.
- **Product art** is generated illustration, a placeholder.
- **Reviews and account deletion.** Reviews reference the author's profile; the future account-deletion path must delete them (text and versions) before the profile goes.
- **Reviews and reversals.** Any future refund or reversal that revokes an ownership must also hide or detach that buyer's review (today a revoked ownership only drops it from the public list), so a review cannot identify a reversed purchase.
- **Hidden reviews in caches.** Public review answers are cached for up to 30 seconds, so a hidden review can show for up to a minute.
