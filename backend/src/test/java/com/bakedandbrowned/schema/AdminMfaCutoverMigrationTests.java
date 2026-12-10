package com.bakedandbrowned.schema;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * V23 (ADR-0037, slice 8B.2) on a database that already holds administrator and customer sessions:
 * migrate to V22, seed, then apply V23. Sessions are seeded as rotation leaves them: a family is
 * several tokens sharing one {@code family_id}, the earlier ones spent and the last one current.
 * Every unrevoked token of an administrator, spent ones included, ends with {@code SECURITY_CHANGE};
 * customers' rows, sessions already revoked (with their reason and time) and every account are left
 * as they were, and nothing is marked as verified. Uses its own container, because the shared one is
 * always fully migrated.
 */
class AdminMfaCutoverMigrationTests {

	private static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer(
			DockerImageName.parse("postgres:17.12-alpine"));

	private static JdbcTemplate jdbc;

	private static Flyway flyway(String target) {
		return Flyway.configure()
			.dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
			.locations("classpath:db/migration")
			.target(target)
			.load();
	}

	@BeforeAll
	static void start() {
		POSTGRES.start();
		jdbc = new JdbcTemplate(
				new DriverManagerDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword()));
	}

	@AfterAll
	static void stop() {
		POSTGRES.stop();
	}

	@Test
	void endsOnlyTheLiveAdministratorSessionsChangesNothingElseAndIndexesTheCurrentToken() {
		flyway("22").migrate();
		UUID admin = account("+8801712345601", "ADMIN");
		UUID secondAdmin = account("+8801712345602", "ADMIN");
		UUID customer = account("+8801712345603", "CUSTOMER");
		UUID adminFamily = UUID.randomUUID();
		UUID secondAdminFamily = UUID.randomUUID();
		UUID customerFamily = UUID.randomUUID();
		UUID endedAdminFamily = UUID.randomUUID();
		UUID customerReuseFamily = UUID.randomUUID();
		// One live administrator family as a rotation leaves it: a spent token and its live successor,
		// both of the same family. A second administrator's live family. A customer's family of the same
		// shape. An administrator family a logout ended earlier. A customer family ended by reuse detection.
		session(admin, adminFamily, "a", "used_at = now() - interval '5 minutes'");
		session(admin, adminFamily, "b", null);
		session(secondAdmin, secondAdminFamily, "c", null);
		session(customer, customerFamily, "d", "used_at = now() - interval '5 minutes'");
		session(customer, customerFamily, "f", null);
		session(admin, endedAdminFamily, "e", "revoked_at = now() - interval '1 hour', revoke_reason = 'LOGOUT'");
		session(customer, customerReuseFamily, "g",
				"used_at = now() - interval '2 hours', revoked_at = now() - interval '1 hour', "
						+ "revoke_reason = 'REUSE_DETECTED'");
		assertThat(jdbc.queryForObject("""
				SELECT count(DISTINCT family_id) FILTER (WHERE token_hash IN (repeat('a', 64), repeat('b', 64)))
				FROM refresh_tokens""", Integer.class))
			.as("the fixture: the spent token and its successor are one real family")
			.isEqualTo(1);
		assertThat(familyRows(adminFamily)).containsExactly("a|spent|live", "b|current|live");
		String customerBefore = snapshot("user_id = '" + customer + "'");
		String revokedBefore = snapshot("token_hash IN (repeat('e', 64), repeat('g', 64))");
		String usersBefore = users();

		flyway("23").migrate();

		assertThat(familyRows(adminFamily)).as("the whole administrator family, spent token included")
			.containsExactly("a|spent|SECURITY_CHANGE", "b|current|SECURITY_CHANGE");
		assertThat(familyRows(secondAdminFamily)).containsExactly("c|current|SECURITY_CHANGE");
		assertThat(jdbc.queryForObject("""
				SELECT count(*) FROM refresh_tokens
				WHERE user_id IN (?, ?) AND revoked_at IS NULL""", Integer.class, admin, secondAdmin))
			.as("no unrevoked administrator token remains")
			.isZero();
		assertThat(snapshot("user_id = '" + customer + "'")).as("the customer's rows, live and ended")
			.isEqualTo(customerBefore);
		assertThat(familyRows(customerFamily)).containsExactly("d|spent|live", "f|current|live");
		assertThat(snapshot("token_hash IN (repeat('e', 64), repeat('g', 64))"))
			.as("sessions already ended keep their reason and time")
			.isEqualTo(revokedBefore);
		assertThat(familyRows(endedAdminFamily)).containsExactly("e|current|LOGOUT");
		assertThat(familyRows(customerReuseFamily)).containsExactly("g|spent|REUSE_DETECTED");
		assertThat(users()).as("no account changes, so no token version moves").isEqualTo(usersBefore);
		assertThat(jdbc.queryForObject(
				"SELECT count(*) FROM refresh_tokens WHERE mfa_verified_at IS NOT NULL OR mfa_factor_generation IS NOT NULL",
				Integer.class))
			.as("nothing is marked as verified")
			.isZero();
		// The index holds only the current token of each live session.
		assertThat(jdbc.queryForObject("SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_refresh_family_head'",
				String.class))
			.contains("(family_id)")
			.contains("revoked_at IS NULL")
			.contains("used_at IS NULL");
	}

	private static UUID account(String phone, String role) {
		return jdbc.queryForObject("""
				INSERT INTO users (full_name, phone, password_hash, role)
				VALUES ('Test Account', ?, 'hash', ?::user_role) RETURNING id""", UUID.class, phone, role);
	}

	private static void session(UUID user, UUID family, String filler, String extraSet) {
		jdbc.update("""
				INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at, family_expires_at)
				VALUES (?, ?, repeat(?, 64), now() + interval '1 hour', now() + interval '2 hours')""", user, family,
				filler);
		if (extraSet != null) {
			jdbc.update("UPDATE refresh_tokens SET " + extraSet + " WHERE token_hash = repeat(?, 64)", filler);
		}
	}

	/** The family's tokens in creation order: first letter of the hash, spent or current, then live or the reason. */
	private static List<String> familyRows(UUID family) {
		return jdbc.queryForList("""
				SELECT left(token_hash, 1) || '|' || CASE WHEN used_at IS NULL THEN 'current' ELSE 'spent' END || '|'
				       || CASE WHEN revoked_at IS NULL THEN 'live' ELSE revoke_reason END
				FROM refresh_tokens WHERE family_id = ? ORDER BY created_at, token_hash""", String.class, family);
	}

	private static String users() {
		return jdbc.queryForObject(
				"SELECT string_agg(id || ':' || role || ':' || enabled || ':' || token_version, ',' ORDER BY id) FROM users",
				String.class);
	}

	private static String snapshot(String where) {
		return jdbc.queryForObject("SELECT string_agg(t::text, '|' ORDER BY token_hash) FROM refresh_tokens t WHERE "
				+ where, String.class);
	}

}
