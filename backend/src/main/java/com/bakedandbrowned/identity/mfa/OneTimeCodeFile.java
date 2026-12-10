package com.bakedandbrowned.identity.mfa;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.SeekableByteChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.OpenOption;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.Arrays;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * The one-time code of a privileged operator command, read from a protected file (ADR-0037, D7):
 * {@code PROVISIONER_TOTP_CODE_FILE}. It is the only way such a code is accepted; never argv, a JVM
 * system property, a configuration file or the environment, and never a log.
 * <p>
 * The file is held to the rules of the keyring ({@link MfaHost}, {@link FileProtection}): Linux, a
 * listed local file system, an absolute path with no link or {@code ..}, outside a Git working tree,
 * a regular file owned by the account running the process with mode 0400 or 0600, below directories
 * nobody else can swap, opened without following links and refused if it changes while being read.
 * Its content is exactly six ASCII digits and at most one trailing line break. A refusal names the
 * rule, never the content or the path of an unreadable file.
 */
public final class OneTimeCodeFile {

	private static final int MAX_FILE_BYTES = 16;

	private static final Pattern CODE = Pattern.compile("[0-9]{6}");

	private OneTimeCodeFile() {
	}

	/** Reads the code from {@code file}, on the host this process runs on. */
	public static String read(Path file) {
		return read(file, MfaHost.CURRENT);
	}

	static String read(Path file, MfaHost host) {
		byte[] content;
		try {
			content = readBytes(file, host);
		}
		catch (IOException ex) {
			// A NoSuchFileException or AccessDeniedException would quote the path: only our own rules say more.
			String detail = ex.getClass() == IOException.class ? ": " + ex.getMessage() : "";
			throw new MfaUnavailableException(
					"The one-time code file cannot be used (" + ex.getClass().getSimpleName() + detail + ")");
		}
		try {
			int length = content.length;
			if (length > 0 && content[length - 1] == '\n') {
				length--;
				if (length > 0 && content[length - 1] == '\r') {
					length--;
				}
			}
			String code = new String(content, 0, length, StandardCharsets.US_ASCII);
			if (!CODE.matcher(code).matches()) {
				throw new MfaUnavailableException(
						"The one-time code file must hold exactly six digits and nothing else");
			}
			return code;
		}
		finally {
			Arrays.fill(content, (byte) 0);
		}
	}

	private static byte[] readBytes(Path file, MfaHost host) throws IOException {
		host.requireLinux();
		FileProtection.requireDirectPath(file);
		host.requireSupportedFileSystem(file);
		FileProtection.requireOutsideRepository(file);
		FileProtection.requireKeyFile(file);
		BasicFileAttributes before = attributes(file);
		ByteBuffer buffer = ByteBuffer.allocate(MAX_FILE_BYTES + 1);
		try {
			try (SeekableByteChannel channel = Files.newByteChannel(file,
					Set.<OpenOption>of(StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS))) {
				while (buffer.hasRemaining() && channel.read(buffer) >= 0) {
					// Reads to the end, or to one byte past the limit.
				}
			}
			if (buffer.position() > MAX_FILE_BYTES) {
				throw new IOException("the file is too large to hold a one-time code");
			}
			BasicFileAttributes after = attributes(file);
			if (!Objects.equals(before.fileKey(), after.fileKey()) || before.size() != after.size()
					|| !before.lastModifiedTime().equals(after.lastModifiedTime())) {
				throw new IOException("the file changed while it was being read");
			}
			return Arrays.copyOf(buffer.array(), buffer.position());
		}
		finally {
			Arrays.fill(buffer.array(), (byte) 0);
		}
	}

	private static BasicFileAttributes attributes(Path file) throws IOException {
		return Files.readAttributes(file, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
	}

}
