# 0012. Online store integrations

Status: accepted

## Context

Owners who sell online asked for their store's sales, orders and revenue to reach the business without retyping them. The stores are WooCommerce, Shopify, or a site a developer built. ADR 0011 says operational modules do not post to the ledger. Store sales are different: they are income. Owners who already record those sales another way (a payout per week, a bank statement import) must be able to keep doing that without the same money being counted twice.

## Decision

- **One `stores` module, three sources.** WooCommerce is read over its REST API (v3) with a read-only consumer key. Shopify is read over the GraphQL Admin API with an Admin API access token, or with a Dev Dashboard app's client ID and secret (client credentials grant, token cached in memory). A custom store pushes orders and products to `/api/v1/businesses/{id}/stores/{storeID}/ingest/...` with a bearer key that we generate. Every source is normalised into the same `store_orders`, `store_order_lines` and `store_products` rows, keyed by the store's own id, so a repeat delivery updates rather than duplicates.
- **Pull every 15 minutes, no webhooks yet.** A queue table (`store_sync_queue`, ids and times only, no tenant data) is claimed with `FOR UPDATE SKIP LOCKED`, so several API instances never read the same store at once. Each pull asks for orders changed since the last cursor, less one minute of overlap. `STORE_SYNC_INTERVAL` changes the period. Owners can also choose "Read orders now".
- **Credentials are checked, then sealed.** A key is tried against the store before anything is saved, so a wrong key is a field error on the form, not a failed sync later. Credentials are encrypted with `APP_ENCRYPTION_KEY` and never returned; the UI shows only a hint. A custom store's key is stored as a hash and shown once.
- **Recording in the books is a per-store choice, off by default.** With it on, each paid order posts one entry dated the order date (bank debit, income credit, VAT output), and each refund posts the difference since the last refund. Entries use the ledger's idempotency keys, so replays and overlap cannot post twice. Recording needs `transactions.manage` as well as `stores.manage`.
- **Buyers and stock are separate choices.** Buyers can be matched to customers by email, or created. Stock can be issued for lines whose SKU matches a product that counts stock. Neither touches the ledger, in keeping with ADR 0011.
- **Outbound requests are fenced.** Store addresses are typed in by owners, so the HTTP client refuses private, loopback and link-local addresses at connect time (a dialer check, so a public name that resolves inward is also refused), does not use the environment proxy, and follows at most three redirects, all https. `STORE_ALLOW_PRIVATE_HOSTS` lifts this for tests and is refused in production.

## Consequences

- An owner can connect a store in a minute and see sales, best sellers and orders the same day, with or without the books.
- Sales figures can be up to 15 minutes behind the store. Webhooks would remove the delay and are in the backlog.
- Amounts are what the buyer paid. Gateway and platform fees are not known to us, so the bank balance runs higher than the real payout until fees are recorded (for example with Update balance on the Money page).
- Orders in a currency other than rand are kept and shown, but not recorded or counted in rand totals.
- A store keeps its orders and entries when disconnected. Reversing recorded sales is a normal ledger reversal, not a store action.
