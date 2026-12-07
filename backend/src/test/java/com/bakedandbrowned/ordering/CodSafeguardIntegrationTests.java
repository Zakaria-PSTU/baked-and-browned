package com.bakedandbrowned.ordering;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.UUID;

import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.ResultActions;

import com.bakedandbrowned.common.web.ApiException;
import com.bakedandbrowned.ordering.dto.OrderDtos.PlaceOrderRequest;
import com.bakedandbrowned.ordering.service.OrderPlacementService;

/**
 * ADR-0036: the cash-on-delivery amount and active-order limits, and the staff confirmation note
 * before preparation. The cookie box is 600.00 and Dhanmondi delivery 60.00.
 */
@TestPropertySource(properties = { "app.orders.cod.max-total=3000", "app.orders.cod.max-active-orders=2" })
class CodSafeguardIntegrationTests extends CheckoutIntegrationTest {

	@Autowired
	private OrderPlacementService placement;

	@Test
	void theTotalIncludingDeliveryMayReachTheLimitButNotPassIt() throws Exception {
		String customer = bearer("CUSTOMER");
		jdbc.update("UPDATE products SET base_price = 2940.01 WHERE id = ?", cookies);
		place(customer, order(UUID.randomUUID(), "COD", slot, line(cookies, 1))).andExpect(status().isConflict())
			.andExpect(jsonPath("$.code").value("COD_TOTAL_LIMIT_EXCEEDED"));
		assertNothingWritten();

		jdbc.update("UPDATE products SET base_price = 2940.00 WHERE id = ?", cookies);
		place(customer, order(UUID.randomUUID(), "COD", slot, line(cookies, 1))).andExpect(status().isCreated())
			.andExpect(jsonPath("$.total").value(3000.00));
	}

	@Test
	void otherPaymentMethodsAreNotLimited() throws Exception {
		String customer = bearer("CUSTOMER");
		placeOrder(customer, "COD", slot, line(cookies, 1));
		placeOrder(customer, "COD", slot, line(cookies, 1));
		// 3 fudge boxes: 3810.00, over the cash limit, from an account at the active limit.
		placeOrder(customer, "MANUAL", slot, line(fudge, 3, six));
	}

	@Test
	void aThirdActiveOrderIsRefusedWithoutSideEffectsUntilOneIsCancelled() throws Exception {
		String customer = bearer("CUSTOMER");
		UUID first = placeOrder(customer, "COD", slot, line(cookies, 1));
		UUID second = placeOrder(customer, "COD", slot, line(cookies, 1));
		for (String active : List.of("PREPARING", "READY", "OUT_FOR_DELIVERY")) {
			jdbc.update("UPDATE orders SET status = ?::order_status WHERE id = ?", active, second);
			place(customer, order(UUID.randomUUID(), "COD", slot, line(fudge, 1, six)))
				.andExpect(status().isConflict())
				.andExpect(jsonPath("$.code").value("COD_ACTIVE_ORDER_LIMIT_REACHED"));
		}
		assertThat(count("orders")).isEqualTo(2);
		assertThat(count("payments")).isEqualTo(2);
		assertThat(count("slot_reservations")).isEqualTo(2);
		assertThat(count("inventory_reservations")).isZero();
		assertThat(count("outbox_events")).isEqualTo(2);
		assertThat(reservedUnits(slot)).isEqualTo(2);
		assertThat(reservedStock(chocolate)).isEqualByComparingTo("0");
		// Another account has its own allowance.
		placeOrder(bearer("CUSTOMER"), "COD", slot, line(cookies, 1));

		cancel(customer, first, null).andExpect(status().isOk());
		placeOrder(customer, "COD", slot, line(cookies, 1));
	}

	@Test
	void concurrentDifferentOrdersFromOneAccountStopAtTheLimit() throws Exception {
		UUID customer = userIdOf(bearer("CUSTOMER"));

		List<String> outcomes = race(6, i -> () -> attempt(customer,
				parse(order(UUID.randomUUID(), "COD", slot, line(cookies, 1)))));

		assertThat(outcomes).filteredOn("COD_ACTIVE_ORDER_LIMIT_REACHED"::equals).hasSize(4);
		assertThat(count("orders")).isEqualTo(2);
		assertThat(reservedUnits(slot)).isEqualTo(2);
	}

	@Test
	void concurrentCopiesOfTheOrderThatFillsTheLimitAllReturnIt() throws Exception {
		String bearer = bearer("CUSTOMER");
		UUID customer = userIdOf(bearer);
		placeOrder(bearer, "COD", slot, line(cookies, 1));
		UUID key = UUID.randomUUID();
		PlaceOrderRequest request = parse(order(key, "COD", slot, line(cookies, 1)));

		List<String> outcomes = race(6, i -> () -> attempt(customer, request));

		assertThat(outcomes).containsOnly(outcomes.get(0));
		assertThat(count("orders")).isEqualTo(2);
		// At the limit the same key still replays, and a different body is still refused as such.
		place(bearer, order(key, "COD", slot, line(cookies, 1))).andExpect(status().isCreated());
		place(bearer, order(key, "COD", slot, line(cookies, 2))).andExpect(status().isUnprocessableContent())
			.andExpect(jsonPath("$.code").value("IDEMPOTENCY_KEY_REUSED"));
	}

	@Test
	void preparingACashOrderNeedsAConfirmationNoteBeforeAnythingIsConsumed() throws Exception {
		String admin = bearer("ADMIN");
		UUID orderId = placeOrder(bearer("CUSTOMER"), "COD", slot, line(fudge, 1, six));

		for (String blank : new String[] { null, "   " }) {
			prepare(admin, orderId, blank).andExpect(status().isUnprocessableContent())
				.andExpect(jsonPath("$.code").value("CUSTOMER_CONFIRMATION_REQUIRED"));
		}
		assertThat(orderStatus(orderId)).isEqualTo("CONFIRMED");
		assertThat(column(chocolate, "on_hand")).isEqualByComparingTo("1000");
		assertThat(stockReservationStatuses(orderId)).containsExactly("CONFIRMED");
		assertThat(count("audit_events")).isZero();

		prepare(admin, orderId, "Called, customer confirmed").andExpect(status().isOk());
		assertThat(column(chocolate, "on_hand")).isEqualByComparingTo("900");
		assertThat(jdbc.queryForObject(
				"SELECT reason FROM order_status_history WHERE order_id = ? AND to_status = 'PREPARING'", String.class,
				orderId)).isEqualTo("Called, customer confirmed");
		assertThat(jdbc.queryForObject("SELECT reason FROM audit_events WHERE entity_id = ?", String.class, orderId))
			.isEqualTo("Called, customer confirmed");
	}

	@Test
	void preparingAPaidTransferOrderNeedsNoNote() throws Exception {
		UUID orderId = placeOrder(bearer("CUSTOMER"), "MANUAL", slot, line(fudge, 1, six));
		jdbc.update("UPDATE orders SET status = 'CONFIRMED' WHERE id = ?", orderId);
		jdbc.update("UPDATE inventory_reservations SET status = 'CONFIRMED' WHERE order_id = ?",
				orderId);

		prepare(bearer("ADMIN"), orderId, null).andExpect(status().isOk());
	}

	private void assertNothingWritten() {
		assertThat(count("orders")).isZero();
		assertThat(count("payments")).isZero();
		assertThat(count("slot_reservations")).isZero();
		assertThat(count("outbox_events")).isZero();
		assertThat(reservedUnits(slot)).isZero();
	}

	/** The order id placed or replayed, or the error code. */
	private String attempt(UUID customer, PlaceOrderRequest request) {
		try {
			return placement.place(customer, request).orderId().toString();
		}
		catch (ApiException ex) {
			return ex.code();
		}
	}

	private ResultActions prepare(String admin, UUID orderId, @Nullable String reason) throws Exception {
		String body = reason == null ? "{\"status\":\"PREPARING\"}"
				: "{\"status\":\"PREPARING\",\"reason\":\"" + reason + "\"}";
		return mockMvc.perform(patch("/api/v1/admin/orders/{id}/status", orderId).header(HttpHeaders.AUTHORIZATION, admin)
			.contentType(MediaType.APPLICATION_JSON)
			.content(body));
	}

}
