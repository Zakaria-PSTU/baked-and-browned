package com.bakedandbrowned.identity.entity;

/** Stored in {@code refresh_tokens.revoke_reason} (VARCHAR(40)). */
public enum RevokeReason {

	/** The customer logged out. */
	LOGOUT,

	/** An already-rotated token was presented again: the family is assumed stolen. */
	REUSE_DETECTED,

	/** The account was disabled. */
	ACCOUNT_DISABLED,

	/**
	 * A refresh found the account's token version moved on since the family signed in: whether it is
	 * enabled, its role, its password or its MFA security generation changed (ADR-0037, D5).
	 */
	SECURITY_CHANGE

}
