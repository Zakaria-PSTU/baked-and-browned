package com.bakedandbrowned.common.readiness;

import static org.assertj.core.api.Assertions.assertThat;

import java.security.KeyPairGenerator;
import java.util.Base64;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.mock.env.MockEnvironment;

/** ADR-0030: production refuses to start on local-development defaults, and says which. */
class ProductionReadinessCheckTest {

	/** The values a correctly configured production deployment supplies. */
	private static MockEnvironment ready() {
		return new MockEnvironment().withProperty("app.security.allowed-origins[0]", "https://bakedandbrowned.com.bd")
			.withProperty("app.security.secure-cookies", "true")
			.withProperty("app.security.jwt.allow-ephemeral-key", "false")
			.withProperty("app.payments.online.return-url", "https://bakedandbrowned.com.bd/orders/{orderId}/payment")
			.withProperty("app.payments.online.api-base-url", "https://api.bakedandbrowned.com.bd")
			.withProperty("app.payments.proof-storage.directory", "/var/lib/bakedandbrowned/payment-proofs")
			.withProperty("app.payments.sslcommerz.enabled", "true")
			.withProperty("app.payments.sslcommerz.base-url", "https://securepay.sslcommerz.com")
			.withProperty("app.security.jwt.private-key", PEM)
			.withProperty("app.notifications.sms.ssl-wireless.enabled", "true")
			.withProperty("app.notifications.sms.ssl-wireless.api-token", SMS_TOKEN)
			.withProperty("app.notifications.sms.ssl-wireless.sender-id", "BAKEDBROWN");
	}

	private static final String SMS_TOKEN = "sms-token-not-real";

	/** A real throwaway key, so the rule's parsing is exercised. */
	private static final String PEM = pkcs8Pem();

	private static String pkcs8Pem() {
		try {
			KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
			generator.initialize(2048);
			String body = Base64.getMimeEncoder(64, "\n".getBytes())
				.encodeToString(generator.generateKeyPair().getPrivate().getEncoded());
			return "-----BEGIN PRIVATE KEY-----\n" + body + "\n-----END PRIVATE KEY-----\n";
		}
		catch (java.security.GeneralSecurityException ex) {
			throw new IllegalStateException(ex);
		}
	}

	/** The local-development defaults shipped in application.yaml, plus the two switches turned the wrong way. */
	private static MockEnvironment developmentDefaults() {
		return new MockEnvironment().withProperty("app.security.allowed-origins[0]", "http://localhost:4200")
			.withProperty("app.security.secure-cookies", "false")
			.withProperty("app.security.jwt.allow-ephemeral-key", "true")
			.withProperty("app.payments.online.return-url", "http://localhost:4200/orders/{orderId}/payment")
			.withProperty("app.payments.online.api-base-url", "http://localhost:8080")
			.withProperty("app.payments.proof-storage.directory", "data/payment-proofs");
	}

	/** The keyring judgement of a host that has a good one: these tests are about everything else, on any platform. */
	private static List<String> problems(org.springframework.core.env.Environment environment) {
		return ProductionReadinessCheck.problems(environment, file -> List.of());
	}

	@Test
	void theMfaKeyringIsPartOfReadinessAndItsProblemsAreReportedWithTheRest() {
		List<String> keyring = List.of("app.security.mfa.keyring-file (APP_SECURITY_MFA_KEYRING_FILE) cannot be used");

		List<String> problems = ProductionReadinessCheck.problems(ready(), file -> keyring);
		assertThat(problems).containsExactlyElementsOf(keyring);
		// The setting is passed through as configured, so that a missing one is the keyring's to refuse.
		java.util.concurrent.atomic.AtomicReference<String> seen = new java.util.concurrent.atomic.AtomicReference<>("unset");
		ProductionReadinessCheck.problems(ready().withProperty("app.security.mfa.keyring-file", "/run/secrets/mfa"), file -> {
			seen.set(file);
			return List.of();
		});
		assertThat(seen.get()).isEqualTo("/run/secrets/mfa");
		ProductionReadinessCheck.problems(ready(), file -> {
			seen.set(file);
			return List.of();
		});
		assertThat(seen.get()).isNull();
		// With the development defaults it adds to the list rather than replacing it.
		assertThat(ProductionReadinessCheck.problems(developmentDefaults(), file -> keyring)).hasSize(9);
	}

	@Test
	void theRealKeyringJudgementRefusesAMissingSettingOnEveryPlatformAndNeverEchoesAValue() {
		List<String> problems = ProductionReadinessCheck.problems(ready());

		assertThat(problems).singleElement().asString().contains("app.security.mfa.keyring-file");
		List<String> withValue = ProductionReadinessCheck
			.problems(ready().withProperty("app.security.mfa.keyring-file", "/nonexistent/secret-location/keyring"));
		assertThat(withValue).singleElement().asString().contains("app.security.mfa.keyring-file")
			.doesNotContain("secret-location");
	}

	@Test
	void aProductionConfigurationIsReady() {
		assertThat(problems(ready())).isEmpty();
		assertThat(ProductionReadinessCheck.warnings(ready())).isEmpty();
		// Several origins are fine when all are public https.
		assertThat(problems(
				ready().withProperty("app.security.allowed-origins[1]", "https://www.bakedandbrowned.com.bd")))
			.isEmpty();
	}

	@Test
	void everyDevelopmentDefaultIsReportedInOneListThatNamesNoValues() {
		List<String> problems = problems(developmentDefaults());

		assertThat(problems).hasSize(8);
		assertThat(String.join("\n", problems)).contains("app.security.allowed-origins",
				"app.security.secure-cookies", "app.security.jwt.allow-ephemeral-key", "app.payments.online.return-url",
				"app.payments.online.api-base-url", "app.payments.proof-storage.directory", "app.security.jwt.private-key",
				"app.notifications.sms.ssl-wireless.enabled")
			.doesNotContain("localhost:4200", "localhost:8080", "data/payment-proofs");
	}

	@Test
	void eachRuleStandsOnItsOwn() {
		assertThat(only("app.security.allowed-origins[0]", "https://localhost")).contains("allowed-origins");
		// One local origin among public ones is still refused.
		assertThat(problems(ready().withProperty("app.security.allowed-origins[1]", "http://127.0.0.1:4200"))).hasSize(1);
		assertThat(only("app.security.secure-cookies", "false")).contains("secure-cookies");
		assertThat(only("app.security.jwt.allow-ephemeral-key", "true")).contains("allow-ephemeral-key");
		assertThat(only("app.payments.online.return-url", "http://bakedandbrowned.com.bd/orders/{orderId}/payment"))
			.contains("return-url");
		assertThat(only("app.payments.online.api-base-url", "https://[::1]:8443")).contains("api-base-url");
		assertThat(only("app.payments.proof-storage.directory", "./proofs")).contains("proof-storage");
		// A missing value is as bad as a development one (the two switches default to safe values).
		assertThat(problems(new MockEnvironment())).hasSize(6);
	}

	@Test
	void theSigningKeyMustBePresentAndParse() {
		assertThat(only("app.security.jwt.private-key", "")).contains("app.security.jwt.private-key");
		assertThat(only("app.security.jwt.private-key", "   ")).contains("app.security.jwt.private-key");
		// Garbage and PKCS#1 are refused, and the message repeats none of the text.
		String garbage = only("app.security.jwt.private-key",
				"-----BEGIN PRIVATE KEY-----\nNOTAKEYNOTAKEY\n-----END PRIVATE KEY-----");
		assertThat(garbage).contains("app.security.jwt.private-key").doesNotContain("NOTAKEYNOTAKEY");
		assertThat(only("app.security.jwt.private-key",
				"-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----"))
			.contains("app.security.jwt.private-key");
		// A real key passes and is never echoed.
		assertThat(problems(ready())).isEmpty();
	}

	@Test
	void theSmsSenderMustBeTheEnabledRealAdapterWithItsSettings() {
		assertThat(only("app.notifications.sms.ssl-wireless.enabled", "false"))
			.contains("app.notifications.sms.ssl-wireless.enabled");
		// Not set at all is the shipped default (off).
		assertThat(problems(ready().withProperty("app.notifications.sms.ssl-wireless.enabled", "")))
			.hasSize(1);
		assertThat(only("app.notifications.sms.ssl-wireless.api-token", " ")).contains("api-token")
			.doesNotContain(SMS_TOKEN);
		assertThat(only("app.notifications.sms.ssl-wireless.sender-id", "")).contains("sender-id");
		// A disabled adapter needs no token or sender id: one problem, not three.
		assertThat(problems(ready().withProperty("app.notifications.sms.ssl-wireless.enabled", "false")
			.withProperty("app.notifications.sms.ssl-wireless.api-token", "")
			.withProperty("app.notifications.sms.ssl-wireless.sender-id", ""))).hasSize(1);
	}

	@Test
	void prodMustNotBeCombinedWithDevOrTest() {
		for (String other : List.of("dev", "test")) {
			MockEnvironment env = ready();
			env.setActiveProfiles("prod", other);
			assertThat(problems(env)).singleElement()
				.asString()
				.contains("spring.profiles.active")
				.contains(other);
		}
		MockEnvironment prodOnly = ready();
		prodOnly.setActiveProfiles("prod");
		assertThat(problems(prodOnly)).isEmpty();
	}

	@Test
	void anEnabledGatewayMustNotUseTheSandbox() {
		assertThat(only("app.payments.sslcommerz.base-url", "https://sandbox.sslcommerz.com")).contains("sslcommerz.base-url")
			.contains("sandbox")
			.doesNotContain("sandbox.sslcommerz.com");
		// The shipped default when no address is set at all.
		assertThat(only("app.payments.sslcommerz.base-url", "")).contains("sslcommerz.base-url");
		// A disabled gateway is not checked: its default address is never called.
		assertThat(problems(ready().withProperty("app.payments.sslcommerz.enabled", "false")
			.withProperty("app.payments.sslcommerz.base-url", "https://sandbox.sslcommerz.com"))).isEmpty();
	}

	@Test
	void cashOnDeliveryAloneIsAWarningNotARefusal() {
		MockEnvironment codOnly = ready().withProperty("app.payments.sslcommerz.enabled", "false");
		assertThat(problems(codOnly)).isEmpty();
		assertThat(ProductionReadinessCheck.warnings(codOnly)).singleElement()
			.asString()
			.contains("cash on delivery");
		// A manual receiving account is enough.
		assertThat(ProductionReadinessCheck.warnings(codOnly
			.withProperty("app.payments.manual.accounts[0].account-number", "01700000000"))).isEmpty();
	}

	@Test
	void theCheckRunsOnlyForTheProductionWebApplication() {
		ApplicationContextRunner runner = new ApplicationContextRunner()
			.withUserConfiguration(ProductionReadinessCheck.class)
			.withPropertyValues("app.security.allowed-origins[0]=http://localhost:4200");

		runner.withInitializer(c -> c.getEnvironment().setActiveProfiles("prod"))
			.run(context -> assertThat(context).hasFailed()
				.getFailure()
				.hasMessageContaining("Production configuration is not ready")
				.hasMessageContaining("app.security.allowed-origins"));
		// The operator command serves no web traffic.
		runner.withInitializer(c -> c.getEnvironment().setActiveProfiles("prod", "provision-admin"))
			.run(context -> assertThat(context).hasNotFailed().doesNotHaveBean(ProductionReadinessCheck.class));
		runner.withInitializer(c -> c.getEnvironment().setActiveProfiles("dev"))
			.run(context -> assertThat(context).hasNotFailed().doesNotHaveBean(ProductionReadinessCheck.class));
	}

	// ------------------------------------------------------------------ SMS mode (ADR-0034)

	/** Production with SMS explicitly disabled: no SMS provider settings, no advance payment. */
	private static MockEnvironment disabled() {
		return ready().withProperty("app.notifications.sms.mode", "disabled")
			.withProperty("app.notifications.sms.ssl-wireless.enabled", "false")
			.withProperty("app.notifications.sms.ssl-wireless.api-token", "")
			.withProperty("app.notifications.sms.ssl-wireless.sender-id", "")
			.withProperty("app.payments.sslcommerz.enabled", "false");
	}

	@Test
	void anExplicitlyDisabledSmsConfigurationIsReadyAndSaysSo() {
		assertThat(problems(disabled())).isEmpty();
		assertThat(ProductionReadinessCheck.warnings(disabled())).hasSize(2)
			.anySatisfy(warning -> assertThat(warning).contains("SMS notices are disabled", "SKIPPED", "ADR-0034"))
			.anySatisfy(warning -> assertThat(warning).contains("cash on delivery"));
		// The warning names the mode, never a credential.
		assertThat(String.join("\n", ProductionReadinessCheck.warnings(disabled()))).doesNotContain(SMS_TOKEN);
		// Spelling and case of the explicit setting do not matter.
		assertThat(problems(disabled().withProperty("app.notifications.sms.mode", " Disabled ")))
			.isEmpty();
	}

	@Test
	void missingSmsSettingsNeverSelectTheDisabledMode() {
		// The shipped default and a blank value both mean ssl-wireless, so production still refuses.
		for (String mode : List.of("", "  ", "ssl-wireless", "SSL-WIRELESS")) {
			MockEnvironment env = ready().withProperty("app.notifications.sms.mode", mode)
				.withProperty("app.notifications.sms.ssl-wireless.enabled", "false");
			assertThat(problems(env)).as("mode '%s'", mode)
				.singleElement()
				.asString()
				.contains("ssl-wireless.enabled", "app.notifications.sms.mode");
		}
		for (String missing : List.of("api-token", "sender-id")) {
			assertThat(problems(ready().withProperty("app.notifications.sms.ssl-wireless." + missing, "")))
				.singleElement()
				.asString()
				.contains(missing);
		}
		// Without the setting at all, as a deployment that never heard of it.
		assertThat(problems(ready())).isEmpty();
		// An explicit ssl-wireless is the same as the default.
		assertThat(problems(ready().withProperty("app.notifications.sms.mode", "ssl-wireless")))
			.isEmpty();
	}

	@Test
	void anUnknownSmsModeIsRefusedNotTreatedAsDisabledOrEnabled() {
		for (String mode : List.of("disable", "off", "none", "true", "false", "ssl_wireless", "sslwireless", "fake")) {
			List<String> problems = problems(ready().withProperty("app.notifications.sms.mode", mode));
			assertThat(problems).as("mode '%s'", mode)
				.singleElement()
				.asString()
				.contains("app.notifications.sms.mode", "ssl-wireless or disabled")
				.doesNotContain("'" + mode + "'");
			// Even when no credentials are set it is the mode that is reported, and nothing is disabled.
			assertThat(problems(disabled().withProperty("app.notifications.sms.mode", mode)))
				.as("mode '%s' without credentials", mode)
				.singleElement()
				.asString()
				.contains("app.notifications.sms.mode");
		}
		assertThat(ProductionReadinessCheck.warnings(disabled().withProperty("app.notifications.sms.mode", "disable")))
			.noneMatch(warning -> warning.contains("SMS notices are disabled"));
	}

	@Test
	void eachSettingThatContradictsDisabledSmsIsRefusedOnItsOwn() {
		assertThat(disabledWith("app.notifications.sms.ssl-wireless.enabled", "true"))
			.contains("ssl-wireless.enabled", "choose one SMS mode");
		assertThat(disabledWith("app.notifications.sms.ssl-wireless.api-token", SMS_TOKEN)).contains("api-token")
			.doesNotContain(SMS_TOKEN);
		assertThat(disabledWith("app.notifications.sms.ssl-wireless.sender-id", "BAKEDBROWN")).contains("sender-id")
			.doesNotContain("BAKEDBROWN");
		assertThat(disabledWith("app.payments.sslcommerz.enabled", "true")).contains("sslcommerz.enabled", "cash on delivery");
		assertThat(disabledWith("app.payments.manual.accounts[0].account-number", "01700000000"))
			.contains("app.payments.manual.accounts", "cash on delivery")
			.doesNotContain("01700000000");
		// All together: five problems, one list.
		MockEnvironment everything = disabled().withProperty("app.notifications.sms.ssl-wireless.enabled", "true")
			.withProperty("app.notifications.sms.ssl-wireless.api-token", SMS_TOKEN)
			.withProperty("app.notifications.sms.ssl-wireless.sender-id", "BAKEDBROWN")
			.withProperty("app.payments.sslcommerz.enabled", "true")
			.withProperty("app.payments.manual.accounts[0].account-number", "01700000000");
		assertThat(problems(everything)).hasSize(5);
	}

	@Test
	void unrelatedProductionSafeguardsStayEnforcedWhenSmsIsDisabled() {
		// Every development default is still refused, except the SMS rule that disabled mode replaces.
		assertThat(problems(developmentDefaults().withProperty("app.notifications.sms.mode", "disabled"))).hasSize(7);
		assertThat(String.join("\n", problems(developmentDefaults().withProperty("app.notifications.sms.mode", "disabled"))))
			.contains("app.security.allowed-origins", "app.security.secure-cookies", "allow-ephemeral-key",
					"online.return-url", "online.api-base-url", "proof-storage.directory", "jwt.private-key")
			.doesNotContain("app.notifications.sms");
		MockEnvironment withDev = disabled();
		withDev.setActiveProfiles("prod", "dev");
		assertThat(problems(withDev)).singleElement().asString().contains("spring.profiles.active");
		assertThat(problems(disabled().withProperty("app.security.secure-cookies", "false")))
			.singleElement()
			.asString()
			.contains("secure-cookies");
	}

	private static String disabledWith(String property, String value) {
		List<String> problems = problems(disabled().withProperty(property, value));
		assertThat(problems).as("problems with %s", property).hasSize(1);
		return problems.get(0);
	}

	private static String only(String property, String value) {
		List<String> problems = problems(ready().withProperty(property, value));
		assertThat(problems).as("problems with %s", property).hasSize(1);
		return problems.get(0);
	}

}
