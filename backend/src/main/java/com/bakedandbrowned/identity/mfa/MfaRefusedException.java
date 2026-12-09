package com.bakedandbrowned.identity.mfa;

/** A refused enrollment operation; {@link #code()} is the reason recorded in the audit. */
public final class MfaRefusedException extends IllegalStateException {

	private static final long serialVersionUID = 1L;

	private final String code;

	MfaRefusedException(String code, String message) {
		super(message);
		this.code = code;
	}

	public String code() {
		return code;
	}

}
