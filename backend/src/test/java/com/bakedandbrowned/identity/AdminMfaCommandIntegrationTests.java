package com.bakedandbrowned.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.jdbc.autoconfigure.JdbcConnectionDetails;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.support.GenericApplicationContext;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;

import com.bakedandbrowned.BakedAndBrownedApplication;
import com.bakedandbrowned.identity.mfa.MfaRefusedException;
import com.bakedandbrowned.identity.mfa.MfaTestFiles;
import com.bakedandbrowned.identity.mfa.MfaUnavailableException;
import com.bakedandbrowned.identity.mfa.Totp;

/**
 * The {@code mfa-enroll-*} modes of the real operator command, configured through the process
 * environment as an operator would, and the proof that slice 8A changes nothing about sign-in.
 * <p>
 * Each command boots its own application, so a code computed here could expire before it is used.
 * The command's clock is therefore fixed; the verification window itself is the production one.
 * <p>
 * Enrollment runs only on Linux. Elsewhere the same command must refuse it, leaving ordinary
 * provisioning and password sign-in as they were.
 */
@ExtendWith(OutputCaptureExtension.class)
class AdminMfaCommandIntegrationTests extends IdentityIntegrationTest {

	private static final String ADMIN_PHONE = "+8801711000401";

	private static final String ADMIN_PASSWORD = "mfa-command-password-1";

	/** Mid-step, and deliberately not "now", so a command reading the real time would fail. */
	private static final Instant COMMAND_TIME = Instant.parse("2031-03-04T05:06:15Z");

	@Autowired
	private JdbcConnectionDetails database;

	@TempDir
	Path temp;

	@Test
	@EnabledOnOs(OS.LINUX)
	void enrollsAnAdminWhoseNextSignInAsksForACode(CapturedOutput output) throws Exception {
		firstAdmin();
		Path secretFile = MfaTestFiles.privateDirectory(temp, "private").resolve("enrollment");
		String keyring = keyring();
		assertThat(loginWithoutSession(ADMIN_PHONE, ADMIN_PASSWORD, 403).get("code").asString())
			.isEqualTo("MFA_ENROLLMENT_REQUIRED");

		command(Map.of("ADMIN_PROVISION_MODE", "mfa-enroll-begin", "ACCOUNT_IDENTIFIER", ADMIN_PHONE,
				"ACCOUNT_PASSWORD", ADMIN_PASSWORD, "MFA_SECRET_OUTPUT_FILE", secretFile.toString(),
				"APP_SECURITY_MFA_KEYRING_FILE", keyring));

		String base32 = Files.readAllLines(secretFile)
			.stream()
			.filter(line -> line.startsWith("secret="))
			.findFirst()
			.orElseThrow()
			.substring("secret=".length());
		assertThat(base32).matches("[A-Z2-7]{32}");
		byte[] secret = decodeBase32(base32);
		long step = Totp.stepAt(COMMAND_TIME);
		String code = Totp.code(secret, step);
		Path codeFile = Files.writeString(temp.resolve("code"), code + "\n");
		Path passwordFile = Files.writeString(temp.resolve("password"), ADMIN_PASSWORD + "\n");

		// A wrong code first, so that the command's refusal path is covered too.
		List<String> accepted = List.of(Totp.code(secret, step - 1), code, Totp.code(secret, step + 1));
		String wrong = List.of("739158", "402867", "915384", "268491")
			.stream()
			.filter(candidate -> !accepted.contains(candidate))
			.findFirst()
			.orElseThrow();
		Path wrongFile = Files.writeString(temp.resolve("wrong-code"), wrong + "\n");
		assertThatThrownBy(() -> command(Map.of("ADMIN_PROVISION_MODE", "mfa-enroll-confirm", "ACCOUNT_IDENTIFIER",
				ADMIN_PHONE, "ACCOUNT_PASSWORD_FILE", passwordFile.toString(), "TOTP_CODE_FILE", wrongFile.toString(),
				"APP_SECURITY_MFA_KEYRING_FILE", keyring)))
			.isInstanceOf(MfaRefusedException.class)
			.satisfies(ex -> assertThat(ex.getMessage()).doesNotContain(wrong));

		command(Map.of("ADMIN_PROVISION_MODE", "mfa-enroll-confirm", "ACCOUNT_IDENTIFIER", ADMIN_PHONE,
				"ACCOUNT_PASSWORD_FILE", passwordFile.toString(), "TOTP_CODE_FILE", codeFile.toString(),
				"APP_SECURITY_MFA_KEYRING_FILE", keyring));

		assertThat(jdbc.queryForObject("SELECT state FROM admin_totp_factors", String.class)).isEqualTo("ACTIVE");
		assertThat(jdbc.queryForObject("SELECT confirmed_at FROM admin_totp_factors", OffsetDateTime.class)
			.toInstant()
			.truncatedTo(ChronoUnit.SECONDS)).isEqualTo(COMMAND_TIME);
		assertThat(output.getAll()).contains("Began TOTP enrollment", "Activated the TOTP factor")
			.doesNotContain(base32, ADMIN_PASSWORD);
		String audited = String.join("\n", jdbc.queryForList(
				"SELECT coalesce(reason, '') || ' ' || details::text FROM audit_events", String.class));
		for (String submitted : List.of(code, wrong)) {
			Pattern word = Pattern.compile("(?<![0-9A-Za-z])" + submitted + "(?![0-9A-Za-z])");
			assertThat(output.getAll()).doesNotContainPattern(word);
			assertThat(audited).doesNotContainPattern(word);
		}

		// Enrolled, the password alone opens no session: it gets a challenge (ADR-0037, 8B.2).
		assertThat(loginWithoutSession(ADMIN_PHONE, ADMIN_PASSWORD, 202).get("mfaRequired").asBoolean()).isTrue();
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void cancelsAPendingEnrollment() throws Exception {
		firstAdmin();
		Path secretFile = MfaTestFiles.privateDirectory(temp, "private").resolve("enrollment");
		String keyring = keyring();
		command(Map.of("ADMIN_PROVISION_MODE", "mfa-enroll-begin", "ACCOUNT_IDENTIFIER", ADMIN_PHONE,
				"ACCOUNT_PASSWORD", ADMIN_PASSWORD, "MFA_SECRET_OUTPUT_FILE", secretFile.toString(),
				"APP_SECURITY_MFA_KEYRING_FILE", keyring));

		command(Map.of("ADMIN_PROVISION_MODE", "mfa-enroll-cancel", "ACCOUNT_IDENTIFIER", ADMIN_PHONE,
				"ACCOUNT_PASSWORD", ADMIN_PASSWORD, "APP_SECURITY_MFA_KEYRING_FILE", keyring));

		assertThat(factors()).isZero();
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void failsWithoutAKeyringOrAPrivateDestination() throws IOException {
		firstAdmin();
		Path directory = MfaTestFiles.privateDirectory(temp, "private");
		Map<String, String> variables = new HashMap<>(Map.of("ADMIN_PROVISION_MODE", "mfa-enroll-begin",
				"ACCOUNT_IDENTIFIER", ADMIN_PHONE, "ACCOUNT_PASSWORD", ADMIN_PASSWORD, "MFA_SECRET_OUTPUT_FILE",
				directory.resolve("enrollment").toString()));

		assertThatThrownBy(() -> command(variables)).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("APP_SECURITY_MFA_KEYRING_FILE");
		assertThat(directory).isEmptyDirectory();

		variables.put("APP_SECURITY_MFA_KEYRING_FILE", keyring());
		variables.put("MFA_SECRET_OUTPUT_FILE", "relative-enrollment-file");
		assertThatThrownBy(() -> command(variables)).isInstanceOf(MfaRefusedException.class)
			.hasMessageContaining("absolute");

		assertThat(factors()).isZero();
	}

	@Test
	@DisabledOnOs(OS.LINUX)
	void refusesEveryMfaModeOffLinuxBeforeReadingASecret() throws Exception {
		firstAdmin();
		Path secretFile = temp.resolve("enrollment");

		for (String mode : List.of("mfa-enroll-begin", "mfa-enroll-confirm", "mfa-enroll-cancel")) {
			// The password and code files do not exist: reading either would fail differently.
			assertThatThrownBy(() -> command(Map.of("ADMIN_PROVISION_MODE", mode, "ACCOUNT_IDENTIFIER", ADMIN_PHONE,
					"ACCOUNT_PASSWORD_FILE", temp.resolve("absent-password").toString(), "TOTP_CODE_FILE",
					temp.resolve("absent-code").toString(), "MFA_SECRET_OUTPUT_FILE", secretFile.toString(),
					"APP_SECURITY_MFA_KEYRING_FILE", temp.resolve("absent-keyring").toString())))
				.as(mode)
				.isInstanceOf(MfaUnavailableException.class)
				.hasMessageContaining("only on Linux");
		}

		assertThat(secretFile).doesNotExist();
		assertThat(factors()).isZero();
		assertThat(loginWithoutSession(ADMIN_PHONE, ADMIN_PASSWORD, 403).get("code").asString())
			.isEqualTo("MFA_ENROLLMENT_REQUIRED");
	}

	/**
	 * Linux only: off Linux the platform is refused first, before the runner looks at any source (the
	 * test above); on Linux the keyring is judged first, so one is supplied.
	 */
	@Test
	@EnabledOnOs(OS.LINUX)
	void refusesPasswordsAndCodesOutsideTheProcessEnvironment(CapturedOutput output) {
		Map<String, String> variables = Map.of("ADMIN_PROVISION_MODE", "mfa-enroll-confirm", "ACCOUNT_IDENTIFIER",
				ADMIN_PHONE, "APP_SECURITY_MFA_KEYRING_FILE", keyring());

		assertThatThrownBy(() -> command(variables, "--TOTP_CODE=123456")).isInstanceOf(IllegalStateException.class)
			.hasMessageStartingWith("TOTP_CODE must not be set in a command-line argument");
		assertThatThrownBy(() -> command(variables, "--ACCOUNT_PASSWORD=" + ADMIN_PASSWORD))
			.isInstanceOf(IllegalStateException.class)
			.hasMessageStartingWith("ACCOUNT_PASSWORD must not be set in a command-line argument");
		assertThat(output.getAll()).doesNotContain(ADMIN_PASSWORD);
	}

	// ------------------------------------------------------------------ helpers

	private void firstAdmin() {
		command(Map.of("ADMIN_FULL_NAME", "Store Admin", "ADMIN_PHONE", ADMIN_PHONE, "ADMIN_PASSWORD",
				ADMIN_PASSWORD));
	}

	private String keyring() {
		return MfaTestFiles.keyring(temp.resolve("keyring"), "active=test", "key.test=" + MfaTestFiles.newKey())
			.toString();
	}

	private int factors() {
		return jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors", Integer.class);
	}

	/** Runs the command to completion with {@code variables} as its process environment. */
	private void command(Map<String, String> variables, String... args) {
		Map<String, Object> environment = new HashMap<>(Map.of("spring.datasource.url", database.getJdbcUrl(),
				"spring.datasource.username", database.getUsername(), "spring.datasource.password",
				database.getPassword(), "app.security.jwt.allow-ephemeral-key", "true"));
		environment.putAll(variables);
		StandardEnvironment env = new StandardEnvironment();
		env.getPropertySources().replace(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
				new SystemEnvironmentPropertySource(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
						environment));
		new SpringApplicationBuilder(BakedAndBrownedApplication.class).environment(env)
			.profiles("provision-admin")
			.initializers(context -> ((GenericApplicationContext) context).registerBean("commandTestClock",
					Clock.class, () -> Clock.fixed(COMMAND_TIME, ZoneOffset.UTC),
					definition -> definition.setPrimary(true)))
			.run(args)
			.close();
	}

	private static byte[] decodeBase32(String text) {
		ByteBuffer out = ByteBuffer.allocate(text.length() * 5 / 8);
		int buffer = 0;
		int bits = 0;
		for (char c : text.toCharArray()) {
			buffer = (buffer << 5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c);
			bits += 5;
			if (bits >= 8) {
				bits -= 8;
				out.put((byte) (buffer >> bits));
			}
		}
		return out.array();
	}

}
