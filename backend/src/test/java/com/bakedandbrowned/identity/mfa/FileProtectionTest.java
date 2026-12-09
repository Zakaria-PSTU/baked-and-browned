package com.bakedandbrowned.identity.mfa;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assumptions.assumeFalse;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.nio.file.attribute.UserPrincipal;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Where keyrings and secret files may live on the only supported platform; what happens elsewhere is
 * {@link MfaHostTest}'s subject. The temporary directory is itself below a sticky world-writable one,
 * which must be accepted.
 */
@EnabledOnOs(OS.LINUX)
class FileProtectionTest {

	private static final String KEY = MfaTestFiles.newKey();

	@TempDir
	Path temp;

	private Path keyringIn(Path directory) {
		return MfaTestFiles.keyring(directory.resolve("keyring"), "active=a", "key.a=" + KEY);
	}

	private static void loads(Path keyring) {
		assertThat(MfaKeyring.load(keyring).activeKeyId()).isEqualTo("a");
	}

	private static void refused(Path keyring, String reason) {
		assertThatThrownBy(() -> MfaKeyring.load(keyring)).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("cannot be used")
			.hasMessageContaining(reason);
	}

	private static void delivers(Path target) throws IOException {
		new PrivateSecretFile(target).reserve().deliver(new byte[] { 'x' });
		assertThat(target).hasContent("x");
	}

	private static void deliveryRefused(Path target, String reason) {
		assertThatThrownBy(() -> new PrivateSecretFile(target).reserve()).isInstanceOf(IOException.class)
			.hasMessageContaining(reason);
		assertThat(target).doesNotExist();
	}

	// ------------------------------------------------------------------ paths and ownership

	@Test
	void requiresAnAbsolutePathWithoutDotSegments() {
		Path directory = MfaTestFiles.privateDirectory(temp, "private");
		keyringIn(directory);

		refused(Path.of("keyring"), "absolute");
		refused(directory.resolve("..").resolve("private").resolve("keyring"), "'..'");
		deliveryRefused(directory.resolve("..").resolve("private").resolve("enrollment"), "'..'");
	}

	@Test
	void requiresARegularKeyFile() {
		refused(MfaTestFiles.privateDirectory(temp, "keyring"), "not a regular file");
	}

	@Test
	void refusesAKeyringOwnedByAnotherAccount() throws IOException {
		Path keyring = keyringIn(MfaTestFiles.privateDirectory(temp, "private"));
		UserPrincipal other = temp.getFileSystem()
			.getUserPrincipalLookupService()
			.lookupPrincipalByName("nobody");

		assertThatCode(() -> FileProtection.requireKeyFile(keyring)).doesNotThrowAnyException();
		assertThatThrownBy(() -> FileProtection.requireKeyFile(keyring, other)).isInstanceOf(IOException.class)
			.hasMessageContaining("not owned by the account");
	}

	// ------------------------------------------------------------------ permissions and links
	@Test
	void enforcesAncestorPolicyForTmpfs() throws IOException {
		Path shared = Path.of("/dev/shm");
		assumeTrue(Files.isDirectory(shared)
            && "tmpfs".equals(Files.getFileStore(shared).type()));

		Path directory = Files.createTempDirectory(shared, "bb-mfa");
		try {
			Path keyring = keyringIn(directory);
			Path target = directory.resolve("enrollment");

			String unsupported = null;
			for (Path current = directory; current != null;
					current = current.getParent()) {
				String type = Files.getFileStore(current).type();
				if (!List.of("ext4", "xfs", "btrfs", "tmpfs", "overlay")
						.contains(type)) {
					unsupported = type;
					break;
				}
			}

			if (unsupported == null) {
				loads(keyring);
				delivers(target);
			}
			else {
				String reason = "unsupported file system (" + unsupported + ")";
				refused(keyring, reason);
				deliveryRefused(target, reason);
			}
		}
		finally {
			Files.deleteIfExists(directory.resolve("keyring"));
			Files.deleteIfExists(directory.resolve("enrollment"));
			Files.deleteIfExists(directory);
		}
	}

	@ParameterizedTest
	@ValueSource(strings = { "r--------", "rw-------" })
	void acceptsAKeyringOnlyItsOwnerCanUse(String mode) throws IOException {
		Path keyring = keyringIn(MfaTestFiles.privateDirectory(temp, "private"));
		Files.setPosixFilePermissions(keyring, PosixFilePermissions.fromString(mode));

		loads(keyring);
	}

	@ParameterizedTest
	@ValueSource(strings = { "r--r-----", "rw-r-----", "rw--w----", "rw----r--", "rw-----w-", "rwx------",
			"-w-------" })
	void refusesAnyOtherKeyringMode(String mode) throws IOException {
		Path keyring = keyringIn(MfaTestFiles.privateDirectory(temp, "private"));
		Files.setPosixFilePermissions(keyring, PosixFilePermissions.fromString(mode));

		refused(keyring, "0400 or 0600");
	}

	@Test
	void refusesSymbolicLinksAnywhereInThePath() throws IOException {
		Path directory = MfaTestFiles.privateDirectory(temp, "private");
		Path keyring = keyringIn(directory);
		Path fileLink = Files.createSymbolicLink(temp.resolve("keyring-link"), keyring);
		Path directoryLink = Files.createSymbolicLink(temp.resolve("directory-link"), directory);

		loads(keyring);
		refused(fileLink, "symbolic link");
		refused(directoryLink.resolve("keyring"), "symbolic link");
		deliveryRefused(directoryLink.resolve("enrollment"), "symbolic link");

		// A dangling link where the secret should go is never written through.
		Path elsewhere = temp.resolve("elsewhere");
		Files.createSymbolicLink(directory.resolve("enrollment"), elsewhere);
		assertThatThrownBy(() -> new PrivateSecretFile(directory.resolve("enrollment")).reserve())
			.isInstanceOf(IOException.class);
		assertThat(elsewhere).doesNotExist();
	}

	@ParameterizedTest
	@ValueSource(strings = { "rwxrwx---", "rwx----wx", "rwxrwxrwx" })
	void refusesAnAncestorThatOthersCanRearrange(String mode) throws IOException {
		Path open = MfaTestFiles.privateDirectory(temp, "open");
		Path directory = MfaTestFiles.privateDirectory(open, "private");
		Path keyring = keyringIn(directory);
		Files.setPosixFilePermissions(open, PosixFilePermissions.fromString(mode));

		refused(keyring, "lets other accounts replace");
		deliveryRefused(directory.resolve("enrollment"), "lets other accounts replace");
	}

	@Test
	void acceptsReadableAndStickyAncestors() throws IOException, InterruptedException {
		Path open = MfaTestFiles.privateDirectory(temp, "open");
		Path directory = MfaTestFiles.privateDirectory(open, "private");
		Path keyring = keyringIn(directory);

		Files.setPosixFilePermissions(open, PosixFilePermissions.fromString("rwxr-xr-x"));
		loads(keyring);
		run("chmod", "1777", open.toString());
		loads(keyring);
		delivers(directory.resolve("enrollment"));
	}

	@Test
	void createsTheSecretFileForItsOwnerOnly() throws IOException {
		Path target = MfaTestFiles.privateDirectory(temp, "private").resolve("enrollment");

		delivers(target);

		assertThat(Files.getPosixFilePermissions(target)).isEqualTo(PosixFilePermissions.fromString("rw-------"));
	}

	@ParameterizedTest
	@ValueSource(strings = { "rwxr-x---", "rwx-----x", "rwxrwx---" })
	void refusesADeliveryDirectoryWithAnyGroupOrOtherAccess(String mode) throws IOException {
		Path directory = MfaTestFiles.privateDirectory(temp, "private");
		Files.setPosixFilePermissions(directory, PosixFilePermissions.fromString(mode));

		deliveryRefused(directory.resolve("enrollment"), "other than its owner");
	}

	@Test
	void reportsAFileItCouldNotRemove() throws IOException {
		assumeFalse("root".equals(System.getProperty("user.name")), "root can delete from any directory");
		Path directory = MfaTestFiles.privateDirectory(temp, "private");
		SecretDelivery.Reservation reservation = new PrivateSecretFile(directory.resolve("enrollment")).reserve();
		Files.setPosixFilePermissions(directory, PosixFilePermissions.fromString("r-x------"));
		try {
			assertThat(reservation.discard()).isFalse();
			assertThat(reservation.location()).isEqualTo(directory.resolve("enrollment").toString());
			assertThat(directory.resolve("enrollment")).exists();
		}
		finally {
			Files.setPosixFilePermissions(directory, PosixFilePermissions.fromString("rwx------"));
		}
	}

	private static void run(String... command) throws IOException, InterruptedException {
		Process process = new ProcessBuilder(List.of(command)).redirectErrorStream(true).start();
		String output = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
		assertThat(process.waitFor()).as(output).isZero();
	}

}
