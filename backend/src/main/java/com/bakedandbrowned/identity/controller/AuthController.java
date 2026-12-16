package com.bakedandbrowned.identity.controller;

import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.bakedandbrowned.common.ratelimit.RateLimiter;
import com.bakedandbrowned.common.security.CsrfGuard;
import com.bakedandbrowned.common.web.ApiException;
import com.bakedandbrowned.identity.dto.AuthResponse;
import com.bakedandbrowned.identity.dto.LoginRequest;
import com.bakedandbrowned.identity.dto.MfaChallengeResponse;
import com.bakedandbrowned.identity.dto.MfaVerifyRequest;
import com.bakedandbrowned.identity.dto.RegisterRequest;
import com.bakedandbrowned.identity.dto.SignInResponse;
import com.bakedandbrowned.identity.dto.UserResponse;
import com.bakedandbrowned.identity.service.AuthService;
import com.bakedandbrowned.identity.service.AuthSession;
import com.bakedandbrowned.identity.service.MfaChallenge;
import com.bakedandbrowned.identity.mfa.MfaUnavailableException;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;

/**
 * Contract tag {@code Auth}: {@code /api/v1/auth/*}.
 * <p>
 * The two operations that take a password or a one-time code ({@code login}, {@code mfa/verify})
 * accept only JSON bodies, never a query string (a secret in a URL ends up in logs and history),
 * and refuse a browser request from an origin that is not allowed. Their responses are never
 * cached: Spring Security's default {@code Cache-Control: no-cache, no-store} applies to every
 * response of this chain, errors included.
 */
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

	static final String SESSION_HEADER = "X-Session-Id";

	private static final int SWEEP_LIMIT = 10;

	private static final Logger log = LoggerFactory.getLogger(AuthController.class);

	private final AuthService auth;

	private final AuthCookies cookies;

	private final CsrfGuard csrf;

	private final RateLimiter rateLimiter;

	AuthController(AuthService auth, AuthCookies cookies, CsrfGuard csrf, RateLimiter rateLimiter) {
		this.auth = auth;
		this.cookies = cookies;
		this.csrf = csrf;
		this.rateLimiter = rateLimiter;
	}

	@PostMapping("/register")
	ResponseEntity<UserResponse> register(@Valid @RequestBody RegisterRequest body, HttpServletRequest request) {
		rateLimiter.check("register", request.getRemoteAddr());
		return ResponseEntity.status(HttpStatus.CREATED).body(auth.register(body));
	}

	/**
	 * 200 with a session for a customer; 202 with an MFA challenge and no session or cookie for an
	 * administrator. Only the 200 sweeps.
	 */
	@PostMapping(path = "/login", consumes = MediaType.APPLICATION_JSON_VALUE)
	ResponseEntity<Object> login(@Valid @RequestBody LoginRequest body, HttpServletRequest request,
			HttpServletResponse response) {
		guardCredentials(request);
		rateLimiter.check("login", request.getRemoteAddr());
		return switch (auth.login(body)) {
			case AuthSession session -> ResponseEntity.ok(signedIn(session, request, response));
			case MfaChallenge challenge -> ResponseEntity.status(HttpStatus.ACCEPTED)
				.body(MfaChallengeResponse.of(challenge.token(), challenge.expiresInSeconds()));
		};
	}

	/** The one place an administrator's session, with its cookies, is created. */
	@PostMapping(path = "/mfa/verify", consumes = MediaType.APPLICATION_JSON_VALUE)
	SignInResponse verifyMfa(@Valid @RequestBody MfaVerifyRequest body, HttpServletRequest request,
			HttpServletResponse response) {
		guardCredentials(request);
		rateLimiter.check("mfa-verify", request.getRemoteAddr());
		AuthSession session;
		try {
			session = auth.verifyMfa(body);
		}
		catch (MfaUnavailableException ex) {
			// Rolled back already: nothing was counted, consumed or issued. Say only that it is unavailable.
			throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "MFA_UNAVAILABLE",
					"Verification is temporarily unavailable.");
		}
		return signedIn(session, request, response);
	}

	/** Hands a browser with no CSRF token a server-generated one; reads and changes no session. */
	@PostMapping("/csrf")
	ResponseEntity<Void> csrfToken(HttpServletRequest request, HttpServletResponse response) {
		csrf.requireAllowedOrigin(request);
		rateLimiter.check("csrf", request.getRemoteAddr());
		if (!cookies.bootstrapCsrf(request, response)) {
			throw ApiException.forbidden(CsrfGuard.CSRF_REJECTED,
					"The request failed cross-site request forgery checks.");
		}
		return ResponseEntity.noContent().build();
	}

	@PostMapping("/refresh")
	AuthResponse refresh(HttpServletRequest request, HttpServletResponse response) {
		rateLimiter.check("refresh", request.getRemoteAddr());
		csrf.verify(request);
		UUID sessionId = selectedSession(request);
		try {
			return startSession(auth.refresh(sessionId,
					sessionId == null ? null : cookies.sessionToken(request, sessionId)), response);
		}
		catch (AuthService.SessionEndedException ex) {
			// This session is confirmed unusable; stop the browser from presenting its cookie again.
			if (sessionId != null) {
				cookies.clearSession(response, sessionId);
			}
			throw ex;
		}
	}

	/** 204 only when the server has confirmed that the named session is revoked (ADR-0038). */
	@PostMapping("/logout")
	ResponseEntity<Void> logout(HttpServletRequest request, HttpServletResponse response) {
		csrf.verify(request);
		rateLimiter.check("logout", request.getRemoteAddr());
		UUID sessionId = selectedSession(request);
		if (sessionId != null) {
			requireRevoked(sessionId, cookies.sessionToken(request, sessionId));
			cookies.clearSession(response, sessionId);
		}
		else {
			requireRevoked(null, cookies.legacyToken(request));
			cookies.clear(response, AuthCookies.LEGACY_COOKIE);
		}
		return ResponseEntity.noContent().build();
	}

	@GetMapping("/me")
	UserResponse me(@AuthenticationPrincipal Jwt jwt) {
		return auth.currentUser(UUID.fromString(jwt.getSubject()));
	}

	/** No secret in a URL, and no cross-site browser request, before anything is read or counted. */
	private void guardCredentials(HttpServletRequest request) {
		if (request.getQueryString() != null) {
			throw new ApiException(HttpStatus.BAD_REQUEST, "MALFORMED_REQUEST",
					"This operation takes no query parameters.");
		}
		csrf.verifyOriginIfPresent(request);
	}

	/** The session the {@code X-Session-Id} header names, or {@code null} without the header. */
	private static @Nullable UUID selectedSession(HttpServletRequest request) {
		List<String> selectors = Collections.list(request.getHeaders(SESSION_HEADER));
		if (selectors.isEmpty()) {
			return null;
		}
		if (selectors.size() != 1 || !AuthCookies.SESSION_ID.matcher(selectors.get(0)).matches()) {
			throw new ApiException(HttpStatus.BAD_REQUEST, "MALFORMED_REQUEST",
					"X-Session-Id must be one session identifier.");
		}
		return UUID.fromString(selectors.get(0));
	}

	/** One answer for every credential that authorizes nothing, whatever the named session's state. */
	private void requireRevoked(@Nullable UUID sessionId, @Nullable String token) {
		if (token == null || auth.revokeSession(sessionId, token).isEmpty()) {
			throw ApiException.unauthorized("LOGOUT_UNCONFIRMED", "The sign-out could not be confirmed.");
		}
	}

	private AuthResponse startSession(AuthSession session, HttpServletResponse response) {
		cookies.setSession(response, session.response().sessionId(), session.refreshToken(),
				session.refreshTokenLifetime());
		return session.response();
	}

	/**
	 * A sign-in that has already committed: sets its cookies, then ends the other sessions whose cookies
	 * the request carried (ADR-0038, section 6). At most {@value #SWEEP_LIMIT} candidates are processed.
	 * Each revocation is its own transaction, so a failure undoes neither the sign-in nor another one.
	 */
	private SignInResponse signedIn(AuthSession session, HttpServletRequest request, HttpServletResponse response) {
		AuthResponse body = startSession(session, response);
		List<AuthCookies.Candidate> candidates = cookies.sweepCandidates(request)
			.stream()
			.filter(candidate -> !body.sessionId().equals(candidate.sessionId()))
			.toList();
		Set<UUID> revoked = new LinkedHashSet<>();
		boolean complete = candidates.size() <= SWEEP_LIMIT;
		for (AuthCookies.Candidate candidate : candidates.subList(0, Math.min(candidates.size(), SWEEP_LIMIT))) {
			String token = candidate.value();
			if (token == null) {
				complete = false; // duplicated: which is the session's cannot be known
				continue;
			}
			try {
				Optional<UUID> ended = auth.revokeSession(candidate.sessionId(), token);
				if (ended.isPresent()) {
					revoked.add(ended.get());
					cookies.clear(response, candidate.name());
				}
				else {
					complete = false; // unknown or another family's: nothing is confirmed, so it is kept
				}
			}
			catch (RuntimeException ex) {
				// The cookie is kept for a later attempt; nothing about it is claimed.
				log.warn("Sign-in sweep could not revoke a carried session", ex);
				complete = false;
			}
		}
		return SignInResponse.of(body, List.copyOf(revoked), complete);
	}

}
