package com.bakedandbrowned.common.readiness;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.net.ServerSocket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.KeyPairGenerator;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.jdbc.autoconfigure.JdbcConnectionDetails;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;
import org.springframework.jdbc.core.JdbcTemplate;

import com.bakedandbrowned.BakedAndBrownedApplication;
import com.bakedandbrowned.IntegrationTest;
import com.bakedandbrowned.identity.mfa.MfaTestFiles;
import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig;
import com.bakedandbrowned.notification.sms.FakeSmsSender;
import com.bakedandbrowned.notification.sms.SmsMode;
import com.bakedandbrowned.notification.sms.SmsSender;
import com.bakedandbrowned.notification.sms.sslwireless.SslWirelessSmsSender;
import com.bakedandbrowned.ordering.dto.OrderDtos.PaymentMethod;
import com.bakedandbrowned.payment.service.PaymentAvailability;

/**
 * QA finding F-3 (ADR-0030): under {@code prod}, the readiness check refuses an unsafe
 * configuration before the application opens a database connection or runs a migration. Each
 * test starts the real application, as a deployment would, against its own brand-new database in
 * the test container (or against no database at all).
 */
@IntegrationTest
@ExtendWith(OutputCaptureExtension.class)
class ProductionStartupOrderIntegrationTests {

	private static final String NOT_READY = "Production configuration is not ready";

	@Autowired
	private JdbcConnectionDetails database;

	@Autowired
	private JdbcTemplate jdbc;

	@TempDir
	Path proofs;

	private String probe;

	@AfterEach
	void dropProbeDatabase() {
		if (probe != null) {
			jdbc.execute("DROP DATABASE IF EXISTS " + probe + " WITH (FORCE)");
		}
	}

	@Test
	void anUnsafeConfigurationIsRefusedWithoutTryingTheDatabase() throws IOException {
		// Nothing listens on this port: had startup reached for the database, the failure would be
		// a connection error instead of the readiness refusal.
		int closedPort;
		try (ServerSocket socket = new ServerSocket(0)) {
			closedPort = socket.getLocalPort();
		}
		Map<String, Object> unsafe = unsafe();
		unsafe.put("spring.datasource.url", "jdbc:postgresql://localhost:" + closedPort + "/nothing_here");

		assertThatThrownBy(() -> start(unsafe).close())
			.isInstanceOf(IllegalStateException.class)
			.hasMessageContaining(NOT_READY);
	}

	@Test
	void anUnsafeConfigurationLeavesAFreshDatabaseUntouched() throws SQLException {
		String url = newProbeDatabase();
		Map<String, Object> unsafe = unsafe();
		unsafe.put("spring.datasource.url", url);

		assertThatThrownBy(() -> start(unsafe).close()).isInstanceOf(IllegalStateException.class)
			.hasMessageContaining(NOT_READY);

		// Not one migration ran: no tables at all, not even Flyway's history.
		assertThat(tables(url)).isZero();
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void aSafeConfigurationStartsAndMigratesAsBefore() throws Exception {
		String url = newProbeDatabase();
		Map<String, Object> safe = safe();
		safe.put("spring.datasource.url", url);

		try (ConfigurableApplicationContext context = start(safe)) {
			assertThat(context.isActive()).isTrue();
			assertThat(context.getBean(ProductionReadinessCheck.class)).isNotNull();
		}
		try (Connection connection = connect(url); ResultSet rs = connection.createStatement()
			.executeQuery("SELECT count(*) FROM flyway_schema_history WHERE success AND version IS NOT NULL")) {
			rs.next();
			assertThat(rs.getInt(1)).as("versioned migrations applied").isGreaterThanOrEqualTo(16);
		}
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void anExplicitSslWirelessModeStartsExactlyLikeTheDefault() throws Exception {
		String url = newProbeDatabase();
		Map<String, Object> env = safe();
		env.put("app.notifications.sms.mode", "ssl-wireless");
		env.put("spring.datasource.url", url);

		try (ConfigurableApplicationContext context = start(env)) {
			assertThat(context.getBean(SmsMode.class)).isEqualTo(SmsMode.SSL_WIRELESS);
			assertThat(context.getBeansOfType(SmsSender.class)).hasSize(1)
				.allSatisfy((name, sender) -> assertThat(sender.provider()).isEqualTo(SslWirelessSmsSender.PROVIDER));
			assertThat(context.getBean(PaymentAvailability.class).methods()).contains(PaymentMethod.COD);
		}
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void anExplicitlyDisabledProductionStartsWithoutSmsCredentialsAndSaysSo(CapturedOutput output) throws Exception {
		String url = newProbeDatabase();
		Map<String, Object> env = disabled();
		env.put("spring.datasource.url", url);

		try (ConfigurableApplicationContext context = start(env)) {
			assertThat(context.isActive()).isTrue();
			assertThat(context.getBean(SmsMode.class)).isEqualTo(SmsMode.DISABLED);
			// Nothing that could send exists, and only cash on delivery is accepted.
			assertThat(context.getBeansOfType(SmsSender.class)).isEmpty();
			assertThat(context.getBeansOfType(FakeSmsSender.class)).isEmpty();
			assertThat(context.getBean(PaymentAvailability.class).methods()).containsExactly(PaymentMethod.COD);
		}
		// The deployment is told, in the log, without any credential.
		assertThat(output.getAll()).contains("SMS notices are disabled (app.notifications.sms.mode=disabled)")
			.contains("only cash on delivery is offered")
			.doesNotContain(SECRET_TOKEN);
		try (Connection connection = connect(url); ResultSet rs = connection.createStatement()
			.executeQuery("SELECT count(*) FROM flyway_schema_history WHERE success AND script = 'V19__skipped_notices.sql'")) {
			rs.next();
			assertThat(rs.getInt(1)).as("V19 applied").isEqualTo(1);
		}
	}

	@Test
	void missingSmsCredentialsWithoutTheExplicitSettingStillRefuseProduction() throws Exception {
		// The safe configuration with the adapter simply not configured: refused, never treated as disabled.
		Map<String, Object> env = safe();
		env.remove("app.notifications.sms.ssl-wireless.enabled");
		env.remove("app.notifications.sms.ssl-wireless.api-token");
		env.remove("app.notifications.sms.ssl-wireless.sender-id");
		env.put("spring.datasource.url", "jdbc:postgresql://localhost:1/nothing_here");

		assertThatThrownBy(() -> start(env).close()).isInstanceOf(IllegalStateException.class)
			.hasMessageContaining(NOT_READY)
			.hasMessageContaining("app.notifications.sms.ssl-wireless.enabled")
			.hasMessageContaining("app.notifications.sms.mode=disabled explicitly");
	}

	/**
	 * The refusals that used to come from ordinary beans (JWT key, SMS sender, fake adapters) now come
	 * from the readiness check too: the safe configuration with exactly one thing broken. The closed
	 * port proves the database was not tried (a connection error would replace the refusal).
	 */
	@ParameterizedTest(name = "{0}")
	@CsvSource({ "no JWT key,app.security.jwt.private-key", "unparseable JWT key,app.security.jwt.private-key",
			"SMS sender not enabled,app.notifications.sms.ssl-wireless.enabled",
			"SMS token missing,app.notifications.sms.ssl-wireless.api-token",
			"SMS sender id missing,app.notifications.sms.ssl-wireless.sender-id",
			"prod combined with dev,spring.profiles.active",
			"unknown SMS mode,app.notifications.sms.mode",
			"SMS disabled with the adapter enabled,app.notifications.sms.ssl-wireless.enabled",
			"SMS disabled with a token set,app.notifications.sms.ssl-wireless.api-token",
			"SMS disabled with SSLCommerz enabled,app.payments.sslcommerz.enabled" })
	void aLateRefusalNowHappensWithoutTryingTheDatabase(String broken, String setting) throws Exception {
		int closedPort;
		try (ServerSocket socket = new ServerSocket(0)) {
			closedPort = socket.getLocalPort();
		}
		Map<String, Object> env = breakOne(broken);
		env.put("spring.datasource.url", "jdbc:postgresql://localhost:" + closedPort + "/nothing_here");

		assertThatThrownBy(() -> start(env).close()).isInstanceOf(IllegalStateException.class)
			.hasMessageContaining(NOT_READY)
			.hasMessageContaining(setting)
			.message()
			.doesNotContain(SECRET_TOKEN, SECRET_KEY_TEXT);
	}

	/** The same refusals leave a fresh database with no tables: no migration ran. */
	@ParameterizedTest(name = "{0}")
	@CsvSource({ "no JWT key,app.security.jwt.private-key", "unparseable JWT key,app.security.jwt.private-key",
			"SMS sender not enabled,app.notifications.sms.ssl-wireless.enabled",
			"SMS token missing,app.notifications.sms.ssl-wireless.api-token",
			"SMS sender id missing,app.notifications.sms.ssl-wireless.sender-id",
			"prod combined with dev,spring.profiles.active",
			"unknown SMS mode,app.notifications.sms.mode",
			"SMS disabled with the adapter enabled,app.notifications.sms.ssl-wireless.enabled",
			"SMS disabled with a token set,app.notifications.sms.ssl-wireless.api-token",
			"SMS disabled with SSLCommerz enabled,app.payments.sslcommerz.enabled" })
	void aLateRefusalNowLeavesAFreshDatabaseUntouched(String broken, String setting) throws Exception {
		String url = newProbeDatabase();
		Map<String, Object> env = breakOne(broken);
		env.put("spring.datasource.url", url);

		assertThatThrownBy(() -> start(env).close()).isInstanceOf(IllegalStateException.class)
			.hasMessageContaining(NOT_READY)
			.hasMessageContaining(setting);

		assertThat(tables(url)).isZero();
	}

	/**
	 * D8, before the database: production with no MFA keyring, or one that cannot be used, is refused
	 * with the rest of the readiness problems, on every platform (off Linux the keyring cannot be held at
	 * all). The closed port proves that no connection was tried.
	 */
	@Test
	void aMissingOrUnusableMfaKeyringIsRefusedWithoutTryingTheDatabase() throws Exception {
		int closedPort;
		try (ServerSocket socket = new ServerSocket(0)) {
			closedPort = socket.getLocalPort();
		}
		Map<String, Object> missing = safe();
		missing.remove("app.security.mfa.keyring-file");
		missing.put("spring.datasource.url", "jdbc:postgresql://localhost:" + closedPort + "/nothing_here");
		assertThatThrownBy(() -> start(missing).close()).isInstanceOf(IllegalStateException.class)
			.hasMessageContaining(NOT_READY)
			.hasMessageContaining("app.security.mfa.keyring-file");

		Map<String, Object> absent = new HashMap<>(missing);
		absent.put("app.security.mfa.keyring-file", proofs.resolve("no-such-directory/keyring").toString());
		assertThatThrownBy(() -> start(absent).close()).isInstanceOf(IllegalStateException.class)
			.hasMessageContaining(NOT_READY)
			.hasMessageContaining("app.security.mfa.keyring-file")
			.message()
			.doesNotContain("no-such-directory");
	}

	@Test
	void aMissingMfaKeyringLeavesAFreshDatabaseUntouched() throws Exception {
		String url = newProbeDatabase();
		Map<String, Object> env = safe();
		env.remove("app.security.mfa.keyring-file");
		env.put("spring.datasource.url", url);

		assertThatThrownBy(() -> start(env).close()).isInstanceOf(IllegalStateException.class)
			.hasMessageContaining("app.security.mfa.keyring-file");

		assertThat(tables(url)).isZero();
	}

	@Test
	@EnabledOnOs(OS.LINUX)
	void aKeyringOthersCanReadOrWithoutAKeyIsRefusedBeforeTheDatabase() throws Exception {
		String url = newProbeDatabase();
		Path readable = keyring();
		Files.setPosixFilePermissions(readable, PosixFilePermissions.fromString("rw-r--r--"));
		Path keyless = MfaTestFiles.keyring(MfaTestFiles.privateDirectory(proofs, "keyless").resolve("keyring"),
				"active=missing", "key.other=" + MfaTestFiles.newKey());

		for (Path bad : new Path[] { readable, keyless }) {
			Map<String, Object> env = safe();
			env.put("app.security.mfa.keyring-file", bad.toString());
			env.put("spring.datasource.url", url);

			assertThatThrownBy(() -> start(env).close()).isInstanceOf(IllegalStateException.class)
				.hasMessageContaining(NOT_READY)
				.hasMessageContaining("app.security.mfa.keyring-file")
				.message()
				.doesNotContain(bad.toString());
		}
		assertThat(tables(url)).isZero();
	}

	/**
	 * D8, after the database: a stored factor whose key reference the keyring does not hold stops the
	 * application before it serves a request, so administrator sign-in is never accepted with unknown key
	 * material. Customer data is unaffected (the schema is migrated; nothing is deleted or rewritten).
	 */
	@Test
	@EnabledOnOs(OS.LINUX)
	void aStoredFactorWithAnUnknownKeyReferenceStopsStartupAfterTheDatabaseIsAvailable() throws Exception {
		String url = newProbeDatabase();
		Map<String, Object> env = safe();
		env.put("spring.datasource.url", url);
		try (ConfigurableApplicationContext context = start(env)) {
			assertThat(context.isActive()).isTrue();
		}
		UUID account;
		try (Connection connection = connect(url)) {
			var statement = connection.prepareStatement("""
					INSERT INTO users (full_name, phone, password_hash, role, enabled)
					VALUES ('Store Admin', '+8801711000999', 'x', 'ADMIN'::user_role, TRUE) RETURNING id""");
			ResultSet rs = statement.executeQuery();
			rs.next();
			account = rs.getObject(1, UUID.class);
			var factor = connection.prepareStatement("""
					INSERT INTO admin_totp_factors (user_id, generation, state, envelope_version, key_id, nonce,
					                                ciphertext, delivery_finalized_at, confirmed_at, last_accepted_step)
					VALUES (?, gen_random_uuid(), 'ACTIVE', 1, 'retired-key', decode('000000000000000000000000', 'hex'),
					        decode(repeat('ab', 36), 'hex'), now(), now(), 0)""");
			factor.setObject(1, account);
			factor.executeUpdate();
		}

		assertThatThrownBy(() -> start(env).close())
			.isInstanceOf(com.bakedandbrowned.identity.mfa.MfaUnavailableException.class)
			.hasMessageContaining("1 of 1 stored MFA factors cannot be opened")
			.hasMessageContaining(account.toString())
			.hasMessageContaining("retired-key")
			.hasMessageNotContaining("abab");
		// The database is as it was: the check only reads.
		try (Connection connection = connect(url); ResultSet rs = connection.createStatement()
			.executeQuery("SELECT count(*) FROM admin_totp_factors")) {
			rs.next();
			assertThat(rs.getInt(1)).isEqualTo(1);
		}
	}

	// ------------------------------------------------------------------ helpers
	private static final String SECRET_TOKEN = "test-token-not-real";

	private static final String SECRET_KEY_TEXT = "NOTAKEYNOTAKEY";

	/** The safe configuration with exactly one thing wrong. */
	private Map<String, Object> breakOne(String broken) throws Exception {
		Map<String, Object> env = safe();
		switch (broken) {
			case "no JWT key" -> env.remove("app.security.jwt.private-key");
			case "unparseable JWT key" -> env.put("app.security.jwt.private-key",
					"-----BEGIN PRIVATE KEY-----\n" + SECRET_KEY_TEXT + "\n-----END PRIVATE KEY-----\n");
			case "SMS sender not enabled" -> env.put("app.notifications.sms.ssl-wireless.enabled", "false");
			case "SMS token missing" -> env.put("app.notifications.sms.ssl-wireless.api-token", "");
			case "SMS sender id missing" -> env.put("app.notifications.sms.ssl-wireless.sender-id", " ");
			case "prod combined with dev" -> env.put("spring.profiles.active", "prod,dev");
			case "unknown SMS mode" -> env.put("app.notifications.sms.mode", "disable");
			case "SMS disabled with the adapter enabled" -> {
				env = disabled();
				env.put("app.notifications.sms.ssl-wireless.enabled", "true");
			}
			case "SMS disabled with a token set" -> {
				env = disabled();
				env.put("app.notifications.sms.ssl-wireless.api-token", SECRET_TOKEN);
			}
			case "SMS disabled with SSLCommerz enabled" -> {
				env = disabled();
				env.put("app.payments.sslcommerz.enabled", "true");
			}
			default -> throw new IllegalArgumentException(broken);
		}
		return env;
	}


	/** A production configuration with SMS explicitly disabled: no SMS provider settings at all. */
	private Map<String, Object> disabled() throws Exception {
		Map<String, Object> env = safe();
		env.put("app.notifications.sms.mode", "disabled");
		env.remove("app.notifications.sms.ssl-wireless.enabled");
		env.remove("app.notifications.sms.ssl-wireless.base-url");
		env.remove("app.notifications.sms.ssl-wireless.api-token");
		env.remove("app.notifications.sms.ssl-wireless.sender-id");
		return env;
	}

	/** The shipped local-development defaults, which production must refuse. */
	private Map<String, Object> unsafe() {
		Map<String, Object> env = common();
		env.put("app.security.jwt.allow-ephemeral-key", "true");
		return env;
	}

	/** A production configuration that passes every readiness rule; no provider is reachable. */
	private Map<String, Object> safe() throws Exception {
		Map<String, Object> env = common();
		env.put("app.security.jwt.private-key", pkcs8Pem());
		env.put("app.security.allowed-origins", "https://shop.example.com");
		env.put("app.payments.online.return-url", "https://shop.example.com/orders/{orderId}/payment");
		env.put("app.payments.online.api-base-url", "https://api.example.com");
		env.put("app.payments.proof-storage.directory", proofs.toAbsolutePath().toString());
		if (OS.LINUX.isCurrentOs()) {
			// The MFA keyring (ADR-0037, D8): production needs one, and only Linux can hold it.
			env.put("app.security.mfa.keyring-file", keyring().toString());
		}
		return env;
	}

	private Path keyring() throws IOException {
		Path file = MfaTestFiles.privateDirectory(proofs, "mfa-" + UUID.randomUUID()).resolve("keyring");
		Files.write(file, OperatorMfaTestConfig.keyringBytes());
		MfaTestFiles.ownerOnly(file);
		return file;
	}

	/**
	 * What both share. An SMS sender is required under prod, so both have one, and the readiness
	 * rules are the only difference; .invalid never resolves, and nothing is sent at startup.
	 */
	private Map<String, Object> common() {
		Map<String, Object> env = new HashMap<>();
		env.put("spring.profiles.active", "prod");
		env.put("app.notifications.sms.ssl-wireless.enabled", "true");
		env.put("app.notifications.sms.ssl-wireless.base-url", "https://sms.invalid/api/v3");
		env.put("app.notifications.sms.ssl-wireless.api-token", "test-token-not-real");
		env.put("app.notifications.sms.ssl-wireless.sender-id", "TESTSENDER");
		env.put("spring.datasource.username", database.getUsername());
		env.put("spring.datasource.password", database.getPassword());
		env.put("server.port", "0");
		env.put("app.scheduling.enabled", "false");
		return env;
	}

	/** The real application with {@code variables} as its process environment, as production supplies it. */
	private static ConfigurableApplicationContext start(Map<String, Object> variables) {
		StandardEnvironment env = new StandardEnvironment();
		env.getPropertySources()
			.replace(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
					new SystemEnvironmentPropertySource(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
							variables));
		return new SpringApplicationBuilder(BakedAndBrownedApplication.class).environment(env).run();
	}

	/** A brand-new, empty database in the test container; dropped after the test. */
	private String newProbeDatabase() {
		probe = "f3_probe_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
		jdbc.execute("CREATE DATABASE " + probe);
		String url = database.getJdbcUrl();
		int query = url.indexOf('?');
		String base = query < 0 ? url : url.substring(0, query);
		return base.substring(0, base.lastIndexOf('/') + 1) + probe + (query < 0 ? "" : url.substring(query));
	}

	private Connection connect(String url) throws SQLException {
		return DriverManager.getConnection(url, database.getUsername(), database.getPassword());
	}

	private int tables(String url) throws SQLException {
		try (Connection connection = connect(url); ResultSet rs = connection.createStatement()
			.executeQuery("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")) {
			rs.next();
			return rs.getInt(1);
		}
	}

	private static String pkcs8Pem() throws Exception {
		KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
		generator.initialize(2048);
		String body = Base64.getMimeEncoder(64, "\n".getBytes())
			.encodeToString(generator.generateKeyPair().getPrivate().getEncoded());
		return "-----BEGIN PRIVATE KEY-----\n" + body + "\n-----END PRIVATE KEY-----\n";
	}

}
