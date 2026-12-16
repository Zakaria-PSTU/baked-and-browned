package com.bakedandbrowned.identity.mfa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.UnaryOperator;
import java.util.regex.Pattern;

import javax.sql.DataSource;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.jose.jws.SignatureAlgorithm;
import org.springframework.security.oauth2.jwt.JwsHeader;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.classic.spi.ThrowableProxyUtil;
import ch.qos.logback.core.read.ListAppender;

import com.bakedandbrowned.AdminSessions;
import com.bakedandbrowned.IntegrationTest;
import com.bakedandbrowned.common.security.JwtSigningKey;
import com.bakedandbrowned.common.security.SecurityProperties;
import com.bakedandbrowned.common.web.ApiException;
import com.bakedandbrowned.identity.entity.UserAccount;
import com.bakedandbrowned.identity.lock.IdentityLocks;
import com.bakedandbrowned.identity.service.AccessTokenIssuer;
import com.bakedandbrowned.identity.service.OpaqueTokens;

import jakarta.servlet.http.Cookie;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Mandatory administrator MFA at the HTTP boundary (ADR-0037, slice 8B.2), end to end against the
 * real security chain and PostgreSQL, with a real factor and real one-time codes. The clock and the
 * keyring are test beans of this class's own context; nothing in the application bypasses either.
 */
@IntegrationTest
@Import(AdminMfaLoginIntegrationTests.Config.class)
class AdminMfaLoginIntegrationTests {

	private static final String PASSWORD = "correct horse battery";

	private static final String ORIGIN = "http://localhost:4200";

	private static final byte[] KEYRING = ("active=a\nkey.a=" + MfaTestFiles.newKey()).getBytes(StandardCharsets.UTF_8);

	private static final AtomicInteger SEQUENCE = new AtomicInteger();

	/** Run by the test keyring source each time the application loads the keyring; null for none. */
	private static final AtomicReference<Runnable> KEYRING_LOADED = new AtomicReference<>();

	/** While set, issuing any access token fails with an unexpected ApiException. */
	private static final AtomicBoolean ISSUER_FAILS = new AtomicBoolean();

	@TestConfiguration
	static class Config {

		@Bean
		@Primary
		MutableClock mutableClock() {
			return new MutableClock(Instant.now());
		}

		@Bean
		@Primary
		MfaKeyringSource testKeyrings() {
			return new MfaKeyringSource("") {
				@Override
				MfaKeyring load() {
					MfaKeyring keyring = MfaKeyring.parse(KEYRING.clone());
					Runnable slow = KEYRING_LOADED.get();
					if (slow != null) {
						slow.run(); // the load "takes" whatever time the test gives it, on the test's clock
					}
					return keyring;
				}
			};
		}

		/** Delegates to the real issuer, except while a test makes it fail the way no refusal ever would. */
		@Bean
		@Primary
		AccessTokenIssuer faultableAccessTokenIssuer(JwtEncoder encoder, Clock clock, SecurityProperties properties,
				JwtSigningKey key) {
			return new AccessTokenIssuer(encoder, clock, properties, key) {
				@Override
				public Issued issue(UserAccount user, int tokenVersion, UUID familyId, Instant familyExpiresAt,
						@Nullable UUID mfaFactorGeneration) {
					if (ISSUER_FAILS.get()) {
						throw ApiException.conflict("SIMULATED_FAULT", "A simulated unexpected failure.");
					}
					return super.issue(user, tokenVersion, familyId, familyExpiresAt, mfaFactorGeneration);
				}
			};
		}

	}

	@Autowired
	private MockMvc mockMvc;

	@Autowired
	private JdbcTemplate jdbc;

	@Autowired
	private DataSource dataSource;

	@Autowired
	private JsonMapper json;

	@Autowired
	private MutableClock clock;

	@Autowired
	private AdminTotpStore factors;

	@Autowired
	private TotpSecretCipher cipher;

	@Autowired
	private PasswordEncoder passwordEncoder;

	@Autowired
	private PlatformTransactionManager transactionManager;

	@Autowired
	private JwtEncoder jwtEncoder;

	private final byte[] secret = Totp.newSecret(new SecureRandom());

	private UUID admin;

	private String phone;

	private UUID generation;

	@BeforeEach
	void setUp() {
		reset();
		clock.set(Instant.now().truncatedTo(java.time.temporal.ChronoUnit.SECONDS));
		phone = phone();
		admin = account(phone, "ADMIN");
		generation = enroll(admin);
	}

	@AfterEach
	void reset() {
		KEYRING_LOADED.set(null);
		ISSUER_FAILS.set(false);
		jdbc.execute("TRUNCATE users, audit_events CASCADE");
	}

	// ------------------------------------------------------------------ the 200 / 202 split

	@Test
	void aCustomerStillGetsASessionStraightAway() throws Exception {
		String customerPhone = phone();
		account(customerPhone, "CUSTOMER");

		MvcResult result = login(customerPhone, PASSWORD).expect(200);

		JsonNode body = body(result);
		assertThat(body.get("tokenType").asString()).isEqualTo("Bearer");
		assertThat(body.get("expiresIn").asLong()).isEqualTo(900);
		assertThat(cookies(result)).anyMatch(c -> c.startsWith("bb_rt_")).anyMatch(c -> c.startsWith("XSRF-TOKEN="));
		JsonNode claims = claims(body.get("accessToken").asString());
		assertThat(claims.has("amr")).isFalse();
		assertThat(claims.has("mfa_gen")).isFalse();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE mfa_verified_at IS NOT NULL",
				Integer.class))
			.isZero();
	}

	@Test
	void anEnrolledAdministratorGetsAChallengeAndNoSessionOrCookie() throws Exception {
		MvcResult result = login(phone, PASSWORD).expect(202);

		JsonNode body = body(result);
		assertThat(body.get("mfaRequired").asBoolean()).isTrue();
		assertThat(body.get("challengeToken").asString()).matches("[A-Za-z0-9_-]{43}");
		assertThat(body.get("expiresIn").asLong()).isEqualTo(300);
		assertThat(body.has("accessToken")).isFalse();
		assertThat(cookies(result)).isEmpty();
		assertThat(result.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("no-store");
		assertThat(count("refresh_tokens")).isZero();
		assertThat(jdbc.queryForObject("SELECT token_hash FROM admin_mfa_challenges", String.class))
			.isEqualTo(OpaqueTokens.sha256Hex(body.get("challengeToken").asString()));
	}

	@Test
	void aWrongPasswordIsTheSameGeneric401EvenForAnAdministrator() throws Exception {
		MvcResult result = login(phone, "wrong password!!").expect(401);

		assertThat(body(result).get("code").asString()).isEqualTo("INVALID_CREDENTIALS");
		assertThat(cookies(result)).isEmpty();
		assertThat(count("admin_mfa_challenges")).isZero();
	}

	@Test
	void anAdministratorWithoutAnActiveFactorIsRefusedOnlyAfterTheCorrectPassword() throws Exception {
		String bare = phone();
		account(bare, "ADMIN");
		String pending = phone();
		UUID pendingAdmin = account(pending, "ADMIN");
		UUID pendingGeneration = UUID.randomUUID();
		inTransaction(() -> factors.insertPending(pendingAdmin, pendingGeneration,
				cipher.seal(MfaKeyring.parse(KEYRING.clone()), pendingAdmin, pendingGeneration, secret),
				clock.instant().plusSeconds(600)));

		for (String who : List.of(bare, pending)) {
			MvcResult refused = login(who, PASSWORD).expect(403);
			assertThat(body(refused).get("code").asString()).isEqualTo("MFA_ENROLLMENT_REQUIRED");
			assertThat(cookies(refused)).isEmpty();
			assertThat(body(login(who, "wrong password!!").expect(401)).get("code").asString())
				.isEqualTo("INVALID_CREDENTIALS");
		}
		assertThat(count("refresh_tokens")).isZero();
		assertThat(count("admin_mfa_challenges")).isZero();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM audit_events WHERE action = ? AND reason = 'NOT_ENROLLED'",
				Integer.class, MfaAudit.CHALLENGE_REFUSED))
			.as("the refusal is audited, and the audit survives the 403")
			.isEqualTo(2);
	}

	// ------------------------------------------------------------------ verify

	@Test
	void anAcceptedCodeOpensTheSessionWithAssuranceAndEveryAdminRouteWorks() throws Exception {
		String challenge = challenge();

		MvcResult result = verify(challenge, code()).expect(200);

		JsonNode body = body(result);
		assertThat(cookies(result)).anyMatch(c -> c.startsWith("bb_rt_") && c.contains("HttpOnly"))
			.anyMatch(c -> c.startsWith("XSRF-TOKEN="));
		assertThat(result.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("no-store");
		JsonNode claims = claims(body.get("accessToken").asString());
		assertThat(claims.get("amr").toString()).isEqualTo("[\"pwd\",\"otp\"]");
		assertThat(claims.get("mfa_gen").asString()).isEqualTo(generation.toString());
		assertThat(body.get("expiresIn").asLong()).isEqualTo(claims.get("exp").asLong() - claims.get("iat").asLong())
			.isEqualTo(900);
		Map<String, Object> row = jdbc.queryForMap("SELECT * FROM refresh_tokens");
		assertThat(row).containsEntry("mfa_factor_generation", generation);
		assertThat(row.get("mfa_verified_at")).isNotNull();
		assertThat(jdbc.queryForObject("SELECT consumed_at IS NOT NULL FROM admin_mfa_challenges", Boolean.class))
			.isTrue();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM audit_events WHERE action = ?", Integer.class,
				MfaAudit.SESSION_STARTED))
			.isEqualTo(1);
		String bearer = "Bearer " + body.get("accessToken").asString();
		assertThat(statusOf(get("/api/v1/admin/orders").header(HttpHeaders.AUTHORIZATION, bearer))).isEqualTo(200);
		assertThat(statusOf(get("/api/v1/auth/me").header(HttpHeaders.AUTHORIZATION, bearer))).isEqualTo(200);
	}

	@Test
	void aProofIsAcceptedExactlyOnceEvenWhenRaced() throws Exception {
		String challenge = challenge();
		String code = code();
		ExecutorService pool = Executors.newFixedThreadPool(4);
		List<Integer> statuses = new ArrayList<>();
		try {
			List<Future<Integer>> outcomes = new ArrayList<>();
			for (int i = 0; i < 4; i++) {
				outcomes.add(pool.submit((Callable<Integer>) () -> verify(challenge, code).status()));
			}
			for (Future<Integer> outcome : outcomes) {
				statuses.add(outcome.get(60, TimeUnit.SECONDS));
			}
		}
		finally {
			pool.shutdownNow();
		}
		assertThat(statuses).containsOnly(200, 401);
		assertThat(statuses.stream().filter(s -> s == 200).count()).isEqualTo(1);
		assertThat(count("refresh_tokens")).as("exactly one session").isEqualTo(1);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM audit_events WHERE action = ?", Integer.class,
				MfaAudit.SESSION_STARTED))
			.isEqualTo(1);
	}

	@Test
	void aSpentChallengeAndAReplayedCodeAreRefusedGenerically() throws Exception {
		String challenge = challenge();
		String code = code();
		verify(challenge, code).expect(200);

		MvcResult again = verify(challenge, code).expect(401);
		assertThat(body(again).get("code").asString()).isEqualTo("INVALID_MFA_PROOF");
		assertThat(cookies(again)).isEmpty();

		// A new challenge answered with the code that was just used is a replay of the time step.
		MvcResult replayed = verify(challenge(), code).expect(401);
		assertThat(body(replayed).get("code").asString()).isEqualTo("INVALID_MFA_PROOF");
		assertThat(count("refresh_tokens")).isEqualTo(1);
		assertThat(auditCount(MfaAudit.VERIFICATION_REFUSED, "REPLAYED")).isEqualTo(1);
		assertThat(jdbc.queryForObject("SELECT sum(failed_attempts) FROM admin_mfa_challenges WHERE consumed_at IS NULL",
				Integer.class))
			.as("the replay was counted against the new challenge")
			.isEqualTo(1);
	}

	@Test
	void wrongCodesAreCountedDurablyAndFiveExhaustTheChallenge() throws Exception {
		String challenge = challenge();
		for (int i = 1; i <= 5; i++) {
			MvcResult refused = verify(challenge, wrongCode()).expect(401);
			assertThat(body(refused).get("code").asString()).isEqualTo("INVALID_MFA_PROOF");
			assertThat(cookies(refused)).isEmpty();
			assertThat(jdbc.queryForObject("SELECT failed_attempts FROM admin_mfa_challenges", Integer.class))
				.isEqualTo(i);
		}
		assertThat(jdbc.queryForObject("SELECT invalidated_at IS NOT NULL FROM admin_mfa_challenges", Boolean.class))
			.isTrue();
		assertThat(jdbc.queryForObject("SELECT consecutive_failures FROM admin_mfa_attempt_state", Integer.class))
			.as("the account-wide count is shared with every other path")
			.isEqualTo(5);

		verify(challenge, code()).expect(401);
		assertThat(count("refresh_tokens")).isZero();
		assertThat(auditCount(MfaAudit.VERIFICATION_REFUSED, "INVALID_CODE"))
			.as("each counted refusal keeps its audit record")
			.isEqualTo(5);
	}

	@Test
	void anUnknownOrMalformedProofIsRefusedWithoutWritingAnything() throws Exception {
		MvcResult unknown = verify("not-a-challenge-" + "x".repeat(20), code()).expect(401);
		assertThat(body(unknown).get("code").asString()).isEqualTo("INVALID_MFA_PROOF");
		String live = challenge();
		verify("x".repeat(129), code()).expect(422);
		verify(live, "12345").expect(422);
		verify(live, "1234567").expect(422);
		verify(live, "12345a").expect(422);
		assertThat(jdbc.queryForObject("SELECT failed_attempts FROM admin_mfa_challenges", Integer.class)).isZero();
		assertThat(count("admin_mfa_attempt_state")).isZero();
	}

	@Test
	void theChallengeExpiresAtItsExactEndAndNotBefore() throws Exception {
		String late = challenge();
		clock.advance(Duration.ofMinutes(5));
		assertThat(jdbc.queryForObject("SELECT expires_at = ?::timestamptz FROM admin_mfa_challenges", Boolean.class,
				clock.instant().toString()))
			.as("the clock now stands exactly on the end")
			.isTrue();
		verify(late, code()).expect(401);
		assertThat(count("refresh_tokens")).isZero();
		assertThat(jdbc.queryForObject("SELECT last_accepted_step FROM admin_totp_factors", Long.class))
			.as("an expired challenge never looks at the code")
			.isZero();

		String early = challenge();
		clock.advance(Duration.ofSeconds(299));
		verify(early, code()).expect(200);
	}

	// ------------------------------------------------------------------ expiry while the keyring loads

	@Test
	void aChallengeThatExpiresExactlyWhileTheKeyringLoadsIsRefusedAndSpendsNothing() throws Exception {
		expiresDuringVerification(end -> end);
	}

	@Test
	void aChallengeThatExpiredLongBeforeTheKeyringLoadedIsRefusedAndSpendsNothing() throws Exception {
		expiresDuringVerification(end -> end.plusSeconds(7));
	}

	/**
	 * The challenge is unexpired when the request is read, and over by the time the keyring has loaded
	 * under the account's lock, which is where the code is evaluated. The valid code must not be
	 * consumed, no session may exist, and the same code must still work on a new challenge.
	 */
	private void expiresDuringVerification(UnaryOperator<Instant> clockAfterTheLoad) throws Exception {
		String challenge = challenge();
		Instant end = jdbc.queryForObject("SELECT expires_at FROM admin_mfa_challenges", OffsetDateTime.class)
			.toInstant();
		clock.set(end.minusSeconds(1));
		String code = code();
		AtomicInteger loads = new AtomicInteger();
		KEYRING_LOADED.set(() -> {
			loads.incrementAndGet();
			clock.set(clockAfterTheLoad.apply(end));
		});

		MvcResult refused = verify(challenge, code).expect(401);

		assertThat(body(refused).get("code").asString()).isEqualTo("INVALID_MFA_PROOF");
		assertThat(cookies(refused)).isEmpty();
		assertThat(loads.get()).as("it was alive when the request began: the keyring was loaded once").isEqualTo(1);
		assertThat(count("refresh_tokens")).isZero();
		assertThat(jdbc.queryForObject("SELECT last_accepted_step FROM admin_totp_factors", Long.class))
			.as("the valid time step was not consumed")
			.isZero();
		assertThat(jdbc.queryForObject("""
				SELECT consumed_at IS NULL AND invalidated_at IS NULL AND failed_attempts = 0
				FROM admin_mfa_challenges""", Boolean.class))
			.as("the challenge was neither answered nor charged")
			.isTrue();
		assertThat(count("admin_mfa_attempt_state")).as("no failure was counted against the account").isZero();
		assertThat(auditCount(MfaAudit.CHALLENGE_REFUSED, "EXPIRED")).isEqualTo(1);
		assertThat(auditCount(MfaAudit.VERIFICATION_SUCCEEDED, null)).isZero();
		assertThat(auditCount(MfaAudit.SESSION_STARTED, null)).isZero();

		KEYRING_LOADED.set(null);
		verify(challenge(), code).expect(200);
	}

	@Test
	void aKeyringLoadThatEndsJustBeforeTheEndStillAcceptsAndEveryTimestampIsTheSameInstant() throws Exception {
		String challenge = challenge();
		Instant end = jdbc.queryForObject("SELECT expires_at FROM admin_mfa_challenges", OffsetDateTime.class)
			.toInstant();
		clock.set(end.minusSeconds(2));
		String code = code();
		Instant evaluated = end.minusNanos(1000); // one microsecond, the database's resolution
		KEYRING_LOADED.set(() -> clock.set(evaluated));

		verify(challenge, code).expect(200);

		assertThat(jdbc.queryForObject("SELECT consumed_at FROM admin_mfa_challenges", OffsetDateTime.class)
			.toInstant()).as("consumption").isEqualTo(evaluated);
		assertThat(jdbc.queryForObject("SELECT mfa_verified_at FROM refresh_tokens", OffsetDateTime.class)
			.toInstant()).as("the session's proof time").isEqualTo(evaluated);
		assertThat(jdbc.queryForObject("SELECT last_accepted_step FROM admin_totp_factors", Long.class))
			.as("the step the code belongs to")
			.isEqualTo(Totp.stepAt(end.minusSeconds(2)));
	}

	// ------------------------------------------------------------------ transaction outcomes

	@Test
	void anUnexpectedApiExceptionAfterTheCodeWasAcceptedRollsBackProofChallengeSessionAndAudit() throws Exception {
		String challenge = challenge();
		String code = code();
		ISSUER_FAILS.set(true);

		MvcResult failed = verify(challenge, code).expect(409);

		assertThat(body(failed).get("code").asString()).isEqualTo("SIMULATED_FAULT");
		assertThat(cookies(failed)).isEmpty();
		assertThat(failed.getResponse().getContentAsString()).doesNotContain(challenge).doesNotContain(code);
		assertThat(count("refresh_tokens")).as("no session").isZero();
		assertThat(jdbc.queryForObject("SELECT consumed_at IS NULL AND failed_attempts = 0 FROM admin_mfa_challenges",
				Boolean.class))
			.as("the challenge was not spent")
			.isTrue();
		assertThat(jdbc.queryForObject("SELECT last_accepted_step FROM admin_totp_factors", Long.class))
			.as("the time step was not used up")
			.isZero();
		assertThat(auditCount(MfaAudit.VERIFICATION_SUCCEEDED, null)).as("no success audit").isZero();
		assertThat(auditCount(MfaAudit.SESSION_STARTED, null)).isZero();
		assertThat(count("admin_mfa_attempt_state")).isZero();

		ISSUER_FAILS.set(false);
		verify(challenge, code).expect(200);
		assertThat(auditCount(MfaAudit.VERIFICATION_SUCCEEDED, null)).isEqualTo(1);
		assertThat(auditCount(MfaAudit.SESSION_STARTED, null)).isEqualTo(1);
	}

	@Test
	void anUnexpectedApiExceptionDuringALoginLeavesNoSessionAndNoCookie() throws Exception {
		String customerPhone = phone();
		account(customerPhone, "CUSTOMER");
		ISSUER_FAILS.set(true);

		MvcResult failed = login(customerPhone, PASSWORD).expect(409);

		assertThat(body(failed).get("code").asString()).isEqualTo("SIMULATED_FAULT");
		assertThat(cookies(failed)).isEmpty();
		assertThat(count("refresh_tokens")).as("the refresh token insert was rolled back").isZero();
		ISSUER_FAILS.set(false);
		login(customerPhone, PASSWORD).expect(200);
		assertThat(count("refresh_tokens")).isEqualTo(1);
	}

	@Test
	void aChallengeIsStaleOnceTheAccountChangedWhateverTheChange() throws Exception {
		for (String change : List.of("UPDATE users SET enabled = false WHERE id = ?",
				"UPDATE users SET role = 'CUSTOMER' WHERE id = ?",
				"UPDATE users SET security_generation = security_generation + 1 WHERE id = ?",
				"UPDATE users SET password_hash = password_hash || 'x' WHERE id = ?",
				"UPDATE admin_totp_factors SET generation = gen_random_uuid() WHERE user_id = ?")) {
			String challenge = challenge();
			jdbc.update(change, admin);
			verify(challenge, code()).expect(401);
			assertThat(count("refresh_tokens")).as(change).isZero();
			jdbc.execute("TRUNCATE users CASCADE");
			phone = phone();
			admin = account(phone, "ADMIN");
			generation = enroll(admin);
		}
	}

	@Test
	void aPausedAccountIs429WithRetryAfterAndNothingIsSpent() throws Exception {
		String challenge = challenge();
		jdbc.update("""
				INSERT INTO admin_mfa_attempt_state (user_id, consecutive_failures, cooldown_until)
				VALUES (?, 10, ?::timestamptz)""", admin, clock.instant().plusSeconds(600).toString());

		MvcResult paused = verify(challenge, code()).expect(429);

		assertThat(paused.getResponse().getHeader(HttpHeaders.RETRY_AFTER)).isEqualTo("600");
		assertThat(cookies(paused)).isEmpty();
		assertThat(auditCount(MfaAudit.VERIFICATION_REFUSED, "THROTTLED")).as("the refusal is audited and committed")
			.isEqualTo(1);
		assertThat(jdbc.queryForObject("SELECT failed_attempts FROM admin_mfa_challenges", Integer.class)).isZero();
		clock.advance(Duration.ofSeconds(601));
		verify(challenge(), code()).expect(200);
	}

	@Test
	void verificationIsLimitedPerClientAddressAsWell() throws Exception {
		String ip = newIp();
		for (int i = 0; i < 20; i++) {
			verifyFrom(ip, "unknown-" + i, "000000").expect(401);
		}
		MvcResult limited = verifyFrom(ip, "unknown-21", "000000").expect(429);
		assertThat(Long.parseLong(limited.getResponse().getHeader(HttpHeaders.RETRY_AFTER))).isPositive();
	}

	@Test
	void anAuditOutageRollsEverythingBackAndIssuesNoSessionOrCookie() throws Exception {
		String challenge = challenge();
		String code = code();
		jdbc.execute("CREATE FUNCTION qa_simulated_outage() RETURNS trigger LANGUAGE plpgsql AS $$ "
				+ "BEGIN RAISE EXCEPTION 'simulated audit outage'; END $$");
		jdbc.execute("CREATE TRIGGER qa_simulated_outage BEFORE INSERT ON audit_events FOR EACH ROW WHEN (NEW.action = '"
				+ MfaAudit.SESSION_STARTED + "') EXECUTE FUNCTION qa_simulated_outage()");
		try {
			MvcResult failed = verify(challenge, code).expect(500);
			assertThat(cookies(failed)).isEmpty();
			assertThat(failed.getResponse().getContentAsString()).doesNotContain(challenge).doesNotContain(code);
		}
		finally {
			jdbc.execute("DROP TRIGGER qa_simulated_outage ON audit_events");
			jdbc.execute("DROP FUNCTION qa_simulated_outage()");
		}
		assertThat(count("refresh_tokens")).isZero();
		assertThat(jdbc.queryForObject("SELECT consumed_at IS NULL AND failed_attempts = 0 FROM admin_mfa_challenges",
				Boolean.class))
			.as("the challenge was not spent")
			.isTrue();
		assertThat(jdbc.queryForObject("SELECT last_accepted_step FROM admin_totp_factors", Long.class))
			.as("the time step was not used up")
			.isZero();
		// Once the outage is over the same proof still works.
		verify(challenge, code).expect(200);
	}

	@Test
	void anUnreadableFactorIsRefusedWith503AndNothingIsSpent() throws Exception {
		String challenge = challenge();
		jdbc.update("UPDATE admin_totp_factors SET key_id = 'unknown'");

		MvcResult result = verify(challenge, code()).expect(503);

		assertThat(body(result).get("code").asString()).isEqualTo("MFA_UNAVAILABLE");
		assertThat(cookies(result)).isEmpty();
		assertThat(jdbc.queryForObject("SELECT failed_attempts FROM admin_mfa_challenges", Integer.class)).isZero();
		assertThat(count("refresh_tokens")).isZero();
	}

	// ------------------------------------------------------------------ lock order

	@Test
	void aVerificationQueuesBehindTheAccountLockThenSeesWhatTheHolderChanged() throws Exception {
		for (String change : List.of("UPDATE users SET enabled = false WHERE id = ?",
				"UPDATE users SET role = 'CUSTOMER' WHERE id = ?",
				"UPDATE users SET security_generation = security_generation + 1 WHERE id = ?")) {
			String challenge = challenge();
			assertThat(verifyBehindTheAccountLock(challenge, code(), change)).as(change).isEqualTo(401);
			assertThat(count("refresh_tokens")).as("no session from a challenge that went stale while queued").isZero();
			jdbc.execute("TRUNCATE users CASCADE");
			phone = phone();
			admin = account(phone, "ADMIN");
			generation = enroll(admin);
		}
		// The control: the holder changes nothing, and the queued proof is accepted.
		assertThat(verifyBehindTheAccountLock(challenge(), code(), null)).isEqualTo(200);
		assertThat(count("refresh_tokens")).isEqualTo(1);
	}

	/**
	 * Another transaction holds the account's advisory lock; the verification is started and observed,
	 * in {@code pg_locks}, queued behind it; only then does the holder change the account and commit.
	 */
	private int verifyBehindTheAccountLock(String challenge, String code, String change) throws Exception {
		ExecutorService pool = Executors.newSingleThreadExecutor();
		try (Connection holder = dataSource.getConnection()) {
			holder.setAutoCommit(false);
			try (PreparedStatement lock = holder.prepareStatement("SELECT pg_advisory_xact_lock(?, ?)")) {
				lock.setInt(1, IdentityLocks.ACCOUNT_LOCK_CLASS);
				lock.setInt(2, admin.hashCode());
				lock.execute();
			}
			Future<Integer> queued = pool.submit(() -> verify(challenge, code).status());
			awaitQueuedBehindTheAccountLock();
			if (change != null) {
				try (PreparedStatement update = holder.prepareStatement(change)) {
					update.setObject(1, admin);
					update.executeUpdate();
				}
			}
			holder.commit();
			return queued.get(60, TimeUnit.SECONDS);
		}
		finally {
			pool.shutdownNow();
		}
	}

	private void awaitQueuedBehindTheAccountLock() throws InterruptedException {
		long deadline = System.nanoTime() + Duration.ofSeconds(30).toNanos();
		while (System.nanoTime() < deadline) {
			Integer waiting = jdbc.queryForObject("""
					SELECT count(*) FROM pg_locks
					WHERE locktype = 'advisory' AND objsubid = 2 AND classid::bigint = ? AND objid::bigint = ?
					  AND NOT granted""", Integer.class, IdentityLocks.ACCOUNT_LOCK_CLASS,
					Integer.toUnsignedLong(admin.hashCode()));
			if (waiting != null && waiting == 1) {
				return;
			}
			Thread.sleep(20);
		}
		throw new AssertionError("The verification never queued behind the account lock");
	}

	// ------------------------------------------------------------------ http hygiene

	@Test
	void passwordAndCodeRequestsAcceptOnlyJsonAndNoQueryStringAndNoForeignOrigin() throws Exception {
		String creds = "{\"identifier\":\"" + phone + "\",\"password\":\"" + PASSWORD + "\"}";
		String proof = "{\"challengeToken\":\"x\",\"code\":\"123456\"}";
		assertThat(statusOf(post("/api/v1/auth/login?password=" + PASSWORD).contentType(MediaType.APPLICATION_JSON).content(creds)))
			.isEqualTo(400);
		assertThat(statusOf(post("/api/v1/auth/mfa/verify?code=123456").contentType(MediaType.APPLICATION_JSON).content(proof)))
			.isEqualTo(400);
		assertThat(statusOf(post("/api/v1/auth/login").contentType(MediaType.APPLICATION_FORM_URLENCODED)
			.param("identifier", phone)
			.param("password", PASSWORD))).isEqualTo(415);
		assertThat(statusOf(post("/api/v1/auth/mfa/verify").contentType(MediaType.TEXT_PLAIN).content(proof)))
			.isEqualTo(415);
		// The route is exact: with a trailing slash it is neither public nor mapped.
		assertThat(statusOf(post("/api/v1/auth/mfa/verify/").contentType(MediaType.APPLICATION_JSON).content(proof)))
			.isEqualTo(401);

		for (String origin : List.of("http://evil.example", "null", ORIGIN + ".evil.example")) {
			for (Map.Entry<String, String> request : Map.of("/api/v1/auth/login", creds, "/api/v1/auth/mfa/verify", proof)
				.entrySet()) {
				MvcResult refused = mockMvc.perform(post(request.getKey()).with(ip())
					.contentType(MediaType.APPLICATION_JSON)
					.header("Origin", origin)
					.content(request.getValue())).andReturn();
				assertThat(refused.getResponse().getStatus()).as(origin + " " + request.getKey()).isEqualTo(403);
				assertThat(body(refused).get("code").asString()).isEqualTo("CSRF_REJECTED");
			}
		}
		assertThat(count("admin_mfa_challenges")).as("a forged login issues no challenge").isZero();
		// The allowed origin, and no Origin at all (a non-browser client), work.
		assertThat(statusOf(post("/api/v1/auth/login").contentType(MediaType.APPLICATION_JSON).header("Origin", ORIGIN).content(creds)))
			.isEqualTo(202);
		assertThat(statusOf(post("/api/v1/auth/login").contentType(MediaType.APPLICATION_JSON).content(creds)))
			.isEqualTo(202);
	}

	@Test
	void secretsNeverReachTheLogsTheAuditTrailOrAnyResponse() throws Exception {
		// The application's own log events, at DEBUG: not MockMvc's printout of the test's requests.
		Logger root = (Logger) LoggerFactory.getLogger(Logger.ROOT_LOGGER_NAME);
		Level before = root.getLevel();
		ListAppender<ILoggingEvent> appender = new ListAppender<>();
		appender.start();
		root.addAppender(appender);
		root.setLevel(Level.DEBUG);
		String challenge;
		String code;
		String wrong;
		String malformed = "12x456";
		List<String> responses = new ArrayList<>();
		try {
			challenge = challenge();
			code = code();
			wrong = unmistakableWrongCode();
			responses.add(text(verify(challenge, wrong).expect(401))); // a rejected code
			responses.add(text(verify(challenge, malformed).expect(422))); // a rejected, malformed code
			responses.add(text(verify(challenge, code).expect(200))); // the accepted code
			responses.add(text(verify(challenge(), code).expect(401))); // the accepted code again: a replay
			responses.add(text(login(phone, "wrong password!!").expect(401)));
		}
		finally {
			root.setLevel(before);
			root.detachAppender(appender);
		}
		String logged = appender.list.stream()
			.map(event -> event.getFormattedMessage()
					+ (event.getThrowableProxy() == null ? "" : ThrowableProxyUtil.asString(event.getThrowableProxy())))
			.collect(java.util.stream.Collectors.joining("\n"));
		String audited = jdbc.queryForObject("SELECT string_agg(to_jsonb(e)::text, '') FROM audit_events e", String.class);

		assertThat(appender.list).as("something was logged at all").isNotEmpty();
		assertThat(audited).as("and audited").isNotBlank();
		assertThat(logged).doesNotContain(challenge)
			.doesNotContain(PASSWORD)
			.doesNotContain("wrong password!!")
			.doesNotContain(OpaqueTokens.sha256Hex(challenge));
		assertThat(audited).doesNotContain(challenge).doesNotContain(OpaqueTokens.sha256Hex(challenge)).doesNotContain(PASSWORD);
		// A six-digit code is compared as a standalone token, so that unrelated numbers in a log line
		// (a port, a count, the digits of a timestamp or an identifier) can never match it by accident.
		assertThat(mentions("code=" + code, code)).as("the matcher finds a code").isTrue();
		assertThat(mentions("at 12:00:00." + code + "Z id-" + code + "-x " + code + "9", code))
			.as("and ignores the same digits inside other numbers, timestamps and identifiers")
			.isFalse();
		for (String otp : List.of(code, wrong, malformed)) {
			assertThat(mentions(logged, otp)).as("a one-time code in the application log").isFalse();
			assertThat(mentions(audited, otp)).as("a one-time code in the audit trail").isFalse();
		}
		for (String response : responses) {
			for (String otp : List.of(wrong, malformed)) {
				assertThat(mentions(response, otp)).as("a rejected code echoed in %s", abbreviated(response)).isFalse();
			}
		}
		// Error responses carry no code at all; the one success carries tokens, never the code that opened it.
		for (String errorResponse : List.of(responses.get(0), responses.get(1), responses.get(3), responses.get(4))) {
			assertThat(mentions(errorResponse, code)).isFalse();
		}
		assertThat(mentions(responses.get(2), code)).isFalse();
	}

	// ------------------------------------------------------------------ refresh and lifetime

	@Test
	void refreshKeepsTheAssuranceAndCapsTheAccessTokenAtTheSessionsEnd() throws Exception {
		MvcResult opened = verify(challenge(), code()).expect(200);
		OffsetDateTime verifiedAt = jdbc.queryForObject("SELECT mfa_verified_at FROM refresh_tokens",
				OffsetDateTime.class);

		clock.advance(Duration.ofHours(7));
		MvcResult rotated = refresh(refreshToken(opened), cookie(opened, "XSRF-TOKEN")).expect(200);

		JsonNode claims = claims(body(rotated).get("accessToken").asString());
		assertThat(claims.get("mfa_gen").asString()).isEqualTo(generation.toString());
		assertThat(body(rotated).get("expiresIn").asLong()).isEqualTo(900);
		assertThat(jdbc.queryForList("SELECT mfa_verified_at FROM refresh_tokens", OffsetDateTime.class))
			.as("both rows carry the one proof, unchanged")
			.hasSize(2)
			.allSatisfy(at -> assertThat(at.toInstant()).isEqualTo(verifiedAt.toInstant()));

		// The session ends 12 hours after the code: a minute before it, the token lives a minute.
		clock.advance(Duration.ofHours(4).plusMinutes(59));
		MvcResult last = refresh(refreshToken(rotated), cookie(rotated, "XSRF-TOKEN")).expect(200);
		JsonNode lastClaims = claims(body(last).get("accessToken").asString());
		assertThat(body(last).get("expiresIn").asLong()).isEqualTo(60);
		assertThat(lastClaims.get("exp").asLong() - lastClaims.get("iat").asLong()).isEqualTo(60);
		OffsetDateTime end = jdbc.queryForObject("SELECT max(family_expires_at) FROM refresh_tokens",
				OffsetDateTime.class);
		assertThat(Instant.ofEpochSecond(lastClaims.get("exp").asLong())).isBeforeOrEqualTo(end.toInstant());
	}

	@Test
	void aPasswordOnlyAdministratorFamilyIsRevokedAtRefreshAndNeverUpgraded() throws Exception {
		String raw = "legacy-" + UUID.randomUUID();
		UUID family = UUID.randomUUID();
		jdbc.update("""
				INSERT INTO refresh_tokens (user_id, token_hash, expires_at, family_id, family_expires_at, token_version)
				VALUES (?, ?, ?::timestamptz, ?, ?::timestamptz, 0)""", admin, OpaqueTokens.sha256Hex(raw),
				clock.instant().plusSeconds(3600).toString(), family, clock.instant().plusSeconds(7200).toString());

		refresh(raw, "csrf-token").expect(401);

		assertThat(jdbc.queryForObject("SELECT revoke_reason FROM refresh_tokens WHERE family_id = ?", String.class,
				family))
			.isEqualTo("SECURITY_CHANGE");
		assertThat(count("refresh_tokens")).as("no successor, and no assurance was added").isEqualTo(1);
	}

	@Test
	void aReplacedFactorEndsTheSessionAtOnceAndAtItsNextRefresh() throws Exception {
		MvcResult opened = verify(challenge(), code()).expect(200);
		String bearer = "Bearer " + body(opened).get("accessToken").asString();
		jdbc.update("UPDATE admin_totp_factors SET generation = gen_random_uuid()");

		assertThat(statusOf(get("/api/v1/auth/me").header(HttpHeaders.AUTHORIZATION, bearer))).isEqualTo(401);
		refresh(refreshToken(opened), cookie(opened, "XSRF-TOKEN")).expect(401);
		assertThat(jdbc.queryForObject("SELECT revoke_reason FROM refresh_tokens", String.class))
			.isEqualTo("SECURITY_CHANGE");
	}

	// ------------------------------------------------------------------ every request from an administrator

	/**
	 * The cause of the F01 failure, made deterministic: the converter judges a session by the injected
	 * clock. With the clock a minute behind the database, a session the database's now() already counts as
	 * ended by a second is still live to the application, and one ended by the injected clock is refused.
	 * (Production behaviour, unchanged; this only pins which clock decides.)
	 */
	@Test
	void aSessionIsJudgedByTheInjectedClockNotByTheDatabasesNow() throws Exception {
		clock.set(Instant.now().minusSeconds(60).truncatedTo(java.time.temporal.ChronoUnit.SECONDS));
		int version = jdbc.queryForObject("SELECT token_version FROM users WHERE id = ?", Integer.class, admin);
		UUID endedByDatabaseClock = AdminSessions.session(jdbc, admin, version, generation);
		jdbc.update("UPDATE refresh_tokens SET expires_at = now() - interval '1 second' WHERE family_id = ?",
				endedByDatabaseClock);
		UUID endedByInjectedClock = AdminSessions.session(jdbc, admin, version, generation);
		jdbc.update("UPDATE refresh_tokens SET expires_at = ?::timestamptz WHERE family_id = ?",
				clock.instant().minusSeconds(1).toString(), endedByInjectedClock);

		assertThat(statusOf(get("/api/v1/auth/me").header(HttpHeaders.AUTHORIZATION,
				"Bearer " + tokenExpiring(endedByDatabaseClock, clock.instant().plus(Duration.ofMinutes(15))))))
			.as("expired by now() but not by the injected clock")
			.isEqualTo(200);
		assertThat(statusOf(get("/api/v1/auth/me").header(HttpHeaders.AUTHORIZATION,
				"Bearer " + tokenExpiring(endedByInjectedClock, clock.instant().plus(Duration.ofMinutes(15))))))
			.as("expired by the injected clock")
			.isEqualTo(401);
	}

	@Test
	void anAdministratorTokenWithoutExactAssuranceIsRefusedOnEveryEndpoint() throws Exception {
		int version = jdbc.queryForObject("SELECT token_version FROM users WHERE id = ?", Integer.class, admin);
		UUID mfaSession = AdminSessions.session(jdbc, admin, version, generation);
		UUID passwordOnlySession = AdminSessions.session(jdbc, admin, version, null);
		UUID revoked = AdminSessions.session(jdbc, admin, version, generation);
		jdbc.update("UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = ?", revoked);
		UUID spent = AdminSessions.session(jdbc, admin, version, generation);
		jdbc.update("UPDATE refresh_tokens SET used_at = now() WHERE family_id = ?", spent);
		// Ends are relative to the injected clock the converter judges by, never the database's now(): the
		// clock is frozen at setUp, so now() has moved on by however long the test has taken (F01, R1).
		Instant clockNow = clock.instant();
		UUID expired = AdminSessions.session(jdbc, admin, version, generation);
		jdbc.update("UPDATE refresh_tokens SET expires_at = ?::timestamptz WHERE family_id = ?",
				clockNow.minusSeconds(1).toString(), expired);
		UUID familyOver = AdminSessions.session(jdbc, admin, version, generation);
		jdbc.update("""
				UPDATE refresh_tokens SET family_expires_at = ?::timestamptz, expires_at = ?::timestamptz
				WHERE family_id = ?""", clockNow.minusSeconds(1).toString(), clockNow.minusSeconds(2).toString(),
				familyOver);
		UUID otherVersion = AdminSessions.session(jdbc, admin, version + 1, generation);

		Map<String, String> tokens = new LinkedHashMap<>();
		tokens.put("legacy: no amr and no mfa_gen", token(mfaSession, false, c -> c));
		tokens.put("password-only session with claims", token(passwordOnlySession, true, c -> c));
		tokens.put("password-only session without claims", token(passwordOnlySession, false, c -> c));
		tokens.put("amr without otp", token(mfaSession, true, c -> c.claim("amr", List.of("pwd"))));
		tokens.put("amr reordered", token(mfaSession, true, c -> c.claim("amr", List.of("otp", "pwd"))));
		tokens.put("amr a string", token(mfaSession, true, c -> c.claim("amr", "pwd,otp")));
		tokens.put("mfa_gen malformed", token(mfaSession, true, c -> c.claim("mfa_gen", "not-a-uuid")));
		tokens.put("mfa_gen not canonical",
				token(mfaSession, true, c -> c.claim("mfa_gen", generation.toString().toUpperCase())));
		tokens.put("mfa_gen another generation",
				token(mfaSession, true, c -> c.claim("mfa_gen", UUID.randomUUID().toString())));
		tokens.put("mfa_gen a number", token(mfaSession, true, c -> c.claim("mfa_gen", 7)));
		tokens.put("revoked session", token(revoked, true, c -> c));
		tokens.put("spent current token", token(spent, true, c -> c));
		tokens.put("expired current token", token(expired, true, c -> c));
		tokens.put("session past its absolute end", token(familyOver, true, c -> c));
		tokens.put("session of another token version", token(otherVersion, true, c -> c));
		String control = token(mfaSession, true, c -> c);

		for (String path : List.of("/api/v1/auth/me", "/api/v1/admin/orders", "/api/v1/orders")) {
			assertThat(statusOf(get(path).header(HttpHeaders.AUTHORIZATION, "Bearer " + control)))
				.as("%s with a well-formed assured token", path)
				.isNotEqualTo(401);
			for (Map.Entry<String, String> token : tokens.entrySet()) {
				assertThat(statusOf(get(path).header(HttpHeaders.AUTHORIZATION, "Bearer " + token.getValue())))
					.as("%s: %s", path, token.getKey())
					.isEqualTo(401);
			}
		}
	}

	@Test
	void aDemotedAdministratorsOldTokenIsRefusedAndACustomersTokenNeedsNoAssurance() throws Exception {
		int version = jdbc.queryForObject("SELECT token_version FROM users WHERE id = ?", Integer.class, admin);
		String bearer = "Bearer " + token(AdminSessions.session(jdbc, admin, version, generation), true, c -> c);
		assertThat(statusOf(get("/api/v1/auth/me").header(HttpHeaders.AUTHORIZATION, bearer))).isEqualTo(200);

		jdbc.update("UPDATE users SET role = 'CUSTOMER' WHERE id = ?", admin);
		assertThat(statusOf(get("/api/v1/auth/me").header(HttpHeaders.AUTHORIZATION, bearer))).isEqualTo(401);

		int customerVersion = jdbc.queryForObject("SELECT token_version FROM users WHERE id = ?", Integer.class, admin);
		String customer = "Bearer " + customerToken(admin,
				AdminSessions.session(jdbc, admin, customerVersion, null), customerVersion);
		assertThat(statusOf(get("/api/v1/auth/me").header(HttpHeaders.AUTHORIZATION, customer))).isEqualTo(200);
	}

	// ------------------------------------------------------------------ administrator token expiry

	@Test
	void anAdministratorTokenIsRefusedFromTheInstantItExpiresWithNoSkew() throws Exception {
		int version = jdbc.queryForObject("SELECT token_version FROM users WHERE id = ?", Integer.class, admin);
		UUID session = AdminSessions.session(jdbc, admin, version, generation);
		Instant exp = Instant.now().plus(Duration.ofMinutes(10)).truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
		String bearer = "Bearer " + tokenExpiring(session, exp);

		for (String path : List.of("/api/v1/auth/me", "/api/v1/admin/orders")) {
			clock.set(exp.minusSeconds(1));
			assertThat(statusOf(get(path).header(HttpHeaders.AUTHORIZATION, bearer))).as(path + " 1 s before")
				.isNotEqualTo(401);
			clock.set(exp.minusNanos(1));
			assertThat(statusOf(get(path).header(HttpHeaders.AUTHORIZATION, bearer))).as(path + " 1 ns before")
				.isNotEqualTo(401);
			for (Duration after : List.of(Duration.ZERO, Duration.ofNanos(1), Duration.ofSeconds(1),
					Duration.ofSeconds(30), Duration.ofSeconds(59))) {
				clock.set(exp.plus(after));
				assertThat(statusOf(get(path).header(HttpHeaders.AUTHORIZATION, bearer)))
					.as("%s %s after exp, inside the decoder's tolerance", path, after)
					.isEqualTo(401);
			}
		}
		// Only the token ended: the session is live and a token that expires later still works at that time.
		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE family_id = ? AND revoked_at IS NULL "
				+ "AND used_at IS NULL AND expires_at > ?::timestamptz AND family_expires_at > ?::timestamptz",
				Integer.class, session, clock.instant().toString(), clock.instant().toString()))
			.as("the administrator refresh family is still live")
			.isEqualTo(1);
		String later = "Bearer " + tokenExpiring(session, exp.plus(Duration.ofMinutes(5)));
		assertThat(statusOf(get("/api/v1/auth/me").header(HttpHeaders.AUTHORIZATION, later))).isEqualTo(200);
	}

	@Test
	void theSixtySecondSkewStillCoversACustomerButNeverAnAdministrator() throws Exception {
		Instant now = Instant.now();
		clock.set(now);
		int adminVersion = jdbc.queryForObject("SELECT token_version FROM users WHERE id = ?", Integer.class, admin);
		UUID adminSession = AdminSessions.session(jdbc, admin, adminVersion, generation);
		UUID customer = account(phone(), "CUSTOMER");
		UUID customerSession = AdminSessions.session(jdbc, customer, 0, null);

		// 30 s past exp, inside the decoder's 60 s tolerance.
		Instant recent = now.minusSeconds(30);
		assertThat(statusOf(get("/api/v1/auth/me").header(HttpHeaders.AUTHORIZATION,
				"Bearer " + customerToken(customer, customerSession, 0, recent))))
			.as("a customer's token 30 s past exp is accepted, as before")
			.isEqualTo(200);
		assertThat(statusOf(get("/api/v1/auth/me").header(HttpHeaders.AUTHORIZATION,
				"Bearer " + tokenExpiring(adminSession, recent))))
			.as("an administrator's token 30 s past exp is refused")
			.isEqualTo(401);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE family_id = ? AND revoked_at IS NULL",
				Integer.class, adminSession))
			.as("the administrator's session is still live: only the token's own expiry refused it")
			.isEqualTo(1);

		// 90 s past exp: beyond the tolerance, refused for everybody by the decoder.
		Instant old = now.minusSeconds(90);
		assertThat(statusOf(get("/api/v1/auth/me").header(HttpHeaders.AUTHORIZATION,
				"Bearer " + customerToken(customer, customerSession, 0, old))))
			.isEqualTo(401);
		assertThat(statusOf(get("/api/v1/auth/me").header(HttpHeaders.AUTHORIZATION,
				"Bearer " + tokenExpiring(adminSession, old))))
			.isEqualTo(401);
	}

	// ------------------------------------------------------------------ helpers

	private String challenge() throws Exception {
		return body(login(phone, PASSWORD).expect(202)).get("challengeToken").asString();
	}

	private Outcome login(String identifier, String password) throws Exception {
		return new Outcome(mockMvc.perform(post("/api/v1/auth/login").with(ip())
			.contentType(MediaType.APPLICATION_JSON)
			.content(json.writeValueAsString(Map.of("identifier", identifier, "password", password)))).andReturn());
	}

	private Outcome verify(String challenge, String code) throws Exception {
		return verifyFrom(newIp(), challenge, code);
	}

	private Outcome verifyFrom(String ip, String challenge, String code) throws Exception {
		return new Outcome(mockMvc.perform(post("/api/v1/auth/mfa/verify").with(fromIp(ip))
			.contentType(MediaType.APPLICATION_JSON)
			.content(json.writeValueAsString(Map.of("challengeToken", challenge, "code", code)))).andReturn());
	}

	private Outcome refresh(String refreshToken, String xsrf) throws Exception {
		UUID family = jdbc.queryForObject("SELECT family_id FROM refresh_tokens WHERE token_hash = ?", UUID.class,
				OpaqueTokens.sha256Hex(refreshToken));
		return new Outcome(mockMvc.perform(post("/api/v1/auth/refresh").with(ip())
			.header("Origin", ORIGIN)
			.header("X-CSRF-Token", xsrf)
			.header("X-Session-Id", family.toString())
			.cookie(new Cookie("bb_rt_" + family, refreshToken), new Cookie("XSRF-TOKEN", xsrf))).andReturn());
	}

	private int statusOf(MockHttpServletRequestBuilder request) throws Exception {
		return mockMvc.perform(request.with(ip())).andReturn().getResponse().getStatus();
	}

	/** A response, checked for its status without ever printing a token. */
	private record Outcome(MvcResult result) {

		int status() {
			return result.getResponse().getStatus();
		}

		MvcResult expect(int expected) throws Exception {
			String body = result.getResponse()
				.getContentAsString(StandardCharsets.UTF_8)
				.replaceAll("\"(challengeToken|accessToken)\":\"[^\"]*\"", "\"$1\":\"...\"");
			assertThat(status()).as("%s: %s", result.getRequest().getRequestURI(), body).isEqualTo(expected);
			return result;
		}

	}

	private JsonNode body(MvcResult result) throws Exception {
		return json.readTree(result.getResponse().getContentAsString());
	}

	private JsonNode claims(String jwt) {
		return json.readTree(new String(Base64.getUrlDecoder().decode(jwt.split("\\.")[1]), StandardCharsets.UTF_8));
	}

	private static List<String> cookies(MvcResult result) {
		return result.getResponse().getHeaders(HttpHeaders.SET_COOKIE);
	}

	/** The value of the response's session refresh cookie. */
	private String refreshToken(MvcResult result) throws Exception {
		return cookie(result, "bb_rt_" + body(result).get("sessionId").asString());
	}

	private static String cookie(MvcResult result, String name) {
		String header = cookies(result).stream().filter(c -> c.startsWith(name + "=")).findFirst().orElseThrow();
		return header.substring(name.length() + 1, header.indexOf(';'));
	}

	private String token(UUID session, boolean assured, UnaryOperator<JwtClaimsSet.Builder> tweak) {
		Instant now = Instant.now();
		int version = jdbc.queryForObject("SELECT token_version FROM refresh_tokens WHERE family_id = ? LIMIT 1",
				Integer.class, session);
		JwtClaimsSet.Builder claims = JwtClaimsSet.builder()
			.issuer("https://api.bakedandbrowned.com.bd")
			.audience(List.of("baked-and-browned-web"))
			.subject(admin.toString())
			.issuedAt(now)
			.expiresAt(now.plus(Duration.ofMinutes(15)))
			.claim("roles", List.of("ADMIN"))
			.claim("ver", version)
			.claim("sid", session.toString());
		if (assured) {
			AdminSessions.withAssurance(claims, generation);
		}
		return encode(tweak.apply(claims));
	}

	/** An assured administrator token for {@code session} that expires at exactly {@code expiresAt}. */
	private String tokenExpiring(UUID session, Instant expiresAt) {
		int version = jdbc.queryForObject("SELECT token_version FROM refresh_tokens WHERE family_id = ? LIMIT 1",
				Integer.class, session);
		return encode(AdminSessions.withAssurance(JwtClaimsSet.builder()
			.issuer("https://api.bakedandbrowned.com.bd")
			.audience(List.of("baked-and-browned-web"))
			.subject(admin.toString())
			.issuedAt(expiresAt.minus(Duration.ofMinutes(15)))
			.expiresAt(expiresAt)
			.claim("roles", List.of("ADMIN"))
			.claim("ver", version)
			.claim("sid", session.toString()), generation));
	}

	private String customerToken(UUID user, UUID session, int version) {
		Instant now = Instant.now();
		return customerToken(user, session, version, now.plus(Duration.ofMinutes(15)));
	}

	private String customerToken(UUID user, UUID session, int version, Instant expiresAt) {
		return encode(JwtClaimsSet.builder()
			.issuer("https://api.bakedandbrowned.com.bd")
			.audience(List.of("baked-and-browned-web"))
			.subject(user.toString())
			.issuedAt(expiresAt.minus(Duration.ofMinutes(15)))
			.expiresAt(expiresAt)
			.claim("roles", List.of("CUSTOMER"))
			.claim("ver", version)
			.claim("sid", session.toString()));
	}

	private String encode(JwtClaimsSet.Builder claims) {
		JwsHeader header = JwsHeader.with(SignatureAlgorithm.RS256).keyId("bb-access-1").build();
		return jwtEncoder.encode(JwtEncoderParameters.from(header, claims.build())).getTokenValue();
	}

	private UUID account(String phone, String role) {
		return jdbc.queryForObject("""
				INSERT INTO users (full_name, phone, password_hash, role)
				VALUES ('MFA Http Test', ?, ?, ?::user_role) RETURNING id""", UUID.class, phone,
				passwordEncoder.encode(PASSWORD), role);
	}

	private UUID enroll(UUID user) {
		UUID id = UUID.randomUUID();
		inTransaction(() -> {
			factors.insertPending(user, id, cipher.seal(MfaKeyring.parse(KEYRING.clone()), user, id, secret),
					clock.instant().plusSeconds(600));
			factors.markDelivered(user, id, clock.instant());
			factors.activate(user, id, clock.instant(), 0);
		});
		return id;
	}

	private void inTransaction(Runnable work) {
		new TransactionTemplate(transactionManager).executeWithoutResult(status -> work.run());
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

	/** The response body, for a check that never prints it. */
	private static String text(MvcResult result) throws Exception {
		return result.getResponse().getContentAsString(StandardCharsets.UTF_8);
	}

	private static String abbreviated(String response) {
		return response.length() > 80 ? response.substring(0, 80) + "..." : response;
	}

	/**
	 * True if {@code otp} occurs in {@code text} as a token of its own: not inside a longer number, a
	 * timestamp ({@code 12:00:00.123456}), an identifier or an encoded token.
	 */
	private static boolean mentions(String text, String otp) {
		return Pattern.compile("(?<![0-9A-Za-z_.:-])" + Pattern.quote(otp) + "(?![0-9A-Za-z_.:-])").matcher(text).find();
	}

	/** Six digits that are none of the codes valid now and are nothing like a zero fill or a timestamp. */
	private String unmistakableWrongCode() {
		long step = Totp.stepAt(clock.instant());
		List<String> right = List.of(Totp.code(secret, step - 1), Totp.code(secret, step),
				Totp.code(secret, step + 1));
		return List.of("483920", "716254", "905317", "264081")
			.stream()
			.filter(candidate -> !right.contains(candidate))
			.findFirst()
			.orElseThrow();
	}

	private int count(String table) {
		return jdbc.queryForObject("SELECT count(*) FROM " + table, Integer.class);
	}

	/** Audit rows of this action, with this reason when one is given. */
	private int auditCount(String action, @Nullable String reason) {
		return reason == null
				? jdbc.queryForObject("SELECT count(*) FROM audit_events WHERE action = ?", Integer.class, action)
				: jdbc.queryForObject("SELECT count(*) FROM audit_events WHERE action = ? AND reason = ?", Integer.class,
						action, reason);
	}

	private static String phone() {
		return "+88017%08d".formatted(10_000_000 + SEQUENCE.incrementAndGet());
	}

	private static String newIp() {
		int n = SEQUENCE.incrementAndGet();
		return "10.77.%d.%d".formatted((n >> 8) & 0xff, n & 0xff);
	}

	private static RequestPostProcessor ip() {
		return fromIp(newIp());
	}

	private static RequestPostProcessor fromIp(String ip) {
		return request -> {
			request.setRemoteAddr(ip);
			return request;
		};
	}

	static final class MutableClock extends Clock {

		private volatile Instant now;

		MutableClock(Instant now) {
			this.now = now;
		}

		void set(Instant instant) {
			now = instant;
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
