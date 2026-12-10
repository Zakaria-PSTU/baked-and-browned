package com.bakedandbrowned.identity.mfa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Path;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * ADR-0037, D8: the keyring setting is judged before the database. Settings and the platform are
 * judged everywhere; a real keyring file only on Linux.
 */
class MfaReadinessTest {

	@TempDir
	Path temp;

	@ParameterizedTest
	@NullAndEmptySource
	@ValueSource(strings = { " ", "\t" })
	void aMissingSettingIsAProblemOnEveryPlatform(String setting) {
		assertThat(MfaReadiness.keyringProblems(setting)).singleElement()
			.asString()
			.contains("app.security.mfa.keyring-file", "APP_SECURITY_MFA_KEYRING_FILE");
		assertThatThrownBy(() -> MfaReadiness.requireKeyring(setting)).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("needs a usable MFA keyring");
	}

	@Test
	void aSettingIsRefusedOffLinuxWithoutQuotingIt() {
		MfaHost windows = new MfaHost("Windows 11", path -> "ntfs");

		assertThat(MfaReadiness.keyringProblems("/run/secrets/very-secret-name", windows)).singleElement()
			.asString()
			.contains("only on Linux")
			.doesNotContain("very-secret-name");
		assertThatThrownBy(() -> MfaReadiness.requireKeyring("/run/secrets/very-secret-name", windows))
			.isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("only on Linux");
	}

	@Test
	void anInvalidPathIsAProblemThatDoesNotEchoIt() {
		assertThat(MfaReadiness.keyringProblems("bad\u0000path")).singleElement()
			.asString()
			.contains("not a valid path")
			.doesNotContain("bad");
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void aProtectedKeyringIsReadyAndAnUnprotectedOneIsNot() throws Exception {
		Path good = MfaTestFiles.keyring(MfaTestFiles.privateDirectory(temp, "good").resolve("keyring"), "active=a",
				"key.a=" + MfaTestFiles.newKey());
		Path open = MfaTestFiles.keyring(MfaTestFiles.privateDirectory(temp, "open").resolve("keyring"), "active=a",
				"key.a=" + MfaTestFiles.newKey());
		java.nio.file.Files.setPosixFilePermissions(open,
				java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--"));
		Path noActive = MfaTestFiles.keyring(MfaTestFiles.privateDirectory(temp, "noactive").resolve("keyring"),
				"active=b", "key.a=" + MfaTestFiles.newKey());

		assertThat(MfaReadiness.keyringProblems(good.toString())).isEmpty();
		assertThatCode(() -> MfaReadiness.requireKeyring(good.toString())).doesNotThrowAnyException();
		for (Path bad : new Path[] { open, noActive, temp.resolve("absent") }) {
			assertThat(MfaReadiness.keyringProblems(bad.toString())).singleElement()
				.asString()
				.contains("cannot be used")
				.doesNotContain(bad.toString());
		}
	}

}
