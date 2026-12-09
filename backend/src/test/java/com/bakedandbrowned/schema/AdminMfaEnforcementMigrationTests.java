package com.bakedandbrowned.schema;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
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
 * V22 (ADR-0037, slice 8B.1) on a database that already holds accounts, sessions and a factor:
 * migrate to V21, seed, then apply V22. No existing value changes, no session is revoked or marked
 * as verified, and the challenge table accepts only coherent rows. Uses its own container, because
 * the shared one is always fully migrated.
 */
class AdminMfaEnforcementMigrationTests {

	private static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer(
			DockerImageName.parse("postgres:17.12-alpine"));

	private static final String HASH = "a".repeat(64);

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
	void changesNoExistingValueAndAcceptsOnlyCoherentChallenges() {
		flyway("21").migrate();
		UUID admin = account("+8801712345678", "ADMIN");
		UUID customer = account("+8801712345679", "CUSTOMER");
		session(admin, "a");
		session(customer, "b");
		jdbc.update("""
				INSERT INTO admin_totp_factors (user_id, generation, state, envelope_version, key_id, nonce, ciphertext,
				                                delivery_finalized_at, confirmed_at, last_accepted_step)
				VALUES (?, gen_random_uuid(), 'ACTIVE', 1, 'k', decode(repeat('00', 12), 'hex'),
				        decode(repeat('00', 36), 'hex'), now(), now(), 5)""", admin);
		String before = snapshot();

		flyway("22").migrate();

		assertThat(snapshot()).isEqualTo(before);
		assertThat(jdbc.queryForList("SELECT DISTINCT security_generation FROM users", Integer.class))
			.containsExactly(0);
		assertThat(jdbc.queryForObject("""
				SELECT count(*) FROM refresh_tokens
				WHERE mfa_verified_at IS NOT NULL OR mfa_factor_generation IS NOT NULL OR revoked_at IS NOT NULL""",
				Integer.class))
			.as("no assurance is backfilled and no session revoked")
			.isZero();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_mfa_challenges", Integer.class)).isZero();

		// The replaced trigger is the one that runs.
		jdbc.update("UPDATE users SET role = 'ADMIN' WHERE id = ?", customer);
		assertThat(jdbc.queryForObject("SELECT token_version FROM users WHERE id = ?", Integer.class, customer))
			.isEqualTo(1);

		assurance();
		challenges(admin, customer);

		assertThat(jdbc.queryForList("""
				SELECT indexname FROM pg_indexes WHERE tablename = 'admin_mfa_challenges' ORDER BY indexname""",
				String.class))
			.containsExactly("admin_mfa_challenges_pkey", "idx_admin_mfa_challenge_expiry",
					"idx_admin_mfa_challenge_user", "uq_admin_mfa_challenge_hash", "uq_admin_mfa_challenge_live");

		// Removing an account removes its challenges with it.
		jdbc.update("DELETE FROM refresh_tokens");
		jdbc.update("DELETE FROM users");
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_mfa_challenges", Integer.class)).isZero();
	}

	/** Verification time and factor generation come together or not at all. */
	private static void assurance() {
		for (String half : List.of("mfa_verified_at = now()", "mfa_factor_generation = gen_random_uuid()")) {
			assertThatThrownBy(() -> jdbc.update("UPDATE refresh_tokens SET " + half))
				.hasMessageContaining("ck_refresh_mfa_assurance");
		}
		assertThat(jdbc.update(
				"UPDATE refresh_tokens SET mfa_verified_at = now(), mfa_factor_generation = gen_random_uuid()"))
			.isEqualTo(2);
	}

	/** hash, token version, lifetime, failures, consumed, invalidated. */
	private static void challenges(UUID admin, UUID other) {
		rejected(admin, "'" + "A".repeat(64) + "', 0, '1 minute', 0, NULL, NULL", "ck_admin_mfa_challenge_hash");
		rejected(admin, "'abc', 0, '1 minute', 0, NULL, NULL", "ck_admin_mfa_challenge_hash");
		rejected(admin, "'" + HASH + "', -1, '1 minute', 0, NULL, NULL", "ck_admin_mfa_challenge_version");
		rejected(admin, "'" + HASH + "', 0, '0 seconds', 0, NULL, NULL", "ck_admin_mfa_challenge_lifetime");
		rejected(admin, "'" + HASH + "', 0, '301 seconds', 0, NULL, NULL", "ck_admin_mfa_challenge_lifetime");
		rejected(admin, "'" + HASH + "', 0, '1 minute', 6, NULL, now()", "ck_admin_mfa_challenge_failures");
		rejected(admin, "'" + HASH + "', 0, '1 minute', 5, NULL, NULL", "ck_admin_mfa_challenge_exhausted");
		rejected(admin, "'" + HASH + "', 0, '1 minute', 0, now(), now()", "ck_admin_mfa_challenge_end");

		insert(admin, "'" + HASH + "', 0, '5 minutes', 0, NULL, NULL");
		rejected(admin, "'" + "b".repeat(64) + "', 0, '1 minute', 0, NULL, NULL", "uq_admin_mfa_challenge_live");
		rejected(other, "'" + HASH + "', 0, '1 minute', 0, NULL, NULL", "uq_admin_mfa_challenge_hash");
		// Ended ones do not count against the one live challenge, and each account has its own.
		insert(admin, "'" + "c".repeat(64) + "', 0, '1 minute', 5, NULL, now()");
		insert(admin, "'" + "d".repeat(64) + "', 0, '1 minute', 0, now(), NULL");
		insert(other, "'" + "e".repeat(64) + "', 0, '1 minute', 0, NULL, NULL");
	}

	private static UUID account(String phone, String role) {
		return jdbc.queryForObject("""
				INSERT INTO users (full_name, phone, password_hash, role)
				VALUES ('Test Account', ?, 'hash', ?::user_role) RETURNING id""", UUID.class, phone, role);
	}

	private static void session(UUID user, String filler) {
		jdbc.update("""
				INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at, family_expires_at)
				VALUES (?, gen_random_uuid(), repeat(?, 64), now() + interval '1 hour', now() + interval '2 hours')""",
				user, filler);
	}

	/** Every column that existed before V22. */
	private static String snapshot() {
		return jdbc.queryForObject("""
				SELECT (SELECT jsonb_agg(to_jsonb(u) - 'security_generation' ORDER BY u.id)::text FROM users u)
				    || (SELECT jsonb_agg(to_jsonb(t) - 'mfa_verified_at' - 'mfa_factor_generation' ORDER BY t.id)::text
				        FROM refresh_tokens t)
				    || (SELECT jsonb_agg(to_jsonb(f))::text FROM admin_totp_factors f)""", String.class);
	}

	private static void rejected(UUID user, String values, String constraint) {
		assertThatThrownBy(() -> insert(user, values)).as(values).hasMessageContaining(constraint);
	}

	private static void insert(UUID user, String values) {
		jdbc.update("""
				INSERT INTO admin_mfa_challenges (user_id, factor_generation, token_hash, token_version, issued_at,
				                                  expires_at, failed_attempts, consumed_at, invalidated_at)
				SELECT ?, gen_random_uuid(), v.hash, v.version, now(), now() + v.lifetime::interval, v.failures,
				       v.consumed::timestamptz, v.invalidated::timestamptz
				FROM (VALUES (%s)) AS v(hash, version, lifetime, failures, consumed, invalidated)""".formatted(values),
				user);
	}

}
