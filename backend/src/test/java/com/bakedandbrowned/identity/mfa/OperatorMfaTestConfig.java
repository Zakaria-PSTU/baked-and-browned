package com.bakedandbrowned.identity.mfa;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;

import com.bakedandbrowned.identity.service.PrivilegedOperator;

/**
 * Explicit, isolated test fixtures for the privileged operator commands (ADR-0037, D7): a test
 * keyring of synthetic key material and a clock that can be moved forward, in a context of its own, so
 * that a test can give a genuine one-time code for an administrator whose factor it enrolled with a
 * seed it knows. Nothing in the application recognizes these: production code has no bypass, and
 * without this configuration the same calls are refused for lack of a keyring.
 * <p>
 * The seeds are random bytes generated here and sealed under a key generated here, per run.
 */
@TestConfiguration
public class OperatorMfaTestConfig {

	private static final byte[] KEYRING = ("active=t\nkey.t=" + MfaTestFiles.newKey()).getBytes(StandardCharsets.UTF_8);

	/** The keyring file's content, for tests that run a command in a process of its own and must give it the same keys. */
	public static byte[] keyringBytes() {
		return KEYRING.clone();
	}

	/** Real time plus an offset that only moves forward within a test, so a second proof needs a later step. */
	public static final class TestClock extends Clock {

		private volatile Duration offset = Duration.ZERO;

		@Override
		public ZoneId getZone() {
			return ZoneOffset.UTC;
		}

		@Override
		public Clock withZone(ZoneId zone) {
			return this;
		}

		@Override
		public Instant instant() {
			return Instant.now().plus(offset);
		}

		/** Moves the clock to {@code target}; never backwards, so the tests' replay counters stay honest. */
		public void advanceTo(Instant target) {
			Duration needed = Duration.between(Instant.now(), target);
			if (needed.compareTo(offset) > 0) {
				offset = needed;
			}
		}

		public void advance(Duration by) {
			offset = offset.plus(by);
		}

		/** Back to real time, between tests, whose factors are gone with their users. */
		public void reset() {
			offset = Duration.ZERO;
		}

	}

	@Bean
	@Primary
	TestClock operatorTestClock() {
		return new TestClock();
	}

	@Bean
	@Primary
	MfaKeyringSource operatorTestKeyrings() {
		return new MfaKeyringSource("") {
			@Override
			MfaKeyring load() {
				return MfaKeyring.parse(KEYRING.clone());
			}
		};
	}

	@Bean
	OperatorFactors operatorFactors(JdbcTemplate jdbc, TestClock clock, TotpSecretCipher cipher) {
		return new OperatorFactors(jdbc, clock, cipher);
	}

	/**
	 * Enrolls an ADMIN with a real, known factor by writing the ACTIVE row an enrollment would leave, and
	 * hands out one-time codes for it that the real verifier accepts, wrong ones and old ones.
	 */
	public static final class OperatorFactors {

		private final JdbcTemplate jdbc;

		private final TestClock clock;

		private final TotpSecretCipher cipher;

		private final SecureRandom random = new SecureRandom();

		private final Map<UUID, byte[]> seeds = new ConcurrentHashMap<>();

		OperatorFactors(JdbcTemplate jdbc, TestClock clock, TotpSecretCipher cipher) {
			this.jdbc = jdbc;
			this.clock = clock;
			this.cipher = cipher;
		}

		public TestClock clock() {
			return clock;
		}

		/** An ACTIVE factor for the account, replacing any row it had; returns its generation. */
		public UUID enroll(UUID userId) {
			byte[] seed = Totp.newSecret(random);
			UUID generation = UUID.randomUUID();
			SealedSecret sealed = cipher.seal(MfaKeyring.parse(KEYRING.clone()), userId, generation, seed);
			jdbc.update("DELETE FROM admin_totp_factors WHERE user_id = ?", userId);
			jdbc.update("""
					INSERT INTO admin_totp_factors (user_id, generation, state, envelope_version, key_id, nonce, ciphertext,
					                                delivery_finalized_at, confirmed_at, last_accepted_step)
					VALUES (?, ?, 'ACTIVE', ?, ?, ?, ?, now(), now(), ?)""", userId, generation, sealed.envelopeVersion(),
					sealed.keyId(), sealed.nonce(), sealed.ciphertext(), Totp.stepAt(clock.instant()) - 3);
			seeds.put(userId, seed);
			return generation;
		}

		/** Forgets a seed, for a factor a test removed. */
		public void forget(UUID userId) {
			seeds.remove(userId);
		}

		/**
		 * The earliest code of the account's factor that is unused and not older than the current step,
		 * moving the clock forward when the window holds none, so that every call yields a fresh,
		 * acceptable proof.
		 */
		public String code(UUID userId) {
			long last = lastAcceptedStep(userId);
			long current = Totp.stepAt(clock.instant());
			// Never the oldest step of the window: if a step boundary passes before the code is judged, it still is inside.
			long step = Math.max(last + 1, current);
			if (step > current + 1) {
				clock.advanceTo(Instant.ofEpochSecond(step * Totp.PERIOD_SECONDS + 1));
			}
			return Totp.code(seed(userId), step);
		}

		/**
		 * As {@link #code}, but never an earlier step than the current one: for a command that runs in a
		 * process of its own, whose clock is the real one and whose window may have moved on by a step.
		 */
		public String currentCode(UUID userId) {
			long last = lastAcceptedStep(userId);
			long current = Totp.stepAt(clock.instant());
			long step = Math.max(last + 1, current);
			if (step > current + 1) {
				clock.advanceTo(Instant.ofEpochSecond(step * Totp.PERIOD_SECONDS + 1));
			}
			return Totp.code(seed(userId), step);
		}

		/**
		 * {@code n} (at most 3) distinct proofs, of consecutive steps in the order they must be used: the
		 * verifier refuses a step at or below the last accepted one, so proofs that will be spent in
		 * sequence must rise. Moves the clock if the window cannot hold them all.
		 */
		public java.util.List<String> codes(UUID userId, int n) {
			if (n < 1 || n > 3) {
				throw new IllegalArgumentException("The accepted window holds at most three steps");
			}
			long last = lastAcceptedStep(userId);
			long current = Totp.stepAt(clock.instant());
			long first = Math.max(last + 1, current);
			long end = first + n - 1;
			if (end > current + 1) {
				clock.advanceTo(Instant.ofEpochSecond((end - 1) * Totp.PERIOD_SECONDS + 1));
			}
			java.util.List<String> codes = new java.util.ArrayList<>();
			for (long step = first; step <= end; step++) {
				codes.add(Totp.code(seed(userId), step));
			}
			return codes;
		}

		/** The code for the very step the last accepted one used: a replay. */
		public String replayOfLastAccepted(UUID userId) {
			return Totp.code(seed(userId), lastAcceptedStep(userId));
		}

		/** A well-formed code that no step of the accepted window produces. */
		public String wrongCode(UUID userId) {
			long current = Totp.stepAt(clock.instant());
			for (int candidate = 111111;; candidate += 1111) {
				String code = "%06d".formatted(candidate);
				boolean taken = false;
				for (long step = current - 2; step <= current + 2; step++) {
					taken |= code.equals(Totp.code(seed(userId), step));
				}
				if (!taken) {
					return code;
				}
			}
		}

		/** A code of a step that is already outside the window: expired. */
		public String expiredCode(UUID userId) {
			long current = Totp.stepAt(clock.instant());
			return Totp.code(seed(userId), current - 4);
		}

		public PrivilegedOperator operator(String identifier, String password, UUID userId) {
			return new PrivilegedOperator(identifier, password, code(userId));
		}

		public long lastAcceptedStep(UUID userId) {
			Long step = jdbc.queryForObject("SELECT last_accepted_step FROM admin_totp_factors WHERE user_id = ?",
					Long.class, userId);
			return step == null ? -1 : step;
		}

		private byte[] seed(UUID userId) {
			byte[] seed = seeds.get(userId);
			if (seed == null) {
				throw new IllegalStateException("No known seed for " + userId + ": enroll it through this fixture");
			}
			return seed;
		}

	}

}
