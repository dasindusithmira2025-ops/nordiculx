# Nordic Lux client revision and production stability

## A. Implementation summary

| Requirement | Status | Result |
| --- | --- | --- |
| Automatic SKU generation | Implemented | Retained the working tree's PostgreSQL allocator and historical SKU reservations. Added brand and category code editing for authorized product staff. Product and variant creation show the provisional or saved SKU. |
| Brand logos | Implemented | Upload, replace, remove, set alt text and retain URL editing. Public brand displays try the configured image, then the authorized local mark, then the brand name. |
| Hair category and navigation | Implemented, with client review for ambiguous products | Verified the live listing issue. Migration repairs the category hierarchy and reclassifies eight exact Garnier listings. Category filters include descendants, and navigation validates category destinations. |
| Shop All | Implemented | Primary desktop and mobile navigation opens `/shop`. Existing sorting, pagination and filters remain available, including `/shop?sort=newest`. |
| Pre-order Only | Implemented for merchandising, requires business decisions for sales | Staff can set the mode per variant from creation or editing. Product cards, detail and stale cart lines display its status. Online purchase stays disabled for affected variants. |
| Inventory reservations | Implemented, requires staging payment and scheduling verification | Configurable deadlines, checkout reconciliation, provider-aware Stripe expiry, order-locked settlement and idempotent background cleanup. |
| Email identities | Implemented, requires sender verification | The storefront publishes `info@thenordiclux.com`. SMTP supports independent order sender, reply-to and internal notification recipient. Existing transactional sender remains the fallback. |
| Homepage cover | Requires client asset | Upload or replace the image through **Content → Homepage**. Existing cover, copy and CTA are retained until the approved high-resolution file is available. |
| Skin Concern images | Requires client assets | Individual images can be uploaded or updated via **Content → Skin Concerns**. The homepage and concern directory share the source. Existing assets are retained. |
| Security, migrations and QA | See verification below | Production dependencies were updated. Staff MFA and production payment/provider checks remain launch gates. |

## B. Verified causes

- **Missing brand logos.** The brand detail page had no logo render path. The directory and homepage gave any non-null database URL priority over the bundled mark and had no error recovery when that URL failed to load. Browser QA also reproduced an image failure before React hydration, which is now handled by inspecting the loaded image when the ref attaches. Logo management, storefront queries and rendering now share the same URL, alternative text and removal state. The repository contains an authorized CeraVe mark. The CeraVe fallback was verified in a browser against a synthetic record with an intentionally broken logo path. The exact historical URL in the operating database was unavailable. [Public CeraVe brand page](https://thenordiclux.com/brands/cerave)
- **Hair categories.** The public Shampoo & Conditioner page showed zero products. Hair Treatments contained 12 Garnier listings, including eight shampoos and conditioners by name. The import rules grouped all legacy Hair Care under `hair-treatments`, which could be created without a Hair parent. The new mapping distinguishes clearly identified products. [Shampoo & Conditioner](https://thenordiclux.com/category/shampoo) · [Hair Treatments](https://thenordiclux.com/category/hair-treatments)
- **Inventory.** A bag did not reserve units. Placing an order increased the persistent inventory counter. Failed payment events changed payment state without immediately releasing it. Stripe relied on the expiry webhook, PayHere and unstarted orders relied on a two-hour scheduled sweep, and storefront reads treated all held units as committed. This left inventory blocked after missing callbacks or missed jobs.
- **Other category links.** The public category links from the primary navigation were opened during read-only QA. The retired Tea & Infusions and Honey & Preserves links redirect to Wellness. The navigation query filters references to unpublished or missing category rows while preserving the configured menu.
- **New tab.** The live primary link pointed to the full catalogue sorted newest first. Its replacement goes to the default catalogue ordering, with the existing newest URL still working. [Previous New destination](https://thenordiclux.com/shop?sort=newest)

### Hair classification review

All rows had **Hair Treatments** as their public category at inspection. The migration matches the eight exact slugs, current Hair Treatments category and Garnier brand. It preserves IDs, variant SKUs and order snapshots.

| Product | Proposed category | Handling |
| --- | --- | --- |
| Garnier Hair Food Shampoo Aloe Vera | Shampoo & Conditioner | Exact-match migration |
| Garnier Hair Food Shampoo | Shampoo & Conditioner | Exact-match migration |
| Garnier Hair Food Repairing Shampoo Papaya | Shampoo & Conditioner | Exact-match migration |
| Garnier Hair Food Shampoo Banana | Shampoo & Conditioner | Exact-match migration |
| Garnier Hair Conditioner Banana | Shampoo & Conditioner | Exact-match migration |
| Garnier Hair Conditioner Papaya | Shampoo & Conditioner | Exact-match migration |
| Garnier Hair Conditioner Pineapple | Shampoo & Conditioner | Exact-match migration |
| Garnier Hair Conditioner Aloe Vera | Shampoo & Conditioner | Exact-match migration |
| Garnier Hair Food Papaya | Hair Treatments pending merchandising review | Retained |
| Garnier Hair Food Aloe Vera | Hair Treatments pending merchandising review | Retained |
| Garnier Hair Food Banana | Hair Treatments pending merchandising review | Retained |
| Garnier Hair Food Pineapple | Hair Treatments pending merchandising review | Retained |

## C. Architecture, database and deployment

| Area | Primary modules |
| --- | --- |
| Inventory and payments | `src/lib/checkout/{place-order,stock,expire-reservations,cancel-payment,confirm-payment,payment-state}.ts`, Stripe and PayHere provider handlers, cart and catalogue availability queries |
| SKU, brands and taxonomy | Existing allocator in `src/lib/catalogue/sku.ts`, brand/category admin actions, catalogue taxonomy and listings, legacy catalogue importer |
| Homepage and concerns | Content admin actions, homepage and concern read models, editorial image renderer and existing upload service |
| Email and jobs | `src/lib/mail/index.ts`, `src/lib/notifications/paid-order.ts`, authenticated notification and inventory cron, `src/lib/env.ts` |

- Existing automatic SKU migration `0007_automatic_sku` remains the allocator. PostgreSQL assigns SKU codes and authoritatively reserves generated and historical SKU strings. The `UNC` fallback is reserved for uncategorized products. Manual SKU input in the controlled import path remains available.
- `0008_client_revision` adds variant pre-order status, brand logo alt and removal state, and nullable reservation timestamps on orders. It indexes pending deadlines and order-item variant lookups, extends outbox channel validation, and applies the category and navigation data corrections. Previous on-hand counts, reserved counts, SKU history and financial records are preserved.
- Inventory maintains physical `on_hand` and a held counter. Available-to-sell excludes live holds and commitments. Confirmed, preparing and packed orders remain committed until cancellation or dispatch. Expired local holds are excluded from current availability and are released transactionally on checkout or scheduled cleanup. Hosted Stripe holds remain protected until Stripe confirms expiration or a terminal outcome. A confirmed Stripe capture can settle a still-held order. A verified capture after release remains on the cancelled order for staff review and requires refund or a separately authorized fulfillment decision.
- Set `CHECKOUT_RESERVATION_MINUTES` for new holds. Default is 15. Stripe uses a minimum local hold of 32 minutes to accommodate its Checkout minimum and delivery margin. A Stripe session still processing receives a later recheck after provider inspection. [Stripe Checkout Sessions](https://docs.stripe.com/api/checkout/sessions/create) · [Stripe Session expiration](https://docs.stripe.com/api/checkout/sessions/expire)
- Configure the existing authenticated `POST /api/cron/paid-order-notifications` to run every minute in staging and production. Use a server-side `CRON_SECRET` bearer token. Monitor failed expirations, prolonged provider processing and exhausted email retries. Local availability and transactional checkout enforce applicable deadlines between cron runs.
- `MAIL_GENERAL_INQUIRIES` defaults to `info@thenordiclux.com`. Set `MAIL_ORDER_FROM` once the sender is approved and authenticated. The current `MAIL_FROM` is used until then. `MAIL_ORDER_REPLY_TO` defaults to the inquiry address. Set `MAIL_INTERNAL_ORDERS_TO` only if staff want a separate internal notification. Keep SMTP credentials server-side. The unique outbox key prevents duplicate sends from repeat payment events, and each task uses a stable Message-ID. An SMTP acceptance followed by a process or database failure still has an ambiguous delivery result because SMTP has no guaranteed idempotency API.
- Brand, hero and concern uploads use the existing local media service. Keep `STORAGE_LOCAL_PATH` persistent and writable on the storefront host. Configurations without writable local storage can use supported published image URLs. Replacements keep earlier URLs available if other records reference them.
- Back up the database, verify the SKU preflight on representative data, complete financial-constraint reconciliation where required, then apply the tracked migrations before deploying the application. For rollout, use a maintenance window or observe migration index build/DDL lock times on staging first. A rollback to the previous checkout needs an inventory and payment review because it does not enforce the new deadlines. Preserve the additive columns and ledger during recovery.

### Safely reconcile older unpaid reservations

1. Run the dry-run command with a read-only database connection. It lists historical pending/failed orders older than 24 hours with no current reservation deadline, their payment provider/reference and ledger totals.
2. Confirm each candidate with the provider before approving it. Check Stripe session and capture state. For PayHere, check the merchant dashboard or Retrieval API and whether payment can still complete. For a `pending` local provider row, verify no hosted attempt was issued. Leave uncertain, captured, processing or reusable sessions out of the manifest. [PayHere Retrieval API](https://support.payhere.lk/api-%26-mobile-sdk/retrieval-api)
3. Store approved entries privately as an array of objects with `reference`, `provider`, `outcome: "verified_unpaid_and_closed"` and a short `evidence` reference to the provider check. Run the apply command with a writable connection during an authorized maintenance window. It checks the live order/payment state and the per-variant reservation ledger inside the transaction. It appends stock movements and tracking events. A repeated apply skips already handled orders.

```powershell
npm exec -- tsx --conditions=react-server scripts/reconcile-reservations.ts
npm exec -- tsx --conditions=react-server scripts/reconcile-reservations.ts --apply verified-manifest.json
```

## D. Verification

| Command or check | Result | Evidence |
| --- | --- | --- |
| `npm ci --include=dev --include=optional` | Passed | Clean isolated install from the final lockfile, including the project lifecycle script. |
| `npm run typecheck` and `npm run lint` | Passed | No TypeScript errors or ESLint findings. |
| `npm test` | Passed | 273 tests in 26 files. The pre-edit baseline was also 273. |
| `npm run test:integration` | Passed | 65 tests in eight files against PostgreSQL 17. The baseline was 56. Final coverage included the populated upgrade fixture, SMTP delivery, contention for stock, retries, failure, expiry and reconciliation. |
| `npm run build` | Passed | The production build and sitemap generation completed using the migrated synthetic database. |
| `npm run db:migrate` | Passed | Fresh seeded browser databases and a populated upgrade from migration `0006` to `0008`. The existing seeded integration database also upgraded directly from `0007`. |
| `npm run db:generate -- --name revision_schema_check` | Passed | Drizzle reported zero schema changes. |
| `npm run db:validate-financial-constraints -- --confirm-provider-reconciliation` | Passed | Synthetic database only. SQL checks returned zero duplicate exact SKUs, negative counters and orphan order lines. Nine migrations recorded. |
| `npm exec -- tsx --conditions=react-server scripts/reconcile-reservations.ts` | Passed | Read-only run on synthetic data. The integration suite separately checked an approved stale reservation, a ledger mismatch and repeated apply behavior. |
| `npm run audit:dependencies` | Passed at configured thresholds | Runtime audit reported zero advisories. The full development audit still reported four moderate advisories and one high advisory, with zero critical advisories. |
| `npm run format:check` | Failed | Repository-wide stylistic differences remain outside this revision. The changed TypeScript paths were formatted without applying a repository-wide rewrite. |
| `npm run test:e2e -- --output=.tmp/client-revision-full-results` | 241 passed, 2 failed, 3 skipped | Desktop and mobile. The brand cases failed on an incorrect test locator before reaching the upload. The skips are declared by the suite. |
| `npm run test:e2e -- tests/e2e/client-revision.spec.ts` | 8 passed | Final focused desktop and mobile run, including brand upload, replacement, removal and recovery for a broken CeraVe URL. It also covered SKU creation, hair categories, Shop All, the pre-order gate and both CMS workflows. |
| `git diff --check` and secret-signature scan | Passed | No whitespace errors or secret-signature matches in added text. |

The Mailpit test captured distinct general, order and internal sender workflows with synthetic recipients. Duplicate payment callbacks and simultaneous notification workers produced one customer confirmation and one internal notification. The SMTP test checked Reply-To and that the customer confirmation included a PDF invoice.

The PostgreSQL test suite exercised simultaneous final-unit purchases and multiple reservations, expired inventory becoming available before cron, terminal payment failure, payment during cleanup, duplicate callbacks, cancellation and repeated release, cart quantity changes and retries, pre-order stock exclusion, repeated cleanup and guarded reconciliation. Stripe provider states in these tests were synthetic.

Live Stripe or PayHere sandbox payments, signed callbacks from their hosted checkout, refunds, production DNS or SMTP sender verification and the production cron were unavailable. The browser flows used the project's development payment driver, which settles immediately. Abandonment and late-capture behavior were tested at the PostgreSQL transaction boundary.

## E. Outstanding client inputs

- The original, authorized high-resolution homepage image and any separate mobile crop. The WhatsApp reference and original image were unavailable in the workspace.
- The approved replacement image for each Skin Concern, with its corresponding concern name.
- Confirmation of the proposed order address, provisioning and sender authentication. The proposal remains configurable as `orders@thenordiclux.com`.
- Pre-order payment timing, estimated fulfillment, cancellation and mixed-cart policy before enabling pre-order sales.
- The four ambiguous Hair Food classifications in the review table.

## F. Readiness

**NO-GO for production deployment.** Staff owners and administrators can create password-only sessions even though the role helper marks MFA as required. Enroll and enforce a verified second factor before production approval. Real Stripe or PayHere sandbox end-to-end capture and refund paths, live sender verification and production scheduling still require staging evidence. No customer records, operating inventory or provider data were modified.

## G. Git delivery

The review branch is `codex/nordic-lux-client-revision`, based on `fc94a55`. The review includes the source, migrations, tests and verification configuration for the tested stabilization and automatic SKU work. Existing local media edits and earlier audit artifacts remain in the workspace. No production migration or deployment was performed.

The Next.js upgrade refreshed the generated `AGENTS.md` guidance. The local command policy blocked recursive cleanup of the isolated lockfile installation. That copy remains under ignored `.tmp/revision-lockfile`. Browser evidence remains in ignored `.tmp/client-revision-full-report` and `.tmp/client-revision-verified-report`.
