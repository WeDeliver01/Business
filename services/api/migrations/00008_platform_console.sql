-- +goose Up
-- The platform console: the people who run the service (users.platform_admin, from 00007) see
-- every business and account, take support actions and record membership payments. They see
-- account and billing data, never a business's books, customers or documents.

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

-- Console access to tenant tables is a separate, narrow set of policies. The flag is set for one
-- transaction by the console's own code, after it has checked the caller is a platform admin
-- signed in with the second factor. Tables not listed here (the books, customers, documents and
-- everything else a business keeps) stay invisible to the console.
CREATE FUNCTION app_platform_admin() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.platform_admin', true), '') = 'on'
$$;

CREATE POLICY platform_admin_read ON businesses FOR SELECT USING (app_platform_admin());
CREATE POLICY platform_admin_read ON business_members FOR SELECT USING (app_platform_admin());
CREATE POLICY platform_admin_insert ON business_members FOR INSERT WITH CHECK (app_platform_admin());
CREATE POLICY platform_admin_update ON business_members FOR UPDATE USING (app_platform_admin()) WITH CHECK (app_platform_admin());
CREATE POLICY platform_admin_read ON invitations FOR SELECT USING (app_platform_admin());
CREATE POLICY platform_admin_insert ON invitations FOR INSERT WITH CHECK (app_platform_admin());
CREATE POLICY platform_admin_insert ON audit_logs FOR INSERT WITH CHECK (app_platform_admin());

-- +goose Down
DROP POLICY platform_admin_insert ON audit_logs;
DROP POLICY platform_admin_insert ON invitations;
DROP POLICY platform_admin_read ON invitations;
DROP POLICY platform_admin_update ON business_members;
DROP POLICY platform_admin_insert ON business_members;
DROP POLICY platform_admin_read ON business_members;
DROP POLICY platform_admin_read ON businesses;
DROP FUNCTION app_platform_admin();
ALTER TABLE sessions DROP COLUMN second_factor;
DROP TABLE platform_audit;
