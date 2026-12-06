package com.bakedandbrowned.payment.controller;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.bakedandbrowned.payment.dto.PaymentDtos.PaymentMethods;
import com.bakedandbrowned.payment.service.PaymentAvailability;

/**
 * Contract {@code listPaymentMethods}: which payment methods checkout offers in this deployment.
 * Both inputs are fixed at startup, so the answer is computed once.
 */
@RestController
@RequestMapping("/api/v1/payments")
public class PaymentMethodController {

	private final PaymentMethods methods;

	PaymentMethodController(PaymentAvailability availability) {
		this.methods = new PaymentMethods(availability.methods());
	}

	@GetMapping("/methods")
	PaymentMethods methods() {
		return methods;
	}

}
