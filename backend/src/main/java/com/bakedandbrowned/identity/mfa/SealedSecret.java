package com.bakedandbrowned.identity.mfa;

/**
 * An encrypted TOTP secret as stored.
 *
 * @param ciphertext the AES-GCM output, authentication tag included
 */
record SealedSecret(int envelopeVersion, String keyId, byte[] nonce, byte[] ciphertext) {

	@Override
	public String toString() {
		return "SealedSecret[envelopeVersion=" + envelopeVersion + ", keyId=" + keyId + "]";
	}

}
