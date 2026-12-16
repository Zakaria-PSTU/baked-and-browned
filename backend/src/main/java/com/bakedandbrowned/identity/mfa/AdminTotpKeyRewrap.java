package com.bakedandbrowned.identity.mfa;

import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;

import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Moves stored factors to the keyring's active key (ADR-0037, D2). Each factor is re-encrypted with
 * a fresh nonce in its own transaction; generation, state and replay counter do not change. Every
 * factor is also decrypted, so a run that returns has read every one of them. A factor that cannot
 * be decrypted stops the run: those already moved stay moved, and the old key is still needed.
 * <p>
 * It owns its transactions, one per factor, and refuses to run inside a caller's, which would turn
 * the whole run into one transaction holding every account lock.
 * <p>
 * Run only by the {@code mfa-rewrap} operator command, which authorizes it first; no endpoint
 * reaches it. Rewrapping does not help if a key was exposed; that needs new secrets.
 */
@Service
public class AdminTotpKeyRewrap {

	/** @param alreadyCurrent factors that were under the active key and decrypted */
	public record Summary(int rewrapped, int alreadyCurrent) {
	}

	private enum Result {

		REWRAPPED, CURRENT, GONE

	}

	private final AdminTotpStore store;

	private final MfaKeyringSource keyrings;

	private final TotpSecretCipher cipher;

	private final MfaAudit audit;

	private final TransactionTemplate transaction;

	AdminTotpKeyRewrap(AdminTotpStore store, MfaKeyringSource keyrings, TotpSecretCipher cipher, MfaAudit audit,
			PlatformTransactionManager transactionManager) {
		this.store = store;
		this.keyrings = keyrings;
		this.cipher = cipher;
		this.audit = audit;
		this.transaction = new TransactionTemplate(transactionManager);
	}

	public Summary rewrapAll() {
		TransactionBoundary.requireNone("Rewrapping factors");
		UUID current = null;
		try {
			MfaKeyring keyring = keyrings.load();
			int rewrapped = 0;
			int alreadyCurrent = 0;
			for (UUID userId : store.userIdsWithFactor()) {
				current = userId;
				switch (Objects.requireNonNull(transaction.execute(status -> rewrap(keyring, userId)))) {
					case REWRAPPED -> rewrapped++;
					case CURRENT -> alreadyCurrent++;
					case GONE -> {
						// Cancelled or removed since the list was read.
					}
				}
			}
			return new Summary(rewrapped, alreadyCurrent);
		}
		catch (RuntimeException ex) {
			audit.recordFailure("key-rewrap", current, ex);
			throw ex;
		}
	}

	private Result rewrap(MfaKeyring keyring, UUID userId) {
		store.lockAccount(userId);
		AdminTotpStore.Factor factor = store.readFactorForUpdate(userId).orElse(null);
		if (factor == null) {
			return Result.GONE;
		}
		byte[] secret = cipher.open(keyring, userId, factor.generation(), factor.secret());
		try {
			String from = factor.secret().keyId();
			if (from.equals(keyring.activeKeyId())) {
				return Result.CURRENT;
			}
			SealedSecret sealed = cipher.seal(keyring, userId, factor.generation(), secret);
			byte[] readBack = cipher.open(keyring, userId, factor.generation(), sealed);
			boolean same = MessageDigest.isEqual(secret, readBack);
			Arrays.fill(readBack, (byte) 0);
			if (!same || store.replaceSecret(userId, factor.generation(), sealed) != 1) {
				throw new IllegalStateException("The rewrapped factor could not be stored");
			}
			audit.record(MfaAudit.FACTOR_REWRAPPED, userId, null, Map.of("generation", factor.generation().toString(),
					"fromKeyId", from, "toKeyId", sealed.keyId()));
			return Result.REWRAPPED;
		}
		finally {
			Arrays.fill(secret, (byte) 0);
		}
	}

}
