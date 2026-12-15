package com.bakedandbrowned.identity.controller;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;

import org.jspecify.annotations.Nullable;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.stereotype.Component;

import com.bakedandbrowned.common.security.CsrfGuard;
import com.bakedandbrowned.common.security.SecurityProperties;
import com.bakedandbrowned.identity.service.OpaqueTokens;

import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/**
 * Auth cookies (ADR-0038):
 * <ul>
 * <li>{@code bb_rt_<sessionId>}: one session's opaque refresh token; {@code HttpOnly},
 * {@code Secure}, {@code SameSite=Strict}, sent only to {@value #REFRESH_PATH}.</li>
 * <li>{@code XSRF-TOKEN}: a random CSRF token shared by every session, readable by the SPA (not
 * {@code HttpOnly}), which echoes it in {@code X-CSRF-Token}; rotated with every session and never
 * cleared.</li>
 * <li>{@code bb_rot_<sessionId>}: a random, non-secret rotation marker for one session, readable by the
 * SPA, replaced only by that session's sign-in or refresh response and cleared with the session. It is
 * the browser-side evidence that a refresh response was stored (ADR-0023): unlike {@code XSRF-TOKEN}
 * the CSRF bootstrap never writes it. It authenticates nothing and is never stored server-side.</li>
 * <li>{@value #LEGACY_COOKIE}: the former single refresh cookie; never set, only able to end its own
 * session until the legacy deadline.</li>
 * </ul>
 */
@Component
class AuthCookies {

	static final String SESSION_PREFIX = "bb_rt_";

	static final String ROTATION_PREFIX = "bb_rot_";

	static final String LEGACY_COOKIE = "refresh_token";

	static final String REFRESH_PATH = "/api/v1/auth";

	/** The canonical form of a session id: lowercase and hyphenated. */
	static final Pattern SESSION_ID = Pattern
		.compile("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}");

	/** What {@link OpaqueTokens#generate} produces: 32 bytes, base64url without padding. */
	private static final Pattern CSRF_VALUE = Pattern.compile("[A-Za-z0-9_-]{43}");

	private final boolean secure;

	private final @Nullable Instant legacyUntil;

	private final Clock clock;

	AuthCookies(SecurityProperties properties, Clock clock) {
		this.secure = properties.secureCookies();
		SecurityProperties.LegacyCookie legacy = properties.legacyCookie();
		this.legacyUntil = legacy == null ? null : legacy.acceptUntil();
		this.clock = clock;
	}

	/** A carried refresh cookie the sign-in sweep may act on. */
	record Candidate(String name, @Nullable UUID sessionId, List<String> values) {

		/** The value, or {@code null} if the name was sent more than once. */
		@Nullable String value() {
			return values.size() == 1 ? values.get(0) : null;
		}

	}

	/** The session's refresh token, or {@code null} unless exactly one cookie carries its name. */
	@Nullable String sessionToken(HttpServletRequest request, UUID sessionId) {
		return only(request, SESSION_PREFIX + sessionId);
	}

	/** The legacy cookie's token, or {@code null} after the deadline or unless there is exactly one. */
	@Nullable String legacyToken(HttpServletRequest request) {
		return legacyAccepted() ? only(request, LEGACY_COOKIE) : null;
	}

	/**
	 * The refresh cookies this request carried, one per name: a readable legacy cookie first, then the
	 * session cookies in request order. Any other name, a malformed one included, is not returned.
	 */
	List<Candidate> sweepCandidates(HttpServletRequest request) {
		Map<String, Candidate> named = new LinkedHashMap<>();
		if (legacyAccepted()) {
			List<String> legacy = values(request, LEGACY_COOKIE);
			if (!legacy.isEmpty()) {
				named.put(LEGACY_COOKIE, new Candidate(LEGACY_COOKIE, null, legacy));
			}
		}
		Cookie[] cookies = request.getCookies();
		if (cookies != null) {
			for (Cookie cookie : cookies) {
				String name = cookie.getName();
				if (name.startsWith(SESSION_PREFIX)
						&& SESSION_ID.matcher(name.substring(SESSION_PREFIX.length())).matches()) {
					named
						.computeIfAbsent(name, n -> new Candidate(n,
								UUID.fromString(n.substring(SESSION_PREFIX.length())), new ArrayList<>()))
						.values()
						.add(cookie.getValue());
				}
			}
		}
		return List.copyOf(named.values());
	}

	/**
	 * {@code maxAge} is the refresh token's remaining lifetime (AuthService), so the cookies never
	 * outlive the token, including near the session's absolute end (ADR-0025).
	 */
	void setSession(HttpServletResponse response, UUID sessionId, String refreshToken, Duration maxAge) {
		add(response, refreshCookie(SESSION_PREFIX + sessionId, refreshToken).maxAge(maxAge));
		add(response, csrfCookie(OpaqueTokens.generate()).maxAge(maxAge));
		add(response, rotationCookie(sessionId, OpaqueTokens.generate()).maxAge(maxAge));
	}

	/** {@code name} is {@link #LEGACY_COOKIE} or a validated session cookie name, never raw input. */
	void clear(HttpServletResponse response, String name) {
		add(response, refreshCookie(name, "").maxAge(Duration.ZERO));
		if (name.startsWith(SESSION_PREFIX)) {
			add(response, rotationCookie(UUID.fromString(name.substring(SESSION_PREFIX.length())), "")
				.maxAge(Duration.ZERO));
		}
	}

	void clearSession(HttpServletResponse response, UUID sessionId) {
		clear(response, SESSION_PREFIX + sessionId);
	}

	/**
	 * Gives the browser a CSRF token if it holds none of the server's form. An existing one is left as
	 * it is, so a value in use is never replaced. A new one lasts for the browser session: the next
	 * sign-in or refresh replaces it.
	 * @return false if the request carried more than one, which is ambiguous; nothing is set then
	 */
	boolean bootstrapCsrf(HttpServletRequest request, HttpServletResponse response) {
		List<String> carried = values(request, CsrfGuard.COOKIE);
		if (carried.size() > 1) {
			return false;
		}
		if (carried.isEmpty() || !CSRF_VALUE.matcher(carried.get(0)).matches()) {
			add(response, csrfCookie(OpaqueTokens.generate()));
		}
		return true;
	}

	private boolean legacyAccepted() {
		return legacyUntil != null && clock.instant().isBefore(legacyUntil);
	}

	private static List<String> values(HttpServletRequest request, String name) {
		List<String> values = new ArrayList<>();
		Cookie[] cookies = request.getCookies();
		if (cookies != null) {
			for (Cookie cookie : cookies) {
				if (name.equals(cookie.getName())) {
					values.add(cookie.getValue());
				}
			}
		}
		return values;
	}

	private static @Nullable String only(HttpServletRequest request, String name) {
		List<String> values = values(request, name);
		return values.size() == 1 ? values.get(0) : null;
	}

	private static void add(HttpServletResponse response, ResponseCookie.ResponseCookieBuilder cookie) {
		response.addHeader(HttpHeaders.SET_COOKIE, cookie.build().toString());
	}

	private ResponseCookie.ResponseCookieBuilder refreshCookie(String name, String value) {
		return ResponseCookie.from(name, value).httpOnly(true).secure(secure).sameSite("Strict").path(REFRESH_PATH);
	}

	private ResponseCookie.ResponseCookieBuilder rotationCookie(UUID sessionId, String value) {
		return ResponseCookie.from(ROTATION_PREFIX + sessionId, value)
			.httpOnly(false)
			.secure(secure)
			.sameSite("Strict")
			.path("/");
	}

	private ResponseCookie.ResponseCookieBuilder csrfCookie(String value) {
		return ResponseCookie.from(CsrfGuard.COOKIE, value)
			.httpOnly(false)
			.secure(secure)
			.sameSite("Strict")
			.path("/");
	}

}
