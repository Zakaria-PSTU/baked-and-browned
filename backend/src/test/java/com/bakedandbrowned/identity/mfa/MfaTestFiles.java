package com.bakedandbrowned.identity.mfa;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.List;

/**
 * Synthetic keys, and private places for the Linux-only file tests, protected the way an operator
 * would protect them. Every key is generated at run time.
 */
public final class MfaTestFiles {

	private static final SecureRandom RANDOM = new SecureRandom();

	private MfaTestFiles() {
	}

	public static String newKey() {
		byte[] key = new byte[32];
		RANDOM.nextBytes(key);
		return Base64.getEncoder().encodeToString(key);
	}

	/** A new directory that only the current account can reach. */
	public static Path privateDirectory(Path parent, String name) {
		try {
			Path directory = Files.createDirectory(parent.resolve(name));
			ownerOnly(directory);
			return directory;
		}
		catch (IOException ex) {
			throw new UncheckedIOException(ex);
		}
	}

	/** A restricted keyring file with these lines, in a private directory. */
	public static Path keyring(Path file, String... lines) {
		try {
			ownerOnly(file.getParent());
			Files.write(file, List.of(lines));
			ownerOnly(file);
			return file;
		}
		catch (IOException ex) {
			throw new UncheckedIOException(ex);
		}
	}

	public static void ownerOnly(Path path) throws IOException {
		Files.setPosixFilePermissions(path,
				PosixFilePermissions.fromString(Files.isDirectory(path) ? "rwx------" : "rw-------"));
	}

	/** Lets every account read the path, as a carelessly created file would. */
	static void openToEveryone(Path path) throws IOException {
		Files.setPosixFilePermissions(path,
				PosixFilePermissions.fromString(Files.isDirectory(path) ? "rwxr-xr-x" : "rw-r--r--"));
	}

}
