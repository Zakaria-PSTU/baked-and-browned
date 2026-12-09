package com.bakedandbrowned.identity.mfa;

import org.springframework.transaction.support.TransactionSynchronizationManager;

/** For operations that must own their transactions. */
final class TransactionBoundary {

	private TransactionBoundary() {
	}

	static void requireNone(String operation) {
		if (TransactionSynchronizationManager.isActualTransactionActive()) {
			throw new IllegalStateException(operation + " must not run inside a transaction");
		}
	}

}
