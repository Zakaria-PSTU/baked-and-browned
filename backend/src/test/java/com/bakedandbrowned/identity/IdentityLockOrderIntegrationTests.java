package com.bakedandbrowned.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import javax.sql.DataSource;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;

import com.bakedandbrowned.common.value.PhoneNumber;
import com.bakedandbrowned.common.web.ApiException;
import com.bakedandbrowned.identity.dto.LoginRequest;
import com.bakedandbrowned.identity.lock.IdentityLocks;
import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig;
import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig.OperatorFactors;
import com.bakedandbrowned.identity.service.PrivilegedOperator;
import com.bakedandbrowned.identity.service.AdminProvisioningService;
import com.bakedandbrowned.identity.service.AuthService;
import com.bakedandbrowned.identity.service.AuthSession;
import com.bakedandbrowned.identity.service.OpaqueTokens;

/**
 * The lock order of ADR-0037, D6: provisioning, accounts, refresh families, rows. A test connection
 * holds one lock; the operation is then observed, in {@code pg_locks}, queued behind it, and only
 * then is anything else done, so no interleaving depends on timing.
 */
@Import(OperatorMfaTestConfig.class)
class IdentityLockOrderIntegrationTests extends IdentityIntegrationTest {

	private static final long PROVISIONING_KEY = 0x4241_4b45_4144_4d4eL;

	private static final String ADMIN_PHONE = "+8801711000401";

	private static final String ADMIN_PASSWORD = "first-admin-password-1";

	@Autowired
	private AuthService auth;

	@Autowired
	private AdminProvisioningService provisioning;

	@Autowired
	private OperatorFactors factors;

	private UUID adminId;

	@Autowired
	private DataSource dataSource;

	@Test
	void aSignInWhoseProofWentStaleBeforeItsLockIsRefused() throws Exception {
		// Each change lands after the password was verified and before the account lock is granted.
		List<List<String>> changes = List.of(List.of("UPDATE users SET enabled = false WHERE phone = ?"),
				List.of("UPDATE users SET role = 'ADMIN' WHERE phone = ?"),
				List.of("UPDATE users SET enabled = false WHERE phone = ?",
						"UPDATE users SET enabled = true WHERE phone = ?"),
				List.of("UPDATE users SET security_generation = security_generation + 1 WHERE phone = ?"),
				List.of("UPDATE users SET password_hash = password_hash || 'x' WHERE phone = ?"),
				List.of("UPDATE users SET password_hash = password_hash || 'x' WHERE phone = ?",
						"UPDATE users SET password_hash = left(password_hash, length(password_hash) - 1) WHERE phone = ?"));
		for (List<String> change : changes) {
			String phone = register(phone(), null);
			assertThat(signInBehindTheAccountLock(phone, change)).as("%s", change).isEqualTo("401");
			assertThat(sessions()).as("%s: no session from the stale proof", change).isZero();
			if (change.size() == 1 && (change.get(0).contains("password_hash") || change.get(0).contains("enabled = false"))) {
				// The account really was disabled or its password replaced: a fresh sign-in is refused too.
				assertThat(outcome(() -> auth.login(new LoginRequest(phone, PASSWORD)))).isEqualTo("401");
			}
			else if (change.get(0).contains("role = 'ADMIN'")) {
				// The promoted account is an administrator with no authenticator: its password gets no session.
				assertThat(outcome(() -> auth.login(new LoginRequest(phone, PASSWORD)))).isEqualTo("API 403");
			}
			else {
				assertThat(auth.login(new LoginRequest(phone, PASSWORD))).as("%s: a fresh sign-in", change)
					.isInstanceOf(AuthSession.class);
			}
			jdbc.execute("TRUNCATE users CASCADE");
		}
	}

	@Test
	void aSignInWithNothingChangedMeanwhileSucceeds() throws Exception {
		String phone = register(phone(), null);
		assertThat(signInBehindTheAccountLock(phone, List.of("UPDATE users SET full_name = 'Renamed' WHERE phone = ?")))
			.isInstanceOf(AuthSession.class);
	}

	@Test
	void refreshReuseAndLogoutLockTheAccountBeforeTheFamily() throws Exception {
		String phone = register(phone(), null);
		Session session = login(phone, PASSWORD);
		UUID account = idOf(phone);
		UUID family = familyOf(session.refreshToken());

		String successor = (String) whileHolding(IdentityLocks.ACCOUNT_LOCK_CLASS, account,
				() -> refreshOwnSession(session.refreshToken()).refreshToken(),
				() -> assertThat(isFree(IdentityLocks.FAMILY_LOCK_CLASS, family)).isTrue());
		assertThat(successor).isNotBlank();
		assertThat(whileHolding(IdentityLocks.ACCOUNT_LOCK_CLASS, account,
				() -> refreshOwnSession(session.refreshToken()),
				() -> assertThat(isFree(IdentityLocks.FAMILY_LOCK_CLASS, family)).isTrue()))
			.as("the replayed token")
			.isEqualTo("401");
		assertThat(liveTokens()).isZero();

		Session other = login(phone, PASSWORD);
		UUID otherFamily = familyOf(other.refreshToken());
		whileHolding(IdentityLocks.ACCOUNT_LOCK_CLASS, account, () -> {
			auth.revokeSession(null, other.refreshToken());
			return "LOGGED_OUT";
		}, () -> assertThat(isFree(IdentityLocks.FAMILY_LOCK_CLASS, otherFamily)).isTrue());
		assertThat(liveTokens()).isZero();
	}

	@Test
	void aRefreshWaitingForItsFamilyAlreadyHoldsTheAccount() throws Exception {
		String phone = register(phone(), null);
		Session session = login(phone, PASSWORD);
		UUID account = idOf(phone);

		whileHolding(IdentityLocks.FAMILY_LOCK_CLASS, familyOf(session.refreshToken()),
				() -> refreshOwnSession(session.refreshToken()).refreshToken(),
				() -> assertThat(isFree(IdentityLocks.ACCOUNT_LOCK_CLASS, account)).isFalse());
	}

	@Test
	void aStatusChangeLocksProvisioningThenBothAccountsThenTheFamilies() throws Exception {
		UUID admin = admin();
		String phone = register(phone(), null);
		Session session = login(phone, PASSWORD);
		UUID target = idOf(phone);
		UUID family = familyOf(session.refreshToken());

		whileHolding(IdentityLocks.ACCOUNT_LOCK_CLASS, target, () -> disable(phone), () -> {
			assertThat(provisioningIsFree()).isFalse();
			assertThat(isFree(IdentityLocks.FAMILY_LOCK_CLASS, family)).isTrue();
		});
		provisioning.enableAccount(op(), phone, "Phone recovered");

		Session again = login(phone, PASSWORD);
		whileHolding(IdentityLocks.FAMILY_LOCK_CLASS, familyOf(again.refreshToken()), () -> disable(phone), () -> {
			assertThat(provisioningIsFree()).isFalse();
			assertThat(isFree(IdentityLocks.ACCOUNT_LOCK_CLASS, admin)).as("the provisioner").isFalse();
			assertThat(isFree(IdentityLocks.ACCOUNT_LOCK_CLASS, target)).as("the target").isFalse();
		});
		assertThat(liveTokens()).isZero();
	}

	@Test
	void additionalProvisioningLocksTheProvisionersAccount() throws Exception {
		UUID admin = admin();

		whileHolding(IdentityLocks.ACCOUNT_LOCK_CLASS, admin,
				() -> provisioning.provisionAdditionalAdmin(op(), "Second Admin", PhoneNumber.of("+8801711000402"), null,
						"second-admin-password"),
				() -> assertThat(provisioningIsFree()).isFalse());

		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class))
			.isEqualTo(2);
	}

	@Test
	void aSignInOrRefreshArrivingDuringADisableGetsNothing() throws Exception {
		admin();
		String phone = register(phone(), null);
		Session session = login(phone, PASSWORD);
		UUID target = idOf(phone);

		ExecutorService pool = Executors.newFixedThreadPool(3);
		try {
			List<Future<Object>> outcomes = new ArrayList<>();
			// The disable stops at the family lock, holding the account.
			Held held = hold(IdentityLocks.FAMILY_LOCK_CLASS, familyOf(session.refreshToken()));
			try {
				outcomes.add(pool.submit(() -> outcome(() -> disable(phone))));
				awaitWaiting(IdentityLocks.FAMILY_LOCK_CLASS, familyOf(session.refreshToken()), 1);
				outcomes.add(pool.submit(() -> outcome(() -> auth.login(new LoginRequest(phone, PASSWORD)))));
				outcomes.add(pool.submit(() -> outcome(() -> refreshOwnSession(session.refreshToken()))));
				awaitWaiting(IdentityLocks.ACCOUNT_LOCK_CLASS, target, 2);
			}
			finally {
				held.release();
			}
			assertThat(outcomes.get(0).get(30, TimeUnit.SECONDS)).isEqualTo("DISABLED");
			assertThat(outcomes.get(1).get(30, TimeUnit.SECONDS)).isEqualTo("401");
			assertThat(outcomes.get(2).get(30, TimeUnit.SECONDS)).isEqualTo("401");
		}
		finally {
			pool.shutdownNow();
		}
		assertThat(liveTokens()).isZero();
	}

	/** Whatever order they land in: no deadlock, only successes and 401s, and nothing left alive. */
	@Test
	void signInRefreshReplayLogoutAndDisableTogetherNeverDeadlockOrLeaveASession() throws Exception {
		admin();
		String phone = register(phone(), null);
		for (int round = 0; round < 10; round++) {
			Session session = login(phone, PASSWORD);
			String spent = session.refreshToken();
			String current = refreshOwnSession(spent).refreshToken();
			Session leaving = login(phone, PASSWORD);

			List<Object> outcomes = together(List.of(() -> refreshOwnSession(current), () -> refreshOwnSession(spent),
					() -> auth.login(new LoginRequest(phone, PASSWORD)), () -> {
						auth.revokeSession(null, leaving.refreshToken());
						return "LOGGED_OUT";
					}, () -> disable(phone)));

			assertThat(outcomes).as("round %d", round)
				.allMatch(o -> o instanceof AuthSession || o.equals("401") || o.equals("LOGGED_OUT")
						|| o.equals("DISABLED"));
			assertThat(liveTokens()).as("round %d: live tokens after the disable", round).isZero();
			provisioning.enableAccount(op(), phone, "Next round");
		}
	}

	// ------------------------------------------------------------------ helpers

	private Object signInBehindTheAccountLock(String phone, List<String> changes) throws Exception {
		return whileHolding(IdentityLocks.ACCOUNT_LOCK_CLASS, idOf(phone),
				() -> auth.login(new LoginRequest(phone, PASSWORD)), () -> changes.forEach(c -> jdbc.update(c, phone)));
	}

	/**
	 * Holds one advisory lock, starts the operation, waits until it is queued behind the lock, runs
	 * {@code meanwhile}, releases, and returns the operation's outcome.
	 */
	private Object whileHolding(int lockClass, UUID id, Callable<?> operation, Runnable meanwhile) throws Exception {
		ExecutorService pool = Executors.newSingleThreadExecutor();
		try {
			Future<Object> result;
			Held held = hold(lockClass, id);
			try {
				result = pool.submit(() -> outcome(operation));
				awaitWaiting(lockClass, id, 1);
				meanwhile.run();
			}
			finally {
				held.release();
			}
			return result.get(30, TimeUnit.SECONDS);
		}
		finally {
			pool.shutdownNow();
		}
	}

	private static List<Object> together(List<Callable<?>> operations) throws Exception {
		ExecutorService pool = Executors.newFixedThreadPool(operations.size());
		try {
			CountDownLatch start = new CountDownLatch(1);
			List<Future<Object>> futures = operations.stream().map(operation -> pool.submit(() -> {
				start.await();
				return outcome(operation);
			})).toList();
			start.countDown();
			List<Object> results = new ArrayList<>();
			for (Future<Object> future : futures) {
				results.add(future.get(30, TimeUnit.SECONDS));
			}
			return results;
		}
		finally {
			pool.shutdownNow();
		}
	}

	/** The result, "401" for the service's own refusal, or the root cause of anything else. */
	private static Object outcome(Callable<?> operation) {
		try {
			return operation.call();
		}
		catch (ApiException ex) {
			return ex.status().value() == 401 ? "401" : "API " + ex.status().value();
		}
		catch (Exception ex) {
			Throwable root = ex;
			while (root.getCause() != null) {
				root = root.getCause();
			}
			return root.getClass().getSimpleName() + ": " + root.getMessage();
		}
	}

	/** A lock held by a transaction of the test's own; releasing commits it away. */
	private record Held(Connection connection) {

		void release() throws SQLException {
			try (connection) {
				connection.commit();
				connection.setAutoCommit(true);
			}
		}

	}

	private Held hold(int lockClass, UUID id) throws SQLException {
		Connection connection = dataSource.getConnection();
		connection.setAutoCommit(false);
		try (PreparedStatement lock = connection.prepareStatement("SELECT pg_advisory_xact_lock(?, ?)")) {
			lock.setInt(1, lockClass);
			lock.setInt(2, id.hashCode());
			lock.execute();
		}
		return new Held(connection);
	}

	private void awaitWaiting(int lockClass, UUID id, int expected) {
		long deadline = System.nanoTime() + Duration.ofSeconds(30).toNanos();
		Integer waiting = 0;
		while (System.nanoTime() < deadline) {
			waiting = jdbc.queryForObject("""
					SELECT count(*) FROM pg_locks
					WHERE locktype = 'advisory' AND objsubid = 2 AND classid::bigint = ? AND objid::bigint = ?
					  AND NOT granted""", Integer.class, lockClass, Integer.toUnsignedLong(id.hashCode()));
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
		fail("Expected " + expected + " waiting for lock class " + lockClass + ", saw " + waiting);
	}

	/** Whether nobody holds the lock; the attempt releases it again at once. */
	private boolean isFree(int lockClass, UUID id) {
		return jdbc.queryForObject("SELECT pg_try_advisory_xact_lock(?, ?)", Boolean.class, lockClass, id.hashCode());
	}

	private boolean provisioningIsFree() {
		return jdbc.queryForObject("SELECT pg_try_advisory_xact_lock(?)", Boolean.class, PROVISIONING_KEY);
	}

	/** The bootstrap administrator, enrolled with a real factor so that it can authorize commands. */
	private UUID admin() {
		adminId = provisioning.provisionFirstAdmin("Store Admin", PhoneNumber.of(ADMIN_PHONE), null, ADMIN_PASSWORD);
		factors.enroll(adminId);
		return adminId;
	}

	/** The administrator as an authorizer, with the next unused one-time code. */
	private PrivilegedOperator op() {
		return factors.operator(ADMIN_PHONE, ADMIN_PASSWORD, adminId);
	}

	private String disable(String phone) {
		provisioning.disableAccount(op(), phone, "Phone reported stolen");
		return "DISABLED";
	}

	private UUID idOf(String phone) {
		return jdbc.queryForObject("SELECT id FROM users WHERE phone = ?", UUID.class, phone);
	}

	private UUID familyOf(String refreshToken) {
		return jdbc.queryForObject("SELECT family_id FROM refresh_tokens WHERE token_hash = ?", UUID.class,
				OpaqueTokens.sha256Hex(refreshToken));
	}

	private int sessions() {
		return jdbc.queryForObject("SELECT count(*) FROM refresh_tokens", Integer.class);
	}

	private int liveTokens() {
		return jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE used_at IS NULL AND revoked_at IS NULL",
				Integer.class);
	}

	private int status(String path, String accessToken) {
		try {
			return mockMvc.perform(get(path).header(HttpHeaders.AUTHORIZATION, "Bearer " + accessToken))
				.andReturn()
				.getResponse()
				.getStatus();
		}
		catch (Exception ex) {
			throw new AssertionError(ex);
		}
	}

}
