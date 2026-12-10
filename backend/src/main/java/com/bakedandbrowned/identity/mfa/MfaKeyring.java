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
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;

import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;

import org.jspecify.annotations.Nullable;

/**
 * The versioned AES-256 keys that protect TOTP secrets: one active key encrypts, every listed key
 * decrypts. Loaded from a file outside the repository, for example:
 *
 * <pre>
 * # comment
 * active=2026-12
 * key.2026-12=&lt;base64 of 32 random bytes&gt;
 * key.2026-06=&lt;an older key, kept for decryption until every factor is rewrapped&gt;
 * </pre>
 *
 * The format is strict: anything unrecognized or repeated is refused. Errors name a line number,
 * never its content. Temporary buffers are overwritten where this code owns them; that is not a
 * guarantee that no copy of a key remains in the JVM's memory.
 */
public final class MfaKeyring {

	static final int KEY_BYTES = 32;

	private static final int MAX_FILE_BYTES = 64 * 1024;

	private static final Pattern KEY_ID = Pattern.compile("[A-Za-z0-9._-]{1,64}");

	private final String activeKeyId;

	private final Map<String, SecretKey> keys;

	private MfaKeyring(String activeKeyId, Map<String, SecretKey> keys) {
		this.activeKeyId = activeKeyId;
		this.keys = Map.copyOf(keys);
	}

	/**
	 * Reads the keyring, refusing before it is opened an unsupported platform or file system, a path
	 * that is not direct, a file another account could read or replace, or one in a Git working tree.
	 * The bytes read are overwritten before this returns.
	 */
	static MfaKeyring load(Path file) {
		return load(file, MfaHost.CURRENT);
	}

	static MfaKeyring load(Path file, MfaHost host) {
		byte[] content;
		try {
			content = read(file, host);
		}
		catch (IOException ex) {
			// A NoSuchFileException or AccessDeniedException would quote the path: only our own rules say more.
			String detail = ex.getClass() == IOException.class ? ": " + ex.getMessage() : "";
			throw new MfaUnavailableException(
					"The MFA keyring file cannot be used (" + ex.getClass().getSimpleName() + detail + ")", ex);
		}
		return parse(content);
	}

	private static byte[] read(Path file, MfaHost host) throws IOException {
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
				throw new IOException("the file is too large to be a keyring");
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

	/**
	 * Parses and then overwrites {@code content}, whether or not it is accepted. Key values are
	 * handled as bytes only, never as strings.
	 */
	static MfaKeyring parse(byte[] content) {
		try {
			String active = null;
			Map<String, SecretKey> keys = new LinkedHashMap<>();
			// Windows editors may write a byte order mark before the first line.
			int start = content.length >= 3 && content[0] == (byte) 0xEF && content[1] == (byte) 0xBB
					&& content[2] == (byte) 0xBF ? 3 : 0;
			for (int i = 0; start < content.length; i++) {
				int end = start;
				while (end < content.length && content[end] != '\n' && content[end] != '\r') {
					end++;
				}
				int from = skipLeading(content, start, end);
				int to = skipTrailing(content, from, end);
				boolean crlf = end + 1 < content.length && content[end] == '\r' && content[end + 1] == '\n';
				start = end + (crlf ? 2 : 1);
				if (from == to || content[from] == '#') {
					continue;
				}
				int equals = from;
				while (equals < to && content[equals] != '=') {
					equals++;
				}
				if (equals == to) {
					throw invalid(i, "is not name=value");
				}
				String name = text(content, from, skipTrailing(content, from, equals));
				int valueFrom = skipLeading(content, equals + 1, to);
				if (name.equals("active")) {
					if (active != null) {
						throw invalid(i, "names the active key a second time");
					}
					active = keyId(i, text(content, valueFrom, to));
				}
				else if (name.startsWith("key.")) {
					if (keys.put(keyId(i, name.substring("key.".length())), key(i, content, valueFrom, to)) != null) {
						throw invalid(i, "repeats a key id");
					}
				}
				else {
					throw invalid(i, "is neither 'active' nor 'key.<id>'");
				}
			}
			if (active == null || !keys.containsKey(active)) {
				throw new MfaUnavailableException("The MFA keyring must name an active key that it contains");
			}
			return new MfaKeyring(active, keys);
		}
		finally {
			Arrays.fill(content, (byte) 0);
		}
	}

	private static int skipLeading(byte[] content, int from, int to) {
		while (from < to && Character.isWhitespace(content[from])) {
			from++;
		}
		return from;
	}

	private static int skipTrailing(byte[] content, int from, int to) {
		while (to > from && Character.isWhitespace(content[to - 1])) {
			to--;
		}
		return to;
	}

	private static String text(byte[] content, int from, int to) {
		return new String(content, from, to - from, StandardCharsets.UTF_8);
	}

	private static String keyId(int line, String id) {
		if (!KEY_ID.matcher(id).matches()) {
			throw invalid(line, "has a key id that is not 1-64 of A-Z a-z 0-9 . _ -");
		}
		return id;
	}

	private static SecretKey key(int line, byte[] content, int from, int to) {
		byte[] encoded = Arrays.copyOfRange(content, from, to);
		byte[] bytes;
		try {
			bytes = Base64.getDecoder().decode(encoded);
		}
		catch (IllegalArgumentException ex) {
			// Not chained: the decoder's message quotes a character of the key.
			throw invalid(line, "has a key that is not Base64");
		}
		finally {
			Arrays.fill(encoded, (byte) 0);
		}
		try {
			if (bytes.length != KEY_BYTES) {
				throw invalid(line, "has a key that is not exactly " + KEY_BYTES + " bytes");
			}
			// The key object keeps its own copy, which cannot be erased.
			return new SecretKeySpec(bytes, "AES");
		}
		finally {
			Arrays.fill(bytes, (byte) 0);
		}
	}

	private static MfaUnavailableException invalid(int index, String problem) {
		return new MfaUnavailableException("MFA keyring line " + (index + 1) + " " + problem);
	}

	String activeKeyId() {
		return activeKeyId;
	}

	/** The key with this id; a factor naming a key that is not here cannot be used. */
	SecretKey key(String keyId) {
		@Nullable SecretKey key = keys.get(keyId);
		if (key == null) {
			throw new MfaUnavailableException("The MFA keyring has no key '" + keyId + "'");
		}
		return key;
	}

	@Override
	public String toString() {
		return "MfaKeyring[activeKeyId=" + activeKeyId + ", keyIds=" + keys.keySet() + "]";
	}

}
