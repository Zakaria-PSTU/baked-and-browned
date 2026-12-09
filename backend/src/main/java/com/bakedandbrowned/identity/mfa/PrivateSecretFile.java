package com.bakedandbrowned.identity.mfa;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Set;

/**
 * Delivers a secret to a new file that only the operator's account can read, on Linux only (see
 * {@link MfaHost}). The file must not exist yet and its directory must already be private: given by
 * an absolute path with no link in it, on a supported file system, outside any Git working tree,
 * reachable by its owner alone, owned by the account running the command and below directories
 * nobody else can swap. If any of that cannot be established, nothing is written (ADR-0037, D3).
 */
public final class PrivateSecretFile implements SecretDelivery {

	private final Path target;

	private final MfaHost host;

	public PrivateSecretFile(Path target) {
		this(target, MfaHost.CURRENT);
	}

	PrivateSecretFile(Path target, MfaHost host) {
		this.target = target;
		this.host = host;
	}

	@Override
	public Reservation reserve() throws IOException {
		host.requireLinux();
		Path name = target.getFileName();
		Path parent = target.getParent();
		if (!target.isAbsolute() || name == null || parent == null) {
			throw new IOException("the secret file must be given as an absolute path");
		}
		FileProtection.requireDirectPath(parent);
		host.requireSupportedFileSystem(parent);
		Path file = parent.resolve(name);
		FileProtection.requireOutsideRepository(file);
		FileProtection.requirePrivateDirectory(parent);
		// Creation is exclusive: an existing file or link of that name is never opened.
		FileChannel channel = FileChannel.open(file,
				Set.of(StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE),
				PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
		Reserved reserved = new Reserved(file, channel);
		try {
			FileProtection.requireOwnerOnly(file);
			// Checked again now that the file exists, in case the path was changed in between.
			FileProtection.requireDirectPath(file);
			host.requireSupportedFileSystem(file);
			FileProtection.requirePrivateDirectory(parent);
			FileProtection.requireOwnedBy(file, FileProtection.currentAccount());
		}
		catch (IOException | RuntimeException ex) {
			if (!reserved.discard()) {
				throw new IOException(ex.getMessage() + "; the empty file " + file + " could not be removed", ex);
			}
			throw ex;
		}
		return reserved;
	}

	private static final class Reserved implements Reservation {

		private final Path file;

		private final FileChannel channel;

		private Reserved(Path file, FileChannel channel) {
			this.file = file;
			this.channel = channel;
		}

		@Override
		public String location() {
			return file.toString();
		}

		@Override
		public void deliver(byte[] content) throws IOException {
			try (FileChannel open = channel) {
				ByteBuffer buffer = ByteBuffer.wrap(content);
				while (buffer.hasRemaining()) {
					open.write(buffer);
				}
				open.force(true);
			}
		}

		@Override
		public boolean discard() {
			boolean closed = true;
			try {
				channel.close();
			}
			catch (IOException ex) {
				closed = false;
			}
			try {
				Files.deleteIfExists(file);
				return true;
			}
			catch (IOException ex) {
				// Only a file known to be gone counts: "cannot tell" is not removed.
				return closed && Files.notExists(file, LinkOption.NOFOLLOW_LINKS);
			}
		}

	}

}
