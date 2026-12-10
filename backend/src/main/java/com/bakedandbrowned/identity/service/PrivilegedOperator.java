package com.bakedandbrowned.identity.service;

import org.jspecify.annotations.Nullable;

/**
 * The administrator who authorizes a privileged operator command (ADR-0037, D7): who they say they
 * are, the password and the current one-time code. Nothing here is believed until
 * {@link AdminProvisioningService} has verified the password and the code against the stored factor,
 * under the account's lock; until then an audit record names this account only as "claimed".
 * <p>
 * Every privileged command takes one of these. There is no overload that takes a password alone.
 * The OS account running the command proves nothing about who the human is.
 *
 * @param identifier the administrator's phone (+880 form) or email
 * @param totpCode the six digits read from the protected one-time code file; null or blank is refused
 * before any code is judged, and counts against nothing
 */
public record PrivilegedOperator(String identifier, String password, @Nullable String totpCode) {

	/** Never the password or the code. */
	@Override
	public String toString() {
		return "PrivilegedOperator[identifier=<redacted>, password=<redacted>, totpCode=<redacted>]";
	}

}
