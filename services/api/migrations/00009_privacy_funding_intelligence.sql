-- +goose Up
-- Privacy and consent records, the financial intelligence engine's configuration and snapshots,
-- and the foundation of the funding marketplace (ADRs 0016, 0017 and 0018).
--
-- Invariants enforced here, not only in Go:
--   * Legal documents are versioned. A published version's wording never changes; a new wording
--     is a new version. At most one version of each document is current.
--   * Permission records, funding status events and disclosure logs are append-only. A changed
--     decision is a new row, so the history is the evidence.
--   * An opportunity can only be published for a provider whose regulatory details are verified.
--   * A provider's data sharing needs a second administrator to approve it.
--   * The platform console can read funding interests and change only their status; the books stay
--     closed to it as before (ADR 0015).

-- ---------------------------------------------------------------------------------------------
-- Legal documents (global)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE legal_documents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_type  text NOT NULL CHECK (document_type IN ('terms','privacy_policy','data_processing_notice',
                   'financial_intelligence_disclosure','third_party_sharing_notice','funding_application_authorisation',
                   'data_retention_policy')),
  version        text NOT NULL CHECK (version ~ '^[0-9]+(\.[0-9]+){0,2}$'),
  title          text NOT NULL,
  summary        text NOT NULL DEFAULT '',          -- what changed, shown to people asked to acknowledge it
  content        text NOT NULL,                     -- Markdown; {{operator}}, {{privacy_email}} and {{site}} are filled in when served
  material       boolean NOT NULL DEFAULT false,    -- existing users must acknowledge this version
  legal_reviewed boolean NOT NULL DEFAULT false,    -- counsel has approved this wording
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','retired')),
  effective_at   timestamptz,
  published_at   timestamptz,
  published_by   uuid REFERENCES users(id),
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_type, version),
  CHECK (status = 'draft' OR published_at IS NOT NULL)
);
CREATE UNIQUE INDEX legal_documents_current ON legal_documents (document_type) WHERE status = 'published';
CREATE TRIGGER legal_documents_touch BEFORE UPDATE ON legal_documents FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- A published or retired version keeps its words for good: people accepted exactly that text.
-- +goose StatementBegin
CREATE FUNCTION legal_documents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'a published legal document cannot be deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' AND (NEW.content, NEW.title, NEW.summary, NEW.version, NEW.document_type, NEW.material)
       IS DISTINCT FROM (OLD.content, OLD.title, OLD.summary, OLD.version, OLD.document_type, OLD.material) THEN
    RAISE EXCEPTION 'a published legal document cannot be changed; publish a new version' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'retired' AND NEW.status <> 'retired' THEN
    RAISE EXCEPTION 'a retired legal document cannot be republished' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER legal_documents_guard BEFORE UPDATE OR DELETE ON legal_documents FOR EACH ROW EXECUTE FUNCTION legal_documents_guard();

-- Emails telling existing users about a material update, claimed by the job that sends them.
CREATE TABLE legal_document_notices (
  document_id  uuid NOT NULL REFERENCES legal_documents(id),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz,
  PRIMARY KEY (document_id, user_id)
);
CREATE INDEX legal_document_notices_unsent ON legal_document_notices (created_at) WHERE sent_at IS NULL;

-- ---------------------------------------------------------------------------------------------
-- Processing purposes and permission records
-- ---------------------------------------------------------------------------------------------

-- What information is processed for and on what lawful basis. The bases seeded here are
-- proposals for counsel to confirm (basis_note says so); the console edits them.
CREATE TABLE processing_purposes (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code              text NOT NULL UNIQUE CHECK (code ~ '^[a-z][a-z_]{2,40}$'),
  name              text NOT NULL,
  description       text NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('acknowledgement','processing')),
  lawful_basis      text NOT NULL CHECK (lawful_basis IN ('consent','contract','legal_obligation','legitimate_interest','acknowledgement')),
  scope             text NOT NULL CHECK (scope IN ('account','business')),
  -- optional: the person may decline or withdraw it and keep using the platform.
  optional          boolean NOT NULL DEFAULT false,
  -- The current version of this document must be acknowledged before processing for this purpose.
  requires_document text CHECK (requires_document IS NULL OR requires_document IN ('terms','privacy_policy','data_processing_notice',
                      'financial_intelligence_disclosure','third_party_sharing_notice','funding_application_authorisation','data_retention_policy')),
  basis_note        text NOT NULL DEFAULT '',
  sort_order        integer NOT NULL DEFAULT 0,
  active            boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'acknowledgement' OR (lawful_basis = 'acknowledgement' AND requires_document IS NOT NULL)),
  CHECK (lawful_basis <> 'consent' OR optional)
);
CREATE TRIGGER processing_purposes_touch BEFORE UPDATE ON processing_purposes FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Every decision a person makes, as it was made: granted, declined, withdrawn. Never updated.
-- The current state of a purpose is its latest record. Account purposes are per person
-- (business_id is null); business purposes are per business, decided by someone with
-- privacy.manage or funding.manage.
CREATE TABLE permission_records (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users(id),
  business_id       uuid REFERENCES businesses(id),
  purpose_id        uuid NOT NULL REFERENCES processing_purposes(id),
  document_id       uuid REFERENCES legal_documents(id),
  status            text NOT NULL CHECK (status IN ('granted','declined','withdrawn','expired','superseded')),
  collection_method text NOT NULL CHECK (collection_method IN ('registration','privacy_settings','policy_update',
                      'funding_form','sharing_authorisation','support','migration')),
  note              text,
  ip                text,
  user_agent        text,
  seq               bigserial NOT NULL,                 -- order of decisions, even within one transaction
  recorded_at       timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX permission_records_user ON permission_records (user_id, purpose_id, seq DESC) WHERE business_id IS NULL;
CREATE INDEX permission_records_business ON permission_records (business_id, purpose_id, seq DESC) WHERE business_id IS NOT NULL;
CREATE TRIGGER permission_records_append_only BEFORE UPDATE OR DELETE ON permission_records
  FOR EACH ROW EXECUTE FUNCTION reject_change();

ALTER TABLE permission_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE permission_records FORCE ROW LEVEL SECURITY;
CREATE POLICY own_or_business_read ON permission_records FOR SELECT
  USING ((business_id IS NULL AND user_id = app_user_id()) OR business_id = app_business_id() OR app_platform_admin());
CREATE POLICY own_insert ON permission_records FOR INSERT
  WITH CHECK (user_id = app_user_id() AND (business_id IS NULL OR business_id = app_business_id()));

-- ---------------------------------------------------------------------------------------------
-- Privacy requests (POPIA data subject requests) and security incidents
-- ---------------------------------------------------------------------------------------------

CREATE TABLE privacy_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference      text NOT NULL UNIQUE DEFAULT ('PR-' || upper(substr(md5(random()::text), 1, 8))),
  user_id        uuid NOT NULL REFERENCES users(id),
  business_id    uuid REFERENCES businesses(id),
  kind           text NOT NULL CHECK (kind IN ('access','correction','objection','deletion','withdrawal','complaint','other')),
  detail         text NOT NULL CHECK (length(detail) BETWEEN 10 AND 4000),
  status         text NOT NULL DEFAULT 'received' CHECK (status IN ('received','in_progress','completed','declined')),
  assigned_to    uuid REFERENCES users(id),
  action_taken   text,
  received_at    timestamptz NOT NULL DEFAULT now(),
  -- PAIA and POPIA give 30 days to respond to an access request; the same is used for all.
  due_at         timestamptz NOT NULL DEFAULT now() + interval '30 days',
  completed_at   timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((status IN ('completed','declined')) = (completed_at IS NOT NULL)),
  CHECK (status NOT IN ('completed','declined') OR action_taken IS NOT NULL)
);
CREATE INDEX privacy_requests_user ON privacy_requests (user_id, received_at DESC);
CREATE INDEX privacy_requests_open ON privacy_requests (due_at) WHERE status IN ('received','in_progress');
CREATE TRIGGER privacy_requests_touch BEFORE UPDATE ON privacy_requests FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
ALTER TABLE privacy_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE privacy_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY own_read ON privacy_requests FOR SELECT USING (user_id = app_user_id() OR app_platform_admin());
CREATE POLICY own_insert ON privacy_requests FOR INSERT
  WITH CHECK (user_id = app_user_id() AND (business_id IS NULL OR business_id = app_business_id()));
CREATE POLICY platform_admin_update ON privacy_requests FOR UPDATE USING (app_platform_admin()) WITH CHECK (app_platform_admin());

CREATE TABLE security_incidents (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference               text NOT NULL UNIQUE DEFAULT ('SI-' || upper(substr(md5(random()::text), 1, 8))),
  title                   text NOT NULL,
  description             text NOT NULL,
  severity                text NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  status                  text NOT NULL DEFAULT 'open' CHECK (status IN ('open','contained','resolved','closed')),
  personal_information    boolean NOT NULL DEFAULT false,  -- personal information may have been accessed or acquired
  affected_businesses     integer NOT NULL DEFAULT 0 CHECK (affected_businesses >= 0),
  detected_at             timestamptz NOT NULL,
  contained_at            timestamptz,
  resolved_at             timestamptz,
  regulator_notified_at   timestamptz,                     -- Information Regulator (POPIA section 22)
  subjects_notified_at    timestamptz,
  actions                 text NOT NULL DEFAULT '',
  created_by              uuid NOT NULL REFERENCES users(id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER security_incidents_touch BEFORE UPDATE ON security_incidents FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
ALTER TABLE security_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_incidents FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_admin_all ON security_incidents USING (app_platform_admin()) WITH CHECK (app_platform_admin());

-- How long each kind of record is kept and on what basis. Reference data for the retention
-- policy and deletion reviews; deletion itself stays a reviewed, manual decision.
CREATE TABLE retention_rules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category        text NOT NULL UNIQUE,
  retention       text NOT NULL,
  basis           text NOT NULL,
  end_of_period   text NOT NULL,
  sort_order      integer NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER retention_rules_touch BEFORE UPDATE ON retention_rules FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------------------------
-- Financial intelligence
-- ---------------------------------------------------------------------------------------------

-- The health score's weights and bands are configuration, versioned. Each assessment records the
-- version it used, so an old score can be reproduced.
CREATE TABLE health_score_models (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version       integer NOT NULL UNIQUE CHECK (version > 0),
  weights       jsonb NOT NULL,
  bands         jsonb NOT NULL,
  min_coverage  integer NOT NULL DEFAULT 60 CHECK (min_coverage BETWEEN 1 AND 100),
  notes         text NOT NULL DEFAULT '',
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','retired')),
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  activated_by  uuid REFERENCES users(id),
  activated_at  timestamptz
);
CREATE UNIQUE INDEX health_score_models_active ON health_score_models (status) WHERE status = 'active';
-- +goose StatementBegin
CREATE FUNCTION health_score_models_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'a model that has been used cannot be deleted' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' AND (NEW.weights, NEW.bands, NEW.min_coverage, NEW.version) IS DISTINCT FROM (OLD.weights, OLD.bands, OLD.min_coverage, OLD.version) THEN
    RAISE EXCEPTION 'an activated model cannot be changed; create a new version' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER health_score_models_guard BEFORE UPDATE OR DELETE ON health_score_models FOR EACH ROW EXECUTE FUNCTION health_score_models_guard();

CREATE TABLE financial_health_assessments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id          uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  as_of                date NOT NULL,
  model_version        integer NOT NULL REFERENCES health_score_models(version),
  calculation_version  text NOT NULL,
  score                integer CHECK (score BETWEEN 0 AND 100),
  classification       text NOT NULL,
  result               jsonb NOT NULL,
  recorded_by          uuid NOT NULL REFERENCES users(id),
  recorded_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX financial_health_assessments_idx ON financial_health_assessments (business_id, recorded_at DESC);

-- ---------------------------------------------------------------------------------------------
-- Funding marketplace (global reference data)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE funding_providers (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                  text NOT NULL,
  provider_type         text NOT NULL CHECK (provider_type IN ('commercial_bank','registered_credit_provider',
                          'development_finance_institution','asset_finance','invoice_finance','other_financial_services_provider')),
  registration_number   text,
  regulatory_status     text,   -- e.g. NCR registration or FSP licence, as verified
  regulatory_reference  text,
  website               text,
  contact               jsonb NOT NULL DEFAULT '{}',
  integration_status    text NOT NULL DEFAULT 'none' CHECK (integration_status IN ('none','document_sharing','api','embedded')),
  verification_status   text NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified','verified','suspended')),
  verified_by           uuid REFERENCES users(id),
  verified_at           timestamptz,
  -- Sharing customer information with a provider needs one administrator to ask and another to approve.
  sharing_status        text NOT NULL DEFAULT 'disabled' CHECK (sharing_status IN ('disabled','pending_approval','approved')),
  sharing_requested_by  uuid REFERENCES users(id),
  sharing_requested_at  timestamptz,
  sharing_approved_by   uuid REFERENCES users(id),
  sharing_approved_at   timestamptz,
  active                boolean NOT NULL DEFAULT true,
  notes                 text NOT NULL DEFAULT '',
  created_by            uuid REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (verification_status <> 'verified' OR (regulatory_status IS NOT NULL AND regulatory_reference IS NOT NULL AND verified_by IS NOT NULL)),
  CHECK (sharing_status <> 'approved' OR (verification_status = 'verified' AND sharing_approved_by IS NOT NULL
                                          AND sharing_requested_by IS NOT NULL AND sharing_approved_by <> sharing_requested_by)),
  CHECK (sharing_status <> 'pending_approval' OR sharing_requested_by IS NOT NULL)
);
CREATE TRIGGER funding_providers_touch BEFORE UPDATE ON funding_providers FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE funding_opportunities (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id          uuid REFERENCES funding_providers(id),
  title                text NOT NULL,
  description          text NOT NULL,
  funding_type         text NOT NULL CHECK (funding_type IN ('business_loan','asset_finance','invoice_finance','purchase_order_finance','equity_investment','other')),
  min_amount_cents     bigint CHECK (min_amount_cents IS NULL OR min_amount_cents > 0),
  max_amount_cents     bigint CHECK (max_amount_cents IS NULL OR max_amount_cents > 0),
  eligibility          jsonb NOT NULL DEFAULT '[]',
  interest_rate_info   text NOT NULL DEFAULT '',
  fees_info            text NOT NULL DEFAULT '',
  repayment_info       text NOT NULL DEFAULT '',
  application_url      text,
  application_method   text NOT NULL DEFAULT 'external_link' CHECK (application_method IN ('external_link','document_sharing','api','embedded')),
  start_date           date,
  end_date             date,
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','coming_soon','awaiting_verification','published','expired','withdrawn')),
  created_by           uuid REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (max_amount_cents IS NULL OR min_amount_cents IS NULL OR max_amount_cents >= min_amount_cents),
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);
CREATE INDEX funding_opportunities_status ON funding_opportunities (status);
CREATE TRIGGER funding_opportunities_touch BEFORE UPDATE ON funding_opportunities FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- No unverified opportunity is published as an available financial product.
-- +goose StatementBegin
CREATE FUNCTION funding_opportunities_publish_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'published' AND NOT EXISTS (
       SELECT 1 FROM funding_providers p WHERE p.id = NEW.provider_id AND p.verification_status = 'verified' AND p.active) THEN
    RAISE EXCEPTION 'only an opportunity from an active, verified provider can be published' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'funding_opportunities_verified_provider';
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER funding_opportunities_publish_guard BEFORE INSERT OR UPDATE ON funding_opportunities
  FOR EACH ROW EXECUTE FUNCTION funding_opportunities_publish_guard();

-- A provider losing its verification takes its published opportunities down with it.
-- +goose StatementBegin
CREATE FUNCTION funding_providers_unpublish() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.verification_status <> 'verified' OR NOT NEW.active) AND (OLD.verification_status = 'verified' AND OLD.active) THEN
    UPDATE funding_opportunities SET status = 'awaiting_verification' WHERE provider_id = NEW.id AND status = 'published';
    NEW.sharing_status = 'disabled';
    NEW.sharing_approved_by = NULL;
    NEW.sharing_approved_at = NULL;
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER funding_providers_unpublish BEFORE UPDATE ON funding_providers FOR EACH ROW EXECUTE FUNCTION funding_providers_unpublish();

-- ---------------------------------------------------------------------------------------------
-- Funding interest (tenant)
-- ---------------------------------------------------------------------------------------------

-- An expression of interest is not an application. It is never sent to a funder.
CREATE TABLE funding_interests (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id             uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  reference               text NOT NULL DEFAULT ('FI-' || upper(substr(md5(random()::text), 1, 8))),
  submitted_by            uuid NOT NULL REFERENCES users(id),
  requested_amount_cents  bigint NOT NULL CHECK (requested_amount_cents > 0),
  funding_type            text NOT NULL CHECK (funding_type IN ('business_loan','asset_finance','invoice_finance','purchase_order_finance','equity_investment','not_sure')),
  funding_purpose         text NOT NULL CHECK (funding_purpose IN ('working_capital','equipment','inventory','expansion','operational_expenses','property','invoice_financing','other')),
  desired_timeframe       text NOT NULL CHECK (desired_timeframe IN ('within_1_month','1_to_3_months','3_to_6_months','6_to_12_months','exploring')),
  preferred_term_months   integer CHECK (preferred_term_months IS NULL OR preferred_term_months BETWEEN 1 AND 360),
  additional_information  text,
  industry                text,
  contact_name            text NOT NULL,
  contact_email           text NOT NULL,
  contact_phone           text,
  status                  text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','under_review','awaiting_information',
                            'opportunity_identified','application_available','application_submitted','closed','withdrawn')),
  -- With the business's consent (purpose funding_review), a financial summary the funding team may read.
  review_permission       boolean NOT NULL DEFAULT false,
  health_snapshot         jsonb,
  snapshot_at             timestamptz,
  withdrawn_at            timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (reference),
  CHECK (review_permission OR health_snapshot IS NULL),
  CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL))
);
-- One open expression of interest per business; a second is an update to the first.
CREATE UNIQUE INDEX funding_interests_one_open ON funding_interests (business_id) WHERE status NOT IN ('closed','withdrawn');
CREATE INDEX funding_interests_status ON funding_interests (status, created_at DESC);
CREATE TRIGGER funding_interests_touch BEFORE UPDATE ON funding_interests FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- The console may change the status of an interest and nothing else about it.
-- +goose StatementBegin
CREATE FUNCTION funding_interests_console_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF app_platform_admin() AND app_business_id() IS DISTINCT FROM NEW.business_id THEN
    IF (to_jsonb(NEW) - 'status' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'updated_at') THEN
      RAISE EXCEPTION 'the platform console can only change the status of a funding interest' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.status = 'withdrawn' OR NEW.status = 'withdrawn' THEN
      RAISE EXCEPTION 'only the business can withdraw its funding interest' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER funding_interests_console_guard BEFORE UPDATE ON funding_interests FOR EACH ROW EXECUTE FUNCTION funding_interests_console_guard();

-- Status history, with any message to the business. Append-only.
CREATE TABLE funding_interest_events (
  id              bigserial PRIMARY KEY,
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  interest_id     uuid NOT NULL,
  status          text NOT NULL,
  note            text,
  actor_user_id   uuid REFERENCES users(id),
  actor_kind      text NOT NULL CHECK (actor_kind IN ('business','platform')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, interest_id) REFERENCES funding_interests(business_id, id) ON DELETE CASCADE
);
CREATE INDEX funding_interest_events_idx ON funding_interest_events (interest_id, created_at);
CREATE TRIGGER funding_interest_events_append_only BEFORE UPDATE ON funding_interest_events
  FOR EACH ROW EXECUTE FUNCTION reject_change();

-- ---------------------------------------------------------------------------------------------
-- Data sharing authorisations and disclosure logs (tenant)
-- ---------------------------------------------------------------------------------------------

-- A business's specific authorisation to share named categories of its information with one
-- recipient for one purpose, until a date. Everything else about sharing is checked against it
-- at the moment of transfer.
CREATE TABLE data_sharing_authorisations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id           uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  authorised_by         uuid NOT NULL REFERENCES users(id),
  recipient_id          uuid NOT NULL REFERENCES funding_providers(id),
  funding_interest_id   uuid,
  opportunity_id        uuid REFERENCES funding_opportunities(id),
  data_categories       text[] NOT NULL CHECK (cardinality(data_categories) > 0 AND data_categories <@ ARRAY[
                          'business_profile','financial_statements','cash_flow','receivables_payables',
                          'financial_health','funding_readiness','bank_reconciliation_status']::text[]),
  purpose               text NOT NULL CHECK (purpose IN ('funding_assessment')),
  notice_document_id    uuid NOT NULL REFERENCES legal_documents(id),
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active','withdrawn')),
  authorised_at         timestamptz NOT NULL DEFAULT now(),
  expires_at            timestamptz NOT NULL,
  withdrawn_at          timestamptz,
  withdrawn_by          uuid REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, funding_interest_id) REFERENCES funding_interests(business_id, id),
  CHECK (expires_at > authorised_at AND expires_at <= authorised_at + interval '90 days'),
  CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL))
);
CREATE INDEX data_sharing_authorisations_idx ON data_sharing_authorisations (business_id, authorised_at DESC);

-- Only the status may change after authorisation, and only from active to withdrawn.
-- +goose StatementBegin
CREATE FUNCTION data_sharing_authorisations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'data sharing authorisations are kept as evidence' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'active' OR NEW.status <> 'withdrawn'
     OR (to_jsonb(NEW) - 'status' - 'withdrawn_at' - 'withdrawn_by') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'withdrawn_at' - 'withdrawn_by') THEN
    RAISE EXCEPTION 'an authorisation can only be withdrawn' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER data_sharing_authorisations_guard BEFORE UPDATE OR DELETE ON data_sharing_authorisations
  FOR EACH ROW EXECUTE FUNCTION data_sharing_authorisations_guard();

-- Every transfer attempt and its outcome. The package itself is not stored here, only its hash,
-- so the log proves what was sent without becoming another copy of the business's finances.
CREATE TABLE data_disclosure_logs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  authorisation_id    uuid,
  recipient_id        uuid REFERENCES funding_providers(id),
  data_categories     text[] NOT NULL,
  transfer_method     text NOT NULL CHECK (transfer_method IN ('document','api','embedded')),
  transfer_reference  text,
  schema_version      text,
  package_sha256      text,
  outcome             text NOT NULL CHECK (outcome IN ('succeeded','failed','rejected')),
  reason              text,
  disclosed_by        uuid REFERENCES users(id),
  disclosed_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, authorisation_id) REFERENCES data_sharing_authorisations(business_id, id),
  CHECK (outcome = 'succeeded' OR reason IS NOT NULL)
);
CREATE INDEX data_disclosure_logs_idx ON data_disclosure_logs (business_id, disclosed_at DESC);
CREATE TRIGGER data_disclosure_logs_append_only BEFORE UPDATE OR DELETE ON data_disclosure_logs
  FOR EACH ROW EXECUTE FUNCTION reject_change();

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['financial_health_assessments','funding_interests','funding_interest_events',
                           'data_sharing_authorisations','data_disclosure_logs']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (business_id = app_business_id()) WITH CHECK (business_id = app_business_id())', t);
  END LOOP;
END $$;
-- +goose StatementEnd

-- The console's funding desk and the Information Officer's oversight. No policy here opens a
-- financial health assessment, the books or any other tenant table.
CREATE POLICY platform_admin_read ON funding_interests FOR SELECT USING (app_platform_admin());
CREATE POLICY platform_admin_update ON funding_interests FOR UPDATE USING (app_platform_admin()) WITH CHECK (app_platform_admin());
CREATE POLICY platform_admin_read ON funding_interest_events FOR SELECT USING (app_platform_admin());
CREATE POLICY platform_admin_insert ON funding_interest_events FOR INSERT WITH CHECK (app_platform_admin() AND actor_kind = 'platform');
CREATE POLICY platform_admin_read ON data_sharing_authorisations FOR SELECT USING (app_platform_admin());
CREATE POLICY platform_admin_read ON data_disclosure_logs FOR SELECT USING (app_platform_admin());
-- The funding desk tells the person who registered an interest that its status changed. It
-- writes that one kind of notification and reads no other.
CREATE POLICY platform_admin_insert ON notifications FOR INSERT WITH CHECK (app_platform_admin() AND kind = 'funding.status');

-- ---------------------------------------------------------------------------------------------
-- Permissions for the new areas, granted to existing businesses as a new business gets them
-- ---------------------------------------------------------------------------------------------

ALTER TABLE businesses NO FORCE ROW LEVEL SECURITY;
ALTER TABLE role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO role_permissions (business_id, role, permission)
SELECT b.id, g.role, g.permission
FROM businesses b
CROSS JOIN (VALUES
  ('administrator','intelligence.view'),('administrator','intelligence.manage'),('administrator','funding.view'),
  ('administrator','funding.manage'),('administrator','privacy.manage'),
  ('finance_manager','intelligence.view'),('finance_manager','intelligence.manage'),('finance_manager','funding.view'),
  ('accountant','intelligence.view'),('accountant','intelligence.manage'),
  ('viewer','intelligence.view'),('viewer','funding.view')
) AS g(role, permission)
ON CONFLICT DO NOTHING;
ALTER TABLE businesses FORCE ROW LEVEL SECURITY;
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------------------------
-- Seed data
-- ---------------------------------------------------------------------------------------------

INSERT INTO health_score_models (version, weights, bands, min_coverage, notes, status, activated_at) VALUES (1,
  '{"revenue_consistency":20,"cash_flow_stability":25,"profitability":20,"debt_exposure":15,"receivables":10,"record_completeness":10}',
  '[{"min":80,"key":"strong","label":"Strong financial indicators"},{"min":65,"key":"positive","label":"Generally positive indicators"},
    {"min":45,"key":"attention","label":"Requires attention"},{"min":25,"key":"pressure","label":"Financial pressure indicators"},
    {"min":0,"key":"concern","label":"Significant financial concerns"}]',
  60, 'Starting hypothesis from the product specification. Not a validated credit-risk model.', 'active', now());

INSERT INTO processing_purposes (code, name, description, kind, lawful_basis, scope, optional, requires_document, basis_note, sort_order) VALUES
 ('terms_acceptance', 'Terms and Conditions', 'You accepted the terms that govern your use of Mind your Business.',
  'acknowledgement', 'acknowledgement', 'account', false, 'terms', '', 10),
 ('privacy_notice', 'Privacy Policy', 'You were told what information we collect, why, who sees it and how long we keep it.',
  'acknowledgement', 'acknowledgement', 'account', false, 'privacy_policy', '', 20),
 ('future_services_disclosure', 'Financial intelligence and funding services', 'You were told that we intend to offer financial assessments and optional funding opportunities through participating financial institutions, and that nothing is shared with them without your specific authorisation.',
  'acknowledgement', 'acknowledgement', 'account', false, 'financial_intelligence_disclosure', '', 30),
 ('platform_processing', 'Running the platform', 'Storing and processing your account and business records to provide bookkeeping, management, reporting, security and support.',
  'processing', 'contract', 'account', false, NULL, 'Proposed basis: necessary to perform the contract (POPIA section 11(1)(b)). To be confirmed by counsel.', 40),
 ('financial_analytics', 'Financial reports and analysis for you', 'Calculating reports, forecasts, readiness checks and the financial health assessment from your own records, for you and the people you invite.',
  'processing', 'contract', 'business', false, NULL, 'Proposed basis: part of the service the business signs up for (section 11(1)(b)). To be confirmed by counsel.', 50),
 ('aggregated_insights', 'De-identified statistics', 'Combining figures from many businesses, with names and identifiers removed and groups too small to identify anyone suppressed, to improve the product and describe the market.',
  'processing', 'legitimate_interest', 'account', true, NULL, 'Proposed basis: legitimate interest (section 11(1)(f)); you may object. Not used yet. To be confirmed by counsel.', 60),
 ('marketing', 'Product updates by email', 'Emails about new financial intelligence features and funding opportunities. Account and security emails are sent regardless.',
  'processing', 'consent', 'account', true, NULL, 'Consent, as required for electronic direct marketing (section 69).', 70),
 ('funding_updates', 'Funding opportunity updates', 'Emails when funding opportunities that match your registered interest become available.',
  'processing', 'consent', 'account', true, NULL, 'Consent (section 69).', 80),
 ('funding_interest', 'Funding interest on file', 'Keeping your expression of funding interest (amount, purpose, timeframe and contact person) so our funding team can follow up.',
  'processing', 'consent', 'business', true, 'financial_intelligence_disclosure', 'Consent (section 11(1)(a)). To be confirmed by counsel.', 90),
 ('funding_review', 'Funding team review of your financial summary', 'Letting the Mind your Business funding team read a financial health summary taken when you allowed it, to identify suitable opportunities. Never shared outside Mind your Business.',
  'processing', 'consent', 'business', true, 'financial_intelligence_disclosure', 'Consent (section 11(1)(a)). To be confirmed by counsel.', 100),
 ('third_party_disclosure', 'Sharing with a named funder', 'Sharing the categories of information you choose with one named financial institution, for one funding assessment, until a date you can see. Each authorisation is separate.',
  'processing', 'consent', 'business', true, 'funding_application_authorisation', 'Specific consent per authorisation (section 11(1)(a)). National Credit Act and FAIS implications to be assessed before release.', 110);

INSERT INTO retention_rules (category, retention, basis, end_of_period, sort_order) VALUES
 ('Accounting records, invoices, bills and journals', 'At least 5 years after the end of the financial year they relate to; 7 years recommended', 'Companies Act 71 of 2008 section 24; Tax Administration Act 28 of 2011 section 29', 'Deleted or de-identified on a reviewed request once the business has closed its account', 10),
 ('Bank statement lines and reconciliation records', 'As accounting records', 'As accounting records', 'As accounting records', 20),
 ('Employee and leave records held by a business', 'As decided by the business, at least 3 years for basic conditions of employment records', 'Basic Conditions of Employment Act section 31', 'Deleted on the business''s instruction', 30),
 ('Account details (name, email, sign-in history)', 'While the account is open, then 12 months', 'Contract; security', 'Deleted, keeping only what other retention rules require', 40),
 ('Permission records, legal acceptances and disclosure logs', '5 years after the last related activity', 'Evidence of lawful processing (POPIA section 8 accountability)', 'Deleted', 50),
 ('Funding interests and sharing authorisations', 'While open, then 3 years', 'Consent; evidence', 'Deleted or de-identified', 60),
 ('Audit logs and security events', '5 years', 'Security safeguards (POPIA section 19)', 'Deleted', 70),
 ('Uploaded documents', 'As the record they support', 'As the record they support', 'Deleted with that record', 80),
 ('Backups', '35 days, rolling', 'Security and recovery', 'Overwritten', 90);

-- The first published versions. Their wording is a starting draft for counsel to review; each
-- carries legal_reviewed = false until a reviewed version is published from the console.
-- +goose StatementBegin
INSERT INTO legal_documents (document_type, version, title, summary, content, material, status, effective_at, published_at) VALUES
('terms', '1.0', 'Terms and Conditions', 'First published version.', $doc$
These terms govern your use of Mind your Business, a business management and accounting platform operated by {{operator}} at {{site}}.

## The service
Mind your Business helps you keep your business's books, invoices, banking, purchasing, people and operations in one place, and produces reports and assessments from those records. Reports and assessments are calculated from what you and your team record. They are information for you, not financial, tax or legal advice, and not a credit decision.

## Your account and your business
You are responsible for the people you invite and the roles you give them, and for keeping your sign-in details safe. Turn on two-step sign-in for anyone with access to financial records. You confirm that you are authorised to act for the business you register.

## Your information
Your business records belong to your business. We process them to provide the service, as our Privacy Policy explains. We do not share them with banks, lenders or other third parties unless you give a specific authorisation for a named recipient and purpose, or the law requires us to.

## Funding opportunities
Registering an interest in funding is not an application, a credit assessment or a promise of funding. Any funder makes its own decisions on its own terms. We do not guarantee that a business will qualify for funding.

## Membership and payment
Membership is billed as shown on the billing page. If no owner of a business has an active membership, the business becomes read-only: nothing is deleted and everything can still be viewed and exported.

## Availability and liability
We work to keep the service available and your records safe, and we keep backups. To the extent the law allows, we are not liable for indirect or consequential loss, or for decisions made on the strength of figures that depend on what was recorded.

## Changes
When we change these terms in a way that matters, we tell you before the change takes effect and ask you to accept the new version. Earlier versions stay available to you.

## Contact
Questions about these terms: {{privacy_email}}.
$doc$, true, 'published', now(), now()),
('privacy_policy', '1.0', 'Privacy Policy', 'First published version.', $doc$
This policy explains how {{operator}} ("we") collects, uses, shares and protects information when you use Mind your Business, under the Protection of Personal Information Act 4 of 2013 (POPIA).

## Who is responsible
For your account, we are the responsible party. For records a business keeps about its own customers, suppliers and employees, the business is the responsible party and we process those records on its behalf as its operator. Our Information Officer can be reached at {{privacy_email}}.

## What we collect and why
**Business information**: registered name, registration number, trading address, industry, ownership and authorised representatives, contact details. To set up and run your business's workspace and to show the right figures on reports.

**Financial information**: revenue, invoices, expenses, purchases, bank transactions you import, receivables, payables, cash flow, profit and loss, balance sheet, payroll entries, forecasts, tax records and liabilities. To keep your books and produce the reports, forecasts and assessments you ask for.

**Operational information**: customers, suppliers, employees, inventory, sales, transactions and payment patterns. To run the management features of the platform.

**Technical information**: IP addresses, sign-in history, device and browser details, audit logs and security events. To keep accounts secure, investigate problems and show you who changed what.

## Financial intelligence and funding services
We intend to offer business financial health assessments, performance analytics, funding-readiness assessments, funding opportunity discovery, connections with banks and registered credit providers, integrations with financial institutions, secure sharing of reports you authorise, and statistics built from de-identified, aggregated information. Our Financial Intelligence Disclosure describes these.

Signing up does not authorise us to share your business's information with any bank or funder. Sharing for a funding application needs your separate, specific authorisation naming the recipient, the information and the purpose, which you can withdraw. When we introduce a new purpose, we assess whether it is compatible with why the information was collected and, where needed, ask you first.

## We do not sell your records
We do not sell identifiable customer financial records. We may have commercial relationships with financial institutions; where you choose to pursue funding, information you authorise may be shared with the recipient you name. De-identified, aggregated information may be used for statistics and product development, with safeguards against re-identification, and you may object.

## Who sees your information
People you invite to your business, according to the roles you give them. Our staff only for support, security and legal reasons, with access limited and logged; our platform administrators cannot open a business's books. Service providers who host our systems and send our emails, under written agreements. Authorities, where the law requires it.

## People in your records
Your records may include information about employees, customers, directors and suppliers. The business is responsible for having a lawful basis to keep it; agreeing to our terms does not consent on their behalf.

## Security
Encrypted connections, encrypted storage for secrets, row-level separation between businesses enforced by the database, two-step sign-in, and an audit log of changes. If a security compromise affects your information, we will tell you and the Information Regulator as POPIA requires.

## How long we keep information
As set out in our Data Retention and Deletion Policy. Withdrawing a permission stops the processing that relied on it; it does not delete records the law requires us or your business to keep.

## Transfers outside South Africa
If any service provider processes information outside South Africa, we do so only where POPIA section 72 allows it.

## Your rights
You may ask what information we hold, ask us to correct or delete it, object to processing based on legitimate interest, withdraw consent, and complain to the Information Regulator. Use Settings, Privacy and data permissions, or write to {{privacy_email}}. We respond within 30 days.
$doc$, true, 'published', now(), now()),
('data_processing_notice', '1.0', 'Data Processing Notice', 'First published version.', $doc$
This notice lists each purpose for which information is processed in Mind your Business and its lawful basis. Settings, Privacy and data permissions shows the same list with your current choices.

- **Running the platform**: contract. Without it we cannot provide the service.
- **Financial reports and analysis for you**: contract. Calculated from your own records for you and the people you invite.
- **De-identified statistics**: legitimate interest. You may object.
- **Product updates by email**: consent. Optional; account and security emails are sent regardless.
- **Funding opportunity updates**: consent. Optional.
- **Funding interest on file**: consent, given when you register an interest.
- **Funding team review of your financial summary**: consent. Optional.
- **Sharing with a named funder**: specific consent per authorisation.

As operator for your business, we process records about your customers, suppliers and employees only on your instructions, keep them confidential, secure them as POPIA section 19 requires, and tell you of any compromise.

Questions: {{privacy_email}}.
$doc$, false, 'published', now(), now()),
('financial_intelligence_disclosure', '1.0', 'Financial Intelligence and Funding Disclosure', 'First published version.', $doc$
Mind your Business is developing financial intelligence and funding services. This disclosure says what they are and what they are not.

## Financial intelligence
From the records your business keeps in the platform we calculate financial metrics, a financial health assessment and a funding-readiness assessment. Each figure shows its period, where it comes from, how complete the records are, how it is calculated and whether it is supported by bank records. Manually entered information is never described as verified.

The health assessment uses weights that are a starting hypothesis, not a validated credit-risk model. It is not a credit score, not a lender's risk category and not a decision about credit.

## Funding opportunities
We intend to connect businesses with banks, registered credit providers and other authorised funders. Until those arrangements are in place, you can register an interest so we can tell you when opportunities become available. Registering interest does not constitute a funding application, credit assessment or guarantee of funding, and your interest is not sent to any funder.

## Your control
Nothing is shared with a funder unless you authorise it specifically: which funder, which information, for which purpose and until when. You can withdraw an authorisation before it is used. Every disclosure is recorded and shown to you.

## Regulation
Some of these services may be regulated under the National Credit Act or the Financial Advisory and Intermediary Services Act. We will not offer a regulated service until we hold any licence or registration it needs. Your consent does not replace a licence.
$doc$, true, 'published', now(), now()),
('third_party_sharing_notice', '1.0', 'Third-Party Data Sharing Notice', 'First published version.', $doc$
This notice explains how information may be disclosed to banks and other financial institutions.

- We disclose a business's information to a financial institution only under an authorisation given in Mind your Business by someone with authority over that business.
- An authorisation names one recipient, the categories of information, the purpose (a funding assessment) and an expiry date no more than 90 days away.
- Before any transfer we check, at that moment, that the authorisation is still active, that the recipient is verified and approved, and that only the authorised categories are included. If any check fails, nothing is sent.
- Every attempt and its outcome is logged and shown under Settings, Privacy and data permissions.
- Recipients receive figures as calculated, with their data quality and verification status. Missing figures are sent as missing, never as zero.
- Once a recipient has received information, its own privacy obligations apply to it; withdrawing an authorisation stops further sharing but cannot recall what was already received.
$doc$, false, 'published', now(), now()),
('funding_application_authorisation', '1.0', 'Funding Application Authorisation', 'First published version.', $doc$
By giving this authorisation, you confirm that you are authorised to act for the business and you instruct {{operator}} to share the information categories you selected with the recipient you selected, for that recipient to assess the business for funding, until the expiry date shown.

You understand that:
- the recipient makes its own decision on its own terms, and the business may not qualify;
- the figures are calculated from the business's records as they stand, with their completeness and verification status;
- you may withdraw this authorisation at any time before the information is sent;
- information already sent cannot be recalled, and the recipient is responsible for it under its own privacy obligations.
$doc$, false, 'published', now(), now()),
('data_retention_policy', '1.0', 'Data Retention and Deletion Policy', 'First published version.', $doc$
We keep information only as long as needed for the purpose it was collected for, or as the law requires. The current retention schedule is shown in Settings, Privacy and data permissions.

## Withdrawal, restriction, retention and deletion
- **Withdrawing a permission** stops the processing that relied on it from that moment.
- **Restriction** pauses processing while a correction or objection is considered.
- **Retention** keeps records the law requires a business, or us, to keep, such as accounting records.
- **Deletion or de-identification** happens when no purpose or legal duty remains.

A deletion request is reviewed against statutory retention duties and any legal hold before anything is deleted. We tell you what was deleted, what was kept and why.

Requests: {{privacy_email}}.
$doc$, false, 'published', now(), now());
-- +goose StatementEnd

-- Existing accounts accepted no versioned terms; they are asked to acknowledge these on their
-- next visit (the web app shows the update), and nothing consent-based runs for them until then.

-- +goose Down
DROP POLICY platform_admin_insert ON notifications;
DROP TABLE data_disclosure_logs;
DROP TABLE data_sharing_authorisations;
DROP FUNCTION data_sharing_authorisations_guard();
DROP TABLE funding_interest_events;
DROP TABLE funding_interests;
DROP FUNCTION funding_interests_console_guard();
DROP TABLE funding_opportunities;
DROP FUNCTION funding_opportunities_publish_guard();
DROP TABLE funding_providers;
DROP FUNCTION funding_providers_unpublish();
DROP TABLE financial_health_assessments;
DROP TABLE health_score_models;
DROP FUNCTION health_score_models_guard();
DROP TABLE retention_rules;
DROP TABLE security_incidents;
DROP TABLE privacy_requests;
DROP TABLE permission_records;
DROP TABLE processing_purposes;
DROP TABLE legal_document_notices;
DROP TABLE legal_documents;
DROP FUNCTION legal_documents_guard();
ALTER TABLE role_permissions NO FORCE ROW LEVEL SECURITY;
DELETE FROM role_permissions WHERE permission IN ('intelligence.view','intelligence.manage','funding.view','funding.manage','privacy.manage');
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;
