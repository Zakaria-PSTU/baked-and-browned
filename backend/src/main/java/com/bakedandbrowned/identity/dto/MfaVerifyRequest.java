package com.bakedandbrowned.identity.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * Contract {@code MfaVerifyRequest}: the challenge from a correct administrator password and the
 * six-digit code of the authenticator. Both are bounded; neither is ever printed.
 */
public record MfaVerifyRequest(@NotBlank @Size(max = 128) String challengeToken,
		@NotNull @Pattern(regexp = "[0-9]{6}") String code) {

	/** Never print the challenge or the code. */
	@Override
	public String toString() {
		return "MfaVerifyRequest[]";
	}

}
