-- +goose Up
-- Business OS foundation schema.
--
-- Invariants enforced here, not only in Go:
--   * Money is BIGINT minor units (cents). Quantities are NUMERIC(18,4). No floats anywhere.
--   * Every tenant table carries business_id, has RLS forced on, and references its parents
--     through (business_id, id) composite keys so a row can never point into another tenant.
--   * A posted journal entry has at least two lines and balances, checked at COMMIT.
--   * Journal entries and lines are immutable. Corrections are reversing entries.
--   * Nothing posts into a closed accounting period.
--   * audit_logs is append-only.

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Tenant context. The API sets these with set_config(..., true) at the start of every
-- transaction; outside a transaction they are empty and every tenant policy denies.
CREATE FUNCTION app_business_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.business_id', true), '')::uuid
$$;
CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- +goose StatementBegin
CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END $$;
-- +goose StatementEnd

-- ---------------------------------------------------------------------------------------------
-- Identity (global, not tenant scoped)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email            citext NOT NULL UNIQUE,
  full_name        text NOT NULL,
  password_hash    text NOT NULL,
  mfa_secret_enc   bytea,
  mfa_enabled      boolean NOT NULL DEFAULT false,
  failed_logins    integer NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  last_login_at    timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE sessions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash  bytea NOT NULL UNIQUE,
  previous_refresh_hash bytea,
  mfa_verified        boolean NOT NULL DEFAULT false,
  ip                  text,
  user_agent          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  revoked_at          timestamptz,
  revoked_reason      text
);
CREATE INDEX sessions_user_idx ON sessions(user_id) WHERE revoked_at IS NULL;
CREATE INDEX sessions_prev_refresh_idx ON sessions(previous_refresh_hash) WHERE previous_refresh_hash IS NOT NULL;

CREATE TABLE password_resets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  bytea NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE security_events (
  id          bigserial PRIMARY KEY,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  kind        text NOT NULL,
  ip          text,
  detail      jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_events_user_idx ON security_events(user_id, created_at DESC);

-- ---------------------------------------------------------------------------------------------
-- Tenancy
-- ---------------------------------------------------------------------------------------------

CREATE TABLE businesses (
  id                       uuid PRIMARY KEY,
  legal_name               text NOT NULL,
  trading_name             text,
  registration_number      text,
  vat_number               text,
  vat_registered           boolean NOT NULL DEFAULT false,
  base_currency            char(3) NOT NULL DEFAULT 'ZAR',
  financial_year_end_month smallint NOT NULL DEFAULT 2 CHECK (financial_year_end_month BETWEEN 1 AND 12),
  industry                 text,
  email                    text,
  phone                    text,
  address                  text,
  settings                 jsonb NOT NULL DEFAULT '{}',
  created_by               uuid NOT NULL REFERENCES users(id),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER businesses_touch BEFORE UPDATE ON businesses FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE business_members (
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         text NOT NULL CHECK (role IN ('owner','administrator','finance_manager','accountant','procurement_manager','employee','viewer')),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  invited_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, user_id)
);
CREATE INDEX business_members_user_idx ON business_members(user_id);
CREATE TRIGGER business_members_touch BEFORE UPDATE ON business_members FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Permissions are configurable per business: each role's grants are rows, seeded from the
-- defaults in Go when the business is created. Owner always holds every permission in code.
CREATE TABLE role_permissions (
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  role         text NOT NULL,
  permission   text NOT NULL,
  PRIMARY KEY (business_id, role, permission)
);

CREATE TABLE invitations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  email        citext NOT NULL,
  role         text NOT NULL,
  token_hash   bytea NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  accepted_at  timestamptz,
  revoked_at   timestamptz,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE subscriptions (
  business_id         uuid PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  plan                text NOT NULL CHECK (plan IN ('essential','growth','professional','business_plus')),
  status              text NOT NULL CHECK (status IN ('trialing','active','past_due','cancelled')),
  trial_ends_at       timestamptz,
  current_period_end  timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE number_sequences (
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind         text NOT NULL,
  next_value   bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (business_id, kind)
);

CREATE TABLE idempotency_keys (
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  key             text NOT NULL,
  request_hash    bytea NOT NULL,
  response_status integer NOT NULL,
  response_body   jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, key)
);

-- ---------------------------------------------------------------------------------------------
-- Ledger
-- ---------------------------------------------------------------------------------------------

CREATE TABLE accounts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  code                text NOT NULL,
  name                text NOT NULL,
  type                text NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
  subtype             text NOT NULL CHECK (subtype IN (
                        'bank','current_asset','receivable','inventory','fixed_asset','accumulated_depreciation',
                        'current_liability','payable','tax','long_term_liability',
                        'equity','retained_earnings',
                        'revenue','other_income',
                        'cost_of_sales','operating_expense','depreciation','interest','income_tax','other_expense')),
  system_key          text,
  cost_behaviour      text CHECK (cost_behaviour IN ('variable','fixed')),
  cash_flow_category  text CHECK (cash_flow_category IN ('operating','investing','financing')),
  description         text,
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, code)
);
CREATE UNIQUE INDEX accounts_system_key_idx ON accounts(business_id, system_key) WHERE system_key IS NOT NULL;
CREATE TRIGGER accounts_touch BEFORE UPDATE ON accounts FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE tax_rates (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  code         text NOT NULL,
  name         text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('standard','zero','exempt','no_vat')),
  rate_bp      integer NOT NULL CHECK (rate_bp BETWEEN 0 AND 10000),
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, code)
);

CREATE TABLE accounting_periods (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  start_date   date NOT NULL,
  end_date     date NOT NULL,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_at    timestamptz,
  closed_by    uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  UNIQUE (business_id, start_date)
);

-- Operational dimensions. Every journal line may carry them; job and project costing are
-- read straight from the ledger so there is one source of truth.
CREATE TABLE cost_centres (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  code         text NOT NULL,
  name         text NOT NULL,
  kind         text NOT NULL DEFAULT 'cost_centre',
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, code)
);

CREATE TABLE customers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name                text NOT NULL,
  email               text,
  phone               text,
  vat_number          text,
  billing_address     text,
  payment_terms_days  integer NOT NULL DEFAULT 30 CHECK (payment_terms_days BETWEEN 0 AND 365),
  credit_limit_cents  bigint CHECK (credit_limit_cents >= 0),
  notes               text,
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);
CREATE TRIGGER customers_touch BEFORE UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE suppliers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name                text NOT NULL,
  email               text,
  phone               text,
  vat_number          text,
  category            text,
  address             text,
  payment_terms_days  integer NOT NULL DEFAULT 30 CHECK (payment_terms_days BETWEEN 0 AND 365),
  lead_time_days      integer CHECK (lead_time_days >= 0),
  notes               text,
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);
CREATE TRIGGER suppliers_touch BEFORE UPDATE ON suppliers FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE projects (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id          uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  code                 text NOT NULL,
  name                 text NOT NULL,
  customer_id          uuid,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','cancelled')),
  budget_revenue_cents bigint,
  budget_cost_cents    bigint,
  start_date           date,
  end_date             date,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, code),
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id)
);

CREATE TABLE jobs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  code          text NOT NULL,
  name          text NOT NULL,
  project_id    uuid,
  customer_id   uuid,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','cancelled')),
  quoted_cents  bigint,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, code),
  FOREIGN KEY (business_id, project_id) REFERENCES projects(business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id)
);

CREATE TABLE journal_entries (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id           uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  entry_number          bigint NOT NULL,
  reference             text NOT NULL,
  entry_date            date NOT NULL,
  description           text NOT NULL,
  source_type           text NOT NULL CHECK (source_type IN (
                          'manual','opening_balance','invoice','invoice_void','bill','bill_void',
                          'payment','transaction','bank','reversal','depreciation')),
  source_id             uuid,
  currency              char(3) NOT NULL DEFAULT 'ZAR',
  reverses_entry_id     uuid,
  reversed_by_entry_id  uuid,
  idempotency_key       text,
  posted_by             uuid NOT NULL REFERENCES users(id),
  posted_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, entry_number),
  UNIQUE (business_id, reference),
  FOREIGN KEY (business_id, reverses_entry_id) REFERENCES journal_entries(business_id, id),
  FOREIGN KEY (business_id, reversed_by_entry_id) REFERENCES journal_entries(business_id, id)
);
CREATE UNIQUE INDEX journal_entries_idem_idx ON journal_entries(business_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX journal_entries_date_idx ON journal_entries(business_id, entry_date);
CREATE INDEX journal_entries_source_idx ON journal_entries(business_id, source_type, source_id);

CREATE TABLE journal_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL,
  journal_entry_id uuid NOT NULL,
  line_no         integer NOT NULL,
  account_id      uuid NOT NULL,
  debit_cents     bigint NOT NULL DEFAULT 0 CHECK (debit_cents >= 0),
  credit_cents    bigint NOT NULL DEFAULT 0 CHECK (credit_cents >= 0),
  description     text,
  tax_rate_id     uuid,
  cost_centre_id  uuid,
  project_id      uuid,
  job_id          uuid,
  customer_id     uuid,
  supplier_id     uuid,
  UNIQUE (business_id, id),
  UNIQUE (journal_entry_id, line_no),
  CHECK ((debit_cents > 0 AND credit_cents = 0) OR (credit_cents > 0 AND debit_cents = 0)),
  FOREIGN KEY (business_id, journal_entry_id) REFERENCES journal_entries(business_id, id),
  FOREIGN KEY (business_id, account_id) REFERENCES accounts(business_id, id),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES tax_rates(business_id, id),
  FOREIGN KEY (business_id, cost_centre_id) REFERENCES cost_centres(business_id, id),
  FOREIGN KEY (business_id, project_id) REFERENCES projects(business_id, id),
  FOREIGN KEY (business_id, job_id) REFERENCES jobs(business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES suppliers(business_id, id)
);
CREATE INDEX journal_lines_account_idx ON journal_lines(business_id, account_id);
CREATE INDEX journal_lines_entry_idx ON journal_lines(journal_entry_id);
CREATE INDEX journal_lines_dims_idx ON journal_lines(business_id, project_id, job_id, cost_centre_id);

-- A posted entry balances and has at least two lines. Deferred so all lines of an entry can be
-- inserted before the check runs at COMMIT.
-- +goose StatementBegin
CREATE FUNCTION journal_entry_must_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  d bigint; c bigint; n integer;
BEGIN
  SELECT coalesce(sum(debit_cents),0), coalesce(sum(credit_cents),0), count(*)
    INTO d, c, n FROM journal_lines WHERE journal_entry_id = NEW.journal_entry_id;
  IF n < 2 THEN
    RAISE EXCEPTION 'journal entry % has % line(s); at least two are required', NEW.journal_entry_id, n
      USING ERRCODE = 'check_violation';
  END IF;
  IF d <> c THEN
    RAISE EXCEPTION 'journal entry % does not balance: debits % credits %', NEW.journal_entry_id, d, c
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
-- +goose StatementEnd
CREATE CONSTRAINT TRIGGER journal_lines_balance
  AFTER INSERT ON journal_lines DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION journal_entry_must_balance();

-- +goose StatementBegin
CREATE FUNCTION journal_entry_must_have_lines() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM journal_lines WHERE journal_entry_id = NEW.id) THEN
    RAISE EXCEPTION 'journal entry % has no lines', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
-- +goose StatementEnd
CREATE CONSTRAINT TRIGGER journal_entries_have_lines
  AFTER INSERT ON journal_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION journal_entry_must_have_lines();

-- Immutability. The one permitted change is linking the entry that reverses it, once.
-- +goose StatementBegin
CREATE FUNCTION journal_entries_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'posted journal entries cannot be deleted; post a reversal' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.reversed_by_entry_id IS NULL AND NEW.reversed_by_entry_id IS NOT NULL
     AND (NEW.business_id, NEW.entry_number, NEW.reference, NEW.entry_date, NEW.description, NEW.source_type,
          NEW.source_id, NEW.currency, NEW.reverses_entry_id, NEW.posted_by, NEW.posted_at)
         IS NOT DISTINCT FROM
         (OLD.business_id, OLD.entry_number, OLD.reference, OLD.entry_date, OLD.description, OLD.source_type,
          OLD.source_id, OLD.currency, OLD.reverses_entry_id, OLD.posted_by, OLD.posted_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'posted journal entries are immutable; post a reversal' USING ERRCODE = 'restrict_violation';
END $$;
-- +goose StatementEnd
CREATE TRIGGER journal_entries_no_change BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION journal_entries_immutable();

-- +goose StatementBegin
CREATE FUNCTION reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
-- +goose StatementEnd
CREATE TRIGGER journal_lines_no_change BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION reject_change();

-- Closed periods reject postings.
-- +goose StatementBegin
CREATE FUNCTION journal_entry_period_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM accounting_periods p
             WHERE p.business_id = NEW.business_id AND p.status = 'closed'
               AND NEW.entry_date BETWEEN p.start_date AND p.end_date) THEN
    RAISE EXCEPTION 'accounting period containing % is closed', NEW.entry_date USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER journal_entries_period_open BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION journal_entry_period_open();

-- ---------------------------------------------------------------------------------------------
-- Products, sales and purchases
-- ---------------------------------------------------------------------------------------------

CREATE TABLE products (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  sku                 text,
  name                text NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('product','service')),
  unit                text NOT NULL DEFAULT 'each',
  sale_price_cents    bigint CHECK (sale_price_cents >= 0),
  cost_price_cents    bigint CHECK (cost_price_cents >= 0),
  income_account_id   uuid,
  expense_account_id  uuid,
  tax_rate_id         uuid,
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, income_account_id) REFERENCES accounts(business_id, id),
  FOREIGN KEY (business_id, expense_account_id) REFERENCES accounts(business_id, id),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES tax_rates(business_id, id)
);
CREATE UNIQUE INDEX products_sku_idx ON products(business_id, sku) WHERE sku IS NOT NULL;

CREATE TABLE invoices (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id           uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  number                text NOT NULL,
  customer_id           uuid NOT NULL,
  status                text NOT NULL CHECK (status IN ('draft','issued','partially_paid','paid','void')),
  issue_date            date NOT NULL,
  due_date              date NOT NULL,
  reference             text,
  notes                 text,
  currency              char(3) NOT NULL DEFAULT 'ZAR',
  prices_include_tax    boolean NOT NULL DEFAULT false,
  subtotal_cents        bigint NOT NULL DEFAULT 0,
  tax_cents             bigint NOT NULL DEFAULT 0,
  total_cents           bigint NOT NULL DEFAULT 0,
  amount_paid_cents     bigint NOT NULL DEFAULT 0,
  journal_entry_id      uuid,
  void_journal_entry_id uuid,
  issued_at             timestamptz,
  voided_at             timestamptz,
  created_by            uuid NOT NULL REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, number),
  CHECK (due_date >= issue_date),
  CHECK (amount_paid_cents >= 0 AND amount_paid_cents <= total_cents),
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id),
  FOREIGN KEY (business_id, journal_entry_id) REFERENCES journal_entries(business_id, id),
  FOREIGN KEY (business_id, void_journal_entry_id) REFERENCES journal_entries(business_id, id)
);
CREATE INDEX invoices_status_idx ON invoices(business_id, status, due_date);
CREATE TRIGGER invoices_touch BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE invoice_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL,
  invoice_id         uuid NOT NULL,
  line_no            integer NOT NULL,
  product_id         uuid,
  description        text NOT NULL,
  quantity           numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit_price_cents   bigint NOT NULL CHECK (unit_price_cents >= 0),
  discount_bp        integer NOT NULL DEFAULT 0 CHECK (discount_bp BETWEEN 0 AND 10000),
  account_id         uuid NOT NULL,
  tax_rate_id        uuid NOT NULL,
  subtotal_cents     bigint NOT NULL,
  tax_cents          bigint NOT NULL,
  total_cents        bigint NOT NULL,
  cost_centre_id     uuid,
  project_id         uuid,
  job_id             uuid,
  UNIQUE (invoice_id, line_no),
  FOREIGN KEY (business_id, invoice_id) REFERENCES invoices(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id),
  FOREIGN KEY (business_id, account_id) REFERENCES accounts(business_id, id),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES tax_rates(business_id, id),
  FOREIGN KEY (business_id, cost_centre_id) REFERENCES cost_centres(business_id, id),
  FOREIGN KEY (business_id, project_id) REFERENCES projects(business_id, id),
  FOREIGN KEY (business_id, job_id) REFERENCES jobs(business_id, id)
);

CREATE TABLE bills (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id           uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  number                text NOT NULL,
  supplier_id           uuid NOT NULL,
  supplier_reference    text,
  purchase_order_id     uuid,
  status                text NOT NULL CHECK (status IN ('draft','posted','partially_paid','paid','void')),
  bill_date             date NOT NULL,
  due_date              date NOT NULL,
  notes                 text,
  currency              char(3) NOT NULL DEFAULT 'ZAR',
  prices_include_tax    boolean NOT NULL DEFAULT false,
  subtotal_cents        bigint NOT NULL DEFAULT 0,
  tax_cents             bigint NOT NULL DEFAULT 0,
  total_cents           bigint NOT NULL DEFAULT 0,
  amount_paid_cents     bigint NOT NULL DEFAULT 0,
  match_status          text CHECK (match_status IN ('matched','variance','unmatched')),
  match_notes           text,
  journal_entry_id      uuid,
  void_journal_entry_id uuid,
  posted_at             timestamptz,
  voided_at             timestamptz,
  created_by            uuid NOT NULL REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, number),
  CHECK (due_date >= bill_date),
  CHECK (amount_paid_cents >= 0 AND amount_paid_cents <= total_cents),
  FOREIGN KEY (business_id, supplier_id) REFERENCES suppliers(business_id, id),
  FOREIGN KEY (business_id, journal_entry_id) REFERENCES journal_entries(business_id, id),
  FOREIGN KEY (business_id, void_journal_entry_id) REFERENCES journal_entries(business_id, id)
);
CREATE UNIQUE INDEX bills_supplier_ref_idx ON bills(business_id, supplier_id, supplier_reference)
  WHERE supplier_reference IS NOT NULL AND status <> 'void';
CREATE INDEX bills_status_idx ON bills(business_id, status, due_date);
CREATE TRIGGER bills_touch BEFORE UPDATE ON bills FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE bill_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL,
  bill_id            uuid NOT NULL,
  line_no            integer NOT NULL,
  product_id         uuid,
  purchase_order_line_id uuid,
  description        text NOT NULL,
  quantity           numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit_price_cents   bigint NOT NULL CHECK (unit_price_cents >= 0),
  discount_bp        integer NOT NULL DEFAULT 0 CHECK (discount_bp BETWEEN 0 AND 10000),
  account_id         uuid NOT NULL,
  tax_rate_id        uuid NOT NULL,
  subtotal_cents     bigint NOT NULL,
  tax_cents          bigint NOT NULL,
  total_cents        bigint NOT NULL,
  cost_centre_id     uuid,
  project_id         uuid,
  job_id             uuid,
  UNIQUE (bill_id, line_no),
  FOREIGN KEY (business_id, bill_id) REFERENCES bills(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id),
  FOREIGN KEY (business_id, account_id) REFERENCES accounts(business_id, id),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES tax_rates(business_id, id),
  FOREIGN KEY (business_id, cost_centre_id) REFERENCES cost_centres(business_id, id),
  FOREIGN KEY (business_id, project_id) REFERENCES projects(business_id, id),
  FOREIGN KEY (business_id, job_id) REFERENCES jobs(business_id, id)
);

-- ---------------------------------------------------------------------------------------------
-- Banking
-- ---------------------------------------------------------------------------------------------

CREATE TABLE bank_accounts (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id               uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name                      text NOT NULL,
  bank_name                 text,
  account_number_last4      text CHECK (account_number_last4 ~ '^[0-9]{4}$'),
  account_type              text NOT NULL DEFAULT 'current' CHECK (account_type IN ('current','savings','credit_card','cash')),
  currency                  char(3) NOT NULL DEFAULT 'ZAR',
  ledger_account_id         uuid NOT NULL,
  statement_balance_cents   bigint,
  statement_balance_date    date,
  is_active                 boolean NOT NULL DEFAULT true,
  created_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, ledger_account_id),
  FOREIGN KEY (business_id, ledger_account_id) REFERENCES accounts(business_id, id)
);

CREATE TABLE documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  category      text NOT NULL CHECK (category IN (
                  'bank_statement','invoice','bill','receipt','quote','contract','tax','registration',
                  'financial_statement','management_accounts','asset_register','other')),
  filename      text NOT NULL,
  content_type  text NOT NULL,
  size_bytes    bigint NOT NULL CHECK (size_bytes >= 0),
  sha256        text NOT NULL,
  storage_key   text NOT NULL,
  linked_type   text,
  linked_id     uuid,
  period_end    date,
  uploaded_by   uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  deleted_by    uuid REFERENCES users(id),
  UNIQUE (business_id, id)
);
CREATE INDEX documents_link_idx ON documents(business_id, linked_type, linked_id);

CREATE TABLE bank_imports (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  bank_account_id  uuid NOT NULL,
  filename         text NOT NULL,
  file_sha256      text NOT NULL,
  document_id      uuid,
  rows_total       integer NOT NULL,
  rows_imported    integer NOT NULL,
  rows_duplicate   integer NOT NULL,
  rows_failed      integer NOT NULL,
  errors           jsonb NOT NULL DEFAULT '[]',
  imported_by      uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, bank_account_id) REFERENCES bank_accounts(business_id, id),
  FOREIGN KEY (business_id, document_id) REFERENCES documents(business_id, id)
);

CREATE TABLE bank_transactions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  bank_account_id   uuid NOT NULL,
  bank_import_id    uuid,
  txn_date          date NOT NULL,
  description       text NOT NULL,
  reference         text,
  amount_cents      bigint NOT NULL CHECK (amount_cents <> 0),
  balance_cents     bigint,
  fingerprint       text NOT NULL,
  status            text NOT NULL DEFAULT 'unreconciled' CHECK (status IN ('unreconciled','reconciled','excluded')),
  excluded_reason   text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, bank_account_id, fingerprint),
  FOREIGN KEY (business_id, bank_account_id) REFERENCES bank_accounts(business_id, id),
  FOREIGN KEY (business_id, bank_import_id) REFERENCES bank_imports(business_id, id)
);
CREATE INDEX bank_transactions_status_idx ON bank_transactions(business_id, bank_account_id, status, txn_date);
CREATE TRIGGER bank_transactions_touch BEFORE UPDATE ON bank_transactions FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Bank statement lines never change once imported except their reconciliation status.
-- +goose StatementBegin
CREATE FUNCTION bank_transactions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'bank transactions cannot be deleted; exclude them instead' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.bank_account_id, NEW.txn_date, NEW.description, NEW.reference, NEW.amount_cents, NEW.balance_cents, NEW.fingerprint)
     IS DISTINCT FROM
     (OLD.bank_account_id, OLD.txn_date, OLD.description, OLD.reference, OLD.amount_cents, OLD.balance_cents, OLD.fingerprint) THEN
    RAISE EXCEPTION 'imported bank transaction data is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER bank_transactions_guard BEFORE UPDATE OR DELETE ON bank_transactions
  FOR EACH ROW EXECUTE FUNCTION bank_transactions_guard();

-- Direct income or spend that did not go through an invoice or bill (cash sale, card expense).
CREATE TABLE transactions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind              text NOT NULL CHECK (kind IN ('income','expense')),
  txn_date          date NOT NULL,
  bank_account_id   uuid NOT NULL,
  account_id        uuid NOT NULL,
  tax_rate_id       uuid NOT NULL,
  contact_name      text,
  customer_id       uuid,
  supplier_id       uuid,
  description       text NOT NULL,
  reference         text,
  total_cents       bigint NOT NULL CHECK (total_cents > 0),
  tax_cents         bigint NOT NULL CHECK (tax_cents >= 0),
  cost_centre_id    uuid,
  project_id        uuid,
  job_id            uuid,
  bank_transaction_id uuid,
  receipt_document_id uuid,
  journal_entry_id  uuid NOT NULL,
  status            text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')),
  reversal_entry_id uuid,
  created_by        uuid NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, bank_account_id) REFERENCES bank_accounts(business_id, id),
  FOREIGN KEY (business_id, account_id) REFERENCES accounts(business_id, id),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES tax_rates(business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES suppliers(business_id, id),
  FOREIGN KEY (business_id, cost_centre_id) REFERENCES cost_centres(business_id, id),
  FOREIGN KEY (business_id, project_id) REFERENCES projects(business_id, id),
  FOREIGN KEY (business_id, job_id) REFERENCES jobs(business_id, id),
  FOREIGN KEY (business_id, bank_transaction_id) REFERENCES bank_transactions(business_id, id),
  FOREIGN KEY (business_id, receipt_document_id) REFERENCES documents(business_id, id),
  FOREIGN KEY (business_id, journal_entry_id) REFERENCES journal_entries(business_id, id),
  FOREIGN KEY (business_id, reversal_entry_id) REFERENCES journal_entries(business_id, id)
);
CREATE INDEX transactions_date_idx ON transactions(business_id, kind, txn_date);

CREATE TABLE payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  direction           text NOT NULL CHECK (direction IN ('received','made')),
  payment_date        date NOT NULL,
  bank_account_id     uuid NOT NULL,
  customer_id         uuid,
  supplier_id         uuid,
  amount_cents        bigint NOT NULL CHECK (amount_cents > 0),
  method              text NOT NULL DEFAULT 'eft' CHECK (method IN ('eft','card','cash','debit_order','other')),
  reference           text,
  bank_transaction_id uuid,
  journal_entry_id    uuid NOT NULL,
  status              text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')),
  reversal_entry_id   uuid,
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  CHECK ((direction = 'received' AND customer_id IS NOT NULL AND supplier_id IS NULL)
      OR (direction = 'made' AND supplier_id IS NOT NULL AND customer_id IS NULL)),
  FOREIGN KEY (business_id, bank_account_id) REFERENCES bank_accounts(business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES suppliers(business_id, id),
  FOREIGN KEY (business_id, bank_transaction_id) REFERENCES bank_transactions(business_id, id),
  FOREIGN KEY (business_id, journal_entry_id) REFERENCES journal_entries(business_id, id),
  FOREIGN KEY (business_id, reversal_entry_id) REFERENCES journal_entries(business_id, id)
);

CREATE TABLE payment_allocations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL,
  payment_id    uuid NOT NULL,
  invoice_id    uuid,
  bill_id       uuid,
  amount_cents  bigint NOT NULL CHECK (amount_cents > 0),
  CHECK ((invoice_id IS NULL) <> (bill_id IS NULL)),
  FOREIGN KEY (business_id, payment_id) REFERENCES payments(business_id, id),
  FOREIGN KEY (business_id, invoice_id) REFERENCES invoices(business_id, id),
  FOREIGN KEY (business_id, bill_id) REFERENCES bills(business_id, id)
);
CREATE INDEX payment_allocations_payment_idx ON payment_allocations(payment_id);

-- A bank statement line is reconciled against one or more bank-account journal lines whose
-- net equals the statement amount. Matching never touches the journal itself; unmatching keeps
-- the row and stamps it.
CREATE TABLE reconciliation_matches (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  bank_transaction_id uuid NOT NULL,
  journal_line_id     uuid NOT NULL,
  amount_cents        bigint NOT NULL,
  match_type          text NOT NULL CHECK (match_type IN ('existing','payment','transaction','transfer')),
  matched_by          uuid NOT NULL REFERENCES users(id),
  matched_at          timestamptz NOT NULL DEFAULT now(),
  unmatched_by        uuid REFERENCES users(id),
  unmatched_at        timestamptz,
  FOREIGN KEY (business_id, bank_transaction_id) REFERENCES bank_transactions(business_id, id),
  FOREIGN KEY (business_id, journal_line_id) REFERENCES journal_lines(business_id, id)
);
CREATE UNIQUE INDEX reconciliation_active_line_idx ON reconciliation_matches(journal_line_id) WHERE unmatched_at IS NULL;
CREATE INDEX reconciliation_bank_txn_idx ON reconciliation_matches(bank_transaction_id) WHERE unmatched_at IS NULL;

-- ---------------------------------------------------------------------------------------------
-- Operations: assets, recurring commitments, budgets
-- ---------------------------------------------------------------------------------------------

CREATE TABLE assets (
  id                               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id                      uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name                             text NOT NULL,
  category                         text NOT NULL,
  acquisition_date                 date NOT NULL,
  cost_cents                       bigint NOT NULL CHECK (cost_cents > 0),
  residual_cents                   bigint NOT NULL DEFAULT 0 CHECK (residual_cents >= 0),
  useful_life_months               integer NOT NULL CHECK (useful_life_months > 0),
  asset_account_id                 uuid NOT NULL,
  accumulated_depreciation_account_id uuid NOT NULL,
  depreciation_expense_account_id  uuid NOT NULL,
  cost_centre_id                   uuid,
  status                           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disposed')),
  disposed_at                      date,
  created_at                       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  CHECK (residual_cents < cost_cents),
  FOREIGN KEY (business_id, asset_account_id) REFERENCES accounts(business_id, id),
  FOREIGN KEY (business_id, accumulated_depreciation_account_id) REFERENCES accounts(business_id, id),
  FOREIGN KEY (business_id, depreciation_expense_account_id) REFERENCES accounts(business_id, id),
  FOREIGN KEY (business_id, cost_centre_id) REFERENCES cost_centres(business_id, id)
);

CREATE TABLE depreciation_records (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL,
  asset_id          uuid NOT NULL,
  period_end        date NOT NULL,
  amount_cents      bigint NOT NULL CHECK (amount_cents > 0),
  journal_entry_id  uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (asset_id, period_end),
  FOREIGN KEY (business_id, asset_id) REFERENCES assets(business_id, id),
  FOREIGN KEY (business_id, journal_entry_id) REFERENCES journal_entries(business_id, id)
);

CREATE TABLE recurring_commitments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name          text NOT NULL,
  direction     text NOT NULL CHECK (direction IN ('inflow','outflow')),
  amount_cents  bigint NOT NULL CHECK (amount_cents > 0),
  frequency     text NOT NULL CHECK (frequency IN ('weekly','monthly','quarterly','annually')),
  next_date     date NOT NULL,
  end_date      date,
  account_id    uuid,
  supplier_id   uuid,
  customer_id   uuid,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, account_id) REFERENCES accounts(business_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES suppliers(business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id)
);

CREATE TABLE budgets (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name         text NOT NULL,
  start_month  date NOT NULL,
  months       integer NOT NULL DEFAULT 12 CHECK (months BETWEEN 1 AND 36),
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);

CREATE TABLE budget_lines (
  business_id   uuid NOT NULL,
  budget_id     uuid NOT NULL,
  account_id    uuid NOT NULL,
  month         date NOT NULL,
  amount_cents  bigint NOT NULL,
  PRIMARY KEY (budget_id, account_id, month),
  FOREIGN KEY (business_id, budget_id) REFERENCES budgets(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, account_id) REFERENCES accounts(business_id, id)
);

-- ---------------------------------------------------------------------------------------------
-- Procurement
-- ---------------------------------------------------------------------------------------------

CREATE TABLE supplier_products (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  supplier_id         uuid NOT NULL,
  product_id          uuid,
  name                text NOT NULL,
  supplier_sku        text,
  unit                text NOT NULL DEFAULT 'each',
  unit_price_cents    bigint NOT NULL CHECK (unit_price_cents >= 0),
  price_includes_vat  boolean NOT NULL DEFAULT false,
  tax_rate_id         uuid NOT NULL,
  min_order_qty       numeric(18,4) NOT NULL DEFAULT 1 CHECK (min_order_qty > 0),
  delivery_fee_cents  bigint NOT NULL DEFAULT 0 CHECK (delivery_fee_cents >= 0),
  free_delivery_over_cents bigint CHECK (free_delivery_over_cents >= 0),
  lead_time_days      integer CHECK (lead_time_days >= 0),
  payment_terms_days  integer CHECK (payment_terms_days >= 0),
  in_stock            boolean NOT NULL DEFAULT true,
  valid_until         date,
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES suppliers(business_id, id),
  FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES tax_rates(business_id, id)
);
CREATE INDEX supplier_products_product_idx ON supplier_products(business_id, product_id);

CREATE TABLE purchase_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  number          text NOT NULL,
  status          text NOT NULL CHECK (status IN ('submitted','approved','rejected','ordered','cancelled')),
  needed_by       date,
  justification   text,
  cost_centre_id  uuid,
  project_id      uuid,
  requested_by    uuid NOT NULL REFERENCES users(id),
  decided_by      uuid REFERENCES users(id),
  decided_at      timestamptz,
  decision_note   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, number),
  FOREIGN KEY (business_id, cost_centre_id) REFERENCES cost_centres(business_id, id),
  FOREIGN KEY (business_id, project_id) REFERENCES projects(business_id, id)
);

CREATE TABLE purchase_request_lines (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id            uuid NOT NULL,
  purchase_request_id    uuid NOT NULL,
  line_no                integer NOT NULL,
  product_id             uuid,
  description            text NOT NULL,
  quantity               numeric(18,4) NOT NULL CHECK (quantity > 0),
  estimated_unit_cents   bigint CHECK (estimated_unit_cents >= 0),
  UNIQUE (business_id, id),
  UNIQUE (purchase_request_id, line_no),
  FOREIGN KEY (business_id, purchase_request_id) REFERENCES purchase_requests(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id)
);

CREATE TABLE supplier_quotes (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id          uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  purchase_request_id  uuid,
  supplier_id          uuid NOT NULL,
  quote_reference      text,
  quote_date           date NOT NULL,
  valid_until          date,
  delivery_fee_cents   bigint NOT NULL DEFAULT 0 CHECK (delivery_fee_cents >= 0),
  payment_terms_days   integer CHECK (payment_terms_days >= 0),
  lead_time_days       integer CHECK (lead_time_days >= 0),
  status               text NOT NULL DEFAULT 'received' CHECK (status IN ('received','accepted','rejected')),
  document_id          uuid,
  created_by           uuid NOT NULL REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, purchase_request_id) REFERENCES purchase_requests(business_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES suppliers(business_id, id),
  FOREIGN KEY (business_id, document_id) REFERENCES documents(business_id, id)
);

CREATE TABLE supplier_quote_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL,
  supplier_quote_id   uuid NOT NULL,
  line_no             integer NOT NULL,
  request_line_id     uuid,
  description         text NOT NULL,
  quantity            numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit_price_cents    bigint NOT NULL CHECK (unit_price_cents >= 0),
  tax_rate_id         uuid NOT NULL,
  UNIQUE (supplier_quote_id, line_no),
  FOREIGN KEY (business_id, supplier_quote_id) REFERENCES supplier_quotes(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, request_line_id) REFERENCES purchase_request_lines(business_id, id),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES tax_rates(business_id, id)
);

CREATE TABLE purchase_orders (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id          uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  number               text NOT NULL,
  supplier_id          uuid NOT NULL,
  status               text NOT NULL CHECK (status IN ('draft','pending_approval','approved','partially_received','received','closed','cancelled')),
  order_date           date NOT NULL,
  expected_date        date,
  delivery_fee_cents   bigint NOT NULL DEFAULT 0 CHECK (delivery_fee_cents >= 0),
  subtotal_cents       bigint NOT NULL DEFAULT 0,
  tax_cents            bigint NOT NULL DEFAULT 0,
  total_cents          bigint NOT NULL DEFAULT 0,
  purchase_request_id  uuid,
  supplier_quote_id    uuid,
  cost_centre_id       uuid,
  project_id           uuid,
  notes                text,
  created_by           uuid NOT NULL REFERENCES users(id),
  submitted_at         timestamptz,
  approved_by          uuid REFERENCES users(id),
  approved_at          timestamptz,
  rejected_reason      text,
  cancelled_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, number),
  FOREIGN KEY (business_id, supplier_id) REFERENCES suppliers(business_id, id),
  FOREIGN KEY (business_id, purchase_request_id) REFERENCES purchase_requests(business_id, id),
  FOREIGN KEY (business_id, supplier_quote_id) REFERENCES supplier_quotes(business_id, id),
  FOREIGN KEY (business_id, cost_centre_id) REFERENCES cost_centres(business_id, id),
  FOREIGN KEY (business_id, project_id) REFERENCES projects(business_id, id)
);
CREATE TRIGGER purchase_orders_touch BEFORE UPDATE ON purchase_orders FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE purchase_order_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL,
  purchase_order_id   uuid NOT NULL,
  line_no             integer NOT NULL,
  product_id          uuid,
  supplier_product_id uuid,
  description         text NOT NULL,
  quantity            numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit_price_cents    bigint NOT NULL CHECK (unit_price_cents >= 0),
  tax_rate_id         uuid NOT NULL,
  account_id          uuid NOT NULL,
  quantity_received   numeric(18,4) NOT NULL DEFAULT 0 CHECK (quantity_received >= 0),
  quantity_billed     numeric(18,4) NOT NULL DEFAULT 0 CHECK (quantity_billed >= 0),
  UNIQUE (business_id, id),
  UNIQUE (purchase_order_id, line_no),
  FOREIGN KEY (business_id, purchase_order_id) REFERENCES purchase_orders(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id),
  FOREIGN KEY (business_id, supplier_product_id) REFERENCES supplier_products(business_id, id),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES tax_rates(business_id, id),
  FOREIGN KEY (business_id, account_id) REFERENCES accounts(business_id, id)
);

ALTER TABLE bills ADD FOREIGN KEY (business_id, purchase_order_id) REFERENCES purchase_orders(business_id, id);
ALTER TABLE bill_lines ADD FOREIGN KEY (business_id, purchase_order_line_id) REFERENCES purchase_order_lines(business_id, id);

CREATE TABLE goods_receipts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  number             text NOT NULL,
  purchase_order_id  uuid NOT NULL,
  received_date      date NOT NULL,
  notes              text,
  received_by        uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, number),
  FOREIGN KEY (business_id, purchase_order_id) REFERENCES purchase_orders(business_id, id)
);

CREATE TABLE goods_receipt_lines (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id             uuid NOT NULL,
  goods_receipt_id        uuid NOT NULL,
  purchase_order_line_id  uuid NOT NULL,
  quantity_received       numeric(18,4) NOT NULL CHECK (quantity_received >= 0),
  quantity_rejected       numeric(18,4) NOT NULL DEFAULT 0 CHECK (quantity_rejected >= 0),
  note                    text,
  FOREIGN KEY (business_id, goods_receipt_id) REFERENCES goods_receipts(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, purchase_order_line_id) REFERENCES purchase_order_lines(business_id, id)
);

-- ---------------------------------------------------------------------------------------------
-- Forecasting, reporting, readiness, governance
-- ---------------------------------------------------------------------------------------------

CREATE TABLE forecast_scenarios (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name          text NOT NULL,
  description   text,
  horizon_days  integer NOT NULL DEFAULT 90 CHECK (horizon_days BETWEEN 7 AND 365),
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);

CREATE TABLE forecast_assumptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL,
  scenario_id   uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('revenue_change','cost_change','payment_delay','one_off','recurring')),
  label         text NOT NULL,
  change_bp     integer,
  delay_days    integer CHECK (delay_days >= 0),
  amount_cents  bigint CHECK (amount_cents > 0),
  direction     text CHECK (direction IN ('inflow','outflow')),
  frequency     text CHECK (frequency IN ('weekly','monthly','quarterly','annually')),
  start_date    date,
  customer_id   uuid,
  FOREIGN KEY (business_id, scenario_id) REFERENCES forecast_scenarios(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id)
);

-- Snapshots of what the forecast said, so accuracy can be measured against what happened.
CREATE TABLE forecast_snapshots (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  as_of               date NOT NULL,
  target_date         date NOT NULL,
  predicted_cash_cents bigint NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, as_of, target_date)
);

CREATE TABLE financial_reports (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind          text NOT NULL,
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  payload       jsonb NOT NULL,
  generated_by  uuid NOT NULL REFERENCES users(id),
  generated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);

CREATE TABLE readiness_assessments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  score         integer NOT NULL CHECK (score BETWEEN 0 AND 100),
  checks        jsonb NOT NULL,
  assessed_by   uuid NOT NULL REFERENCES users(id),
  assessed_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX readiness_assessments_idx ON readiness_assessments(business_id, assessed_at DESC);

CREATE TABLE audit_logs (
  id            bigserial PRIMARY KEY,
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES users(id),
  action        text NOT NULL,
  entity_type   text NOT NULL,
  entity_id     text,
  before        jsonb,
  after         jsonb,
  request_id    text,
  ip            text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_business_idx ON audit_logs(business_id, created_at DESC);
CREATE INDEX audit_logs_entity_idx ON audit_logs(business_id, entity_type, entity_id);
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION reject_change();

CREATE TABLE notifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id       uuid REFERENCES users(id) ON DELETE CASCADE,
  kind          text NOT NULL,
  title         text NOT NULL,
  body          text,
  link          text,
  read_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications(business_id, user_id, read_at);

CREATE TABLE integration_connections (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  provider      text NOT NULL,
  status        text NOT NULL CHECK (status IN ('pending','active','error','disconnected')),
  config_enc    bytea,
  last_sync_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, provider)
);

-- Job and project costing read straight from the ledger.
CREATE VIEW job_costs WITH (security_invoker = true) AS
SELECT l.business_id, l.job_id, l.project_id, l.cost_centre_id, e.entry_date, a.type AS account_type,
       a.subtype AS account_subtype, l.account_id, l.debit_cents, l.credit_cents, e.id AS journal_entry_id
FROM journal_lines l
JOIN journal_entries e ON e.id = l.journal_entry_id
JOIN accounts a ON a.id = l.account_id
WHERE l.job_id IS NOT NULL OR l.project_id IS NOT NULL OR l.cost_centre_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------------------------

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'role_permissions','invitations','subscriptions','number_sequences','idempotency_keys',
    'accounts','tax_rates','accounting_periods','cost_centres','customers','suppliers','projects','jobs',
    'journal_entries','journal_lines','products','invoices','invoice_lines','bills','bill_lines',
    'bank_accounts','documents','bank_imports','bank_transactions','transactions','payments','payment_allocations',
    'reconciliation_matches','assets','depreciation_records','recurring_commitments','budgets','budget_lines',
    'supplier_products','purchase_requests','purchase_request_lines','supplier_quotes','supplier_quote_lines',
    'purchase_orders','purchase_order_lines','goods_receipts','goods_receipt_lines',
    'forecast_scenarios','forecast_assumptions','forecast_snapshots','financial_reports','readiness_assessments',
    'audit_logs','notifications','integration_connections']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (business_id = app_business_id()) WITH CHECK (business_id = app_business_id())', t);
  END LOOP;
END $$;
-- +goose StatementEnd

-- Membership rows are visible to the member themselves (to list their businesses) and to the
-- business in context. Writes need the business in context.
ALTER TABLE business_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_members FORCE ROW LEVEL SECURITY;
CREATE POLICY members_read ON business_members FOR SELECT
  USING (business_id = app_business_id() OR user_id = app_user_id());
CREATE POLICY members_write ON business_members FOR INSERT WITH CHECK (business_id = app_business_id());
CREATE POLICY members_update ON business_members FOR UPDATE
  USING (business_id = app_business_id()) WITH CHECK (business_id = app_business_id());
CREATE POLICY members_delete ON business_members FOR DELETE USING (business_id = app_business_id());

ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE businesses FORCE ROW LEVEL SECURITY;
CREATE POLICY businesses_read ON businesses FOR SELECT
  USING (id = app_business_id()
         OR id IN (SELECT m.business_id FROM business_members m WHERE m.user_id = app_user_id() AND m.status = 'active'));
CREATE POLICY businesses_insert ON businesses FOR INSERT WITH CHECK (id = app_business_id());
CREATE POLICY businesses_update ON businesses FOR UPDATE
  USING (id = app_business_id()) WITH CHECK (id = app_business_id());

-- +goose Down
-- Foundation migration is not reversible in place; restore from backup instead.
SELECT 'irreversible';
