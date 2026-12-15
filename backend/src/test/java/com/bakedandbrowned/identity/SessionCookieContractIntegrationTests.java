package com.bakedandbrowned.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import java.sql.Connection;
import java.sql.Statement;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import javax.sql.DataSource;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig;
import com.bakedandbrowned.identity.lock.IdentityLocks;
import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig.OperatorFactors;
import com.bakedandbrowned.identity.service.OpaqueTokens;

import jakarta.servlet.http.Cookie;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * HTTP contract of ADR-0038 ({@code docs/api-contract.yaml} 1.13.0): one refresh cookie per session,
 * explicit session selection and targeted revocation. Written before the implementation (CP3-R1b.1);
 * CP3-R1b.2 implemented it, corrected three expectations and added sections 16 to 20.
 * <p>
 * Sessions are seeded as database rows with a known token, so a test of refresh or logout does not
 * depend on the sign-in response of the same contract: each fails at the behaviour it names. Only
 * HTTP and database state are used, so the source compiles against either implementation.
 */
@Import(OperatorMfaTestConfig.class)
@TestPropertySource(properties = {
		// A test value, not a proposal for production (ADR-0038, section 13).
		"app.rate-limits.policies.logout.limit=2", "app.rate-limits.policies.logout.window=5m",
		"app.rate-limits.policies.csrf.limit=2", "app.rate-limits.policies.csrf.window=5m",
		"app.security.legacy-cookie.accept-until=2099-01-01T00:00:00Z" })
class SessionCookieContractIntegrationTests extends IdentityIntegrationTest {

	private static final String CSRF = "csrf-pair-value";

	private static final String LEGACY = "refresh_token";

	/** A test-only advisory key; the identity locks use two-part keys. */
	private static final long GATE_KEY = 0x5141_0002L;

	@Autowired
	private OperatorFactors operatorFactors;

	@Autowired
	private DataSource dataSource;

	@AfterEach
	void dropFault() {
		jdbc.execute("DROP TRIGGER IF EXISTS qa_fault ON refresh_tokens");
		jdbc.execute("DROP FUNCTION IF EXISTS qa_fault()");
	}

	// ------------------------------------------------------------------ 1. separate cookie ownership

	@Test
	void eachSignInSetsItsOwnCookieNamedForItsSession() throws Exception {
		String phone = register(phone(), null);

		MvcResult first = signIn(phone, PASSWORD);
		MvcResult second = signIn(phone, PASSWORD);

		for (MvcResult result : List.of(first, second)) {
			assertThat(status(result)).isEqualTo(200);
			JsonNode body = body(result);
			assertThat(body.has("sessionId")).as("sessionId in the sign-in response").isTrue();
			UUID session = UUID.fromString(body.get("sessionId").asString());
			String header = setCookieHeader(result, cookieName(session));
			assertThat(header).as("the session's own cookie")
				.isNotNull()
				.contains("HttpOnly", "Secure", "SameSite=Strict", "Path=/api/v1/auth", "Max-Age=")
				.doesNotContain("Domain=", "Max-Age=0");
			assertThat(familyOf(setCookieValue(result, cookieName(session)))).isEqualTo(session);
			assertThat(cookieNames(result)).containsExactlyInAnyOrder(cookieName(session), rotName(cookieName(session)), "XSRF-TOKEN");
			assertThat(setCookieHeader(result, rotName(cookieName(session))))
				.as("readable, non-secret rotation evidence, scoped like the CSRF cookie (ADR-0023)")
				.contains("Secure", "SameSite=Strict", "Path=/;", "Max-Age=")
				.doesNotContain("HttpOnly", "Domain=", "Max-Age=0");
			assertThat(setCookieValue(result, rotName(cookieName(session)))).matches("[A-Za-z0-9_-]{43}")
				.isNotEqualTo(setCookieValue(result, cookieName(session)));
			assertThat(ids(body, "revokedSessionIds")).as("nothing was carried").isEmpty();
			assertThat(body.get("sweepComplete").asBoolean()).isTrue();
			assertThat(setCookieHeader(result, "XSRF-TOKEN"))
				.as("the shared cookie keeps its existing lifetime, the token's (no change authorized)")
				.contains("Max-Age=1209600");
		}
		assertThat(body(first).get("sessionId")).isNotEqualTo(body(second).get("sessionId"));
	}

	// ------------------------------------------------------------------ 2. targeted revocation

	@Test
	void logoutRevokesTheSelectedFamilyAfterItRotated() throws Exception {
		Seeded session = seed(register(phone(), null));

		MvcResult rotated = refresh(session.id(), session.cookie());
		assertThat(status(rotated)).isEqualTo(200);
		assertThat(body(rotated).get("sessionId").asString()).isEqualTo(session.id().toString());
		String next = setCookieValue(rotated, session.name());
		assertThat(next).isNotBlank().isNotEqualTo(session.token());

		assertThat(status(logout(session.id(), session.cookie(next)))).isEqualTo(204);

		assertFullyRevoked(session.id(), 2);
		assertThat(status(refresh(session.id(), session.cookie(next)))).isEqualTo(401);
	}

	// ------------------------------------------------------------------ 3. same user, two sessions

	@Test
	void logoutOfOneSessionLeavesTheSameUsersOtherSession() throws Exception {
		String phone = register(phone(), null);
		Seeded ended = seed(phone);
		Seeded kept = seed(phone);

		assertThat(status(logout(ended.id(), ended.cookie(), kept.cookie()))).isEqualTo(204);

		assertFullyRevoked(ended.id(), 1);
		assertLive(kept.id());
		assertThat(status(refresh(kept.id(), kept.cookie()))).isEqualTo(200);
	}

	// ------------------------------------------------------------------ 4. accounts

	@Test
	void aSelectorAndACredentialOfDifferentFamiliesAuthorizeNothing() throws Exception {
		Seeded mine = seed(register(phone(), null));
		Seeded theirs = seed(register(phone(), null));
		Cookie forged = new Cookie(mine.name(), theirs.token());

		MvcResult mismatched = logout(mine.id(), forged);
		MvcResult otherName = logout(theirs.id(), mine.cookie());
		MvcResult rotation = refresh(mine.id(), forged);

		assertThat(status(mismatched)).isEqualTo(401);
		assertThat(status(otherName)).isEqualTo(401);
		assertThat(status(rotation)).isEqualTo(401);
		assertLive(mine.id());
		assertLive(theirs.id());
		assertThat(rows(theirs.id())).as("the other account's token was not spent").isEqualTo(1);
		assertThat(cookieNames(rotation)).as("a mismatched credential clears nothing").isEmpty();
	}

	@Test
	void signingInToAnotherAccountRevokesTheSessionTheRequestCarried() throws Exception {
		Seeded previous = seed(register(phone(), null));
		Seeded elsewhere = seed(register(phone(), null));
		String next = register(phone(), null);

		MvcResult result = signIn(next, PASSWORD, previous.cookie());

		assertThat(status(result)).isEqualTo(200);
		assertFullyRevoked(previous.id(), 1);
		assertThat(ids(body(result), "revokedSessionIds")).containsExactly(previous.id().toString());
		assertThat(setCookieHeader(result, previous.name())).contains("Max-Age=0", "Path=/api/v1/auth");
		assertLive(elsewhere.id());
	}

	// ------------------------------------------------------------------ 5. spent token

	@Test
	void logoutWithAMatchingSpentTokenRevokesItsSuccessors() throws Exception {
		Seeded session = seed(register(phone(), null));
		MvcResult rotated = refresh(session.id(), session.cookie());
		assertThat(status(rotated)).isEqualTo(200);
		String successor = setCookieValue(rotated, session.name());

		assertThat(status(logout(session.id(), session.cookie()))).isEqualTo(204);

		assertFullyRevoked(session.id(), 2);
		assertThat(status(refresh(session.id(), session.cookie(successor)))).isEqualTo(401);
	}

	@Test
	void refreshWithASpentTokenRevokesTheFamilyAndClearsOnlyItsCookie() throws Exception {
		String phone = register(phone(), null);
		Seeded session = seed(phone);
		Seeded other = seed(phone);
		assertThat(status(refresh(session.id(), session.cookie()))).isEqualTo(200);

		MvcResult reused = refresh(session.id(), session.cookie(), other.cookie());

		assertThat(status(reused)).isEqualTo(401);
		assertFullyRevoked(session.id(), 2);
		assertLive(other.id());
		assertThat(cookieNames(reused)).containsExactlyInAnyOrder(session.name(), rotName(session.name()));
		assertThat(setCookieHeader(reused, session.name())).contains("Max-Age=0");
	}

	// ------------------------------------------------------------------ 6. idempotent logout

	@Test
	void repeatingAnAuthorizedLogoutConfirmsAgainAndRewritesNothing() throws Exception {
		Seeded session = seed(register(phone(), null));

		MvcResult first = logout(session.id(), session.cookie());
		MvcResult second = logout(session.id(), session.cookie());

		for (MvcResult result : List.of(first, second)) {
			assertThat(status(result)).isEqualTo(204);
			assertThat(cookieNames(result)).as("only the selected cookie, never XSRF-TOKEN")
				.containsExactlyInAnyOrder(session.name(), rotName(session.name()));
			assertThat(setCookieHeader(result, session.name())).contains("Max-Age=0", "Path=/api/v1/auth");
		}
		assertFullyRevoked(session.id(), 1);
	}

	// ------------------------------------------------------------------ 7. no liveness disclosure

	@Test
	void logoutWithoutAValidCredentialAnswersAlikeWhateverTheFamilysState() throws Exception {
		List<UUID> families = familiesInEveryState();
		List<String> answers = new ArrayList<>();
		for (UUID family : families) {
			answers.add(answer(logout(family)));
			answers.add(answer(logout(family, new Cookie(cookieName(family), OpaqueTokens.generate()))));
		}

		assertThat(answers).containsOnly(answers.get(0));
		assertThat(answers.get(0)).startsWith("401 ").contains("LOGOUT_UNCONFIRMED").endsWith("cookies=[]");
		assertLive(families.get(0));
	}

	@Test
	void refreshWithoutAValidCredentialAnswersAlikeWhateverTheFamilysState() throws Exception {
		List<UUID> families = familiesInEveryState();
		List<String> without = new ArrayList<>();
		List<String> wrong = new ArrayList<>();
		for (UUID family : families) {
			without.add(answer(refresh(family)));
			wrong.add(answer(refresh(family, new Cookie(cookieName(family), OpaqueTokens.generate()))));
		}

		assertThat(without).containsOnly(without.get(0));
		assertThat(without.get(0)).startsWith("401 ").contains("INVALID_REFRESH_TOKEN").endsWith("cookies=[]");
		// An unknown value confirms nothing about the named family, so its cookie is left alone too.
		assertThat(wrong).containsOnly(without.get(0));
		assertLive(families.get(0));
	}

	// ------------------------------------------------------------------ 8. selectors

	@Test
	void aMalformedOrRepeatedSelectorIsRefusedBeforeAnythingIsRead() throws Exception {
		Seeded session = seed(register(phone(), null));
		String id = session.id().toString();

		for (List<String> selector : List.of(List.of("not-a-uuid"), List.of(""), List.of(id.toUpperCase()),
				List.of(id.replace("-", "")), List.of(id, UUID.randomUUID().toString()))) {
			for (String operation : List.of("refresh", "logout")) {
				MockHttpServletRequestBuilder request = cookieRequest(operation).cookie(session.cookie());
				selector.forEach(value -> request.header("X-Session-Id", value));
				MvcResult result = mockMvc.perform(request).andReturn();

				assertThat(status(result)).as("%s %s", operation, selector).isEqualTo(400);
				assertThat(body(result).get("code").asString()).isEqualTo("MALFORMED_REQUEST");
				assertThat(cookieNames(result)).isEmpty();
			}
		}
		assertLive(session.id());
		assertThat(rows(session.id())).isEqualTo(1);
	}

	@Test
	void twoCookiesOfOneSessionNameAreNoCredential() throws Exception {
		Seeded session = seed(register(phone(), null));
		Cookie duplicate = new Cookie(session.name(), OpaqueTokens.generate());

		for (Cookie[] cookies : List.of(new Cookie[] { session.cookie(), duplicate },
				new Cookie[] { duplicate, session.cookie() })) {
			MvcResult ended = logout(session.id(), cookies);
			MvcResult rotated = refresh(session.id(), cookies);

			assertThat(status(ended)).isEqualTo(401);
			assertThat(status(rotated)).isEqualTo(401);
			assertThat(cookieNames(ended)).isEmpty();
			assertThat(cookieNames(rotated)).isEmpty();
		}
		assertLive(session.id());
		assertThat(rows(session.id())).isEqualTo(1);
	}

	// ------------------------------------------------------------------ 9. failed sign-in

	@Test
	void aFailedPasswordAChallengeAndAFailedCodeRevokeNothingAndSetNoCookie() throws Exception {
		Seeded carried = seed(register(phone(), null));
		String admin = admin();

		MvcResult wrongPassword = signIn(admin, "not the password", carried.cookie());
		MvcResult challenged = signIn(admin, PASSWORD, carried.cookie());
		MvcResult refused = verifyMfa("unknown-challenge", "000000", carried.cookie());

		assertThat(status(wrongPassword)).isEqualTo(401);
		assertThat(status(challenged)).isEqualTo(202);
		assertThat(status(refused)).isEqualTo(401);
		for (MvcResult result : List.of(wrongPassword, challenged, refused)) {
			assertThat(cookieNames(result)).isEmpty();
		}
		assertLive(carried.id());
	}

	@Test
	void anAcceptedCodeSweepsTheSessionsTheRequestCarried() throws Exception {
		Seeded carried = seed(register(phone(), null));
		String admin = admin();
		MvcResult challenged = signIn(admin, PASSWORD, carried.cookie());
		assertThat(status(challenged)).isEqualTo(202);
		UUID adminId = jdbc.queryForObject("SELECT id FROM users WHERE phone = ?", UUID.class, admin);

		MvcResult verified = verifyMfa(body(challenged).get("challengeToken").asString(), operatorFactors.code(adminId),
				carried.cookie());

		assertThat(status(verified)).isEqualTo(200);
		assertFullyRevoked(carried.id(), 1);
		assertThat(ids(body(verified), "revokedSessionIds")).containsExactly(carried.id().toString());
		assertThat(setCookieHeader(verified, cookieName(UUID.fromString(body(verified).get("sessionId").asString()))))
			.isNotNull();
	}

	// ------------------------------------------------------------------ 10. bounded sweep

	@Test
	void aSignInRevokesAtMostTenCarriedSessionsAndSaysSo() throws Exception {
		String phone = register(phone(), null);
		List<Seeded> carried = new ArrayList<>();
		for (int i = 0; i < 12; i++) {
			carried.add(seed(phone));
		}

		MvcResult first = signIn(phone, PASSWORD, carried.stream().map(Seeded::cookie).toArray(Cookie[]::new));

		assertThat(status(first)).isEqualTo(200);
		JsonNode body = body(first);
		assertThat(ids(body, "revokedSessionIds"))
			.containsExactlyInAnyOrderElementsOf(carried.subList(0, 10).stream().map(s -> s.id().toString()).toList());
		assertThat(body.get("sweepComplete").asBoolean()).isFalse();
		for (Seeded session : carried.subList(10, 12)) {
			assertLive(session.id());
			assertThat(setCookieHeader(first, session.name())).as("an unprocessed cookie is kept").isNull();
		}

		MvcResult next = signIn(phone, PASSWORD, carried.get(10).cookie(), carried.get(11).cookie());

		assertThat(ids(body(next), "revokedSessionIds"))
			.containsExactlyInAnyOrder(carried.get(10).id().toString(), carried.get(11).id().toString());
		assertThat(body(next).get("sweepComplete").asBoolean()).isTrue();
	}

	@Test
	void aFailedRevocationInTheSweepIsReportedAndDoesNotUndoTheRest() throws Exception {
		String phone = register(phone(), null);
		Seeded failing = seed(phone);
		Seeded ended = seed(phone);
		failRevocationOf(failing.id());

		MvcResult result = signIn(phone, PASSWORD, failing.cookie(), ended.cookie());

		assertThat(status(result)).as("the sign-in itself stands").isEqualTo(200);
		assertThat(ids(body(result), "revokedSessionIds")).containsExactly(ended.id().toString());
		assertThat(body(result).get("sweepComplete").asBoolean()).isFalse();
		assertFullyRevoked(ended.id(), 1);
		assertLive(failing.id());
		assertThat(setCookieHeader(result, failing.name())).as("its credential is kept for a retry").isNull();
	}

	@Test
	void theSweepRevokesNothingForACookieThatDoesNotMatchItsFamily() throws Exception {
		String phone = register(phone(), null);
		Seeded named = seed(phone);
		Seeded matching = seed(phone);

		MvcResult result = signIn(phone, PASSWORD, new Cookie(named.name(), OpaqueTokens.generate()),
				new Cookie("bb_rt_not-a-uuid", named.token()), matching.cookie());

		assertThat(status(result)).isEqualTo(200);
		assertThat(ids(body(result), "revokedSessionIds")).containsExactly(matching.id().toString());
		assertThat(body(result).get("sweepComplete").asBoolean()).isFalse();
		assertThat(setCookieHeader(result, named.name())).as("an unconfirmed cookie is kept").isNull();
		assertThat(setCookieHeader(result, matching.name())).contains("Max-Age=0");
		assertLive(named.id());
		assertThat(setCookieHeader(result, "bb_rt_not-a-uuid")).as("a malformed name is never echoed").isNull();
	}

	@Test
	void theSweepKeepsAnUnknownOrMismatchedCookieAndSaysItIsIncomplete() throws Exception {
		String phone = register(phone(), null);
		Seeded named = seed(phone);
		Seeded presented = seed(register(phone(), null));
		Cookie unknown = new Cookie(cookieName(UUID.randomUUID()), OpaqueTokens.generate());

		for (Cookie cookie : List.of(unknown, new Cookie(named.name(), presented.token()))) {
			MvcResult result = signIn(phone, PASSWORD, cookie);

			assertThat(status(result)).isEqualTo(200);
			assertThat(ids(body(result), "revokedSessionIds")).isEmpty();
			assertThat(body(result).get("sweepComplete").asBoolean()).isFalse();
			assertThat(cookieNames(result)).as("only the new session's cookies")
				.containsExactlyInAnyOrder(cookieName(UUID.fromString(body(result).get("sessionId").asString())),
						rotName(cookieName(UUID.fromString(body(result).get("sessionId").asString()))), "XSRF-TOKEN");
		}
		assertLive(named.id());
		assertLive(presented.id());
	}

	// ------------------------------------------------------------------ 11. late responses

	@Test
	void aResponseNamesOnlyTheCookiesOfItsOwnRequest() throws Exception {
		String phone = register(phone(), null);
		Seeded older = seed(phone);
		Seeded newer = seed(phone);

		MvcResult rotated = refresh(older.id(), older.cookie(), newer.cookie());
		assertThat(status(rotated)).isEqualTo(200);
		assertThat(cookieNames(rotated)).containsExactlyInAnyOrder(older.name(), rotName(older.name()), "XSRF-TOKEN");

		String current = setCookieValue(rotated, older.name());
		MvcResult ended = logout(older.id(), older.cookie(current), newer.cookie());
		assertThat(status(ended)).isEqualTo(204);
		assertThat(cookieNames(ended)).containsExactlyInAnyOrder(older.name(), rotName(older.name()));

		MvcResult refused = refresh(older.id(), older.cookie(current), newer.cookie());
		assertThat(status(refused)).isEqualTo(401);
		assertThat(cookieNames(refused)).containsExactlyInAnyOrder(older.name(), rotName(older.name()));

		// A sign-in sent before `newer` existed in the jar cannot touch it, however late it is answered.
		MvcResult signedIn = signIn(phone, PASSWORD);
		assertThat(status(signedIn)).isEqualTo(200);
		assertThat(cookieNames(signedIn)).doesNotContain(newer.name(), older.name(), LEGACY);
		assertLive(newer.id());
	}

	// ------------------------------------------------------------------ 12. CSRF

	@Test
	void aCsrfFailureChangesNothing() throws Exception {
		Seeded session = seed(register(phone(), null));

		for (String operation : List.of("refresh", "logout")) {
			for (MockHttpServletRequestBuilder request : List.of(
					csrfRequest(operation, ORIGIN, "another-value", session),
					csrfRequest(operation, "https://evil.example", CSRF, session),
					csrfRequest(operation, null, CSRF, session),
					csrfRequest(operation, ORIGIN, null, session))) {
				MvcResult result = mockMvc.perform(request).andReturn();

				assertThat(status(result)).as(operation).isEqualTo(403);
				assertThat(body(result).get("code").asString()).isEqualTo("CSRF_REJECTED");
				assertThat(cookieNames(result)).isEmpty();
			}
		}
		assertLive(session.id());
		assertThat(rows(session.id())).isEqualTo(1);
	}

	@Test
	void aRepeatedCsrfCookieCsrfHeaderOrOriginIsRefusedAndChangesNothing() throws Exception {
		Seeded session = seed(register(phone(), null));

		for (String operation : List.of("refresh", "logout")) {
			// cookieRequest already holds one of each; every copy added here agrees with it.
			for (MockHttpServletRequestBuilder request : List.of(
					cookieRequest(operation).cookie(new Cookie("XSRF-TOKEN", CSRF)),
					cookieRequest(operation).header("X-CSRF-Token", CSRF),
					cookieRequest(operation).header("Origin", ORIGIN))) {
				MvcResult result = mockMvc
					.perform(request.header("X-Session-Id", session.id().toString()).cookie(session.cookie()))
					.andReturn();

				assertThat(status(result)).as(operation).isEqualTo(403);
				assertThat(body(result).get("code").asString()).isEqualTo("CSRF_REJECTED");
				assertThat(cookieNames(result)).isEmpty();
			}
		}
		MvcResult bootstrap = mockMvc
			.perform(post("/api/v1/auth/csrf").with(fromNewIp()).header("Origin", ORIGIN).header("Origin", ORIGIN))
			.andReturn();
		assertThat(status(bootstrap)).isEqualTo(403);
		assertThat(cookieNames(bootstrap)).isEmpty();
		assertLive(session.id());
		assertThat(rows(session.id())).isEqualTo(1);
		// One of each still works.
		assertThat(status(refresh(session.id(), session.cookie()))).isEqualTo(200);
	}

	// ------------------------------------------------------------------ 13. CSRF bootstrap

	@Test
	void theCsrfBootstrapRequiresAnAllowedOrigin() throws Exception {
		for (MockHttpServletRequestBuilder request : List.of(post("/api/v1/auth/csrf"),
				post("/api/v1/auth/csrf").header("Origin", "https://evil.example"))) {
			MvcResult result = mockMvc.perform(request.with(fromNewIp())).andReturn();

			assertThat(status(result)).isEqualTo(403);
			assertThat(body(result).get("code").asString()).isEqualTo("CSRF_REJECTED");
			assertThat(cookieNames(result)).isEmpty();
		}
	}

	@Test
	void theCsrfBootstrapIssuesAServerValueOnlyWhenThereIsNone() throws Exception {
		MvcResult issued = mockMvc
			.perform(post("/api/v1/auth/csrf").with(fromNewIp())
				.header("Origin", ORIGIN)
				.header("X-CSRF-Token", "chosen-by-the-client"))
			.andReturn();

		assertThat(status(issued)).isEqualTo(204);
		assertThat(cookieNames(issued)).containsExactly("XSRF-TOKEN");
		assertThat(setCookieHeader(issued, "XSRF-TOKEN")).contains("Secure", "SameSite=Strict", "Path=/;")
			.doesNotContain("HttpOnly", "Max-Age=0");
		assertThat(setCookieValue(issued, "XSRF-TOKEN")).hasSizeGreaterThanOrEqualTo(32)
			.isNotEqualTo("chosen-by-the-client");

		MvcResult repeated = mockMvc
			.perform(post("/api/v1/auth/csrf").with(fromNewIp())
				.header("Origin", ORIGIN)
				.cookie(new Cookie("XSRF-TOKEN", OpaqueTokens.generate())))
			.andReturn();

		assertThat(status(repeated)).isEqualTo(204);
		assertThat(cookieNames(repeated)).isEmpty();
	}

	// ------------------------------------------------------------------ 14. legacy cookie

	@Test
	void theLegacyCookieNeverRefreshes() throws Exception {
		Seeded session = seed(register(phone(), null));
		Cookie legacy = new Cookie(LEGACY, session.token());

		for (UUID selector : new UUID[] { null, session.id() }) {
			MvcResult result = refresh(selector, legacy);

			assertThat(status(result)).as("selector %s", selector).isEqualTo(401);
			assertThat(cookieNames(result)).as("left for the sweep or a logout").isEmpty();
		}
		assertLive(session.id());
		assertThat(rows(session.id())).isEqualTo(1);
	}

	/** Also the harness control: a seeded token is a real credential to the unchanged application. */
	@Test
	void theLegacyCookieMayRevokeItsOwnFamily() throws Exception {
		String phone = register(phone(), null);
		Seeded session = seed(phone);
		Seeded other = seed(phone);

		assertThat(status(logout(null, new Cookie(LEGACY, session.token())))).isEqualTo(204);

		assertFullyRevoked(session.id(), 1);
		assertLive(other.id());
	}

	@Test
	void aLegacyLogoutClearsOnlyTheLegacyCookie() throws Exception {
		Seeded session = seed(register(phone(), null));

		MvcResult result = logout(null, new Cookie(LEGACY, session.token()));

		assertThat(cookieNames(result)).containsExactly(LEGACY);
	}

	@Test
	void theNextSignInEndsTheLegacySession() throws Exception {
		String phone = register(phone(), null);
		Seeded session = seed(phone);

		MvcResult result = signIn(phone, PASSWORD, new Cookie(LEGACY, session.token()));

		assertThat(status(result)).isEqualTo(200);
		assertFullyRevoked(session.id(), 1);
		assertThat(ids(body(result), "revokedSessionIds")).containsExactly(session.id().toString());
		assertThat(setCookieHeader(result, LEGACY)).contains("Max-Age=0");
	}

	// ------------------------------------------------------------------ 15. unconfirmed is not revoked

	@Test
	void aThrottledLogoutIsNotAConfirmationAndRevokesNothing() throws Exception {
		Seeded session = seed(register(phone(), null));
		String ip = newIp();
		for (int i = 0; i < 2; i++) {
			mockMvc.perform(cookieRequest("logout").with(fromIp(ip)).header("X-Session-Id", session.id().toString()))
				.andReturn();
		}

		MvcResult throttled = mockMvc
			.perform(cookieRequest("logout").with(fromIp(ip))
				.header("X-Session-Id", session.id().toString())
				.cookie(session.cookie()))
			.andReturn();

		assertThat(status(throttled)).isEqualTo(429);
		assertThat(throttled.getResponse().getHeader(HttpHeaders.RETRY_AFTER)).isNotBlank();
		assertThat(cookieNames(throttled)).isEmpty();
		assertLive(session.id());
	}

	@Test
	void aLogoutTheServerCannotCompleteIsNotAConfirmation() throws Exception {
		Seeded session = seed(register(phone(), null));
		failRevocationOf(session.id());

		MvcResult result = logout(session.id(), session.cookie());

		assertThat(status(result)).isGreaterThanOrEqualTo(500);
		assertThat(cookieNames(result)).as("the credential is kept for a retry").isEmpty();
		assertLive(session.id());
	}

	// ------------------------------------------------------------------ 16. legacy deadline

	@Test
	void theLegacyCookieIsReadOnlyBeforeItsDeadline() throws Exception {
		Instant deadline = Instant.parse("2099-01-01T00:00:00Z");
		String phone = register(phone(), null);
		Seeded before = seed(phone);
		Seeded at = seed(phone);
		Seeded after = seed(phone);

		operatorFactors.clock().advanceTo(deadline.minusSeconds(60));
		assertThat(status(logout(null, new Cookie(LEGACY, before.token())))).isEqualTo(204);
		assertFullyRevoked(before.id(), 1);

		for (Seeded session : List.of(at, after)) {
			// The test clock only moves forward and keeps ticking: "at" is the first instant not before it.
			operatorFactors.clock().advanceTo(session == at ? deadline : deadline.plusSeconds(3600));
			MvcResult ended = logout(null, new Cookie(LEGACY, session.token()));
			assertThat(status(ended)).isEqualTo(401);
			assertThat(cookieNames(ended)).isEmpty();
			MvcResult signedIn = signIn(phone, PASSWORD, new Cookie(LEGACY, session.token()));
			assertThat(status(signedIn)).isEqualTo(200);
			assertThat(cookieNames(signedIn)).as("not read, so not cleared either").doesNotContain(LEGACY);
			assertThat(ids(body(signedIn), "revokedSessionIds")).isEmpty();
			assertLive(session.id());
		}
	}

	@Test
	void aMalformedSelectorWithAValidLegacyCookieIsRefusedAndRevokesNothing() throws Exception {
		Seeded session = seed(register(phone(), null));

		MvcResult result = mockMvc
			.perform(cookieRequest("logout").header("X-Session-Id", "not-a-uuid")
				.cookie(new Cookie(LEGACY, session.token())))
			.andReturn();

		assertThat(status(result)).isEqualTo(400);
		assertThat(cookieNames(result)).isEmpty();
		assertLive(session.id());
	}

	// ------------------------------------------------------------------ 17. sweep against refresh

	/** The refresh holds the locks with its successor unwritten; the sweep waits and then revokes it too. */
	@Test
	void aSweepRacingARefreshLeavesNoLiveSuccessor() throws Exception {
		String phone = register(phone(), null);
		Seeded session = seed(phone);
		// Another account signs in, so its sign-in does not queue behind the refresh: only the sweep does.
		String next = register(phone(), null);
		UUID owner = jdbc.queryForObject("SELECT id FROM users WHERE phone = ?", UUID.class, phone);
		jdbc.execute("""
				CREATE FUNCTION qa_fault() RETURNS trigger LANGUAGE plpgsql AS $$
				BEGIN PERFORM pg_advisory_xact_lock(%d); RETURN NEW; END $$""".formatted(GATE_KEY));
		jdbc.execute("""
				CREATE TRIGGER qa_fault BEFORE INSERT ON refresh_tokens FOR EACH ROW
				WHEN (NEW.family_id = '%s'::uuid) EXECUTE FUNCTION qa_fault()""".formatted(session.id()));

		try (ExecutorService pool = Executors.newFixedThreadPool(2);
				Connection gate = dataSource.getConnection()) {
			gate.setAutoCommit(false);
			try (Statement statement = gate.createStatement()) {
				statement.execute("SELECT pg_advisory_xact_lock(" + GATE_KEY + ")");
			}
			Future<MvcResult> rotation = pool.submit(() -> refresh(session.id(), session.cookie()));
			awaitWaitingAdvisoryLocks(1);
			Future<MvcResult> sweeping = pool.submit(() -> signIn(next, PASSWORD, session.cookie()));
			awaitWaitingAdvisoryLocks(2);
			assertThat(jdbc.queryForObject("""
					SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 2 AND NOT granted
					AND classid::bigint = ? AND objid::bigint = ?""", Integer.class,
					(long) IdentityLocks.ACCOUNT_LOCK_CLASS, Integer.toUnsignedLong(owner.hashCode())))
				.as("the sweep waits for the account lock the refresh holds")
				.isEqualTo(1);
			assertThat(jdbc.queryForObject("SELECT count(DISTINCT user_id) FROM refresh_tokens", Integer.class))
				.as("the sign-in itself has already committed")
				.isEqualTo(2);
			gate.rollback();
			gate.setAutoCommit(true);

			MvcResult rotated = rotation.get(30, TimeUnit.SECONDS);
			MvcResult signedIn = sweeping.get(30, TimeUnit.SECONDS);
			assertThat(status(rotated)).isEqualTo(200);
			assertThat(status(signedIn)).isEqualTo(200);
			assertThat(ids(body(signedIn), "revokedSessionIds")).containsExactly(session.id().toString());
			assertFullyRevoked(session.id(), 2);
			dropFault();
			assertThat(status(refresh(session.id(), session.cookie(setCookieValue(rotated, session.name())))))
				.isEqualTo(401);
		}
	}

	// ------------------------------------------------------------------ 18. when a refused refresh clears

	@Test
	void aRefusedRefreshClearsOnlyWhenItsSessionIsConfirmedUnusable() throws Exception {
		String phone = register(phone(), null);
		Seeded revoked = seed(phone);
		Seeded expired = seed(phone);
		Seeded spent = seed(phone);
		jdbc.update("UPDATE refresh_tokens SET revoked_at = now(), revoke_reason = 'LOGOUT' WHERE family_id = ?",
				revoked.id());
		jdbc.update("UPDATE refresh_tokens SET expires_at = now() - interval '1 minute' WHERE family_id = ?",
				expired.id());
		MvcResult rotated = refresh(spent.id(), spent.cookie());
		assertThat(status(rotated)).isEqualTo(200);
		// The spent token itself has expired; its successor has not.
		jdbc.update("UPDATE refresh_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash = ?",
				OpaqueTokens.sha256Hex(spent.token()));

		for (Seeded session : List.of(revoked, expired)) {
			MvcResult refused = refresh(session.id(), session.cookie());
			assertThat(status(refused)).isEqualTo(401);
			assertThat(cookieNames(refused)).containsExactlyInAnyOrder(session.name(), rotName(session.name()));
		}
		MvcResult old = refresh(spent.id(), spent.cookie());
		assertThat(status(old)).isEqualTo(401);
		assertThat(cookieNames(old)).as("a spent token alone proves nothing about its successors").isEmpty();
		assertThat(status(refresh(spent.id(), spent.cookie(setCookieValue(rotated, spent.name()))))).isEqualTo(200);
	}

	@Test
	void aSpentTokenClearsNothingWhenItsFamilyCannotBeRevoked() throws Exception {
		Seeded session = seed(register(phone(), null));
		assertThat(status(refresh(session.id(), session.cookie()))).isEqualTo(200);
		failRevocationOf(session.id());

		MvcResult reused = refresh(session.id(), session.cookie());

		assertThat(status(reused)).isGreaterThanOrEqualTo(500);
		assertThat(cookieNames(reused)).isEmpty();
		assertLive(session.id());
	}

	// ------------------------------------------------------------------ 19. CSRF bootstrap cookies and limits

	@Test
	void theCsrfBootstrapReplacesOnlyAMissingOrMalformedValueAndIsNotCacheable() throws Exception {
		for (String malformed : List.of("", "short", CSRF, "x".repeat(44), "!".repeat(43))) {
			MvcResult result = bootstrap(newIp(), new Cookie("XSRF-TOKEN", malformed));

			assertThat(status(result)).as(malformed).isEqualTo(204);
			assertThat(setCookieValue(result, "XSRF-TOKEN")).matches("[A-Za-z0-9_-]{43}").isNotEqualTo(malformed);
		}
		MvcResult kept = bootstrap(newIp(), new Cookie("XSRF-TOKEN", OpaqueTokens.generate()));
		assertThat(status(kept)).isEqualTo(204);
		assertThat(cookieNames(kept)).isEmpty();
		assertThat(kept.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("no-store");

		String value = OpaqueTokens.generate();
		MvcResult ambiguous = bootstrap(newIp(), new Cookie("XSRF-TOKEN", value), new Cookie("XSRF-TOKEN", value));
		assertThat(status(ambiguous)).isEqualTo(403);
		assertThat(body(ambiguous).get("code").asString()).isEqualTo("CSRF_REJECTED");
		assertThat(cookieNames(ambiguous)).isEmpty();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens", Integer.class)).isZero();
	}

	@Test
	void theCsrfBootstrapAndLogoutHaveSeparateLimits() throws Exception {
		Seeded session = seed(register(phone(), null));
		String ip = newIp();
		for (int i = 0; i < 2; i++) {
			assertThat(status(bootstrap(ip))).isEqualTo(204);
		}

		MvcResult throttled = bootstrap(ip);

		assertThat(status(throttled)).isEqualTo(429);
		assertThat(throttled.getResponse().getHeader(HttpHeaders.RETRY_AFTER)).isNotBlank();
		assertThat(cookieNames(throttled)).isEmpty();
		MvcResult ended = mockMvc
			.perform(cookieRequest("logout").with(fromIp(ip))
				.header("X-Session-Id", session.id().toString())
				.cookie(session.cookie()))
			.andReturn();
		assertThat(status(ended)).as("the same address still has its logout allowance").isEqualTo(204);
	}

	// ------------------------------------------------------------------ 20. bounded sweep, what counts

	@Test
	void theSweepLimitCountsCandidatesAndADuplicateLeavesItIncomplete() throws Exception {
		String phone = register(phone(), null);
		Seeded valid = seed(phone);
		List<Cookie> cookies = new ArrayList<>();
		for (int i = 0; i < 10; i++) {
			cookies.add(new Cookie(cookieName(UUID.randomUUID()), OpaqueTokens.generate()));
		}
		cookies.add(valid.cookie());

		MvcResult capped = signIn(phone, PASSWORD, cookies.toArray(Cookie[]::new));

		assertThat(ids(body(capped), "revokedSessionIds")).isEmpty();
		assertThat(body(capped).get("sweepComplete").asBoolean()).isFalse();
		assertThat(cookieNames(capped)).as("nothing was confirmed, so no carried cookie is touched").hasSize(3)
			.doesNotContain(valid.name());
		assertLive(valid.id());

		MvcResult duplicated = signIn(phone, PASSWORD, valid.cookie(),
				new Cookie(valid.name(), OpaqueTokens.generate()));

		assertThat(ids(body(duplicated), "revokedSessionIds")).isEmpty();
		assertThat(body(duplicated).get("sweepComplete").asBoolean()).isFalse();
		assertThat(cookieNames(duplicated)).doesNotContain(valid.name());
		assertLive(valid.id());
	}

	// ------------------------------------------------------------------ helpers

	/** A live session as a sign-in leaves it, with the token the test knows. */
	private record Seeded(UUID id, String token) {

		String name() {
			return cookieName(id);
		}

		Cookie cookie() {
			return cookie(token);
		}

		Cookie cookie(String value) {
			return new Cookie(name(), value);
		}

	}

	/** The readable rotation-evidence cookie of the session whose refresh cookie is {@code refreshName} (ADR-0023). */
	private static String rotName(String refreshName) {
		return refreshName.replace("bb_rt_", "bb_rot_");
	}

	private static String cookieName(UUID session) {
		return "bb_rt_" + session;
	}

	private Seeded seed(String phone) {
		UUID family = UUID.randomUUID();
		String token = OpaqueTokens.generate();
		int inserted = jdbc.update("""
				INSERT INTO refresh_tokens (user_id, token_hash, expires_at, family_id, family_expires_at, token_version)
				SELECT id, ?, now() + interval '1 day', ?, now() + interval '1 day', token_version
				FROM users WHERE phone = ?""", OpaqueTokens.sha256Hex(token), family, phone);
		assertThat(inserted).isEqualTo(1);
		return new Seeded(family, token);
	}

	/** An active, a revoked, an expired and an unknown family, in that order. */
	private List<UUID> familiesInEveryState() throws Exception {
		String phone = register(phone(), null);
		UUID active = seed(phone).id();
		UUID revoked = seed(phone).id();
		UUID expired = seed(phone).id();
		jdbc.update("UPDATE refresh_tokens SET revoked_at = now(), revoke_reason = 'LOGOUT' WHERE family_id = ?",
				revoked);
		jdbc.update("UPDATE refresh_tokens SET expires_at = now() - interval '1 minute' WHERE family_id = ?", expired);
		return List.of(active, revoked, expired, UUID.randomUUID());
	}

	/** An administrator with a real factor, so a correct password answers 202 and a code can be given. */
	private String admin() throws Exception {
		String phone = register(phone(), null);
		jdbc.update("UPDATE users SET role = 'ADMIN' WHERE phone = ?", phone);
		operatorFactors.enroll(jdbc.queryForObject("SELECT id FROM users WHERE phone = ?", UUID.class, phone));
		return phone;
	}

	/** Makes every revocation of this family fail, as a database fault would. Test database only. */
	private void failRevocationOf(UUID family) {
		jdbc.execute("""
				CREATE FUNCTION qa_fault() RETURNS trigger LANGUAGE plpgsql AS $$
				BEGIN RAISE EXCEPTION 'injected test fault'; END $$""");
		jdbc.execute("""
				CREATE TRIGGER qa_fault BEFORE UPDATE ON refresh_tokens FOR EACH ROW
				WHEN (NEW.family_id = '%s'::uuid AND NEW.revoked_at IS NOT NULL)
				EXECUTE FUNCTION qa_fault()""".formatted(family));
	}

	private MvcResult bootstrap(String ip, Cookie... cookies) throws Exception {
		MockHttpServletRequestBuilder request = post("/api/v1/auth/csrf").with(fromIp(ip)).header("Origin", ORIGIN);
		if (cookies.length > 0) {
			request.cookie(cookies);
		}
		return mockMvc.perform(request).andReturn();
	}

	private void awaitWaitingAdvisoryLocks(int expected) throws InterruptedException {
		long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
		while (jdbc.queryForObject("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted",
				Integer.class) != expected) {
			assertThat(System.nanoTime()).as("the expected lock state was not reached").isLessThan(deadline);
			Thread.sleep(10);
		}
	}

	private MockHttpServletRequestBuilder cookieRequest(String operation) {
		return post("/api/v1/auth/" + operation).with(fromNewIp())
			.header("Origin", ORIGIN)
			.header("X-CSRF-Token", CSRF)
			.cookie(new Cookie("XSRF-TOKEN", CSRF));
	}

	private MockHttpServletRequestBuilder csrfRequest(String operation, String origin, String header, Seeded session) {
		MockHttpServletRequestBuilder request = post("/api/v1/auth/" + operation).with(fromNewIp())
			.header("X-Session-Id", session.id().toString())
			.cookie(session.cookie(), new Cookie("XSRF-TOKEN", CSRF));
		if (origin != null) {
			request.header("Origin", origin);
		}
		if (header != null) {
			request.header("X-CSRF-Token", header);
		}
		return request;
	}

	private MvcResult send(String operation, UUID selector, Cookie... cookies) throws Exception {
		MockHttpServletRequestBuilder request = cookieRequest(operation);
		if (selector != null) {
			request.header("X-Session-Id", selector.toString());
		}
		if (cookies.length > 0) {
			request.cookie(cookies);
		}
		return mockMvc.perform(request).andReturn();
	}

	private MvcResult refresh(UUID selector, Cookie... cookies) throws Exception {
		return send("refresh", selector, cookies);
	}

	private MvcResult logout(UUID selector, Cookie... cookies) throws Exception {
		return send("logout", selector, cookies);
	}

	private MvcResult signIn(String identifier, String password, Cookie... cookies) throws Exception {
		return credentials("/api/v1/auth/login", Map.of("identifier", identifier, "password", password), cookies);
	}

	private MvcResult verifyMfa(String challenge, String code, Cookie... cookies) throws Exception {
		return credentials("/api/v1/auth/mfa/verify", Map.of("challengeToken", challenge, "code", code), cookies);
	}

	private MvcResult credentials(String path, Map<String, String> body, Cookie... cookies) throws Exception {
		MockHttpServletRequestBuilder request = post(path).with(fromNewIp())
			.header("Origin", ORIGIN)
			.contentType(MediaType.APPLICATION_JSON)
			.content(json.writeValueAsString(body));
		if (cookies.length > 0) {
			request.cookie(cookies);
		}
		return mockMvc.perform(request).andReturn();
	}

	private static int status(MvcResult result) {
		return result.getResponse().getStatus();
	}

	private JsonNode body(MvcResult result) throws Exception {
		return json.readTree(result.getResponse().getContentAsString());
	}

	/** Status, problem body without its trace id, and the names of the cookies set or cleared. */
	private String answer(MvcResult result) throws Exception {
		String content = result.getResponse().getContentAsString();
		if (!content.isEmpty()) {
			ObjectNode problem = (ObjectNode) json.readTree(content);
			problem.remove("traceId");
			content = problem.toString();
		}
		return status(result) + " " + content + " cookies=" + cookieNames(result);
	}

	private static List<String> ids(JsonNode body, String field) {
		assertThat(body.has(field)).as("%s in the response", field).isTrue();
		List<String> ids = new ArrayList<>();
		body.get(field).forEach(node -> ids.add(node.asString()));
		return ids;
	}

	private static List<String> cookieNames(MvcResult result) {
		return result.getResponse()
			.getHeaders(HttpHeaders.SET_COOKIE)
			.stream()
			.map(header -> header.substring(0, header.indexOf('=')))
			.toList();
	}

	private UUID familyOf(String token) {
		return jdbc.queryForObject("SELECT family_id FROM refresh_tokens WHERE token_hash = ?", UUID.class,
				OpaqueTokens.sha256Hex(token));
	}

	private int rows(UUID family) {
		return jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE family_id = ?", Integer.class, family);
	}

	private int active(UUID family) {
		return jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE family_id = ? AND revoked_at IS NULL",
				Integer.class, family);
	}

	private void assertLive(UUID family) {
		assertThat(active(family)).as("the session is not revoked").isPositive();
	}

	private void assertFullyRevoked(UUID family, int expectedRows) {
		assertThat(rows(family)).isEqualTo(expectedRows);
		assertThat(active(family)).as("unrevoked rows of the session").isZero();
	}

}
