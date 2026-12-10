package com.bakedandbrowned.identity.mfa;

import java.time.Instant;
import java.util.Arrays;
import java.util.Optional;
import java.util.UUID;

import org.springframework.stereotype.Component;

/**
 * What the operator commands of {@code AdminProvisioningService} need from the MFA tables (ADR-0037,
 * D7), kept here so that the SQL of {@code admin_totp_factors} and the challenges stays in this
 * package. Every method must run inside the caller's transaction, after it took the global
 * provisioning lock and the accounts' advisory locks ({@code IdentityLocks}); none locks by itself.
 * <p>
 * "Usable" means an enabled ADMIN holding an ACTIVE factor <b>that opens under the configured keyring</b>
 * (authenticated decryption, the same primitive sign-in uses). A factor naming an unknown key, or with
 * damaged data, is not usable: counting it would let the last administrator who can really sign in
 * remove itself. It does not prove that the factor's owner still has the device.
 */
@Component
public class OperatorMfaAccess {

	private final AdminTotpStore store;

	private final AdminMfaChallengeStore challenges;

	private final MfaKeyringSource keyrings;

	private final TotpSecretCipher cipher;

	OperatorMfaAccess(AdminTotpStore store, AdminMfaChallengeStore challenges, MfaKeyringSource keyrings,
			TotpSecretCipher cipher) {
		this.store = store;
		this.challenges = challenges;
		this.keyrings = keyrings;
		this.cipher = cipher;
	}

	/** Whether the account holds an ACTIVE factor. A pending one does not count. */
	public boolean hasActiveFactor(UUID userId) {
		return store.activeGeneration(userId).isPresent();
	}

	/**
	 * Whether some enabled ADMIN other than {@code userId} holds an ACTIVE factor that opens under the
	 * keyring (R1, F02). Stops at the first one that does; the decrypted seed is wiped at once. It takes
	 * no lock of its own, and no extra advisory lock: the caller's provisioning lock covers it.
	 *
	 * @throws MfaUnavailableException if the keyring itself cannot be loaded (the command then fails and
	 * rolls back; the authorizer's own verification has loaded it already)
	 */
	public boolean hasOtherUsableAdmin(UUID userId) {
		var candidates = store.activeFactorsOfEnabledAdminsOtherThan(userId);
		if (candidates.isEmpty()) {
			return false;
		}
		MfaKeyring keyring = keyrings.load();
		for (AdminTotpStore.StoredFactor factor : candidates) {
			try {
				byte[] secret = cipher.open(keyring, factor.userId(), factor.generation(), factor.secret());
				Arrays.fill(secret, (byte) 0);
				return true;
			}
			catch (MfaUnavailableException ex) {
				// Unknown key, wrong key or damaged data: this administrator cannot sign in, so it does not count.
			}
		}
		return false;
	}

	/**
	 * Locks the account's factor row, if any, and removes it when ACTIVE. Returns the generation
	 * removed. The account's attempt counters and cooldown are deliberately left as they are: a reset
	 * must not be a way to clear a pause.
	 */
	public Optional<UUID> removeActiveFactor(UUID userId) {
		store.readFactorForUpdate(userId);
		return store.deleteActive(userId);
	}

	/**
	 * Locks the account's factor row, if any, and removes it in whatever state it is: ACTIVE, or PENDING
	 * (an enrollment begun, perhaps delivered, never confirmed). Used where the account must be left with
	 * no factor state at all (containment of a suspected compromise, and its recovery). Returns the
	 * generation removed, if there was a row. Attempt counters and pauses are left as they are.
	 */
	public Optional<UUID> removeAnyFactor(UUID userId) {
		store.readFactorForUpdate(userId);
		return store.deleteAny(userId);
	}

	/** Ends the account's live login challenge, if any, so that it cannot be answered any more. */
	public void invalidateChallenges(UUID userId, Instant at) {
		challenges.invalidateLive(userId, at);
	}

}
