package com.bakedandbrowned.identity.mfa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/** Delivery on the supported platform; refusal elsewhere is {@link MfaHostTest}'s subject. */
@EnabledOnOs(OS.LINUX)
class PrivateSecretFileTest {

	private static final byte[] CONTENT = "secret=TEST\n".getBytes(StandardCharsets.US_ASCII);

	@TempDir
	Path temp;

	@Test
	void writesOnceToANewFileOnlyTheOwnerCanReach() throws IOException {
		Path target = MfaTestFiles.privateDirectory(temp, "private").resolve("enrollment");

		new PrivateSecretFile(target).reserve().deliver(CONTENT);

		assertThat(Files.readAllBytes(target)).isEqualTo(CONTENT);
		assertThatCode(() -> FileProtection.requireOwnerOnly(target.toRealPath())).doesNotThrowAnyException();
		// No re-export and no overwrite.
		assertThatThrownBy(() -> new PrivateSecretFile(target).reserve())
			.isInstanceOf(FileAlreadyExistsException.class);
		assertThat(Files.readAllBytes(target)).isEqualTo(CONTENT);
	}

	@Test
	void discardingRemovesTheReservedFile() throws IOException {
		Path target = MfaTestFiles.privateDirectory(temp, "private").resolve("enrollment");

		SecretDelivery.Reservation reservation = new PrivateSecretFile(target).reserve();
		assertThat(target).exists();

		assertThat(reservation.discard()).isTrue();
		assertThat(target).doesNotExist();
	}

	@Test
	void refusesADirectoryOthersCanReach() throws IOException {
		Path shared = MfaTestFiles.privateDirectory(temp, "shared");
		MfaTestFiles.openToEveryone(shared);

		assertThatThrownBy(() -> new PrivateSecretFile(shared.resolve("enrollment")).reserve())
			.isInstanceOf(IOException.class)
			.hasMessageContaining("owner");
		assertThat(shared).isEmptyDirectory();
	}

	@Test
	void refusesARelativePathAMissingDirectoryAndARepository() throws IOException {
		assertThatThrownBy(() -> new PrivateSecretFile(Path.of("enrollment")).reserve())
			.isInstanceOf(IOException.class)
			.hasMessageContaining("absolute");
		assertThatThrownBy(() -> new PrivateSecretFile(temp.resolve("absent/enrollment")).reserve())
			.isInstanceOf(IOException.class);

		Path repository = MfaTestFiles.privateDirectory(temp, "checkout");
		Files.createDirectory(repository.resolve(".git"));
		assertThatThrownBy(() -> new PrivateSecretFile(repository.resolve("enrollment")).reserve())
			.isInstanceOf(IOException.class)
			.hasMessageContaining("Git working tree");
		assertThat(repository.resolve("enrollment")).doesNotExist();
	}

}
