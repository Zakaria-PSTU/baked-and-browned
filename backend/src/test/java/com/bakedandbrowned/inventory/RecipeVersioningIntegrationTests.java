package com.bakedandbrowned.inventory;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;

/** ADR-0035: a product recipe replacement made from an older read is refused, atomically. */
class RecipeVersioningIntegrationTests extends InventoryIntegrationTest {

	private String admin;

	private UUID product;

	private UUID butter;

	private UUID cocoa;

	private String uri;

	private void arrange() {
		admin = bearer("ADMIN");
		product = product(category("Brownies", "brownies", 1, true), "Fudge Box", "fudge-box", "1250.00", "ACTIVE");
		butter = ingredient("Butter", "g", "1000");
		cocoa = ingredient("Cocoa", "g", "1000");
		uri = "/api/v1/admin/products/" + product + "/ingredients";
	}

	private String line(UUID ingredient, String perUnit) {
		return "{\"ingredientId\":\"%s\",\"quantityPerUnit\":%s}".formatted(ingredient, perUnit);
	}

	private ResultActions replace(String json, String ifMatch) throws Exception {
		var request = put(uri).header(HttpHeaders.AUTHORIZATION, admin)
			.contentType(MediaType.APPLICATION_JSON)
			.content(json);
		if (ifMatch != null) {
			request.header(HttpHeaders.IF_MATCH, ifMatch);
		}
		return mockMvc.perform(request);
	}

	private long recipeVersion() {
		return jdbc.queryForObject("SELECT recipe_version FROM products WHERE id = ?", Long.class, product);
	}

	private List<String> storedLines() {
		return jdbc.queryForList(
				"SELECT ingredient_id || ':' || quantity_per_unit FROM product_ingredients WHERE product_id = ? ORDER BY 1",
				String.class, product);
	}

	private int audits() {
		return jdbc.queryForObject("SELECT count(*) FROM audit_events WHERE action = 'PRODUCT_RECIPE_SET'",
				Integer.class);
	}

	@Test
	void theReadCarriesTheVersionAndKeepsItsBodyShape() throws Exception {
		arrange();
		mockMvc.perform(get(uri).header(HttpHeaders.AUTHORIZATION, admin))
			.andExpect(status().isOk())
			.andExpect(header().string(HttpHeaders.ETAG, "\"0\""))
			.andExpect(jsonPath("$").isArray())
			.andExpect(jsonPath("$").isEmpty());
	}

	@Test
	void aMatchingVersionIsAppliedAndAdvancesTheVersion() throws Exception {
		arrange();
		replace("[" + line(butter, "10") + "]", "\"0\"").andExpect(status().isOk())
			.andExpect(header().string(HttpHeaders.ETAG, "\"1\""))
			.andExpect(jsonPath("$[0].ingredientName").value("Butter"));
		replace("[" + line(cocoa, "5") + "]", "\"1\"").andExpect(status().isOk())
			.andExpect(header().string(HttpHeaders.ETAG, "\"2\""));
		mockMvc.perform(get(uri).header(HttpHeaders.AUTHORIZATION, admin))
			.andExpect(header().string(HttpHeaders.ETAG, "\"2\""))
			.andExpect(jsonPath("$[0].ingredientName").value("Cocoa"));
		assertThat(recipeVersion()).isEqualTo(2);
	}

	@Test
	void aStaleVersionIsRefusedAndChangesNothing() throws Exception {
		arrange();
		replace("[" + line(butter, "10") + "]", "\"0\"").andExpect(status().isOk());
		List<String> before = storedLines();
		int audited = audits();

		replace("[" + line(cocoa, "5") + "]", "\"0\"").andExpect(status().isConflict())
			.andExpect(jsonPath("$.code").value("STALE_VERSION"));
		replace("[]", "\"7\"").andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("STALE_VERSION"));

		assertThat(storedLines()).isEqualTo(before);
		assertThat(recipeVersion()).isEqualTo(1);
		assertThat(audits()).isEqualTo(audited);
	}

	@Test
	void aLegacyWriteWithoutAPreconditionStillWorksAndAdvancesTheVersion() throws Exception {
		arrange();
		replace("[" + line(butter, "10") + "]", null).andExpect(status().isOk())
			.andExpect(header().string(HttpHeaders.ETAG, "\"1\""));
		replace("[" + line(cocoa, "5") + "]", "*").andExpect(status().isOk())
			.andExpect(header().string(HttpHeaders.ETAG, "\"2\""));
		// A reader that fetched version 0 before those writes is now refused.
		replace("[]", "\"0\"").andExpect(status().isConflict());
		// Replacing with the same lines is still a successful mutation.
		replace("[" + line(cocoa, "5") + "]", null).andExpect(status().isOk());
		assertThat(recipeVersion()).isEqualTo(3);
	}

	@Test
	void ingredientValidationStillAppliesAndALosingValidationLeavesTheVersion() throws Exception {
		arrange();
		replace("[" + line(butter, "10") + "]", "\"0\"").andExpect(status().isOk());
		replace("[" + line(UUID.randomUUID(), "1") + "]", "\"1\"").andExpect(status().isUnprocessableContent())
			.andExpect(jsonPath("$.code").value("UNKNOWN_INGREDIENT"));
		replace("[" + line(butter, "1") + "," + line(butter, "2") + "]", "\"1\"")
			.andExpect(status().isUnprocessableContent())
			.andExpect(jsonPath("$.code").value("INVALID_RECIPE"));
		for (String malformed : List.of("", "   ", "1", "W/1", "\"x\"", "\"-1\"", "\"\"")) {
			replace("[]", malformed).andExpect(status().isUnprocessableContent())
				.andExpect(jsonPath("$.code").value("INVALID_PRECONDITION"));
		}
		assertThat(recipeVersion()).isEqualTo(1);
		assertThat(storedLines()).hasSize(1);
	}

	@Test
	void authorizationAndUnknownProductsAreUnchanged() throws Exception {
		arrange();
		mockMvc.perform(put(uri).header(HttpHeaders.AUTHORIZATION, bearer("CUSTOMER"))
			.header(HttpHeaders.IF_MATCH, "\"0\"")
			.contentType(MediaType.APPLICATION_JSON)
			.content("[]")).andExpect(status().isForbidden());
		mockMvc.perform(put(uri).header(HttpHeaders.IF_MATCH, "\"0\"")
			.contentType(MediaType.APPLICATION_JSON)
			.content("[]")).andExpect(status().isUnauthorized());
		mockMvc.perform(put("/api/v1/admin/products/" + UUID.randomUUID() + "/ingredients")
			.header(HttpHeaders.AUTHORIZATION, admin)
			.header(HttpHeaders.IF_MATCH, "\"0\"")
			.contentType(MediaType.APPLICATION_JSON)
			.content("[]")).andExpect(status().isNotFound());
		assertThat(recipeVersion()).isZero();
	}

	@Test
	void ofTwoReplacementsFromTheSameVersionOnlyOneIsApplied() throws Exception {
		arrange();
		CountDownLatch start = new CountDownLatch(1);
		ExecutorService pool = Executors.newFixedThreadPool(2);
		try {
			Future<Integer> a = pool.submit(() -> {
				start.await();
				return replace("[" + line(butter, "10") + "]", "\"0\"").andReturn().getResponse().getStatus();
			});
			Future<Integer> b = pool.submit(() -> {
				start.await();
				return replace("[" + line(cocoa, "5") + "]", "\"0\"").andReturn().getResponse().getStatus();
			});
			start.countDown();
			List<Integer> statuses = List.of(a.get(), b.get());
			assertThat(statuses).containsExactlyInAnyOrder(200, 409);
			String winner = a.get() == 200 ? butter + ":10.000" : cocoa + ":5.000";
			assertThat(storedLines()).containsExactly(winner);
			assertThat(recipeVersion()).isEqualTo(1);
			assertThat(audits()).isEqualTo(1);
		}
		finally {
			pool.shutdownNow();
		}
	}

	@Test
	void aFailureAfterTheRewriteBeganRollsBackLinesVersionAndAudit() throws Exception {
		arrange();
		replace("[" + line(butter, "10") + "]", "\"0\"").andExpect(status().isOk());
		List<String> before = storedLines();
		int audited = audits();
		jdbc.execute("""
				CREATE FUNCTION fail_recipe_insert() RETURNS trigger LANGUAGE plpgsql AS
				$$ BEGIN RAISE EXCEPTION 'injected failure'; END $$""");
		jdbc.execute("""
				CREATE TRIGGER fail_recipe_insert BEFORE INSERT ON product_ingredients
				FOR EACH ROW EXECUTE FUNCTION fail_recipe_insert()""");
		try {
			int status;
			try {
				status = replace("[" + line(cocoa, "5") + "]", "\"1\"").andReturn().getResponse().getStatus();
			}
			catch (Exception e) {
				status = 500;
			}
			assertThat(status).isGreaterThanOrEqualTo(500);
		}
		finally {
			jdbc.execute("DROP TRIGGER fail_recipe_insert ON product_ingredients");
			jdbc.execute("DROP FUNCTION fail_recipe_insert()");
		}
		assertThat(storedLines()).isEqualTo(before);
		assertThat(recipeVersion()).isEqualTo(1);
		assertThat(audits()).isEqualTo(audited);
		// Nothing is left locked or half-applied: the same version still works.
		replace("[" + line(cocoa, "5") + "]", "\"1\"").andExpect(status().isOk());
	}

}
