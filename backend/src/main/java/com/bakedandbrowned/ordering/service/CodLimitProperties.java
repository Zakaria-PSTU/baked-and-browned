package com.bakedandbrowned.ordering.service;

import java.math.BigDecimal;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * {@code app.orders.cod.*} (ADR-0036).
 *
 * @param maxTotal the largest server-calculated order total, delivery fee included, in BDT, that may
 * be paid cash on delivery
 * @param maxActiveOrders the most cash-on-delivery orders one account may have in progress
 */
@ConfigurationProperties("app.orders.cod")
public record CodLimitProperties(BigDecimal maxTotal, int maxActiveOrders) {

	public CodLimitProperties {
		if (maxTotal == null || maxTotal.signum() <= 0 || maxActiveOrders < 1) {
			throw new IllegalArgumentException("app.orders.cod needs a positive max-total and max-active-orders");
		}
	}

}
