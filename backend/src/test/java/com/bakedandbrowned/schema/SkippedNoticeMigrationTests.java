package com.bakedandbrowned.schema;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.UUID;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * V19 (ADR-0034) on a database that already holds notices: migrate to V18, seed one notice in each
 * status, then apply V19. Every existing notice is unchanged, the new columns are empty, and the new
 * status is then accepted. Uses its own container, because the shared one is always fully migrated.
 */
class SkippedNoticeMigrationTests {

	private static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer(
			DockerImageName.parse("postgres:17.12-alpine"));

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
	void keepsEveryExistingNoticeAndAcceptsSkippedAfterwards() {
		flyway("18").migrate();
		UUID user = jdbc.queryForObject("""
				INSERT INTO users (full_name, phone, password_hash) VALUES ('Test User', '+8801712345678', 'hash')
				RETURNING id""", UUID.class);
		UUID slot = jdbc.queryForObject("""
				INSERT INTO delivery_slots (start_at, end_at, capacity_units)
				VALUES (now() + interval '2 days', now() + interval '2 days 2 hours', 10) RETURNING id""", UUID.class);
		UUID order = jdbc.queryForObject("""
				INSERT INTO orders (order_number, user_id, delivery_slot_id, status, customer_name, customer_phone,
				                    delivery_address, delivery_area, delivery_zone_id, subtotal, delivery_fee,
				                    discount_amount, total_amount, payment_method, idempotency_key,
				                    cancellation_deadline, request_hash)
				VALUES ('BB-TEST-' || nextval('order_number_seq'), ?, ?, 'CONFIRMED'::order_status, 'Test Customer',
				        '+8801712345678', 'House 1, Road 2', 'Test Zone', (SELECT id FROM delivery_zones LIMIT 1),
				        1000.00, 100.00, 0.00, 1100.00, 'COD'::payment_method, gen_random_uuid(),
				        now() + interval '1 day', repeat('a', 64))
				RETURNING id""", UUID.class, user, slot);
		seed(order, user, "ORDER_RECEIVED", "PENDING", "");
		seed(order, user, "ORDER_CONFIRMED", "SENT", ", sent_at = now(), provider = 'fake', provider_message_id = 'm-1'");
		seed(order, user, "ORDER_DISPATCHED", "FAILED", ", failed_at = now(), failure_code = '4025', provider = 'fake'");
		seed(order, user, "ORDER_CANCELLED", "EXPIRED", ", failed_at = now(), failure_code = 'EXPIRED', provider = 'fake'");
		String before = notices("to_jsonb(t)");

		flyway("19").migrate();

		// Nothing existing changed; the two new columns are empty everywhere.
		assertThat(notices("to_jsonb(t) - 'skipped_at' - 'skip_reason'")).isEqualTo(before);
		assertThat(jdbc.queryForObject(
				"SELECT count(*) FROM notifications WHERE skipped_at IS NOT NULL OR skip_reason IS NOT NULL",
				Integer.class)).isZero();
		assertThat(jdbc.queryForList("SELECT status::text FROM notifications ORDER BY created_at, kind", String.class))
			.containsExactlyInAnyOrder("PENDING", "SENT", "FAILED", "EXPIRED");
		assertThat(jdbc.queryForList(
				"SELECT enumlabel FROM pg_enum WHERE enumtypid = 'notification_status'::regtype ORDER BY enumsortorder",
				String.class))
			.containsExactly("PENDING", "SENT", "FAILED", "EXPIRED", "SKIPPED");

		// A legitimate skipped notice is now accepted; the others are still final.
		jdbc.update("""
				INSERT INTO notifications (outbox_event_id, order_id, user_id, kind, channel, recipient, body, status,
				                           skipped_at, skip_reason)
				VALUES (gen_random_uuid(), ?, ?, 'ORDER_EXPIRED', 'SMS', '+8801712345678', 'text', 'SKIPPED',
				        now(), 'SMS_DISABLED')""", order, user);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM notifications WHERE status::text = 'SKIPPED'",
				Integer.class)).isEqualTo(1);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_notification_final'",
				Integer.class)).isEqualTo(1);
		// The still-pending notice can end as skipped, which is how disabling SMS ends it.
		jdbc.update("""
				UPDATE notifications SET status = 'SKIPPED', skipped_at = now(), skip_reason = 'SMS_DISABLED'
				WHERE kind = 'ORDER_RECEIVED'""");
		List<String> statuses = jdbc.queryForList("SELECT status::text FROM notifications ORDER BY kind", String.class);
		assertThat(statuses).containsExactlyInAnyOrder("SKIPPED", "SENT", "FAILED", "EXPIRED", "SKIPPED");
	}

	private static void seed(UUID order, UUID user, String kind, String status, String extra) {
		jdbc.update("""
				INSERT INTO notifications (outbox_event_id, order_id, user_id, kind, channel, recipient, body)
				VALUES (gen_random_uuid(), ?, ?, ?, 'SMS', '+8801712345678', 'text')""", order, user, kind);
		if (!"PENDING".equals(status)) {
			jdbc.update("UPDATE notifications SET status = ?::notification_status" + extra + " WHERE kind = ?", status,
					kind);
		}
	}

	private static String notices(String expression) {
		return jdbc.queryForObject("SELECT jsonb_agg(" + expression + " ORDER BY t.kind)::text FROM notifications t",
				String.class);
	}

}
