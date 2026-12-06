package com.bakedandbrowned.notification.sms;

import org.springframework.context.annotation.Condition;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.core.type.AnnotatedTypeMetadata;

/**
 * Matches unless SMS is explicitly disabled (ADR-0034), so no sender, not even the fake one, exists
 * in that mode and nothing can send. An invalid mode matches here and is refused by
 * {@link SmsModeConfiguration}, never silently treated as disabled.
 */
class SmsEnabledCondition implements Condition {

	@Override
	public boolean matches(ConditionContext context, AnnotatedTypeMetadata metadata) {
		return SmsMode.parse(context.getEnvironment().getProperty(SmsMode.PROPERTY)) != SmsMode.DISABLED;
	}

}
