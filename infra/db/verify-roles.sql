-- Read-only check that the database is set up as roles.sql intends (docs/operations.md, "Database
-- roles"). Run it after the second run of roles.sql, after a restore and after a release:
--
--   psql -v ON_ERROR_STOP=1 -d <database name> -f infra/db/verify-roles.sql
--
-- It fails, naming every problem, when anything differs.
\set ON_ERROR_STOP on
DO $$
DECLARE
    problems text[] := '{}';
    names text;
BEGIN
    IF to_regclass('public.flyway_schema_history') IS NULL THEN
        RAISE EXCEPTION 'roles check: no migrations yet; start the API once, run roles.sql again, then this';
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bb_app'
            AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls))
        OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = 'bb_app'::regrole) THEN
        problems := problems || 'bb_app has role attributes or memberships'::text;
    END IF;
    IF has_schema_privilege('bb_app', 'public', 'CREATE')
        OR has_database_privilege('bb_app', current_database(), 'CREATE') THEN
        problems := problems || 'bb_app can create objects'::text;
    END IF;
    IF has_table_privilege('bb_app', 'public.flyway_schema_history', 'INSERT, UPDATE, DELETE, TRUNCATE') THEN
        problems := problems || 'bb_app can write flyway_schema_history'::text;
    END IF;
    IF has_table_privilege('bb_app', 'public.audit_events', 'UPDATE, DELETE, TRUNCATE') THEN
        problems := problems || 'bb_app can change audit_events'::text;
    END IF;
    IF NOT (has_table_privilege('bb_app', 'public.flyway_schema_history', 'SELECT')
            AND has_table_privilege('bb_app', 'public.audit_events', 'SELECT')
            AND has_table_privilege('bb_app', 'public.audit_events', 'INSERT')) THEN
        problems := problems || 'bb_app cannot read the history or append to the audit trail'::text;
    END IF;

    SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO names
        FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
            AND c.relname NOT IN ('flyway_schema_history', 'audit_events')
            AND NOT (has_table_privilege('bb_app', c.oid, 'SELECT') AND has_table_privilege('bb_app', c.oid, 'INSERT')
                AND has_table_privilege('bb_app', c.oid, 'UPDATE') AND has_table_privilege('bb_app', c.oid, 'DELETE'));
    IF names IS NOT NULL THEN
        problems := problems || ('bb_app lacks row access to: ' || names);
    END IF;

    -- A migration can only alter what bb_owner owns. Extension members are not migrated.
    SELECT string_agg(name, ', ' ORDER BY name) INTO names FROM (
        SELECT c.oid::regclass::text AS name FROM pg_class c
            WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
                AND c.relowner <> 'bb_owner'::regrole
                AND NOT EXISTS (SELECT 1 FROM pg_depend d
                    WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
        UNION ALL
        SELECT p.oid::regprocedure::text FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proowner <> 'bb_owner'::regrole
                AND NOT EXISTS (SELECT 1 FROM pg_depend d
                    WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
        UNION ALL
        SELECT t.oid::regtype::text FROM pg_type t
            WHERE t.typnamespace = 'public'::regnamespace AND t.typtype IN ('e', 'd')
                AND t.typowner <> 'bb_owner'::regrole
                AND NOT EXISTS (SELECT 1 FROM pg_depend d
                    WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
    ) AS unowned;
    IF names IS NOT NULL THEN
        problems := problems || ('not owned by bb_owner: ' || names);
    END IF;

    IF cardinality(problems) > 0 THEN
        RAISE EXCEPTION 'roles check failed: %', array_to_string(problems, '; ');
    END IF;
END $$;
SELECT 'roles check passed';
