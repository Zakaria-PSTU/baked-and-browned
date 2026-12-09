package com.bakedandbrowned.schema;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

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
 * V21 (ADR-0037) on a database that already holds accounts and sessions: migrate to V20, seed, then
 * apply V21. Nothing existing changes, nothing is seeded, and the new tables accept only coherent
 * factors. Uses its own container, because the shared one is always fully migrated.
 */
class AdminMfaMigrationTests {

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
	void addsEmptyTablesThatAcceptOnlyCoherentFactors() {
		flyway("20").migrate();
		UUID admin = jdbc.queryForObject("""
				INSERT INTO users (full_name, phone, password_hash, role)
				VALUES ('Test Admin', '+8801712345678', 'hash', 'ADMIN') RETURNING id""", UUID.class);
		jdbc.update("""
				INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at, family_expires_at)
				VALUES (?, gen_random_uuid(), repeat('a', 64), now() + interval '1 hour', now() + interval '2 hours')""",
				admin);
		String before = snapshot();

		flyway("21").migrate();

		assertThat(snapshot()).isEqualTo(before);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors", Integer.class)).isZero();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_mfa_attempt_state", Integer.class)).isZero();

		rejected(admin, "'OTHER', 1, 'k', 12, 36, now(), NULL, NULL, NULL", "ck_admin_totp_state");
		rejected(admin, "'PENDING', 2, 'k', 12, 36, now(), NULL, NULL, NULL", "ck_admin_totp_envelope");
		rejected(admin, "'PENDING', 1, 'a key', 12, 36, now(), NULL, NULL, NULL", "ck_admin_totp_key_id");
		rejected(admin, "'PENDING', 1, 'k', 16, 36, now(), NULL, NULL, NULL", "ck_admin_totp_nonce");
		rejected(admin, "'PENDING', 1, 'k', 12, 20, now(), NULL, NULL, NULL", "ck_admin_totp_ciphertext");
		// A pending factor expires and has accepted nothing; an active one is confirmed and has a counter.
		rejected(admin, "'PENDING', 1, 'k', 12, 36, NULL, NULL, NULL, NULL", "ck_admin_totp_pending");
		rejected(admin, "'PENDING', 1, 'k', 12, 36, now(), NULL, 5, NULL", "ck_admin_totp_pending");
		rejected(admin, "'ACTIVE', 1, 'k', 12, 36, NULL, now(), NULL, now()", "ck_admin_totp_active");
		rejected(admin, "'ACTIVE', 1, 'k', 12, 36, now(), now(), 5, now()", "ck_admin_totp_active");
		rejected(admin, "'ACTIVE', 1, 'k', 12, 36, NULL, now(), -1, now()", "ck_admin_totp_step");

		// Nothing becomes active unless its secret was recorded as delivered.
		rejected(admin, "'ACTIVE', 1, 'k', 12, 36, NULL, now(), 5, NULL", "ck_admin_totp_active");

		// A pending factor exists before and after its delivery is finalized.
		insert(admin, "'PENDING', 1, 'k', 12, 36, now(), NULL, NULL, NULL");
		assertThatThrownBy(() -> jdbc.update(
				"UPDATE admin_totp_factors SET state = 'ACTIVE', pending_expires_at = NULL, confirmed_at = now(), "
						+ "last_accepted_step = 5"))
			.hasMessageContaining("ck_admin_totp_active");
		jdbc.update("UPDATE admin_totp_factors SET delivery_finalized_at = now()");
		jdbc.update("DELETE FROM admin_totp_factors");

		insert(admin, "'ACTIVE', 1, 'k', 12, 36, NULL, now(), 5, now()");
		assertThatThrownBy(() -> insert(admin, "'PENDING', 1, 'k', 12, 36, now(), NULL, NULL, NULL"))
			.as("one factor per account")
			.hasMessageContaining("admin_totp_factors_pkey");
		assertThatThrownBy(() -> jdbc.update("UPDATE admin_totp_factors SET failed_confirmations = 6"))
			.hasMessageContaining("ck_admin_totp_confirmations");
		jdbc.update("INSERT INTO admin_mfa_attempt_state (user_id, consecutive_failures) VALUES (?, 1)", admin);
		assertThatThrownBy(() -> jdbc.update("UPDATE admin_mfa_attempt_state SET consecutive_failures = 0"))
			.hasMessageContaining("ck_admin_mfa_failures");

		// Removing an account removes its factor and counters with it.
		jdbc.update("DELETE FROM refresh_tokens");
		jdbc.update("DELETE FROM users WHERE id = ?", admin);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors", Integer.class)).isZero();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_mfa_attempt_state", Integer.class)).isZero();
	}

	private static String snapshot() {
		return jdbc.queryForObject("""
				SELECT (SELECT jsonb_agg(to_jsonb(u) ORDER BY u.id)::text FROM users u)
				    || (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id)::text FROM refresh_tokens t)""", String.class);
	}

	private static void rejected(UUID user, String values, String constraint) {
		assertThatThrownBy(() -> insert(user, values)).as(values).hasMessageContaining(constraint);
	}

	/** state, envelope version, key id, nonce length, ciphertext length, expiry, confirmed, last step, delivered. */
	private static void insert(UUID user, String values) {
		jdbc.update("""
				INSERT INTO admin_totp_factors (user_id, generation, state, envelope_version, key_id, nonce, ciphertext,
				                                pending_expires_at, confirmed_at, last_accepted_step,
				                                delivery_finalized_at)
				SELECT ?, gen_random_uuid(), v.state, v.envelope, v.key_id, decode(repeat('00', v.nonce), 'hex'),
				       decode(repeat('00', v.cipher), 'hex'), v.expires::timestamptz, v.confirmed::timestamptz,
				       v.step::bigint, v.delivered::timestamptz
				FROM (VALUES (%s)) AS v(state, envelope, key_id, nonce, cipher, expires, confirmed, step, delivered)"""
			.formatted(values), user);
	}

}
