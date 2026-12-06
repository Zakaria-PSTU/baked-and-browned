package com.bakedandbrowned.notification.service;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Duration;
import java.util.Map;
import java.util.UUID;

import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import com.bakedandbrowned.common.outbox.OutboxMessage;
import com.bakedandbrowned.notification.service.OrderNotices.Kind;
import com.bakedandbrowned.notification.service.OrderNotices.OrderFacts;
import com.bakedandbrowned.notification.sms.SmsMode;
import com.bakedandbrowned.notification.sms.SmsSender;
import com.bakedandbrowned.notification.sms.SmsSender.SmsDeliveryException;
import com.bakedandbrowned.notification.sms.SmsSender.SmsMessage;
import com.bakedandbrowned.notification.sms.SmsSender.SmsRejectedException;

/**
 * Sends the SMS notice for one order event to the account holder's phone (not the delivery
 * contact, who may be a gift recipient).
 * <p>
 * Idempotent per outbox event: the first attempt records the notice (recipient and text fixed from
 * then on) under {@code UNIQUE (outbox_event_id, channel)}; a notice already SENT is never sent
 * again. Each statement autocommits and no lock is held while the provider is called.
 * <p>
 * A notice can also end unsent (ADR-0027), which completes its outbox event: FAILED when the
 * provider rejects it permanently, EXPIRED when it was not sent within {@link #MAX_AGE} of its
 * event. Every other provider failure is retried by the outbox, with the same text and key.
 * <p>
 * With SMS explicitly disabled (ADR-0034) nothing is sent and no provider is called: the notice is
 * recorded as SKIPPED (reason SMS_DISABLED) in one statement, and the outbox event completes only
 * once that statement has committed. A failure to record it propagates, so the outbox retries; a
 * redelivered event finds the SKIPPED notice and does nothing. A notice recorded PENDING while SMS
 * was still on is ended as SKIPPED the same way, so it is never sent after the switch or later.
 */
// Not in the provision-admin command (ADR-0024): it sends no notices, so it needs no SmsSender.
@Profile("!provision-admin")
@Service
public class OrderNotificationDelivery {

	private static final Logger log = LoggerFactory.getLogger(OrderNotificationDelivery.class);

	/** A notice not sent within this time of its outbox event is no longer sent (ADR-0027). */
	public static final Duration MAX_AGE = Duration.ofHours(24);

	/** Fits {@code notifications.failure_code}. */
	static final int MAX_CODE_LENGTH = 40;

	private final JdbcTemplate jdbc;

	/** Null exactly when SMS is disabled: there is then no sender to call. */
	private final @Nullable SmsSender sms;

	public OrderNotificationDelivery(JdbcTemplate jdbc, SmsMode mode, ObjectProvider<SmsSender> senders) {
		this.jdbc = jdbc;
		if (mode == SmsMode.DISABLED) {
			if (senders.getIfAvailable() != null) {
				// Unreachable through configuration (the fake and the adapter both stand down); a guard
				// so that disabled can never coexist with a sender that could be called.
				throw new IllegalStateException("SMS is disabled but an SmsSender is registered");
			}
			this.sms = null;
		}
		else {
			// Fails at startup, as constructor injection did, when no sender exists.
			this.sms = senders.getObject();
		}
	}

	/**
	 * @throws SmsDeliveryException if the provider failed; the outbox retries the event later and
	 * the same notice is resent
	 */
	public void deliver(OutboxMessage event, Kind kind) throws SmsDeliveryException {
		SmsSender sms = this.sms;
		if (sms == null) {
			skip(event, kind);
			return;
		}
		Map<String, Object> notice = existing(event).orElseGet(() -> {
			record(event, kind);
			return existing(event).orElseThrow();
		});
		String status = (String) notice.get("status");
		if (!"PENDING".equals(status)) {
			// SENT, FAILED or EXPIRED: final, never sent (again).
			log.debug("Notice for {} already {}", event, status);
			return;
		}
		UUID noticeId = (UUID) notice.get("id");
		if (tooOld(event)) {
			end(sms, noticeId, "EXPIRED", "EXPIRED");
			log.warn("Notice {} for {} expired unsent after {}", noticeId, event, MAX_AGE);
			return;
		}
		jdbc.update("UPDATE notifications SET attempts = attempts + 1 WHERE id = ?", noticeId);
		String providerMessageId;
		try {
			providerMessageId = sms
				.send(new SmsMessage(noticeId, (String) notice.get("recipient"), (String) notice.get("body")));
		}
		catch (SmsRejectedException ex) {
			end(sms, noticeId, "FAILED", ex.code());
			log.warn("Notice {} for {} rejected by {} with code {}; not retried", noticeId, event, sms.provider(),
					ex.code());
			return;
		}
		jdbc.update("""
				UPDATE notifications SET status = 'SENT', provider = ?, provider_message_id = ?, sent_at = now()
				WHERE id = ? AND status = 'PENDING'""", sms.provider(), providerMessageId, noticeId);
	}

	/** Older than {@link #MAX_AGE}, counted from the outbox event, so a stalled outbox does not reset it. */
	private boolean tooOld(OutboxMessage event) {
		Boolean old = jdbc.query(
				"SELECT created_at < now() - make_interval(secs => ?) FROM outbox_events WHERE id = ?",
				rs -> rs.next() ? rs.getBoolean(1) : Boolean.FALSE, MAX_AGE.toSeconds(), event.id());
		return Boolean.TRUE.equals(old);
	}

	private void end(SmsSender sms, UUID noticeId, String status, String code) {
		String provider = sms.provider();
		String shortCode = code.length() <= MAX_CODE_LENGTH ? code : code.substring(0, MAX_CODE_LENGTH);
		jdbc.update("""
				UPDATE notifications SET status = ?::notification_status, failed_at = now(), failure_code = ?, provider = ?
				WHERE id = ? AND status = 'PENDING'""", status, shortCode, provider, noticeId);
	}

	/** SMS is disabled: ends the notice as SKIPPED without calling anyone (ADR-0034). */
	private void skip(OutboxMessage event, Kind kind) {
		Map<String, Object> notice = existing(event).orElse(null);
		if (notice == null) {
			if (recordSkipped(event, kind)) {
				log.debug("Notice for {} skipped: SMS is disabled", event);
				return;
			}
			// Another run recorded it between the read and the insert.
			notice = existing(event).orElseThrow();
		}
		if ("PENDING".equals(notice.get("status"))) {
			jdbc.update("""
					UPDATE notifications SET status = 'SKIPPED', skipped_at = now(), skip_reason = 'SMS_DISABLED'
					WHERE id = ? AND status = 'PENDING'""", notice.get("id"));
			log.debug("Pending notice for {} skipped: SMS is disabled", event);
		}
		// SENT, FAILED, EXPIRED or SKIPPED already: final, left as it is.
	}

	private java.util.Optional<Map<String, Object>> existing(OutboxMessage event) {
		return jdbc.queryForList("""
				SELECT id, status::text AS status, recipient, body FROM notifications
				WHERE outbox_event_id = ? AND channel = 'SMS'""", event.id()).stream().findFirst();
	}

	/** First attempt: fixes recipient and text. A concurrent first attempt for the same event loses quietly. */
	private void record(OutboxMessage event, Kind kind) {
		Draft draft = draft(event, kind);
		jdbc.update("""
				INSERT INTO notifications (outbox_event_id, order_id, user_id, kind, channel, recipient, body)
				VALUES (?, ?, ?, ?, 'SMS', ?, ?)
				ON CONFLICT ON CONSTRAINT uq_notification_event_channel DO NOTHING""", event.id(), draft.orderId(),
				draft.userId(), kind.name(), draft.phone(), draft.text());
	}

	/**
	 * Records the notice as SKIPPED in one statement: the text that would have been sent is kept for
	 * staff, nothing says it was sent.
	 * @return false if a notice for the event already exists (a concurrent run won)
	 */
	private boolean recordSkipped(OutboxMessage event, Kind kind) {
		Draft draft = draft(event, kind);
		return jdbc.update("""
				INSERT INTO notifications (outbox_event_id, order_id, user_id, kind, channel, recipient, body, status,
				                           skipped_at, skip_reason)
				VALUES (?, ?, ?, ?, 'SMS', ?, ?, 'SKIPPED', now(), 'SMS_DISABLED')
				ON CONFLICT ON CONSTRAINT uq_notification_event_channel DO NOTHING""", event.id(), draft.orderId(),
				draft.userId(), kind.name(), draft.phone(), draft.text()) == 1;
	}

	private record Draft(UUID orderId, UUID userId, String phone, String text) {
	}

	private Draft draft(OutboxMessage event, Kind kind) {
		// Order events carry the order id; refund events the refund id, which names its order and amount.
		UUID orderId = event.aggregateId();
		BigDecimal refundAmount = null;
		if (kind == Kind.REFUND_COMPLETED) {
			Map<String, Object> refund = jdbc.queryForMap("SELECT order_id, amount FROM refunds WHERE id = ?",
					event.aggregateId());
			orderId = (UUID) refund.get("order_id");
			refundAmount = (BigDecimal) refund.get("amount");
		}
		Map<String, Object> order = jdbc.queryForMap("""
				SELECT o.order_number, o.user_id, o.payment_method::text AS payment_method, o.total_amount,
				       o.status::text AS status, o.expires_at, s.start_at, s.end_at, u.phone,
				       (SELECT r.amount FROM refunds r WHERE r.order_id = o.id AND r.status = 'REQUESTED'
				        ORDER BY r.created_at DESC LIMIT 1) AS refund_amount
				FROM orders o
				JOIN delivery_slots s ON s.id = o.delivery_slot_id
				JOIN users u ON u.id = o.user_id
				WHERE o.id = ?""", orderId);
		return new Draft(orderId, (UUID) order.get("user_id"), (String) order.get("phone"),
				OrderNotices.text(kind, facts(kind, order, refundAmount)));
	}

	private static OrderFacts facts(Kind kind, Map<String, Object> order, @Nullable BigDecimal refundAmount) {
		// The payment deadline only matters while the order is still waiting for it.
		Timestamp expires = (Timestamp) order.get("expires_at");
		boolean awaitingPayment = kind == Kind.ORDER_RECEIVED && "PENDING_PAYMENT".equals(order.get("status"))
				&& expires != null;
		return new OrderFacts((String) order.get("order_number"), (String) order.get("payment_method"),
				(BigDecimal) order.get("total_amount"), ((Timestamp) order.get("start_at")).toInstant(),
				((Timestamp) order.get("end_at")).toInstant(), awaitingPayment ? expires.toInstant() : null,
				refundAmount != null ? refundAmount : (BigDecimal) order.get("refund_amount"));
	}

}
