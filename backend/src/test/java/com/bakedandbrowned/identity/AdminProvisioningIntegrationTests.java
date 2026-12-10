package com.bakedandbrowned.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;
import static org.assertj.core.api.Assertions.assertThatIllegalStateException;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.Import;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

import com.bakedandbrowned.common.value.PhoneNumber;
import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig;
import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig.OperatorFactors;
import com.bakedandbrowned.identity.service.AdminProvisioningService;
import com.bakedandbrowned.identity.service.AdminProvisioningService.ProvisioningRefused;
import com.bakedandbrowned.identity.service.PrivilegedOperator;

/**
 * The provision-admin command's service (ADR-0013, ADR-0024): the bootstrap ADMIN, additional
 * ADMINs authorized by an existing enabled ADMIN, no conversion of existing accounts, and an audit
 * record for every attempt without secrets.
 */
@Import(OperatorMfaTestConfig.class)
class AdminProvisioningIntegrationTests extends IdentityIntegrationTest {

	private static final String FIRST_PHONE = "+8801711000101";

	private static final String ADMIN_PASSWORD = "first-admin-password-1";

	private static final String NEW_PASSWORD = "second-admin-password-2";

	@Autowired
	private AdminProvisioningService provisioning;

	@Autowired
	private OperatorFactors factors;

	private UUID firstId;

	/** A proof of a code no administrator holds: for refusals that are decided before any code is judged. */
	private static final String NO_PROOF = "000000";

	@Autowired
	@Qualifier("requestMappingHandlerMapping")
	private RequestMappingHandlerMapping handlerMapping;

	@Test
	void provisionsTheFirstAdminOnlyOnce() {
		UUID id = provisioning.provisionFirstAdmin(" Store Admin ", PhoneNumber.of(phone()), "Admin@Example.com", PASSWORD);

		assertThat(jdbc.queryForMap("SELECT full_name, email, role::text AS role, password_hash FROM users WHERE id = ?", id))
			.containsEntry("full_name", "Store Admin")
			.containsEntry("email", "admin@example.com")
			.containsEntry("role", "ADMIN")
			.hasEntrySatisfying("password_hash", hash -> assertThat((String) hash).startsWith("$argon2id$"));

		assertThatIllegalStateException()
			.isThrownBy(() -> provisioning.provisionFirstAdmin("Second Admin", PhoneNumber.of(phone()), null, PASSWORD))
			.withMessageContaining("already exists");
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class)).isEqualTo(1);
	}

	@Test
	void refusesTakenPhoneAndWeakPasswords() throws Exception {
		String customerPhone = register(phone(), null);

		assertThatIllegalStateException()
			.isThrownBy(() -> provisioning.provisionFirstAdmin("Store Admin", PhoneNumber.of(customerPhone), null, PASSWORD));
		assertThatIllegalArgumentException()
			.isThrownBy(() -> provisioning.provisionFirstAdmin("Store Admin", PhoneNumber.of(phone()), null, "too-short"));
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class)).isZero();
	}

	// ------------------------------------------------------------------ audit of the bootstrap

	@Test
	void theFirstAdminIsAuditedAsASystemAction() {
		UUID id = firstAdmin();

		Map<String, Object> row = onlyAudit(AdminProvisioningService.PROVISIONED);
		assertThat(row).containsEntry("actor_type", "SYSTEM").containsEntry("entity_type", "USER").containsEntry("entity_id", id);
		assertThat(row.get("actor_user_id")).isNull();
		assertThat((String) row.get("details")).contains("\"mode\": \"FIRST\"", "\"outcome\": \"SUCCEEDED\"",
				"\"targetPhone\": \"***101\"");
	}

	@Test
	void aRefusedBootstrapIsAudited() {
		firstAdmin();

		assertThatIllegalStateException()
			.isThrownBy(() -> provisioning.provisionFirstAdmin("Second Admin", PhoneNumber.of(phone()), null, PASSWORD));
		assertThat(jdbc.queryForMap("SELECT actor_type::text AS actor_type, reason FROM audit_events WHERE action = ?",
				AdminProvisioningService.REFUSED))
			.containsEntry("actor_type", "SYSTEM")
			.containsEntry("reason", AdminProvisioningService.ADMIN_ALREADY_EXISTS);
	}

	// ------------------------------------------------------------------ additional admins

	@Test
	void anEnabledAdminProvisionsAnotherWhoCanSignIn() throws Exception {
		UUID first = firstAdmin();
		String phone = phone();

		UUID second = provisioning.provisionAdditionalAdmin(op(), " Second Admin ",
				PhoneNumber.of(phone), "Second@Example.com", NEW_PASSWORD);

		assertThat(jdbc.queryForMap("SELECT full_name, email, role::text AS role FROM users WHERE id = ?", second))
			.containsEntry("full_name", "Second Admin")
			.containsEntry("email", "second@example.com")
			.containsEntry("role", "ADMIN");
		Map<String, Object> row = jdbc.queryForMap("""
				SELECT actor_type::text AS actor_type, actor_user_id, details::text AS details
				FROM audit_events WHERE action = ? AND entity_id = ?""", AdminProvisioningService.PROVISIONED, second);
		assertThat(row).containsEntry("actor_type", "ADMIN").containsEntry("actor_user_id", first);
		assertThat((String) row.get("details")).contains("\"mode\": \"ADDITIONAL\"", "\"outcome\": \"SUCCEEDED\"",
				"\"provisionedBy\": \"" + first + "\"");
		// The new password works: it gets as far as asking for an authenticator, which an operator enrolls.
		assertThat(loginWithoutSession(phone, NEW_PASSWORD, 403).get("code").asString()).isEqualTo("MFA_ENROLLMENT_REQUIRED");
	}

	@Test
	void theProvisionerMayBeIdentifiedByEmail() {
		UUID id = provisioning.provisionFirstAdmin("Store Admin", PhoneNumber.of(FIRST_PHONE), "owner@example.com",
				ADMIN_PASSWORD);
		factors.enroll(id);

		UUID second = provisioning.provisionAdditionalAdmin(
				factors.operator("Owner@Example.com", ADMIN_PASSWORD, id), "Second Admin", PhoneNumber.of(phone()), null,
				NEW_PASSWORD);
		assertThat(role(second)).isEqualTo("ADMIN");
	}

	@Test
	void unknownWrongPasswordCustomerAndDisabledProvisionersAreRefusedAndAudited() throws Exception {
		UUID first = firstAdmin();
		String customerPhone = register(phone(), null);
		UUID customer = jdbc.queryForObject("SELECT id FROM users WHERE phone = ?", UUID.class, customerPhone);

		expectRefused(AdminProvisioningService.PROVISIONER_NOT_FOUND, "+8801799999999", ADMIN_PASSWORD);
		expectRefused(AdminProvisioningService.PROVISIONER_NOT_FOUND, "not-an-identifier", ADMIN_PASSWORD);
		expectRefused(AdminProvisioningService.PROVISIONER_BAD_PASSWORD, FIRST_PHONE, "wrong-password-123");
		expectRefused(AdminProvisioningService.PROVISIONER_NOT_ADMIN, customerPhone, PASSWORD);
		jdbc.update("UPDATE users SET enabled = false WHERE id = ?", first);
		expectRefused(AdminProvisioningService.PROVISIONER_DISABLED, FIRST_PHONE, ADMIN_PASSWORD);
		// None of these reached the code, so none of them touched the factor's counter or the attempt state.
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_mfa_attempt_state", Integer.class)).isZero();

		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class)).isEqualTo(1);
		assertThat(role(customer)).isEqualTo("CUSTOMER");
		List<Map<String, Object>> refusals = jdbc.queryForList("""
				SELECT actor_type::text AS actor_type, actor_user_id, reason, details::text AS details
				FROM audit_events WHERE action = ? ORDER BY created_at""", AdminProvisioningService.REFUSED);
		assertThat(refusals).extracting(r -> r.get("reason"))
			.containsExactly(AdminProvisioningService.PROVISIONER_NOT_FOUND, AdminProvisioningService.PROVISIONER_NOT_FOUND,
					AdminProvisioningService.PROVISIONER_BAD_PASSWORD, AdminProvisioningService.PROVISIONER_NOT_ADMIN,
					AdminProvisioningService.PROVISIONER_DISABLED);
		// Not authorized, so recorded as SYSTEM; the account the credentials named is kept for review.
		assertThat(refusals).allSatisfy(r -> {
			assertThat(r.get("actor_type")).isEqualTo("SYSTEM");
			assertThat(r.get("actor_user_id")).isNull();
		});
		assertThat((String) refusals.get(2).get("details")).contains("\"claimedProvisionerId\": \"" + first + "\"");
		assertThat((String) refusals.get(3).get("details")).contains("\"claimedProvisionerId\": \"" + customer + "\"");
	}

	@Test
	void additionalModeCannotBootstrapTheFirstAdmin() throws Exception {
		String customerPhone = register(phone(), null);

		expectRefused(AdminProvisioningService.PROVISIONER_NOT_ADMIN, customerPhone, PASSWORD);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class)).isZero();
	}

	@Test
	void anExistingCustomerIsNeverConvertedToAnAdmin() throws Exception {
		UUID first = firstAdmin();
		String customerPhone = phone();
		register(customerPhone, "nusrat@example.com");

		assertThatIllegalStateException()
			.isThrownBy(() -> provisioning.provisionAdditionalAdmin(op(), "Nusrat Jahan", PhoneNumber.of(customerPhone),
					null, NEW_PASSWORD))
			.withMessageContaining("never made ADMIN");
		assertThatIllegalStateException()
			.isThrownBy(() -> provisioning.provisionAdditionalAdmin(op(), "Nusrat Jahan", PhoneNumber.of(phone()),
					"NUSRAT@example.com", NEW_PASSWORD));

		assertThat(jdbc.queryForObject("SELECT role::text FROM users WHERE phone = ?", String.class, customerPhone))
			.isEqualTo("CUSTOMER");
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class)).isEqualTo(1);
		// Authorized but refused: recorded against the provisioner.
		assertThat(jdbc.queryForList("SELECT actor_user_id FROM audit_events WHERE action = ? AND reason = ?", UUID.class,
				AdminProvisioningService.REFUSED, AdminProvisioningService.ACCOUNT_EXISTS))
			.containsExactly(first, first);
	}

	@Test
	void aWeakPasswordForTheNewAdminIsRefusedAndAudited() {
		firstAdmin();

		long before = factors.lastAcceptedStep(firstId);
		assertThatIllegalArgumentException().isThrownBy(() -> provisioning.provisionAdditionalAdmin(op(),
				"Second Admin", PhoneNumber.of(phone()), null, "too-short"));
		// Refused on its face, before any code was judged: the code is not consumed.
		assertThat(factors.lastAcceptedStep(firstId)).isEqualTo(before);
		assertThat(jdbc.queryForList("SELECT reason FROM audit_events WHERE action = ?", String.class,
				AdminProvisioningService.REFUSED))
			.containsExactly(AdminProvisioningService.WEAK_PASSWORD);
	}

	@Test
	void concurrentRunsForOneTargetCreateExactlyOneAdmin() throws Exception {
		firstAdmin();
		// Three enrolled administrators authorize at once, each with a proof of their own: a proof is spent
		// by the first run to use it, so concurrent runs by one administrator would only race for replays.
		String secondPhone = phone();
		String thirdPhone = phone();
		UUID second = provisioning.provisionAdditionalAdmin(op(), "Second Admin", PhoneNumber.of(secondPhone), null,
				NEW_PASSWORD);
		UUID third = provisioning.provisionAdditionalAdmin(op(), "Third Admin", PhoneNumber.of(thirdPhone), null,
				NEW_PASSWORD);
		factors.enroll(second);
		factors.enroll(third);
		List<PrivilegedOperator> authorizers = List.of(op(), factors.operator(secondPhone, NEW_PASSWORD, second),
				factors.operator(thirdPhone, NEW_PASSWORD, third));
		PhoneNumber target = PhoneNumber.of(phone());
		int threads = authorizers.size();
		CountDownLatch start = new CountDownLatch(1);
		List<Future<String>> outcomes = new ArrayList<>();
		try (ExecutorService pool = Executors.newFixedThreadPool(threads)) {
			for (PrivilegedOperator authorizer : authorizers) {
				outcomes.add(pool.submit(() -> {
					start.await();
					try {
						provisioning.provisionAdditionalAdmin(authorizer, "Fourth Admin", target, null, NEW_PASSWORD);
						return "CREATED";
					}
					catch (ProvisioningRefused ex) {
						return ex.code();
					}
				}));
			}
			start.countDown();
			List<String> results = new ArrayList<>();
			for (Future<String> outcome : outcomes) {
				results.add(outcome.get(60, TimeUnit.SECONDS));
			}
			assertThat(results).containsOnlyOnce("CREATED")
				.filteredOn(r -> !r.equals("CREATED"))
				.containsOnly(AdminProvisioningService.ACCOUNT_EXISTS);
		}
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE phone = ?", Integer.class, target.value()))
			.isEqualTo(1);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM audit_events WHERE action = ?", Integer.class,
				AdminProvisioningService.REFUSED))
			.isEqualTo(threads - 1);
		// The bootstrap, the two administrators who then authorized, and exactly one success for the target.
		assertThat(jdbc.queryForList("SELECT entity_id FROM audit_events WHERE action = ? ORDER BY created_at",
				UUID.class, AdminProvisioningService.PROVISIONED))
			.hasSize(4)
			.last()
			.isEqualTo(jdbc.queryForObject("SELECT id FROM users WHERE phone = ?", UUID.class, target.value()));
	}

	@Test
	void auditRecordsNeverContainPasswordsOrFullContactDetails() {
		firstAdmin();
		String phone = phone();
		PrivilegedOperator authorizer = op();
		provisioning.provisionAdditionalAdmin(authorizer, "Second Admin", PhoneNumber.of(phone), "second@example.com",
				NEW_PASSWORD);
		expectRefused(AdminProvisioningService.PROVISIONER_BAD_PASSWORD, FIRST_PHONE, "a-guessed-password-9");

		String everything = String.join("\n",
				jdbc.queryForList("SELECT coalesce(reason, '') || ' ' || details::text FROM audit_events", String.class));
		assertThat(everything).doesNotContain(ADMIN_PASSWORD, NEW_PASSWORD, "a-guessed-password-9", phone,
				"second@example.com", FIRST_PHONE, "argon2", authorizer.totpCode());
	}

	// ------------------------------------------------------------------ audit integrity

	@Test
	void aSuccessfulProvisioningWritesExactlyOneMatchingSuccessRecord() {
		UUID first = firstAdmin();
		UUID second = provisioning.provisionAdditionalAdmin(op(), "Second Admin", PhoneNumber.of(phone()), null,
				NEW_PASSWORD);

		assertThat(jdbc.queryForList("SELECT action, entity_id FROM audit_events WHERE action = ? ORDER BY created_at",
				AdminProvisioningService.PROVISIONED))
			.extracting(r -> r.get("action") + " " + r.get("entity_id"))
			.containsExactly(AdminProvisioningService.PROVISIONED + " " + first,
					AdminProvisioningService.PROVISIONED + " " + second);
		assertThat(jdbc.queryForObject("SELECT details->>'processAccount' FROM audit_events WHERE entity_id = ?",
				String.class, second))
			.isEqualTo(System.getProperty("user.name"));
		// The OS account is a fact about the process, and the record says it is not an identity; the
		// authorizer is named because both its password and its code were accepted.
		assertThat(jdbc.queryForMap("SELECT details->>'processAccountIsVerifiedIdentity' AS os, "
				+ "details->>'passwordVerified' AS password, details->>'totpVerified' AS totp "
				+ "FROM audit_events WHERE entity_id = ?", second))
			.containsEntry("os", "false")
			.containsEntry("password", "true")
			.containsEntry("totp", "true");
	}

	@Test
	void aFailedSuccessAuditRollsBackTheNewAdminAndTheProof() {
		UUID first = firstAdmin();
		String phone = phone();
		long stepBefore = factors.lastAcceptedStep(first);
		PrivilegedOperator authorizer = op();

		withAuditOutage(List.of(AdminProvisioningService.PROVISIONED),
				() -> assertThatIllegalStateException()
					.isThrownBy(() -> provisioning.provisionAdditionalAdmin(authorizer, "Second Admin",
							PhoneNumber.of(phone), null, NEW_PASSWORD))
					.isInstanceOf(AdminProvisioningService.ProvisioningFailed.class)
					.withMessageContaining("no administrator was created"));

		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE phone = ?", Integer.class, phone)).isZero();
		assertThat(jdbc.queryForList("SELECT action FROM audit_events WHERE action IN (?, ?) ORDER BY created_at",
				String.class, AdminProvisioningService.PROVISIONED, AdminProvisioningService.FAILED))
			.containsExactly(AdminProvisioningService.PROVISIONED, AdminProvisioningService.FAILED);
		// Rolled back with everything else: the accepted code's step is not used up, and nothing of its
		// verification (success record, attempt counters) survived.
		assertThat(factors.lastAcceptedStep(first)).isEqualTo(stepBefore);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM audit_events WHERE action = ?", Integer.class,
				"admin.mfa_verification_succeeded"))
			.isZero();
		// The failure record is SYSTEM's: whatever was proven inside the rolled-back transaction is not claimed.
		assertThat(jdbc.queryForMap("""
				SELECT actor_type::text AS actor_type, actor_user_id, reason, details->>'claimedProvisionerId' AS claimed,
				       details->>'proofConsumed' AS consumed
				FROM audit_events WHERE action = ?""", AdminProvisioningService.FAILED))
			.containsEntry("actor_type", "SYSTEM")
			.containsEntry("actor_user_id", null)
			.containsEntry("reason", AdminProvisioningService.PROVISIONING_FAILED)
			.containsEntry("claimed", first.toString())
			.containsEntry("consumed", "false");
		// The same proof still works once the outage is over.
		provisioning.provisionAdditionalAdmin(authorizer, "Second Admin", PhoneNumber.of(phone), null, NEW_PASSWORD);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE phone = ?", Integer.class, phone)).isEqualTo(1);
	}

	@Test
	void aRefusalWhoseAuditFailsIsAFailureThatRollsBackWhatItCounted() {
		firstAdmin();

		withAuditOutage(List.of(AdminProvisioningService.REFUSED),
				() -> assertThatIllegalStateException()
					.isThrownBy(() -> provisioning.provisionAdditionalAdmin(
							new PrivilegedOperator(FIRST_PHONE, "wrong-password-123", NO_PROOF), "Second Admin",
							PhoneNumber.of(phone()), null, NEW_PASSWORD))
					.isInstanceOf(AdminProvisioningService.ProvisioningFailed.class)
					.withMessageContaining("rolled back")
					.withMessageNotContaining("wrong-password-123"));

		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class)).isEqualTo(1);
		assertThat(jdbc.queryForList("SELECT action FROM audit_events WHERE action <> ? ORDER BY created_at", String.class,
				AdminProvisioningService.PROVISIONED))
			.containsExactly(AdminProvisioningService.FAILED);
	}

	@Test
	void ifTheFailureCannotBeAuditedEitherTheOperatorGetsAClearError() {
		firstAdmin();

		withAuditOutage(List.of(AdminProvisioningService.REFUSED, AdminProvisioningService.FAILED),
				() -> assertThatIllegalStateException()
					.isThrownBy(() -> provisioning.provisionAdditionalAdmin(
							new PrivilegedOperator(FIRST_PHONE, "wrong-password-123", NO_PROOF), "Second Admin",
							PhoneNumber.of(phone()), null, NEW_PASSWORD))
					.isInstanceOf(AdminProvisioningService.ProvisioningAuditFailure.class)
					.withMessageContaining("could not be recorded in audit_events")
					.withMessageContaining(AdminProvisioningService.PROVISIONING_FAILED)
					.withMessageNotContaining("wrong-password-123"));

		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE role = 'ADMIN'", Integer.class)).isEqualTo(1);
		assertThat(jdbc.queryForObject("SELECT count(*) FROM audit_events WHERE action <> ?", Integer.class,
				AdminProvisioningService.PROVISIONED))
			.isZero();
	}

	@Test
	void repeatedAttemptsCreateOneAdminAndNoMisleadingSuccessRecords() {
		UUID first = firstAdmin();
		PhoneNumber target = PhoneNumber.of(phone());

		UUID second = provisioning.provisionAdditionalAdmin(op(), "Second Admin", target, null, NEW_PASSWORD);
		for (int i = 0; i < 2; i++) {
			assertThatIllegalStateException().isThrownBy(
					() -> provisioning.provisionAdditionalAdmin(op(), "Second Admin", target, null, NEW_PASSWORD));
		}

		assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE phone = ?", Integer.class, target.value()))
			.isEqualTo(1);
		assertThat(jdbc.queryForList("SELECT entity_id FROM audit_events WHERE action = ?", UUID.class,
				AdminProvisioningService.PROVISIONED))
			.containsExactly(first, second);
		assertThat(jdbc.queryForList("SELECT reason FROM audit_events WHERE action = ?", String.class,
				AdminProvisioningService.REFUSED))
			.containsExactly(AdminProvisioningService.ACCOUNT_EXISTS, AdminProvisioningService.ACCOUNT_EXISTS);
	}

	@Test
	void provisioningAuditRecordsAreAppendOnlyAndNoApiExposesThem() {
		firstAdmin();

		assertThatThrownBy(() -> jdbc.update("UPDATE audit_events SET reason = 'tampered'"))
			.hasMessageContaining("append-only");
		assertThatThrownBy(() -> jdbc.update("DELETE FROM audit_events")).hasMessageContaining("append-only");
		assertThat(handlerMapping.getHandlerMethods().keySet())
			.flatExtracting(info -> info.getPatternValues())
			.as("no endpoint reads or writes audit_events or assigns roles")
			.noneMatch(path -> path.contains("audit") || path.contains("role") || path.contains("provision"));
	}

	@Test
	void unknownWrongPasswordAndCustomerProvisionersGetTheSameMessage() throws Exception {
		firstAdmin();
		String customerPhone = register(phone(), null);

		String unknown = refusalMessage("+8801799999999", ADMIN_PASSWORD);
		String wrongPassword = refusalMessage(FIRST_PHONE, "wrong-password-123");
		String customer = refusalMessage(customerPhone, PASSWORD);
		assertThat(unknown).isEqualTo(wrongPassword).isEqualTo(customer)
			.isEqualTo("The provisioner could not be authenticated as an enabled ADMIN.");
	}

	// ------------------------------------------------------------------ helpers

	/** Makes the database reject audit inserts for these actions while {@code body} runs. */
	private void withAuditOutage(List<String> actions, Runnable body) {
		jdbc.execute("""
				CREATE FUNCTION qa_simulated_audit_outage() RETURNS trigger LANGUAGE plpgsql AS $$
				BEGIN RAISE EXCEPTION 'simulated audit outage'; END $$""");
		jdbc.execute("CREATE TRIGGER qa_simulated_audit_outage BEFORE INSERT ON audit_events FOR EACH ROW WHEN (NEW.action IN ("
				+ String.join(", ", actions.stream().map(a -> "'" + a + "'").toList())
				+ ")) EXECUTE FUNCTION qa_simulated_audit_outage()");
		try {
			body.run();
		}
		finally {
			jdbc.execute("DROP TRIGGER qa_simulated_audit_outage ON audit_events");
			jdbc.execute("DROP FUNCTION qa_simulated_audit_outage()");
		}
	}

	private String refusalMessage(String provisionerIdentifier, String provisionerPassword) {
		try {
			provisioning.provisionAdditionalAdmin(
					new PrivilegedOperator(provisionerIdentifier, provisionerPassword, NO_PROOF), "Second Admin",
					PhoneNumber.of(phone()), null, NEW_PASSWORD);
		}
		catch (ProvisioningRefused ex) {
			return ex.getMessage();
		}
		throw new AssertionError("expected a refusal");
	}

	/** The bootstrap administrator, enrolled with a real factor so that it can authorize commands. */
	private UUID firstAdmin() {
		firstId = provisioning.provisionFirstAdmin("Store Admin", PhoneNumber.of(FIRST_PHONE), null, ADMIN_PASSWORD);
		factors.enroll(firstId);
		return firstId;
	}

	/** The first administrator as an authorizer, with a fresh one-time code. */
	private PrivilegedOperator op() {
		return factors.operator(FIRST_PHONE, ADMIN_PASSWORD, firstId);
	}

	/** For refusals decided before the code is judged, which therefore carry none that matters. */
	private void expectRefused(String code, String provisionerIdentifier, String provisionerPassword) {
		assertThatIllegalStateException()
			.isThrownBy(() -> provisioning.provisionAdditionalAdmin(
					new PrivilegedOperator(provisionerIdentifier, provisionerPassword, NO_PROOF), "Second Admin",
					PhoneNumber.of(phone()), null, NEW_PASSWORD))
			.isInstanceOfSatisfying(ProvisioningRefused.class, ex -> assertThat(ex.code()).isEqualTo(code))
			.withMessageNotContaining(provisionerPassword);
	}

	private Map<String, Object> onlyAudit(String action) {
		return jdbc.queryForMap("""
				SELECT actor_type::text AS actor_type, actor_user_id, entity_type, entity_id, details::text AS details
				FROM audit_events WHERE action = ?""", action);
	}

	private String role(UUID id) {
		return jdbc.queryForObject("SELECT role::text FROM users WHERE id = ?", String.class, id);
	}

}
