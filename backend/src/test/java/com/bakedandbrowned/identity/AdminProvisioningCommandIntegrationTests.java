package com.bakedandbrowned.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.NoSuchBeanDefinitionException;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.jdbc.autoconfigure.JdbcConnectionDetails;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Import;
import org.springframework.context.support.GenericApplicationContext;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;
import org.springframework.scheduling.annotation.ScheduledAnnotationBeanPostProcessor;

import com.bakedandbrowned.BakedAndBrownedApplication;
import com.bakedandbrowned.common.outbox.OutboxDispatcher;
import com.bakedandbrowned.identity.mfa.MfaTestFiles;
import com.bakedandbrowned.identity.mfa.MfaUnavailableException;
import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig;
import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig.OperatorFactors;
import com.bakedandbrowned.identity.service.AdminProvisioningService;
import com.bakedandbrowned.identity.service.AdminProvisioningService.ProvisioningRefused;
import com.bakedandbrowned.notification.service.OrderNotificationDelivery;
import com.bakedandbrowned.notification.sms.FakeSmsSender;
import com.bakedandbrowned.notification.sms.SmsSender;

/**
 * Runs the real {@code provision-admin} command, as an operator would, against the isolated test
 * database with production-like configuration: only that profile (no {@code test} or {@code dev}),
 * no SMS provider, no fake SMS sender. Variables are supplied as the process-environment property
 * source, which is where production supplies them. The only non-production setting is the
 * ephemeral JWT key.
 */
@Import(OperatorMfaTestConfig.class)
@ExtendWith(OutputCaptureExtension.class)
class AdminProvisioningCommandIntegrationTests extends IdentityIntegrationTest {

	private static final String FIRST_PHONE = "+8801711000201";

	private static final String FIRST_PASSWORD = "first-admin-password-1";

	private static final String SECOND_PASSWORD = "second-admin-password-2";

	private static final String SECOND_PHONE = "+8801711000202";

	@Autowired
	private org.springframework.security.crypto.password.PasswordEncoder passwordEncoder;

	@Autowired
	private JdbcConnectionDetails database;

	@Autowired
	private OperatorFactors factors;

	@TempDir
	Path secrets;

	private int files;

	@Test
	void theFirstModeRunsWithoutSmsWebServerSchedulingOrNotificationDelivery(CapturedOutput output) {
		try (ConfigurableApplicationContext first = command(firstAdminVariables())) {
			assertCommandModeOnly(first);
		}

		assertThat(jdbc.queryForList("SELECT actor_type::text FROM audit_events WHERE action = ?", String.class,
				AdminProvisioningService.PROVISIONED))
			.containsExactly("SYSTEM");
		assertThat(output.getAll()).contains("Provisioned the first ADMIN account").doesNotContain(FIRST_PASSWORD);
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void additionalModeNeedsTheProvisionersPasswordAndAFreshCodeFromAProtectedFile(CapturedOutput output)
			throws Exception {
		UUID first = firstAdminEnrolled();
		Path adminSecret = Files.writeString(secrets.resolve("admin"), SECOND_PASSWORD + "\n");

		try (ConfigurableApplicationContext additional = privileged(first, Map.of("ADMIN_PROVISION_MODE", "additional",
				"ADMIN_FULL_NAME", "Second Admin", "ADMIN_PHONE", "+8801711000202", "ADMIN_PASSWORD_FILE",
				adminSecret.toString()))) {
			assertCommandModeOnly(additional);
		}

		assertThat(jdbc.queryForList("SELECT phone FROM users WHERE role = 'ADMIN' ORDER BY created_at", String.class))
			.containsExactly(FIRST_PHONE, "+8801711000202");
		// The second record is the authorizer's, authenticated by password and code.
		assertThat(jdbc.queryForList("SELECT actor_type::text FROM audit_events WHERE action = ? ORDER BY created_at",
				String.class, AdminProvisioningService.PROVISIONED))
			.containsExactly("SYSTEM", "ADMIN");
		assertThat(loginWithoutSession("+8801711000202", SECOND_PASSWORD, 403).get("code").asString())
			.isEqualTo("MFA_ENROLLMENT_REQUIRED");
		assertThat(output.getAll()).contains("Provisioned an additional ADMIN account")
			.doesNotContain(FIRST_PASSWORD, SECOND_PASSWORD);
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void theDisableAndEnableModesRunAsCommands(CapturedOutput output) throws Exception {
		UUID first = firstAdminEnrolled();
		String phone = register(phone(), null);
		Session session = login(phone, PASSWORD);

		try (ConfigurableApplicationContext disable = privileged(first, Map.of("ADMIN_PROVISION_MODE", "disable",
				"ACCOUNT_IDENTIFIER", phone, "ACCOUNT_CHANGE_REASON", "Phone reported stolen"))) {
			assertCommandModeOnly(disable);
		}
		assertThat(jdbc.queryForObject("SELECT enabled FROM users WHERE phone = ?", Boolean.class, phone)).isFalse();
		mockMvc.perform(refreshRequest(session))
			.andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isUnauthorized());

		privileged(first, Map.of("ADMIN_PROVISION_MODE", "enable", "ACCOUNT_IDENTIFIER", phone,
				"ACCOUNT_CHANGE_REASON", "Phone recovered")).close();
		assertThat(jdbc.queryForObject("SELECT enabled FROM users WHERE phone = ?", Boolean.class, phone)).isTrue();
		// A reason is required, and is checked before the code is read, so it costs no code.
		assertThatThrownBy(() -> privileged(first, Map.of("ADMIN_PROVISION_MODE", "disable", "ACCOUNT_IDENTIFIER", phone)))
			.isInstanceOf(IllegalStateException.class)
			.hasMessageContaining("ACCOUNT_CHANGE_REASON must be set");

		assertThat(output.getAll()).contains("Disabled account", "and revoked 1 of its sessions", "Enabled account")
			.doesNotContain(FIRST_PASSWORD, phone);
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void theResetModeRemovesTheTargetsFactorForADistinctAuthorizer(CapturedOutput output) throws Exception {
		UUID authorizer = firstAdminEnrolled();
		UUID target = secondAdminEnrolled();
		Session session = adminSession(target);

		privileged(authorizer, Map.of("ADMIN_PROVISION_MODE", "mfa-reset", "ACCOUNT_IDENTIFIER", SECOND_PHONE,
				"MFA_RESET_KIND", "lost-device", "ACCOUNT_CHANGE_REASON", "Phone lost on a bus",
				"TARGET_IDENTITY_VERIFICATION", "Called back on the staff-file number")).close();

		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors WHERE user_id = ?", Integer.class,
				target)).isZero();
		assertThat(jdbc.queryForObject("SELECT security_generation FROM users WHERE id = ?", Integer.class, target))
			.isEqualTo(1);
		mockMvc.perform(refreshRequest(session))
			.andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isUnauthorized());
		assertThat(loginWithoutSession(SECOND_PHONE, SECOND_PASSWORD, 403).get("code").asString())
			.isEqualTo("MFA_ENROLLMENT_REQUIRED");
		assertThat(output.getAll()).contains("Reset the MFA factor of ADMIN account")
			.doesNotContain(FIRST_PASSWORD, SECOND_PASSWORD, SECOND_PHONE);

		// Not even a second one by the same person against themselves, or with a bad kind.
		assertThatThrownBy(() -> privileged(authorizer, Map.of("ADMIN_PROVISION_MODE", "mfa-reset",
				"ACCOUNT_IDENTIFIER", FIRST_PHONE, "MFA_RESET_KIND", "lost-device", "ACCOUNT_CHANGE_REASON",
				"Phone lost on a bus", "TARGET_IDENTITY_VERIFICATION", "Called back on the staff-file number")))
			.isInstanceOf(ProvisioningRefused.class)
			.extracting(ex -> ((ProvisioningRefused) ex).code())
			.isEqualTo(AdminProvisioningService.SELF_RESET);
		assertThatThrownBy(() -> privileged(authorizer, Map.of("ADMIN_PROVISION_MODE", "mfa-reset",
				"ACCOUNT_IDENTIFIER", SECOND_PHONE, "MFA_RESET_KIND", "whenever", "ACCOUNT_CHANGE_REASON", "Because",
				"TARGET_IDENTITY_VERIFICATION", "Called back on the staff-file number")))
			.isInstanceOf(IllegalStateException.class)
			.hasMessage("MFA_RESET_KIND must be 'lost-device' or 'suspected-compromise'");
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void aContainedAdminIsRecoveredByTheCommandWithAReplacementPasswordFromAFile(CapturedOutput output) throws Exception {
		UUID authorizer = firstAdminEnrolled();
		secondAdminEnrolled();
		String replacement = "a-replacement-password-9";
		Path replacementFile = Files.writeString(secrets.resolve("replacement"), replacement + "\n");
		Map<String, String> recover = Map.of("ADMIN_PROVISION_MODE", "mfa-recover-compromised", "ACCOUNT_IDENTIFIER",
				SECOND_PHONE, "ACCOUNT_CHANGE_REASON", "Owner approved after a new device", "TARGET_IDENTITY_VERIFICATION",
				"Called back on the staff-file number; ID card checked in person", "REPLACEMENT_PASSWORD_FILE",
				replacementFile.toString());

		// Not contained yet: an enabled account is not a recovery target, and the refusal changes nothing.
		assertThatThrownBy(() -> privileged(authorizer, recover)).isInstanceOf(ProvisioningRefused.class)
			.extracting(ex -> ((ProvisioningRefused) ex).code())
			.isEqualTo(AdminProvisioningService.TARGET_NOT_DISABLED);
		privileged(authorizer, Map.of("ADMIN_PROVISION_MODE", "mfa-reset", "ACCOUNT_IDENTIFIER", SECOND_PHONE,
				"MFA_RESET_KIND", "suspected-compromise", "ACCOUNT_CHANGE_REASON", "Phone and notes stolen",
				"TARGET_IDENTITY_VERIFICATION", "Called back on the staff-file number")).close();
		assertThat(jdbc.queryForObject("SELECT enabled FROM users WHERE phone = ?", Boolean.class, SECOND_PHONE)).isFalse();

		privileged(authorizer, recover).close();

		assertThat(jdbc.queryForObject("SELECT enabled FROM users WHERE phone = ?", Boolean.class, SECOND_PHONE)).isTrue();
		loginWithoutSession(SECOND_PHONE, SECOND_PASSWORD, 401);
		assertThat(loginWithoutSession(SECOND_PHONE, replacement, 403).get("code").asString())
			.isEqualTo("MFA_ENROLLMENT_REQUIRED");
		assertThat(output.getAll()).contains("Recovered ADMIN account").doesNotContain(replacement, SECOND_PASSWORD,
				FIRST_PASSWORD, SECOND_PHONE);

		// The replacement password is a secret like the others: never an argument or a -D property.
		Map<String, String> noPassword = new HashMap<>(recover);
		noPassword.remove("REPLACEMENT_PASSWORD_FILE");
		assertThatThrownBy(() -> run(noPassword, Map.of("REPLACEMENT_PASSWORD", replacement)))
			.isInstanceOf(IllegalStateException.class)
			.hasMessageStartingWith("REPLACEMENT_PASSWORD must not be set in a JVM system property (-D)");
		assertThatThrownBy(() -> run(noPassword, Map.of(), "--REPLACEMENT_PASSWORD=" + replacement))
			.isInstanceOf(IllegalStateException.class)
			.hasMessageStartingWith("REPLACEMENT_PASSWORD must not be set in a command-line argument");
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void wrongAndReplayedCodesFailTheCommandAndTheirCountSurvivesAcrossInvocations(CapturedOutput output)
			throws Exception {
		UUID first = firstAdminEnrolled();
		String phone = register(phone(), null);
		String wrong = factors.wrongCode(first);

		for (int attempt = 1; attempt <= 2; attempt++) {
			assertThatThrownBy(() -> run(Map.of("ADMIN_PROVISION_MODE", "disable", "PROVISIONER_IDENTIFIER", FIRST_PHONE,
					"PROVISIONER_PASSWORD", FIRST_PASSWORD, "PROVISIONER_TOTP_CODE_FILE", otpFile(wrong).toString(),
					"ACCOUNT_IDENTIFIER", phone, "ACCOUNT_CHANGE_REASON", "Phone reported stolen")))
				.isInstanceOf(ProvisioningRefused.class)
				.extracting(ex -> ((ProvisioningRefused) ex).code())
				.isEqualTo(AdminProvisioningService.PROVISIONER_CODE_INVALID);
			// Each invocation is its own process: the count is in the database, not in memory.
			assertThat(jdbc.queryForObject("SELECT consecutive_failures FROM admin_mfa_attempt_state WHERE user_id = ?",
					Integer.class, first)).isEqualTo(attempt);
		}
		assertThat(jdbc.queryForObject("SELECT enabled FROM users WHERE phone = ?", Boolean.class, phone)).isTrue();

		String good = factors.currentCode(first);
		Path goodFile = otpFile(good);
		Map<String, String> disable = Map.of("ADMIN_PROVISION_MODE", "disable", "PROVISIONER_IDENTIFIER", FIRST_PHONE,
				"PROVISIONER_PASSWORD", FIRST_PASSWORD, "PROVISIONER_TOTP_CODE_FILE", goodFile.toString(),
				"ACCOUNT_IDENTIFIER", phone, "ACCOUNT_CHANGE_REASON", "Phone reported stolen");
		run(disable);
		// The very same code again, from another invocation, is a replay.
		assertThatThrownBy(() -> run(Map.of("ADMIN_PROVISION_MODE", "enable", "PROVISIONER_IDENTIFIER", FIRST_PHONE,
				"PROVISIONER_PASSWORD", FIRST_PASSWORD, "PROVISIONER_TOTP_CODE_FILE", goodFile.toString(),
				"ACCOUNT_IDENTIFIER", phone, "ACCOUNT_CHANGE_REASON", "Phone recovered")))
			.isInstanceOf(ProvisioningRefused.class)
			.extracting(ex -> ((ProvisioningRefused) ex).code())
			.isEqualTo(AdminProvisioningService.PROVISIONER_CODE_REPLAYED);
		assertThat(jdbc.queryForObject("SELECT enabled FROM users WHERE phone = ?", Boolean.class, phone)).isFalse();
		assertThat(output.getAll()).doesNotContain(wrong, good, FIRST_PASSWORD);
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void refusalsFailTheCommandWithoutRevealingAccountsOrCredentials(CapturedOutput output) throws Exception {
		firstAdminEnrolled();

		Throwable wrongPassword = refusal(FIRST_PHONE, "not-the-password-1");
		Throwable unknownAccount = refusal("+8801799999999", "not-the-password-1");
		// The same error for an unknown account and a wrong password: existence is not revealed.
		assertThat(wrongPassword).isInstanceOf(ProvisioningRefused.class);
		assertThat(unknownAccount).isInstanceOf(ProvisioningRefused.class).hasMessage(wrongPassword.getMessage());
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class)).isEqualTo(1);
		assertThat(jdbc.queryForList("SELECT reason FROM audit_events WHERE action = ? ORDER BY created_at",
				String.class, AdminProvisioningService.REFUSED))
			.containsExactly(AdminProvisioningService.PROVISIONER_BAD_PASSWORD,
					AdminProvisioningService.PROVISIONER_NOT_FOUND);
		// Neither password was a reason to look at the code.
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_mfa_attempt_state", Integer.class)).isZero();
		assertThat(output.getAll()).doesNotContain("not-the-password-1", SECOND_PASSWORD, FIRST_PASSWORD);
	}

	@Test
	void anUnknownModeIsRefusedAndNamesTheValidOnes() {
		command(firstAdminVariables()).close();

		assertThatThrownBy(() -> command(Map.of("ADMIN_PROVISION_MODE", "promote", "ADMIN_FULL_NAME", "Second Admin",
				"ADMIN_PHONE", "+8801711000202", "ADMIN_PASSWORD", SECOND_PASSWORD)))
			.isInstanceOf(IllegalStateException.class)
			.hasMessage("ADMIN_PROVISION_MODE must be 'first', 'additional', 'disable', 'enable', 'mfa-reset', "
					+ "'mfa-recover-compromised', 'mfa-rewrap', 'mfa-enroll-begin', 'mfa-enroll-confirm' or 'mfa-enroll-cancel'");
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class)).isEqualTo(1);
	}

	@Test
	@DisabledOnOs(OS.LINUX)
	void everyPrivilegedModeIsRefusedOffLinuxBeforeTheDatabaseOrAnySecret() {
		command(firstAdminVariables()).close();
		String unreachable = "jdbc:postgresql://127.0.0.1:1/none";

		for (String mode : List.of("additional", "disable", "enable", "mfa-reset", "mfa-recover-compromised",
				"mfa-rewrap")) {
			// A database that cannot be reached, and secret files that do not exist: neither is touched.
			assertThatThrownBy(() -> command(Map.of("ADMIN_PROVISION_MODE", mode, "spring.datasource.url", unreachable,
					"PROVISIONER_IDENTIFIER", FIRST_PHONE, "PROVISIONER_PASSWORD_FILE",
					secrets.resolve("absent-password").toString(), "PROVISIONER_TOTP_CODE_FILE",
					secrets.resolve("absent-code").toString(), "APP_SECURITY_MFA_KEYRING_FILE",
					secrets.resolve("absent-keyring").toString())))
				.as(mode)
				.isInstanceOf(MfaUnavailableException.class)
				.hasMessageContaining("only on Linux");
		}
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users", Integer.class)).isEqualTo(1);
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void aPrivilegedModeWithoutAUsableKeyringFailsBeforeTheDatabase() {
		String unreachable = "jdbc:postgresql://127.0.0.1:1/none";

		for (String mode : List.of("additional", "disable", "enable", "mfa-reset", "mfa-recover-compromised",
				"mfa-rewrap")) {
			assertThatThrownBy(() -> command(Map.of("ADMIN_PROVISION_MODE", mode, "spring.datasource.url", unreachable)))
				.as(mode)
				.isInstanceOf(MfaUnavailableException.class)
				.hasMessageContaining("app.security.mfa.keyring-file");
		}
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void theOneTimeCodeIsAcceptedFromAProtectedFileOnly(CapturedOutput output) throws Exception {
		UUID first = firstAdminEnrolled();
		Map<String, String> base = Map.of("ADMIN_PROVISION_MODE", "disable", "PROVISIONER_IDENTIFIER", FIRST_PHONE,
				"PROVISIONER_PASSWORD", FIRST_PASSWORD, "ACCOUNT_IDENTIFIER", FIRST_PHONE, "ACCOUNT_CHANGE_REASON",
				"Phone reported stolen", "APP_SECURITY_MFA_KEYRING_FILE", keyringFile().toString());
		Map<String, String> inEnvironment = new HashMap<>(base);
		inEnvironment.put("PROVISIONER_TOTP_CODE", "654321");

		// In the process environment, as an argument, as a -D property, in spring.application.json.
		assertThatThrownBy(() -> run(inEnvironment)).isInstanceOf(IllegalStateException.class)
			.hasMessageStartingWith("PROVISIONER_TOTP_CODE is not accepted from ");
		assertThatThrownBy(() -> run(base, Map.of(), "--PROVISIONER_TOTP_CODE=654321"))
			.isInstanceOf(IllegalStateException.class)
			.hasMessageStartingWith("PROVISIONER_TOTP_CODE is not accepted from ");
		assertThatThrownBy(() -> run(base, Map.of("PROVISIONER_TOTP_CODE", "654321")))
			.isInstanceOf(IllegalStateException.class)
			.hasMessageStartingWith("PROVISIONER_TOTP_CODE is not accepted from ");
		assertThatThrownBy(() -> run(base, Map.of(), "--spring.application.json={\"PROVISIONER_TOTP_CODE\":\"654321\"}"))
			.isInstanceOf(IllegalStateException.class)
			.hasMessageStartingWith("PROVISIONER_TOTP_CODE is not accepted from ");

		// A file that is not protected, one that is not six digits, and one that is absent.
		Path open = Files.writeString(MfaTestFiles.privateDirectory(secrets, "open").resolve("code"), "123456\n");
		Files.setPosixFilePermissions(open, java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--"));
		for (Path bad : List.of(open, otpFile("12345"), otpFile("12345a"), otpFile("1234567"), secrets.resolve("absent"))) {
			Map<String, String> variables = new HashMap<>(base);
			variables.put("PROVISIONER_TOTP_CODE_FILE", bad.toString());
			assertThatThrownBy(() -> run(variables)).isInstanceOf(MfaUnavailableException.class)
				.satisfies(ex -> assertThat(ex.getMessage()).doesNotContain("123456", "12345", "1234567", bad.toString()));
		}

		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_mfa_attempt_state", Integer.class)).isZero();
		assertThat(jdbc.queryForObject("SELECT enabled FROM users WHERE id = ?", Boolean.class, first)).isTrue();
		assertThat(output.getAll()).doesNotContain("654321", FIRST_PASSWORD);
	}

	@Test
	void passwordsOutsideTheProcessEnvironmentAreRefused(CapturedOutput output) {
		Map<String, String> variables = new HashMap<>(firstAdminVariables());
		variables.remove("ADMIN_PASSWORD");

		// --ADMIN_PASSWORD=… (process listing, shell history)
		assertThatThrownBy(() -> command(variables, Map.of(), "--ADMIN_PASSWORD=" + FIRST_PASSWORD))
			.isInstanceOf(IllegalStateException.class)
			.hasMessage("ADMIN_PASSWORD must not be set in a command-line argument; provide it as ADMIN_PASSWORD_FILE"
					+ " (a secret file) or in the process environment");
		// java -DPROVISIONER_PASSWORD=… (process listing)
		assertThatThrownBy(() -> command(variables, Map.of("PROVISIONER_PASSWORD", FIRST_PASSWORD)))
			.isInstanceOf(IllegalStateException.class)
			.hasMessageStartingWith("PROVISIONER_PASSWORD must not be set in a JVM system property (-D)");
		// --spring.application.json={"ADMIN_PASSWORD": …}
		assertThatThrownBy(() -> command(variables, Map.of(),
				"--spring.application.json={\"ADMIN_PASSWORD\":\"" + FIRST_PASSWORD + "\"}"))
			.isInstanceOf(IllegalStateException.class)
			.hasMessageStartingWith("ADMIN_PASSWORD must not be set in the configuration source 'spring.application.json'");

		assertThat(jdbc.queryForObject("SELECT count(*) FROM users", Integer.class)).isZero();
		assertThat(output.getAll()).doesNotContain(FIRST_PASSWORD);
	}

	@Test
	void theCommandRefusesToRunWithAWebServer(CapturedOutput output) {
		Map<String, String> variables = new HashMap<>(firstAdminVariables());
		variables.put("spring.main.web-application-type", "servlet");

		assertThatThrownBy(() -> command(variables)).isInstanceOf(IllegalStateException.class)
			.hasMessageStartingWith("provision-admin must not run with a web server");
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users", Integer.class)).isZero();
		assertThat(output.getAll()).doesNotContain(FIRST_PASSWORD);
	}

	@Test
	void theJwtKeyPolicyIsStillEnforcedInCommandMode() {
		Map<String, String> variables = new HashMap<>(firstAdminVariables());
		variables.put("app.security.jwt.allow-ephemeral-key", "false");

		assertThatThrownBy(() -> command(variables)).rootCause().hasMessageContaining("No JWT signing key");
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users", Integer.class)).isZero();
	}

	@Test
	void normalProductionWebStartupStillRequiresAnSmsSender() {
		assertThatThrownBy(() -> application(Map.of(), WebApplicationType.SERVLET).run())
			.rootCause()
			.isInstanceOf(NoSuchBeanDefinitionException.class)
			.hasMessageContaining(SmsSender.class.getName());
	}

	// ------------------------------------------------------------------ helpers

	private static void assertCommandModeOnly(ConfigurableApplicationContext context) {
		assertThat(context).isNotInstanceOf(WebServerApplicationContext.class);
		assertThat(context.getEnvironment().getActiveProfiles()).containsExactly("provision-admin");
		assertThat(context.getBeanNamesForType(SmsSender.class)).isEmpty();
		assertThat(context.getBeanNamesForType(FakeSmsSender.class)).isEmpty();
		assertThat(context.getBeanNamesForType(OrderNotificationDelivery.class)).isEmpty();
		assertThat(context.getBeanNamesForType(OutboxDispatcher.class)).isEmpty();
		assertThat(context.getBeanNamesForType(ScheduledAnnotationBeanPostProcessor.class))
			.as("no @Scheduled jobs are registered")
			.isEmpty();
	}

	private static Map<String, String> firstAdminVariables() {
		return Map.of("ADMIN_FULL_NAME", "Store Admin", "ADMIN_PHONE", FIRST_PHONE, "ADMIN_PASSWORD", FIRST_PASSWORD);
	}

	/** The first administrator, provisioned by the command as in production, then given a real active factor. */
	@Test
	@EnabledOnOs(OS.LINUX)
	void theRewrapModeMovesEveryFactorToTheNewKeyWithoutChangingItsState(CapturedOutput output) throws Exception {
		UUID first = firstAdminEnrolled();
		UUID second = secondAdminEnrolled();
		List<Map<String, Object>> before = jdbc.queryForList(
				"SELECT user_id, generation, state FROM admin_totp_factors ORDER BY user_id");
		Path rotated = rotatedKeyringFile("t2", true);

		try (ConfigurableApplicationContext rewrap = privileged(first,
				rewrapCommand(rotated, "Scheduled rotation"))) {
			assertCommandModeOnly(rewrap);
		}

		assertThat(jdbc.queryForList("SELECT key_id FROM admin_totp_factors", String.class)).containsOnly("t2");
		assertThat(jdbc.queryForList(
				"SELECT user_id, generation, state FROM admin_totp_factors ORDER BY user_id")).isEqualTo(before);
		assertThat(second).isNotEqualTo(first);
		assertThat(jdbc.queryForList(
				"SELECT actor_type::text FROM audit_events WHERE action IN (?, ?) ORDER BY created_at", String.class,
				AdminProvisioningService.KEY_ROTATION_AUTHORIZED, AdminProvisioningService.KEY_ROTATION_COMPLETED))
			.containsExactly("ADMIN", "ADMIN");
		assertThat(output.getAll()).contains("2 factors moved to the active key")
			.doesNotContain(FIRST_PASSWORD, SECOND_PASSWORD);
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void aRewrapWithAWrongPasswordMovesNothing() throws Exception {
		UUID first = firstAdminEnrolled();
		Map<String, String> command = new HashMap<>(rewrapCommand(rotatedKeyringFile("t2", true), "Scheduled rotation"));
		command.put("PROVISIONER_IDENTIFIER", FIRST_PHONE);
		command.put("PROVISIONER_PASSWORD", "not-the-password-at-all");
		command.put("PROVISIONER_TOTP_CODE_FILE", otpFile(factors.currentCode(first)).toString());

		assertThatThrownBy(() -> run(command).close()).isInstanceOf(Exception.class);

		assertThat(jdbc.queryForList("SELECT key_id FROM admin_totp_factors", String.class)).containsOnly("t");
		assertThat(jdbc.queryForList("SELECT reason FROM audit_events WHERE action = ?", String.class,
				AdminProvisioningService.KEY_ROTATION_REFUSED))
			.containsExactly(AdminProvisioningService.PROVISIONER_BAD_PASSWORD);
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void aRewrapThatMeetsAnUnreadableFactorSaysItDidNotFinishAndCanBeRunAgain() throws Exception {
		UUID first = firstAdminEnrolled();
		UUID second = secondAdminEnrolled();
		jdbc.update("UPDATE admin_totp_factors SET key_id = 'gone' WHERE user_id = ?", second);
		Path rotated = rotatedKeyringFile("t2", true);

		assertThatThrownBy(() -> privileged(first, rewrapCommand(rotated, "Scheduled rotation")).close())
			.hasStackTraceContaining("The key rotation did not finish");

		assertThat(jdbc.queryForList("SELECT reason FROM audit_events WHERE action = ?", String.class,
				AdminProvisioningService.KEY_ROTATION_FAILED))
			.containsExactly(AdminProvisioningService.KEY_ROTATION_FAILED_CODE);
		assertThat(jdbc.queryForList("SELECT 1 FROM audit_events WHERE action = ?",
				AdminProvisioningService.KEY_ROTATION_COMPLETED))
			.isEmpty();

		// Repaired, a second run finishes; the authorizer's own factor may already have moved.
		jdbc.update("UPDATE admin_totp_factors SET key_id = 't' WHERE user_id = ?", second);
		privileged(first, rewrapCommand(rotated, "Scheduled rotation, repeated")).close();
		assertThat(jdbc.queryForList("SELECT key_id FROM admin_totp_factors", String.class)).containsOnly("t2");
	}

	/** Factors may already have moved, so the operator must not be told that nothing changed. */
	@Test
	@EnabledOnOs(OS.LINUX)
	void aRewrapWhoseFailureCannotBeAuditedNeverClaimsThatNothingChanged() throws Exception {
		UUID first = firstAdminEnrolled();
		UUID second = secondAdminEnrolled();
		jdbc.update("UPDATE admin_totp_factors SET key_id = 'gone' WHERE user_id = ?", second);
		Path rotated = rotatedKeyringFile("t2", true);
		jdbc.execute("CREATE FUNCTION qa_rotation_audit_outage() RETURNS trigger LANGUAGE plpgsql AS $$ "
				+ "BEGIN RAISE EXCEPTION 'simulated audit outage'; END $$");
		jdbc.execute("CREATE TRIGGER qa_rotation_audit_outage BEFORE INSERT ON audit_events FOR EACH ROW "
				+ "WHEN (NEW.action = '" + AdminProvisioningService.KEY_ROTATION_FAILED + "') "
				+ "EXECUTE FUNCTION qa_rotation_audit_outage()");
		try {
			assertThatThrownBy(() -> privileged(first, rewrapCommand(rotated, "Scheduled rotation")).close())
				.hasStackTraceContaining("could not be recorded in audit_events")
				.hasStackTraceContaining("keep every key")
				.satisfies(ex -> {
					java.io.StringWriter trace = new java.io.StringWriter();
					ex.printStackTrace(new java.io.PrintWriter(trace));
					org.assertj.core.api.Assertions.assertThat(trace.toString()).doesNotContain("nothing was changed");
				});
		}
		finally {
			jdbc.execute("DROP TRIGGER qa_rotation_audit_outage ON audit_events");
			jdbc.execute("DROP FUNCTION qa_rotation_audit_outage()");
		}
	}

	private Map<String, String> rewrapCommand(Path keyring, String reason) {
		return Map.of("ADMIN_PROVISION_MODE", "mfa-rewrap", "ACCOUNT_CHANGE_REASON", reason,
				"APP_SECURITY_MFA_KEYRING_FILE", keyring.toString());
	}

	/** The test keyring with a new active key, keeping the old one if asked. */
	private Path rotatedKeyringFile(String activeId, boolean keepOld) throws java.io.IOException {
		String old = new String(OperatorMfaTestConfig.keyringBytes(), java.nio.charset.StandardCharsets.UTF_8);
		String oldKey = keepOld ? "\n" + old.substring(old.indexOf("key.t=")).strip() : "";
		Path file = MfaTestFiles.privateDirectory(secrets, "keyring" + files++).resolve("keyring");
		Files.writeString(file, "active=" + activeId + "\nkey." + activeId + "=" + MfaTestFiles.newKey().strip() + oldKey);
		MfaTestFiles.ownerOnly(file);
		return file;
	}

	private UUID firstAdminEnrolled() {
		command(firstAdminVariables()).close();
		UUID id = jdbc.queryForObject("SELECT id FROM users WHERE phone = ?", UUID.class, FIRST_PHONE);
		factors.enroll(id);
		return id;
	}

	private UUID secondAdminEnrolled() {
		UUID id = jdbc.queryForObject("""
				INSERT INTO users (full_name, phone, password_hash, role, enabled)
				VALUES ('Second Admin', ?, ?, 'ADMIN'::user_role, TRUE) RETURNING id""", UUID.class, SECOND_PHONE,
				passwordEncoder.encode(SECOND_PASSWORD));
		factors.enroll(id);
		return id;
	}

	private Session adminSession(UUID id) throws Exception {
		String challenge = loginWithoutSession(SECOND_PHONE, SECOND_PASSWORD, 202).get("challengeToken").asString();
		org.springframework.test.web.servlet.MvcResult result = mockMvc.perform(
				org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post("/api/v1/auth/mfa/verify")
					.with(fromNewIp())
					.contentType(org.springframework.http.MediaType.APPLICATION_JSON)
					.content(json.writeValueAsString(Map.of("challengeToken", challenge, "code", factors.code(id)))))
			.andReturn();
		assertThat(result.getResponse().getStatus()).isEqualTo(200);
		return Session.from(result, json);
	}

	/** A protected, private directory per call, holding a file with this content. */
	private Path otpFile(String content) throws java.io.IOException {
		Path file = MfaTestFiles.privateDirectory(secrets, "otp" + files++).resolve("code");
		Files.writeString(file, content + "\n");
		MfaTestFiles.ownerOnly(file);
		return file;
	}

	private Path keyringFile() throws java.io.IOException {
		Path file = MfaTestFiles.privateDirectory(secrets, "keyring" + files++).resolve("keyring");
		Files.write(file, OperatorMfaTestConfig.keyringBytes());
		MfaTestFiles.ownerOnly(file);
		return file;
	}

	/**
	 * Runs a privileged command as {@code authorizer}: its password and a genuine current code, in a
	 * protected file, with the test keyring and a clock fixed at the instant the code was made.
	 */
	private ConfigurableApplicationContext privileged(UUID authorizer, Map<String, String> command) throws Exception {
		Map<String, String> variables = new HashMap<>(command);
		variables.put("PROVISIONER_IDENTIFIER", FIRST_PHONE);
		variables.put("PROVISIONER_PASSWORD", FIRST_PASSWORD);
		variables.put("PROVISIONER_TOTP_CODE_FILE", otpFile(factors.currentCode(authorizer)).toString());
		return run(variables);
	}

	private ConfigurableApplicationContext run(Map<String, String> variables, String... args) throws Exception {
		return run(variables, Map.of(), args);
	}

	private ConfigurableApplicationContext run(Map<String, String> variables, Map<String, String> systemProperties,
			String... args) throws Exception {
		Map<String, String> all = new HashMap<>(variables);
		all.putIfAbsent("APP_SECURITY_MFA_KEYRING_FILE", keyringFile().toString());
		Instant now = factors.clock().instant();
		return application(all, systemProperties, null).profiles("provision-admin")
			.initializers(context -> ((GenericApplicationContext) context).registerBean("commandTestClock", Clock.class,
					() -> Clock.fixed(now, ZoneOffset.UTC), definition -> definition.setPrimary(true)))
			.run(args);
	}

	private Throwable refusal(String provisionerIdentifier, String provisionerPassword) throws Exception {
		Map<String, String> variables = Map.of("ADMIN_PROVISION_MODE", "additional", "PROVISIONER_IDENTIFIER",
				provisionerIdentifier, "PROVISIONER_PASSWORD", provisionerPassword, "PROVISIONER_TOTP_CODE_FILE",
				otpFile("123456").toString(), "ADMIN_FULL_NAME", "Second Admin", "ADMIN_PHONE", "+8801711000202",
				"ADMIN_PASSWORD", SECOND_PASSWORD);
		try {
			run(variables).close();
		}
		catch (RuntimeException ex) {
			return ex;
		}
		throw new AssertionError("the command should have been refused");
	}

	/** The command as an operator runs it, with {@code variables} as its process environment. */
	private ConfigurableApplicationContext command(Map<String, String> variables, String... args) {
		return command(variables, Map.of(), args);
	}

	/** As above, plus JVM system properties ({@code -D}) for this run only. */
	private ConfigurableApplicationContext command(Map<String, String> variables, Map<String, String> systemProperties,
			String... args) {
		return application(variables, systemProperties, null).profiles("provision-admin").run(args);
	}

	private SpringApplicationBuilder application(Map<String, String> variables, @Nullable WebApplicationType type) {
		return application(variables, Map.of(), type);
	}

	/**
	 * Replaces the process-environment property source with {@code variables} (plus the isolated
	 * test database and an ephemeral JWT key), as production supplies everything as environment
	 * variables, and overlays {@code systemProperties} without touching the JVM's own.
	 */
	private SpringApplicationBuilder application(Map<String, String> variables, Map<String, String> systemProperties,
			@Nullable WebApplicationType type) {
		Map<String, Object> environment = new HashMap<>(Map.of("spring.datasource.url", database.getJdbcUrl(),
				"spring.datasource.username", database.getUsername(), "spring.datasource.password",
				database.getPassword(), "app.security.jwt.allow-ephemeral-key", "true", "server.port", "0"));
		environment.putAll(variables);
		StandardEnvironment env = new StandardEnvironment();
		env.getPropertySources().replace(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
				new SystemEnvironmentPropertySource(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME, environment));
		if (!systemProperties.isEmpty()) {
			Map<String, Object> properties = new HashMap<>(env.getSystemProperties());
			properties.putAll(systemProperties);
			env.getPropertySources().replace(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME,
					new MapPropertySource(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME, properties));
		}
		SpringApplicationBuilder builder = new SpringApplicationBuilder(BakedAndBrownedApplication.class)
			.environment(env);
		return type == null ? builder : builder.web(type);
	}

}
