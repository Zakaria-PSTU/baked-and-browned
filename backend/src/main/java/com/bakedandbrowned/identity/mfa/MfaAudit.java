package com.bakedandbrowned.identity.mfa;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import com.bakedandbrowned.audit.service.AuditLog;

/**
 * MFA security events in {@code audit_events}. The actor is SYSTEM: neither an operator command nor
 * an unfinished sign-in has an authenticated application user behind it, and the OS account the
 * process runs as is recorded only as such. Details never hold a password, code, secret, nonce,
 * ciphertext, challenge token or its hash.
 */
@Component
public class MfaAudit {

	public static final String ENROLLMENT_STARTED = "admin.mfa_enrollment_started",
			ENROLLMENT_DELIVERED = "admin.mfa_enrollment_delivered",
			ENROLLMENT_CONFIRMED = "admin.mfa_enrollment_confirmed",
			ENROLLMENT_CANCELLED = "admin.mfa_enrollment_cancelled",
			ENROLLMENT_ABANDONED = "admin.mfa_enrollment_abandoned",
			ENROLLMENT_CLEANUP_FAILED = "admin.mfa_enrollment_cleanup_failed",
			ENROLLMENT_REFUSED = "admin.mfa_enrollment_refused",
			VERIFICATION_SUCCEEDED = "admin.mfa_verification_succeeded",
			VERIFICATION_REFUSED = "admin.mfa_verification_refused", FACTOR_REWRAPPED = "admin.mfa_factor_rewrapped",
			CHALLENGE_ISSUED = "admin.mfa_challenge_issued", CHALLENGE_REFUSED = "admin.mfa_challenge_refused",
			SESSION_STARTED = "admin.mfa_session_started",
			OPERATION_FAILED = "admin.mfa_operation_failed";

	private static final Logger log = LoggerFactory.getLogger(MfaAudit.class);

	private final AuditLog audit;

	private final TransactionTemplate separateTransaction;

	public MfaAudit(AuditLog audit, PlatformTransactionManager transactionManager) {
		this.audit = audit;
		this.separateTransaction = new TransactionTemplate(transactionManager);
		this.separateTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
	}

	/** In the caller's transaction, so the change and its record commit or roll back together. */
	void record(String action, @Nullable UUID userId, @Nullable String reason, Map<String, ?> extra) {
		Map<String, Object> details = new LinkedHashMap<>(extra);
		details.put("processAccount", System.getProperty("user.name", "unknown"));
		audit.system(action, "USER", userId, reason, details);
	}

	/**
	 * An administrator session opened by an accepted code, in the caller's transaction so it commits
	 * or rolls back with the session itself.
	 */
	public void recordSessionStarted(UUID userId, UUID familyId, UUID factorGeneration) {
		record(SESSION_STARTED, userId, null,
				Map.of("family", familyId.toString(), "generation", factorGeneration.toString()));
	}

	/**
	 * Records in its own transaction something that must be kept although the operation's
	 * transaction did not commit. If it cannot be written, only the log has it.
	 */
	void recordSeparately(String action, @Nullable UUID userId, String reason, Map<String, ?> extra) {
		try {
			separateTransaction.executeWithoutResult(status -> record(action, userId, reason, extra));
		}
		catch (RuntimeException ex) {
			log.error("MFA event {} for account {} could not be audited ({}): {}", action, userId,
					ex.getClass().getName(), extra);
		}
	}

	/**
	 * Records an operation that failed and was rolled back. If this cannot be written either, the
	 * log gets the operation and exception type, and the caller keeps its original failure.
	 */
	void recordFailure(String operation, @Nullable UUID userId, RuntimeException failure) {
		try {
			separateTransaction.executeWithoutResult(status -> record(OPERATION_FAILED, userId,
					failure.getClass().getSimpleName(), Map.of("operation", operation)));
		}
		catch (RuntimeException auditFailure) {
			log.error("MFA {} failed ({}) and could not be audited: {}", operation, failure.getClass().getName(),
					auditFailure.getClass().getName());
			failure.addSuppressed(auditFailure);
		}
	}

}
