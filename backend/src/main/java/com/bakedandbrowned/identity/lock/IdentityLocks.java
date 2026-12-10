package com.bakedandbrowned.identity.lock;

import java.util.Collection;
import java.util.UUID;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * The transaction-scoped advisory locks of the identity module (ADR-0037, D6), taken by everything
 * that changes an account, its sessions or its MFA state. One order, for every path:
 * <ol>
 * <li>the global provisioning lock;</li>
 * <li>account locks;</li>
 * <li>refresh-family locks;</li>
 * <li>rows.</li>
 * </ol>
 * A path may skip a level but never goes back to an earlier one: no account lock is requested while
 * holding a family lock. Several accounts, or several families, are locked in <b>one</b> call, which
 * orders them by the key actually locked, so two callers never take the same pair the opposite way
 * round. Keys are 32-bit hashes of ids: a collision only serializes unrelated work, it never skips a
 * lock.
 * <p>
 * Callers learn the ids with lookups that load no entity and lock nothing, take the locks, and only
 * then read the state they act on.
 */
@Component
public class IdentityLocks {

	/** The one-argument provisioning lock: admin creation and account status changes. */
	static final long PROVISIONING_LOCK_KEY = 0x4241_4b45_4144_4d4eL;

	/** First key of the two-argument lock of one account ("MF", the namespace of V21's MFA lock). */
	public static final int ACCOUNT_LOCK_CLASS = 0x4D46;

	/** First key of the two-argument lock of one refresh family ("RF", ADR-0025). */
	public static final int FAMILY_LOCK_CLASS = 0x5246;

	private final JdbcTemplate jdbc;

	public IdentityLocks(JdbcTemplate jdbc) {
		this.jdbc = jdbc;
	}

	public void lockProvisioning() {
		requireTransaction();
		jdbc.queryForList("SELECT pg_advisory_xact_lock(?)", PROVISIONING_LOCK_KEY);
	}

	public void lockAccount(UUID userId) {
		requireTransaction();
		lock(ACCOUNT_LOCK_CLASS, userId.hashCode());
	}

	public void lockAccounts(Collection<UUID> userIds) {
		lockAll(ACCOUNT_LOCK_CLASS, userIds);
	}

	public void lockFamily(UUID familyId) {
		requireTransaction();
		lock(FAMILY_LOCK_CLASS, familyId.hashCode());
	}

	public void lockFamilies(Collection<UUID> familyIds) {
		lockAll(FAMILY_LOCK_CLASS, familyIds);
	}

	private void lockAll(int lockClass, Collection<UUID> ids) {
		requireTransaction();
		ids.stream().mapToInt(UUID::hashCode).distinct().sorted().forEach(key -> lock(lockClass, key));
	}

	private void lock(int lockClass, int key) {
		jdbc.queryForList("SELECT pg_advisory_xact_lock(?, ?)", lockClass, key);
	}

	/** Without a transaction the lock would be released as soon as it was taken. */
	private static void requireTransaction() {
		if (!TransactionSynchronizationManager.isActualTransactionActive()) {
			throw new IllegalStateException("Identity locks are held by a transaction; none is active");
		}
	}

}
