package com.bakedandbrowned.notification.sms;

import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;

/**
 * Registers the configured {@link SmsMode} and refuses contradictory settings (ADR-0034). Production
 * applies the same rules earlier, before any bean exists (ADR-0030); this keeps them true in every
 * profile.
 */
@Configuration(proxyBeanMethods = false)
public class SmsModeConfiguration {

	private static final Logger log = LoggerFactory.getLogger(SmsModeConfiguration.class);

	@Bean
	SmsMode smsMode(Environment environment) {
		List<String> problems = SmsMode.conflicts(environment);
		if (!problems.isEmpty()) {
			throw new IllegalStateException(
					"SMS configuration is contradictory (ADR-0034):\n - " + String.join("\n - ", problems));
		}
		SmsMode mode = SmsMode.of(environment);
		if (mode == SmsMode.DISABLED) {
			log.info("SMS notices are disabled ({}=disabled): no SMS is sent, and each notice is recorded as SKIPPED",
					SmsMode.PROPERTY);
		}
		return mode;
	}

}
