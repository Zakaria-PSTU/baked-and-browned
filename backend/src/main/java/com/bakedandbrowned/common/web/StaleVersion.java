package com.bakedandbrowned.common.web;

import org.jspecify.annotations.Nullable;

/**
 * The version precondition of admin writes (ADR-0033). A write may name the version of the record
 * it was made from; if the record has moved on, the write is refused with 409
 * {@code STALE_VERSION}.
 * <p>
 * This comparison only covers a copy that was already old when the write began. A change committed
 * between the comparison and the write is caught by the entity's {@code @Version} column, which
 * {@link ApiExceptionHandler} reports with the same status and code.
 */
public final class StaleVersion {

	public static final String CODE = "STALE_VERSION";

	private static final String DETAIL = "This record was changed since you read it. Reload it and try again.";

	private StaleVersion() {
	}

	/**
	 * @param expected the version the client read, or null for a client that sends no precondition
	 * @param current the version of the record as loaded in this transaction
	 * @throws ApiException 409 {@link #CODE} if {@code expected} is given and differs
	 */
	public static void check(@Nullable Long expected, long current) {
		if (expected != null && expected.longValue() != current) {
			throw exception();
		}
	}

	static ApiException exception() {
		return ApiException.conflict(CODE, DETAIL);
	}

}
