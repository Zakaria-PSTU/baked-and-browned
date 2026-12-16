package com.bakedandbrowned.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import javax.sql.DataSource;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MvcResult;

import com.bakedandbrowned.common.web.ApiException;
import com.bakedandbrowned.identity.lock.IdentityLocks;
import com.bakedandbrowned.identity.service.AuthService;
import com.bakedandbrowned.identity.service.OpaqueTokens;

import jakarta.servlet.http.Cookie;

/**
 * Two simultaneous refreshes with the same token: the row lock serializes them, so exactly one
 * rotates and the other is treated as reuse, which revokes the family (including the successor
 * the winner just received). Never two live successors.
 * <p>
 * It also pins the session-family revocation guarantees of logout. Where an interleaving matters, the
 * first transaction is paused at a gate (a test-only trigger in the throwaway test database waits for
 * an advisory lock the test holds) and {@code pg_locks} shows what the second one is waiting for, so
 * no outcome depends on timing.
 */
class RefreshConcurrencyIntegrationTests extends IdentityIntegrationTest {

	@Autowired
	private AuthService auth;

	@Test
	void concurrentRefreshesOfOneTokenNeverForkTheFamily() throws Exception {
		Session session = login(register(phone(), null), PASSWORD);
		int threads = 4;
		CountDownLatch start = new CountDownLatch(1);
		List<Future<Boolean>> outcomes = new ArrayList<>();
		try (ExecutorService pool = Executors.newFixedThreadPool(threads)) {
			for (int i = 0; i < threads; i++) {
				outcomes.add(pool.submit(() -> {
					start.await();
					try {
						refreshOwnSession(session.refreshToken());
						return true;
					}
					catch (ApiException ex) {
						return false;
					}
				}));
			}
			start.countDown();
			int succeeded = 0;
			for (Future<Boolean> outcome : outcomes) {
				if (outcome.get(30, TimeUnit.SECONDS)) {
					succeeded++;
				}
			}
			assertThat(succeeded).isEqualTo(1);
		}

		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens", Integer.class)).isEqualTo(2);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE revoked_at IS NULL", Integer.class))
			.isZero();
		assertThat(jdbc.queryForList("SELECT DISTINCT revoke_reason FROM refresh_tokens", String.class))
			.containsExactly("REUSE_DETECTED");
	}

	/** A test-only advisory key; the identity locks use other keys ({@link IdentityLocks}). */
	private static final long GATE_KEY = 0x5141_0001L;

	private static final int RACE_ROUNDS = 40;

	@Autowired
	private DataSource dataSource;

	@AfterEach
	void dropGate() {
		jdbc.execute("DROP TRIGGER IF EXISTS qa_gate ON refresh_tokens");
		jdbc.execute("DROP FUNCTION IF EXISTS qa_gate()");
	}

	// ------------------------------------------------------------------ logout against refresh

	@Test
	void aRefreshHoldingTheLocksCommitsFirstAndTheLogoutThenRevokesItsSuccessor() throws Exception {
		String phone = register(phone(), null);
		Session target = login(phone, PASSWORD);
		List<Session> bystanders = bystanders(phone);
		UUID family = familyOf(target.refreshToken());
		UUID userId = userOf(family);
		gate("BEFORE INSERT", "true");

		try (ExecutorService pool = Executors.newFixedThreadPool(2); Gate gate = new Gate()) {
			Future<String> refresh = pool.submit(() -> refreshOwnSession(target.refreshToken()).refreshToken());
			awaitPausedAtGate();
			Future<String> logout = pool.submit(outcome(() -> auth.revokeSession(null, target.refreshToken())));
			awaitSecondWaitingForTheAccount(userId, family);
			gate.open();

			String successor = refresh.get(30, TimeUnit.SECONDS);
			assertThat(logout.get(30, TimeUnit.SECONDS)).isEqualTo("OK");
			dropGate();
			assertThat(rows(family)).isEqualTo(2);
			assertRevoked(family, "LOGOUT");
			assertThat(attempt(() -> refreshOwnSession(successor))).isEqualTo("401");
			assertThat(attempt(() -> refreshOwnSession(target.refreshToken()))).isEqualTo("401");
		}
		assertUntouched(bystanders);
	}

	@Test
	void aLogoutHoldingTheLocksCommitsFirstAndTheRefreshIsRefused() throws Exception {
		String phone = register(phone(), null);
		Session target = login(phone, PASSWORD);
		List<Session> bystanders = bystanders(phone);
		UUID family = familyOf(target.refreshToken());
		UUID userId = userOf(family);
		gate("BEFORE UPDATE", "NEW.revoke_reason = 'LOGOUT'");

		try (ExecutorService pool = Executors.newFixedThreadPool(2); Gate gate = new Gate()) {
			Future<String> logout = pool.submit(outcome(() -> auth.revokeSession(null, target.refreshToken())));
			awaitPausedAtGate();
			Future<String> refresh = pool.submit(outcome(() -> refreshOwnSession(target.refreshToken())));
			awaitSecondWaitingForTheAccount(userId, family);
			gate.open();

			assertThat(logout.get(30, TimeUnit.SECONDS)).isEqualTo("OK");
			assertThat(refresh.get(30, TimeUnit.SECONDS)).isEqualTo("401");
		}
		dropGate();
		assertThat(rows(family)).as("no successor was issued").isEqualTo(1);
		assertRevoked(family, "LOGOUT");
		assertUntouched(bystanders);
	}

	/** No gate and no sleep: both calls start together, and either may win. */
	@Test
	void refreshAndLogoutStartedTogetherNeverLeaveAnActiveSuccessor() throws Exception {
		String phone = register(phone(), null);
		List<Session> bystanders = bystanders(phone);
		int rotatedFirst = 0;
		for (int round = 0; round < RACE_ROUNDS; round++) {
			Session target = login(phone, PASSWORD);
			UUID family = familyOf(target.refreshToken());
			CountDownLatch start = new CountDownLatch(1);
			try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
				Future<String> refresh = pool.submit(() -> {
					start.await();
					try {
						return refreshOwnSession(target.refreshToken()).refreshToken();
					}
					catch (ApiException ex) {
						// Only the refusal of a revoked session; any other status is a failure.
						if (ex.status().value() != 401) {
							throw ex;
						}
						return null;
					}
				});
				Future<String> logout = pool.submit(() -> {
					start.await();
					return outcome(() -> auth.revokeSession(null, target.refreshToken())).call();
				});
				start.countDown();
				String successor = refresh.get(30, TimeUnit.SECONDS);
				assertThat(logout.get(30, TimeUnit.SECONDS)).as("round %d", round).isEqualTo("OK");
				assertRevoked(family, "LOGOUT");
				if (successor != null) {
					rotatedFirst++;
					assertThat(attempt(() -> refreshOwnSession(successor))).as("round %d", round).isEqualTo("401");
				}
			}
		}
		System.out.println("[r1a] unforced rounds=%d refreshCommittedFirst=%d logoutCommittedFirst=%d"
			.formatted(RACE_ROUNDS, rotatedFirst, RACE_ROUNDS - rotatedFirst));
		assertUntouched(bystanders);
	}

	// ------------------------------------------------------------------ logout with a spent token

	@Test
	void logoutWithASpentTokenRevokesItsWholeFamily() throws Exception {
		String phone = register(phone(), null);
		Session target = login(phone, PASSWORD);
		List<Session> bystanders = bystanders(phone);
		UUID family = familyOf(target.refreshToken());
		String second = refreshOwnSession(target.refreshToken()).refreshToken();
		String third = refreshOwnSession(second).refreshToken();

		assertThat(logout(target, "pair", "pair").getResponse().getStatus()).isEqualTo(204);

		assertThat(rows(family)).isEqualTo(3);
		assertRevoked(family, "LOGOUT");
		assertThat(attempt(() -> refreshOwnSession(third))).isEqualTo("401");
		assertUntouched(bystanders);
	}

	@Test
	void logoutWithASpentTokenAlsoRevokesASuccessorStillBeingIssued() throws Exception {
		String phone = register(phone(), null);
		Session target = login(phone, PASSWORD);
		List<Session> bystanders = bystanders(phone);
		UUID family = familyOf(target.refreshToken());
		UUID userId = userOf(family);
		String current = refreshOwnSession(target.refreshToken()).refreshToken();
		gate("BEFORE INSERT", "true");

		try (ExecutorService pool = Executors.newFixedThreadPool(2); Gate gate = new Gate()) {
			Future<String> refresh = pool.submit(() -> refreshOwnSession(current).refreshToken());
			awaitPausedAtGate();
			Future<String> logout = pool.submit(outcome(() -> auth.revokeSession(null, target.refreshToken())));
			awaitSecondWaitingForTheAccount(userId, family);
			gate.open();

			String successor = refresh.get(30, TimeUnit.SECONDS);
			assertThat(logout.get(30, TimeUnit.SECONDS)).isEqualTo("OK");
			dropGate();
			assertRevoked(family, "LOGOUT");
			assertThat(attempt(() -> refreshOwnSession(successor))).isEqualTo("401");
		}
		assertUntouched(bystanders);
	}

	// ------------------------------------------------------------------ concurrent logouts, other sessions

	@Test
	void concurrentLogoutsOfOneFamilyBothSucceedAndRevokeItOnce() throws Exception {
		String phone = register(phone(), null);
		Session target = login(phone, PASSWORD);
		List<Session> bystanders = bystanders(phone);
		UUID family = familyOf(target.refreshToken());
		UUID userId = userOf(family);
		String current = refreshOwnSession(target.refreshToken()).refreshToken();
		gate("BEFORE UPDATE", "NEW.revoke_reason = 'LOGOUT'");

		try (ExecutorService pool = Executors.newFixedThreadPool(2); Gate gate = new Gate()) {
			// One with the current token, one with the spent one.
			Future<String> first = pool.submit(outcome(() -> auth.revokeSession(null, current)));
			awaitPausedAtGate();
			Future<String> second = pool.submit(outcome(() -> auth.revokeSession(null, target.refreshToken())));
			awaitSecondWaitingForTheAccount(userId, family);
			gate.open();

			assertThat(first.get(30, TimeUnit.SECONDS)).isEqualTo("OK");
			assertThat(second.get(30, TimeUnit.SECONDS)).isEqualTo("OK");
		}
		dropGate();
		assertRevoked(family, "LOGOUT");
		assertThat(jdbc.queryForObject("SELECT count(DISTINCT revoked_at) FROM refresh_tokens WHERE family_id = ?",
				Integer.class, family))
			.as("the second logout rewrote nothing")
			.isEqualTo(1);
		assertUntouched(bystanders);
	}

	/** Families of one account share the account lock: the other family waits, then is unaffected. */
	@Test
	void aLogoutOfAnotherFamilyWaitsForTheAccountAndRevokesOnlyItsOwn() throws Exception {
		String phone = register(phone(), null);
		Session refreshed = login(phone, PASSWORD);
		Session loggedOut = login(phone, PASSWORD);
		UUID keptFamily = familyOf(refreshed.refreshToken());
		UUID endedFamily = familyOf(loggedOut.refreshToken());
		UUID userId = userOf(keptFamily);
		gate("BEFORE INSERT", "true");

		try (ExecutorService pool = Executors.newFixedThreadPool(2); Gate gate = new Gate()) {
			Future<String> refresh = pool.submit(() -> refreshOwnSession(refreshed.refreshToken()).refreshToken());
			awaitPausedAtGate();
			Future<String> logout = pool.submit(outcome(() -> auth.revokeSession(null, loggedOut.refreshToken())));
			awaitUntil(() -> advisory(IdentityLocks.ACCOUNT_LOCK_CLASS, userId, false) == 1);
			assertThat(advisory(IdentityLocks.FAMILY_LOCK_CLASS, endedFamily, true)
					+ advisory(IdentityLocks.FAMILY_LOCK_CLASS, endedFamily, false))
				.as("no family lock is requested before the account lock is held")
				.isZero();
			gate.open();

			String successor = refresh.get(30, TimeUnit.SECONDS);
			assertThat(logout.get(30, TimeUnit.SECONDS)).isEqualTo("OK");
			dropGate();
			assertRevoked(endedFamily, "LOGOUT");
			assertThat(revoked(keptFamily)).isZero();
			assertThat(attempt(() -> refreshOwnSession(successor))).isEqualTo("OK");
		}
	}

	// ------------------------------------------------------------------ access tokens

	@Test
	void aRevokedAdministratorSessionReachesNoProtectedResource() throws Exception {
		String phone = register(phone(), null);
		jdbc.update("UPDATE users SET role = 'ADMIN' WHERE phone = ?", phone);
		Session target = signedInAdmin(phone);
		Session other = signedInAdmin(phone);
		MvcResult rotation = mockMvc.perform(refreshRequest(target)).andReturn();
		assertThat(rotation.getResponse().getStatus()).isEqualTo(200);
		Session next = Session.from(rotation, json);
		for (Session session : List.of(target, next, other)) {
			assertThat(status("/api/v1/admin/orders", session)).isEqualTo(200);
		}

		assertThat(logout(next, next.xsrfToken(), next.xsrfToken()).getResponse().getStatus())
			.isEqualTo(204);

		for (Session session : List.of(target, next)) {
			assertThat(status("/api/v1/admin/orders", session)).isEqualTo(401);
			assertThat(status("/api/v1/admin/dashboard/summary", session)).isEqualTo(401);
			assertThat(status("/api/v1/auth/me", session)).isEqualTo(401);
		}
		assertThat(mockMvc.perform(refreshRequest(next)).andReturn().getResponse().getStatus()).isEqualTo(401);
		assertThat(status("/api/v1/admin/orders", other)).isEqualTo(200);
		assertThat(mockMvc.perform(refreshRequest(other)).andReturn().getResponse().getStatus()).isEqualTo(200);
	}

	// ------------------------------------------------------------------ what a client can rely on

	@Test
	void eachSessionOfOneUserHasItsOwnIdWhichSurvivesRotation() throws Exception {
		String phone = register(phone(), null);
		Session first = login(phone, PASSWORD);
		Session second = login(phone, PASSWORD);
		Session rotated = Session.from(mockMvc.perform(refreshRequest(first)).andReturn(), json);

		assertThat(sid(first)).isEqualTo(familyOf(first.refreshToken()).toString()).isEqualTo(sid(rotated));
		assertThat(sid(second)).isNotEqualTo(sid(first));
		assertThat(second.body().get("user")).isEqualTo(first.body().get("user"));
		// ADR-0038: the response names the session, the same one as the access token's claim.
		assertThat(first.body().propertyNames()).containsExactlyInAnyOrder("accessToken", "tokenType", "expiresIn",
				"user", "sessionId", "revokedSessionIds", "sweepComplete");
		assertThat(rotated.body().propertyNames()).containsExactlyInAnyOrder("accessToken", "tokenType", "expiresIn",
				"user", "sessionId");
		for (Session session : List.of(first, second, rotated)) {
			assertThat(session.body().get("sessionId").asString()).isEqualTo(sid(session));
		}
		assertThat(rotated.xsrfToken()).as("the CSRF value changes with every rotation").isNotEqualTo(first.xsrfToken());
	}

	@Test
	void aLogoutCarryingAnEarlierSessionsCsrfValueCannotEndTheNewerSessionInTheJar() throws Exception {
		String phone = register(phone(), null);
		Session older = login(phone, PASSWORD);
		Session newer = login(phone, PASSWORD);

		// A late retry: the header remembers the older session, the browser sends the newer cookies.
		MvcResult result = logout(newer, newer.xsrfToken(), older.xsrfToken());

		assertThat(result.getResponse().getStatus()).isEqualTo(403);
		assertThat(result.getResponse().getHeaders(HttpHeaders.SET_COOKIE)).isEmpty();
		assertThat(revoked(familyOf(newer.refreshToken()))).isZero();
		assertThat(revoked(familyOf(older.refreshToken()))).isZero();
	}

	@Test
	void logoutAndRefusedRefreshClearOnlyTheirOwnSessionsCookie() throws Exception {
		String phone = register(phone(), null);
		Session older = login(phone, PASSWORD);
		Session newer = login(phone, PASSWORD);

		// Sent for the older session, answered at any later time: nothing of the newer one is named.
		assertClearsOnly(logout(older, older.xsrfToken(), older.xsrfToken()), 204, older);
		assertClearsOnly(mockMvc.perform(refreshRequest(older)).andReturn(), 401, older);
		// An unknown token confirms nothing and clears nothing.
		MvcResult unknown = logout(new Session(newer.accessToken(), "unknown-token", "pair", null), "pair", "pair");
		assertThat(unknown.getResponse().getStatus()).isEqualTo(401);
		assertThat(unknown.getResponse().getHeaders(HttpHeaders.SET_COOKIE)).isEmpty();
		assertThat(revoked(familyOf(newer.refreshToken()))).isZero();
	}

	// ------------------------------------------------------------------ helpers

	/** Another session of the same user and a session of another user. */
	private List<Session> bystanders(String phone) throws Exception {
		return List.of(login(phone, PASSWORD), login(register(phone(), null), PASSWORD));
	}

	private void assertUntouched(List<Session> sessions) throws Exception {
		for (Session session : sessions) {
			assertThat(revoked(familyOf(session.refreshToken()))).as("revoked rows of a bystander").isZero();
			assertThat(status("/api/v1/orders", session)).isEqualTo(200);
			assertThat(attempt(() -> refreshOwnSession(session.refreshToken()))).isEqualTo("OK");
		}
	}

	private UUID familyOf(String refreshToken) {
		return jdbc.queryForObject("SELECT family_id FROM refresh_tokens WHERE token_hash = ?", UUID.class,
				OpaqueTokens.sha256Hex(refreshToken));
	}

	private UUID userOf(UUID familyId) {
		return jdbc.queryForObject("SELECT DISTINCT user_id FROM refresh_tokens WHERE family_id = ?", UUID.class,
				familyId);
	}

	private int rows(UUID familyId) {
		return jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE family_id = ?", Integer.class, familyId);
	}

	private int revoked(UUID familyId) {
		return jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE family_id = ? AND revoked_at IS NOT NULL",
				Integer.class, familyId);
	}

	/** Every row of the family, spent or not, is revoked for this reason. */
	private void assertRevoked(UUID familyId, String reason) {
		assertThat(revoked(familyId)).isEqualTo(rows(familyId)).isPositive();
		assertThat(jdbc.queryForList("SELECT DISTINCT revoke_reason FROM refresh_tokens WHERE family_id = ?",
				String.class, familyId))
			.containsExactly(reason);
	}

	private int status(String path, Session session) throws Exception {
		return mockMvc.perform(get(path).header(HttpHeaders.AUTHORIZATION, session.bearer()))
			.andReturn()
			.getResponse()
			.getStatus();
	}

	/** {@code POST /auth/logout} with the cookies a browser would hold and the header a page chose. */
	private MvcResult logout(Session session, String xsrfCookie, String xsrfHeader) throws Exception {
		return mockMvc
			.perform(post("/api/v1/auth/logout").with(fromNewIp())
				.header("Origin", ORIGIN)
				.header("X-CSRF-Token", xsrfHeader)
				.header("X-Session-Id", session.sessionId())
				.cookie(session.refreshCookie(), new Cookie("XSRF-TOKEN", xsrfCookie)))
			.andReturn();
	}

	private static void assertClearsOnly(MvcResult result, int expectedStatus, Session session) {
		assertThat(result.getResponse().getStatus()).isEqualTo(expectedStatus);
		String name = session.refreshCookie().getName();
		assertThat(result.getResponse().getHeaders(HttpHeaders.SET_COOKIE)).singleElement()
			.asString()
			.startsWith(name + "=;")
			.contains("Max-Age=0");
	}

	private String sid(Session session) {
		byte[] payload = Base64.getUrlDecoder().decode(session.accessToken().split("\\.")[1]);
		return json.readTree(new String(payload, StandardCharsets.UTF_8)).get("sid").asString();
	}

	/** "OK", "401" for the service's refusal; anything else (a deadlock included) fails the future. */
	private static String attempt(Callable<?> call) throws Exception {
		try {
			call.call();
			return "OK";
		}
		catch (ApiException ex) {
			if (ex.status().value() != 401) {
				throw ex;
			}
			return "401";
		}
	}

	private static Callable<String> outcome(Runnable call) {
		return () -> attempt(Executors.callable(call));
	}

	private static Callable<String> outcome(Callable<?> call) {
		return () -> attempt(call);
	}

	/** Pauses the writing transaction at this trigger point for as long as a {@link Gate} is closed. */
	private void gate(String timing, String condition) {
		jdbc.execute("""
				CREATE FUNCTION qa_gate() RETURNS trigger LANGUAGE plpgsql AS $$
				BEGIN PERFORM pg_advisory_xact_lock(%d); RETURN NEW; END $$""".formatted(GATE_KEY));
		jdbc.execute("CREATE TRIGGER qa_gate %s ON refresh_tokens FOR EACH ROW WHEN (%s) EXECUTE FUNCTION qa_gate()"
			.formatted(timing, condition));
	}

	/** Closed from construction until {@link #open} (or close, so a failing test never hangs). */
	private final class Gate implements AutoCloseable {

		private final Connection connection;

		Gate() throws SQLException {
			connection = dataSource.getConnection();
			connection.setAutoCommit(false);
			try (Statement statement = connection.createStatement()) {
				statement.execute("SELECT pg_advisory_xact_lock(" + GATE_KEY + ")");
			}
		}

		void open() throws SQLException {
			connection.rollback();
		}

		@Override
		public void close() throws SQLException {
			try (connection) {
				connection.rollback();
				connection.setAutoCommit(true);
			}
		}

	}

	private void awaitPausedAtGate() throws InterruptedException {
		awaitUntil(() -> jdbc.queryForObject("""
				SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 1
				AND classid::bigint = 0 AND objid::bigint = ? AND NOT granted""", Integer.class, GATE_KEY) == 1);
	}

	/**
	 * The first transaction holds the account and family locks; the second waits for the account lock
	 * and has not asked for the family lock: both take account, then family.
	 */
	private void awaitSecondWaitingForTheAccount(UUID userId, UUID familyId) throws InterruptedException {
		awaitUntil(() -> advisory(IdentityLocks.ACCOUNT_LOCK_CLASS, userId, false) == 1);
		assertThat(advisory(IdentityLocks.ACCOUNT_LOCK_CLASS, userId, true)).isEqualTo(1);
		assertThat(advisory(IdentityLocks.FAMILY_LOCK_CLASS, familyId, true)).isEqualTo(1);
		assertThat(advisory(IdentityLocks.FAMILY_LOCK_CLASS, familyId, false)).isZero();
	}

	/** Advisory locks of this class and id that are held ({@code granted}) or waited for. */
	private int advisory(int lockClass, UUID id, boolean granted) {
		return jdbc.queryForObject("""
				SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 2
				AND classid::bigint = ? AND objid::bigint = ? AND granted = ?""", Integer.class, (long) lockClass,
				Integer.toUnsignedLong(id.hashCode()), granted);
	}

	/** Bounded wait for a database state; the pause only spaces the probes. */
	private static void awaitUntil(java.util.function.BooleanSupplier condition) throws InterruptedException {
		long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
		while (!condition.getAsBoolean()) {
			assertThat(System.nanoTime()).as("the expected lock state was not reached").isLessThan(deadline);
			Thread.sleep(10);
		}
	}

}
