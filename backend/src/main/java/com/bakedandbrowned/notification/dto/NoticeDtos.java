package com.bakedandbrowned.notification.dto;

import java.time.Instant;

import org.jspecify.annotations.Nullable;

/** API shapes for customer notices (contract tags Admin and Notifications). */
public final class NoticeDtos {

	private NoticeDtos() {
	}

	/**
	 * Contract {@code AdminNotice}: what the ADMIN sees of one customer notice. Deliberately without
	 * the recipient and the text, which are personal data (the order already shows the phone).
	 *
	 * @param kind {@code notifications.kind}, e.g. ORDER_RECEIVED
	 * @param channel {@code notifications.channel}, SMS today
	 * @param status PENDING, SENT, FAILED, EXPIRED or SKIPPED (not sent: SMS is disabled, ADR-0034)
	 * @param resolvedAt when it was sent, failed, expired or skipped; null while PENDING
	 * @param reason SMS_DISABLED for SKIPPED, the provider's code (or EXPIRED) for FAILED and EXPIRED
	 */
	public record AdminNotice(String kind, String channel, String status, Instant createdAt,
			@Nullable Instant resolvedAt, @Nullable String reason) {
	}

	/**
	 * Contract {@code NotificationChannels} (v1.9): how the customer is told about an order.
	 *
	 * @param sms false when SMS is disabled (ADR-0034): no SMS is sent, so wording must not promise one
	 */
	public record NotificationChannels(boolean sms) {
	}

}
