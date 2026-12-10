package com.bakedandbrowned.common.security;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * The administrator session-head lookup, measured as the application runs it (ADR-0037, slice 8B.2):
 * {@link AccountStateJwtConverter#STATE_QUERY} itself, on a fully migrated PostgreSQL 17 holding a
 * synthetic refresh-token history of realistic shape, with {@code EXPLAIN (ANALYZE, BUFFERS)}.
 * <p>
 * The data is a table of customers' sessions (some logged out, some abandoned and expired, some live,
 * of very different lengths), several administrators' families, and three live administrator
 * sessions of 23 spent tokens (six hours into a 12-hour session refreshed every 15 minutes), 2,900 (the
 * length ADR-0032 measured) and 43,200 (a client refreshing every second for 12 hours). The statistics
 * come from an ordinary {@code VACUUM (ANALYZE)}, as autovacuum would produce; no planner setting is
 * changed anywhere, so the plans are whatever the planner chooses on its own.
 * <p>
 * Size: {@code -Dbb.queryplan.customers=N} (default 2,000, a few seconds; the evidence run used
 * 20,000, about 1.2 million rows). The complete plans are written to {@code -Dbb.queryplan.report=FILE}
 * when given. The test asserts what the plans show; it does not tune the database to make them so.
 */
class AdminSessionHeadQueryPlanTests {

	private static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer(
			DockerImageName.parse("postgres:17.12-alpine"));

	private static final int CUSTOMERS = Integer.getInteger("bb.queryplan.customers", 2_000);

	private static final String REPORT = System.getProperty("bb.queryplan.report", "");

	private static final Pattern EXECUTION_TIME = Pattern.compile("Execution Time: ([0-9.]+) ms");

	private static final Pattern BUFFERS = Pattern.compile("shared hit=(\\d+)(?: read=(\\d+))?");

	private static SingleConnectionDataSource connection;

	private static JdbcTemplate jdbc;

	private static final StringBuilder report = new StringBuilder();

	private static UUID typicalAdmin;

	private static UUID typicalFamily;

	private static UUID longAdmin;

	private static UUID longFamily;

	private static UUID abusiveAdmin;

	private static UUID abusiveFamily;

	private static UUID customerWithLongFamily;

	private static UUID customerLongFamily;

	@BeforeAll
	static void load() throws Exception {
		POSTGRES.start();
		Flyway.configure()
			.dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
			.locations("classpath:db/migration")
			.load()
			.migrate();
		// One connection throughout: the temporary plan table, the seed and the prepared statement are per session.
		connection = new SingleConnectionDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(),
				POSTGRES.getPassword(), true);
		jdbc = new JdbcTemplate(connection);
		jdbc.execute("SELECT setseed(0.42)");
		populate();
		// What autovacuum would do after a load this size: statistics and the visibility map.
		jdbc.execute("VACUUM (ANALYZE) users");
		jdbc.execute("VACUUM (ANALYZE) refresh_tokens");
		jdbc.execute("VACUUM (ANALYZE) admin_totp_factors");
		report.append("# Administrator session-head lookup: EXPLAIN (ANALYZE, BUFFERS)\n\n")
			.append("PostgreSQL ").append(jdbc.queryForObject("SHOW server_version", String.class)).append(", ")
			.append(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens", Long.class)).append(" refresh_tokens rows, ")
			.append(jdbc.queryForObject("SELECT count(DISTINCT family_id) FROM refresh_tokens", Long.class))
			.append(" families, ").append(CUSTOMERS).append(" customers.\n")
			.append("Planner settings changed: none. plan_cache_mode = ")
			.append(jdbc.queryForObject("SHOW plan_cache_mode", String.class))
			.append(", default_statistics_target = ")
			.append(jdbc.queryForObject("SHOW default_statistics_target", String.class)).append(".\n")
			.append("Index sizes: ")
			.append(jdbc.queryForList("""
					SELECT indexrelname || ' ' || pg_size_pretty(pg_relation_size(indexrelid))
					FROM pg_stat_user_indexes WHERE relname = 'refresh_tokens' ORDER BY indexrelname""", String.class))
			.append("\n\n");
	}

	@AfterAll
	static void finish() throws IOException {
		connection.destroy();
		POSTGRES.stop();
		if (!REPORT.isEmpty()) {
			Files.writeString(Path.of(REPORT), report.toString(), StandardCharsets.UTF_8);
		}
	}

	@Test
	void theSessionHeadIsFoundThroughTheNewPartialIndexWhateverTheLengthOfTheSession() {
		for (Probe probe : probes()) {
			List<Run> runs = new ArrayList<>();
			for (int i = 0; i < 6; i++) {
				runs.add(explain(inline(AccountStateJwtConverter.STATE_QUERY, probe.family, probe.family, probe.user)));
			}
			report.append("## ").append(probe.name).append(" - custom plan (literals), run 1 (first) and run 6\n\n");
			report.append("run 1: ").append(runs.get(0).summary()).append('\n').append(runs.get(0).plan).append('\n');
			report.append("run 6: ").append(runs.get(5).summary()).append('\n').append(runs.get(5).plan).append("\n\n");
			for (Run run : List.of(runs.get(0), runs.get(5))) {
				assertThat(headUsesTheNewIndex(run.plan)).as(probe.name + ": the head subquery is served by the new index")
					.isTrue();
			}
		}
	}

	@Test
	void theHeadLookupTouchesTheSamePagesWhateverTheLengthOfTheSession() {
		long typical = headBuffers(lastRun(typicalAdmin, typicalFamily).plan);
		long long2900 = headBuffers(lastRun(longAdmin, longFamily).plan);
		long pathological = headBuffers(lastRun(abusiveAdmin, abusiveFamily).plan);
		report.append("## Pages touched by the head lookup alone, warm: 23 spent tokens = ").append(typical)
			.append(", 2,900 = ").append(long2900).append(", 43,200 = ").append(pathological).append("\n\n");
		assertThat(typical).isPositive();
		// Nearly two thousand times as many spent tokens must not mean more pages; allow a small constant.
		assertThat(long2900).isLessThanOrEqualTo(typical + 2);
		assertThat(pathological).isLessThanOrEqualTo(typical + 2);
	}

	@Test
	void aServerPreparedStatementIsMeasuredToo() throws SQLException {
		// The JDBC driver turns a statement into a server-prepared one after five uses on a connection, and
		// PostgreSQL may then switch to a generic plan (plan_cache_mode = auto). Seven executions, unforced.
		String prepared = AccountStateJwtConverter.STATE_QUERY;
		for (int n = 1; n <= 5; n++) {
			prepared = prepared.replaceFirst("\\?", "\\$" + n);
		}
		String statement = prepared;
		List<String> output = new ArrayList<>();
		jdbc.execute((Connection session) -> {
			try (Statement s = session.createStatement()) {
				s.execute("PREPARE head_probe (uuid, uuid, timestamptz, timestamptz, uuid) AS " + statement);
				for (int run = 1; run <= 7; run++) {
					String call = "EXPLAIN (ANALYZE, BUFFERS) EXECUTE head_probe('%s', '%s', '%s', '%s', '%s')"
						.formatted(longFamily, longFamily, Instant.now(), Instant.now(), longAdmin);
					StringBuilder plan = new StringBuilder();
					try (ResultSet rows = s.executeQuery(call)) {
						while (rows.next()) {
							plan.append(rows.getString(1)).append('\n');
						}
					}
					output.add("execution " + run + ":\n" + plan);
				}
				s.execute("DEALLOCATE head_probe");
			}
			return null;
		});
		report.append("## Server-prepared statement, long administrator session (2,900), executions 1, 5, 6 and 7\n\n");
		for (int run : new int[] { 0, 4, 5, 6 }) {
			report.append(output.get(run)).append('\n');
		}
		String sixth = output.get(5);
		assertThat(headUsesTheNewIndex(sixth))
			.as("after five uses the statement still reaches the head through the partial index")
			.isTrue();
	}

	@Test
	void forComparisonTheSameLookupWithoutTheNewIndex() {
		// Not a planner setting: the index is dropped inside a transaction that is rolled back, to show
		// what V22's indexes alone give for the longest sessions. Nothing here is a production state.
		report.append("## Comparison: the same lookup with idx_refresh_family_head absent (rolled-back DROP INDEX)\n\n");
		for (Probe probe : List.of(new Probe("long administrator session (2,900)", longAdmin, longFamily),
				new Probe("pathological administrator session (43,200)", abusiveAdmin, abusiveFamily))) {
			Run without = jdbc.execute((Connection session) -> {
				try (Statement s = session.createStatement()) {
					session.setAutoCommit(false);
					try {
						s.execute("DROP INDEX idx_refresh_family_head");
						Run result = null;
						for (int i = 0; i < 6; i++) {
							result = explain(session,
									inline(AccountStateJwtConverter.STATE_QUERY, probe.family, probe.family, probe.user));
						}
						return result;
					}
					finally {
						session.rollback();
						session.setAutoCommit(true);
					}
				}
			});
			report.append("### ").append(probe.name).append(" - ").append(without.summary()).append('\n')
				.append(without.plan).append("\n\n");
			assertThat(without.plan).doesNotContain("idx_refresh_family_head");
			assertThat(headUsesTheNewIndex(without.plan)).isFalse();
		}
		assertThat(jdbc.queryForObject("SELECT count(*) FROM pg_indexes WHERE indexname = 'idx_refresh_family_head'",
				Integer.class))
			.as("the rollback restored the index")
			.isEqualTo(1);
	}

	@Test
	void aCustomerNeverPaysForTheHeadLookup() {
		Run run = lastRun(customerWithLongFamily, customerLongFamily);
		report.append("## A customer's long session (one-time filter on role = ADMIN) - ").append(run.summary())
			.append('\n').append(run.plan).append("\n\n");
		assertThat(run.plan).as("the head lookup never runs for a customer").contains("One-Time Filter");
		assertThat(headNode(run.plan)).endsWith("(never executed)");
		assertThat(run.buffers).as("a customer's statement touches a handful of pages").isLessThanOrEqualTo(12);
	}

	private static Run lastRun(UUID user, UUID family) {
		Run last = null;
		for (int i = 0; i < 6; i++) {
			last = explain(inline(AccountStateJwtConverter.STATE_QUERY, family, family, user));
		}
		return last;
	}

	// ------------------------------------------------------------------ measuring

	private static List<Probe> probes() {
		return List.of(new Probe("typical administrator session, 6 hours in: 23 spent tokens", typicalAdmin, typicalFamily),
				new Probe("long administrator session, 2,900 spent tokens (ADR-0032's length)", longAdmin, longFamily),
				new Probe("pathological administrator session, 43,200 spent tokens (one refresh a second for 12 h)",
						abusiveAdmin, abusiveFamily));
	}

	/**
	 * The plan line of the head subquery (alias {@code r}; the session-liveness subquery is {@code r_1}),
	 * from the node's name to the end of its line.
	 */
	private static String headNode(String plan) {
		return plan.lines()
			.map(String::strip)
			.filter(line -> line.matches("(->\\s+)?(Index Scan|Index Only Scan|Bitmap Heap Scan|Seq Scan) (.* )?on refresh_tokens r\\s+\\(.*"))
			.map(line -> line.replaceFirst("^->\\s+", ""))
			.findFirst()
			.orElse("(no node for the head subquery)");
	}

	/** The head subquery is answered from idx_refresh_family_head, by an index scan or a bitmap scan of it. */
	private static boolean headUsesTheNewIndex(String plan) {
		List<String> lines = plan.lines().toList();
		for (int i = 0; i < lines.size(); i++) {
			if (lines.get(i).matches(".*(Index Scan|Index Only Scan|Bitmap Heap Scan|Seq Scan) (.* )?on refresh_tokens r\\s+\\(.*")) {
				for (int j = i; j < Math.min(lines.size(), i + 10); j++) {
					if (lines.get(j).contains("idx_refresh_family_head")) {
						return true;
					}
				}
				return false;
			}
		}
		return false;
	}

	/** "Buffers: shared hit=N" of the head subquery's node: the pages that lookup alone touched. */
	private static long headBuffers(String plan) {
		List<String> lines = plan.lines().toList();
		for (int i = 0; i < lines.size(); i++) {
			if (lines.get(i).matches(".*(Index Scan|Index Only Scan|Bitmap Heap Scan|Seq Scan) (.* )?on refresh_tokens r\\s+\\(.*")) {
				for (int j = i + 1; j < lines.size(); j++) {
					Matcher buffers = BUFFERS.matcher(lines.get(j));
					if (lines.get(j).strip().startsWith("Buffers:") && buffers.find()) {
						return Long.parseLong(buffers.group(1)) + (buffers.group(2) == null ? 0 : Long.parseLong(buffers.group(2)));
					}
				}
			}
		}
		throw new AssertionError("no buffers for the head node in\n" + plan);
	}

	private record Probe(String name, UUID user, UUID family) {
	}

	private record Run(String plan, double milliseconds, long buffers) {

		String summary() {
			return "execution %s ms, shared buffers touched %d".formatted(milliseconds, buffers);
		}

	}

	/** The statement with its five parameters (session, session, now, now, user) written in as literals. */
	private static String inline(String query, UUID session, UUID sameSession, UUID user) {
		Instant now = Instant.now();
		String sql = query;
		for (String literal : List.of("'" + session + "'::uuid", "'" + sameSession + "'::uuid", "'" + now + "'::timestamptz",
				"'" + now + "'::timestamptz", "'" + user + "'::uuid")) {
			sql = sql.replaceFirst("\\?", Matcher.quoteReplacement(literal));
		}
		assertThat(sql).doesNotContain("?");
		return sql;
	}

	private static Run explain(String sql) {
		return jdbc.execute((Connection session) -> explain(session, sql));
	}

	private static Run explain(Connection session, String sql) {
		try (Statement statement = session.createStatement();
				ResultSet rows = statement.executeQuery("EXPLAIN (ANALYZE, BUFFERS, SETTINGS) " + sql)) {
			StringBuilder plan = new StringBuilder();
			while (rows.next()) {
				plan.append(rows.getString(1)).append('\n');
			}
			String text = plan.toString();
			Matcher time = EXECUTION_TIME.matcher(text);
			double milliseconds = time.find() ? Double.parseDouble(time.group(1)) : Double.NaN;
			// The first "Buffers:" line is the plan's top node: everything the statement touched.
			Matcher buffers = BUFFERS.matcher(text);
			long touched = buffers.find() ? Long.parseLong(buffers.group(1))
					+ (buffers.group(2) == null ? 0 : Long.parseLong(buffers.group(2))) : -1;
			return new Run(text, milliseconds, touched);
		}
		catch (SQLException ex) {
			throw new IllegalStateException(ex);
		}
	}

	// ------------------------------------------------------------------ the synthetic history

	/**
	 * Customers: 40% of the families logged out (every token revoked), 40% abandoned (nothing revoked,
	 * the last token never used, now expired), 20% live; lengths 5 (60%), 60 (30%) or 400 (10%) tokens.
	 * Administrators: per account, 4 logged-out and 4 abandoned 12-hour families of 48 tokens, plus a live
	 * one six hours in (24 tokens); three accounts also get a live family of 2,900 and 43,200 spent tokens.
	 */
	private static void populate() {
		jdbc.update("""
				INSERT INTO users (full_name, phone, password_hash, role)
				SELECT 'Customer ' || g, '+88017' || lpad(g::text, 8, '0'), 'hash', 'CUSTOMER'::user_role
				FROM generate_series(1, ?) g""", CUSTOMERS);
		jdbc.update("""
				INSERT INTO users (full_name, phone, password_hash, role)
				SELECT 'Admin ' || g, '+88018' || lpad(g::text, 8, '0'), 'hash', 'ADMIN'::user_role
				FROM generate_series(1, 28) g""");
		jdbc.update("""
				INSERT INTO admin_totp_factors (user_id, generation, state, envelope_version, key_id, nonce, ciphertext,
				                                delivery_finalized_at, confirmed_at, last_accepted_step)
				SELECT id, gen_random_uuid(), 'ACTIVE', 1, 'fixture', decode('000000000000000000000000', 'hex'),
				       decode(repeat('ab', 36), 'hex'), now(), now(), 0
				FROM users WHERE role = 'ADMIN'""");
		// A plan of the families: who, how long, what became of them.
		jdbc.execute("""
				CREATE TEMP TABLE plan_families AS
				SELECT family_id, user_id, admin,
				       CASE WHEN r < 0.6 THEN 5 WHEN r < 0.9 THEN 60 ELSE 400 END AS tokens,
				       CASE WHEN s < 0.4 THEN 'LOGGED_OUT' WHEN s < 0.8 THEN 'ABANDONED' ELSE 'LIVE' END AS fate
				FROM (SELECT gen_random_uuid() AS family_id, id AS user_id, false AS admin, random() AS r, random() AS s
				      FROM users WHERE role = 'CUSTOMER') customers
				UNION ALL
				SELECT gen_random_uuid(), u.id, true, CASE n WHEN 0 THEN 24 ELSE 48 END,
				       CASE WHEN n = 0 THEN 'LIVE' WHEN n % 2 = 1 THEN 'LOGGED_OUT' ELSE 'ABANDONED' END
				FROM users u CROSS JOIN generate_series(0, 8) n WHERE u.role = 'ADMIN'""");
		insertFamilies();
		// The special sessions: three more live administrator families of very different lengths.
		List<UUID> admins = jdbc.queryForList("SELECT id FROM users WHERE role = 'ADMIN' ORDER BY phone LIMIT 3",
				UUID.class);
		typicalAdmin = admins.get(0);
		longAdmin = admins.get(1);
		abusiveAdmin = admins.get(2);
		typicalFamily = liveFamily(typicalAdmin);
		longFamily = special(longAdmin, 2_900, 900);
		abusiveFamily = special(abusiveAdmin, 43_200, 1);
		// A customer's long live session, for the control: the head lookup must not run for it.
		customerWithLongFamily = jdbc.queryForObject("""
				SELECT user_id FROM plan_families WHERE NOT admin AND fate = 'LIVE' AND tokens = 400 LIMIT 1""",
				UUID.class);
		customerLongFamily = jdbc.queryForObject(
				"SELECT family_id FROM plan_families WHERE user_id = ? AND fate = 'LIVE' AND tokens = 400 LIMIT 1",
				UUID.class, customerWithLongFamily);
	}

	private static void insertFamilies() {
		jdbc.update("""
				INSERT INTO refresh_tokens (user_id, token_hash, expires_at, revoked_at, created_at, family_id,
				                            family_expires_at, used_at, revoke_reason, token_version, mfa_verified_at,
				                            mfa_factor_generation)
				SELECT f.user_id, md5(f.family_id::text || i) || md5(i || f.family_id::text),
				       least(s.created + CASE WHEN f.admin THEN interval '2 hours' ELSE interval '7 days' END, s.family_end),
				       CASE WHEN f.fate = 'LOGGED_OUT' THEN s.last_created + interval '1 minute' END,
				       s.created, f.family_id, s.family_end,
				       CASE WHEN i < f.tokens THEN s.created + s.step END,
				       CASE WHEN f.fate = 'LOGGED_OUT' THEN 'LOGOUT' END, 0,
				       CASE WHEN f.admin THEN s.created END, CASE WHEN f.admin THEN fac.generation END
				FROM plan_families f
				LEFT JOIN admin_totp_factors fac ON fac.user_id = f.user_id
				CROSS JOIN LATERAL (SELECT interval '15 minutes' AS step) st
				CROSS JOIN LATERAL generate_series(1, f.tokens) i
				CROSS JOIN LATERAL (
				    SELECT started + (i - 1) * st.step AS created,
				           started + (f.tokens - 1) * st.step AS last_created,
				           st.step AS step,
				           started + CASE WHEN f.admin THEN interval '12 hours' ELSE interval '30 days' END AS family_end
				    FROM (SELECT CASE f.fate
				                   WHEN 'LIVE' THEN now() - (f.tokens - 1) * st.step - interval '1 minute'
				                   ELSE now() - interval '40 days' - (f.tokens * st.step) END AS started) b) s""");
	}

	/**
	 * One more live administrator family: {@code spent} spent tokens, {@code stepSeconds} apart, and the
	 * current one a minute ago. The family's end is eight hours away, whatever the history's length.
	 */
	private static UUID special(UUID user, int spent, int stepSeconds) {
		UUID family = UUID.randomUUID();
		jdbc.update("""
				INSERT INTO refresh_tokens (user_id, token_hash, expires_at, created_at, family_id, family_expires_at,
				                            used_at, token_version, mfa_verified_at, mfa_factor_generation)
				SELECT ?, md5(?::text || i) || md5(i || ?::text),
				       least(c.created + interval '2 hours', now() + interval '8 hours'), c.created, ?,
				       now() + interval '8 hours',
				       CASE WHEN i <= ? THEN c.created + make_interval(secs => ?::double precision) END, 0, c.created,
				       fac.generation
				FROM admin_totp_factors fac
				CROSS JOIN generate_series(1, ? + 1) i
				CROSS JOIN LATERAL (
				    SELECT now() - interval '1 minute'
				           - make_interval(secs => ?::double precision) * (?::int + 1 - i) AS created) c
				WHERE fac.user_id = ?""", user, family.toString(), family.toString(), family, spent, (double) stepSeconds,
				spent, (double) stepSeconds, spent, user);
		return family;
	}

	private static UUID liveFamily(UUID user) {
		return jdbc.queryForObject("""
				SELECT t.family_id FROM refresh_tokens t JOIN plan_families f ON f.family_id = t.family_id
				WHERE t.user_id = ? AND f.fate = 'LIVE' AND t.used_at IS NULL AND t.revoked_at IS NULL""", UUID.class,
				user);
	}

}
