package com.bakedandbrowned.identity.mfa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.HashSet;
import java.util.Set;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class TotpTest {

	/** The shared secret of RFC 4226 appendix D and RFC 6238 appendix B (SHA-1). */
	private static final byte[] RFC_SECRET = "12345678901234567890".getBytes(StandardCharsets.US_ASCII);

	@ParameterizedTest
	@CsvSource({ "59,94287082", "1111111109,07081804", "1111111111,14050471", "1234567890,89005924",
			"2000000000,69279037", "20000000000,65353130" })
	void matchesTheRfc6238Sha1Vectors(long seconds, String expected) {
		assertThat(Totp.code(RFC_SECRET, Totp.stepAt(Instant.ofEpochSecond(seconds)), 8)).isEqualTo(expected);
	}

	@ParameterizedTest
	@CsvSource({ "0,755224", "1,287082", "2,359152", "3,969429", "4,338314", "5,254676", "6,287922", "7,162583",
			"8,399871", "9,520489" })
	void matchesTheRfc4226SixDigitVectors(long counter, String expected) {
		assertThat(Totp.code(RFC_SECRET, counter)).isEqualTo(expected);
	}

	@Test
	void keepsALeadingZero() {
		// The six-digit form of the RFC 6238 vector 07081804.
		assertThat(Totp.code(RFC_SECRET, Totp.stepAt(Instant.ofEpochSecond(1111111109)))).isEqualTo("081804");
	}

	@Test
	void countsWholePeriodsAsA64BitCounter() {
		assertThat(Totp.stepAt(Instant.ofEpochSecond(0))).isZero();
		assertThat(Totp.stepAt(Instant.ofEpochSecond(29, 999_999_999))).isZero();
		assertThat(Totp.stepAt(Instant.ofEpochSecond(30))).isEqualTo(1);
		long beyondInt = (Integer.MAX_VALUE + 10L) * 30;
		assertThat(Totp.stepAt(Instant.ofEpochSecond(beyondInt))).isEqualTo(Integer.MAX_VALUE + 10L);
		assertThat(Totp.code(RFC_SECRET, 1L << 32)).isNotEqualTo(Totp.code(RFC_SECRET, 0));
		assertThatIllegalArgumentException().isThrownBy(() -> Totp.stepAt(Instant.ofEpochSecond(-1)));
	}

	@ParameterizedTest
	@CsvSource({ "-2,INVALID", "-1,ACCEPTED", "0,ACCEPTED", "1,ACCEPTED", "2,INVALID" })
	void allowsOneStepOfDriftEitherWay(int offset, Totp.Outcome expected) {
		Instant now = Instant.ofEpochSecond(1_800_000_015);
		long step = Totp.stepAt(now) + offset;

		Totp.Match match = Totp.match(RFC_SECRET, Totp.code(RFC_SECRET, step), now, null);

		assertThat(match.outcome()).isEqualTo(expected);
		if (expected == Totp.Outcome.ACCEPTED) {
			assertThat(match.step()).isEqualTo(step);
		}
	}

	@Test
	void expiresAtTheStepBoundary() {
		long step = 60_000_000L;
		String code = Totp.code(RFC_SECRET, step);
		Instant lastValid = Instant.ofEpochSecond((step + 2) * 30 - 1);

		assertThat(Totp.match(RFC_SECRET, code, lastValid, null).outcome()).isEqualTo(Totp.Outcome.ACCEPTED);
		assertThat(Totp.match(RFC_SECRET, code, lastValid.plusSeconds(1), null).outcome())
			.isEqualTo(Totp.Outcome.INVALID);
	}

	@Test
	void neverAcceptsAStepAtOrBeforeTheLastAcceptedOne() {
		Instant now = Instant.ofEpochSecond(1_800_000_015);
		long current = Totp.stepAt(now);

		assertThat(Totp.match(RFC_SECRET, Totp.code(RFC_SECRET, current), now, current).outcome())
			.isEqualTo(Totp.Outcome.REPLAYED);
		// After a future step was accepted, the earlier ones stay refused.
		assertThat(Totp.match(RFC_SECRET, Totp.code(RFC_SECRET, current), now, current + 1).outcome())
			.isEqualTo(Totp.Outcome.REPLAYED);
		assertThat(Totp.match(RFC_SECRET, Totp.code(RFC_SECRET, current - 1), now, current + 1).outcome())
			.isEqualTo(Totp.Outcome.REPLAYED);
		assertThat(Totp.match(RFC_SECRET, Totp.code(RFC_SECRET, current + 1), now, current).outcome())
			.isEqualTo(Totp.Outcome.ACCEPTED);
	}

	@Test
	void refusesAnythingButSixAsciiDigits() {
		Instant now = Instant.ofEpochSecond(1111111109);
		for (String code : new String[] { null, "", "81804", "0081804", " 081804", "081804 ", "08180a", "+81804",
				// Arabic-Indic digits.
				"٠٨١٨٠٤" }) {
			assertThat(Totp.match(RFC_SECRET, code, now, null).outcome()).as("%s", code)
				.isEqualTo(Totp.Outcome.INVALID);
		}
	}

	@Test
	void encodesBase32AsRfc4648DoesWithoutPadding() {
		assertThat(new String(Totp.base32("foobar".getBytes(StandardCharsets.US_ASCII)))).isEqualTo("MZXW6YTBOI");
		assertThat(new String(Totp.base32("fooba".getBytes(StandardCharsets.US_ASCII)))).isEqualTo("MZXW6YTB");
		assertThat(new String(Totp.base32("f".getBytes(StandardCharsets.US_ASCII)))).isEqualTo("MY");
		assertThat(new String(Totp.base32(RFC_SECRET))).isEqualTo("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
	}

	@Test
	void generatesDistinctTwentyByteSecrets() {
		SecureRandom random = new SecureRandom();
		Set<String> secrets = new HashSet<>();
		for (int i = 0; i < 200; i++) {
			byte[] secret = Totp.newSecret(random);
			assertThat(secret).hasSize(20);
			secrets.add(Base64.getEncoder().encodeToString(secret));
		}
		assertThat(secrets).hasSize(200);
	}

}
