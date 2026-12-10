package com.bakedandbrowned.identity.mfa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.fail;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * ADR-0037, D7, checkpoint 8B.3: the operator's one-time code comes from a protected file only. The
 * platform refusals run everywhere; reading a real file needs Linux's ownership and mode checks.
 */
class OneTimeCodeFileTest {

	@TempDir
	Path temp;

	@Test
	void anotherPlatformIsRefusedBeforeTheFileIsLookedAt() {
		MfaHost host = new MfaHost("Windows 11", path -> fail("the file system must not even be looked at"));

		assertThatThrownBy(() -> OneTimeCodeFile.read(temp.resolve("absent"), host)).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("only on Linux")
			.message()
			.doesNotContain("absent");
	}

	@Test
	@DisabledOnOs(OS.LINUX)
	void theRealHostRefusesOffLinux() {
		assertThatThrownBy(() -> OneTimeCodeFile.read(temp.resolve("code"))).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("only on Linux");
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void readsExactlySixDigitsAndOneTrailingLineBreak() throws IOException {
		assertThat(OneTimeCodeFile.read(file("123456"))).isEqualTo("123456");
		assertThat(OneTimeCodeFile.read(file("012345\n"))).isEqualTo("012345");
		assertThat(OneTimeCodeFile.read(file("999999\r\n"))).isEqualTo("999999");
	}

	@ParameterizedTest
	@ValueSource(strings = { "", "\n", "12345", "1234567", "12345a", " 123456", "123456 ", "123456\n\n", "123456\r",
			"12\n3456", "١٢٣٤٥٦", "1234 56" })
	@EnabledOnOs(OS.LINUX)
	void anythingButSixDigitsIsRefusedWithoutEchoingIt(String content) throws IOException {
		Path file = file(content);

		assertThatThrownBy(() -> OneTimeCodeFile.read(file)).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("six digits")
			.message()
			.doesNotContain(content.strip().isEmpty() ? "\u0000" : content.strip());
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void aLargeFileIsRefusedWithoutBeingReadWhole() throws IOException {
		Path file = file("1".repeat(4096));

		assertThatThrownBy(() -> OneTimeCodeFile.read(file)).isInstanceOf(MfaUnavailableException.class)
			.message()
			.doesNotContain("1111");
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void aFileOthersCanReadIsRefusedAndItsContentAndPathAreNotQuoted() throws IOException {
		Path file = file("123456");
		Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("rw-r--r--"));

		assertThatThrownBy(() -> OneTimeCodeFile.read(file)).isInstanceOf(MfaUnavailableException.class)
			.message()
			.doesNotContain("123456", file.toString());
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void anAbsentFileALinkAndADirectoryAreRefusedWithoutQuotingThePath() throws IOException {
		Path real = file("123456");
		Path link = Files.createSymbolicLink(temp.resolve("link"), real);
		Path directory = MfaTestFiles.privateDirectory(temp, "directory");

		for (Path bad : new Path[] { temp.resolve("absent"), link, directory, Path.of("relative-code") }) {
			assertThatThrownBy(() -> OneTimeCodeFile.read(bad)).as(bad.toString())
				.isInstanceOf(MfaUnavailableException.class)
				.message()
				.doesNotContain("123456", bad.toString());
		}
	}

	/** A protected file with this content, in a directory only this account can reach. */
	private Path file(String content) throws IOException {
		Path directory = MfaTestFiles.privateDirectory(temp, "d" + Math.abs(content.hashCode()) + "-" + temp.toFile().list().length);
		Path file = directory.resolve("code");
		Files.write(file, content.getBytes(StandardCharsets.UTF_8));
		MfaTestFiles.ownerOnly(file);
		return file;
	}

}
