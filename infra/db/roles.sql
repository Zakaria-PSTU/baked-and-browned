-- Least-privilege database roles (docs/operations.md, "Database roles").
--
--   bb_owner  owns the schema and runs Flyway (SPRING_FLYWAY_USER / _PASSWORD).
--   bb_app    the running application: rows only, no DDL (SPRING_DATASOURCE_USERNAME / _PASSWORD).
--
-- Run as a superuser, connected to the application's database: BEFORE the first migration, again after
-- the first start (the tables it restricts exist only then), and after restoring a backup taken with
-- infra/backup/backup.sh (which drops ownership and grants). Running it again changes nothing else.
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
-- A restore run by another role leaves it owning every object, and bb_owner could then not migrate.
-- Extension members (pgcrypto) stay with whoever installed them; owned sequences follow their table.
SELECT format('ALTER %s %s OWNER TO bb_owner',
        CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,
        c.oid::regclass)
    FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
        AND c.relowner <> 'bb_owner'::regrole
        AND NOT EXISTS (SELECT 1 FROM pg_depend d
            WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i', 'e'))
\gexec
SELECT format('ALTER ROUTINE %s OWNER TO bb_owner', p.oid::regprocedure)
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proowner <> 'bb_owner'::regrole
        AND NOT EXISTS (SELECT 1 FROM pg_depend d
            WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
\gexec
SELECT format('ALTER TYPE %s OWNER TO bb_owner', t.oid::regtype)
    FROM pg_type t
    WHERE t.typnamespace = 'public'::regnamespace AND t.typtype IN ('e', 'd') AND t.typowner <> 'bb_owner'::regrole
        AND NOT EXISTS (SELECT 1 FROM pg_depend d
            WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
\gexec
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO bb_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO bb_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO bb_app;
-- Objects created by later migrations.
ALTER DEFAULT PRIVILEGES FOR ROLE bb_owner IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO bb_app;
ALTER DEFAULT PRIVILEGES FOR ROLE bb_owner IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO bb_app;

-- The application only appends to the audit trail (a trigger refuses row changes too) and only reads
-- the migration history.
SELECT 'REVOKE UPDATE, DELETE ON public.audit_events FROM bb_app'
    WHERE to_regclass('public.audit_events') IS NOT NULL \gexec
SELECT 'REVOKE INSERT, UPDATE, DELETE ON public.flyway_schema_history FROM bb_app'
    WHERE to_regclass('public.flyway_schema_history') IS NOT NULL \gexec
