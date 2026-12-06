package com.bakedandbrowned;

import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.ActiveProfiles;

/**
 * {@link IntegrationTest} with SMS explicitly disabled (ADR-0034): {@code app.notifications.sms.mode=disabled},
 * so no SmsSender exists and only cash on delivery is offered. It configures no manual receiving
 * account, which that mode refuses at startup. Subclasses of an {@code @IntegrationTest} base class
 * use this annotation instead; the closest one applies.
 */
@Target(ElementType.TYPE)
@Retention(RetentionPolicy.RUNTIME)
@Documented
@SpringBootTest(properties = { "app.security.jwt.allow-ephemeral-key=true", "app.scheduling.enabled=false",
		"app.payments.proof-storage.directory=target/test-payment-proofs", "app.notifications.sms.mode=disabled" })
@ActiveProfiles("test")
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
public @interface SmsDisabledIntegrationTest {

}
