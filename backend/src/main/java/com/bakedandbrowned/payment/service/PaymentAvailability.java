package com.bakedandbrowned.payment.service;

import java.util.ArrayList;
import java.util.List;

import org.springframework.stereotype.Component;

import com.bakedandbrowned.notification.sms.SmsMode;
import com.bakedandbrowned.ordering.dto.OrderDtos.PaymentMethod;
import com.bakedandbrowned.payment.gateway.PaymentGateways;

/**
 * Which payment methods this deployment accepts for new orders. Cash on delivery is always
 * accepted. MANUAL needs receiving accounts and ONLINE needs an active gateway, and neither is
 * accepted when SMS is explicitly disabled (ADR-0034): a customer who pays in advance needs the
 * payment, confirmation and refund notices that SMS would carry. The answer is fixed at startup.
 * <p>
 * This is the one rule checkout, the method list and new gateway sessions all consult, so hiding a
 * method in the browser is never the only thing keeping it unavailable. Existing orders, payments,
 * callbacks, refunds and reconciliation are not decided here and are unaffected.
 */
@Component
public class PaymentAvailability {

	private final boolean manual;

	private final boolean online;

	PaymentAvailability(PaymentGateways gateways, ManualPaymentProperties manualProperties, SmsMode smsMode) {
		boolean cashOnly = smsMode == SmsMode.DISABLED;
		this.manual = !cashOnly && !manualProperties.accounts().isEmpty();
		this.online = !cashOnly && gateways.active().isPresent();
	}

	/** Receiving accounts are configured, and advance payment is allowed. */
	public boolean manual() {
		return manual;
	}

	/** A gateway is active, and advance payment is allowed. */
	public boolean online() {
		return online;
	}

	/** The methods checkout offers, in display order. */
	public List<PaymentMethod> methods() {
		List<PaymentMethod> available = new ArrayList<>();
		available.add(PaymentMethod.COD);
		if (manual) {
			available.add(PaymentMethod.MANUAL);
		}
		if (online) {
			available.add(PaymentMethod.ONLINE);
		}
		return List.copyOf(available);
	}

}
