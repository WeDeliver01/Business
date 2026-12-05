-- +goose Up
-- Iteration Cycle 1: the business management pillar. CRM, work, people, workflows, the
-- operational asset register, stock quantities and shared record features (comments,
-- document links). Accounting tables are not changed: operational records link to finance
-- records and post only through the existing finance services.

-- ---------------------------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------------------------
ALTER TABLE business_members DROP CONSTRAINT business_members_role_check;
ALTER TABLE business_members ADD CONSTRAINT business_members_role_check CHECK (role IN (
  'owner','administrator','manager','finance_manager','accountant','sales','operations','procurement_manager','employee','viewer'));

-- ---------------------------------------------------------------------------------------------
-- CRM
-- ---------------------------------------------------------------------------------------------
CREATE TABLE pipeline_stages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  position     integer NOT NULL,
  outcome      text NOT NULL DEFAULT 'open' CHECK (outcome IN ('open','won','lost')),
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);
CREATE UNIQUE INDEX pipeline_stages_name ON pipeline_stages (business_id, lower(name)) WHERE is_active;

ALTER TABLE customers
  ADD COLUMN owner_user_id     uuid REFERENCES users(id),
  ADD COLUMN delivery_address  text,
  ADD COLUMN source            text,
  ADD COLUMN tags              text[] NOT NULL DEFAULT '{}',
  ADD COLUMN created_by        uuid REFERENCES users(id);
CREATE INDEX customers_email_norm ON customers (business_id, lower(trim(email))) WHERE email IS NOT NULL;
CREATE INDEX customers_phone_norm ON customers (business_id, regexp_replace(phone, '[^0-9]', '', 'g')) WHERE phone IS NOT NULL;

CREATE TABLE customer_contacts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL,
  customer_id  uuid NOT NULL,
  name         text NOT NULL CHECK (length(trim(name)) > 0),
  role         text,
  email        text,
  phone        text,
  is_primary   boolean NOT NULL DEFAULT false,
  notes        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX customer_contacts_primary ON customer_contacts (customer_id) WHERE is_primary;

CREATE TABLE leads (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id            uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  number                 text NOT NULL,
  contact_name           text NOT NULL CHECK (length(trim(contact_name)) > 0),
  company                text,
  email                  text,
  phone                  text,
  source                 text,
  interest               text,
  estimated_value_cents  bigint CHECK (estimated_value_cents >= 0),
  stage_id               uuid NOT NULL,
  owner_user_id          uuid REFERENCES users(id),
  next_action            text,
  next_action_date       date,
  notes                  text,
  lost_reason            text,
  customer_id            uuid,
  converted_at           timestamptz,
  converted_by           uuid REFERENCES users(id),
  closed_at              timestamptz,
  archived_at            timestamptz,
  created_by             uuid NOT NULL REFERENCES users(id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, number),
  FOREIGN KEY (business_id, stage_id) REFERENCES pipeline_stages(business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id),
  CHECK ((customer_id IS NULL) = (converted_at IS NULL))
);
CREATE TRIGGER leads_touch BEFORE UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE INDEX leads_stage ON leads (business_id, stage_id) WHERE archived_at IS NULL;
CREATE INDEX leads_email_norm ON leads (business_id, lower(trim(email))) WHERE email IS NOT NULL;

CREATE TABLE lead_stage_history (
  id             bigserial PRIMARY KEY,
  business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  lead_id        uuid NOT NULL,
  from_stage_id  uuid,
  to_stage_id    uuid NOT NULL,
  changed_by     uuid NOT NULL REFERENCES users(id),
  changed_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, lead_id) REFERENCES leads(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, from_stage_id) REFERENCES pipeline_stages(business_id, id),
  FOREIGN KEY (business_id, to_stage_id) REFERENCES pipeline_stages(business_id, id)
);
CREATE INDEX lead_stage_history_lead ON lead_stage_history (lead_id, changed_at);

-- Calls, meetings, emails and visits logged by hand against a lead or a customer.
CREATE TABLE interactions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('call','meeting','email','visit','message','note')),
  subject      text NOT NULL CHECK (length(trim(subject)) > 0),
  body         text,
  occurred_at  timestamptz NOT NULL,
  lead_id      uuid,
  customer_id  uuid,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, lead_id) REFERENCES leads(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id) ON DELETE CASCADE,
  CHECK (lead_id IS NOT NULL OR customer_id IS NOT NULL)
);
CREATE INDEX interactions_customer ON interactions (customer_id, occurred_at DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX interactions_lead ON interactions (lead_id, occurred_at DESC) WHERE lead_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- People
-- ---------------------------------------------------------------------------------------------
CREATE TABLE teams (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(trim(name)) > 0),
  description  text,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);
CREATE UNIQUE INDEX teams_name ON teams (business_id, lower(name)) WHERE is_active;

-- Employment records. Salary, tax and identity numbers are deliberately absent: they belong to
-- a payroll domain with tighter permissions.
CREATE TABLE employees (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id          uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id              uuid REFERENCES users(id),
  employee_number      text,
  full_name            text NOT NULL CHECK (length(trim(full_name)) > 0),
  email                text,
  phone                text,
  job_title            text,
  team_id              uuid,
  manager_id           uuid,
  employment_type      text NOT NULL DEFAULT 'full_time' CHECK (employment_type IN ('full_time','part_time','contract','temporary','intern')),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('onboarding','active','offboarding','former')),
  start_date           date,
  end_date             date,
  annual_leave_days    numeric(5,1) CHECK (annual_leave_days >= 0),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, user_id),
  UNIQUE (business_id, employee_number),
  FOREIGN KEY (business_id, team_id) REFERENCES teams(business_id, id),
  FOREIGN KEY (business_id, manager_id) REFERENCES employees(business_id, id),
  CHECK (manager_id IS NULL OR manager_id <> id),
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);
CREATE TRIGGER employees_touch BEFORE UPDATE ON employees FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE leave_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  employee_id    uuid NOT NULL,
  leave_type     text NOT NULL CHECK (leave_type IN ('annual','sick','family_responsibility','maternity','parental','study','unpaid','other')),
  start_date     date NOT NULL,
  end_date       date NOT NULL,
  days           numeric(5,1) NOT NULL CHECK (days > 0),
  reason         text,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  requested_by   uuid NOT NULL REFERENCES users(id),
  decided_by     uuid REFERENCES users(id),
  decided_at     timestamptz,
  decision_note  text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, employee_id) REFERENCES employees(business_id, id),
  CHECK (end_date >= start_date),
  CHECK ((status IN ('approved','rejected')) = (decided_at IS NOT NULL)),
  CHECK (status <> 'rejected' OR length(trim(coalesce(decision_note, ''))) > 0)
);
CREATE INDEX leave_requests_dates ON leave_requests (business_id, start_date, end_date) WHERE status IN ('pending','approved');

-- ---------------------------------------------------------------------------------------------
-- Work
-- ---------------------------------------------------------------------------------------------
ALTER TABLE projects DROP CONSTRAINT projects_status_check;
ALTER TABLE projects ADD CONSTRAINT projects_status_check CHECK (status IN ('planned','active','on_hold','completed','cancelled'));
ALTER TABLE projects
  ADD COLUMN description    text,
  ADD COLUMN owner_user_id  uuid REFERENCES users(id),
  ADD COLUMN updated_at     timestamptz NOT NULL DEFAULT now();
CREATE TRIGGER projects_touch BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE project_members (
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  project_id   uuid NOT NULL,
  user_id      uuid NOT NULL REFERENCES users(id),
  role         text NOT NULL DEFAULT 'member' CHECK (role IN ('lead','member')),
  added_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id),
  FOREIGN KEY (business_id, project_id) REFERENCES projects(business_id, id) ON DELETE CASCADE
);

CREATE TABLE milestones (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  project_id    uuid NOT NULL,
  name          text NOT NULL CHECK (length(trim(name)) > 0),
  due_date      date,
  completed_at  timestamptz,
  position      integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, project_id) REFERENCES projects(business_id, id) ON DELETE CASCADE
);

CREATE TABLE tasks (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  number            text NOT NULL,
  title             text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 300),
  description       text,
  status            text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','blocked','done','cancelled')),
  priority          text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  assignee_user_id  uuid REFERENCES users(id),
  start_date        date,
  due_date          date,
  completed_at      timestamptz,
  completed_by      uuid REFERENCES users(id),
  project_id        uuid,
  milestone_id      uuid,
  customer_id       uuid,
  lead_id           uuid,
  labels            text[] NOT NULL DEFAULT '{}',
  version           integer NOT NULL DEFAULT 1,
  created_by        uuid NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, number),
  FOREIGN KEY (business_id, project_id) REFERENCES projects(business_id, id),
  FOREIGN KEY (business_id, milestone_id) REFERENCES milestones(business_id, id) ON DELETE SET NULL (milestone_id),
  FOREIGN KEY (business_id, customer_id) REFERENCES customers(business_id, id),
  FOREIGN KEY (business_id, lead_id) REFERENCES leads(business_id, id),
  CHECK ((status = 'done') = (completed_at IS NOT NULL)),
  CHECK (due_date IS NULL OR start_date IS NULL OR due_date >= start_date)
);
CREATE TRIGGER tasks_touch BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE INDEX tasks_open_due ON tasks (business_id, due_date) WHERE status IN ('todo','in_progress','blocked');
CREATE INDEX tasks_assignee ON tasks (business_id, assignee_user_id) WHERE status IN ('todo','in_progress','blocked');
CREATE INDEX tasks_project ON tasks (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX tasks_customer ON tasks (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX tasks_lead ON tasks (lead_id) WHERE lead_id IS NOT NULL;

CREATE TABLE task_checklist_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  task_id      uuid NOT NULL,
  label        text NOT NULL CHECK (length(trim(label)) > 0),
  position     integer NOT NULL,
  done_at      timestamptz,
  done_by      uuid REFERENCES users(id),
  FOREIGN KEY (business_id, task_id) REFERENCES tasks(business_id, id) ON DELETE CASCADE
);
CREATE INDEX task_checklist_task ON task_checklist_items (task_id, position);

-- Discussion on any business record. entity_type names the record family; the API checks the
-- caller may see that record before reading or writing its comments.
CREATE TABLE comments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  entity_type  text NOT NULL CHECK (entity_type IN ('task','project','lead','customer','supplier','employee','asset','workflow_run')),
  entity_id    uuid NOT NULL,
  body         text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 5000),
  author_id    uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  edited_at    timestamptz
);
CREATE INDEX comments_entity ON comments (business_id, entity_type, entity_id, created_at);

-- ---------------------------------------------------------------------------------------------
-- Workflows and checklists
-- ---------------------------------------------------------------------------------------------
CREATE TABLE workflow_templates (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(trim(name)) > 0),
  description  text,
  category     text NOT NULL CHECK (category IN ('onboarding','offboarding','operations','quality','safety','administration','sales','other')),
  steps        jsonb NOT NULL CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) BETWEEN 1 AND 100),
  is_active    boolean NOT NULL DEFAULT true,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);
CREATE TRIGGER workflow_templates_touch BEFORE UPDATE ON workflow_templates FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE workflow_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  number        text NOT NULL,
  template_id   uuid,
  name          text NOT NULL,
  category      text NOT NULL,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','cancelled')),
  subject_type  text CHECK (subject_type IN ('employee','project','customer','asset')),
  subject_id    uuid,
  owner_user_id uuid REFERENCES users(id),
  due_date      date,
  started_by    uuid NOT NULL REFERENCES users(id),
  started_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz,
  UNIQUE (business_id, id),
  UNIQUE (business_id, number),
  FOREIGN KEY (business_id, template_id) REFERENCES workflow_templates(business_id, id),
  CHECK ((subject_type IS NULL) = (subject_id IS NULL)),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);
CREATE INDEX workflow_runs_subject ON workflow_runs (business_id, subject_type, subject_id);

CREATE TABLE workflow_run_steps (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  run_id            uuid NOT NULL,
  position          integer NOT NULL,
  title             text NOT NULL,
  description       text,
  assignee_user_id  uuid REFERENCES users(id),
  due_date          date,
  requires_evidence boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','skipped')),
  evidence          text,
  completed_by      uuid REFERENCES users(id),
  completed_at      timestamptz,
  UNIQUE (business_id, id),
  UNIQUE (run_id, position),
  FOREIGN KEY (business_id, run_id) REFERENCES workflow_runs(business_id, id) ON DELETE CASCADE,
  CHECK ((status = 'pending') = (completed_at IS NULL)),
  CHECK (status <> 'done' OR NOT requires_evidence OR length(trim(coalesce(evidence, ''))) > 0)
);
CREATE INDEX workflow_steps_assignee ON workflow_run_steps (business_id, assignee_user_id) WHERE status = 'pending';

-- ---------------------------------------------------------------------------------------------
-- Operational asset register. Fixed-asset accounting (cost, depreciation, journals) stays in
-- `assets`; a register entry links to its fixed-asset record when it was capitalised.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE asset_register (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  tag                text NOT NULL,
  name               text NOT NULL CHECK (length(trim(name)) > 0),
  category           text NOT NULL,
  serial_number      text,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('planned','active','in_maintenance','retired','disposed','written_off')),
  condition          text CHECK (condition IN ('new','good','fair','poor','broken')),
  location           text,
  custodian_id       uuid,
  supplier_id        uuid,
  purchase_date      date,
  purchase_value_cents bigint CHECK (purchase_value_cents >= 0),
  warranty_expires   date,
  maintenance_interval_days integer CHECK (maintenance_interval_days > 0),
  next_maintenance_date date,
  fixed_asset_id     uuid,
  notes              text,
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, tag),
  UNIQUE (business_id, fixed_asset_id),
  FOREIGN KEY (business_id, custodian_id) REFERENCES employees(business_id, id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES suppliers(business_id, id),
  FOREIGN KEY (business_id, fixed_asset_id) REFERENCES assets(business_id, id)
);
CREATE TRIGGER asset_register_touch BEFORE UPDATE ON asset_register FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE maintenance_records (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  asset_id       uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('service','repair','inspection','calibration','other')),
  performed_on   date NOT NULL,
  description    text NOT NULL CHECK (length(trim(description)) > 0),
  cost_cents     bigint CHECK (cost_cents >= 0),
  supplier_id    uuid,
  bill_id        uuid,
  created_by     uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, asset_id) REFERENCES asset_register(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, supplier_id) REFERENCES suppliers(business_id, id),
  FOREIGN KEY (business_id, bill_id) REFERENCES bills(business_id, id)
);
CREATE INDEX maintenance_asset ON maintenance_records (asset_id, performed_on DESC);

-- ---------------------------------------------------------------------------------------------
-- Stock quantities. A movement ledger of quantities only: not valued and not posted. Inventory
-- valuation waits for an approved accounting policy (spec 3.6).
-- ---------------------------------------------------------------------------------------------
ALTER TABLE products
  ADD COLUMN track_stock     boolean NOT NULL DEFAULT false,
  ADD COLUMN reorder_point   numeric(18,4) CHECK (reorder_point >= 0),
  ADD COLUMN reorder_quantity numeric(18,4) CHECK (reorder_quantity > 0),
  ADD COLUMN preferred_supplier_id uuid,
  ADD COLUMN category        text,
  ADD COLUMN description     text,
  ADD CONSTRAINT products_preferred_supplier_fk FOREIGN KEY (business_id, preferred_supplier_id) REFERENCES suppliers(business_id, id);

CREATE TABLE stock_movements (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id            uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  product_id             uuid NOT NULL,
  kind                   text NOT NULL CHECK (kind IN ('opening','receipt','issue','adjustment','return','stocktake')),
  quantity               numeric(18,4) NOT NULL CHECK (quantity <> 0),
  reason                 text,
  goods_receipt_line_id  uuid UNIQUE REFERENCES goods_receipt_lines(id),
  project_id             uuid,
  occurred_at            timestamptz NOT NULL DEFAULT now(),
  created_by             uuid NOT NULL REFERENCES users(id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, product_id) REFERENCES products(business_id, id),
  FOREIGN KEY (business_id, project_id) REFERENCES projects(business_id, id),
  CHECK (kind NOT IN ('adjustment','stocktake') OR length(trim(coalesce(reason, ''))) > 0)
);
CREATE INDEX stock_movements_product ON stock_movements (product_id, occurred_at);
-- Movements are a ledger: corrections are new movements, never edits.
-- +goose StatementBegin
CREATE FUNCTION stock_movements_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stock movements are immutable; record a correcting movement instead' USING ERRCODE = 'P0001';
END $$;
-- +goose StatementEnd
CREATE TRIGGER stock_movements_no_change BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION stock_movements_immutable();

-- ---------------------------------------------------------------------------------------------
-- Documents linked to many records without copying the file.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE document_links (
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  document_id  uuid NOT NULL,
  entity_type  text NOT NULL,
  entity_id    uuid NOT NULL,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, entity_type, entity_id),
  FOREIGN KEY (business_id, document_id) REFERENCES documents(business_id, id) ON DELETE CASCADE
);
CREATE INDEX document_links_entity ON document_links (business_id, entity_type, entity_id);
ALTER TABLE documents DROP CONSTRAINT documents_category_check;
ALTER TABLE documents ADD CONSTRAINT documents_category_check CHECK (category IN (
  'bank_statement','invoice','bill','receipt','quote','contract','tax','registration',
  'financial_statement','management_accounts','asset_register','employee','project','purchase_order','warranty','other'));

ALTER TABLE notifications ADD COLUMN entity_type text, ADD COLUMN entity_id uuid;
CREATE INDEX notifications_user_unread ON notifications (business_id, user_id, created_at DESC) WHERE read_at IS NULL;
CREATE INDEX audit_logs_entity ON audit_logs (business_id, entity_type, entity_id, created_at DESC);

-- ---------------------------------------------------------------------------------------------
-- Row-level security on every new tenant table.
-- ---------------------------------------------------------------------------------------------
-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'pipeline_stages','customer_contacts','leads','lead_stage_history','interactions','teams','employees',
    'leave_requests','project_members','milestones','tasks','task_checklist_items','comments',
    'workflow_templates','workflow_runs','workflow_run_steps','asset_register','maintenance_records',
    'stock_movements','document_links']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (business_id = app_business_id()) WITH CHECK (business_id = app_business_id())', t);
  END LOOP;
END $$;
-- +goose StatementEnd

-- ---------------------------------------------------------------------------------------------
-- Backfill for businesses created before this migration. RLS is forced even on the table owner,
-- so the owner lifts it on the tables it writes, inside this transaction only.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE businesses NO FORCE ROW LEVEL SECURITY;
ALTER TABLE role_permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_stages NO FORCE ROW LEVEL SECURITY;
ALTER TABLE documents NO FORCE ROW LEVEL SECURITY;
ALTER TABLE document_links NO FORCE ROW LEVEL SECURITY;

INSERT INTO pipeline_stages (business_id, name, position, outcome)
SELECT b.id, s.name, s.position, s.outcome
FROM businesses b
CROSS JOIN (VALUES ('New',1,'open'),('Contacted',2,'open'),('Qualified',3,'open'),('Quote sent',4,'open'),('Won',5,'won'),('Lost',6,'lost'))
  AS s(name, position, outcome);

-- New permissions join the roles that would have received them on a new business.
INSERT INTO role_permissions (business_id, role, permission)
SELECT b.id, g.role, g.permission
FROM businesses b
CROSS JOIN (VALUES
  ('administrator','crm.view'),('administrator','crm.manage'),('administrator','work.view'),('administrator','work.manage'),
  ('administrator','team.view'),('administrator','team.manage'),('administrator','leave.approve'),('administrator','workflows.manage'),
  ('administrator','inventory.view'),('administrator','inventory.manage'),('administrator','assets.view'),('administrator','assets.manage'),
  ('finance_manager','crm.view'),('finance_manager','work.view'),('finance_manager','team.view'),('finance_manager','inventory.view'),('finance_manager','assets.view'),
  ('accountant','inventory.view'),('accountant','assets.view'),
  ('procurement_manager','inventory.view'),('procurement_manager','inventory.manage'),('procurement_manager','assets.view'),('procurement_manager','team.view'),
  ('employee','team.view'),
  ('viewer','crm.view'),('viewer','work.view'),('viewer','team.view'),('viewer','inventory.view'),('viewer','assets.view'),
  ('manager','dashboard.view'),('manager','crm.view'),('manager','crm.manage'),('manager','work.view'),('manager','work.manage'),
  ('manager','team.view'),('manager','team.manage'),('manager','leave.approve'),('manager','workflows.manage'),
  ('manager','inventory.view'),('manager','inventory.manage'),('manager','assets.view'),('manager','assets.manage'),
  ('manager','operations.view'),('manager','procurement.view'),('manager','procurement.request'),('manager','procurement.approve'),
  ('manager','documents.view'),('manager','documents.manage'),('manager','members.view'),
  ('sales','dashboard.view'),('sales','crm.view'),('sales','crm.manage'),('sales','sales.view'),('sales','team.view'),
  ('sales','documents.view'),('sales','documents.manage'),('sales','members.view'),
  ('operations','dashboard.view'),('operations','work.view'),('operations','work.manage'),('operations','workflows.manage'),
  ('operations','inventory.view'),('operations','inventory.manage'),('operations','assets.view'),('operations','assets.manage'),
  ('operations','crm.view'),('operations','team.view'),('operations','operations.view'),('operations','procurement.view'),
  ('operations','procurement.request'),('operations','documents.view'),('operations','documents.manage'),('operations','members.view')
) AS g(role, permission)
ON CONFLICT DO NOTHING;

INSERT INTO document_links (business_id, document_id, entity_type, entity_id, created_by, created_at)
SELECT business_id, id, linked_type, linked_id, uploaded_by, created_at FROM documents
WHERE linked_type IS NOT NULL AND linked_id IS NOT NULL;

ALTER TABLE businesses FORCE ROW LEVEL SECURITY;
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_stages FORCE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;
ALTER TABLE document_links FORCE ROW LEVEL SECURITY;

-- +goose Down
SELECT 'irreversible: restore from the backup taken before upgrading';
