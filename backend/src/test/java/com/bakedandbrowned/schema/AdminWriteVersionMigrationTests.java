package com.bakedandbrowned.schema;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * V18 (ADR-0033) on a database that already holds records: migrate to V17, seed every versioned
 * table, then apply V18. Each existing row gets version 0 and keeps everything else. Uses its own
 * container, because the shared one is always fully migrated.
 */
class AdminWriteVersionMigrationTests {

	private static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer(
			DockerImageName.parse("postgres:17.12-alpine"));

	private static final List<String> TABLES = List.of("categories", "products", "delivery_zones",
			"customization_groups", "customization_options");

	private static JdbcTemplate jdbc;

	private static Flyway flyway(String target) {
		return Flyway.configure()
			.dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
			.locations("classpath:db/migration")
			.target(target)
			.load();
	}

	@BeforeAll
	static void start() {
		POSTGRES.start();
		jdbc = new JdbcTemplate(
				new DriverManagerDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword()));
	}

	@AfterAll
	static void stop() {
		POSTGRES.stop();
	}

	@Test
	void givesEveryExistingRowVersionZeroAndChangesNothingElse() {
		flyway("17").migrate();
		jdbc.execute("INSERT INTO categories (name, slug) VALUES ('Brownies', 'brownies')");
		jdbc.execute("""
				INSERT INTO products (category_id, name, slug, base_price)
				SELECT id, 'Fudge Box', 'fudge-box', 1250.00 FROM categories""");
		jdbc.execute("""
				INSERT INTO customization_groups (code, name, selection_type, min_selections, max_selections)
				VALUES ('BOX_SIZE', 'Box size', 'SINGLE', 1, 1)""");
		jdbc.execute("""
				INSERT INTO customization_options (group_id, name, price_delta)
				SELECT id, '6 pieces', 0.00 FROM customization_groups""");
		// delivery_zones already holds the six rows V3 seeds.
		Map<String, String> before = rows("to_jsonb(t)");

		flyway("18").migrate();

		assertThat(rows("to_jsonb(t) - 'version'")).isEqualTo(before);
		for (String table : TABLES) {
			assertThat(jdbc.queryForList("SELECT version FROM " + table, Long.class)).as(table)
				.isNotEmpty()
				.containsOnly(0L);
			assertThat(jdbc.queryForMap("""
					SELECT data_type, is_nullable, column_default FROM information_schema.columns
					WHERE table_name = ? AND column_name = 'version'""", table))
				.containsEntry("data_type", "bigint")
				.containsEntry("is_nullable", "NO")
				.containsEntry("column_default", "0");
		}
	}

	private static Map<String, String> rows(String expression) {
		return TABLES.stream()
			.collect(java.util.stream.Collectors.toMap(table -> table,
					table -> jdbc.queryForObject("SELECT jsonb_agg(" + expression + " ORDER BY t.id)::text FROM "
							+ table + " t", String.class)));
	}

}
