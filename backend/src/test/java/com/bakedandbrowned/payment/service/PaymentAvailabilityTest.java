package com.bakedandbrowned.payment.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import java.util.List;

import org.junit.jupiter.api.Test;

import com.bakedandbrowned.notification.sms.SmsMode;
import com.bakedandbrowned.ordering.dto.OrderDtos.PaymentMethod;
import com.bakedandbrowned.payment.dto.PaymentDtos.ManualPaymentProvider;
import com.bakedandbrowned.payment.gateway.PaymentGateway;
import com.bakedandbrowned.payment.gateway.PaymentGateways;
import com.bakedandbrowned.payment.service.ManualPaymentProperties.Account;

/**
 * Which methods checkout accepts: cash on delivery always; MANUAL and ONLINE when configured, and
 * only while SMS is not explicitly disabled (ADR-0034).
 */
class PaymentAvailabilityTest {

	private static final Account ACCOUNT = new Account(ManualPaymentProvider.BKASH, "bKash (Merchant)", "Baked & Browned",
			"01700000000", null);

	private static PaymentGateways gateway(boolean present) {
		PaymentGateway fake = mock(PaymentGateway.class);
		org.mockito.Mockito.when(fake.provider()).thenReturn("fake");
		return new PaymentGateways(present ? List.of(fake) : List.of(), null);
	}

	private static PaymentAvailability of(boolean gateway, boolean account, SmsMode mode) {
		return new PaymentAvailability(gateway(gateway), new ManualPaymentProperties(account ? List.of(ACCOUNT) : null),
				mode);
	}

	@Test
	void withSmsEnabledEveryConfiguredMethodIsOffered() {
		assertThat(of(false, false, SmsMode.SSL_WIRELESS).methods()).containsExactly(PaymentMethod.COD);
		assertThat(of(false, true, SmsMode.SSL_WIRELESS).methods()).containsExactly(PaymentMethod.COD,
				PaymentMethod.MANUAL);
		assertThat(of(true, false, SmsMode.SSL_WIRELESS).methods()).containsExactly(PaymentMethod.COD,
				PaymentMethod.ONLINE);
		PaymentAvailability all = of(true, true, SmsMode.SSL_WIRELESS);
		assertThat(all.methods()).containsExactly(PaymentMethod.COD, PaymentMethod.MANUAL, PaymentMethod.ONLINE);
		assertThat(all.manual()).isTrue();
		assertThat(all.online()).isTrue();
	}

	@Test
	void withSmsDisabledOnlyCashOnDeliveryIsOfferedWhateverIsConfigured() {
		for (boolean gateway : new boolean[] { false, true }) {
			for (boolean account : new boolean[] { false, true }) {
				PaymentAvailability availability = of(gateway, account, SmsMode.DISABLED);
				assertThat(availability.methods()).as("gateway %s, account %s", gateway, account)
					.containsExactly(PaymentMethod.COD);
				assertThat(availability.manual()).isFalse();
				assertThat(availability.online()).isFalse();
			}
		}
	}

}
