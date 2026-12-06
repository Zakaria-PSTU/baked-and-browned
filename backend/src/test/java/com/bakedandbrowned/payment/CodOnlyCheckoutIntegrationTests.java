package com.bakedandbrowned.payment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.math.BigDecimal;
import java.util.UUID;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;

import com.bakedandbrowned.SmsDisabledIntegrationTest;
import com.bakedandbrowned.ordering.CheckoutIntegrationTest;
import com.bakedandbrowned.ordering.service.OrderPlacementService;
import com.bakedandbrowned.payment.gateway.PaymentGateways;

/**
 * With SMS explicitly disabled (ADR-0034) checkout accepts cash on delivery only, and the backend
 * enforces it: these tests call the API directly, as a browser that ignored the method list would.
 * The fake gateway is present in this context, so the refusal does not rest on a missing adapter.
 */
@SmsDisabledIntegrationTest
class CodOnlyCheckoutIntegrationTests extends CheckoutIntegrationTest {

	@Autowired
	private PaymentGateways gateways;

	@Test
	void onlyCashOnDeliveryIsOffered() throws Exception {
		// An adapter is present, and a receiving account would be too if one were configured.
		assertThat(gateways.active()).isPresent();
		mockMvc.perform(get("/api/v1/payments/methods").header(HttpHeaders.AUTHORIZATION, bearer("CUSTOMER")))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$.available.length()").value(1))
			.andExpect(jsonPath("$.available[0]").value("COD"));
		mockMvc.perform(get("/api/v1/payments/manual-accounts").header(HttpHeaders.AUTHORIZATION, bearer("CUSTOMER")))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$.length()").value(0));
		mockMvc.perform(get("/api/v1/payments/methods")).andExpect(status().isUnauthorized());
	}

	@Test
	void anOnlineOrderSentDirectlyIsRefusedBeforeAnythingIsHeld() throws Exception {
		place(bearer("CUSTOMER"), order(UUID.randomUUID(), "ONLINE", slot, line(fudge, 1, six)))
			.andExpect(status().isConflict())
			.andExpect(jsonPath("$.code").value(OrderPlacementService.ONLINE_PAYMENT_UNAVAILABLE));
		assertNothingWasHeld();
	}

	@Test
	void aManualOrderSentDirectlyIsRefusedBeforeAnythingIsHeld() throws Exception {
		place(bearer("CUSTOMER"), order(UUID.randomUUID(), "MANUAL", slot, line(fudge, 1, six)))
			.andExpect(status().isConflict())
			.andExpect(jsonPath("$.code").value(OrderPlacementService.MANUAL_PAYMENT_UNAVAILABLE));
		assertNothingWasHeld();
	}

	@Test
	void anUnknownMethodIsStillAValidationError() throws Exception {
		place(bearer("CUSTOMER"), order(UUID.randomUUID(), "CHEQUE", slot, line(fudge, 1, six)))
			.andExpect(status().is4xxClientError());
		assertNothingWasHeld();
	}

	@Test
	void noNewGatewaySessionIsOpenedEvenThoughAnAdapterIsPresent() throws Exception {
		UUID orderId = placeOrder(bearer("CUSTOMER"), "COD", slot, line(fudge, 1, six));

		mockMvc.perform(post("/api/v1/payments/{orderId}/initiate", orderId).header(HttpHeaders.AUTHORIZATION,
				ownerOf(orderId)))
			.andExpect(status().isConflict())
			.andExpect(jsonPath("$.code").value(OrderPlacementService.ONLINE_PAYMENT_UNAVAILABLE));
		assertThat(count("payments")).isEqualTo(1);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM payments WHERE provider IS NOT NULL", Integer.class))
			.isZero();
	}

	@Test
	void aCashOnDeliveryOrderIsPlacedConfirmedTrackedAndListed() throws Exception {
		String customer = bearer("CUSTOMER");
		String body = order(UUID.randomUUID(), "COD", slot, line(fudge, 2, six));
		UUID orderId = UUID.fromString(json
			.readTree(place(customer, body).andExpect(status().isCreated())
				.andExpect(jsonPath("$.status").value("CONFIRMED"))
				.andExpect(jsonPath("$.paymentMethod").value("COD"))
				.andReturn()
				.getResponse()
				.getContentAsString())
			.get("orderId")
			.asString());

		// The same reservations as with SMS on: the slot, the stock, one payment awaiting cash.
		assertThat(reservedUnits(slot)).isEqualTo(4);
		assertThat(reservedStock(chocolate)).isEqualByComparingTo(new BigDecimal("200"));
		assertThat(slotReservationStatus(orderId)).isEqualTo("CONFIRMED");
		assertThat(paymentStatus(orderId)).isEqualTo("PENDING");
		assertThat(events(orderId)).containsExactly("order.placed");

		// Confirmation page, tracking and history.
		mockMvc.perform(get("/api/v1/orders/{id}", orderId).header(HttpHeaders.AUTHORIZATION, customer))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$.status").value("CONFIRMED"))
			.andExpect(jsonPath("$.orderNumber").isString())
			.andExpect(jsonPath("$.statusHistory").isArray());
		mockMvc.perform(get("/api/v1/orders").header(HttpHeaders.AUTHORIZATION, customer))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$[0].orderId").value(orderId.toString()));
		// Checkout is idempotent: the same request is the same order.
		String key = jdbc.queryForObject("SELECT idempotency_key::text FROM orders WHERE id = ?", String.class, orderId);
		place(customer, order(UUID.fromString(key), "COD", slot, line(fudge, 2, six))).andExpect(status().isCreated());
		assertThat(count("orders")).isEqualTo(1);
		assertThat(reservedUnits(slot)).isEqualTo(4);
	}

	@Test
	void theAdminPaymentAndRefundScreensStayAvailable() throws Exception {
		String admin = bearer("ADMIN");
		for (String path : new String[] { "/api/v1/admin/payments", "/api/v1/admin/refunds",
				"/api/v1/admin/payment-reconciliation-cases" }) {
			mockMvc.perform(get(path).header(HttpHeaders.AUTHORIZATION, admin)).andExpect(status().isOk());
		}
	}

	private void assertNothingWasHeld() {
		assertThat(count("orders")).isZero();
		assertThat(count("payments")).isZero();
		assertThat(count("outbox_events")).isZero();
		assertThat(reservedUnits(slot)).isZero();
		assertThat(reservedStock(chocolate)).isEqualByComparingTo(BigDecimal.ZERO);
	}

	private String ownerOf(UUID orderId) {
		return bearerFor(jdbc.queryForObject("SELECT user_id FROM orders WHERE id = ?", UUID.class, orderId));
	}

}
