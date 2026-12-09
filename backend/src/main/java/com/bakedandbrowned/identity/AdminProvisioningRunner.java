package com.bakedandbrowned.identity;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.context.ApplicationContext;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.PropertySource;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.stereotype.Component;

import com.bakedandbrowned.common.value.PhoneNumber;
import com.bakedandbrowned.identity.mfa.AdminTotpEnrollment;
import com.bakedandbrowned.identity.mfa.MfaHost;
import com.bakedandbrowned.identity.mfa.PrivateSecretFile;
import com.bakedandbrowned.identity.service.AdminProvisioningService;

/**
 * Operator-run one-off command that creates an ADMIN, changes whether an account is enabled or
 * enrolls an ADMIN's TOTP factor, active only under the {@code provision-admin}
 * profile. That profile starts no web server and no scheduled jobs, and the notification and
 * outbox delivery beans are left out (ADR-0024). The command refuses to run if a web server was
 * started anyway, so the profile can never serve traffic without notification delivery.
 * <ul>
 * <li>{@code ADMIN_PROVISION_MODE=first} (the default): the first ADMIN, from {@code ADMIN_FULL_NAME},
 * {@code ADMIN_PHONE}, optional {@code ADMIN_EMAIL} and {@code ADMIN_PASSWORD}.</li>
 * <li>{@code ADMIN_PROVISION_MODE=additional}: the same for the new ADMIN, plus
 * {@code PROVISIONER_IDENTIFIER} and {@code PROVISIONER_PASSWORD} of an existing enabled ADMIN who
 * authorizes it.</li>
 * <li>{@code ADMIN_PROVISION_MODE=disable} or {@code enable} (ADR-0029): the account named by
 * {@code ACCOUNT_IDENTIFIER} (phone in +880 form, or email), with {@code ACCOUNT_CHANGE_REASON}
 * (3–500 characters), authorized by {@code PROVISIONER_IDENTIFIER} and
 * {@code PROVISIONER_PASSWORD}. Either revokes all the account's sessions.</li>
 * <li>{@code ADMIN_PROVISION_MODE=mfa-enroll-begin}, {@code mfa-enroll-confirm} or
 * {@code mfa-enroll-cancel} (ADR-0037): the ADMIN named by {@code ACCOUNT_IDENTIFIER}, with their
 * {@code ACCOUNT_PASSWORD}. Begin writes the new secret to {@code MFA_SECRET_OUTPUT_FILE}; confirm
 * takes the authenticator's {@code TOTP_CODE}. Sign-in does not ask for a code yet. These three
 * modes run only on Linux and are refused elsewhere before any password or code is read.</li>
 * </ul>
 * Passwords and codes are read <b>only</b> from a secret file named by the variable plus
 * {@code _FILE} (preferred, for example a mounted container secret) or from the process
 * environment. One found in any other configuration source (command-line arguments, {@code -D}
 * system properties, {@code spring.application.json}, configuration files) is refused, because
 * process listings, shell history or the repository would show it. They are never logged or put in
 * exception messages. Any refusal fails startup, so the process exits non-zero. See README,
 * "Provisioning admins".
 */
@Component
@Profile("provision-admin")
class AdminProvisioningRunner implements ApplicationRunner {

	static final List<String> SECRETS = List.of("ADMIN_PASSWORD", "PROVISIONER_PASSWORD", "ACCOUNT_PASSWORD",
			"TOTP_CODE");

	/** Spring Boot's attached view over all property sources (ConfigurationPropertySources). */
	private static final String ATTACHED_VIEW = "configurationProperties";

	private static final Logger log = LoggerFactory.getLogger(AdminProvisioningRunner.class);

	private final AdminProvisioningService provisioning;

	private final ConfigurableEnvironment environment;

	private final ApplicationContext context;

	private final AdminTotpEnrollment enrollment;

	AdminProvisioningRunner(AdminProvisioningService provisioning, AdminTotpEnrollment enrollment,
			ConfigurableEnvironment environment, ApplicationContext context) {
		this.provisioning = provisioning;
		this.enrollment = enrollment;
		this.environment = environment;
		this.context = context;
	}

	@Override
	public void run(ApplicationArguments args) {
		if (context instanceof WebServerApplicationContext) {
			throw new IllegalStateException("provision-admin must not run with a web server; it leaves out notification"
					+ " delivery. Do not override spring.main.web-application-type for this command.");
		}
		refuseSecretsOutsideTheProcessEnvironment();
		String mode = environment.getProperty("ADMIN_PROVISION_MODE", "first").strip().toLowerCase(Locale.ROOT);
		if (mode.startsWith("mfa-")) {
			MfaHost.requireSupportedPlatform();
		}
		switch (mode) {
			case "first" -> {
				UUID id = provisioning.provisionFirstAdmin(required("ADMIN_FULL_NAME"),
						PhoneNumber.of(required("ADMIN_PHONE")), environment.getProperty("ADMIN_EMAIL"),
						secret("ADMIN_PASSWORD"));
				log.info("Provisioned the first ADMIN account {}", id);
			}
			case "additional" -> {
				UUID id = provisioning.provisionAdditionalAdmin(required("PROVISIONER_IDENTIFIER"),
						secret("PROVISIONER_PASSWORD"), required("ADMIN_FULL_NAME"),
						PhoneNumber.of(required("ADMIN_PHONE")), environment.getProperty("ADMIN_EMAIL"),
						secret("ADMIN_PASSWORD"));
				log.info("Provisioned an additional ADMIN account {}", id);
			}
			case "disable" -> {
				AdminProvisioningService.StatusChange change = provisioning.disableAccount(
						required("PROVISIONER_IDENTIFIER"), secret("PROVISIONER_PASSWORD"), required("ACCOUNT_IDENTIFIER"),
						required("ACCOUNT_CHANGE_REASON"));
				log.info("Disabled account {} and revoked {} of its sessions", change.accountId(),
						change.sessionsRevoked());
			}
			case "enable" -> {
				AdminProvisioningService.StatusChange change = provisioning.enableAccount(
						required("PROVISIONER_IDENTIFIER"), secret("PROVISIONER_PASSWORD"), required("ACCOUNT_IDENTIFIER"),
						required("ACCOUNT_CHANGE_REASON"));
				log.info("Enabled account {}; it must sign in again ({} sessions revoked)", change.accountId(),
						change.sessionsRevoked());
			}
			case "mfa-enroll-begin" -> {
				AdminTotpEnrollment.Started started = enrollment.begin(required("ACCOUNT_IDENTIFIER"),
						secret("ACCOUNT_PASSWORD"), new PrivateSecretFile(path("MFA_SECRET_OUTPUT_FILE")));
				log.info("Began TOTP enrollment of ADMIN account {}. The secret is in the requested file: confirm before "
						+ "{}, then delete the file", started.userId(), started.expiresAt());
			}
			case "mfa-enroll-confirm" -> {
				UUID id = enrollment.confirm(required("ACCOUNT_IDENTIFIER"), secret("ACCOUNT_PASSWORD"),
						secret("TOTP_CODE"));
				log.info("Activated the TOTP factor of ADMIN account {}; delete the enrollment secret file", id);
			}
			case "mfa-enroll-cancel" -> {
				UUID id = enrollment.cancel(required("ACCOUNT_IDENTIFIER"), secret("ACCOUNT_PASSWORD"));
				log.info("Cancelled the pending TOTP enrollment of account {}", id);
			}
			default -> throw new IllegalStateException("ADMIN_PROVISION_MODE must be 'first', 'additional', 'disable', "
					+ "'enable', 'mfa-enroll-begin', 'mfa-enroll-confirm' or 'mfa-enroll-cancel'");
		}
	}

	private Path path(String name) {
		try {
			return Path.of(required(name).strip());
		}
		catch (InvalidPathException ex) {
			throw new IllegalStateException(name + " is not a valid path");
		}
	}

	/** Names the source, never the value. */
	private void refuseSecretsOutsideTheProcessEnvironment() {
		for (PropertySource<?> source : environment.getPropertySources()) {
			String sourceName = source.getName();
			if (sourceName.equals(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME)
					|| sourceName.equals(ATTACHED_VIEW)) {
				continue; // the process environment itself, or the view that merely wraps all sources
			}
			for (String secret : SECRETS) {
				if (source.containsProperty(secret)) {
					throw new IllegalStateException(secret + " must not be set in " + describe(sourceName)
							+ "; provide it as " + secret + "_FILE (a secret file) or in the process environment");
				}
			}
		}
	}

	private static String describe(String sourceName) {
		return switch (sourceName) {
			case "commandLineArgs" -> "a command-line argument";
			case StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME -> "a JVM system property (-D)";
			default -> "the configuration source '" + sourceName + "'";
		};
	}

	/**
	 * A password from the file named by {@code NAME_FILE} (one trailing line break removed) or from
	 * the process environment variable {@code NAME}, never both.
	 */
	private String secret(String name) {
		String file = environment.getProperty(name + "_FILE");
		@Nullable Object direct = processEnvironment().getProperty(name);
		if (file != null && !file.isBlank()) {
			if (direct != null && !direct.toString().isEmpty()) {
				throw new IllegalStateException("Set either " + name + " or " + name + "_FILE, not both");
			}
			try {
				String value = Files.readString(Path.of(file.strip()), StandardCharsets.UTF_8);
				value = value.endsWith("\r\n") ? value.substring(0, value.length() - 2)
						: value.endsWith("\n") ? value.substring(0, value.length() - 1) : value;
				if (value.isEmpty()) {
					throw new IllegalStateException(name + "_FILE names an empty file");
				}
				return value;
			}
			catch (IOException ex) {
				throw new IllegalStateException(name + "_FILE could not be read (" + ex.getClass().getSimpleName() + ")");
			}
		}
		if (direct == null || direct.toString().isBlank()) {
			throw new IllegalStateException(name + "_FILE or " + name + " must be set in the environment");
		}
		return direct.toString();
	}

	private PropertySource<?> processEnvironment() {
		PropertySource<?> source = environment.getPropertySources()
			.get(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
		if (source == null) {
			throw new IllegalStateException("The process environment is not available");
		}
		return source;
	}

	private String required(String name) {
		String value = environment.getProperty(name);
		if (value == null || value.isBlank()) {
			throw new IllegalStateException(name + " must be set in the environment");
		}
		return value;
	}

}
