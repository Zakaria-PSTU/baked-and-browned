package com.bakedandbrowned.identity.mfa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

class MfaKeyringAndCipherTest {

	private static final String KEY_A = MfaTestFiles.newKey();

	private static final String KEY_B = MfaTestFiles.newKey();

	private static final byte[] SECRET = "12345678901234567890".getBytes(StandardCharsets.US_ASCII);

	private final TotpSecretCipher cipher = new TotpSecretCipher();

	private final UUID user = UUID.randomUUID();

	private final UUID generation = UUID.randomUUID();

	@TempDir
	Path directory;

	// ------------------------------------------------------------------ keyring

	@Test
	void readsAnActiveKeyAndOlderOnes() {
		// With the byte order mark a Windows editor writes.
		MfaKeyring keyring = parse(List.of("﻿# keys", "", "active=b", "key.a=" + KEY_A, "key.b=" + KEY_B));

		assertThat(keyring.activeKeyId()).isEqualTo("b");
		assertThat(keyring.key("a").getEncoded()).isEqualTo(Base64.getDecoder().decode(KEY_A));
		assertThat(keyring.toString()).doesNotContain(KEY_A, KEY_B);
		assertThatThrownBy(() -> keyring.key("c")).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("no key 'c'");
	}

	@Test
	void refusesAnythingAmbiguousOrWeakWithoutQuotingTheFile() {
		String shortKey = Base64.getEncoder().encodeToString(new byte[16]);
		String longKey = Base64.getEncoder().encodeToString(new byte[33]);
		refused(List.of("active=a", "key.a=" + KEY_A, "key.a=" + KEY_B), "repeats a key id");
		refused(List.of("active=a", "active=a", "key.a=" + KEY_A), "second time");
		refused(List.of("active=a", "key.a=" + shortKey), "not exactly 32 bytes");
		refused(List.of("active=a", "key.a=" + longKey), "not exactly 32 bytes");
		refused(List.of("active=a", "key.a=not*base64*" + KEY_A), "not Base64");
		refused(List.of("active=a", "key.a="), "not exactly 32 bytes");
		refused(List.of("active=a", "key.a b=" + KEY_A), "key id");
		refused(List.of("active=a", "key.a=" + KEY_A, "something=else"), "neither");
		refused(List.of("active=a", KEY_A), "line 2");
		refused(List.of("key.a=" + KEY_A), "active key that it contains");
		refused(List.of("active=b", "key.a=" + KEY_A), "active key that it contains");
		refused(List.of(), "active key that it contains");
	}

	private static void refused(List<String> lines, String message) {
		assertThatThrownBy(() -> parse(lines)).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining(message)
			.satisfies(ex -> assertThat(stackText(ex)).doesNotContain(KEY_A, KEY_B));
	}

	private static MfaKeyring parse(List<String> lines) {
		return MfaKeyring.parse(String.join("\n", lines).getBytes(StandardCharsets.UTF_8));
	}

	@Test
	void readsAnyLineEndingAndIgnoresSurroundingSpace() {
		for (String ending : List.of("\n", "\r\n", "\r")) {
			MfaKeyring keyring = MfaKeyring.parse(("  active = a " + ending + "\tkey.a = " + KEY_A + " " + ending)
				.getBytes(StandardCharsets.UTF_8));
			assertThat(keyring.key("a").getEncoded()).isEqualTo(Base64.getDecoder().decode(KEY_A));
		}
		assertThatThrownBy(() -> MfaKeyring
			.parse(("active=a\r\nkey.a=" + KEY_A + "\r\nwrong\r\n").getBytes(StandardCharsets.UTF_8)))
			.hasMessageContaining("line 3");
	}

	@Test
	void overwritesTheFileContentWhetherOrNotItIsAccepted() {
		byte[] accepted = ("active=a\nkey.a=" + KEY_A).getBytes(StandardCharsets.UTF_8);
		MfaKeyring keyring = MfaKeyring.parse(accepted);
		assertThat(accepted).containsOnly(0);
		// The key object holds its own copy.
		assertThat(keyring.key("a").getEncoded()).isEqualTo(Base64.getDecoder().decode(KEY_A));

		byte[] refused = ("active=a\nkey.a=" + KEY_A + "\nnonsense").getBytes(StandardCharsets.UTF_8);
		assertThatThrownBy(() -> MfaKeyring.parse(refused)).isInstanceOf(MfaUnavailableException.class);
		assertThat(refused).containsOnly(0);
	}

	private static String stackText(Throwable thrown) {
		StringBuilder text = new StringBuilder();
		for (Throwable cause = thrown; cause != null; cause = cause.getCause()) {
			text.append(cause).append('\n');
		}
		return text.toString();
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void loadsOnlyARestrictedFileOutsideARepository() throws IOException {
		Path file = MfaTestFiles.keyring(directory.resolve("keyring"), "active=a", "key.a=" + KEY_A);
		assertThat(new MfaKeyringSource(file.toString()).load().activeKeyId()).isEqualTo("a");

		MfaTestFiles.openToEveryone(file);
		assertThatThrownBy(() -> MfaKeyring.load(file)).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("cannot be used");

		Path repository = Files.createDirectories(directory.resolve("checkout/.git")).getParent();
		Path committed = MfaTestFiles.keyring(repository.resolve("keyring"), "active=a", "key.a=" + KEY_A);
		assertThatThrownBy(() -> MfaKeyring.load(committed)).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("Git working tree");
	}

	@Test
	void hasNoDefaultKey() {
		assertThatThrownBy(() -> new MfaKeyringSource("  ").load()).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("No MFA keyring is configured");
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void refusesAMissingFile() {
		assertThatThrownBy(() -> new MfaKeyringSource(directory.resolve("absent").toString()).load())
			.isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("NoSuchFileException");
	}

	// ------------------------------------------------------------------ cipher

	private static MfaKeyring keyring(String active) {
		return parse(List.of("active=" + active, "key.a=" + KEY_A, "key.b=" + KEY_B));
	}

	@Test
	void encryptsWithAFreshNonceEveryTime() {
		Set<String> nonces = new HashSet<>();
		Set<String> ciphertexts = new HashSet<>();
		for (int i = 0; i < 100; i++) {
			SealedSecret sealed = cipher.seal(keyring("a"), user, generation, SECRET);
			assertThat(sealed.envelopeVersion()).isEqualTo(1);
			assertThat(sealed.keyId()).isEqualTo("a");
			assertThat(sealed.nonce()).hasSize(12);
			assertThat(sealed.ciphertext()).hasSize(SECRET.length + 16);
			assertThat(Arrays.copyOf(sealed.ciphertext(), SECRET.length)).isNotEqualTo(SECRET);
			assertThat(cipher.open(keyring("b"), user, generation, sealed)).isEqualTo(SECRET);
			nonces.add(Base64.getEncoder().encodeToString(sealed.nonce()));
			ciphertexts.add(Base64.getEncoder().encodeToString(sealed.ciphertext()));
		}
		assertThat(nonces).hasSize(100);
		assertThat(ciphertexts).hasSize(100);
	}

	@Test
	void refusesTamperingAndAnotherAccountOrGeneration() {
		SealedSecret sealed = cipher.seal(keyring("a"), user, generation, SECRET);

		denied(user, UUID.randomUUID(), sealed);
		denied(UUID.randomUUID(), generation, sealed);
		denied(user, generation, new SealedSecret(1, "a", sealed.nonce(), flipped(sealed.ciphertext(), 0)));
		denied(user, generation,
				new SealedSecret(1, "a", sealed.nonce(), flipped(sealed.ciphertext(), sealed.ciphertext().length - 1)));
		denied(user, generation, new SealedSecret(1, "a", flipped(sealed.nonce(), 0), sealed.ciphertext()));
		denied(user, generation, new SealedSecret(1, "b", sealed.nonce(), sealed.ciphertext()));
		denied(user, generation, new SealedSecret(2, "a", sealed.nonce(), sealed.ciphertext()));
		denied(user, generation, new SealedSecret(1, "gone", sealed.nonce(), sealed.ciphertext()));
		// The right key id with different key material.
		MfaKeyring replaced = parse(List.of("active=a", "key.a=" + MfaTestFiles.newKey()));
		assertThatThrownBy(() -> cipher.open(replaced, user, generation, sealed))
			.isInstanceOf(MfaUnavailableException.class);
	}

	private void denied(UUID account, UUID factor, SealedSecret sealed) {
		assertThatThrownBy(() -> cipher.open(keyring("a"), account, factor, sealed))
			.isInstanceOf(MfaUnavailableException.class);
	}

	private static byte[] flipped(byte[] bytes, int index) {
		byte[] copy = bytes.clone();
		copy[index] ^= 1;
		return copy;
	}

}
