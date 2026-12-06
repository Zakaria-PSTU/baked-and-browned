package com.bakedandbrowned.ordering;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.UnaryOperator;

import javax.sql.DataSource;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

import tools.jackson.databind.JsonNode;

/**
 * ADR-0033: the five admin-edited records are versioned, through the real API and PostgreSQL.
 * Every kind of record runs the same scenarios, so none of the write paths is assumed.
 */
class AdminWriteVersioningIntegrationTests extends CheckoutIntegrationTest {

	enum Kind {

		CATEGORY("categories", "CATEGORY_UPDATED"), PRODUCT("products", "PRODUCT_UPDATED"),
		ZONE("delivery_zones", "DELIVERY_ZONE_UPDATED"),
		GROUP("customization_groups", "CUSTOMIZATION_GROUP_UPDATED"),
		OPTION("customization_options", "CUSTOMIZATION_OPTION_UPDATED");

		private final String table;

		private final String auditAction;

		Kind(String table, String auditAction) {
			this.table = table;
			this.auditAction = auditAction;
		}

	}

	/** One record to edit: its PATCH url and a full replacement body for a given name. */
	private record Target(Kind kind, UUID id, String url, UnaryOperator<String> body) {
	}

	private record Reply(int status, JsonNode body) {
	}

	@Autowired
	private DataSource dataSource;

	private String admin;

	@BeforeEach
	void signIn() {
		admin = bearer("ADMIN");
	}

	// ------------------------------------------------------------------ preconditions

	@ParameterizedTest
	@EnumSource(Kind.class)
	void eachSuccessfulWriteMovesTheVersionByOneAndOldCopiesAreRefused(Kind kind) throws Exception {
		Target target = target(kind);
		assertThat(version(target)).isZero();

		for (int expected = 0; expected < 3; expected++) {
			send(target, versioned(target.body().apply("Name " + expected), expected)).andExpect(status().isOk())
				.andExpect(jsonPath("$.version").value(expected + 1))
				.andExpect(jsonPath("$.name").value("Name " + expected));
			assertThat(version(target)).isEqualTo(expected + 1);
		}
		String before = row(target);

		// An old copy, and a version the record has never had.
		for (int stale : new int[] { 0, 2, 99 }) {
			send(target, versioned(target.body().apply("Overwrite"), stale)).andExpect(status().isConflict())
				.andExpect(jsonPath("$.code").value("STALE_VERSION"))
				.andExpect(jsonPath("$.status").value(409));
		}

		// Nothing persisted (updated_at included) and no change audited for the refused writes.
		assertThat(row(target)).isEqualTo(before);
		assertThat(audits(target)).hasSize(3);
	}

	@ParameterizedTest
	@EnumSource(Kind.class)
	void aClientThatSendsNoVersionStillWrites(Kind kind) throws Exception {
		Target target = target(kind);
		send(target, versioned(target.body().apply("First"), 0)).andExpect(status().isOk());

		// It has not seen "First", and overwrites it: the documented limit of an optional precondition.
		send(target, target.body().apply("Second")).andExpect(status().isOk())
			.andExpect(jsonPath("$.version").value(2));
		send(target, versioned(target.body().apply("Third"), 2).replace("\"version\":2", "\"version\":null"))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$.version").value(3));

		assertThat(name(target)).isEqualTo("Third");
	}

	@ParameterizedTest
	@EnumSource(Kind.class)
	void anUnchangedWriteMovesNothingButAnOldVersionIsStillRefused(Kind kind) throws Exception {
		Target target = target(kind);
		String body = target.body().apply("Settled");
		send(target, versioned(body, 0)).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1));
		String before = row(target);

		send(target, versioned(body, 1)).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1));
		send(target, body).andExpect(status().isOk()).andExpect(jsonPath("$.version").value(1));
		send(target, versioned(body, 0)).andExpect(status().isConflict())
			.andExpect(jsonPath("$.code").value("STALE_VERSION"));

		assertThat(row(target)).isEqualTo(before);
		assertThat(audits(target)).hasSize(1);
	}

	@ParameterizedTest
	@EnumSource(Kind.class)
	void aNegativeVersionIsInvalid(Kind kind) throws Exception {
		Target target = target(kind);
		send(target, versioned(target.body().apply("Anything"), -1)).andExpect(status().isUnprocessableContent());
		assertThat(version(target)).isZero();
	}

	// ------------------------------------------------------------------ real concurrency

	@ParameterizedTest
	@EnumSource(Kind.class)
	void ofTwoOverlappingWritesFromOneVersionExactlyOneWins(Kind kind) throws Exception {
		Target target = target(kind);

		List<Reply> replies = overlapping(target, versioned(target.body().apply("Left edit"), 0),
				versioned(target.body().apply("Right edit"), 0));

		assertExactlyOneWinner(target, replies);
	}

	@ParameterizedTest
	@EnumSource(Kind.class)
	void overlappingWritesWithoutAVersionCannotBothSucceedEither(Kind kind) throws Exception {
		Target target = target(kind);

		List<Reply> replies = overlapping(target, target.body().apply("Left edit"), target.body().apply("Right edit"));

		assertExactlyOneWinner(target, replies);
	}

	@ParameterizedTest
	@EnumSource(Kind.class)
	void anUnchangedWriteOverlappingAChangeSucceedsButLeavesItsSenderOutOfDate(Kind kind) throws Exception {
		Target target = target(kind);
		String settled = target.body().apply("Settled");
		send(target, versioned(settled, 0)).andExpect(status().isOk());

		try (ExecutorService pool = Executors.newFixedThreadPool(1);
				Connection blocker = lockRow(target)) {
			Future<Reply> change = pool.submit(() -> reply(target, versioned(target.body().apply("Changed"), 1)));
			LockWaits.await(jdbc, 1);

			// It writes nothing, so it neither waits for the lock nor conflicts, and it still sees the old record.
			send(target, versioned(settled, 1)).andExpect(status().isOk())
				.andExpect(jsonPath("$.version").value(1))
				.andExpect(jsonPath("$.name").value("Settled"));

			blocker.commit();
			assertThat(change.get(60, TimeUnit.SECONDS).status()).isEqualTo(200);
		}

		send(target, versioned(settled, 1)).andExpect(status().isConflict())
			.andExpect(jsonPath("$.code").value("STALE_VERSION"));
		assertThat(name(target)).isEqualTo("Changed");
		assertThat(version(target)).isEqualTo(2);
	}

	private void assertExactlyOneWinner(Target target, List<Reply> replies) {
		assertThat(replies).extracting(Reply::status).containsExactlyInAnyOrder(200, 409);
		Reply won = replies.stream().filter(r -> r.status() == 200).findFirst().orElseThrow();
		Reply lost = replies.stream().filter(r -> r.status() == 409).findFirst().orElseThrow();
		assertThat(lost.body().get("code").asString()).isEqualTo("STALE_VERSION");
		String winner = won.body().get("name").asString();
		String loser = winner.equals("Left edit") ? "Right edit" : "Left edit";

		// The stored record is the winner's, once; the loser left neither data nor an audit event.
		assertThat(name(target)).isEqualTo(winner);
		assertThat(version(target)).isEqualTo(1);
		assertThat(won.body().get("version").asLong()).isEqualTo(1);
		assertThat(audits(target)).singleElement().asString().contains(winner).doesNotContain(loser);
	}

	/**
	 * Both writes are held at their UPDATE by a lock on the row taken from a third connection. By
	 * then each has read version 0 and passed the service's comparison, so only the versioned UPDATE
	 * itself can refuse the second.
	 */
	private List<Reply> overlapping(Target target, String first, String second) throws Exception {
		// The pool is declared first so the lock is released before the pool waits for its tasks.
		try (ExecutorService pool = Executors.newFixedThreadPool(2);
				Connection blocker = lockRow(target)) {
			List<Future<Reply>> futures = new ArrayList<>();
			for (String body : List.of(first, second)) {
				futures.add(pool.submit(() -> reply(target, body)));
			}
			LockWaits.await(jdbc, 2);
			blocker.commit();
			List<Reply> replies = new ArrayList<>();
			for (Future<Reply> future : futures) {
				replies.add(future.get(60, TimeUnit.SECONDS));
			}
			return replies;
		}
	}

	/** A connection holding the record's row lock until it commits or is closed. */
	private Connection lockRow(Target target) throws SQLException {
		Connection connection = dataSource.getConnection();
		connection.setAutoCommit(false);
		try (PreparedStatement lock = connection
			.prepareStatement("SELECT id FROM " + target.kind().table + " WHERE id = ? FOR UPDATE")) {
			lock.setObject(1, target.id());
			lock.executeQuery().close();
		}
		return connection;
	}

	private Reply reply(Target target, String body) throws Exception {
		var response = send(target, body).andReturn().getResponse();
		return new Reply(response.getStatus(), json.readTree(response.getContentAsString()));
	}

	// ------------------------------------------------------------------ reads, creates, access

	@Test
	void adminReadsAndCreatesCarryTheVersionAndCreateIgnoresOne() throws Exception {
		createdAtVersionZero("/api/v1/admin/categories", "{\"name\":\"Breads\",\"slug\":\"breads\",\"version\":7}");
		String product = createdAtVersionZero("/api/v1/admin/products", """
				{"categoryId":"%s","name":"Bun","slug":"bun","basePrice":90.00,"minLeadHours":0,"productionUnits":1,\
				"version":7}""".formatted(categoryOf(cookies)));
		createdAtVersionZero("/api/v1/admin/delivery-zones",
				"{\"code\":\"TESTZONE\",\"name\":\"Test zone\",\"active\":false,\"version\":7}");
		String group = createdAtVersionZero("/api/v1/admin/customization-groups", """
				{"code":"TOPPING","name":"Topping","selectionType":"SINGLE","minSelections":0,"maxSelections":1,\
				"version":7}""");
		createdAtVersionZero("/api/v1/admin/customization-groups/" + group + "/options",
				"{\"name\":\"Nuts\",\"priceDelta\":50.00,\"version\":7}");

		read("/api/v1/admin/categories").andExpect(jsonPath("$[?(@.slug=='breads')].version").value(contains(0)));
		read("/api/v1/admin/products/" + product).andExpect(jsonPath("$.version").value(0));
		read("/api/v1/admin/products?size=100")
			.andExpect(jsonPath("$.content[?(@.slug=='bun')].version").value(contains(0)));
		read("/api/v1/admin/delivery-zones")
			.andExpect(jsonPath("$[?(@.code=='TESTZONE')].version").value(contains(0)));
		read("/api/v1/admin/customization-groups")
			.andExpect(jsonPath("$[?(@.code=='TOPPING')].version").value(contains(0)))
			.andExpect(jsonPath("$[?(@.code=='TOPPING')].options[0].version").value(contains(0)));
	}

	@Test
	void publicResponsesCarryNoVersion() throws Exception {
		mockMvc.perform(get("/api/v1/categories"))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$[0].version").doesNotExist());
		mockMvc.perform(get("/api/v1/products/fudge-box"))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$.name").value("Fudge Brownie Box"))
			.andExpect(jsonPath("$.version").doesNotExist())
			.andExpect(jsonPath("$.customizationGroups[0].version").doesNotExist())
			.andExpect(jsonPath("$.customizationGroups[0].options[0].version").doesNotExist());
		mockMvc.perform(get("/api/v1/delivery-zones"))
			.andExpect(status().isOk())
			.andExpect(jsonPath("$[0].version").doesNotExist());
	}

	@ParameterizedTest
	@EnumSource(Kind.class)
	void onlyAnAdminReachesTheWriteWhateverVersionIsSent(Kind kind) throws Exception {
		Target target = target(kind);
		String before = row(target);
		String customer = bearer("CUSTOMER");

		for (String body : List.of(versioned(target.body().apply("Intruder"), 0),
				versioned(target.body().apply("Intruder"), 99))) {
			mockMvc.perform(json(patch(target.url()).header(HttpHeaders.AUTHORIZATION, customer), body))
				.andExpect(status().isForbidden())
				.andExpect(jsonPath("$.code").value("FORBIDDEN"));
			mockMvc.perform(json(patch(target.url()), body)).andExpect(status().isUnauthorized());
		}
		assertThat(row(target)).isEqualTo(before);
	}

	// ------------------------------------------------------------------ what versioning must not touch

	@Test
	void placedOrdersKeepTheirSnapshotsThroughVersionedEdits() throws Exception {
		UUID orderId = placeOrder(bearer("CUSTOMER"), "COD", slot, line(fudge, 2, twelve));
		String before = snapshot(orderId);
		UUID size = jdbc.queryForObject("SELECT group_id FROM customization_options WHERE id = ?", UUID.class, twelve);
		UUID zone = jdbc.queryForObject("SELECT id FROM delivery_zones WHERE code = 'DHANMONDI'", UUID.class);

		send(patch("/api/v1/admin/products/" + fudge), """
				{"categoryId":"%s","name":"Renamed Box","slug":"fudge-box","basePrice":9999.00,"minLeadHours":0,\
				"productionUnits":2,"status":"ACTIVE","version":%d}"""
			.formatted(categoryOf(fudge), current("products", fudge))).andExpect(status().isOk());
		send(patch("/api/v1/admin/customization-groups/" + size), """
				{"code":"BOX_SIZE","name":"Renamed size","selectionType":"SINGLE","minSelections":1,"maxSelections":1,\
				"version":%d}""".formatted(current("customization_groups", size))).andExpect(status().isOk());
		send(patch("/api/v1/admin/customization-options/" + twelve),
				"{\"name\":\"Dozen\",\"priceDelta\":5000.00,\"version\":%d}"
					.formatted(current("customization_options", twelve)))
			.andExpect(status().isOk());
		send(patch("/api/v1/admin/delivery-zones/" + zone), """
				{"code":"DHANMONDI","name":"Renamed zone","deliveryFee":999.00,"active":true,"version":%d}"""
			.formatted(current("delivery_zones", zone))).andExpect(status().isOk());

		assertThat(snapshot(orderId)).isEqualTo(before).contains("1250.00").doesNotContain("Renamed");
	}

	@Test
	void assignmentAndCombinationWritesDoNotMoveTheProductVersion() throws Exception {
		UUID size = jdbc.queryForObject("SELECT group_id FROM customization_options WHERE id = ?", UUID.class, six);

		// Both lock the (now versioned) product row; neither is covered by its version (ADR-0033).
		send(put("/api/v1/admin/products/" + fudge + "/customizations"),
				"[{\"groupId\":\"%s\",\"required\":true,\"allowedOptionIds\":[\"%s\"]}]".formatted(size, six))
			.andExpect(status().is2xxSuccessful());
		send(put("/api/v1/admin/products/" + fudge + "/disallowed-combinations"), "[]")
			.andExpect(status().is2xxSuccessful());

		assertThat(current("products", fudge)).isZero();
	}

	// ------------------------------------------------------------------ helpers

	private Target target(Kind kind) {
		switch (kind) {
			case CATEGORY: {
				UUID id = category("Breads", "breads", 3, true);
				return new Target(kind, id, "/api/v1/admin/categories/" + id,
						name -> "{\"name\":\"%s\",\"slug\":\"breads\",\"sortOrder\":3,\"active\":true}".formatted(name));
			}
			case PRODUCT: {
				UUID category = categoryOf(cookies);
				return new Target(kind, cookies, "/api/v1/admin/products/" + cookies,
						name -> """
								{"categoryId":"%s","name":"%s","slug":"cookies-box","basePrice":600.00,"minLeadHours":0,\
								"productionUnits":1,"status":"ACTIVE"}""".formatted(category, name));
			}
			case ZONE: {
				UUID id = jdbc.queryForObject("""
						INSERT INTO delivery_zones (code, name, delivery_fee, active, sort_order)
						VALUES ('TESTZONE', 'Test zone', 60, TRUE, 70) RETURNING id""", UUID.class);
				return new Target(kind, id, "/api/v1/admin/delivery-zones/" + id,
						name -> """
								{"code":"TESTZONE","name":"%s","deliveryFee":60.00,"active":true,"sortOrder":70}"""
							.formatted(name));
			}
			case GROUP: {
				UUID id = group("TOPPING", "Topping", "SINGLE", 0, 1);
				return new Target(kind, id, "/api/v1/admin/customization-groups/" + id, name -> """
						{"code":"TOPPING","name":"%s","selectionType":"SINGLE","minSelections":0,"maxSelections":1}"""
					.formatted(name));
			}
			default: {
				UUID id = option(group("TOPPING", "Topping", "SINGLE", 0, 1), "Nuts", "50.00", true);
				return new Target(kind, id, "/api/v1/admin/customization-options/" + id,
						name -> "{\"name\":\"%s\",\"priceDelta\":50.00,\"active\":true}".formatted(name));
			}
		}
	}

	private static String versioned(String body, long version) {
		return body.substring(0, body.length() - 1) + ",\"version\":" + version + "}";
	}

	private static MockHttpServletRequestBuilder json(MockHttpServletRequestBuilder request, String body) {
		return request.contentType(MediaType.APPLICATION_JSON).content(body);
	}

	private ResultActions send(Target target, String body) throws Exception {
		return send(patch(target.url()), body);
	}

	private ResultActions send(MockHttpServletRequestBuilder request, String body) throws Exception {
		return mockMvc.perform(json(request.header(HttpHeaders.AUTHORIZATION, admin), body));
	}

	private ResultActions read(String url) throws Exception {
		return mockMvc.perform(get(url).header(HttpHeaders.AUTHORIZATION, admin)).andExpect(status().isOk());
	}

	private String createdAtVersionZero(String url, String body) throws Exception {
		String response = send(post(url), body).andExpect(status().isCreated())
			.andExpect(jsonPath("$.version").value(0))
			.andReturn()
			.getResponse()
			.getContentAsString();
		return json.readTree(response).get("id").asString();
	}

	private UUID categoryOf(UUID product) {
		return jdbc.queryForObject("SELECT category_id FROM products WHERE id = ?", UUID.class, product);
	}

	private long current(String table, UUID id) {
		Long version = jdbc.queryForObject("SELECT version FROM " + table + " WHERE id = ?", Long.class, id);
		return version == null ? -1 : version;
	}

	private long version(Target target) {
		return current(target.kind().table, target.id());
	}

	private String name(Target target) {
		return jdbc.queryForObject("SELECT name FROM " + target.kind().table + " WHERE id = ?", String.class,
				target.id());
	}

	/** The whole stored row, so an unchanged row means every column, timestamps included. */
	private String row(Target target) {
		return jdbc.queryForObject("SELECT to_jsonb(t)::text FROM " + target.kind().table + " t WHERE id = ?",
				String.class, target.id());
	}

	private List<String> audits(Target target) {
		return jdbc.queryForList("SELECT details::text FROM audit_events WHERE action = ? AND entity_id = ?",
				String.class, target.kind().auditAction, target.id());
	}

	private String snapshot(UUID orderId) {
		return jdbc.queryForObject("""
				SELECT jsonb_build_object(
				  'order', (SELECT to_jsonb(o) FROM orders o WHERE o.id = ?),
				  'items', (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM order_items i WHERE i.order_id = ?),
				  'choices', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM order_item_customizations c
				              JOIN order_items i ON i.id = c.order_item_id WHERE i.order_id = ?))::text""",
				String.class, orderId, orderId, orderId);
	}

}
