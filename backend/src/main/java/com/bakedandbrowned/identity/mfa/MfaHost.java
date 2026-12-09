package com.bakedandbrowned.identity.mfa;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;

import org.jspecify.annotations.Nullable;

/**
 * Where MFA secret material may be handled: on Linux, on a local file system of a listed type
 * (ADR-0037, "Linux-only operator policy"). Anything else, and anything that cannot be determined,
 * is refused before a secret is read or written. There is no property or profile that overrides it.
 * The ownership, permission and path rules of {@link FileProtection} apply on top.
 */
public final class MfaHost {

	static final Set<String> FILE_SYSTEMS = Set.of("ext4", "xfs", "btrfs", "tmpfs", "overlay");

	/** Names the type of the file system holding a path. */
	interface FileSystemTypes {

		String of(Path path) throws IOException;

	}

	static final MfaHost CURRENT = new MfaHost(System.getProperty("os.name"),
			path -> Files.getFileStore(path).type());

	private final @Nullable String osName;

	private final FileSystemTypes types;

	/** Other values than {@link #CURRENT}'s exist only for tests of the refusals. */
	MfaHost(@Nullable String osName, FileSystemTypes types) {
		this.osName = osName;
		this.types = types;
	}

	/**
	 * Refuses this process at once if it is not on Linux, for an operator command to call before it
	 * reads any password or code.
	 */
	public static void requireSupportedPlatform() {
		try {
			CURRENT.requireLinux();
		}
		catch (IOException ex) {
			throw new MfaUnavailableException("MFA is unavailable: " + ex.getMessage(), ex);
		}
	}

	void requireLinux() throws IOException {
		if (!"Linux".equals(osName)) {
			throw new IOException("MFA keys and secrets are handled only on Linux, not on "
					+ (osName == null || osName.isBlank() ? "an unidentified operating system" : osName));
		}
	}

	/**
	 * {@code path} exists and has no links. It and every directory above it must be on a listed file
	 * system that reports POSIX permissions and Unix ownership.
	 */
	void requireSupportedFileSystem(Path path) throws IOException {
		for (Path current = path; current != null; current = current.getParent()) {
			String type;
			try {
				type = types.of(current);
			}
			catch (IOException | RuntimeException ex) {
				throw new IOException("the type of its file system cannot be determined", ex);
			}
			if (type == null || !FILE_SYSTEMS.contains(type)) {
				throw new IOException("it is on an unsupported file system (" + type + ")");
			}
		}
		if (!path.getFileSystem().supportedFileAttributeViews().containsAll(Set.of("posix", "unix"))) {
			throw new IOException("this file system does not report POSIX permissions and Unix ownership");
		}
	}

}
