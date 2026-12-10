package com.bakedandbrowned.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import java.lang.reflect.Method;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import javax.sql.DataSource;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MvcResult;

import com.bakedandbrowned.common.value.PhoneNumber;
import com.bakedandbrowned.identity.lock.IdentityLocks;
import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig;
import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig.OperatorFactors;
import com.bakedandbrowned.identity.service.AdminProvisioningService;
import com.bakedandbrowned.identity.service.AdminProvisioningService.InvalidAdminInput;
import com.bakedandbrowned.identity.service.AdminProvisioningService.ProvisioningRefused;
import com.bakedandbrowned.identity.service.AdminProvisioningService.ResetKind;
import com.bakedandbrowned.identity.service.PrivilegedOperator;

import tools.jackson.databind.JsonNode;

/**
 * ADR-0037, D6 and D7, checkpoint 8B.3: the privileged operator commands need an enabled, enrolled
 * ADMIN with the right password and a fresh one-time code, through the same verifier, replay counter and
 * durable attempt limit as web sign-in; the last usable administrator is protected; a factor reset ends
 * everything the old factor opened; and each command is one transaction whose outcomes are explicit.
 * Real factors and real codes throughout ({@link OperatorMfaTestConfig}); nothing in the application is
 * switched off.
 */
@Import(OperatorMfaTestConfig.class)
@ExtendWith(OutputCaptureExtension.class)
class OperatorMfaAuthorizationIntegrationTests extends IdentityIntegrationTest {

	private static final String A_PHONE = "+8801711000501", B_PHONE = "+8801711000502", C_PHONE = "+8801711000503",
			ADMIN_PASSWORD = "an-admin-password-1";

	private static final String REASON = "Phone reported stolen";

	private static final String VERIFIED = "Called back on the number held in the staff file; ID card checked";

	private static final String NO_CODE = "000000";

	@Autowired
	private AdminProvisioningService provisioning;

	@Autowired
	private OperatorFactors factors;

	@Autowired
	private PasswordEncoder encoder;

	@Autowired
	private DataSource dataSource;

	// ------------------------------------------------------------------ the one-time code

	@Test
	void aMissingCodeIsRefusedAndNothingIsCounted() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		String customer = register(phone(), null);
		long step = factors.lastAcceptedStep(a);

		for (String missing : new String[] { null, "", "   " }) {
			assertThat(codeOf(() -> provisioning.disableAccount(new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, missing),
					customer, REASON))).isEqualTo(AdminProvisioningService.PROVISIONER_CODE_MISSING);
		}

		assertThat(enabledOf(customer)).isTrue();
		assertThat(factors.lastAcceptedStep(a)).isEqualTo(step);
		assertThat(attemptFailures(a)).isNull();
		List<Map<String, Object>> refusals = audit(AdminProvisioningService.STATUS_CHANGE_REFUSED);
		assertThat(refusals).hasSize(3).allSatisfy(r -> {
			// Nothing was proven, so no administrator is the actor; the account is only claimed.
			assertThat(r).containsEntry("actor_type", "SYSTEM").containsEntry("actor_user_id", null);
			assertThat((String) r.get("details")).contains("\"claimedProvisionerId\": \"" + a + "\"",
					"\"passwordVerified\": true", "\"totpVerified\": false");
		});
	}

	@Test
	void aWrongCodeIsRefusedAndItsCountPersistsAcrossCommands() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		String customer = register(phone(), null);

		assertThat(codeOf(() -> provisioning.disableAccount(
				new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, factors.wrongCode(a)), customer, REASON)))
			.isEqualTo(AdminProvisioningService.PROVISIONER_CODE_INVALID);
		// The refusal committed what it counted: it is not rolled back with the refused command.
		assertThat(attemptFailures(a)).isEqualTo(1);
		assertThat(codeOf(() -> provisioning.disableAccount(
				new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, factors.wrongCode(a)), customer, REASON)))
			.isEqualTo(AdminProvisioningService.PROVISIONER_CODE_INVALID);
		assertThat(attemptFailures(a)).isEqualTo(2);
		assertThat(enabledOf(customer)).isTrue();

		// A refusal names no authenticated actor, and the verifier's own record is there too.
		List<Map<String, Object>> refusals = audit(AdminProvisioningService.STATUS_CHANGE_REFUSED);
		assertThat(refusals).hasSize(2).allSatisfy(r -> assertThat(r).containsEntry("actor_type", "SYSTEM")
			.containsEntry("reason", AdminProvisioningService.PROVISIONER_CODE_INVALID));
		assertThat(audit("admin.mfa_verification_refused")).hasSize(2);

		// A correct code is accepted and clears the run of failures, as it does on the web.
		provisioning.disableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), customer, REASON);
		assertThat(attemptFailures(a)).isNull();
		assertThat(enabledOf(customer)).isFalse();
	}

	@Test
	void anExpiredCodeIsRefusedAndCounted() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		String customer = register(phone(), null);

		assertThat(codeOf(() -> provisioning.disableAccount(
				new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, factors.expiredCode(a)), customer, REASON)))
			.isEqualTo(AdminProvisioningService.PROVISIONER_CODE_INVALID);

		assertThat(attemptFailures(a)).isEqualTo(1);
		assertThat(enabledOf(customer)).isTrue();
	}

	@Test
	void aReplayedCodeIsRefusedAndCounted() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		String customer = register(phone(), null);
		provisioning.disableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), customer, REASON);
		String spent = factors.replayOfLastAccepted(a);

		assertThat(codeOf(() -> provisioning.enableAccount(new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, spent),
				customer, "Phone recovered"))).isEqualTo(AdminProvisioningService.PROVISIONER_CODE_REPLAYED);

		assertThat(enabledOf(customer)).isFalse();
		assertThat(attemptFailures(a)).isEqualTo(1);
	}

	@Test
	void tenWrongCodesPauseTheAccountAndAPauseIsNotLookedPast() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		String customer = register(phone(), null);
		for (int i = 0; i < 10; i++) {
			assertThat(codeOf(() -> provisioning.disableAccount(
					new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, factors.wrongCode(a)), customer, REASON)))
				.isEqualTo(AdminProvisioningService.PROVISIONER_CODE_INVALID);
		}
		assertThat(attemptFailures(a)).isEqualTo(10);
		long step = factors.lastAcceptedStep(a);

		// During the pause even the right code is not looked at: refused unseen, not counted, not consumed.
		assertThat(codeOf(() -> provisioning.disableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), customer,
				REASON))).isEqualTo(AdminProvisioningService.PROVISIONER_THROTTLED);
		assertThat(attemptFailures(a)).isEqualTo(10);
		assertThat(factors.lastAcceptedStep(a)).isEqualTo(step);

		// The same account-wide pause binds the web: a correct code at /auth/mfa/verify is a 429.
		String token = challengeToken(A_PHONE, ADMIN_PASSWORD);
		MvcResult paused = verify(token, factors.code(a));
		assertThat(paused.getResponse().getStatus()).isEqualTo(429);
		assertThat(paused.getResponse().getHeader(HttpHeaders.RETRY_AFTER)).isNotNull();

		// When the pause is over, the right code is accepted and ends the run.
		factors.clock().advance(Duration.ofMinutes(16));
		provisioning.disableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), customer, REASON);
		assertThat(enabledOf(customer)).isFalse();
		assertThat(attemptFailures(a)).isNull();
	}

	@Test
	void aCodeAcceptedHereCannotBeReplayedOnTheWebAndTheOtherWayRound() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		String customer = register(phone(), null);

		// Operator first: its code is spent for the web.
		provisioning.disableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), customer, REASON);
		String spentByOperator = factors.replayOfLastAccepted(a);
		MvcResult replayedOnWeb = verify(challengeToken(A_PHONE, ADMIN_PASSWORD), spentByOperator);
		assertThat(replayedOnWeb.getResponse().getStatus()).isEqualTo(401);
		assertThat(json.readTree(replayedOnWeb.getResponse().getContentAsString()).get("code").asString())
			.isEqualTo("INVALID_MFA_PROOF");

		// Web first: a code it accepted is spent for the operator.
		MvcResult accepted = verify(challengeToken(A_PHONE, ADMIN_PASSWORD), factors.code(a));
		assertThat(accepted.getResponse().getStatus()).isEqualTo(200);
		String spentByWeb = factors.replayOfLastAccepted(a);
		assertThat(codeOf(() -> provisioning.enableAccount(new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, spentByWeb),
				customer, "Phone recovered"))).isEqualTo(AdminProvisioningService.PROVISIONER_CODE_REPLAYED);
		assertThat(enabledOf(customer)).isFalse();
	}

	// ------------------------------------------------------------------ who may authorize

	@Test
	void unenrolledPendingDisabledAndNonAdminProvisionersAuthorizeNothing() throws Exception {
		UUID unenrolled = admin(B_PHONE, false);
		UUID pending = admin(C_PHONE, false);
		jdbc.update("""
				INSERT INTO admin_totp_factors (user_id, generation, state, envelope_version, key_id, nonce, ciphertext,
				                                pending_expires_at)
				VALUES (?, gen_random_uuid(), 'PENDING', 1, 't', decode('000000000000000000000000', 'hex'),
				        decode(repeat('ab', 36), 'hex'), now() + interval '10 minutes')""", pending);
		UUID disabled = admin("+8801711000504", true);
		jdbc.update("UPDATE users SET enabled = false WHERE id = ?", disabled);
		String customer = register(phone(), null);
		UUID customerId = idOf(customer);

		// Right password, no ACTIVE factor: refused after the password, before any code.
		for (String phone : List.of(B_PHONE, C_PHONE)) {
			assertThat(everyCommandIsRefused(phone, NO_CODE, customer)).containsOnly(
					AdminProvisioningService.PROVISIONER_NOT_ENROLLED);
		}
		assertThat(everyCommandIsRefused("+8801711000504", NO_CODE, customer))
			.containsOnly(AdminProvisioningService.PROVISIONER_DISABLED);
		assertThat(everyCommandIsRefused(customer, NO_CODE, customer))
			.containsOnly(AdminProvisioningService.PROVISIONER_NOT_ADMIN);
		// A wrong password never reaches the code and says nothing about the account.
		assertThat(everyCommandIsRefused(B_PHONE, NO_CODE, customer, "wrong-password-123"))
			.containsOnly(AdminProvisioningService.PROVISIONER_BAD_PASSWORD);

		assertThat(enabledOf(customer)).isTrue();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class)).isEqualTo(3);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_mfa_attempt_state", Integer.class)).isZero();
		assertThat(unenrolled).isNotEqualTo(pending);
		assertThat(role(customerId)).isEqualTo("CUSTOMER");
	}

	@Test
	void noPrivilegedCommandAcceptsAPasswordAlone() {
		for (String name : List.of("provisionAdditionalAdmin", "disableAccount", "enableAccount", "resetFactor")) {
			List<Method> methods = Arrays.stream(AdminProvisioningService.class.getMethods())
				.filter(m -> m.getName().equals(name))
				.toList();
			assertThat(methods).as("%s has exactly one public form", name).hasSize(1);
			assertThat(methods.get(0).getParameterTypes()[0]).as("%s's first parameter", name)
				.isEqualTo(PrivilegedOperator.class);
		}
		// Only the bootstrap takes no authorizer, and it is refused once any ADMIN exists.
		assertThat(Arrays.stream(AdminProvisioningService.class.getMethods())
			.filter(m -> m.getName().startsWith("provision") && m.getParameterTypes().length > 0
					&& m.getParameterTypes()[0] != PrivilegedOperator.class)
			.map(Method::getName)).containsExactly("provisionFirstAdmin");
		PrivilegedOperator operator = new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, "123456");
		assertThat(operator.toString()).doesNotContain(A_PHONE, ADMIN_PASSWORD, "123456");
	}

	@Test
	void theBootstrapIsRefusedOnceAnyAdminExistsAndNeedsNoCode() {
		admin(B_PHONE, false);
		jdbc.update("UPDATE users SET enabled = false WHERE phone = ?", B_PHONE);

		// Even a disabled, unenrolled ADMIN closes the bootstrap.
		assertThat(codeOf(() -> provisioning.provisionFirstAdmin("Store Admin", PhoneNumber.of(A_PHONE), null,
				ADMIN_PASSWORD))).isEqualTo(AdminProvisioningService.ADMIN_ALREADY_EXISTS);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class)).isEqualTo(1);

		jdbc.execute("TRUNCATE users CASCADE");
		provisioning.provisionFirstAdmin("Store Admin", PhoneNumber.of(A_PHONE), null, ADMIN_PASSWORD);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class)).isEqualTo(1);
	}

	@Test
	void successRecordsNameTheAuthorizerAndAProofConsumedByARefusalSaysSo() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		String customer = register(phone(), null);

		provisioning.disableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), customer, REASON);
		// A valid code followed by an expected business refusal: the target is already disabled.
		long step = factors.lastAcceptedStep(a);
		assertThat(codeOf(() -> provisioning.disableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), customer,
				REASON))).isEqualTo(AdminProvisioningService.ALREADY_DISABLED);

		Map<String, Object> success = audit(AdminProvisioningService.ACCOUNT_DISABLED).get(0);
		assertThat(success).containsEntry("actor_type", "ADMIN").containsEntry("actor_user_id", a);
		assertThat((String) success.get("details")).contains("\"passwordVerified\": true", "\"totpVerified\": true",
				"\"processAccountIsVerifiedIdentity\": false");
		Map<String, Object> refusal = audit(AdminProvisioningService.STATUS_CHANGE_REFUSED).get(0);
		assertThat(refusal).containsEntry("actor_type", "ADMIN").containsEntry("actor_user_id", a);
		assertThat((String) refusal.get("details")).contains("\"proofConsumed\": true");
		// The refusal committed the code's step: it is consumed whether or not anything changed.
		assertThat(factors.lastAcceptedStep(a)).isGreaterThan(step);
		assertThat(codeOf(() -> provisioning.enableAccount(
				new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, factors.replayOfLastAccepted(a)), customer, "Recovered")))
			.isEqualTo(AdminProvisioningService.PROVISIONER_CODE_REPLAYED);
	}

	@Test
	void aValidCodeFollowedByARefusalClearsEarlierFailuresAndAnInputRefusalConsumesNothing() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		String customer = register(phone(), null);
		provisioning.disableAccount(new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, factors.code(a)), customer, REASON);
		jdbc.update("INSERT INTO admin_mfa_attempt_state (user_id, consecutive_failures) VALUES (?, 3)", a);
		long step = factors.lastAcceptedStep(a);

		// Refused on its face (a reason that is too short): the code is not judged, so not consumed or counted.
		assertThat(provisioning).isNotNull();
		try {
			provisioning.enableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), customer, "no");
			fail("expected a refusal");
		}
		catch (InvalidAdminInput ex) {
			assertThat(ex.code()).isEqualTo(AdminProvisioningService.INVALID_REASON);
		}
		assertThat(factors.lastAcceptedStep(a)).isEqualTo(step);
		assertThat(attemptFailures(a)).isEqualTo(3);

		// A correct code with a refused business request: the code is consumed and the run of failures ends.
		assertThat(codeOf(() -> provisioning.disableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), customer,
				REASON))).isEqualTo(AdminProvisioningService.ALREADY_DISABLED);
		assertThat(factors.lastAcceptedStep(a)).isGreaterThan(step);
		assertThat(attemptFailures(a)).isNull();
	}

	// ------------------------------------------------------------------ the last usable administrator

	@Test
	void theLastUsableAdminIsProtectedFromBeingDisabledAndUnusableOnesDoNotCount() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID unenrolled = admin(B_PHONE, false);
		UUID disabledButEnrolled = admin(C_PHONE, true);
		jdbc.update("UPDATE users SET enabled = false WHERE id = ?", disabledButEnrolled);

		// B is enabled but cannot sign in, C is enrolled but disabled: neither is a second usable administrator.
		assertThat(codeOf(() -> provisioning.disableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), A_PHONE,
				REASON))).isEqualTo(AdminProvisioningService.LAST_USABLE_ADMIN);
		assertThat(enabledOf(A_PHONE)).isTrue();
		// An unusable administrator may be disabled freely: it removes nothing.
		provisioning.disableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE, REASON);
		assertThat(enabledOf(B_PHONE)).isFalse();
		assertThat(unenrolled).isNotNull();

		// With a second usable administrator, either may go, but not the one left.
		UUID d = enrolledAdmin("+8801711000505");
		provisioning.disableAccount(factors.operator("+8801711000505", ADMIN_PASSWORD, d), A_PHONE, REASON);
		assertThat(enabledOf(A_PHONE)).isFalse();
		assertThat(codeOf(() -> provisioning.disableAccount(factors.operator("+8801711000505", ADMIN_PASSWORD, d),
				"+8801711000505", REASON))).isEqualTo(AdminProvisioningService.LAST_USABLE_ADMIN);
		assertThat(usableAdmins()).isEqualTo(1);
	}

	/**
	 * R1, F02: "usable" means a factor that opens under the keyring, not merely an ACTIVE row. A is the
	 * only administrator who can really sign in; B holds an ACTIVE row naming an unknown key, or damaged
	 * ciphertext. A must not be allowed to disable itself on B's account, and may still reset B.
	 */
	@Test
	void anActiveFactorThatCannotBeOpenedDoesNotMakeAnotherAdministratorUsable() throws Exception {
		for (String damage : List.of("UPDATE admin_totp_factors SET key_id = 'retired-2025' WHERE user_id = ?",
				"UPDATE admin_totp_factors SET ciphertext = decode(repeat('00', 36), 'hex') WHERE user_id = ?")) {
			jdbc.execute("TRUNCATE users CASCADE");
			UUID a = enrolledAdmin(A_PHONE);
			UUID b = enrolledAdmin(B_PHONE);
			jdbc.update(damage, b);
			long step = factors.lastAcceptedStep(a);

			// B has an ACTIVE row and is enabled, but nothing can sign in as B: A is the last usable administrator.
			assertThat(codeOf(() -> provisioning.disableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), A_PHONE,
					REASON))).as(damage).isEqualTo(AdminProvisioningService.LAST_USABLE_ADMIN);
			assertThat(enabledOf(A_PHONE)).isTrue();
			assertThat(usableAdmins()).as("a row-only count would say 2").isEqualTo(2);
			// The refusal followed a valid code, so it consumed it (the documented outcome), and nothing else changed.
			assertThat(factors.lastAcceptedStep(a)).isGreaterThan(step);
			assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE revoked_at IS NOT NULL",
					Integer.class)).isZero();

			// A can still reset B's unreadable factor: no all-factors check blocks the recovery.
			AdminProvisioningService.FactorResetResult reset = provisioning.resetFactor(
					factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE, ResetKind.LOST_DEVICE, REASON, VERIFIED);
			assertThat(reset.accountId()).isEqualTo(b);
			assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors WHERE user_id = ?", Integer.class,
					b)).isZero();
		}
	}

	@Test
	void aReadableFactorAmongUnreadableOnesStillCountsAsAnotherUsableAdministrator() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID b = enrolledAdmin(B_PHONE);
		UUID c = enrolledAdmin(C_PHONE);
		jdbc.update("UPDATE admin_totp_factors SET key_id = 'retired-2025' WHERE user_id = ?", b);

		// C opens, so A may be disabled by C; B's unreadable row neither blocks nor helps.
		provisioning.disableAccount(factors.operator(C_PHONE, ADMIN_PASSWORD, c), A_PHONE, REASON);

		assertThat(enabledOf(A_PHONE)).isFalse();
		assertThat(a).isNotEqualTo(b);
	}

	@Test
	void anAdminWithoutAnActiveFactorIsNeverEnabled() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		admin(B_PHONE, false);
		jdbc.update("UPDATE users SET enabled = false WHERE phone = ?", B_PHONE);

		assertThat(codeOf(() -> provisioning.enableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE,
				"Back from leave"))).isEqualTo(AdminProvisioningService.ADMIN_NOT_ENROLLED);
		assertThat(enabledOf(B_PHONE)).isFalse();
	}

	@Test
	void twoAdminsResettingEachOtherAtOnceLeaveExactlyOneUsable() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID b = enrolledAdmin(B_PHONE);
		PrivilegedOperator byA = factors.operator(A_PHONE, ADMIN_PASSWORD, a);
		PrivilegedOperator byB = factors.operator(B_PHONE, ADMIN_PASSWORD, b);

		List<String> outcomes = together(
				() -> codeOf(() -> provisioning.resetFactor(byA, B_PHONE, ResetKind.LOST_DEVICE, REASON, VERIFIED)),
				() -> codeOf(() -> provisioning.resetFactor(byB, A_PHONE, ResetKind.LOST_DEVICE, REASON, VERIFIED)));

		// One reset wins; the other finds its own authorizer no longer enrolled.
		assertThat(outcomes).containsOnlyOnce("OK")
			.contains(AdminProvisioningService.PROVISIONER_NOT_ENROLLED);
		assertThat(usableAdmins()).isEqualTo(1);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors", Integer.class)).isEqualTo(1);
	}

	@Test
	void aDisableAndAResetOfTheOtherAdminAtOnceNeverRemoveBoth() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID b = enrolledAdmin(B_PHONE);
		PrivilegedOperator byA = factors.operator(A_PHONE, ADMIN_PASSWORD, a);
		PrivilegedOperator byB = factors.operator(B_PHONE, ADMIN_PASSWORD, b);

		List<String> outcomes = together(() -> codeOf(() -> provisioning.disableAccount(byA, B_PHONE, REASON)),
				() -> codeOf(() -> provisioning.resetFactor(byB, A_PHONE, ResetKind.LOST_DEVICE, REASON, VERIFIED)));

		assertThat(outcomes).containsOnlyOnce("OK");
		assertThat(usableAdmins()).isEqualTo(1);
	}

	// ------------------------------------------------------------------ normal factor reset

	@Test
	void aResetEndsEverythingTheOldFactorOpenedAndRequiresFreshEnrollment() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID t = enrolledAdmin(B_PHONE);
		Session session = signIn(B_PHONE, t);
		String liveChallenge = challengeToken(B_PHONE, ADMIN_PASSWORD);
		UUID oldGeneration = jdbc.queryForObject("SELECT generation FROM admin_totp_factors WHERE user_id = ?",
				UUID.class, t);
		int version = tokenVersion(t);
		as(session, "/api/v1/admin/orders").andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
			.status().isOk());

		AdminProvisioningService.FactorResetResult reset = provisioning.resetFactor(
				factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE, ResetKind.LOST_DEVICE, REASON, VERIFIED);

		assertThat(reset.accountId()).isEqualTo(t);
		assertThat(reset.removedGeneration()).isEqualTo(oldGeneration);
		assertThat(reset.sessionsRevoked()).isPositive();
		assertThat(reset.accountDisabled()).isFalse();
		// The factor is gone, the generation and the token version moved (the V22 trigger did the latter).
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors WHERE user_id = ?", Integer.class, t))
			.isZero();
		assertThat(jdbc.queryForObject("SELECT security_generation FROM users WHERE id = ?", Integer.class, t))
			.isEqualTo(1);
		assertThat(tokenVersion(t)).isEqualTo(version + 1);
		assertThat(jdbc.queryForList("SELECT DISTINCT revoke_reason FROM refresh_tokens WHERE user_id = ?",
				String.class, t)).containsExactly("FACTOR_RESET");
		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL",
				Integer.class, t)).isZero();
		assertThat(jdbc.queryForObject("""
				SELECT count(*) FROM admin_mfa_challenges WHERE user_id = ? AND invalidated_at IS NULL
				AND consumed_at IS NULL""", Integer.class, t)).isZero();
		// Every old credential is dead at once: the access token, the refresh token, the outstanding challenge.
		as(session, "/api/v1/admin/orders").andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
			.status().isUnauthorized());
		mockMvc.perform(refreshRequest(session))
			.andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isUnauthorized());
		assertThat(verify(liveChallenge, NO_CODE).getResponse().getStatus()).isEqualTo(401);
		// Even the right password gets nothing but "enroll first".
		assertThat(loginWithoutSession(B_PHONE, ADMIN_PASSWORD, 403).get("code").asString())
			.isEqualTo("MFA_ENROLLMENT_REQUIRED");

		// The record names the authorizer and the target, the reason, and the operator's assertion as an assertion.
		Map<String, Object> record = audit(AdminProvisioningService.FACTOR_RESET).get(0);
		assertThat(record).containsEntry("actor_type", "ADMIN")
			.containsEntry("actor_user_id", a)
			.containsEntry("entity_id", t)
			.containsEntry("reason", REASON);
		assertThat((String) record.get("details")).contains("\"resetKind\": \"LOST_DEVICE\"",
				"\"targetIdentityVerification\": \"" + VERIFIED + "\"", "\"targetIdentityVerifiedByApplication\": false",
				"\"removedGeneration\": \"" + oldGeneration + "\"", "\"accountDisabled\": false");

		// A new factor, a new generation: a code of the old one means nothing, and the new one signs in.
		UUID fresh = factors.enroll(t);
		assertThat(fresh).isNotEqualTo(oldGeneration);
		MvcResult again = verify(challengeToken(B_PHONE, ADMIN_PASSWORD), factors.code(t));
		assertThat(again.getResponse().getStatus()).isEqualTo(200);
	}

	@Test
	void aResetDoesNotClearTheTargetsAttemptBudget() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID t = enrolledAdmin(B_PHONE);
		jdbc.update("""
				INSERT INTO admin_mfa_attempt_state (user_id, consecutive_failures, cooldown_until)
				VALUES (?, 10, now() + interval '15 minutes')""", t);
		Map<String, Object> before = jdbc.queryForMap("SELECT consecutive_failures, cooldown_until FROM admin_mfa_attempt_state WHERE user_id = ?", t);

		provisioning.resetFactor(factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE, ResetKind.LOST_DEVICE, REASON,
				VERIFIED);

		assertThat(jdbc.queryForMap("SELECT consecutive_failures, cooldown_until FROM admin_mfa_attempt_state WHERE user_id = ?", t))
			.isEqualTo(before);
		// So a freshly enrolled factor is still paused: the reset is no way around the limit.
		factors.enroll(t);
		MvcResult paused = verify(challengeToken(B_PHONE, ADMIN_PASSWORD), factors.code(t));
		assertThat(paused.getResponse().getStatus()).isEqualTo(429);
	}

	@Test
	void suspectedCompromiseAlsoClosesTheAccountUntilItsPasswordIsReplaced() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID t = enrolledAdmin(B_PHONE);
		Session session = signIn(B_PHONE, t);

		AdminProvisioningService.FactorResetResult reset = provisioning.resetFactor(
				factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE, ResetKind.SUSPECTED_COMPROMISE,
				"Phone and notes stolen", VERIFIED);

		assertThat(reset.accountDisabled()).isTrue();
		assertThat(enabledOf(B_PHONE)).isFalse();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors WHERE user_id = ?", Integer.class, t))
			.isZero();
		as(session, "/api/v1/admin/orders").andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
			.status().isUnauthorized());
		// Not even the password signs in, and no command re-enables it without a factor, which a disabled account cannot enroll.
		loginWithoutSession(B_PHONE, ADMIN_PASSWORD, 401);
		assertThat(codeOf(() -> provisioning.enableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE,
				"Back at work"))).isEqualTo(AdminProvisioningService.ADMIN_NOT_ENROLLED);
		assertThat(enabledOf(B_PHONE)).isFalse();
		assertThat((String) audit(AdminProvisioningService.FACTOR_RESET).get(0).get("details"))
			.contains("\"resetKind\": \"SUSPECTED_COMPROMISE\"", "\"accountDisabled\": true");
	}

	@Test
	void resetRefusalsChangeNothingAndAreAuditedAgainstTheAuthorizer() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID unenrolled = admin(B_PHONE, false);
		UUID disabled = enrolledAdmin(C_PHONE);
		jdbc.update("UPDATE users SET enabled = false WHERE id = ?", disabled);
		String customer = register(phone(), null);
		int generation = jdbc.queryForObject("SELECT security_generation FROM users WHERE id = ?", Integer.class, a);

		assertThat(resetCode(a, A_PHONE)).isEqualTo(AdminProvisioningService.SELF_RESET);
		assertThat(resetCode(a, customer)).isEqualTo(AdminProvisioningService.TARGET_NOT_ADMIN);
		assertThat(resetCode(a, "+8801799999999")).isEqualTo(AdminProvisioningService.ACCOUNT_NOT_FOUND);
		assertThat(resetCode(a, B_PHONE)).isEqualTo(AdminProvisioningService.TARGET_NOT_ENROLLED);
		assertThat(resetCode(a, C_PHONE)).isEqualTo(AdminProvisioningService.TARGET_DISABLED);

		assertThat(jdbc.queryForObject("SELECT security_generation FROM users WHERE id = ?", Integer.class, a))
			.isEqualTo(generation);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors", Integer.class)).isEqualTo(2);
		assertThat(audit(AdminProvisioningService.FACTOR_RESET_REFUSED)).hasSize(5)
			.allSatisfy(r -> assertThat(r).containsEntry("actor_type", "ADMIN").containsEntry("actor_user_id", a));
		assertThat(unenrolled).isNotNull();

		// A reason or an identity statement that is too short is refused before any code is judged.
		long step = factors.lastAcceptedStep(a);
		for (String[] bad : new String[][] { { "no", VERIFIED }, { REASON, "ok" } }) {
			try {
				provisioning.resetFactor(factors.operator(A_PHONE, ADMIN_PASSWORD, a), C_PHONE, ResetKind.LOST_DEVICE,
						bad[0], bad[1]);
				fail("expected a refusal");
			}
			catch (InvalidAdminInput ex) {
				assertThat(ex.code()).isIn(AdminProvisioningService.INVALID_REASON,
						AdminProvisioningService.INVALID_IDENTITY_VERIFICATION);
			}
		}
		assertThat(factors.lastAcceptedStep(a)).isEqualTo(step);
	}

	// ------------------------------------------------------------------ suspected compromise: containment and recovery (R1, F03)

	private static final String NEW_PASSWORD = "a-replacement-password-9";

	@Test
	void aSuspectedCompromiseIsContainedWhateverFactorStateTheAccountHolds() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID pending = admin(B_PHONE, false);
		jdbc.update("""
				INSERT INTO admin_totp_factors (user_id, generation, state, envelope_version, key_id, nonce, ciphertext,
				                                pending_expires_at)
				VALUES (?, gen_random_uuid(), 'PENDING', 1, 't', decode('000000000000000000000000', 'hex'),
				        decode(repeat('ab', 36), 'hex'), now() + interval '10 minutes')""", pending);
		UUID absent = admin(C_PHONE, false);
		jdbc.update("""
				INSERT INTO refresh_tokens (user_id, token_hash, expires_at, family_id, family_expires_at, token_version)
				VALUES (?, 'legacy-session-hash-1', now() + interval '1 day', gen_random_uuid(), now() + interval '1 day',
				        (SELECT token_version FROM users WHERE id = ?))""", absent, absent);

		for (String phone : List.of(B_PHONE, C_PHONE)) {
			AdminProvisioningService.FactorResetResult result = provisioning.resetFactor(
					factors.operator(A_PHONE, ADMIN_PASSWORD, a), phone, ResetKind.SUSPECTED_COMPROMISE, REASON, VERIFIED);
			assertThat(result.accountDisabled()).as(phone).isTrue();
			assertThat(enabledOf(phone)).as(phone).isFalse();
			assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors WHERE user_id = ?", Integer.class,
					idOf(phone))).as(phone).isZero();
		}
		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL",
				Integer.class, absent)).isZero();
		assertThat(jdbc.queryForObject("SELECT security_generation FROM users WHERE id = ?", Integer.class, absent))
			.isEqualTo(1);
		// A lost device still needs a factor to reset: that refusal is unchanged.
		admin("+8801711000510", false);
		assertThat(codeOf(() -> provisioning.resetFactor(factors.operator(A_PHONE, ADMIN_PASSWORD, a), "+8801711000510",
				ResetKind.LOST_DEVICE, REASON, VERIFIED))).isEqualTo(AdminProvisioningService.TARGET_NOT_ENROLLED);
	}

	@Test
	void aContainedAdminIsRecoveredOnlyThroughTheSeparatelyAuthorizedCommandAndMustEnrollAfresh() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID t = enrolledAdmin(B_PHONE);
		Session session = signIn(B_PHONE, t);
		String challenge = challengeToken(B_PHONE, ADMIN_PASSWORD);
		jdbc.update("""
				INSERT INTO admin_mfa_attempt_state (user_id, consecutive_failures) VALUES (?, 4)""", t);
		provisioning.resetFactor(factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE, ResetKind.SUSPECTED_COMPROMISE,
				"Phone and notes stolen", VERIFIED);
		// Contained: the generic enable cannot bring it back.
		assertThat(codeOf(() -> provisioning.enableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE,
				"Back at work"))).isEqualTo(AdminProvisioningService.ADMIN_NOT_ENROLLED);
		int generation = jdbc.queryForObject("SELECT security_generation FROM users WHERE id = ?", Integer.class, t);
		int version = tokenVersion(t);
		// Containment already ended the sessions; a straggler row (as a lost race could leave) must end too.
		jdbc.update("""
				INSERT INTO refresh_tokens (user_id, token_hash, expires_at, family_id, family_expires_at, token_version)
				VALUES (?, 'straggler-session-hash-1', now() + interval '1 day', gen_random_uuid(), now() + interval '1 day', ?)""",
				t, version);

		AdminProvisioningService.CompromiseRecoveryResult recovered = provisioning.recoverCompromised(
				factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE, "Owner approved after a new device", VERIFIED,
				NEW_PASSWORD);

		assertThat(recovered.accountId()).isEqualTo(t);
		assertThat(enabledOf(B_PHONE)).isTrue();
		assertThat(recovered.sessionsRevoked()).isEqualTo(1);
		assertThat(jdbc.queryForObject("SELECT security_generation FROM users WHERE id = ?", Integer.class, t))
			.isEqualTo(generation + 1);
		assertThat(tokenVersion(t)).isGreaterThan(version);
		// Old session, old challenge and old password: nothing opens.
		as(session, "/api/v1/admin/orders").andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
			.status().isUnauthorized());
		mockMvc.perform(refreshRequest(session))
			.andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isUnauthorized());
		assertThat(verify(challenge, NO_CODE).getResponse().getStatus()).isEqualTo(401);
		loginWithoutSession(B_PHONE, ADMIN_PASSWORD, 401);
		// The new password reaches only "enroll first": no session, no challenge.
		assertThat(loginWithoutSession(B_PHONE, NEW_PASSWORD, 403).get("code").asString())
			.isEqualTo("MFA_ENROLLMENT_REQUIRED");
		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL",
				Integer.class, t)).isZero();
		// And it authorizes nothing: enabled, right password, but no factor.
		String customer = register(phone(), null);
		assertThat(codeOf(() -> provisioning.disableAccount(new PrivilegedOperator(B_PHONE, NEW_PASSWORD, NO_CODE),
				customer, REASON))).isEqualTo(AdminProvisioningService.PROVISIONER_NOT_ENROLLED);
		// The attempt budget is as it was.
		assertThat(attemptFailures(t)).isEqualTo(4);
		assertThat(jdbc.queryForList("SELECT DISTINCT revoke_reason FROM refresh_tokens WHERE user_id = ?", String.class,
				t)).contains("COMPROMISE_RECOVERY");

		Map<String, Object> record = audit(AdminProvisioningService.COMPROMISE_RECOVERED).get(0);
		assertThat(record).containsEntry("actor_type", "ADMIN").containsEntry("actor_user_id", a)
			.containsEntry("entity_id", t);
		assertThat((String) record.get("details")).contains("\"passwordReplaced\": true",
				"\"accountEnabledWithoutFactor\": true", "\"targetIdentityVerifiedByApplication\": false",
				"\"totpVerified\": true");
		assertThat(String.join("\n", jdbc.queryForList("SELECT coalesce(reason, '') || ' ' || details::text FROM audit_events",
				String.class))).doesNotContain(NEW_PASSWORD, ADMIN_PASSWORD);

		// Fresh enrollment, then a valid proof: only then a session.
		factors.enroll(t);
		MvcResult opened = verify(challengeToken(B_PHONE, NEW_PASSWORD), factors.code(t));
		assertThat(opened.getResponse().getStatus()).isEqualTo(200);
	}

	@Test
	void recoveryRefusalsAndUnauthorizedAttemptsChangeNothing() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID t = enrolledAdmin(B_PHONE);
		UUID unenrolled = admin(C_PHONE, false);
		String customer = register(phone(), null);
		provisioning.resetFactor(factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE, ResetKind.SUSPECTED_COMPROMISE,
				REASON, VERIFIED);
		String hash = jdbc.queryForObject("SELECT password_hash FROM users WHERE id = ?", String.class, t);
		int generation = jdbc.queryForObject("SELECT security_generation FROM users WHERE id = ?", Integer.class, t);

		// Not authorized: no code, wrong code, wrong password, an unenrolled or disabled or non-admin authorizer.
		assertThat(recoverCode(new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, null), B_PHONE))
			.isEqualTo(AdminProvisioningService.PROVISIONER_CODE_MISSING);
		assertThat(recoverCode(new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, factors.wrongCode(a)), B_PHONE))
			.isEqualTo(AdminProvisioningService.PROVISIONER_CODE_INVALID);
		assertThat(recoverCode(new PrivilegedOperator(A_PHONE, "a-wrong-password-9", NO_CODE), B_PHONE))
			.isEqualTo(AdminProvisioningService.PROVISIONER_BAD_PASSWORD);
		assertThat(recoverCode(new PrivilegedOperator(C_PHONE, ADMIN_PASSWORD, NO_CODE), B_PHONE))
			.isEqualTo(AdminProvisioningService.PROVISIONER_NOT_ENROLLED);
		assertThat(recoverCode(new PrivilegedOperator(B_PHONE, ADMIN_PASSWORD, NO_CODE), B_PHONE))
			.isEqualTo(AdminProvisioningService.PROVISIONER_DISABLED);
		assertThat(recoverCode(new PrivilegedOperator(customer, PASSWORD, NO_CODE), B_PHONE))
			.isEqualTo(AdminProvisioningService.PROVISIONER_NOT_ADMIN);
		// Authorized, then refused for the request itself.
		assertThat(recoverCode(factors.operator(A_PHONE, ADMIN_PASSWORD, a), A_PHONE))
			.as("an administrator cannot recover itself").isEqualTo(AdminProvisioningService.SELF_RESET);
		assertThat(recoverCode(factors.operator(A_PHONE, ADMIN_PASSWORD, a), customer))
			.isEqualTo(AdminProvisioningService.TARGET_NOT_ADMIN);
		assertThat(recoverCode(factors.operator(A_PHONE, ADMIN_PASSWORD, a), "+8801799999999"))
			.isEqualTo(AdminProvisioningService.ACCOUNT_NOT_FOUND);
		assertThat(codeOf(() -> provisioning.recoverCompromised(factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE,
				REASON, VERIFIED, ADMIN_PASSWORD))).as("reuse of the current password")
			.isEqualTo(AdminProvisioningService.PASSWORD_REUSED);
		// The account is enabled: not a recovery target (it was never contained).
		assertThat(recoverCode(factors.operator(A_PHONE, ADMIN_PASSWORD, a), C_PHONE))
			.isEqualTo(AdminProvisioningService.TARGET_NOT_DISABLED);

		assertThat(jdbc.queryForObject("SELECT password_hash FROM users WHERE id = ?", String.class, t)).isEqualTo(hash);
		assertThat(jdbc.queryForObject("SELECT security_generation FROM users WHERE id = ?", Integer.class, t))
			.isEqualTo(generation);
		assertThat(enabledOf(B_PHONE)).isFalse();
		assertThat(enabledOf(C_PHONE)).isTrue();
		assertThat(audit(AdminProvisioningService.COMPROMISE_RECOVERED)).isEmpty();

		// Input rules are decided before any code is judged, so they spend none.
		long step = factors.lastAcceptedStep(a);
		for (String[] bad : new String[][] { { "no", VERIFIED, NEW_PASSWORD }, { REASON, "ok", NEW_PASSWORD },
				{ REASON, VERIFIED, "short" } }) {
			try {
				provisioning.recoverCompromised(factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE, bad[0], bad[1], bad[2]);
				fail("expected a refusal");
			}
			catch (InvalidAdminInput ex) {
				assertThat(ex.code()).isIn(AdminProvisioningService.INVALID_REASON,
						AdminProvisioningService.INVALID_IDENTITY_VERIFICATION, AdminProvisioningService.WEAK_PASSWORD);
			}
		}
		assertThat(factors.lastAcceptedStep(a)).isEqualTo(step);
		assertThat(unenrolled).isNotNull();
	}

	@Test
	void aRecoveryThatFailsHalfwayRollsBackThePasswordTheFactorStateAndTheCode() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID t = admin(B_PHONE, false);
		jdbc.update("""
				INSERT INTO admin_totp_factors (user_id, generation, state, envelope_version, key_id, nonce, ciphertext,
				                                pending_expires_at)
				VALUES (?, gen_random_uuid(), 'PENDING', 1, 't', decode('000000000000000000000000', 'hex'),
				        decode(repeat('ab', 36), 'hex'), now() + interval '10 minutes')""", t);
		jdbc.update("UPDATE users SET enabled = false WHERE id = ?", t);
		String hash = jdbc.queryForObject("SELECT password_hash FROM users WHERE id = ?", String.class, t);
		long step = factors.lastAcceptedStep(a);
		PrivilegedOperator authorizer = factors.operator(A_PHONE, ADMIN_PASSWORD, a);

		// The residual factor is removed before the account row is updated; this makes that update fail.
		withTrigger("BEFORE UPDATE ON users FOR EACH ROW WHEN (NEW.security_generation IS DISTINCT FROM OLD.security_generation)",
				() -> assertThat(codeOfFailure(() -> provisioning.recoverCompromised(authorizer, B_PHONE, REASON, VERIFIED,
						NEW_PASSWORD))).isEqualTo("ProvisioningFailed"));

		assertThat(jdbc.queryForObject("SELECT password_hash FROM users WHERE id = ?", String.class, t)).isEqualTo(hash);
		assertThat(enabledOf(B_PHONE)).isFalse();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors WHERE user_id = ?", Integer.class, t))
			.isEqualTo(1);
		assertThat(factors.lastAcceptedStep(a)).isEqualTo(step);
		assertThat(audit(AdminProvisioningService.COMPROMISE_RECOVERY_FAILED)).hasSize(1)
			.allSatisfy(r -> assertThat(r).containsEntry("actor_type", "SYSTEM"));
		// The same proof still works once the fault is gone.
		provisioning.recoverCompromised(authorizer, B_PHONE, REASON, VERIFIED, NEW_PASSWORD);
		assertThat(enabledOf(B_PHONE)).isTrue();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors WHERE user_id = ?", Integer.class, t))
			.isZero();
	}

	// ------------------------------------------------------------------ transaction integrity

	@Test
	void aResetWhoseSuccessAuditFailsChangesNothingAndLeavesTheProofUsable() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID t = enrolledAdmin(B_PHONE);
		Session session = signIn(B_PHONE, t);
		long step = factors.lastAcceptedStep(a);
		PrivilegedOperator authorizer = factors.operator(A_PHONE, ADMIN_PASSWORD, a);

		withTrigger("BEFORE INSERT ON audit_events FOR EACH ROW WHEN (NEW.action = 'admin.mfa_factor_reset')", () -> {
			try {
				provisioning.resetFactor(authorizer, B_PHONE, ResetKind.LOST_DEVICE, REASON, VERIFIED);
				fail("expected the reset to fail");
			}
			catch (AdminProvisioningService.ProvisioningFailed ex) {
				assertThat(ex.getMessage()).contains("nothing was changed").doesNotContain(authorizer.totpCode());
			}
		});

		assertNothingChanged(a, t, session, step);
		assertThat(audit(AdminProvisioningService.FACTOR_RESET_FAILED)).hasSize(1).allSatisfy(r -> {
			assertThat(r).containsEntry("actor_type", "SYSTEM").containsEntry("actor_user_id", null);
			assertThat((String) r.get("details")).contains("\"rolledBack\": true", "\"proofConsumed\": false");
		});
		// The proof was not spent, so the same one works once the fault is gone.
		provisioning.resetFactor(authorizer, B_PHONE, ResetKind.LOST_DEVICE, REASON, VERIFIED);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors WHERE user_id = ?", Integer.class, t))
			.isZero();
	}

	@Test
	void aFailureHalfwayThroughAResetRollsBackTheFactorRemovalToo() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID t = enrolledAdmin(B_PHONE);
		Session session = signIn(B_PHONE, t);
		long step = factors.lastAcceptedStep(a);

		// The factor is deleted before the account row is updated; this makes that update fail.
		withTrigger("BEFORE UPDATE ON users FOR EACH ROW WHEN (NEW.security_generation IS DISTINCT FROM OLD.security_generation)",
				() -> assertThat(codeOfFailure(() -> provisioning.resetFactor(
						factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE, ResetKind.LOST_DEVICE, REASON, VERIFIED)))
					.isEqualTo("ProvisioningFailed"));

		assertNothingChanged(a, t, session, step);
	}

	@Test
	void anUnreadableAuthorizersFactorFailsTheCommandAndSpendsNothing() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		String customer = register(phone(), null);
		PrivilegedOperator authorizer = factors.operator(A_PHONE, ADMIN_PASSWORD, a);
		long step = factors.lastAcceptedStep(a);
		// The factor names a key the keyring does not hold: missing key material fails closed.
		jdbc.update("UPDATE admin_totp_factors SET key_id = 'retired' WHERE user_id = ?", a);

		try {
			provisioning.disableAccount(authorizer, customer, REASON);
			fail("expected a failure");
		}
		catch (AdminProvisioningService.ProvisioningFailed ex) {
			assertThat(ex.getMessage()).contains("MfaUnavailableException").doesNotContain(authorizer.totpCode());
		}

		assertThat(enabledOf(customer)).isTrue();
		assertThat(factors.lastAcceptedStep(a)).isEqualTo(step);
		assertThat(attemptFailures(a)).isNull();
		assertThat(audit(AdminProvisioningService.STATUS_CHANGE_FAILED)).hasSize(1);
	}

	@Test
	void nothingSecretReachesTheLogOrAnExceptionMessage(CapturedOutput output) throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		String customer = register(phone(), null);
		String wrong = factors.wrongCode(a);
		List<String> messages = new ArrayList<>();
		String right = factors.code(a);

		try {
			provisioning.disableAccount(new PrivilegedOperator(A_PHONE, "a-wrong-password-9", right), customer, REASON);
		}
		catch (ProvisioningRefused ex) {
			messages.add(ex.getMessage());
		}
		try {
			provisioning.disableAccount(new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, wrong), customer, REASON);
		}
		catch (ProvisioningRefused ex) {
			messages.add(ex.getMessage());
		}
		provisioning.disableAccount(new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, right), customer, REASON);

		// The application's own log lines; MockMvc's request dump of the test's own sign-ins is not the application.
		String applicationLog = output.getAll().lines()
			.filter(line -> line.matches("^\\d{4}-\\d\\d-\\d\\dT.*"))
			.collect(java.util.stream.Collectors.joining("\n"));
		String everything = String.join("\n", messages) + applicationLog + String.join("\n", jdbc.queryForList(
				"SELECT coalesce(reason, '') || ' ' || details::text FROM audit_events", String.class));
		assertThat(everything).doesNotContain(right, wrong, ADMIN_PASSWORD, "a-wrong-password-9", customer);
	}

	// ------------------------------------------------------------------ concurrent reset, sign-in, verification, refresh, disable

	@Test
	void aResetQueuedFirstEndsEverythingThatArrivesAfterIt() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID t = enrolledAdmin(B_PHONE);
		Session session = signIn(B_PHONE, t);
		String challenge = challengeToken(B_PHONE, ADMIN_PASSWORD);
		String code = factors.code(t);
		PrivilegedOperator authorizer = factors.operator(A_PHONE, ADMIN_PASSWORD, a);

		ExecutorService pool = Executors.newFixedThreadPool(4);
		Held held = hold(IdentityLocks.ACCOUNT_LOCK_CLASS, t);
		List<Future<String>> outcomes = new ArrayList<>();
		try {
			// One by one, each seen queued behind the held lock, so that the order is the one given.
			outcomes.add(pool.submit(() -> codeOf(() -> provisioning.resetFactor(authorizer, B_PHONE,
					ResetKind.LOST_DEVICE, REASON, VERIFIED))));
			awaitWaiting(IdentityLocks.ACCOUNT_LOCK_CLASS, t, 1);
			outcomes.add(pool.submit(() -> "verify " + verify(challenge, code).getResponse().getStatus()));
			awaitWaiting(IdentityLocks.ACCOUNT_LOCK_CLASS, t, 2);
			outcomes.add(pool.submit(() -> "refresh " + status(refreshRequest(session))));
			awaitWaiting(IdentityLocks.ACCOUNT_LOCK_CLASS, t, 3);
			outcomes.add(pool.submit(() -> "login " + loginStatus(B_PHONE, ADMIN_PASSWORD)));
			awaitWaiting(IdentityLocks.ACCOUNT_LOCK_CLASS, t, 4);
		}
		finally {
			held.release();
		}
		List<String> results = new ArrayList<>();
		for (Future<String> outcome : outcomes) {
			results.add(outcome.get(60, TimeUnit.SECONDS));
		}
		pool.shutdownNow();

		// The reset ran first; the proof, the refresh and the sign-in that queued behind it get nothing. The
		// sign-in checked its password before it queued, so it finds the account moved on (the token version
		// the reset bumped) and fails closed as invalid credentials rather than reaching the enrollment step.
		assertThat(results).containsExactly("OK", "verify 401", "refresh 401", "login 401");
		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL",
				Integer.class, t)).isZero();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors WHERE user_id = ?", Integer.class, t))
			.isZero();
		// Exactly one session was ever started: the one signed in before the reset.
		assertThat(audit("admin.mfa_session_started")).hasSize(1);
	}

	@Test
	void aVerificationQueuedBeforeAResetIsRevokedByIt() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID t = enrolledAdmin(B_PHONE);
		String challenge = challengeToken(B_PHONE, ADMIN_PASSWORD);
		String code = factors.code(t);
		PrivilegedOperator authorizer = factors.operator(A_PHONE, ADMIN_PASSWORD, a);

		ExecutorService pool = Executors.newFixedThreadPool(2);
		Held held = hold(IdentityLocks.ACCOUNT_LOCK_CLASS, t);
		Future<MvcResult> verification;
		Future<String> reset;
		try {
			verification = pool.submit(() -> verify(challenge, code));
			awaitWaiting(IdentityLocks.ACCOUNT_LOCK_CLASS, t, 1);
			reset = pool.submit(() -> codeOf(() -> provisioning.resetFactor(authorizer, B_PHONE, ResetKind.LOST_DEVICE,
					REASON, VERIFIED)));
			awaitWaiting(IdentityLocks.ACCOUNT_LOCK_CLASS, t, 2);
		}
		finally {
			held.release();
		}
		MvcResult verified = verification.get(60, TimeUnit.SECONDS);
		assertThat(reset.get(60, TimeUnit.SECONDS)).isEqualTo("OK");
		pool.shutdownNow();

		// The sign-in won the lock and opened a session; the reset, which found its family only after
		// taking the account lock, revoked it. No session survives, and its tokens are refused.
		assertThat(verified.getResponse().getStatus()).isEqualTo(200);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL",
				Integer.class, t)).isZero();
		assertThat(jdbc.queryForList("SELECT DISTINCT revoke_reason FROM refresh_tokens WHERE user_id = ?",
				String.class, t)).containsExactly("FACTOR_RESET");
		String access = json.readTree(verified.getResponse().getContentAsString()).get("accessToken").asString();
		mockMvc.perform(get("/api/v1/admin/orders").header(HttpHeaders.AUTHORIZATION, "Bearer " + access))
			.andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isUnauthorized());
	}

	@Test
	void aDisableAndAResetQueuedTogetherLeaveNoSessionAndNoRevivableState() throws Exception {
		UUID a = enrolledAdmin(A_PHONE);
		UUID t = enrolledAdmin(B_PHONE);
		Session session = signIn(B_PHONE, t);
		List<String> proofs = factors.codes(a, 2);
		PrivilegedOperator first = new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, proofs.get(0));
		PrivilegedOperator second = new PrivilegedOperator(A_PHONE, ADMIN_PASSWORD, proofs.get(1));

		ExecutorService pool = Executors.newFixedThreadPool(3);
		Held held = hold(IdentityLocks.ACCOUNT_LOCK_CLASS, t);
		Future<String> disable;
		Future<String> reset;
		try {
			disable = pool.submit(() -> codeOf(() -> provisioning.disableAccount(first, B_PHONE, REASON)));
			awaitWaiting(IdentityLocks.ACCOUNT_LOCK_CLASS, t, 1);
			reset = pool.submit(() -> codeOf(
					() -> provisioning.resetFactor(second, B_PHONE, ResetKind.LOST_DEVICE, REASON, VERIFIED)));
			// The disable holds the global provisioning lock while it waits for the account lock, so the reset
			// is queued behind that one and has not yet reached the account lock (D6: global lock first).
			awaitWaitingOnProvisioningLock(1);
		}
		finally {
			held.release();
		}
		assertThat(disable.get(60, TimeUnit.SECONDS)).isEqualTo("OK");
		// The reset of a disabled account is refused (a lost device is reset on an enabled one), after its
		// proof was accepted and so consumed.
		assertThat(reset.get(60, TimeUnit.SECONDS)).isEqualTo(AdminProvisioningService.TARGET_DISABLED);
		pool.shutdownNow();

		assertThat(enabledOf(B_PHONE)).isFalse();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL",
				Integer.class, t)).isZero();
		mockMvc.perform(refreshRequest(session))
			.andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isUnauthorized());
		// Re-enabling revives no session; its factor is intact, so it is enabled, and signs in afresh.
		provisioning.enableAccount(factors.operator(A_PHONE, ADMIN_PASSWORD, a), B_PHONE, "Recovered");
		mockMvc.perform(refreshRequest(session))
			.andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isUnauthorized());
	}

	// ------------------------------------------------------------------ helpers

	private UUID admin(String phone, boolean enrolled) {
		UUID id = jdbc.queryForObject("""
				INSERT INTO users (full_name, phone, password_hash, role, enabled)
				VALUES ('Test Admin', ?, ?, 'ADMIN'::user_role, TRUE) RETURNING id""", UUID.class, phone,
				encoder.encode(ADMIN_PASSWORD));
		if (enrolled) {
			factors.enroll(id);
		}
		return id;
	}

	private UUID enrolledAdmin(String phone) {
		return admin(phone, true);
	}

	private UUID idOf(String identifier) {
		return jdbc.queryForObject("SELECT id FROM users WHERE phone = ?", UUID.class, identifier);
	}

	private boolean enabledOf(String phone) {
		return Boolean.TRUE.equals(jdbc.queryForObject("SELECT enabled FROM users WHERE phone = ?", Boolean.class, phone));
	}

	private String role(UUID id) {
		return jdbc.queryForObject("SELECT role::text FROM users WHERE id = ?", String.class, id);
	}

	private int tokenVersion(UUID id) {
		return jdbc.queryForObject("SELECT token_version FROM users WHERE id = ?", Integer.class, id);
	}

	private Integer attemptFailures(UUID id) {
		List<Integer> rows = jdbc.queryForList("SELECT consecutive_failures FROM admin_mfa_attempt_state WHERE user_id = ?",
				Integer.class, id);
		return rows.isEmpty() ? null : rows.get(0);
	}

	private int usableAdmins() {
		return jdbc.queryForObject("""
				SELECT count(*) FROM users u WHERE u.role = 'ADMIN' AND u.enabled
				AND EXISTS (SELECT 1 FROM admin_totp_factors f WHERE f.user_id = u.id AND f.state = 'ACTIVE')""",
				Integer.class);
	}

	private List<Map<String, Object>> audit(String action) {
		return jdbc.queryForList("""
				SELECT actor_type::text AS actor_type, actor_user_id, entity_id, reason, details::text AS details
				FROM audit_events WHERE action = ? ORDER BY created_at, id""", action);
	}

	/** "OK", or the code of the refusal, whichever kind of refusal it was. */
	private static String codeOf(Runnable call) {
		try {
			call.run();
			return "OK";
		}
		catch (ProvisioningRefused ex) {
			return ex.code();
		}
		catch (InvalidAdminInput ex) {
			return ex.code();
		}
	}

	private static String codeOfFailure(Runnable call) {
		try {
			call.run();
			return "OK";
		}
		catch (RuntimeException ex) {
			return ex.getClass().getSimpleName();
		}
	}

	private String recoverCode(PrivilegedOperator authorizer, String target) {
		return codeOf(() -> provisioning.recoverCompromised(authorizer, target, REASON, VERIFIED, NEW_PASSWORD));
	}

	private String resetCode(UUID authorizerId, String target) {
		return codeOf(() -> provisioning.resetFactor(factors.operator(A_PHONE, ADMIN_PASSWORD, authorizerId), target,
				ResetKind.LOST_DEVICE, REASON, VERIFIED));
	}

	/** What each privileged command makes of this authorizer (password and code as given). */
	private List<String> everyCommandIsRefused(String authorizer, String code, String target) {
		return everyCommandIsRefused(authorizer, code, target, ADMIN_PASSWORD);
	}

	private List<String> everyCommandIsRefused(String authorizer, String code, String target, String password) {
		PrivilegedOperator operator = new PrivilegedOperator(authorizer,
				authorizer.equals(target) ? PASSWORD : password, code);
		return List.of(
				codeOf(() -> provisioning.provisionAdditionalAdmin(operator, "New Admin", PhoneNumber.of(phone()), null,
						"new-admin-password-1")),
				codeOf(() -> provisioning.disableAccount(operator, target, REASON)),
				codeOf(() -> provisioning.enableAccount(operator, target, REASON)),
				codeOf(() -> provisioning.resetFactor(operator, target, ResetKind.LOST_DEVICE, REASON, VERIFIED)));
	}

	private void assertNothingChanged(UUID a, UUID t, Session session, long step) throws Exception {
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors WHERE user_id = ?", Integer.class, t))
			.isEqualTo(1);
		assertThat(jdbc.queryForObject("SELECT security_generation FROM users WHERE id = ?", Integer.class, t)).isZero();
		assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL",
				Integer.class, t)).isPositive();
		assertThat(factors.lastAcceptedStep(a)).as("the authorizer's code is not used up").isEqualTo(step);
		assertThat(attemptFailures(a)).isNull();
		as(session, "/api/v1/admin/orders").andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
			.status().isOk());
		assertThat(audit(AdminProvisioningService.FACTOR_RESET)).isEmpty();
	}

	private org.springframework.test.web.servlet.ResultActions as(Session session, String path) throws Exception {
		return mockMvc.perform(get(path).header(HttpHeaders.AUTHORIZATION, session.bearer()));
	}

	/** A web sign-in as an operator's colleague would do it: the password, then a real code. */
	private Session signIn(String phone, UUID id) throws Exception {
		MvcResult result = verify(challengeToken(phone, ADMIN_PASSWORD), factors.code(id));
		assertThat(result.getResponse().getStatus()).isEqualTo(200);
		return Session.from(result, json);
	}

	private String challengeToken(String phone, String password) throws Exception {
		JsonNode body = loginWithoutSession(phone, password, 202);
		return body.get("challengeToken").asString();
	}

	private MvcResult verify(String challengeToken, String code) {
		try {
			return mockMvc
				.perform(post("/api/v1/auth/mfa/verify").with(fromNewIp())
					.contentType(MediaType.APPLICATION_JSON)
					.content(json.writeValueAsString(Map.of("challengeToken", challengeToken, "code", code))))
				.andReturn();
		}
		catch (Exception ex) {
			throw new AssertionError(ex);
		}
	}

	private int loginStatus(String phone, String password) {
		try {
			return mockMvc
				.perform(post("/api/v1/auth/login").with(fromNewIp())
					.contentType(MediaType.APPLICATION_JSON)
					.content(json.writeValueAsString(Map.of("identifier", phone, "password", password))))
				.andReturn()
				.getResponse()
				.getStatus();
		}
		catch (Exception ex) {
			throw new AssertionError(ex);
		}
	}

	private int status(org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder request) {
		try {
			return mockMvc.perform(request).andReturn().getResponse().getStatus();
		}
		catch (Exception ex) {
			throw new AssertionError(ex);
		}
	}

	/** Makes the database fail on this event while {@code body} runs. */
	private void withTrigger(String event, Runnable body) {
		jdbc.execute("""
				CREATE FUNCTION qa_simulated_fault() RETURNS trigger LANGUAGE plpgsql AS $$
				BEGIN RAISE EXCEPTION 'simulated fault'; END $$""");
		jdbc.execute("CREATE TRIGGER qa_simulated_fault " + event + " EXECUTE FUNCTION qa_simulated_fault()");
		String table = event.contains("ON users") ? "users" : "audit_events";
		try {
			body.run();
		}
		finally {
			jdbc.execute("DROP TRIGGER qa_simulated_fault ON " + table);
			jdbc.execute("DROP FUNCTION qa_simulated_fault()");
		}
	}

	private static List<String> together(Callable<String> first, Callable<String> second) throws Exception {
		ExecutorService pool = Executors.newFixedThreadPool(2);
		try {
			CountDownLatch start = new CountDownLatch(1);
			Future<String> a = pool.submit(() -> {
				start.await();
				return first.call();
			});
			Future<String> b = pool.submit(() -> {
				start.await();
				return second.call();
			});
			start.countDown();
			return List.of(a.get(60, TimeUnit.SECONDS), b.get(60, TimeUnit.SECONDS));
		}
		finally {
			pool.shutdownNow();
		}
	}

	/** A lock held by a transaction of the test's own; releasing commits it away. */
	private record Held(Connection connection) {

		void release() throws SQLException {
			try (connection) {
				connection.commit();
				connection.setAutoCommit(true);
			}
		}

	}

	private Held hold(int lockClass, UUID id) throws SQLException {
		Connection connection = dataSource.getConnection();
		connection.setAutoCommit(false);
		try (PreparedStatement lock = connection.prepareStatement("SELECT pg_advisory_xact_lock(?, ?)")) {
			lock.setInt(1, lockClass);
			lock.setInt(2, id.hashCode());
			lock.execute();
		}
		return new Held(connection);
	}

	private void awaitWaitingOnProvisioningLock(int expected) {
		long deadline = System.nanoTime() + Duration.ofSeconds(30).toNanos();
		Integer waiting = 0;
		while (System.nanoTime() < deadline) {
			waiting = jdbc.queryForObject("""
					SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 1 AND NOT granted
					  AND ((classid::bigint << 32) | objid::bigint) = ?""", Integer.class, 0x4241_4b45_4144_4d4eL);
			if (waiting != null && waiting == expected) {
				return;
			}
			try {
				Thread.sleep(20);
			}
			catch (InterruptedException ex) {
				Thread.currentThread().interrupt();
				fail("interrupted");
			}
		}
		fail("Expected " + expected + " waiting for the provisioning lock, saw " + waiting);
	}

	private void awaitWaiting(int lockClass, UUID id, int expected) {
		long deadline = System.nanoTime() + Duration.ofSeconds(30).toNanos();
		Integer waiting = 0;
		while (System.nanoTime() < deadline) {
			waiting = jdbc.queryForObject("""
					SELECT count(*) FROM pg_locks
					WHERE locktype = 'advisory' AND objsubid = 2 AND classid::bigint = ? AND objid::bigint = ?
					  AND NOT granted""", Integer.class, lockClass, Integer.toUnsignedLong(id.hashCode()));
			if (waiting != null && waiting == expected) {
				return;
			}
			try {
				Thread.sleep(20);
			}
			catch (InterruptedException ex) {
				Thread.currentThread().interrupt();
				fail("interrupted");
			}
		}
		fail("Expected " + expected + " waiting for lock class " + lockClass + ", saw " + waiting);
	}

}
