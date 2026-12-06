package com.bakedandbrowned.notification.sms.sslwireless;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.mock.env.MockEnvironment;

import com.bakedandbrowned.notification.sms.FakeSmsSender;
import com.bakedandbrowned.notification.sms.SmsMode;
import com.bakedandbrowned.notification.sms.SmsModeConfiguration;
import com.bakedandbrowned.notification.sms.SmsSender;

import tools.jackson.databind.json.JsonMapper;

/**
 * {@code app.notifications.sms.mode} (ADR-0034) decides which SmsSender beans exist: in
 * {@code disabled} mode none does, not even the fake one, so nothing can send; every other mode
 * behaves as before. Contradictory or unknown settings stop the application.
 */
class SmsModeWiringTest {

	private static final String[] ADAPTER = { "app.notifications.sms.ssl-wireless.enabled=true",
			"app.notifications.sms.ssl-wireless.base-url=https://smsplus.sslwireless.com/api/v3",
			"app.notifications.sms.ssl-wireless.api-token=test-token-not-real",
			"app.notifications.sms.ssl-wireless.sender-id=8809612345678",
			"app.notifications.sms.ssl-wireless.connect-timeout=5s",
			"app.notifications.sms.ssl-wireless.read-timeout=15s" };

	private final ApplicationContextRunner runner = new ApplicationContextRunner()
		.withUserConfiguration(SmsModeConfiguration.class, FakeSmsSender.class, SslWirelessConfiguration.class)
		.withBean(JsonMapper.class, () -> JsonMapper.builder().build());

	@Test
	void theDefaultIsSslWirelessWithTheFakeSenderInDevAndTest() {
		for (String profile : new String[] { "dev", "test" }) {
			runner.withPropertyValues("spring.profiles.active=" + profile)
				.run(context -> assertThat(context).hasNotFailed()
					.getBean(SmsMode.class)
					.isEqualTo(SmsMode.SSL_WIRELESS));
			runner.withPropertyValues("spring.profiles.active=" + profile)
				.run(context -> assertThat(context).hasSingleBean(FakeSmsSender.class).hasSingleBean(SmsSender.class));
		}
		// An explicit ssl-wireless, in any case or with a blank setting, is the same thing.
		for (String value : new String[] { "ssl-wireless", "SSL-WIRELESS", "" }) {
			runner.withPropertyValues("spring.profiles.active=dev", "app.notifications.sms.mode=" + value)
				.run(context -> assertThat(context).hasNotFailed()
					.getBean(SmsMode.class)
					.isEqualTo(SmsMode.SSL_WIRELESS));
		}
	}

	@Test
	void disabledModeRegistersNoSenderAtAll() {
		for (String profile : new String[] { "dev", "test", "prod" }) {
			runner.withPropertyValues("spring.profiles.active=" + profile, "app.notifications.sms.mode=disabled")
				.run(context -> {
					assertThat(context).hasNotFailed();
					assertThat(context.getBean(SmsMode.class)).isEqualTo(SmsMode.DISABLED);
					assertThat(context).doesNotHaveBean(SmsSender.class).doesNotHaveBean(FakeSmsSender.class);
				});
		}
	}

	@Test
	void theFakeSenderStillNeverLoadsInProduction() {
		runner.withPropertyValues("spring.profiles.active=prod")
			.run(context -> assertThat(context).hasNotFailed().doesNotHaveBean(SmsSender.class));
		runner.withPropertyValues("spring.profiles.active=prod", "app.notifications.sms.mode=ssl-wireless")
			.run(context -> assertThat(context).hasNotFailed().doesNotHaveBean(SmsSender.class));
		runner.withPropertyValues("spring.profiles.active=prod", "app.notifications.sms.mode=disabled")
			.run(context -> assertThat(context).hasNotFailed().doesNotHaveBean(SmsSender.class));
		// The only way it could load is prod together with dev or test, which the constructor refuses.
		runner.withPropertyValues("spring.profiles.active=dev,prod").run(context -> assertThat(context).hasFailed());
	}

	@Test
	void theRealAdapterIsStillTheOnlySenderWhenSslWirelessIsSelected() {
		runner.withPropertyValues("spring.profiles.active=prod", "app.notifications.sms.mode=ssl-wireless")
			.withPropertyValues(ADAPTER)
			.run(context -> assertThat(context).hasNotFailed()
				.hasSingleBean(SmsSender.class)
				.getBean(SmsSender.class)
				.isInstanceOf(SslWirelessSmsSender.class));
	}

	@Test
	void disabledModeWithTheRealAdapterEnabledIsRefused() {
		runner.withPropertyValues("spring.profiles.active=prod", "app.notifications.sms.mode=disabled")
			.withPropertyValues(ADAPTER)
			.run(context -> assertThat(context).hasFailed()
				.getFailure()
				.rootCause()
				.hasMessageContaining("ssl-wireless.enabled")
				.hasMessageContaining("choose one SMS mode")
				.message()
				.doesNotContain("test-token-not-real"));
	}

	@Test
	void anUnknownModeStopsTheApplicationInEveryProfile() {
		for (String profile : new String[] { "dev", "test", "prod" }) {
			runner.withPropertyValues("spring.profiles.active=" + profile, "app.notifications.sms.mode=disable")
				.run(context -> assertThat(context).hasFailed()
					.getFailure()
					.rootCause()
					.hasMessageContaining("app.notifications.sms.mode")
					.hasMessageContaining("ssl-wireless or disabled"));
		}
	}

	@Test
	void parseNeverTreatsAnythingButTheWordDisabledAsDisabled() {
		assertThat(SmsMode.parse(null)).isEqualTo(SmsMode.SSL_WIRELESS);
		assertThat(SmsMode.parse("")).isEqualTo(SmsMode.SSL_WIRELESS);
		assertThat(SmsMode.parse("   ")).isEqualTo(SmsMode.SSL_WIRELESS);
		assertThat(SmsMode.parse("ssl-wireless")).isEqualTo(SmsMode.SSL_WIRELESS);
		assertThat(SmsMode.parse("disabled")).isEqualTo(SmsMode.DISABLED);
		assertThat(SmsMode.parse(" DISABLED ")).isEqualTo(SmsMode.DISABLED);
		for (String other : new String[] { "disable", "off", "false", "0", "none", "no", "sms-disabled", "disabled,x" }) {
			assertThat(SmsMode.parse(other)).as(other).isNull();
		}
	}

	@Test
	void contradictionsAreOnlyReportedInDisabledMode() {
		MockEnvironment env = new MockEnvironment().withProperty("app.payments.sslcommerz.enabled", "true")
			.withProperty("app.payments.manual.accounts[0].account-number", "01700000000");
		assertThat(SmsMode.conflicts(env)).isEmpty();
		assertThat(SmsMode.conflicts(env.withProperty("app.notifications.sms.mode", "ssl-wireless"))).isEmpty();
		assertThat(SmsMode.conflicts(env.withProperty("app.notifications.sms.mode", "disabled"))).hasSize(2);
	}

}
