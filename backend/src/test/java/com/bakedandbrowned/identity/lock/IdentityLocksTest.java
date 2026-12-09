package com.bakedandbrowned.identity.lock;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;

import java.util.List;
import java.util.UUID;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** Which advisory locks are requested, and in what order (ADR-0037, D6). */
class IdentityLocksTest {

	private static final String LOCK = "SELECT pg_advisory_xact_lock(?, ?)";

	private final JdbcTemplate jdbc = mock(JdbcTemplate.class);

	private final IdentityLocks locks = new IdentityLocks(jdbc);

	@AfterEach
	void endTransaction() {
		TransactionSynchronizationManager.setActualTransactionActive(false);
	}

	@Test
	void severalAreLockedOnceEachInTheOrderOfTheKeysActuallyLocked() {
		TransactionSynchronizationManager.setActualTransactionActive(true);
		// Ids whose own order is the reverse of their keys' order, and two with the same key.
		UUID lowId = new UUID(0, 9);
		UUID highId = new UUID(1, 3);
		UUID collidesWithHigh = new UUID(3, 1);

		locks.lockAccounts(List.of(lowId, highId, lowId, collidesWithHigh));
		locks.lockFamilies(List.of(lowId, highId));

		InOrder order = inOrder(jdbc);
		for (int lockClass : new int[] { IdentityLocks.ACCOUNT_LOCK_CLASS, IdentityLocks.FAMILY_LOCK_CLASS }) {
			order.verify(jdbc).queryForList(LOCK, lockClass, 2);
			order.verify(jdbc).queryForList(LOCK, lockClass, 9);
		}
		verifyNoMoreInteractions(jdbc);
	}

	@Test
	void noLockIsTakenOutsideATransaction() {
		UUID id = UUID.randomUUID();
		for (Runnable lock : List.<Runnable>of(locks::lockProvisioning, () -> locks.lockAccount(id),
				() -> locks.lockAccounts(List.of(id)), () -> locks.lockFamily(id),
				() -> locks.lockFamilies(List.of()))) {
			assertThatThrownBy(lock::run).isInstanceOf(IllegalStateException.class);
		}
		verifyNoInteractions(jdbc);
	}

}
