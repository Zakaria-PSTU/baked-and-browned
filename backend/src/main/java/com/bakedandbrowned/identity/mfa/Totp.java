package com.bakedandbrowned.identity.mfa;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Arrays;
import java.util.regex.Pattern;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import org.jspecify.annotations.Nullable;

/**
 * Time-based one-time passwords (RFC 6238 over RFC 4226) with the parameters of ADR-0037:
 * HMAC-SHA1 (what authenticator apps expect), a 20-byte secret, six digits, 30-second steps and at
 * most one step of drift either way. Only JDK primitives are used.
 */
public final class Totp {

	public static final int SECRET_BYTES = 20;

	public static final int DIGITS = 6;

	public static final int PERIOD_SECONDS = 30;

	private static final int DRIFT_STEPS = 1;

	private static final String HMAC = "HmacSHA1";

	private static final Pattern CODE = Pattern.compile("[0-9]{" + DIGITS + "}");

	private static final char[] BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".toCharArray();

	public enum Outcome {

		/** The code is right for a step that has not been used. */
		ACCEPTED,

		/** The code is right only for a step at or before the last accepted one. */
		REPLAYED,

		INVALID

	}

	/** @param step the time step the code was accepted for; meaningful only when accepted */
	public record Match(Outcome outcome, long step) {
	}

	private Totp() {
	}

	static byte[] newSecret(SecureRandom random) {
		byte[] secret = new byte[SECRET_BYTES];
		random.nextBytes(secret);
		return secret;
	}

	/** The time step containing {@code at}, counted from the Unix epoch. */
	public static long stepAt(Instant at) {
		if (at.getEpochSecond() < 0) {
			throw new IllegalArgumentException("TOTP is not defined before the Unix epoch");
		}
		return at.getEpochSecond() / PERIOD_SECONDS;
	}

	/** The six-digit code of {@code secret} for one time step, leading zeros kept. */
	public static String code(byte[] secret, long step) {
		return code(secret, step, DIGITS);
	}

	/** RFC 4226 dynamic truncation; other lengths than six exist only for the RFC reference vectors. */
	static String code(byte[] secret, long step, int digits) {
		byte[] hash;
		try {
			Mac mac = Mac.getInstance(HMAC);
			mac.init(new SecretKeySpec(secret, HMAC));
			hash = mac.doFinal(ByteBuffer.allocate(Long.BYTES).putLong(step).array());
		}
		catch (GeneralSecurityException ex) {
			throw new IllegalStateException(HMAC + " is unavailable", ex);
		}
		int offset = hash[hash.length - 1] & 0x0f;
		int binary = ByteBuffer.wrap(hash, offset, Integer.BYTES).getInt() & 0x7fff_ffff;
		Arrays.fill(hash, (byte) 0);
		int modulus = 1;
		for (int i = 0; i < digits; i++) {
			modulus *= 10;
		}
		String value = Integer.toString(binary % modulus);
		return "0".repeat(digits - value.length()) + value;
	}

	/**
	 * Checks {@code code} against the steps around {@code now}. A step at or before
	 * {@code lastAcceptedStep} is never accepted again; of several eligible matches the latest wins.
	 * Every candidate is computed and compared in constant time.
	 */
	static Match match(byte[] secret, @Nullable String code, Instant now, @Nullable Long lastAcceptedStep) {
		if (code == null || !CODE.matcher(code).matches()) {
			return new Match(Outcome.INVALID, -1);
		}
		byte[] given = code.getBytes(StandardCharsets.US_ASCII);
		long current = stepAt(now);
		long accepted = -1;
		boolean replayed = false;
		for (long step = current + DRIFT_STEPS; step >= Math.max(0, current - DRIFT_STEPS); step--) {
			byte[] candidate = code(secret, step).getBytes(StandardCharsets.US_ASCII);
			boolean equal = MessageDigest.isEqual(candidate, given);
			Arrays.fill(candidate, (byte) 0);
			if (equal) {
				if (lastAcceptedStep != null && step <= lastAcceptedStep) {
					replayed = true;
				}
				else if (accepted < 0) {
					accepted = step;
				}
			}
		}
		Arrays.fill(given, (byte) 0);
		if (accepted >= 0) {
			return new Match(Outcome.ACCEPTED, accepted);
		}
		return new Match(replayed ? Outcome.REPLAYED : Outcome.INVALID, -1);
	}

	/** RFC 4648 Base32 without padding, the form authenticator apps accept for manual entry. */
	static char[] base32(byte[] data) {
		char[] out = new char[(data.length * 8 + 4) / 5];
		int buffer = 0;
		int bits = 0;
		int length = 0;
		for (byte b : data) {
			buffer = (buffer << 8) | (b & 0xff);
			bits += 8;
			while (bits >= 5) {
				bits -= 5;
				out[length++] = BASE32[(buffer >> bits) & 0x1f];
			}
		}
		if (bits > 0) {
			out[length] = BASE32[(buffer << (5 - bits)) & 0x1f];
		}
		return out;
	}

}
