-- +goose Up
-- The platform console: people who run the service (platform admins) manage businesses,
-- subscriptions, EFT payments and accounts across tenants. They see account and billing data,
-- never a business's books, customers or documents.

CREATE TABLE platform_admins (
  user_id     uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  granted_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Every console action, append-only. Actions on a business are also written to that business's
-- own audit log, so its owner sees what support changed.
CREATE TABLE platform_audit (
  id             bigserial PRIMARY KEY,
  actor_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  actor_label    text NOT NULL,
  action         text NOT NULL,
  target_type    text NOT NULL,
  target_id      text,
  business_id    uuid REFERENCES businesses(id) ON DELETE SET NULL,
  detail         jsonb NOT NULL DEFAULT '{}',
  ip             text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_audit_created ON platform_audit (created_at DESC);
CREATE INDEX platform_audit_business ON platform_audit (business_id, created_at DESC) WHERE business_id IS NOT NULL;
CREATE TRIGGER platform_audit_append_only BEFORE UPDATE OR DELETE ON platform_audit
  FOR EACH ROW EXECUTE FUNCTION reject_change();

-- A session records whether it was opened with the second factor. The console needs one that was.
ALTER TABLE sessions ADD COLUMN second_factor boolean NOT NULL DEFAULT false;

-- Each business pays by EFT with its own reference, so payments can be matched on the statement.
CREATE SEQUENCE business_payment_ref_seq START 1001;
ALTER TABLE businesses ADD COLUMN payment_reference text,
                       ADD COLUMN suspended_at timestamptz,
                       ADD COLUMN suspended_reason text;
ALTER TABLE businesses NO FORCE ROW LEVEL SECURITY;
UPDATE businesses b SET payment_reference = 'MYB' || nextval('business_payment_ref_seq')
FROM (SELECT id FROM businesses ORDER BY created_at, id) o WHERE o.id = b.id;
ALTER TABLE businesses FORCE ROW LEVEL SECURITY;
ALTER TABLE businesses ALTER COLUMN payment_reference SET DEFAULT 'MYB' || nextval('business_payment_ref_seq'),
                       ALTER COLUMN payment_reference SET NOT NULL;
CREATE UNIQUE INDEX businesses_payment_reference ON businesses (payment_reference);
ALTER TABLE businesses ADD CONSTRAINT businesses_suspension CHECK ((suspended_at IS NULL) = (suspended_reason IS NULL));

CREATE TABLE platform_payments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  amount_cents   bigint NOT NULL CHECK (amount_cents > 0),
  paid_on        date NOT NULL,
  method         text NOT NULL DEFAULT 'eft' CHECK (method IN ('eft','card','cash','other')),
  reference      text,
  months         integer NOT NULL CHECK (months BETWEEN 1 AND 24),
  period_start   date NOT NULL,
  period_end     date NOT NULL,
  note           text,
  recorded_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end > period_start)
);
CREATE INDEX platform_payments_business ON platform_payments (business_id, paid_on DESC);
CREATE INDEX platform_payments_paid_on ON platform_payments (paid_on DESC);
CREATE TRIGGER platform_payments_append_only BEFORE UPDATE OR DELETE ON platform_payments
  FOR EACH ROW EXECUTE FUNCTION reject_change();

-- Console access to tenant tables is a separate, narrow set of policies. The flag is set for one
-- transaction by the console's own code, after it has checked the caller is a platform admin
-- signed in with the second factor. Tables not listed here (the books, customers, documents and
-- everything else a business keeps) stay invisible to the console.
CREATE FUNCTION app_platform_admin() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.platform_admin', true), '') = 'on'
$$;

CREATE POLICY platform_admin_read ON businesses FOR SELECT USING (app_platform_admin());
CREATE POLICY platform_admin_update ON businesses FOR UPDATE USING (app_platform_admin()) WITH CHECK (app_platform_admin());
CREATE POLICY platform_admin_read ON business_members FOR SELECT USING (app_platform_admin());
CREATE POLICY platform_admin_insert ON business_members FOR INSERT WITH CHECK (app_platform_admin());
CREATE POLICY platform_admin_update ON business_members FOR UPDATE USING (app_platform_admin()) WITH CHECK (app_platform_admin());
CREATE POLICY platform_admin_read ON subscriptions FOR SELECT USING (app_platform_admin());
CREATE POLICY platform_admin_update ON subscriptions FOR UPDATE USING (app_platform_admin()) WITH CHECK (app_platform_admin());
CREATE POLICY platform_admin_read ON invitations FOR SELECT USING (app_platform_admin());
CREATE POLICY platform_admin_insert ON invitations FOR INSERT WITH CHECK (app_platform_admin());
CREATE POLICY platform_admin_insert ON audit_logs FOR INSERT WITH CHECK (app_platform_admin());

ALTER TABLE platform_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON platform_payments FOR SELECT USING (business_id = app_business_id());
CREATE POLICY platform_admin_all ON platform_payments USING (app_platform_admin()) WITH CHECK (app_platform_admin());

-- +goose Down
SELECT 'irreversible: restore from the backup taken before upgrading';
