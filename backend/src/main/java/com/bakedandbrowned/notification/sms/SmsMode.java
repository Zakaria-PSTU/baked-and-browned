package com.bakedandbrowned.notification.sms;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

import org.jspecify.annotations.Nullable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.core.env.Environment;

/**
 * How customer SMS notices are handled in this deployment: {@code app.notifications.sms.mode}
 * (ADR-0034).
 * <ul>
 * <li>{@link #SSL_WIRELESS} (the default): notices are sent through an {@link SmsSender}: the SSL
 * Wireless adapter in production, the fake one in dev and test. Production refuses to start
 * without the adapter's credentials (ADR-0016, ADR-0027, ADR-0030).</li>
 * <li>{@link #DISABLED}: no SMS is sent, ever. Each notice is recorded as SKIPPED with the reason
 * SMS_DISABLED, and only cash on delivery is offered. It is chosen explicitly: a missing or blank
 * setting means {@code ssl-wireless}, never this.</li>
 * </ul>
 * The rules here look only at settings, so the production readiness check can apply them before
 * any bean exists, and the application applies the same ones when it starts.
 */
public enum SmsMode {

	SSL_WIRELESS("ssl-wireless"), DISABLED("disabled");

	/** The setting that selects the mode. */
	public static final String PROPERTY = "app.notifications.sms.mode";

	private final String setting;

	SmsMode(String setting) {
		this.setting = setting;
	}

	/** The value written in configuration. */
	public String setting() {
		return setting;
	}

	/**
	 * The mode a setting names; absent or blank means {@link #SSL_WIRELESS} (the secure default),
	 * and null means the value is not a mode (for example a misspelling of {@code disabled}).
	 */
	public static @Nullable SmsMode parse(@Nullable String value) {
		if (value == null || value.isBlank()) {
			return SSL_WIRELESS;
		}
		String normalized = value.strip().toLowerCase(Locale.ROOT);
		for (SmsMode mode : values()) {
			if (mode.setting.equals(normalized)) {
				return mode;
			}
		}
		return null;
	}

	/** The configured mode; throws if the setting is not one. Never echoes the value. */
	public static SmsMode of(Environment environment) {
		SmsMode mode = parse(environment.getProperty(PROPERTY));
		if (mode == null) {
			throw new IllegalStateException(invalidValue());
		}
		return mode;
	}

	static String invalidValue() {
		return PROPERTY + " (APP_NOTIFICATIONS_SMS_MODE) must be ssl-wireless or disabled";
	}

	/**
	 * Settings that contradict the configured mode, for startup to refuse; empty when consistent.
	 * Names settings, never their values.
	 * <p>
	 * An invalid mode is the only problem reported for it. In {@code disabled} mode: a second SMS
	 * provider setting (enabled, or a token or sender id left behind), the SSLCommerz gateway, and
	 * manual transfer accounts all contradict the choice, because checkout then offers cash on
	 * delivery only (ADR-0034).
	 */
	public static List<String> conflicts(Environment environment) {
		SmsMode mode = parse(environment.getProperty(PROPERTY));
		List<String> problems = new ArrayList<>();
		if (mode == null) {
			problems.add(invalidValue());
			return problems;
		}
		if (mode != DISABLED) {
			return problems;
		}
		Binder binder = Binder.get(environment);
		if (binder.bind("app.notifications.sms.ssl-wireless.enabled", Boolean.class).orElse(false)) {
			problems.add("app.notifications.sms.ssl-wireless.enabled must not be true while " + PROPERTY
					+ " is disabled: choose one SMS mode");
		}
		if (isSet(environment, "app.notifications.sms.ssl-wireless.api-token")) {
			problems.add("app.notifications.sms.ssl-wireless.api-token (APP_NOTIFICATIONS_SMS_SSL_WIRELESS_API_TOKEN) "
					+ "must not be set while " + PROPERTY + " is disabled: remove it, or choose ssl-wireless");
		}
		if (isSet(environment, "app.notifications.sms.ssl-wireless.sender-id")) {
			problems.add("app.notifications.sms.ssl-wireless.sender-id (APP_NOTIFICATIONS_SMS_SSL_WIRELESS_SENDER_ID) "
					+ "must not be set while " + PROPERTY + " is disabled: remove it, or choose ssl-wireless");
		}
		if (binder.bind("app.payments.sslcommerz.enabled", Boolean.class).orElse(false)) {
			problems.add("app.payments.sslcommerz.enabled must not be true while " + PROPERTY
					+ " is disabled: only cash on delivery is offered without SMS notices");
		}
		if (binder.bind("app.payments.manual.accounts[0].account-number", String.class).isBound()) {
			problems.add("app.payments.manual.accounts must be empty while " + PROPERTY
					+ " is disabled: only cash on delivery is offered without SMS notices");
		}
		return problems;
	}

	private static boolean isSet(Environment environment, String name) {
		String value = environment.getProperty(name);
		return value != null && !value.isBlank();
	}

}
