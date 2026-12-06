package com.bakedandbrowned.notification.controller;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.bakedandbrowned.notification.dto.NoticeDtos.NotificationChannels;
import com.bakedandbrowned.notification.sms.SmsMode;

/**
 * Contract {@code getNotificationChannels} (v1.9): whether customers are told about their order by
 * SMS in this deployment. Fixed at startup. Lets pages avoid promising an SMS that will not come.
 */
@RestController
@RequestMapping("/api/v1/notifications")
public class NotificationChannelController {

	private final NotificationChannels channels;

	NotificationChannelController(SmsMode mode) {
		this.channels = new NotificationChannels(mode != SmsMode.DISABLED);
	}

	@GetMapping("/channels")
	NotificationChannels channels() {
		return channels;
	}

}
