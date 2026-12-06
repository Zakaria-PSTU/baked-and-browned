package com.bakedandbrowned.notification.service;

import java.sql.Timestamp;
import java.util.List;
import java.util.UUID;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.bakedandbrowned.notification.dto.NoticeDtos.AdminNotice;

/** Read-only view of the notices of an order, for the ADMIN order detail. */
@Service
@Transactional(readOnly = true)
public class NoticeQueries {

	private final JdbcTemplate jdbc;

	public NoticeQueries(JdbcTemplate jdbc) {
		this.jdbc = jdbc;
	}

	/** Every notice of the order, oldest first: sent, failed, expired and skipped are all shown. */
	public List<AdminNotice> forOrder(UUID orderId) {
		return jdbc.query("""
				SELECT kind, channel::text AS channel, status::text AS status, created_at,
				       coalesce(sent_at, failed_at, skipped_at) AS resolved_at,
				       coalesce(skip_reason, failure_code) AS reason
				FROM notifications WHERE order_id = ? ORDER BY created_at, id""", (rs, row) -> {
			Timestamp resolved = rs.getTimestamp("resolved_at");
			return new AdminNotice(rs.getString("kind"), rs.getString("channel"), rs.getString("status"),
					rs.getTimestamp("created_at").toInstant(), resolved == null ? null : resolved.toInstant(),
					rs.getString("reason"));
		}, orderId);
	}

}
