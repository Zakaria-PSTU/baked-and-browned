package com.bakedandbrowned.identity.mfa;

import java.nio.file.InvalidPathException;
import java.nio.file.Path;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Loads the keyring named by {@code app.security.mfa.keyring-file}
 * ({@code APP_SECURITY_MFA_KEYRING_FILE}) when an operation needs it. Nothing is read at startup,
 * so the web application starts without one and refuses an MFA code (503) until one is configured. There is no built-in key and
 * no fallback to the JWT key.
 */
@Component
public class MfaKeyringSource {

	private final String file;

	public MfaKeyringSource(@Value("${app.security.mfa.keyring-file:}") String file) {
		this.file = file.strip();
	}

	MfaKeyring load() {
		if (file.isEmpty()) {
			throw new MfaUnavailableException(
					"No MFA keyring is configured: set APP_SECURITY_MFA_KEYRING_FILE (app.security.mfa.keyring-file)");
		}
		try {
			return MfaKeyring.load(Path.of(file));
		}
		catch (InvalidPathException ex) {
			throw new MfaUnavailableException("app.security.mfa.keyring-file is not a valid path", ex);
		}
	}

}
