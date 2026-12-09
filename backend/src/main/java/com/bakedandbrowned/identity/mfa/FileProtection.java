package com.bakedandbrowned.identity.mfa;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.UserPrincipal;
import java.util.Map;
import java.util.Set;

/**
 * Who can reach, or replace, a file holding MFA secret material, judged from POSIX mode bits and
 * Unix ownership. Callers have first established with {@link MfaHost} that this is Linux and a
 * supported file system. Symbolic links and other special files are never followed. Nothing is
 * relaxed for development.
 * <p>
 * Every directory above the file must belong to this account or root and must not let anyone else
 * rename or replace its entries, so no other account can change what the checked path names between
 * the check and its use (ADR-0037, "Slice 8A as implemented").
 */
final class FileProtection {

	private static final int GROUP_OR_OTHERS_WRITE = 022;

	private static final int STICKY = 01000;

	private FileProtection() {
	}

	/**
	 * The path must say where the file really is: absolute, without {@code .} or {@code ..}, and with
	 * no link or special file at any level. Every component must exist.
	 */
	static void requireDirectPath(Path path) throws IOException {
		Path root = path.getRoot();
		if (!path.isAbsolute() || root == null) {
			throw new IOException("it must be given as an absolute path");
		}
		if (!path.equals(path.normalize())) {
			throw new IOException("the path must not contain '.' or '..'");
		}
		Path current = root;
		for (Path name : path) {
			current = current.resolve(name);
			BasicFileAttributes attributes = Files.readAttributes(current, BasicFileAttributes.class,
					LinkOption.NOFOLLOW_LINKS);
			if (attributes.isSymbolicLink() || attributes.isOther()) {
				throw new IOException("the path goes through a symbolic link or other special file");
			}
		}
	}

	/** A secret must never sit where it could be committed. {@code path} has no links. */
	static void requireOutsideRepository(Path path) throws IOException {
		for (Path directory = path.getParent(); directory != null; directory = directory.getParent()) {
			// "Cannot tell" counts as present.
			if (!Files.notExists(directory.resolve(".git"), LinkOption.NOFOLLOW_LINKS)) {
				throw new IOException("the path is inside a Git working tree");
			}
		}
	}

	/** A key file at a direct path: a regular file only this account can read or replace. */
	static void requireKeyFile(Path file) throws IOException {
		requireKeyFile(file, currentAccount());
	}

	static void requireKeyFile(Path file, UserPrincipal account) throws IOException {
		if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
			throw new IOException("it is not a regular file");
		}
		requireOwnedBy(file, account);
		Set<PosixFilePermission> permissions = Files.getPosixFilePermissions(file, LinkOption.NOFOLLOW_LINKS);
		if (!permissions.contains(PosixFilePermission.OWNER_READ)
				|| !Set.of(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE).containsAll(permissions)) {
			throw new IOException("its mode must be 0400 or 0600: access for its owner alone");
		}
		requireTrustedAncestors(file, account);
	}

	/** A directory at a direct path that only this account can reach or replace. */
	static void requirePrivateDirectory(Path directory) throws IOException {
		UserPrincipal account = currentAccount();
		if (!Files.isDirectory(directory, LinkOption.NOFOLLOW_LINKS)) {
			throw new IOException("it is not a directory");
		}
		requireOwnerOnly(directory);
		requireOwnedBy(directory, account);
		requireTrustedAncestors(directory, account);
	}

	/** No access for anyone but the owner. */
	static void requireOwnerOnly(Path path) throws IOException {
		for (PosixFilePermission permission : Files.getPosixFilePermissions(path, LinkOption.NOFOLLOW_LINKS)) {
			if (permission != PosixFilePermission.OWNER_READ && permission != PosixFilePermission.OWNER_WRITE
					&& permission != PosixFilePermission.OWNER_EXECUTE) {
				throw new IOException("it is accessible to accounts other than its owner");
			}
		}
	}

	static void requireOwnedBy(Path path, UserPrincipal account) throws IOException {
		if (!Files.getOwner(path, LinkOption.NOFOLLOW_LINKS).equals(account)) {
			throw new IOException("it is not owned by the account running this process");
		}
	}

	/** The owner a file gets when this process creates it. */
	static UserPrincipal currentAccount() throws IOException {
		Path probe = Files.createTempFile("bb-owner", null);
		try {
			return Files.getOwner(probe, LinkOption.NOFOLLOW_LINKS);
		}
		finally {
			Files.deleteIfExists(probe);
		}
	}

	/** A sticky directory such as {@code /tmp} is accepted: others cannot move our entries there. */
	private static void requireTrustedAncestors(Path path, UserPrincipal account) throws IOException {
		for (Path directory = path.getParent(); directory != null; directory = directory.getParent()) {
			Map<String, Object> unix = Files.readAttributes(directory, "unix:uid,mode", LinkOption.NOFOLLOW_LINKS);
			if (!Integer.valueOf(0).equals(unix.get("uid"))
					&& !Files.getOwner(directory, LinkOption.NOFOLLOW_LINKS).equals(account)) {
				throw new IOException("a directory above it belongs to another account");
			}
			if (!(unix.get("mode") instanceof Integer mode)
					|| ((mode & GROUP_OR_OTHERS_WRITE) != 0 && (mode & STICKY) == 0)) {
				throw new IOException("a directory above it lets other accounts replace what is in it");
			}
		}
	}

}
