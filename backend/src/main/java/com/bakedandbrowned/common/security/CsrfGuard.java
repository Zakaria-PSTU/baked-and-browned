package com.bakedandbrowned.common.security;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Component;

import com.bakedandbrowned.common.web.ApiException;

import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;

/**
 * CSRF defense for the cookie-authenticated endpoints ({@code /auth/refresh}, {@code /auth/logout}):
 * <ol>
 * <li>exactly one {@code Origin} header, holding one of {@code app.security.allowed-origins};</li>
 * <li>double submit: exactly one {@value #HEADER} header, equal to the value of the one, non-empty,
 * readable {@value #COOKIE} cookie (constant-time comparison).</li>
 * </ol>
 * Any failure is 403 {@code CSRF_REJECTED}, with the same detail so the response does not say which
 * check failed.
 */
@Component
public class CsrfGuard {

	public static final String COOKIE = "XSRF-TOKEN";

	public static final String HEADER = "X-CSRF-Token";

	public static final String CSRF_REJECTED = "CSRF_REJECTED";

	private final List<String> allowedOrigins;

	public CsrfGuard(SecurityProperties properties) {
		this.allowedOrigins = properties.allowedOrigins();
	}

	public void verify(HttpServletRequest request) {
		requireAllowedOrigin(request);
		String header = only(Collections.list(request.getHeaders(HEADER)));
		String cookie = only(cookieValues(request));
		if (header == null || cookie == null || cookie.isEmpty() || !MessageDigest
			.isEqual(header.getBytes(StandardCharsets.UTF_8), cookie.getBytes(StandardCharsets.UTF_8))) {
			throw rejected();
		}
	}

	/**
	 * For the requests that carry a password or a code ({@code /auth/login}, {@code /auth/mfa/verify}),
	 * which have no CSRF cookie yet: a browser always sends {@code Origin} with a cross-site POST, so
	 * if there is one it must be exactly one of the allowed origins, else 403 with the same detail
	 * as above (a login forged from another site would sign the victim in as someone else). A
	 * request without {@code Origin} is a non-browser client: it is accepted, since it has no cookie
	 * jar to abuse, and everything it sends is JSON ({@code consumes}).
	 */
	public void verifyOriginIfPresent(HttpServletRequest request) {
		List<String> origins = Collections.list(request.getHeaders("Origin"));
		if (!origins.isEmpty() && !(origins.size() == 1 && allowedOrigins.contains(origins.get(0)))) {
			throw rejected();
		}
	}

	/**
	 * Exactly one {@code Origin}, and an allowed one, else 403 with the same detail as above. It is
	 * the whole check of the CSRF bootstrap ({@code /auth/csrf}), which has no token to compare yet.
	 */
	public void requireAllowedOrigin(HttpServletRequest request) {
		String origin = only(Collections.list(request.getHeaders("Origin")));
		if (origin == null || !allowedOrigins.contains(origin)) {
			throw rejected();
		}
	}

	/** The value, or {@code null} unless there is exactly one. */
	private static @Nullable String only(List<String> values) {
		return values.size() == 1 ? values.get(0) : null;
	}

	private static List<String> cookieValues(HttpServletRequest request) {
		List<String> values = new ArrayList<>();
		Cookie[] cookies = request.getCookies();
		if (cookies != null) {
			for (Cookie cookie : cookies) {
				if (COOKIE.equals(cookie.getName())) {
					values.add(cookie.getValue());
				}
			}
		}
		return values;
	}

	private static ApiException rejected() {
		return ApiException.forbidden(CSRF_REJECTED, "The request failed cross-site request forgery checks.");
	}

}
