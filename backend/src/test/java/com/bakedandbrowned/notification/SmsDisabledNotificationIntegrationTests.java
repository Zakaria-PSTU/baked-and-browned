package com.bakedandbrowned.notification;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;

import com.bakedandbrowned.SmsDisabledIntegrationTest;
import com.bakedandbrowned.common.outbox.OutboxDispatcher;
import com.bakedandbrowned.common.outbox.OutboxHandler;
import com.bakedandbrowned.common.outbox.OutboxMessage;
import com.bakedandbrowned.notification.service.OrderNotices.Kind;
import com.bakedandbrowned.notification.sms.SmsMode;
import com.bakedandbrowned.notification.sms.SmsSender;
import com.bakedandbrowned.ordering.CheckoutIntegrationTest;
import com.bakedandbrowned.ordering.service.OrderEvents;
import com.bakedandbrowned.payment.service.PaymentEvents;

/**
 * Notices with SMS explicitly disabled (ADR-0034), against real PostgreSQL: nothing is sent or
 * pretended to be sent, every notice ends SKIPPED with the reason SMS_DISABLED, the outbox event
 * completes only after that is stored, a failure to store it is retried, and a repeated event
 * changes nothing. The application context here has no SmsSender at all.
 */
@SmsDisabledIntegrationTest
class SmsDisabledNotificationIntegrationTests extends CheckoutIntegrationTest {

	@Autowired
	private OutboxDispatcher dispatcher;

	@Autowired
	private List<OutboxHandler> handlers;

	@Autowired
	private ObjectProvider<SmsSender> senders;

	@Autowired
	private ApplicationContext context;

	@Autowired
	private SmsMode mode;

	@Test
	void noSenderExistsSoNothingCanBeSent() {
		assertThat(mode).isEqualTo(SmsMode.DISABLED);
		assertThat(senders.getIfAvailable()).isNull();
		assertThat(context.getBeansOfType(SmsSender.class)).isEmpty();
	}

	@Test
	void aPlacedOrderIsSkippedNotSentAndItsEventCompletes() throws Exception {
		String customer = bearer("CUSTOMER");
		UUID orderId = placeOrder(customer, "COD", slot, line(fudge, 1, six));
		assertThat(dispatcher.pendingCount()).isEqualTo(1);

		assertThat(dispatcher.dispatchDue()).isEqualTo(1);

		// The event is complete: no backlog, no error, nothing left to retry.
		assertThat(dispatcher.pendingCount()).isZero();
		assertThat(jdbc.queryForMap("SELECT processed_at IS NOT NULL AS done, last_error FROM outbox_events "
				+ "WHERE aggregate_id = ?", orderId)).containsEntry("done", true).containsEntry("last_error", null);
		Map<String, Object> notice = jdbc.queryForMap("""
				SELECT status::text AS status, channel::text AS channel, kind, skip_reason, skipped_at IS NOT NULL AS skipped,
				       provider, provider_message_id, sent_at, failed_at, failure_code, attempts, recipient, body
				FROM notifications WHERE order_id = ?""", orderId);
		assertThat(notice).containsEntry("status", "SKIPPED")
			.containsEntry("channel", "SMS")
			.containsEntry("kind", "ORDER_RECEIVED")
			.containsEntry("skip_reason", "SMS_DISABLED")
			.containsEntry("skipped", true)
			// Never handed to anyone, never failed, never attempted.
			.containsEntry("provider", null)
			.containsEntry("provider_message_id", null)
			.containsEntry("sent_at", null)
			.containsEntry("failed_at", null)
			.containsEntry("failure_code", null)
			.containsEntry("attempts", 0)
			.containsEntry("recipient", jdbc.queryForObject("SELECT phone FROM users WHERE id = ?", String.class,
					userIdOf(customer)));
		// What would have been sent is kept for staff.
		assertThat((String) notice.get("body")).startsWith("Baked & Browned: order " + orderNumber(orderId) + " received.");
		// The order is unaffected.
		assertThat(orderStatus(orderId)).isEqualTo("CONFIRMED");
		assertThat(count("notifications")).isEqualTo(1);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM notifications WHERE status::text = 'SENT'", Integer.class))
			.isZero();
	}

	@Test
	void everyNoticeKindHasAHandlerThatSkipsIt() {
		assertThat(handlers).extracting(OutboxHandler::eventType)
			.containsExactlyInAnyOrder(OrderEvents.PLACED, OrderEvents.CONFIRMED, OrderEvents.DISPATCHED,
					OrderEvents.CANCELLED, OrderEvents.EXPIRED, PaymentEvents.REFUND_COMPLETED);
		assertThat(Kind.values()).hasSize(6);
	}

	@ParameterizedTest
	@EnumSource(Kind.class)
	void everyKindOfNoticeIsRecordedAsSkippedWithoutCallingAnyone(Kind kind) throws Exception {
		UUID orderId = placeOrder(bearer("CUSTOMER"), "COD", slot, line(fudge, 1, six));
		UUID refundId = completedRefund(orderId);
		UUID aggregate = kind == Kind.REFUND_COMPLETED ? refundId : orderId;

		handler(eventType(kind)).handle(new OutboxMessage(UUID.randomUUID(), "TEST", aggregate, eventType(kind), "{}", 1));

		assertThat(jdbc.queryForMap("""
				SELECT status::text AS status, kind, skip_reason, provider, sent_at, attempts
				FROM notifications WHERE order_id = ? AND kind = ?""", orderId, kind.name()))
			.containsEntry("status", "SKIPPED")
			.containsEntry("skip_reason", "SMS_DISABLED")
			.containsEntry("provider", null)
			.containsEntry("sent_at", null)
			.containsEntry("attempts", 0);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM notifications WHERE order_id = ?", Integer.class, orderId))
			.isEqualTo(1);
	}

	@Test
	void aRepeatedEventNeitherDuplicatesNorRewritesTheNotice() throws Exception {
		UUID orderId = placeOrder(bearer("CUSTOMER"), "COD", slot, line(fudge, 1, six));
		OutboxMessage event = event(orderId, OrderEvents.PLACED);
		OutboxHandler handler = handler(OrderEvents.PLACED);

		handler.handle(event);
		Map<String, Object> first = jdbc.queryForMap("SELECT * FROM notifications WHERE order_id = ?", orderId);
		// At-least-once delivery: the lease expired, the process restarted, the event arrives again.
		handler.handle(event);
		handler.handle(new OutboxMessage(event.id(), event.aggregateType(), event.aggregateId(), event.eventType(),
				event.payload(), 3));

		assertThat(count("notifications")).isEqualTo(1);
		assertThat(jdbc.queryForMap("SELECT * FROM notifications WHERE order_id = ?", orderId)).isEqualTo(first);
	}

	@Test
	void aFailureToRecordTheOutcomeLeavesTheEventRetryable() throws Exception {
		refuseNoticeWrites("INSERT");
		UUID orderId;
		try {
			orderId = placeOrder(bearer("CUSTOMER"), "COD", slot, line(fudge, 1, six));

			// The write is refused: the event is not completed, and nothing is half-recorded.
			assertThat(dispatcher.dispatchDue()).isZero();
			assertThat(dispatcher.pendingCount()).isEqualTo(1);
			assertThat(count("notifications")).isZero();
			assertThat(jdbc.queryForObject("SELECT last_error FROM outbox_events WHERE aggregate_id = ?", String.class,
					orderId)).contains("notices refused by the test");
			assertThat(jdbc.queryForObject("SELECT next_attempt_at > now() FROM outbox_events WHERE aggregate_id = ?",
					Boolean.class, orderId)).isTrue();
		}
		finally {
			allowNoticeWrites();
		}

		jdbc.update("UPDATE outbox_events SET next_attempt_at = now() - interval '1 second'");
		assertThat(dispatcher.dispatchDue()).isEqualTo(1);
		assertThat(dispatcher.pendingCount()).isZero();
		assertThat(jdbc.queryForObject("SELECT status::text FROM notifications WHERE order_id = ?", String.class,
				orderId)).isEqualTo("SKIPPED");
		assertThat(count("notifications")).isEqualTo(1);
	}

	@Test
	void aFailureToEndAPendingNoticeLeavesItPendingAndTheEventRetryable() throws Exception {
		UUID orderId = placeOrder(bearer("CUSTOMER"), "COD", slot, line(fudge, 1, six));
		OutboxMessage event = event(orderId, OrderEvents.PLACED);
		pendingNotice(event, orderId, "ORDER_RECEIVED", 1);
		refuseNoticeWrites("UPDATE");
		try {
			assertThat(dispatcher.dispatchDue()).isZero();
			assertThat(jdbc.queryForObject("SELECT status::text FROM notifications WHERE order_id = ?", String.class,
					orderId)).isEqualTo("PENDING");
			assertThat(dispatcher.pendingCount()).isEqualTo(1);
		}
		finally {
			allowNoticeWrites();
		}

		jdbc.update("UPDATE outbox_events SET next_attempt_at = now() - interval '1 second'");
		assertThat(dispatcher.dispatchDue()).isEqualTo(1);
		assertThat(jdbc.queryForObject("SELECT status::text FROM notifications WHERE order_id = ?", String.class,
				orderId)).isEqualTo("SKIPPED");
		assertThat(dispatcher.pendingCount()).isZero();
	}

	@Test
	void aNoticeStillPendingWhenSmsIsDisabledEndsSkippedAndIsNeverSent() throws Exception {
		UUID orderId = placeOrder(bearer("CUSTOMER"), "COD", slot, line(fudge, 1, six));
		OutboxMessage event = event(orderId, OrderEvents.PLACED);
		// Recorded while SMS was on, and tried twice, but not delivered when it was switched off.
		pendingNotice(event, orderId, "ORDER_RECEIVED", 2);
		Map<String, Object> before = jdbc.queryForMap("SELECT recipient, body, attempts, provider FROM notifications");

		assertThat(dispatcher.dispatchDue()).isEqualTo(1);

		assertThat(jdbc.queryForMap("""
				SELECT status::text AS status, skip_reason, recipient, body, attempts, provider, sent_at
				FROM notifications""")).containsEntry("status", "SKIPPED")
			.containsEntry("skip_reason", "SMS_DISABLED")
			.containsEntry("recipient", before.get("recipient"))
			.containsEntry("body", before.get("body"))
			.containsEntry("attempts", 2)
			.containsEntry("provider", null)
			.containsEntry("sent_at", null);
		assertThat(dispatcher.pendingCount()).isZero();
		// Terminal: a redelivery changes nothing.
		handler(OrderEvents.PLACED).handle(event);
		assertThat(jdbc.queryForObject("SELECT status::text FROM notifications", String.class)).isEqualTo("SKIPPED");
	}

	@Test
	void noticesAlreadySentFailedOrExpiredAreLeftAsTheyWere() throws Exception {
		UUID orderId = placeOrder(bearer("CUSTOMER"), "COD", slot, line(fudge, 1, six));
		UUID user = jdbc.queryForObject("SELECT user_id FROM orders WHERE id = ?", UUID.class, orderId);
		String insert = """
				INSERT INTO notifications (outbox_event_id, order_id, user_id, kind, channel, recipient, body)
				VALUES (?, ?, ?, ?, 'SMS', '+8801912345678', 'text')""";
		UUID sent = UUID.randomUUID();
		UUID failed = UUID.randomUUID();
		UUID expired = UUID.randomUUID();
		jdbc.update(insert, sent, orderId, user, "ORDER_CONFIRMED");
		jdbc.update(insert, failed, orderId, user, "ORDER_DISPATCHED");
		jdbc.update(insert, expired, orderId, user, "ORDER_CANCELLED");
		jdbc.update("UPDATE notifications SET status = 'SENT', sent_at = now(), provider = 'sslwireless' "
				+ "WHERE kind = 'ORDER_CONFIRMED'");
		jdbc.update("UPDATE notifications SET status = 'FAILED', failed_at = now(), failure_code = '4025', "
				+ "provider = 'sslwireless' WHERE kind = 'ORDER_DISPATCHED'");
		jdbc.update("UPDATE notifications SET status = 'EXPIRED', failed_at = now(), failure_code = 'EXPIRED', "
				+ "provider = 'sslwireless' WHERE kind = 'ORDER_CANCELLED'");
		String before = jdbc.queryForObject("SELECT jsonb_agg(to_jsonb(n) ORDER BY kind)::text FROM notifications n",
				String.class);

		handler(OrderEvents.CONFIRMED).handle(new OutboxMessage(sent, "ORDER", orderId, OrderEvents.CONFIRMED, "{}", 1));
		handler(OrderEvents.DISPATCHED)
			.handle(new OutboxMessage(failed, "ORDER", orderId, OrderEvents.DISPATCHED, "{}", 1));
		handler(OrderEvents.CANCELLED)
			.handle(new OutboxMessage(expired, "ORDER", orderId, OrderEvents.CANCELLED, "{}", 1));

		assertThat(jdbc.queryForObject("SELECT jsonb_agg(to_jsonb(n) ORDER BY kind)::text FROM notifications n",
				String.class)).isEqualTo(before);
	}

	@Test
	void aRefundAndItsNoticesAreUnaffectedByDisabledSms() throws Exception {
		String customer = bearer("CUSTOMER");
		String admin = bearer("ADMIN");
		UUID orderId = placeOrder(customer, "COD", slot, line(fudge, 1, six));
		// Cash collected, then the customer cancels: a refund is requested by the system.
		jdbc.update("UPDATE payments SET status = 'SUCCEEDED' WHERE order_id = ?", orderId);
		cancel(customer, orderId, null).andExpect(status().isOk());
		UUID refundId = jdbc.queryForObject("SELECT id FROM refunds WHERE order_id = ?", UUID.class, orderId);

		mockMvc.perform(post("/api/v1/admin/refunds/{id}/decision", refundId)
			.header(HttpHeaders.AUTHORIZATION, admin)
			.contentType(MediaType.APPLICATION_JSON)
			.content("{\"decision\":\"APPROVE\",\"note\":\"Cancelled in time\"}")).andExpect(status().isOk());
		mockMvc.perform(post("/api/v1/admin/refunds/{id}/completion", refundId)
			.header(HttpHeaders.AUTHORIZATION, admin)
			.contentType(MediaType.APPLICATION_JSON)
			.content("{\"externalReference\":\"BKASH-RF-1\"}")).andExpect(status().isOk());
		String payment = jdbc.queryForObject("SELECT to_jsonb(p)::text FROM payments p WHERE order_id = ?", String.class,
				orderId);
		String refund = jdbc.queryForObject("SELECT to_jsonb(r)::text FROM refunds r WHERE id = ?", String.class, refundId);

		// received, cancelled and refund-completed events, all delivered.
		assertThat(dispatcher.dispatchDue()).isEqualTo(3);

		assertThat(jdbc.queryForList("SELECT kind || ':' || status::text FROM notifications ORDER BY kind", String.class))
			.containsExactly("ORDER_CANCELLED:SKIPPED", "ORDER_RECEIVED:SKIPPED", "REFUND_COMPLETED:SKIPPED");
		// The refund and payment history is exactly what the workflow wrote.
		assertThat(jdbc.queryForObject("SELECT status::text FROM payments WHERE order_id = ?", String.class, orderId))
			.isEqualTo("REFUNDED");
		assertThat(jdbc.queryForObject("SELECT to_jsonb(p)::text FROM payments p WHERE order_id = ?", String.class,
				orderId)).isEqualTo(payment);
		assertThat(jdbc.queryForObject("SELECT to_jsonb(r)::text FROM refunds r WHERE id = ?", String.class, refundId))
			.isEqualTo(refund);
		assertThat(dispatcher.pendingCount()).isZero();
	}

	@Test
	void theAdminSeesASkippedNoticeApartFromASentOrFailedOne() throws Exception {
		String admin = bearer("ADMIN");
		UUID orderId = placeOrder(bearer("CUSTOMER"), "COD", slot, line(fudge, 1, six));
		UUID user = jdbc.queryForObject("SELECT user_id FROM orders WHERE id = ?", UUID.class, orderId);
		String insert = """
				INSERT INTO notifications (outbox_event_id, order_id, user_id, kind, channel, recipient, body)
				VALUES (gen_random_uuid(), ?, ?, ?, 'SMS', '+8801912345678', 'text with a number 01912345678')""";
		for (String kind : List.of("ORDER_CONFIRMED", "ORDER_DISPATCHED", "ORDER_CANCELLED")) {
			jdbc.update(insert, orderId, user, kind);
		}
		jdbc.update("UPDATE notifications SET status = 'SENT', sent_at = now(), provider = 'sslwireless' "
				+ "WHERE kind = 'ORDER_CONFIRMED'");
		jdbc.update("UPDATE notifications SET status = 'FAILED', failed_at = now(), failure_code = '4025', "
				+ "provider = 'sslwireless' WHERE kind = 'ORDER_DISPATCHED'");
		jdbc.update("UPDATE notifications SET status = 'EXPIRED', failed_at = now(), failure_code = 'EXPIRED', "
				+ "provider = 'sslwireless' WHERE kind = 'ORDER_CANCELLED'");
		dispatcher.dispatchDue();

		String body = mockMvc.perform(get("/api/v1/admin/orders/{id}", orderId).header(HttpHeaders.AUTHORIZATION, admin))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$.notices.length()").value(4))
			.andExpect(jsonPath("$.notices[?(@.kind == 'ORDER_RECEIVED')].status").value("SKIPPED"))
			.andExpect(jsonPath("$.notices[?(@.kind == 'ORDER_RECEIVED')].reason").value("SMS_DISABLED"))
			.andExpect(jsonPath("$.notices[?(@.kind == 'ORDER_CONFIRMED')].status").value("SENT"))
			.andExpect(jsonPath("$.notices[?(@.kind == 'ORDER_DISPATCHED')].status").value("FAILED"))
			.andExpect(jsonPath("$.notices[?(@.kind == 'ORDER_DISPATCHED')].reason").value("4025"))
			.andExpect(jsonPath("$.notices[?(@.kind == 'ORDER_CANCELLED')].status").value("EXPIRED"))
			.andExpect(jsonPath("$.notices[?(@.kind == 'ORDER_RECEIVED')].resolvedAt").isNotEmpty())
			.andReturn()
			.getResponse()
			.getContentAsString();
		// No text and no recipient: personal data the admin order view does not need to repeat.
		assertThat(body).doesNotContain("text with a number", "recipient", "01912345678\"");
		assertThat(json.readTree(body).get("notices").get(0).propertyNames())
			.containsExactlyInAnyOrder("kind", "channel", "status", "createdAt", "resolvedAt", "reason");

		// Customers never see notices; a customer cannot read the admin view at all.
		mockMvc.perform(get("/api/v1/orders/{id}", orderId).header(HttpHeaders.AUTHORIZATION, ownerOf(orderId)))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$.notices").doesNotExist());
		mockMvc.perform(get("/api/v1/admin/orders/{id}", orderId).header(HttpHeaders.AUTHORIZATION, bearer("CUSTOMER")))
			.andExpect(status().isForbidden());
		mockMvc.perform(get("/api/v1/admin/orders/{id}", orderId)).andExpect(status().isUnauthorized());
	}

	@Test
	void theDashboardCountsTodaysSkippedNoticesOnly() throws Exception {
		String admin = bearer("ADMIN");
		mockMvc.perform(get("/api/v1/admin/dashboard/summary").header(HttpHeaders.AUTHORIZATION, admin))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$.skippedNoticesToday").value(0));

		UUID first = placeOrder(bearer("CUSTOMER"), "COD", slot, line(fudge, 1, six));
		assertThat(dispatcher.dispatchDue()).isEqualTo(1);
		// A notice skipped two days ago (Asia/Dhaka) is not today's. A final notice cannot be edited,
		// so it is recorded as it would have been then.
		jdbc.update("""
				INSERT INTO notifications (outbox_event_id, order_id, user_id, kind, channel, recipient, body, status,
				                           skipped_at, skip_reason)
				SELECT gen_random_uuid(), o.id, o.user_id, 'ORDER_CONFIRMED', 'SMS', '+8801912345678', 'older',
				       'SKIPPED', now() - interval '2 days', 'SMS_DISABLED'
				FROM orders o WHERE o.id = ?""", first);
		assertThat(count("notifications")).isEqualTo(2);

		mockMvc.perform(get("/api/v1/admin/dashboard/summary").header(HttpHeaders.AUTHORIZATION, admin))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$.skippedNoticesToday").value(1));
		mockMvc.perform(get("/api/v1/admin/dashboard/summary").header(HttpHeaders.AUTHORIZATION, bearer("CUSTOMER")))
			.andExpect(status().isForbidden());
	}

	@Test
	void customersAndAdminsLearnThatNoSmsIsSent() throws Exception {
		mockMvc.perform(get("/api/v1/notifications/channels").header(HttpHeaders.AUTHORIZATION, bearer("CUSTOMER")))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$.sms").value(false));
		mockMvc.perform(get("/api/v1/notifications/channels").header(HttpHeaders.AUTHORIZATION, bearer("ADMIN")))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$.sms").value(false));
		mockMvc.perform(get("/api/v1/notifications/channels")).andExpect(status().isUnauthorized());
	}

	// ------------------------------------------------------------------ helpers

	private String orderNumber(UUID orderId) {
		return jdbc.queryForObject("SELECT order_number FROM orders WHERE id = ?", String.class, orderId);
	}

	private String ownerOf(UUID orderId) {
		return bearerFor(jdbc.queryForObject("SELECT user_id FROM orders WHERE id = ?", UUID.class, orderId));
	}

	private static String eventType(Kind kind) {
		return switch (kind) {
			case ORDER_RECEIVED -> OrderEvents.PLACED;
			case ORDER_CONFIRMED -> OrderEvents.CONFIRMED;
			case ORDER_DISPATCHED -> OrderEvents.DISPATCHED;
			case ORDER_CANCELLED -> OrderEvents.CANCELLED;
			case ORDER_EXPIRED -> OrderEvents.EXPIRED;
			case REFUND_COMPLETED -> PaymentEvents.REFUND_COMPLETED;
		};
	}

	private OutboxHandler handler(String type) {
		return handlers.stream().filter(h -> h.eventType().equals(type)).findFirst().orElseThrow();
	}

	private OutboxMessage event(UUID orderId, String type) {
		return jdbc.queryForObject("""
				SELECT id, aggregate_type, aggregate_id, event_type, payload::text AS payload FROM outbox_events
				WHERE aggregate_id = ? AND event_type = ?""",
				(rs, row) -> new OutboxMessage(rs.getObject("id", UUID.class), rs.getString("aggregate_type"),
						rs.getObject("aggregate_id", UUID.class), rs.getString("event_type"), rs.getString("payload"), 1),
				orderId, type);
	}

	/** A notice recorded while SMS was still on: PENDING, with its text and recipient fixed. */
	private void pendingNotice(OutboxMessage event, UUID orderId, String kind, int attempts) {
		jdbc.update("""
				INSERT INTO notifications (outbox_event_id, order_id, user_id, kind, channel, recipient, body, attempts)
				SELECT ?, o.id, o.user_id, ?, 'SMS', u.phone, 'Baked & Browned: the text recorded earlier.', ?
				FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?""", event.id(), kind, attempts, orderId);
	}

	/** A COMPLETED refund of a paid order, as an earlier SMS-enabled deployment would have left it. */
	private UUID completedRefund(UUID orderId) {
		jdbc.update("UPDATE payments SET status = 'SUCCEEDED' WHERE order_id = ?", orderId);
		UUID adminId = userIdOf(bearer("ADMIN"));
		return jdbc.queryForObject("""
				INSERT INTO refunds (payment_id, order_id, amount, status, request_reason, requested_by_type, decided_by,
				                     decided_at, decision_note, external_reference, completed_at)
				SELECT p.id, p.order_id, 100.00, 'COMPLETED', 'Earlier refund', 'SYSTEM', ?, now(), 'Approved',
				       'BKASH-RF-9', now()
				FROM payments p WHERE p.order_id = ? RETURNING id""", UUID.class, adminId, orderId);
	}

	/** Makes PostgreSQL refuse every INSERT or UPDATE of a notice until {@link #allowNoticeWrites}. */
	private void refuseNoticeWrites(String operation) {
		jdbc.execute("""
				CREATE OR REPLACE FUNCTION test_refuse_notice_write() RETURNS trigger LANGUAGE plpgsql AS $$
				BEGIN RAISE EXCEPTION 'notices refused by the test'; END $$""");
		jdbc.execute("CREATE TRIGGER trg_test_refuse_notice BEFORE " + operation
				+ " ON notifications FOR EACH ROW EXECUTE FUNCTION test_refuse_notice_write()");
	}

	private void allowNoticeWrites() {
		jdbc.execute("DROP TRIGGER IF EXISTS trg_test_refuse_notice ON notifications");
		jdbc.execute("DROP FUNCTION IF EXISTS test_refuse_notice_write()");
	}

}
