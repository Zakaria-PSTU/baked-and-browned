package com.bakedandbrowned.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

import com.bakedandbrowned.AdminSessions;
import com.bakedandbrowned.IntegrationTest;
import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig;
import com.bakedandbrowned.identity.repository.RefreshTokenRepository;
import com.bakedandbrowned.identity.repository.SessionKeys;
import com.bakedandbrowned.identity.service.AuthService;
import com.bakedandbrowned.identity.service.AuthSession;
import com.bakedandbrowned.identity.service.OpaqueTokens;

import jakarta.servlet.http.Cookie;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Shared setup for identity tests: users (and, by cascade, refresh tokens) are truncated before and
 * after each test, like the schema tests do. Every request gets its own client IP so the
 * per-IP rate limits never couple unrelated tests.
 */
@IntegrationTest
abstract class IdentityIntegrationTest {

	static final String ORIGIN = "http://localhost:4200";

	static final String PASSWORD = "correct horse battery";

	private static final AtomicInteger IP = new AtomicInteger();

	@Autowired
	protected MockMvc mockMvc;

	@Autowired
	protected JdbcTemplate jdbc;

	@Autowired
	protected JsonMapper json;

	@Autowired
	private org.springframework.security.oauth2.jwt.JwtEncoder fixtureEncoder;

	/** Present only in tests that import the operator MFA fixtures: back to real time between tests. */
	@Autowired(required = false)
	private OperatorMfaTestConfig.TestClock operatorClock;

	@BeforeEach
	@AfterEach
	void resetUsers() {
		jdbc.execute("TRUNCATE users CASCADE");
		if (operatorClock != null) {
			operatorClock.reset();
		}
	}

	@Autowired
	private AuthService sessionService;

	@Autowired
	private RefreshTokenRepository sessionTokens;

	/**
	 * Refreshes as the API does, naming the session of the presented token (ADR-0038). A token that no
	 * session holds names one that does not exist.
	 */
	AuthSession refreshOwnSession(String token) {
		UUID session = sessionTokens.findSessionKeysByTokenHash(OpaqueTokens.sha256Hex(token))
			.map(SessionKeys::familyId)
			.orElseGet(UUID::randomUUID);
		return sessionService.refresh(session, token);
	}

	/** A unique valid Bangladeshi mobile number. */
	static String phone() {
		return "+8801" + ThreadLocalRandom.current().nextInt(3, 10) + "%08d".formatted(ThreadLocalRandom.current().nextInt(100_000_000));
	}

	/** A fresh client IP for one request (or a group sharing it). */
	static RequestPostProcessor fromNewIp() {
		return fromIp(newIp());
	}

	static String newIp() {
		int n = IP.incrementAndGet();
		return "10.%d.%d.%d".formatted((n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
	}

	static RequestPostProcessor fromIp(String ip) {
		return request -> {
			request.setRemoteAddr(ip);
			return request;
		};
	}

	String register(String phone, String email) throws Exception {
		Map<String, Object> request = new LinkedHashMap<>();
		request.put("fullName", "Nusrat Jahan");
		request.put("phone", phone);
		request.put("email", email);
		request.put("password", PASSWORD);
		String body = json.writeValueAsString(request);
		mockMvc.perform(post("/api/v1/auth/register").with(fromNewIp()).contentType(MediaType.APPLICATION_JSON).content(body))
			.andExpect(status().isCreated());
		return phone;
	}

	Session login(String identifier, String password) throws Exception {
		String body = json.writeValueAsString(Map.of("identifier", identifier, "password", password));
		MvcResult result = mockMvc
			.perform(post("/api/v1/auth/login").with(fromNewIp()).contentType(MediaType.APPLICATION_JSON).content(body))
			.andExpect(status().isOk())
			.andReturn();
		return Session.from(result, json);
	}

	/** A password sign-in that is not expected to open a session, with the response it got. */
	JsonNode loginWithoutSession(String identifier, String password, int status) throws Exception {
		String body = json.writeValueAsString(Map.of("identifier", identifier, "password", password));
		MvcResult result = mockMvc
			.perform(post("/api/v1/auth/login").with(fromNewIp()).contentType(MediaType.APPLICATION_JSON).content(body))
			.andExpect(status().is(status))
			.andReturn();
		assertThat(result.getResponse().getHeaders(HttpHeaders.SET_COOKIE)).isEmpty();
		return json.readTree(result.getResponse().getContentAsString());
	}

	/**
	 * An ADMIN that an accepted one-time code signed in (ADR-0037): its password alone opens no session
	 * any more, so tests that need one use the rows such a sign-in leaves ({@link AdminSessions}).
	 */
	Session signedInAdmin(String phone) {
		return signedInAdmin(phone, Instant.now());
	}

	Session signedInAdmin(String phone, Instant now) {
		UUID id = jdbc.queryForObject("SELECT id FROM users WHERE phone = ?", UUID.class, phone);
		AdminSessions.SignedIn signedIn = AdminSessions.signedIn(jdbc, fixtureEncoder, id, now, Duration.ofHours(8),
				Duration.ofHours(12));
		return new Session(signedIn.accessToken(), signedIn.refreshToken(), "xsrf-" + UUID.randomUUID(), null);
	}

	/** {@code POST /auth/refresh} as a browser would send it, with a valid CSRF pair. */
	static MockHttpServletRequestBuilder refreshRequest(Session session) {
		return post("/api/v1/auth/refresh").with(fromNewIp())
			.header("Origin", ORIGIN)
			.header("X-CSRF-Token", session.xsrfToken())
			.header("X-Session-Id", session.sessionId())
			.cookie(session.refreshCookie(), new Cookie("XSRF-TOKEN", session.xsrfToken()));
	}

	/** The value of the named cookie in the response's Set-Cookie headers, or null. */
	static String setCookieValue(MvcResult result, String name) {
		String header = setCookieHeader(result, name);
		return header == null ? null : header.substring(name.length() + 1, header.indexOf(';'));
	}

	static String setCookieHeader(MvcResult result, String name) {
		List<String> headers = result.getResponse().getHeaders(HttpHeaders.SET_COOKIE);
		return headers.stream().filter(h -> h.startsWith(name + "=")).findFirst().orElse(null);
	}

	record Session(String accessToken, String refreshToken, String xsrfToken, JsonNode body) {

		static Session from(MvcResult result, JsonMapper json) throws Exception {
			JsonNode body = json.readTree(result.getResponse().getContentAsString());
			String refresh = setCookieValue(result, "bb_rt_" + body.get("sessionId").asString());
			String xsrf = setCookieValue(result, "XSRF-TOKEN");
			assertThat(refresh).isNotBlank();
			assertThat(xsrf).isNotBlank();
			return new Session(body.get("accessToken").asString(), refresh, xsrf, body);
		}

		/** The family named by the access token's {@code sid} (also for rows a fixture wrote). */
		String sessionId() {
			String payload = new String(Base64.getUrlDecoder().decode(accessToken.split("\\.")[1]), StandardCharsets.UTF_8);
			return payload.replaceAll(".*\"sid\":\"([^\"]+)\".*", "$1");
		}

		/** This session's own refresh cookie, as the browser holds it. */
		Cookie refreshCookie() {
			return new Cookie("bb_rt_" + sessionId(), refreshToken);
		}

		String bearer() {
			return "Bearer " + accessToken;
		}

	}

}
