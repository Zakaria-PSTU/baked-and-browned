package com.bakedandbrowned.identity.mfa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.fail;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import javax.sql.DataSource;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import com.bakedandbrowned.IntegrationTest;
import com.bakedandbrowned.identity.service.OpaqueTokens;

/**
 * Login challenges (ADR-0037, D4) against PostgreSQL, with a controlled clock and a synthetic keyring
 * held in memory. The active factor is written directly; enrolling one is covered by
 * {@code AdminTotpIntegrationTests}.
 */
@IntegrationTest
class AdminMfaChallengeIntegrationTests {

	private static final Instant START = Instant.parse("2026-12-09T04:00:05Z");

	@Autowired
	private JdbcTemplate jdbc;

	@Autowired
	private DataSource dataSource;

	@Autowired
	private AdminTotpStore factors;

	@Autowired
	private AdminMfaChallengeStore store;

	@Autowired
	private TotpSecretCipher cipher;

	@Autowired
	private MfaAudit audit;

	@Autowired
	private PlatformTransactionManager transactionManager;

	private final TestClock clock = new TestClock(START);

	private final byte[] keyring = ("active=a\nkey.a=" + MfaTestFiles.newKey()).getBytes(StandardCharsets.UTF_8);

	private final byte[] secret = Totp.newSecret(new SecureRandom());

	private AdminTotpVerifier verifier;

	private AdminMfaChallenges challenges;

	private AdminMfaChallengeCleanup cleanup;

	private UUID admin;

	private UUID generation;

	@BeforeEach
	void setUp() {
		reset();
		build();
		admin = account("+8801711000501", "ADMIN");
		generation = activeFactor(admin);
	}

	@AfterEach
	void reset() {
		jdbc.execute("TRUNCATE users, audit_events CASCADE");
	}

	// ------------------------------------------------------------------ issue

	@Test
	void issuesAFiveMinuteChallengeStoringOnlyTheTokensHash() {
		AdminMfaChallenges.Issuance issued = challenges.issue(admin, version());

		assertThat(issued.status()).isEqualTo(AdminMfaChallenges.IssueStatus.ISSUED);
		assertThat(issued.token()).matches("[A-Za-z0-9_-]{43}");
		assertThat(issued.expiresAt()).isEqualTo(START.plus(Duration.ofMinutes(5)));
		assertThat(issued.toString()).doesNotContain(issued.token());
		assertThat(challenge(issued.token())).containsEntry("user_id", admin)
			.containsEntry("factor_generation", generation)
			.containsEntry("token_version", 0)
			.containsEntry("consumed_at", null)
			.containsEntry("invalidated_at", null);
		assertThat(jdbc.queryForObject("""
				SELECT (SELECT string_agg(to_jsonb(c)::text, '') FROM admin_mfa_challenges c)
				    || (SELECT string_agg(to_jsonb(e)::text, '') FROM audit_events e)""", String.class))
			.doesNotContain(issued.token());
		assertThat(jdbc.queryForObject("SELECT string_agg(to_jsonb(e)::text, '') FROM audit_events e", String.class))
			.doesNotContain(OpaqueTokens.sha256Hex(issued.token()));
		assertThat(actions()).containsExactly(MfaAudit.CHALLENGE_ISSUED);
	}

	@Test
	void issuesNothingUnlessAnEnabledAdminWithAnActiveFactorAndTheVerifiedVersion() {
		UUID customer = account("+8801711000502", "CUSTOMER");
		UUID unenrolled = account("+8801711000503", "ADMIN");
		assertNotIssued(customer, 0, AdminMfaChallenges.IssueStatus.NOT_ELIGIBLE);
		assertNotIssued(UUID.randomUUID(), 0, AdminMfaChallenges.IssueStatus.NOT_ELIGIBLE);
		assertNotIssued(unenrolled, 0, AdminMfaChallenges.IssueStatus.NOT_ENROLLED);
		inTransaction(() -> factors.insertPending(unenrolled, UUID.randomUUID(),
				cipher.seal(MfaKeyring.parse(keyring.clone()), unenrolled, UUID.randomUUID(), secret),
				START.plusSeconds(600)));
		assertNotIssued(unenrolled, 0, AdminMfaChallenges.IssueStatus.NOT_ENROLLED);
		// The password was verified against an account that has changed since.
		assertNotIssued(admin, 1, AdminMfaChallenges.IssueStatus.STALE);
		jdbc.update("UPDATE users SET enabled = FALSE WHERE id = ?", admin);
		assertNotIssued(admin, version(), AdminMfaChallenges.IssueStatus.NOT_ELIGIBLE);

		assertThat(rows()).isZero();
	}

	@Test
	void aNewChallengeEndsThePreviousOne() {
		String first = issue();
		String second = issue();

		assertThat(live()).isEqualTo(1);
		assertThat(redeem(first, code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.ENDED);
		assertThat(redeem(second, code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.ACCEPTED);
	}

	// ------------------------------------------------------------------ redeem

	@Test
	void anAcceptedChallengeProvesTheAccountOnce() {
		String token = issue();

		AdminMfaChallenges.Redemption accepted = challenges.redeem(token, code());

		assertThat(accepted.status()).isEqualTo(AdminMfaChallenges.RedemptionStatus.ACCEPTED);
		assertThat(accepted.proof()).isEqualTo(new AdminMfaChallenges.Proof(admin, generation, 0, START));
		assertThat(challenge(token).get("consumed_at")).isNotNull();
		assertThat(lastStep()).isEqualTo(Totp.stepAt(START));
		assertThat(actions()).containsExactly(MfaAudit.CHALLENGE_ISSUED, MfaAudit.VERIFICATION_SUCCEEDED);

		clock.advance(Duration.ofSeconds(30));
		assertThat(redeem(token, code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.ENDED);
		assertThat(lastStep()).as("the later code was not looked at").isEqualTo(Totp.stepAt(START));
		assertThat(failures()).isZero();
	}

	@Test
	void anUnknownTokenWritesNothing() {
		for (String token : new String[] { null, "", OpaqueTokens.generate(), "x".repeat(129) }) {
			assertThat(redeem(token, code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.UNKNOWN);
		}
		assertThat(rows()).isZero();
		assertThat(actions()).isEmpty();
		assertThat(failures()).isZero();
	}

	@Test
	void theFifthWrongCodeEndsTheChallenge() {
		String token = issue();
		for (int attempt = 1; attempt <= 5; attempt++) {
			assertThat(redeem(token, wrongCode())).isEqualTo(AdminMfaChallenges.RedemptionStatus.INVALID_CODE);
			assertThat(((Number) challenge(token).get("failed_attempts")).intValue()).isEqualTo(attempt);
			assertThat(live()).isEqualTo(attempt < 5 ? 1 : 0);
		}

		assertThat(redeem(token, code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.ENDED);
		assertThat(failures()).isEqualTo(5);
	}

	@Test
	void aReplayedCodeIsCountedLikeAWrongOne() {
		assertThat(verifier.verify(admin, code()).status()).isEqualTo(AdminTotpVerifier.Status.ACCEPTED);
		String token = issue();

		assertThat(redeem(token, code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.REPLAYED);

		assertThat(((Number) challenge(token).get("failed_attempts")).intValue()).isEqualTo(1);
		assertThat(failures()).isEqualTo(1);
	}

	@Test
	void theAccountsPauseSpansChallengesAndARestart() {
		for (int challenge = 0; challenge < 2; challenge++) {
			String token = issue();
			for (int attempt = 0; attempt < 5; attempt++) {
				redeem(token, wrongCode());
			}
		}
		assertThat(failures()).as("a new challenge resets nothing").isEqualTo(10);

		build();
		String token = issue();
		AdminMfaChallenges.Redemption throttled = challenges.redeem(token, code());

		assertThat(throttled.status()).isEqualTo(AdminMfaChallenges.RedemptionStatus.THROTTLED);
		assertThat(throttled.retryAt()).isEqualTo(START.plus(Duration.ofMinutes(15)));
		assertThat(((Number) challenge(token).get("failed_attempts")).intValue()).isZero();
		assertThat(live()).isEqualTo(1);
		assertThat(failures()).isEqualTo(10);

		clock.advance(Duration.ofMinutes(15));
		assertThat(redeem(issue(), code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.ACCEPTED);
		assertThat(failures()).isZero();
	}

	@Test
	void aChallengeExpiresAfterFiveMinutes() {
		String token = issue();
		clock.advance(Duration.ofMinutes(5));

		assertThat(redeem(token, code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.EXPIRED);
		assertThat(failures()).isZero();

		String next = issue();
		clock.advance(Duration.ofMinutes(5).minusSeconds(1));
		assertThat(redeem(next, code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.ACCEPTED);
	}

	@Test
	void anyChangeToTheAccountOrItsFactorEndsTheChallenge() {
		List<List<String>> changes = List.of(List.of("UPDATE users SET enabled = FALSE"),
				List.of("UPDATE users SET enabled = FALSE", "UPDATE users SET enabled = TRUE"),
				List.of("UPDATE users SET role = 'CUSTOMER'"),
				List.of("UPDATE users SET role = 'CUSTOMER'", "UPDATE users SET role = 'ADMIN'"),
				List.of("UPDATE users SET password_hash = password_hash || 'x'"),
				List.of("UPDATE users SET security_generation = security_generation + 1"),
				List.of("UPDATE admin_totp_factors SET generation = gen_random_uuid()"),
				List.of("DELETE FROM admin_totp_factors"));
		for (List<String> change : changes) {
			jdbc.execute("TRUNCATE users CASCADE");
			admin = account("+8801711000501", "ADMIN");
			generation = activeFactor(admin);
			String token = issue();

			change.forEach(jdbc::execute);

			assertThat(redeem(token, code())).as("%s", change).isEqualTo(AdminMfaChallenges.RedemptionStatus.STALE);
			assertThat(live()).as("%s", change).isZero();
			assertThat(failures()).as("%s", change).isZero();
		}
	}

	// ------------------------------------------------------------------ concurrency

	@Test
	void parallelAnswersAreAcceptedOnce() throws Exception {
		String token = issue();
		String code = code();

		List<Object> outcomes = queuedBehindTheAccountLock(List.of(() -> redeem(token, code),
				() -> redeem(token, code)), () -> {
				});

		assertThat(outcomes).containsExactlyInAnyOrder(AdminMfaChallenges.RedemptionStatus.ACCEPTED,
				AdminMfaChallenges.RedemptionStatus.ENDED);
		assertThat(failures()).isZero();
	}

	@Test
	void parallelIssuesLeaveOneLiveChallenge() throws Exception {
		List<Object> tokens = queuedBehindTheAccountLock(List.of(this::issue, this::issue), () -> {
		});

		assertThat(live()).isEqualTo(1);
		assertThat(rows()).isEqualTo(2);
		assertThat(tokens.stream().map(token -> redeem((String) token, code()))).containsExactlyInAnyOrder(
				AdminMfaChallenges.RedemptionStatus.ACCEPTED, AdminMfaChallenges.RedemptionStatus.ENDED);
	}

	@Test
	void aDisableCommittedWhileAnAnswerWaitsRefusesIt() throws Exception {
		String token = issue();

		List<Object> outcomes = queuedBehindTheAccountLock(List.of(() -> redeem(token, code())),
				() -> jdbc.update("UPDATE users SET enabled = FALSE WHERE id = ?", admin));

		assertThat(outcomes).containsExactly(AdminMfaChallenges.RedemptionStatus.STALE);
	}

	// ------------------------------------------------------------------ transactions

	@Test
	void anAcceptanceRolledBackByTheCallerLeavesTheChallengeAndTheCodeUnused() {
		String token = issue();

		new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
			assertThat(redeem(token, code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.ACCEPTED);
			status.setRollbackOnly();
		});

		assertThat(live()).isEqualTo(1);
		assertThat(lastStep()).isZero();
		assertThat(actions()).containsExactly(MfaAudit.CHALLENGE_ISSUED);
		assertThat(redeem(token, code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.ACCEPTED);
	}

	@Test
	void aRefusalCommittedByTheCallerStaysCounted() {
		String token = issue();

		inTransaction(() -> assertThat(redeem(token, wrongCode()))
			.isEqualTo(AdminMfaChallenges.RedemptionStatus.INVALID_CODE));

		assertThat(((Number) challenge(token).get("failed_attempts")).intValue()).isEqualTo(1);
		assertThat(failures()).isEqualTo(1);
	}

	@Test
	void aFailedAuditAcceptsAndIssuesNothing() {
		String token = issue();

		withAuditOutage(MfaAudit.VERIFICATION_SUCCEEDED,
				() -> assertThatThrownBy(() -> challenges.redeem(token, code()))
					.hasStackTraceContaining("simulated audit outage"));
		assertThat(live()).isEqualTo(1);
		assertThat(lastStep()).isZero();

		withAuditOutage(MfaAudit.CHALLENGE_ISSUED,
				() -> assertThatThrownBy(() -> challenges.issue(admin, version()))
					.hasStackTraceContaining("simulated audit outage"));
		assertThat(rows()).as("the previous challenge was not replaced").isEqualTo(1);
		assertThat(actions()).contains(MfaAudit.OPERATION_FAILED);

		assertThat(redeem(token, code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.ACCEPTED);
	}

	@Test
	void anUnusableKeyringRefusesWithoutUsingUpTheChallenge() {
		String token = issue();
		build(new MfaKeyringSource(""));

		assertThatThrownBy(() -> challenges.redeem(token, code())).isInstanceOf(MfaUnavailableException.class);

		assertThat(live()).isEqualTo(1);
		assertThat(failures()).isZero();
	}

	// ------------------------------------------------------------------ cleanup

	@Test
	void cleanupRemovesChallengesADayAfterExpiryOneBoundedBatchAtATime() throws SQLException {
		oldChallenges(1002, Duration.ofHours(25));
		oldChallenges(3, Duration.ofHours(23));
		String live = issue();

		// A row someone holds is skipped, not waited for.
		try (Connection connection = dataSource.getConnection(); Statement statement = connection.createStatement()) {
			connection.setAutoCommit(false);
			statement.execute("""
					SELECT 1 FROM admin_mfa_challenges ORDER BY expires_at LIMIT 1 FOR UPDATE""");
			assertThat(cleanup.purge()).isEqualTo(1000);
			assertThat(cleanup.purge()).isEqualTo(1);
			connection.rollback();
			connection.setAutoCommit(true);
		}
		assertThat(cleanup.purge()).isEqualTo(1);
		assertThat(cleanup.purge()).isZero();

		assertThat(rows()).isEqualTo(4);
		assertThat(redeem(live, code())).isEqualTo(AdminMfaChallenges.RedemptionStatus.ACCEPTED);
	}

	// ------------------------------------------------------------------ helpers

	private void build() {
		build(new MfaKeyringSource("") {
			@Override
			MfaKeyring load() {
				return MfaKeyring.parse(keyring.clone());
			}
		});
	}

	private void build(MfaKeyringSource source) {
		verifier = new AdminTotpVerifier(factors, source, cipher, audit, clock, transactionManager);
		challenges = new AdminMfaChallenges(factors, store, verifier, audit, clock, transactionManager);
		cleanup = new AdminMfaChallengeCleanup(store, clock);
	}

	private UUID account(String phone, String role) {
		return jdbc.queryForObject("""
				INSERT INTO users (full_name, phone, password_hash, role)
				VALUES ('MFA Test', ?, 'hash', ?::user_role) RETURNING id""", UUID.class, phone, role);
	}

	private UUID activeFactor(UUID user) {
		UUID id = UUID.randomUUID();
		inTransaction(() -> {
			factors.insertPending(user, id, cipher.seal(MfaKeyring.parse(keyring.clone()), user, id, secret),
					START.plusSeconds(600));
			factors.markDelivered(user, id, START);
			factors.activate(user, id, START, 0);
		});
		return id;
	}

	private void inTransaction(Runnable work) {
		new TransactionTemplate(transactionManager).executeWithoutResult(status -> work.run());
	}

	private String issue() {
		AdminMfaChallenges.Issuance issued = challenges.issue(admin, version());
		assertThat(issued.status()).isEqualTo(AdminMfaChallenges.IssueStatus.ISSUED);
		return issued.token();
	}

	private void assertNotIssued(UUID user, int version, AdminMfaChallenges.IssueStatus status) {
		assertThat(challenges.issue(user, version))
			.isEqualTo(new AdminMfaChallenges.Issuance(status, null, null));
	}

	private AdminMfaChallenges.RedemptionStatus redeem(String token, String code) {
		return challenges.redeem(token, code).status();
	}

	private String code() {
		return Totp.code(secret, Totp.stepAt(clock.instant()));
	}

	/** Six digits that match none of the steps accepted now. */
	private String wrongCode() {
		long step = Totp.stepAt(clock.instant());
		List<String> right = List.of(Totp.code(secret, step - 1), Totp.code(secret, step),
				Totp.code(secret, step + 1));
		return List.of("000000", "111111", "222222", "333333")
			.stream()
			.filter(candidate -> !right.contains(candidate))
			.findFirst()
			.orElseThrow();
	}

	private int version() {
		return jdbc.queryForObject("SELECT token_version FROM users WHERE id = ?", Integer.class, admin);
	}

	private Map<String, Object> challenge(String token) {
		return jdbc.queryForMap("SELECT * FROM admin_mfa_challenges WHERE token_hash = ?",
				OpaqueTokens.sha256Hex(token));
	}

	private int rows() {
		return jdbc.queryForObject("SELECT count(*) FROM admin_mfa_challenges", Integer.class);
	}

	private int live() {
		return jdbc.queryForObject(
				"SELECT count(*) FROM admin_mfa_challenges WHERE consumed_at IS NULL AND invalidated_at IS NULL",
				Integer.class);
	}

	private long lastStep() {
		return jdbc.queryForObject("SELECT last_accepted_step FROM admin_totp_factors WHERE user_id = ?", Long.class,
				admin);
	}

	private int failures() {
		return jdbc.queryForObject(
				"SELECT coalesce(sum(consecutive_failures), 0)::int FROM admin_mfa_attempt_state", Integer.class);
	}

	private List<String> actions() {
		return jdbc.queryForList("SELECT action FROM audit_events ORDER BY created_at", String.class);
	}

	/** Ended challenges that expired {@code ago} before now. */
	private void oldChallenges(int count, Duration ago) {
		Instant expired = clock.instant().minus(ago);
		jdbc.update("""
				INSERT INTO admin_mfa_challenges (user_id, factor_generation, token_hash, token_version, issued_at,
				                                  expires_at, invalidated_at)
				SELECT ?, gen_random_uuid(), encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'), 0,
				       ?::timestamptz - interval '1 minute', ?::timestamptz, ?::timestamptz
				FROM generate_series(1, ?)""", admin, expired.atOffset(ZoneOffset.UTC), expired.atOffset(ZoneOffset.UTC),
				expired.atOffset(ZoneOffset.UTC), count);
	}

	/**
	 * Holds the account's lock until PostgreSQL reports every task queued behind it, runs
	 * {@code meanwhile} outside that transaction, then releases them together.
	 */
	private List<Object> queuedBehindTheAccountLock(List<Callable<Object>> tasks, Runnable meanwhile)
			throws Exception {
		ExecutorService executor = Executors.newFixedThreadPool(tasks.size() + 1);
		try {
			List<Future<Object>> futures = new ArrayList<>();
			new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
				factors.lockAccount(admin);
				tasks.forEach(task -> futures.add(executor.submit(task)));
				awaitLockWaiters(tasks.size());
				try {
					executor.submit(meanwhile).get(30, TimeUnit.SECONDS);
				}
				catch (Exception ex) {
					throw new AssertionError(ex);
				}
			});
			List<Object> results = new ArrayList<>();
			for (Future<Object> future : futures) {
				results.add(future.get(30, TimeUnit.SECONDS));
			}
			return results;
		}
		finally {
			executor.shutdownNow();
		}
	}

	private void awaitLockWaiters(int expected) {
		long deadline = System.nanoTime() + Duration.ofSeconds(30).toNanos();
		Integer waiting = 0;
		while (System.nanoTime() < deadline) {
			waiting = jdbc.queryForObject("""
					SELECT count(*) FROM pg_locks
					WHERE locktype = 'advisory' AND classid = ? AND NOT granted""", Integer.class,
					AdminTotpStore.ACCOUNT_LOCK_CLASS);
			if (waiting != null && waiting == expected) {
				return;
			}
			try {
				Thread.sleep(20);
			}
			catch (InterruptedException ex) {
				Thread.currentThread().interrupt();
				fail("interrupted");
			}
		}
		fail("Expected " + expected + " transactions waiting for the account lock, saw " + waiting);
	}

	private void withAuditOutage(String action, Runnable body) {
		jdbc.execute("CREATE FUNCTION qa_simulated_outage() RETURNS trigger LANGUAGE plpgsql AS $$ "
				+ "BEGIN RAISE EXCEPTION 'simulated audit outage'; END $$");
		jdbc.execute("CREATE TRIGGER qa_simulated_outage BEFORE INSERT ON audit_events FOR EACH ROW WHEN (NEW.action = '"
				+ action + "') EXECUTE FUNCTION qa_simulated_outage()");
		try {
			body.run();
		}
		finally {
			jdbc.execute("DROP TRIGGER qa_simulated_outage ON audit_events");
			jdbc.execute("DROP FUNCTION qa_simulated_outage()");
		}
	}

	private static final class TestClock extends Clock {

		private volatile Instant now;

		private TestClock(Instant now) {
			this.now = now;
		}

		void advance(Duration duration) {
			now = now.plus(duration);
		}

		@Override
		public Instant instant() {
			return now;
		}

		@Override
		public ZoneId getZone() {
			return ZoneOffset.UTC;
		}

		@Override
		public Clock withZone(ZoneId zone) {
			throw new UnsupportedOperationException();
		}

	}

}
