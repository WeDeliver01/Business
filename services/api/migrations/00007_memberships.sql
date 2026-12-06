-- +goose Up
-- Membership billing. A membership belongs to a person's account, not to a business: one
-- membership covers every business the person owns, and everyone they invite works under it.
--
--   * Every account starts with a 14-day trial.
--   * R99 buys one month; R1999 buys lifetime access. There are no tiers.
--   * Payment is by EFT against an invoice. A platform administrator records the receipt,
--     which extends the membership. A card gateway can later record receipts the same way.
--   * A business has full access while any of its active owners is a member. Otherwise it is
--     read-only: nothing is deleted and everything can still be read and exported.
--
-- These tables are global (like users), not tenant scoped: the API reads them by user id.

ALTER TABLE users ADD COLUMN platform_admin boolean NOT NULL DEFAULT false;

CREATE TABLE memberships (
  user_id             uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  trial_ends_at       timestamptz NOT NULL,
  paid_through        timestamptz,
  lifetime_since      timestamptz,
  -- Who the invoices are made out to, when not the person's own name.
  bill_to_name        text,
  bill_to_vat_number  text,
  bill_to_address     text,
  -- The membership end each email was last sent for, so each goes once per period.
  reminder_sent_for   timestamptz,
  lapsed_sent_for     timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER memberships_touch BEFORE UPDATE ON memberships FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE SEQUENCE membership_invoice_number_seq;

CREATE TABLE membership_invoices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Also the payment reference for the EFT.
  number          text NOT NULL UNIQUE,
  kind            text NOT NULL CHECK (kind IN ('monthly','lifetime')),
  description     text NOT NULL,
  total_cents     bigint NOT NULL CHECK (total_cents > 0),
  -- VAT included in total_cents, when the seller is VAT registered at issue.
  vat_cents       bigint NOT NULL DEFAULT 0 CHECK (vat_cents >= 0 AND vat_cents < total_cents),
  status          text NOT NULL DEFAULT 'awaiting_payment' CHECK (status IN ('awaiting_payment','paid','cancelled')),
  -- Snapshots at issue: an invoice never changes when profile or seller details do.
  bill_to_name    text NOT NULL,
  bill_to_email   text NOT NULL,
  bill_to_vat_number text,
  bill_to_address text,
  seller          jsonb NOT NULL,
  issued_at       timestamptz NOT NULL DEFAULT now(),
  due_at          timestamptz NOT NULL,
  paid_at         timestamptz,
  cancelled_at    timestamptz,
  -- The months a monthly invoice paid for, set when the payment is recorded.
  period_start    timestamptz,
  period_end      timestamptz,
  CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);
CREATE INDEX membership_invoices_user_idx ON membership_invoices(user_id, issued_at DESC);
CREATE INDEX membership_invoices_open_idx ON membership_invoices(issued_at) WHERE status = 'awaiting_payment';
-- One unpaid invoice per person at a time.
CREATE UNIQUE INDEX membership_invoices_one_open ON membership_invoices(user_id) WHERE status = 'awaiting_payment';

CREATE TABLE membership_payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id      uuid NOT NULL UNIQUE REFERENCES membership_invoices(id),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount_cents    bigint NOT NULL CHECK (amount_cents > 0),
  method          text NOT NULL DEFAULT 'eft' CHECK (method IN ('eft')),
  received_on     date NOT NULL,
  bank_reference  text,
  recorded_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX membership_payments_user_idx ON membership_payments(user_id, received_on DESC);

-- Payments are a record of money received: never edited or removed by the application.
-- +goose StatementBegin
CREATE FUNCTION membership_payments_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'membership payments cannot be changed or deleted' USING ERRCODE = 'check_violation';
END $$;
-- +goose StatementEnd
CREATE TRIGGER membership_payments_no_update BEFORE UPDATE OR DELETE ON membership_payments
  FOR EACH ROW EXECUTE FUNCTION membership_payments_immutable();

-- A person is a member while a trial, a paid month or lifetime access covers now.
CREATE FUNCTION membership_active(uid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = uid
                 AND (m.lifetime_since IS NOT NULL OR m.paid_through > now() OR m.trial_ends_at > now()))
$$;

-- The business in context has full access while any active owner is a member. Runs as the
-- caller, so it sees only the members row-level security already lets the caller see: call it
-- with the business in scope.
CREATE FUNCTION business_has_access() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM business_members bm
                 WHERE bm.business_id = app_business_id() AND bm.role = 'owner' AND bm.status = 'active'
                   AND membership_active(bm.user_id))
$$;

-- Everyone who already has an account gets the same 14-day trial from today, so nobody is
-- locked out by the release.
INSERT INTO memberships (user_id, trial_ends_at) SELECT id, now() + interval '14 days' FROM users;

-- The per-business plan placeholder is replaced by memberships.
DROP TABLE subscriptions;

-- +goose Down
DROP FUNCTION business_has_access();
DROP FUNCTION membership_active(uuid);
DROP TABLE membership_payments;
DROP FUNCTION membership_payments_immutable();
DROP TABLE membership_invoices;
DROP SEQUENCE membership_invoice_number_seq;
DROP TABLE memberships;
ALTER TABLE users DROP COLUMN platform_admin;
CREATE TABLE subscriptions (
  business_id         uuid PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  plan                text NOT NULL CHECK (plan IN ('essential','growth','professional','business_plus')),
  status              text NOT NULL CHECK (status IN ('trialing','active','past_due','cancelled')),
  trial_ends_at       timestamptz,
  current_period_end  timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
