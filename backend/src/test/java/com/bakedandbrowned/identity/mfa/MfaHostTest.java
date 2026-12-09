package com.bakedandbrowned.identity.mfa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.fail;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * The platform and file-system gate. The injected cases run everywhere; the real host is checked
 * for refusal off Linux and for acceptance on it.
 */
class MfaHostTest {

	@TempDir
	Path temp;

	private Path keyring;

	private Path target;

	@BeforeEach
	void files() throws IOException {
		keyring = Files.write(temp.resolve("keyring"), List.of("active=a", "key.a=" + MfaTestFiles.newKey()));
		target = temp.resolve("enrollment");
	}

	@ParameterizedTest
	@NullAndEmptySource
	@ValueSource(strings = { "Windows 11", "Windows Server 2025", "Mac OS X", "FreeBSD", "linux" })
	void refusesEveryOtherPlatformBeforeTouchingAFile(String osName) {
		MfaHost host = new MfaHost(osName, path -> fail("the file system must not even be looked at"));

		// A keyring that does not exist gets the same answer: nothing was opened to find out.
		refused(host, keyring, "only on Linux");
		refused(host, temp.resolve("absent"), "only on Linux");
		deliveryRefused(host, "only on Linux");
	}

	@ParameterizedTest
	@ValueSource(strings = { "NTFS", "apfs", "hfs", "nfs", "nfs4", "cifs", "9p", "fuse.sshfs", "virtiofs", "vfat",
			"exfat", "ext2", "ramfs", "proc", "devtmpfs", "EXT4", "" })
	void refusesAnUnlistedFileSystem(String type) {
		MfaHost host = new MfaHost("Linux", path -> type);

		refused(host, keyring, "unsupported file system");
		deliveryRefused(host, "unsupported file system");
	}

	@Test
	void refusesAnUnlistedFileSystemAnywhereAboveTheFile() {
		MfaHost host = new MfaHost("Linux", path -> path.equals(temp.getParent()) ? "nfs4" : "ext4");

		refused(host, keyring, "unsupported file system (nfs4)");
		deliveryRefused(host, "unsupported file system (nfs4)");
	}

	@Test
	void refusesAFileSystemItCannotIdentify() {
		for (MfaHost host : List.of(new MfaHost("Linux", path -> {
			throw new IOException("Mount point not found");
		}), new MfaHost("Linux", path -> {
			throw new SecurityException("denied");
		}))) {
			refused(host, keyring, "cannot be determined");
			deliveryRefused(host, "cannot be determined");
		}
		refused(new MfaHost("Linux", path -> null), keyring, "unsupported file system");
		deliveryRefused(new MfaHost("Linux", path -> null), "unsupported file system");
	}

	@ParameterizedTest
	@ValueSource(strings = { "ext4", "xfs", "btrfs", "tmpfs", "overlay" })
	void asksAboutTheFileAndEveryDirectoryAboveItForEachListedType(String type) throws IOException {
		List<Path> asked = new ArrayList<>();
		MfaHost host = new MfaHost("Linux", path -> {
			asked.add(path);
			return type;
		});

		if (OS.current() == OS.WINDOWS) {
			// Claiming to be Linux does not give NTFS Unix permissions.
			assertThatThrownBy(() -> host.requireSupportedFileSystem(keyring)).hasMessageContaining("POSIX");
		}
		else {
			assertThatCode(() -> host.requireSupportedFileSystem(keyring)).doesNotThrowAnyException();
		}

		assertThat(asked).startsWith(keyring, temp).endsWith(keyring.getRoot());
		assertThat(asked).hasSize(keyring.getNameCount() + 1);
	}

	@Test
	@DisabledOnOs(OS.LINUX)
	void thisHostIsRefusedForKeyringsAndSecretFiles() {
		assertThatThrownBy(MfaHost::requireSupportedPlatform).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("only on Linux");
		assertThatThrownBy(() -> MfaKeyring.load(keyring)).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("only on Linux");
		assertThatThrownBy(() -> new MfaKeyringSource(keyring.toString()).load())
			.isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("only on Linux");
		assertThatThrownBy(() -> new PrivateSecretFile(target).reserve()).isInstanceOf(IOException.class)
			.hasMessageContaining("only on Linux");
		assertThat(target).doesNotExist();
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void thisHostIsAcceptedButAnUnlistedFileSystemOnItIsNot() {
		assertThatCode(MfaHost::requireSupportedPlatform).doesNotThrowAnyException();

		assertThatThrownBy(() -> MfaKeyring.load(Path.of("/proc/version"))).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("unsupported file system (proc)");
	}

	private static void refused(MfaHost host, Path file, String reason) {
		assertThatThrownBy(() -> MfaKeyring.load(file, host)).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining(reason);
	}

	private void deliveryRefused(MfaHost host, String reason) {
		assertThatThrownBy(() -> new PrivateSecretFile(target, host).reserve()).isInstanceOf(IOException.class)
			.hasMessageContaining(reason);
		assertThat(target).doesNotExist();
	}

}
