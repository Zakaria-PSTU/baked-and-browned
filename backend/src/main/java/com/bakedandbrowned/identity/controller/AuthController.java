package com.bakedandbrowned.identity.controller;

import java.util.UUID;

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
	 * administrator.
	 */
	@PostMapping(path = "/login", consumes = MediaType.APPLICATION_JSON_VALUE)
	ResponseEntity<Object> login(@Valid @RequestBody LoginRequest body, HttpServletRequest request,
			HttpServletResponse response) {
		guardCredentials(request);
		rateLimiter.check("login", request.getRemoteAddr());
		return switch (auth.login(body)) {
			case AuthSession session -> ResponseEntity.ok(startSession(session, response));
			case MfaChallenge challenge -> ResponseEntity.status(HttpStatus.ACCEPTED)
				.body(MfaChallengeResponse.of(challenge.token(), challenge.expiresInSeconds()));
		};
	}

	/** The one place an administrator's session, with its cookies, is created. */
	@PostMapping(path = "/mfa/verify", consumes = MediaType.APPLICATION_JSON_VALUE)
	AuthResponse verifyMfa(@Valid @RequestBody MfaVerifyRequest body, HttpServletRequest request,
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
		return startSession(session, response);
	}

	@PostMapping("/refresh")
	AuthResponse refresh(HttpServletRequest request, HttpServletResponse response) {
		rateLimiter.check("refresh", request.getRemoteAddr());
		csrf.verify(request);
		try {
			return startSession(auth.refresh(cookies.refreshToken(request)), response);
		}
		catch (ApiException ex) {
			// The session is gone; stop the browser from presenting the dead cookie again.
			cookies.clear(response);
			throw ex;
		}
	}

	@PostMapping("/logout")
	ResponseEntity<Void> logout(HttpServletRequest request, HttpServletResponse response) {
		csrf.verify(request);
		auth.logout(cookies.refreshToken(request));
		cookies.clear(response);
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

	private AuthResponse startSession(AuthSession session, HttpServletResponse response) {
		cookies.setSession(response, session.refreshToken(), session.refreshTokenLifetime());
		return session.response();
	}

}
