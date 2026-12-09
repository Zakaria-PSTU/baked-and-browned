package com.bakedandbrowned.identity.mfa;

import java.io.IOException;

/**
 * Where a new TOTP secret goes, once. The destination is reserved before anything is stored, so a
 * place that cannot keep it private refuses the enrollment before it exists.
 */
public interface SecretDelivery {

	/** @throws IOException if secrecy cannot be guaranteed at this destination */
	Reservation reserve() throws IOException;

	interface Reservation {

		/** Where the secret goes, for telling the operator what to remove. Not secret itself. */
		String location();

		void deliver(byte[] content) throws IOException;

		/** Removes whatever was written; false if it may still be there. */
		boolean discard();

	}

}
