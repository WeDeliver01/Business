-- Security model for FORGE (hand-written, reviewed SQL).
--
-- 1. forge_app is the role every FORGE service uses at runtime. It owns nothing, cannot bypass
--    row-level security and only gets the privileges listed here.
-- 2. Every tenant table is filtered by the forge.tenant_id setting, which services set per
--    transaction. Without it a query sees no rows: isolation does not depend on application code.
-- 3. events (the audit and event history), model_requests, cost_ledger and experiment_runs are
--    append-only: UPDATE and DELETE are refused by triggers, even for the table owner.
-- 4. Sign-in and session lookups happen before a tenant is known, so they go through two
--    SECURITY DEFINER functions that return only what those lookups need.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'forge_app') THEN
    CREATE ROLE forge_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO forge_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO forge_app;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON tenants, model_catalog, pricing_versions, model_prices FROM forge_app;
--> statement-breakpoint
REVOKE ALL ON forge_migrations FROM forge_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON events, model_requests, cost_ledger, experiment_runs, agent_versions FROM forge_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO forge_app;
--> statement-breakpoint
CREATE FUNCTION forge_current_tenant() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('forge.tenant_id', true), '')
$$;
--> statement-breakpoint
ALTER TABLE agent_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE agent_runs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agent_runs_tenant_isolation ON agent_runs USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE agent_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE agent_versions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agent_versions_tenant_isolation ON agent_versions USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE agents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE agents FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agents_tenant_isolation ON agents USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE alerts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE alerts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY alerts_tenant_isolation ON alerts USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE approval_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE approval_requests FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY approval_requests_tenant_isolation ON approval_requests USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE artefacts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE artefacts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY artefacts_tenant_isolation ON artefacts USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE benchmark_cases ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE benchmark_cases FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY benchmark_cases_tenant_isolation ON benchmark_cases USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE budget_reservations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE budget_reservations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY budget_reservations_tenant_isolation ON budget_reservations USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE cache_invalidations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE cache_invalidations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY cache_invalidations_tenant_isolation ON cache_invalidations USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE cost_ledger ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE cost_ledger FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY cost_ledger_tenant_isolation ON cost_ledger USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE decision_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE decision_records FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY decision_records_tenant_isolation ON decision_records USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE defects ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE defects FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY defects_tenant_isolation ON defects USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE evaluation_results ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE evaluation_results FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY evaluation_results_tenant_isolation ON evaluation_results USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE evaluation_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE evaluation_runs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY evaluation_runs_tenant_isolation ON evaluation_runs USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY events_tenant_isolation ON events USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE experiment_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE experiment_runs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY experiment_runs_tenant_isolation ON experiment_runs USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE experiments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE experiments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY experiments_tenant_isolation ON experiments USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE idempotency_keys FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY idempotency_keys_tenant_isolation ON idempotency_keys USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE improvement_proposals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE improvement_proposals FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY improvement_proposals_tenant_isolation ON improvement_proposals USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE knowledge_edges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE knowledge_edges FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY knowledge_edges_tenant_isolation ON knowledge_edges USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE knowledge_nodes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE knowledge_nodes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY knowledge_nodes_tenant_isolation ON knowledge_nodes USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE memory_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE memory_records FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY memory_records_tenant_isolation ON memory_records USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE memory_retrievals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE memory_retrievals FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY memory_retrievals_tenant_isolation ON memory_retrievals USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE model_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE model_requests FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY model_requests_tenant_isolation ON model_requests USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY notifications_tenant_isolation ON notifications USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE project_agents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE project_agents FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY project_agents_tenant_isolation ON project_agents USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE project_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE project_members FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY project_members_tenant_isolation ON project_members USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE projects FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY projects_tenant_isolation ON projects USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE pull_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE pull_requests FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY pull_requests_tenant_isolation ON pull_requests USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE research_briefs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE research_briefs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY research_briefs_tenant_isolation ON research_briefs USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE research_findings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE research_findings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY research_findings_tenant_isolation ON research_findings USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE research_sources ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE research_sources FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY research_sources_tenant_isolation ON research_sources USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE review_findings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE review_findings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY review_findings_tenant_isolation ON review_findings USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE routing_policies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE routing_policies FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY routing_policies_tenant_isolation ON routing_policies USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE sandboxes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE sandboxes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY sandboxes_tenant_isolation ON sandboxes USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE semantic_cache_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE semantic_cache_entries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY semantic_cache_entries_tenant_isolation ON semantic_cache_entries USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE simulation_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE simulation_runs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY simulation_runs_tenant_isolation ON simulation_runs USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE task_dependencies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE task_dependencies FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY task_dependencies_tenant_isolation ON task_dependencies USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tasks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tasks_tenant_isolation ON tasks USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE test_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE test_runs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY test_runs_tenant_isolation ON test_runs USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE tool_invocations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tool_invocations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tool_invocations_tenant_isolation ON tool_invocations USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE workflows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE workflows FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflows_tenant_isolation ON workflows USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE users FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY users_tenant_isolation ON users USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY sessions_tenant_isolation ON sessions USING (tenant_id = forge_current_tenant()) WITH CHECK (tenant_id = forge_current_tenant());
--> statement-breakpoint
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenants_self ON tenants FOR SELECT TO forge_app USING (id = forge_current_tenant() OR current_setting('forge.system', true) = 'on');
--> statement-breakpoint
CREATE FUNCTION forge_refuse_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
--> statement-breakpoint
CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON events FOR EACH ROW EXECUTE FUNCTION forge_refuse_mutation();
--> statement-breakpoint
CREATE TRIGGER model_requests_append_only BEFORE UPDATE OR DELETE ON model_requests FOR EACH ROW EXECUTE FUNCTION forge_refuse_mutation();
--> statement-breakpoint
CREATE TRIGGER cost_ledger_append_only BEFORE UPDATE OR DELETE ON cost_ledger FOR EACH ROW EXECUTE FUNCTION forge_refuse_mutation();
--> statement-breakpoint
CREATE TRIGGER experiment_runs_append_only BEFORE UPDATE OR DELETE ON experiment_runs FOR EACH ROW EXECUTE FUNCTION forge_refuse_mutation();
--> statement-breakpoint
CREATE TRIGGER agent_versions_append_only BEFORE UPDATE OR DELETE ON agent_versions FOR EACH ROW EXECUTE FUNCTION forge_refuse_mutation();
--> statement-breakpoint
CREATE FUNCTION forge_notify_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('forge_events', json_build_object(
    'id', NEW.id, 'tenantId', NEW.tenant_id, 'projectId', NEW.project_id, 'eventType', NEW.event_type)::text);
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER events_notify AFTER INSERT ON events FOR EACH ROW EXECUTE FUNCTION forge_notify_event();
--> statement-breakpoint
CREATE FUNCTION forge_auth_lookup(p_email text)
RETURNS TABLE (user_id text, tenant_id text, password_hash text, role text, disabled boolean, mfa_enabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.id, u.tenant_id, u.password_hash, u.role, u.disabled_at IS NOT NULL, u.mfa_secret IS NOT NULL
  FROM users u WHERE lower(u.email) = lower(p_email)
$$;
--> statement-breakpoint
CREATE FUNCTION forge_session_lookup(p_token_hash text)
RETURNS TABLE (session_id text, user_id text, tenant_id text, role text, email text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, u.id, u.tenant_id, u.role, u.email, u.name
  FROM sessions s JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.expires_at > now() AND u.disabled_at IS NULL
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION forge_auth_lookup(text), forge_session_lookup(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION forge_auth_lookup(text), forge_session_lookup(text), forge_current_tenant() TO forge_app;
--> statement-breakpoint
CREATE INDEX memory_embedding_idx ON memory_records USING hnsw (embedding vector_cosine_ops);
--> statement-breakpoint
CREATE INDEX semantic_cache_embedding_idx ON semantic_cache_entries USING hnsw (embedding vector_cosine_ops);
