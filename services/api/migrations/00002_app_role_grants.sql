-- +goose Up
-- The API connects as bos_app: not the table owner, no BYPASSRLS, so every policy applies.
-- The role is created by infrastructure (compose init script, managed DB console); this grants
-- it what it needs if it exists.
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bos_app') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO bos_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO bos_app';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO bos_app';
    EXECUTE 'REVOKE ALL ON goose_db_version FROM bos_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO bos_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO bos_app';
  END IF;
END $$;
-- +goose StatementEnd

-- +goose Down
SELECT 'noop';
