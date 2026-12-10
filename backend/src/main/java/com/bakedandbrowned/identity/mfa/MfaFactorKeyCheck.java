package com.bakedandbrowned.identity.mfa;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import org.springframework.stereotype.Component;

/**
 * After the database is available: every stored factor, pending or active, must open under the
 * configured keyring (ADR-0037, D8). A factor naming a key the keyring lacks, one that fails its
 * authentication tag (a wrong key, a damaged row, a row moved to another account) or one of an
 * unknown envelope version fails the whole check, so that administrator sign-in is refused instead
 * of failing one account at a time. The decrypted seed is overwritten at once and never reported.
 * <p>
 * It decrypts, because only that proves a key id's bytes are the right ones. Operations that
 * retire a key must therefore rewrap every row first, expired pending ones included.
 */
@Component
public class MfaFactorKeyCheck {

	private static final int REPORTED = 10;

	private final AdminTotpStore store;

	private final MfaKeyringSource keyrings;

	private final TotpSecretCipher cipher;

	MfaFactorKeyCheck(AdminTotpStore store, MfaKeyringSource keyrings, TotpSecretCipher cipher) {
		this.store = store;
		this.keyrings = keyrings;
		this.cipher = cipher;
	}

	/**
	 * @throws MfaUnavailableException if the keyring cannot be loaded or any stored factor does not
	 * open under it; the message lists account ids and key ids (neither is secret), never a seed
	 */
	public void verify() {
		MfaKeyring keyring = keyrings.load();
		List<String> failures = new ArrayList<>();
		int checked = 0;
		for (AdminTotpStore.StoredFactor factor : store.allFactors()) {
			checked++;
			try {
				byte[] secret = cipher.open(keyring, factor.userId(), factor.generation(), factor.secret());
				Arrays.fill(secret, (byte) 0);
			}
			catch (MfaUnavailableException ex) {
				failures.add("account " + factor.userId() + " (key '" + factor.secret().keyId() + "')");
			}
		}
		if (!failures.isEmpty()) {
			String listed = String.join(", ", failures.subList(0, Math.min(REPORTED, failures.size())));
			throw new MfaUnavailableException(failures.size() + " of " + checked
					+ " stored MFA factors cannot be opened with the configured keyring (unknown key reference, wrong key "
					+ "or damaged data): " + listed + (failures.size() > REPORTED ? ", and more" : "")
					+ ". Administrator sign-in must stay refused until the keyring is corrected.");
		}
	}

}
