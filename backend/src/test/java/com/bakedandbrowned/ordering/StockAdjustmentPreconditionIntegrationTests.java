package com.bakedandbrowned.ordering;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import com.bakedandbrowned.common.value.Quantity;
import com.bakedandbrowned.common.web.ApiException;
import com.bakedandbrowned.inventory.dto.InventoryDtos.InventoryAdjustment;
import com.bakedandbrowned.inventory.service.InventoryAdminService;
import com.bakedandbrowned.ordering.dto.AdminOrderDtos.OrderStatus;
import com.bakedandbrowned.ordering.service.OrderAdminService;

/**
 * ADR-0033: {@code expectedOnHand} on stock adjustments, including against the real consumption an
 * order causes when preparation starts. Fixture: 1000 g of chocolate, 200 g reserved for one order.
 */
class StockAdjustmentPreconditionIntegrationTests extends CheckoutIntegrationTest {

	@Autowired
	private InventoryAdminService inventory;

	@Autowired
	private OrderAdminService orders;

	@Autowired
	private PlatformTransactionManager transactions;

	private String admin;

	private UUID adminId;

	private UUID orderId;

	@BeforeEach
	void anOrderHoldingStock() throws Exception {
		admin = bearer("ADMIN");
		adminId = userIdOf(admin);
		orderId = placeOrder(bearer("CUSTOMER"), "COD", slot, line(fudge, 2, six));
		assertThat(reservedStock(chocolate)).isEqualByComparingTo("200");
	}

	@Test
	void aMatchingExpectedQuantityIsAcceptedAtAnyScale() throws Exception {
		adjust("1500", "1000").andExpect(status().isOk()).andExpect(jsonPath("$.onHand").value(1500.0));
		adjust("1200", "1500.000").andExpect(status().isOk());

		assertThat(onHand()).isEqualByComparingTo("1200");
		assertThat(adjustments()).isEqualTo(2);
	}

	@Test
	void aStaleExpectedQuantityIsRefusedAndNothingChanges() throws Exception {
		// Including a "no change" request: the figure the admin is confirming is not the stored one.
		for (String target : List.of("1500", "1000")) {
			adjust(target, "999.999").andExpect(status().isConflict())
				.andExpect(jsonPath("$.code").value("STALE_ON_HAND"));
		}

		assertThat(onHand()).isEqualByComparingTo("1000");
		assertThat(reservedStock(chocolate)).isEqualByComparingTo("200");
		assertThat(adjustments()).isZero();
		assertThat(adjustmentAudits()).isZero();
	}

	@Test
	void anUnchangedAdjustmentRecordsNothing() throws Exception {
		adjust("1000", "1000").andExpect(status().isOk());

		assertThat(adjustments()).isZero();
		assertThat(adjustmentAudits()).isZero();
	}

	@Test
	void theExpectedQuantityIsOptionalValidatedAndDoesNotRelaxTheReservedFloor() throws Exception {
		adjust("1100", null).andExpect(status().isOk());
		adjust("1200", "1100.0001").andExpect(status().isUnprocessableContent());
		adjust("1200", "-1").andExpect(status().isUnprocessableContent());
		adjust("199.999", "1100").andExpect(status().isConflict())
			.andExpect(jsonPath("$.code").value("BELOW_RESERVED"));

		assertThat(onHand()).isEqualByComparingTo("1100");
		assertThat(adjustments()).isEqualTo(1);
	}

	@Test
	void onlyAnAdminMayAdjust() throws Exception {
		mockMvc.perform(patch("/api/v1/admin/inventory/{id}", chocolate)
			.header(HttpHeaders.AUTHORIZATION, bearer("CUSTOMER"))
			.contentType(MediaType.APPLICATION_JSON)
			.content("{\"onHand\":1,\"reason\":\"Not mine\",\"expectedOnHand\":1000}"))
			.andExpect(status().isForbidden());
		assertThat(onHand()).isEqualByComparingTo("1000");
	}

	@Test
	void consumptionThatCommitsFirstMakesAWaitingAdjustmentStale() throws Exception {
		Outcome outcome = whileHeld(() -> prepare(), () -> adjustDirectly("1500", "1000"));

		assertThat(outcome.error()).isEqualTo("STALE_ON_HAND");
		// The 200 g consumed are not overwritten.
		assertThat(onHand()).isEqualByComparingTo("800");
		assertThat(reservedStock(chocolate)).isEqualByComparingTo("0");
		assertThat(movementTypes()).containsExactly("CONSUMPTION");
		assertThat(adjustmentAudits()).isZero();
	}

	@Test
	void withoutAnExpectedQuantityAWaitingAdjustmentStillOverwritesConsumption() throws Exception {
		Outcome outcome = whileHeld(() -> prepare(), () -> adjustDirectly("1000", null));

		// The documented limit of an optional precondition: the absolute figure wins.
		assertThat(outcome.error()).isNull();
		assertThat(onHand()).isEqualByComparingTo("1000");
		assertThat(movementTypes()).containsExactlyInAnyOrder("CONSUMPTION", "ADJUSTMENT");
	}

	@Test
	void anAdjustmentThatCommitsFirstIsKeptByAWaitingConsumption() throws Exception {
		Outcome outcome = whileHeld(() -> adjustDirectly("1500", "1000"), () -> prepare());

		assertThat(outcome.error()).isNull();
		assertThat(onHand()).isEqualByComparingTo("1300");
		assertThat(reservedStock(chocolate)).isEqualByComparingTo("0");
		assertThat(movementTypes()).containsExactlyInAnyOrder("CONSUMPTION", "ADJUSTMENT");
	}

	@Test
	void ofTwoOverlappingAdjustmentsFromOneFigureExactlyOneWins() throws Exception {
		Outcome second = whileHeld(() -> adjustDirectly("1500", "1000"), () -> adjustDirectly("700", "1000"));

		assertThat(second.error()).isEqualTo("STALE_ON_HAND");
		assertThat(onHand()).isEqualByComparingTo("1500");
		assertThat(adjustments()).isEqualTo(1);
		assertThat(adjustmentAudits()).isEqualTo(1);
	}

	@Test
	void aQuantityThatChangedAndChangedBackIsNotDetected() throws Exception {
		adjust("1500", "1000").andExpect(status().isOk());
		adjust("1000", "1500").andExpect(status().isOk());

		// A quantity is not a version (ADR-0033): this reader's 1000 matches again.
		adjust("900", "1000").andExpect(status().isOk());
	}

	// ------------------------------------------------------------------ helpers

	private record Outcome(@Nullable String error) {
	}

	/**
	 * Runs {@code first} and holds its transaction, with its row lock, until {@code second} is seen
	 * waiting on it; then commits the first and returns how the second ended.
	 */
	private Outcome whileHeld(Runnable first, Runnable second) throws Exception {
		CountDownLatch locked = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		TransactionTemplate transaction = new TransactionTemplate(transactions);
		try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
			try {
				Future<?> holder = pool.submit(() -> transaction.executeWithoutResult(tx -> {
					first.run();
					locked.countDown();
					awaitQuietly(release);
				}));
				assertThat(locked.await(30, TimeUnit.SECONDS)).as("first write took its lock").isTrue();
				Future<Outcome> waiter = pool.submit(() -> {
					try {
						second.run();
						return new Outcome(null);
					}
					catch (ApiException ex) {
						return new Outcome(ex.code());
					}
				});
				LockWaits.await(jdbc, 1);
				release.countDown();
				holder.get(60, TimeUnit.SECONDS);
				return waiter.get(60, TimeUnit.SECONDS);
			}
			finally {
				release.countDown();
			}
		}
	}

	private static void awaitQuietly(CountDownLatch latch) {
		try {
			if (!latch.await(60, TimeUnit.SECONDS)) {
				throw new IllegalStateException("Never released");
			}
		}
		catch (InterruptedException ex) {
			Thread.currentThread().interrupt();
			throw new IllegalStateException(ex);
		}
	}

	/** Preparation starts: the order's reserved stock is consumed. */
	private void prepare() {
		orders.changeStatus(orderId, adminId, OrderStatus.PREPARING, "Confirmed by phone");
	}

	private void adjustDirectly(String onHand, @Nullable String expected) {
		inventory.adjust(adminId, chocolate, new InventoryAdjustment(Quantity.of(onHand), "Stock count",
				expected == null ? null : Quantity.of(expected)));
	}

	private ResultActions adjust(String onHand, @Nullable String expected) throws Exception {
		String precondition = expected == null ? "" : ",\"expectedOnHand\":" + expected;
		return mockMvc.perform(patch("/api/v1/admin/inventory/{id}", chocolate)
			.header(HttpHeaders.AUTHORIZATION, admin)
			.contentType(MediaType.APPLICATION_JSON)
			.content("{\"onHand\":" + onHand + ",\"reason\":\"Stock count\"" + precondition + "}"));
	}

	private java.math.BigDecimal onHand() {
		return column(chocolate, "on_hand");
	}

	private int adjustments() {
		Integer n = jdbc.queryForObject("SELECT count(*) FROM inventory_movements WHERE movement_type = 'ADJUSTMENT'",
				Integer.class);
		return n == null ? -1 : n;
	}

	private int adjustmentAudits() {
		Integer n = jdbc.queryForObject("SELECT count(*) FROM audit_events WHERE action = 'INVENTORY_ADJUSTED'",
				Integer.class);
		return n == null ? -1 : n;
	}

	private List<String> movementTypes() {
		return jdbc.queryForList("SELECT movement_type::text FROM inventory_movements WHERE ingredient_id = ?",
				String.class, chocolate);
	}

}
