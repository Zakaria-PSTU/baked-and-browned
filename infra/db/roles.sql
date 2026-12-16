-- Least-privilege database roles (docs/operations.md, "Database roles").
--
--   bb_owner  owns the schema and runs Flyway (SPRING_FLYWAY_USER / _PASSWORD).
--   bb_app    the running application: rows only, no DDL (SPRING_DATASOURCE_USERNAME / _PASSWORD).
--
-- Run once as a superuser, connected to the application's database, BEFORE the first migration, and
-- again after restoring a backup taken with infra/backup/backup.sh (which drops ownership and grants).
-- It creates no password: set each with \password, or from the secret store.
--
--   psql -v ON_ERROR_STOP=1 -v db=<database name> -f infra/db/roles.sql

SELECT 'CREATE ROLE bb_owner LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bb_owner') \gexec
SELECT 'CREATE ROLE bb_app LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bb_app') \gexec

REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO bb_owner, bb_app;
-- CREATE on the database lets the first migration install the trusted extension pgcrypto.
GRANT CREATE ON DATABASE :"db" TO bb_owner;

ALTER SCHEMA public OWNER TO bb_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO bb_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO bb_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO bb_app;
-- Objects created by later migrations.
ALTER DEFAULT PRIVILEGES FOR ROLE bb_owner IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO bb_app;
ALTER DEFAULT PRIVILEGES FOR ROLE bb_owner IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO bb_app;
