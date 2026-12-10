package com.bakedandbrowned.identity.mfa;

import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.List;

import org.jspecify.annotations.Nullable;

/**
 * What production, and the privileged operator commands, require of the MFA keyring before the
 * database is touched (ADR-0037, D8): a supported platform, a configured path, the permissions and
 * the format. It loads and parses the keyring exactly as the first sign-in would, then discards it,
 * so a keyring that passes here is one that will load. There is no switch to skip it.
 * <p>
 * Messages name the setting and the rule, never the value of the setting, the path of an unreadable
 * file or any key material. Whether the stored factors open under the keyring needs the database
 * and is {@link MfaFactorKeyCheck}'s job, which runs after it.
 */
public final class MfaReadiness {

	static final String SETTING = "app.security.mfa.keyring-file (APP_SECURITY_MFA_KEYRING_FILE)";

	private MfaReadiness() {
	}

	/** The problems with the keyring setting, for the production readiness check; empty when ready. */
	public static List<String> keyringProblems(@Nullable String file) {
		return keyringProblems(file, MfaHost.CURRENT);
	}

	static List<String> keyringProblems(@Nullable String file, MfaHost host) {
		if (file == null || file.isBlank()) {
			return List.of(SETTING + " must name the MFA keyring file, an owner-only file outside the repository "
					+ "from the secret store (ADR-0037)");
		}
		try {
			MfaKeyring.load(Path.of(file.strip()), host);
			return List.of();
		}
		catch (InvalidPathException ex) {
			return List.of(SETTING + " is not a valid path");
		}
		catch (MfaUnavailableException ex) {
			// Its message names the rule (platform, file system, owner, mode, format line), never the content.
			return List.of(SETTING + " cannot be used: " + ex.getMessage());
		}
	}

	/** For a privileged operator command: the same rules, as an exception that stops the command. */
	public static void requireKeyring(@Nullable String file) {
		requireKeyring(file, MfaHost.CURRENT);
	}

	static void requireKeyring(@Nullable String file, MfaHost host) {
		List<String> problems = keyringProblems(file, host);
		if (!problems.isEmpty()) {
			throw new MfaUnavailableException("This operator command needs a usable MFA keyring: " + problems.get(0));
		}
	}

}
