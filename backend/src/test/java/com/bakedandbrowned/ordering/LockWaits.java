package com.bakedandbrowned.ordering;

import static org.assertj.core.api.Assertions.fail;

import java.time.Duration;

import org.springframework.jdbc.core.JdbcTemplate;

/**
 * Lets a concurrency test wait until PostgreSQL itself reports that other transactions are queued
 * on a lock, so the interleaving under test is certain rather than a matter of timing.
 */
final class LockWaits {

	private static final Duration LIMIT = Duration.ofSeconds(30);

	private LockWaits() {
	}

	static void await(JdbcTemplate jdbc, int sessions) throws InterruptedException {
		long deadline = System.nanoTime() + LIMIT.toNanos();
		Integer waiting = 0;
		while (System.nanoTime() < deadline) {
			waiting = jdbc.queryForObject("""
					SELECT count(*) FROM pg_stat_activity
					WHERE datname = current_database() AND wait_event_type = 'Lock'""", Integer.class);
			if (waiting != null && waiting == sessions) {
				return;
			}
			Thread.sleep(20);
		}
		fail("Expected " + sessions + " sessions waiting on a lock, saw " + waiting);
	}

}
