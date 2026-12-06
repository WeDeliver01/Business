-- Online stores: WooCommerce and Shopify stores read through their APIs, and custom-built stores
-- that push their orders. Orders are kept as the store reported them; posting a paid order to the
-- books, linking its buyer to a customer and issuing stock are each the owner's choice per store.

-- +goose Up
CREATE TABLE stores (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  platform            text NOT NULL CHECK (platform IN ('woocommerce','shopify','custom')),
  name                text NOT NULL CHECK (length(trim(name)) > 0),
  url                 text,
  credentials         bytea,          -- AES-256-GCM sealed JSON; never returned by the API
  credential_hint     text,           -- last characters of the key, to recognise it
  ingest_key_hash     bytea,          -- custom stores: SHA-256 of the push key
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','disconnected')),
  sync_from           date NOT NULL,
  post_to_books       boolean NOT NULL DEFAULT false,
  deposit_account_id  uuid,
  income_account_id   uuid,
  link_customers      boolean NOT NULL DEFAULT true,
  track_stock         boolean NOT NULL DEFAULT false,
  orders_cursor       timestamptz,    -- latest order change seen, where the next pull starts
  last_synced_at      timestamptz,
  last_error          text,
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, deposit_account_id) REFERENCES bank_accounts(business_id, id),
  FOREIGN KEY (business_id, income_account_id) REFERENCES accounts(business_id, id),
  CHECK (NOT post_to_books OR (deposit_account_id IS NOT NULL AND income_account_id IS NOT NULL)),
  CHECK (platform = 'custom' OR url IS NOT NULL)
);
CREATE UNIQUE INDEX stores_name ON stores (business_id, lower(name)) WHERE status <> 'disconnected';
CREATE TRIGGER stores_touch BEFORE UPDATE ON stores FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE store_orders (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id          uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  store_id             uuid NOT NULL,
  external_id          text NOT NULL,
  number               text NOT NULL,
  placed_at            timestamptz NOT NULL,
  order_date           date NOT NULL,   -- placed_at in South African time
  platform_status      text NOT NULL,
  state                text NOT NULL CHECK (state IN ('pending','paid','partially_refunded','refunded','cancelled')),
  currency             text NOT NULL,
  customer_name        text,
  customer_email       text,
  customer_id          uuid,
  subtotal_cents       bigint NOT NULL DEFAULT 0,
  discount_cents       bigint NOT NULL DEFAULT 0,
  shipping_cents       bigint NOT NULL DEFAULT 0,
  tax_cents            bigint NOT NULL DEFAULT 0,
  total_cents          bigint NOT NULL,
  refunded_cents       bigint NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  item_count           numeric(18,4) NOT NULL DEFAULT 0,
  external_updated_at  timestamptz,
  sale_entry_id        uuid REFERENCES journal_entries(id),
  refund_posted_cents  bigint NOT NULL DEFAULT 0,
  stock_issued         boolean NOT NULL DEFAULT false,
  post_note            text,            -- why a paid order was not posted
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, external_id),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, store_id) REFERENCES stores(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id)
);
CREATE INDEX store_orders_date ON store_orders (business_id, order_date DESC);
CREATE INDEX store_orders_customer ON store_orders (customer_id) WHERE customer_id IS NOT NULL;
CREATE TRIGGER store_orders_touch BEFORE UPDATE ON store_orders FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE store_order_lines (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  order_id          uuid NOT NULL,
  line_no           integer NOT NULL,
  name              text NOT NULL,
  sku               text,
  quantity          numeric(18,4) NOT NULL,
  unit_price_cents  bigint NOT NULL DEFAULT 0,
  total_cents       bigint NOT NULL DEFAULT 0,
  product_id        uuid,
  FOREIGN KEY (business_id, order_id) REFERENCES store_orders(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id),
  UNIQUE (order_id, line_no)
);

CREATE TABLE store_products (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  store_id        uuid NOT NULL,
  external_id     text NOT NULL,
  name            text NOT NULL,
  sku             text,
  price_cents     bigint,
  stock_quantity  numeric(18,4),
  status          text,
  product_id      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, external_id),
  FOREIGN KEY (business_id, store_id) REFERENCES stores(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id)
);

CREATE TABLE store_sync_runs (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  store_id           uuid NOT NULL,
  trigger            text NOT NULL CHECK (trigger IN ('connect','manual','schedule','push')),
  status             text NOT NULL CHECK (status IN ('ok','failed')),
  started_at         timestamptz NOT NULL,
  finished_at        timestamptz NOT NULL DEFAULT now(),
  orders_received    integer NOT NULL DEFAULT 0,
  orders_new         integer NOT NULL DEFAULT 0,
  orders_changed     integer NOT NULL DEFAULT 0,
  products_received  integer NOT NULL DEFAULT 0,
  entries_posted     integer NOT NULL DEFAULT 0,
  error              text,
  FOREIGN KEY (business_id, store_id) REFERENCES stores(business_id, id) ON DELETE CASCADE
);
CREATE INDEX store_sync_runs_store ON store_sync_runs (store_id, started_at DESC);

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stores','store_orders','store_order_lines','store_products','store_sync_runs']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (business_id = app_business_id()) WITH CHECK (business_id = app_business_id())', t);
  END LOOP;
END $$;
-- +goose StatementEnd

-- The scheduler's queue holds only ids and times, so it can be read across businesses without
-- row-level security; everything a sync touches is read in that store's own tenant scope.
CREATE TABLE store_sync_queue (
  store_id     uuid PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  next_run_at  timestamptz NOT NULL
);
CREATE INDEX store_sync_queue_due ON store_sync_queue (next_run_at);

ALTER TABLE journal_entries DROP CONSTRAINT journal_entries_source_type_check;
ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_source_type_check CHECK (source_type IN (
  'manual','opening_balance','invoice','invoice_void','bill','bill_void',
  'payment','transaction','bank','reversal','depreciation','transfer','balance_update',
  'store_sale','store_refund'));

-- New permissions join the roles that would receive them on a new business.
ALTER TABLE businesses NO FORCE ROW LEVEL SECURITY;
ALTER TABLE role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO role_permissions (business_id, role, permission)
SELECT b.id, g.role, g.permission
FROM businesses b
CROSS JOIN (VALUES
  ('administrator','stores.view'),('administrator','stores.manage'),
  ('manager','stores.view'),('manager','stores.manage'),
  ('finance_manager','stores.view'),('finance_manager','stores.manage'),
  ('accountant','stores.view'),('sales','stores.view'),('operations','stores.view'),('viewer','stores.view')
) AS g(role, permission)
ON CONFLICT DO NOTHING;
ALTER TABLE businesses FORCE ROW LEVEL SECURITY;
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;

-- +goose Down
SELECT 'irreversible: restore from the backup taken before upgrading';
