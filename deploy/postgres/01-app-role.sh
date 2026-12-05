#!/bin/sh
# Runs once, when the Postgres volume is first initialised. Creates the login role the API uses at
# run time: it owns nothing and cannot bypass row-level security, so every tenant policy applies.
# Migrations run as the owner role and grant bos_app its table privileges (migration 00002).
set -eu
: "${BOS_APP_PASSWORD:?BOS_APP_PASSWORD must be set}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v pw="$BOS_APP_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE bos_app LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS', :'pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bos_app') \gexec
GRANT CONNECT, TEMPORARY ON DATABASE business_os TO bos_app;
SQL
