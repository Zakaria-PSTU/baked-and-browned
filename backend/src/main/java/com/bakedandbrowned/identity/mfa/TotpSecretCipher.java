package com.bakedandbrowned.identity.mfa;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.UUID;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

import org.springframework.stereotype.Component;

/**
 * AES-256-GCM for TOTP secrets (ADR-0037): a 128-bit tag, a fresh random 96-bit nonce for every
 * encryption, and the envelope version, account id and factor generation authenticated as
 * associated data. A row moved to another account or generation therefore does not decrypt.
 */
@Component
class TotpSecretCipher {

	static final int ENVELOPE_VERSION = 1;

	private static final int NONCE_BYTES = 12;

	private static final int TAG_BITS = 128;

	private static final byte[] DOMAIN = "bb.admin-totp".getBytes(StandardCharsets.US_ASCII);

	private final SecureRandom random = new SecureRandom();

	/** Encrypts under the keyring's active key. */
	SealedSecret seal(MfaKeyring keyring, UUID userId, UUID generation, byte[] secret) {
		byte[] nonce = new byte[NONCE_BYTES];
		random.nextBytes(nonce);
		String keyId = keyring.activeKeyId();
		try {
			byte[] ciphertext = cipher(Cipher.ENCRYPT_MODE, keyring.key(keyId), nonce, ENVELOPE_VERSION, userId,
					generation)
				.doFinal(secret);
			return new SealedSecret(ENVELOPE_VERSION, keyId, nonce, ciphertext);
		}
		catch (GeneralSecurityException ex) {
			throw new MfaUnavailableException("The TOTP secret could not be encrypted", ex);
		}
	}

	byte[] open(MfaKeyring keyring, UUID userId, UUID generation, SealedSecret sealed) {
		if (sealed.envelopeVersion() != ENVELOPE_VERSION) {
			throw new MfaUnavailableException("The stored factor has an unknown envelope version");
		}
		SecretKey key = keyring.key(sealed.keyId());
		byte[] secret;
		try {
			secret = cipher(Cipher.DECRYPT_MODE, key, sealed.nonce(), sealed.envelopeVersion(), userId, generation)
				.doFinal(sealed.ciphertext());
		}
		catch (GeneralSecurityException ex) {
			throw new MfaUnavailableException("The stored factor failed authentication and cannot be used", ex);
		}
		if (secret.length != Totp.SECRET_BYTES) {
			Arrays.fill(secret, (byte) 0);
			throw new MfaUnavailableException("The stored factor does not hold a TOTP secret");
		}
		return secret;
	}

	private static Cipher cipher(int mode, SecretKey key, byte[] nonce, int envelopeVersion, UUID userId,
			UUID generation) throws GeneralSecurityException {
		Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
		cipher.init(mode, key, new GCMParameterSpec(TAG_BITS, nonce));
		cipher.updateAAD(associatedData(envelopeVersion, userId, generation));
		return cipher;
	}

	/** Fixed-width fields in a fixed order, so no two inputs encode alike. */
	private static byte[] associatedData(int envelopeVersion, UUID userId, UUID generation) {
		return ByteBuffer.allocate(DOMAIN.length + 1 + 4 * Long.BYTES)
			.put(DOMAIN)
			.put((byte) envelopeVersion)
			.putLong(userId.getMostSignificantBits())
			.putLong(userId.getLeastSignificantBits())
			.putLong(generation.getMostSignificantBits())
			.putLong(generation.getLeastSignificantBits())
			.array();
	}

}
