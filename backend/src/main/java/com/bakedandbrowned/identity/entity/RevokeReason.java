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
	SECURITY_CHANGE,

	/**
	 * An operator reset the account's MFA factor (ADR-0037, D7): every session of the account ended
	 * with it. The column has no check constraint, so no migration is involved.
	 */
	FACTOR_RESET,

	/**
	 * An operator recovered a disabled administrator after a suspected compromise (ADR-0037, D7, R1): the
	 * password was replaced and every session ended. No check constraint, so no migration.
	 */
	COMPROMISE_RECOVERY

}
