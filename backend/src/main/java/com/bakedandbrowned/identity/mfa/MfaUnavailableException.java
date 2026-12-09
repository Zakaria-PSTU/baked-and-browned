package com.bakedandbrowned.identity.mfa;

/**
 * An MFA operation cannot be carried out safely: no usable keyring, an unknown key, or a stored
 * factor that does not decrypt. The operation is denied. Messages name the problem, never a key,
 * secret or file content.
 */
public final class MfaUnavailableException extends IllegalStateException {

	private static final long serialVersionUID = 1L;

	MfaUnavailableException(String message) {
		super(message);
	}

	MfaUnavailableException(String message, Throwable cause) {
		super(message, cause);
	}

}
