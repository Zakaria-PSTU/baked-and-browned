package com.bakedandbrowned.identity.service;

import java.time.Clock;
import java.time.Instant;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.stream.Stream;

import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import com.bakedandbrowned.audit.service.AuditLog;
import com.bakedandbrowned.common.value.InvalidValueException;
import com.bakedandbrowned.common.value.PhoneNumber;
import com.bakedandbrowned.identity.entity.RevokeReason;
import com.bakedandbrowned.identity.entity.Role;
import com.bakedandbrowned.identity.lock.IdentityLocks;
import com.bakedandbrowned.identity.mfa.AdminTotpKeyRewrap;
import com.bakedandbrowned.identity.mfa.AdminTotpVerifier;
import com.bakedandbrowned.identity.mfa.MfaUnavailableException;
import com.bakedandbrowned.identity.mfa.OperatorMfaAccess;
import com.bakedandbrowned.identity.repository.AccountCredentials;
import com.bakedandbrowned.identity.repository.RefreshTokenRepository;
import com.bakedandbrowned.identity.repository.UserAccountRepository;

/**
 * The privileged commands of the operator-run {@code provision-admin} process (ADR-0013, ADR-0024,
 * ADR-0029, ADR-0037 D7): creating an ADMIN, disabling and enabling an account, and resetting an
 * administrator's MFA factor.
 * <ul>
 * <li><b>First</b>: the bootstrap ADMIN. It needs no administrator, is authorized only by the trusted
 * non-web operator context and is refused once any ADMIN exists. Nothing else can create an ADMIN
 * without an authorizer.</li>
 * <li><b>Everything else</b> is authorized by a {@link PrivilegedOperator}: an existing ADMIN who is
 * <b>enabled</b>, holds an <b>ACTIVE factor</b> and gives the right <b>password</b> and a <b>fresh
 * one-time code</b>. The code goes through the same {@link AdminTotpVerifier} as web sign-in, so the
 * replay counter and the durable, account-wide attempt limit are shared with it. There is no
 * password-only overload.</li>
 * </ul>
 * Either way the target of a creation must be a brand-new account: an existing phone or email (a
 * customer's included) is refused, so no account is ever converted to ADMIN.
 * <p>
 * <b>Transactions.</b> Each command is one transaction that owns its outcome, with no
 * {@code noRollbackFor}. An expected refusal is a <i>returned</i> value, so the transaction commits what
 * the refusal counted and audited (the failure counters of a wrong code, and the refusal's audit record)
 * and the refusal becomes an exception only after that commit. Anything thrown inside, of any type,
 * rolls the whole transaction back, the verified code's time step and the audit records of the attempt
 * included; the failure is then recorded in a transaction of its own. Hence:
 * <ul>
 * <li>success: the accepted code, the mutation and the success record commit together;</li>
 * <li>a wrong, replayed or throttled code: the counter, the pause and the refusal record commit;</li>
 * <li>a <b>valid code followed by an expected business refusal</b> (unknown or already disabled
 * target, last usable administrator, taken phone, ...): the code <b>is consumed</b>: its time step is
 * committed with the refusal record, which names the authenticated authorizer. A fresh code is needed
 * for the next attempt;</li>
 * <li>an unexpected error (database, encryption, audit, a changed account): nothing commits, so the code
 * stays usable; only the failure record survives.</li>
 * </ul>
 * Input that is wrong on its face (name, password strength, reason) is refused before any code is
 * judged, and consumes nothing.
 * <p>
 * <b>Locks</b> ({@link IdentityLocks}): the global provisioning lock, the accounts' advisory locks,
 * the target's refresh-family locks, then the {@code users} rows {@code FOR UPDATE}, the factor rows
 * and the token rows. Ids are found with scalar lookups and the state acted on is re-read under the
 * locks; no entity is kept across them. The accounts' rows are locked exclusively from the start, so
 * the later update of the same row (an account disabling itself) is never a lock upgrade, and a
 * concurrent direct SQL change waits for the commit. Every command that can remove an
 * administrator's usability holds the global lock, so two of them never interleave.
 * <p>
 * An audit record names an administrator as the actor only after that administrator's password and
 * code were both accepted. Before that, and for unexpected failures, the actor is SYSTEM and the account
 * is only "claimed". The OS account of the process is recorded as a fact about the process, never as an
 * identity. Passwords and codes are never recorded.
 */
@Service
public class AdminProvisioningService {

	public static final String PROVISIONED = "admin.provisioned";

	public static final String REFUSED = "admin.provisioning_refused";

	/** An attempt that failed for an operational reason (database, audit write) and was rolled back. */
	public static final String FAILED = "admin.provisioning_failed";

	private static final Logger log = LoggerFactory.getLogger(AdminProvisioningService.class);

	/** Audit reason codes for refusals. */
	public static final String INVALID_NAME = "INVALID_NAME", WEAK_PASSWORD = "WEAK_PASSWORD",
			ADMIN_ALREADY_EXISTS = "ADMIN_ALREADY_EXISTS", ACCOUNT_EXISTS = "ACCOUNT_EXISTS",
			PROVISIONER_NOT_FOUND = "PROVISIONER_NOT_FOUND", PROVISIONER_BAD_PASSWORD = "PROVISIONER_BAD_PASSWORD",
			PROVISIONER_NOT_ADMIN = "PROVISIONER_NOT_ADMIN", PROVISIONER_DISABLED = "PROVISIONER_DISABLED",
			PROVISIONING_FAILED = "PROVISIONING_FAILED";

	/** Reasons a provisioner whose password was right still could not authorize (ADR-0037, D7). */
	public static final String PROVISIONER_NOT_ENROLLED = "PROVISIONER_NOT_ENROLLED",
			PROVISIONER_CODE_MISSING = "PROVISIONER_CODE_MISSING", PROVISIONER_CODE_INVALID = "PROVISIONER_CODE_INVALID",
			PROVISIONER_CODE_REPLAYED = "PROVISIONER_CODE_REPLAYED", PROVISIONER_THROTTLED = "PROVISIONER_THROTTLED";

	/** Audit actions of the account status modes (ADR-0029). */
	public static final String ACCOUNT_DISABLED = "account.disabled", ACCOUNT_ENABLED = "account.enabled",
			STATUS_CHANGE_REFUSED = "account.status_change_refused",
			STATUS_CHANGE_FAILED = "account.status_change_failed";

	/** Audit actions of the factor reset (ADR-0037, D7). */
	public static final String FACTOR_RESET = "admin.mfa_factor_reset",
			FACTOR_RESET_REFUSED = "admin.mfa_factor_reset_refused", FACTOR_RESET_FAILED = "admin.mfa_factor_reset_failed";

	/** Audit actions of the recovery of a suspected-compromise account (ADR-0037, D7, R1). */
	public static final String COMPROMISE_RECOVERED = "admin.mfa_compromise_recovered",
			COMPROMISE_RECOVERY_REFUSED = "admin.mfa_compromise_recovery_refused",
			COMPROMISE_RECOVERY_FAILED = "admin.mfa_compromise_recovery_failed";

	/**
	 * Audit actions of the key rotation (ADR-0037, D8): who authorized it, and what it moved. Each factor
	 * moved is recorded too ({@code admin.mfa_factor_rewrapped}).
	 */
	public static final String KEY_ROTATION_AUTHORIZED = "admin.mfa_key_rotation_authorized",
			KEY_ROTATION_COMPLETED = "admin.mfa_key_rotation_completed",
			KEY_ROTATION_REFUSED = "admin.mfa_key_rotation_refused",
			KEY_ROTATION_FAILED = "admin.mfa_key_rotation_failed";

	/** Audit reason codes for refused status changes and resets. */
	public static final String INVALID_REASON = "INVALID_REASON", ACCOUNT_NOT_FOUND = "ACCOUNT_NOT_FOUND",
			ALREADY_DISABLED = "ALREADY_DISABLED", ALREADY_ENABLED = "ALREADY_ENABLED",
			LAST_USABLE_ADMIN = "LAST_USABLE_ADMIN", STATUS_CHANGE_FAILED_CODE = "STATUS_CHANGE_FAILED",
			ADMIN_NOT_ENROLLED = "ADMIN_NOT_ENROLLED", INVALID_IDENTITY_VERIFICATION = "INVALID_IDENTITY_VERIFICATION",
			SELF_RESET = "SELF_RESET", TARGET_NOT_ADMIN = "TARGET_NOT_ADMIN", TARGET_NOT_ENROLLED = "TARGET_NOT_ENROLLED",
			TARGET_DISABLED = "TARGET_DISABLED", FACTOR_RESET_FAILED_CODE = "FACTOR_RESET_FAILED",
			TARGET_NOT_DISABLED = "TARGET_NOT_DISABLED", PASSWORD_REUSED = "PASSWORD_REUSED",
			COMPROMISE_RECOVERY_FAILED_CODE = "COMPROMISE_RECOVERY_FAILED",
			KEY_ROTATION_FAILED_CODE = "KEY_ROTATION_FAILED";

	public enum Mode {
		FIRST, ADDITIONAL, DISABLE, ENABLE, RESET, RECOVER, REWRAP;

		boolean changesStatus() {
			return this == DISABLE || this == ENABLE;
		}

		String refusedAction() {
			return switch (this) {
				case FIRST, ADDITIONAL -> REFUSED;
				case DISABLE, ENABLE -> STATUS_CHANGE_REFUSED;
				case RESET -> FACTOR_RESET_REFUSED;
				case RECOVER -> COMPROMISE_RECOVERY_REFUSED;
				case REWRAP -> KEY_ROTATION_REFUSED;
			};
		}

		String failedAction() {
			return switch (this) {
				case FIRST, ADDITIONAL -> FAILED;
				case DISABLE, ENABLE -> STATUS_CHANGE_FAILED;
				case RESET -> FACTOR_RESET_FAILED;
				case RECOVER -> COMPROMISE_RECOVERY_FAILED;
				case REWRAP -> KEY_ROTATION_FAILED;
			};
		}
	}

	/**
	 * Why a factor is reset. Both remove the factor, end every session and challenge of the account and
	 * move its security generation; {@code SUSPECTED_COMPROMISE} also disables the account, which then
	 * cannot be enabled again by any command (see {@link #enableAccount}).
	 */
	public enum ResetKind {
		LOST_DEVICE, SUSPECTED_COMPROMISE
	}

	/** The outcome of a disable or enable: the account and how many of its sessions were revoked. */
	public record StatusChange(UUID accountId, int sessionsRevoked) {
	}

	/** The outcome of a factor reset. */
	public record FactorResetResult(UUID accountId, @Nullable UUID removedGeneration, int sessionsRevoked,
			boolean accountDisabled) {
	}

	/** The outcome of a compromise recovery: the account, the sessions revoked and whether a factor row was removed. */
	public record CompromiseRecoveryResult(UUID accountId, int sessionsRevoked, boolean residualFactorRemoved) {
	}

	/** What a transaction decided: a result to return after the commit, or a refusal to throw after it. */
	private sealed interface Outcome<T> {

		record Done<T>(T value) implements Outcome<T> {
		}

		record Refused<T>(RuntimeException refusal) implements Outcome<T> {
		}

	}

	/** A {@code users} row as read under its lock. */
	private record Row(UUID id, String passwordHash, boolean admin, boolean enabled, String role) {

		/** Never the hash. */
		@Override
		public String toString() {
			return "Row[id=" + id + ", role=" + role + ", enabled=" + enabled + "]";
		}

	}

	private final UserAccountRepository users;

	private final RefreshTokenRepository refreshTokens;

	private final Clock clock;

	private final PasswordEncoder passwordEncoder;

	private final JdbcTemplate jdbc;

	private final IdentityLocks locks;

	private final AuditLog audit;

	private final AdminTotpVerifier verifier;

	private final OperatorMfaAccess mfa;

	private final AdminTotpKeyRewrap rewrap;

	private final TransactionTemplate transaction;

	private final TransactionTemplate separateTransaction;

	/** Verified against when the named provisioner does not exist, so timing does not reveal it. */
	private volatile @Nullable String timingDummyHash;

	public AdminProvisioningService(UserAccountRepository users, RefreshTokenRepository refreshTokens,
			PasswordEncoder passwordEncoder, JdbcTemplate jdbc, IdentityLocks locks, AuditLog audit,
			AdminTotpVerifier verifier, OperatorMfaAccess mfa, AdminTotpKeyRewrap rewrap,
			PlatformTransactionManager transactionManager, Clock clock) {
		this.rewrap = rewrap;
		this.users = users;
		this.refreshTokens = refreshTokens;
		this.clock = clock;
		this.passwordEncoder = passwordEncoder;
		this.jdbc = jdbc;
		this.locks = locks;
		this.audit = audit;
		this.verifier = verifier;
		this.mfa = mfa;
		// Default propagation and rollback rules: a thrown exception rolls back, a returned refusal commits.
		this.transaction = new TransactionTemplate(transactionManager);
		this.separateTransaction = new TransactionTemplate(transactionManager);
		this.separateTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
	}

	// ------------------------------------------------------------------ the commands

	/**
	 * The bootstrap ADMIN: refused (and audited) if any ADMIN exists or the phone or email is taken.
	 * Authorized by the trusted non-web operator context alone, which is why it can never create a
	 * second administrator.
	 */
	public UUID provisionFirstAdmin(String fullName, PhoneNumber phone, @Nullable String email, String password) {
		Attempt attempt = new Attempt(Mode.FIRST, phone, email);
		return execute(attempt, () -> {
			Outcome<UUID> invalid = validateNewAdmin(attempt, fullName, password);
			if (invalid != null) {
				return invalid;
			}
			locks.lockProvisioning();
			if (users.existsByRole(Role.ADMIN)) {
				return refuse(attempt, ADMIN_ALREADY_EXISTS, new ProvisioningRefused(ADMIN_ALREADY_EXISTS,
						"An ADMIN account already exists; refusing to provision another."));
			}
			return createAdmin(attempt, fullName, password);
		});
	}

	/**
	 * An additional ADMIN, authorized by an existing enabled, enrolled ADMIN with a correct password and
	 * a fresh one-time code.
	 */
	public UUID provisionAdditionalAdmin(PrivilegedOperator provisioner, String fullName, PhoneNumber phone,
			@Nullable String email, String password) {
		Attempt attempt = new Attempt(Mode.ADDITIONAL, phone, email);
		return execute(attempt, () -> {
			Outcome<UUID> invalid = validateNewAdmin(attempt, fullName, password);
			if (invalid != null) {
				return invalid;
			}
			locks.lockProvisioning();
			Optional<UUID> provisionerFound = findId(provisioner.identifier());
			locks.lockAccounts(provisionerFound.stream().toList());
			Map<UUID, Row> rows = lockRows(provisionerFound.stream().toList());
			RuntimeException rejected = authorize(attempt, provisioner, provisionerFound, rows);
			if (rejected != null) {
				return refuse(attempt, codeOf(rejected), rejected);
			}
			return createAdmin(attempt, fullName, password);
		});
	}

	/**
	 * Disables the account named by {@code accountIdentifier} (phone in +880 form, or email) on
	 * behalf of an enabled, enrolled ADMIN (ADR-0029), and revokes all its sessions. Its access tokens
	 * are refused from its next request (ADR-0028). Refused for an unknown or already disabled account,
	 * and for the last <i>usable</i> ADMIN (enabled and enrolled), so the shop is never locked out.
	 */
	public StatusChange disableAccount(PrivilegedOperator provisioner, String accountIdentifier, String reason) {
		return changeStatus(Attempt.forAccount(Mode.DISABLE, accountIdentifier), provisioner, reason);
	}

	/**
	 * Re-enables a disabled account (ADR-0029). Sessions from before stay revoked, and any left are
	 * revoked now, so the user signs in again and a token stolen before the disable stays dead. An
	 * ADMIN without an ACTIVE factor is never enabled: it could not sign in, a disabled account cannot
	 * be enrolled, and it is what a factor reset for suspected compromise leaves behind (D7).
	 */
	public StatusChange enableAccount(PrivilegedOperator provisioner, String accountIdentifier, String reason) {
		return changeStatus(Attempt.forAccount(Mode.ENABLE, accountIdentifier), provisioner, reason);
	}

	/**
	 * Resets the MFA factor of the ADMIN named by {@code accountIdentifier}, on behalf of a <b>different</b>
	 * enabled, enrolled ADMIN with a correct password and a fresh code (ADR-0037, D7). In one
	 * transaction it removes the target's factor, moves its security generation (the V22 trigger moves the
	 * token version), revokes every refresh family, ends its live login challenge, and records the
	 * authorizer and the target. Until the target enrolls a new factor through {@code mfa-enroll-*}, every
	 * administrator sign-in of the account is refused, and any session it had is dead.
	 * <p>
	 * {@code reason} is why the reset is wanted, and {@code identityVerification} is the operator's
	 * statement of how the target's identity was verified out of band (a call, a visit, a document). The
	 * application cannot check that ceremony: it records the statement as an assertion and nothing more.
	 * <p>
	 * The target's failed-attempt counters and pause are not touched, so a reset is never a way around
	 * them. With {@link ResetKind#SUSPECTED_COMPROMISE} the account is also disabled, because its password
	 * must be replaced before it is used again and no command replaces a password yet: it stays closed
	 * until the owner approves one (see ADR-0037, 8B.3).
	 */
	public FactorResetResult resetFactor(PrivilegedOperator authorizer, String accountIdentifier, ResetKind kind,
			String reason, String identityVerification) {
		Attempt attempt = Attempt.forAccount(Mode.RESET, accountIdentifier);
		attempt.resetKind = kind;
		return execute(attempt, () -> {
			String why = reason == null ? "" : reason.strip();
			if (why.length() < 3 || why.length() > 500) {
				return invalid(attempt, new InvalidAdminInput(INVALID_REASON, "The reason must be 3-500 characters"));
			}
			String verified = identityVerification == null ? "" : identityVerification.strip();
			if (verified.length() < 10 || verified.length() > 500) {
				return invalid(attempt, new InvalidAdminInput(INVALID_IDENTITY_VERIFICATION,
						"State how the target's identity was verified out of band, in 10-500 characters"));
			}
			locks.lockProvisioning();
			Optional<UUID> authorizerFound = findId(authorizer.identifier());
			Optional<UUID> targetFound = findTargetId(attempt);
			List<UUID> accounts = Stream.concat(authorizerFound.stream(), targetFound.stream()).distinct().toList();
			locks.lockAccounts(accounts);
			locks.lockFamilies(targetFound.map(refreshTokens::findActiveFamilyIds).orElse(List.of()));
			Map<UUID, Row> rows = lockRows(accounts);
			RuntimeException rejected = authorize(attempt, authorizer, authorizerFound, rows);
			if (rejected != null) {
				return refuse(attempt, codeOf(rejected), rejected);
			}
			Row target = targetUnderLock(attempt, targetFound, rows);
			if (target == null) {
				return refuse(attempt, ACCOUNT_NOT_FOUND,
						new ProvisioningRefused(ACCOUNT_NOT_FOUND, "No account has this phone number or email."));
			}
			UUID id = target.id();
			if (id.equals(attempt.provisionerId)) {
				return refuse(attempt, SELF_RESET, new ProvisioningRefused(SELF_RESET,
						"An administrator cannot reset their own factor; another enrolled administrator must do it."));
			}
			if (!target.admin()) {
				return refuse(attempt, TARGET_NOT_ADMIN,
						new ProvisioningRefused(TARGET_NOT_ADMIN, "Only an ADMIN has a factor to reset."));
			}
			boolean compromise = kind == ResetKind.SUSPECTED_COMPROMISE;
			if (!target.enabled() && !compromise) {
				return refuse(attempt, TARGET_DISABLED, new ProvisioningRefused(TARGET_DISABLED,
						"This account is disabled, and a disabled account cannot enroll a new factor."));
			}
			boolean enrolled = mfa.hasActiveFactor(id);
			// A lost device needs a factor to reset. A suspected compromise is contained whatever the account holds:
			// an active factor, a pending enrollment (its secret may have been delivered) or nothing (R1, F03).
			if (!enrolled && !compromise) {
				return refuse(attempt, TARGET_NOT_ENROLLED, new ProvisioningRefused(TARGET_NOT_ENROLLED,
						"This ADMIN has no active factor to reset (use mfa-enroll-cancel for a pending enrollment, or disable the account)."));
			}
			// Only a usable target's loss can leave nobody: an unenrolled one removes no sign-in.
			if (enrolled && target.enabled() && !mfa.hasOtherUsableAdmin(id)) {
				return refuse(attempt, LAST_USABLE_ADMIN, new ProvisioningRefused(LAST_USABLE_ADMIN,
						"This is the last usable ADMIN (enabled and enrolled); another that can sign in must be enrolled before its factor is reset."));
			}
			attempt.accountId = id;
			attempt.accountRole = target.role();
			attempt.identityVerification = verified;
			Instant now = clock.instant();
			mfa.invalidateChallenges(id, now);
			Optional<UUID> removedFactor = compromise ? mfa.removeAnyFactor(id) : mfa.removeActiveFactor(id);
			if (enrolled && removedFactor.isEmpty()) {
				throw new IllegalStateException("The factor changed while it was locked");
			}
			UUID removed = removedFactor.orElse(null);
			// The V22 trigger moves token_version for the generation (and for the disable, in the same statement).
			jdbc.update("UPDATE users SET security_generation = security_generation + 1, enabled = (enabled AND ?) WHERE id = ?",
					!compromise, id);
			int revoked = refreshTokens.revokeAllOfUser(id, now, RevokeReason.FACTOR_RESET);
			Map<String, Object> details = attempt.details("SUCCEEDED");
			details.put("sessionsRevoked", revoked);
			details.put("removedGeneration", removed == null ? null : removed.toString());
			details.put("hadActiveFactor", enrolled);
			details.put("accountDisabled", compromise);
			audit.admin(authenticated(attempt), FACTOR_RESET, "USER", id, why, details);
			return new Outcome.Done<>(new FactorResetResult(id, removed, revoked, compromise));
		});
	}

	/**
	 * Recovers a <b>disabled</b> ADMIN that {@link #resetFactor} contained as a suspected compromise
	 * (ADR-0037, D7, R1), on behalf of a different enabled, enrolled ADMIN with a correct password and a
	 * fresh code. In one transaction it replaces the target's password with {@code newPassword}, moves
	 * its security generation (the V22 trigger moves the token version), removes any residual factor
	 * state, ends every session and live challenge, and enables the account <b>without a factor</b>. That
	 * is the only way an ADMIN reaches the enabled-but-unenrolled state; the generic enable is unchanged
	 * and still refuses it. Until the target enrolls afresh ({@code mfa-enroll-*}) and signs in with a
	 * valid code, it can obtain no session and authorize no command.
	 * <p>
	 * The new password must meet the password rule and differ from the current one. The target's attempt
	 * counters and pause are not touched. {@code identityVerification} is the operator's assertion, as in
	 * {@link #resetFactor}; the application does not verify it.
	 */
	public CompromiseRecoveryResult recoverCompromised(PrivilegedOperator authorizer, String accountIdentifier,
			String reason, String identityVerification, String newPassword) {
		Attempt attempt = Attempt.forAccount(Mode.RECOVER, accountIdentifier);
		return execute(attempt, () -> {
			String why = reason == null ? "" : reason.strip();
			if (why.length() < 3 || why.length() > 500) {
				return invalid(attempt, new InvalidAdminInput(INVALID_REASON, "The reason must be 3-500 characters"));
			}
			String verified = identityVerification == null ? "" : identityVerification.strip();
			if (verified.length() < 10 || verified.length() > 500) {
				return invalid(attempt, new InvalidAdminInput(INVALID_IDENTITY_VERIFICATION,
						"State how the target's identity was verified out of band, in 10-500 characters"));
			}
			if (newPassword == null || newPassword.length() < 12 || newPassword.length() > AuthService.MAX_PASSWORD_LENGTH) {
				return invalid(attempt, new InvalidAdminInput(WEAK_PASSWORD, "The replacement password must be 12-128 characters"));
			}
			locks.lockProvisioning();
			Optional<UUID> authorizerFound = findId(authorizer.identifier());
			Optional<UUID> targetFound = findTargetId(attempt);
			List<UUID> accounts = Stream.concat(authorizerFound.stream(), targetFound.stream()).distinct().toList();
			locks.lockAccounts(accounts);
			locks.lockFamilies(targetFound.map(refreshTokens::findActiveFamilyIds).orElse(List.of()));
			Map<UUID, Row> rows = lockRows(accounts);
			RuntimeException rejected = authorize(attempt, authorizer, authorizerFound, rows);
			if (rejected != null) {
				return refuse(attempt, codeOf(rejected), rejected);
			}
			Row target = targetUnderLock(attempt, targetFound, rows);
			if (target == null) {
				return refuse(attempt, ACCOUNT_NOT_FOUND,
						new ProvisioningRefused(ACCOUNT_NOT_FOUND, "No account has this phone number or email."));
			}
			UUID id = target.id();
			if (id.equals(attempt.provisionerId)) {
				return refuse(attempt, SELF_RESET, new ProvisioningRefused(SELF_RESET,
						"An administrator cannot recover their own account; another enrolled administrator must do it."));
			}
			if (!target.admin()) {
				return refuse(attempt, TARGET_NOT_ADMIN,
						new ProvisioningRefused(TARGET_NOT_ADMIN, "Only a disabled ADMIN can be recovered."));
			}
			if (target.enabled()) {
				return refuse(attempt, TARGET_NOT_DISABLED, new ProvisioningRefused(TARGET_NOT_DISABLED,
						"Only a disabled ADMIN can be recovered. Contain a suspected compromise first with mfa-reset "
								+ "(suspected-compromise)."));
			}
			if (passwordEncoder.matches(newPassword, target.passwordHash())) {
				return refuse(attempt, PASSWORD_REUSED, new ProvisioningRefused(PASSWORD_REUSED,
						"The replacement password must differ from the current one."));
			}
			attempt.accountId = id;
			attempt.accountRole = target.role();
			attempt.identityVerification = verified;
			Instant now = clock.instant();
			mfa.invalidateChallenges(id, now);
			boolean residual = mfa.removeAnyFactor(id).isPresent();
			// The V22 trigger moves token_version for the password, the generation and the enabling together.
			jdbc.update("""
					UPDATE users SET password_hash = ?, security_generation = security_generation + 1, enabled = TRUE
					WHERE id = ?""", passwordEncoder.encode(newPassword), id);
			int revoked = refreshTokens.revokeAllOfUser(id, now, RevokeReason.COMPROMISE_RECOVERY);
			Map<String, Object> details = attempt.details("SUCCEEDED");
			details.put("sessionsRevoked", revoked);
			details.put("residualFactorRemoved", residual);
			details.put("passwordReplaced", true);
			details.put("accountEnabledWithoutFactor", true);
			audit.admin(authenticated(attempt), COMPROMISE_RECOVERED, "USER", id, why, details);
			return new Outcome.Done<>(new CompromiseRecoveryResult(id, revoked, residual));
		});
	}

	private StatusChange changeStatus(Attempt attempt, PrivilegedOperator provisioner, String reason) {
		return execute(attempt, () -> applyStatus(attempt, provisioner, reason == null ? "" : reason.strip()));
	}

	// ------------------------------------------------------------------ the transactions' work

	private Outcome<StatusChange> applyStatus(Attempt attempt, PrivilegedOperator provisioner, String reason) {
		if (reason.length() < 3 || reason.length() > 500) {
			return invalid(attempt, new InvalidAdminInput(INVALID_REASON, "The reason must be 3-500 characters"));
		}
		locks.lockProvisioning();
		Optional<UUID> provisionerFound = findId(provisioner.identifier());
		Optional<UUID> targetFound = findTargetId(attempt);
		List<UUID> accounts = Stream.concat(provisionerFound.stream(), targetFound.stream()).distinct().toList();
		locks.lockAccounts(accounts);
		// Found only now that the account locks are held; the families are locked before any row (D6).
		locks.lockFamilies(targetFound.map(refreshTokens::findActiveFamilyIds).orElse(List.of()));
		Map<UUID, Row> rows = lockRows(accounts);
		RuntimeException rejected = authorize(attempt, provisioner, provisionerFound, rows);
		if (rejected != null) {
			return refuse(attempt, codeOf(rejected), rejected);
		}
		Row account = targetUnderLock(attempt, targetFound, rows);
		if (account == null) {
			return refuse(attempt, ACCOUNT_NOT_FOUND,
					new ProvisioningRefused(ACCOUNT_NOT_FOUND, "No account has this phone number or email."));
		}
		UUID id = account.id();
		attempt.accountId = id;
		attempt.accountRole = account.role();
		boolean enable = attempt.mode == Mode.ENABLE;
		if (enable && account.enabled()) {
			return refuse(attempt, ALREADY_ENABLED, new ProvisioningRefused(ALREADY_ENABLED, "This account is already enabled."));
		}
		if (!enable && !account.enabled()) {
			return refuse(attempt, ALREADY_DISABLED, new ProvisioningRefused(ALREADY_DISABLED, "This account is already disabled."));
		}
		if (account.admin()) {
			boolean enrolled = mfa.hasActiveFactor(id);
			if (enable && !enrolled) {
				return refuse(attempt, ADMIN_NOT_ENROLLED, new ProvisioningRefused(ADMIN_NOT_ENROLLED,
						"This ADMIN has no active factor, so it is not enabled: a disabled account cannot enroll one, and an "
								+ "administrator is never restored without one (ADR-0037, D7)."));
			}
			// Disabling a usable ADMIN must leave another one: the authorizer is one, unless it disables itself.
			if (!enable && enrolled && !mfa.hasOtherUsableAdmin(id)) {
				return refuse(attempt, LAST_USABLE_ADMIN, new ProvisioningRefused(LAST_USABLE_ADMIN,
						"This is the last usable ADMIN (enabled, with a factor that opens under the keyring); enroll another before disabling it."));
			}
		}
		jdbc.update("UPDATE users SET enabled = ? WHERE id = ?", enable, id);
		Instant now = clock.instant();
		int revoked = refreshTokens.revokeAllOfUser(id, now, RevokeReason.ACCOUNT_DISABLED);
		Map<String, Object> details = attempt.details("SUCCEEDED");
		details.put("sessionsRevoked", revoked);
		audit.admin(authenticated(attempt), enable ? ACCOUNT_ENABLED : ACCOUNT_DISABLED, "USER", id, reason, details);
		return new Outcome.Done<>(new StatusChange(id, revoked));
	}

	/**
	 * Moves every stored factor to the keyring's active key (ADR-0037, D2 and D8), on behalf of an
	 * enabled, enrolled ADMIN with a correct password and a fresh code.
	 * <p>
	 * The authorization and its record commit first. The factors are then moved one transaction each
	 * ({@link AdminTotpKeyRewrap}), so a run that fails part way leaves those already moved on the new
	 * key and the rest on their old one: every old key stays needed, and running it again finishes. No
	 * secret, generation, state or replay counter changes, and no session ends. It is not a remedy for
	 * an exposed key, which needs new secrets.
	 */
	public AdminTotpKeyRewrap.Summary rotateFactorKeys(PrivilegedOperator authorizer, String reason) {
		Attempt attempt = new Attempt(Mode.REWRAP, null, null);
		String why = reason == null ? "" : reason.strip();
		UUID actor = execute(attempt, () -> {
			if (why.length() < 3 || why.length() > 500) {
				return invalid(attempt, new InvalidAdminInput(INVALID_REASON, "The reason must be 3-500 characters"));
			}
			locks.lockProvisioning();
			Optional<UUID> found = findId(authorizer.identifier());
			locks.lockAccounts(found.stream().toList());
			Map<UUID, Row> rows = lockRows(found.stream().toList());
			RuntimeException rejected = authorize(attempt, authorizer, found, rows);
			if (rejected != null) {
				return refuse(attempt, codeOf(rejected), rejected);
			}
			UUID id = authenticated(attempt);
			audit.admin(id, KEY_ROTATION_AUTHORIZED, "USER", id, why, attempt.details("SUCCEEDED"));
			return new Outcome.Done<>(id);
		});
		try {
			AdminTotpKeyRewrap.Summary summary = rewrap.rewrapAll();
			Map<String, Object> details = attempt.details("SUCCEEDED");
			details.put("rewrapped", summary.rewrapped());
			details.put("alreadyCurrent", summary.alreadyCurrent());
			separateTransaction.executeWithoutResult(
					status -> audit.admin(actor, KEY_ROTATION_COMPLETED, "USER", actor, why, details));
			return summary;
		}
		catch (RuntimeException ex) {
			// Not rolled back: each factor commits by itself, so say exactly what is left.
			String detail = ex instanceof MfaUnavailableException ? ": " + ex.getMessage() : "";
			ProvisioningFailed failed = new ProvisioningFailed("The key rotation did not finish ("
					+ ex.getClass().getSimpleName() + detail + "). Factors already moved use the new key; others may "
					+ "still need an old one. Keep every key in the keyring and run it again.", ex);
			recordFailure(attempt, failed);
			throw failed;
		}
	}

	/** The name and password of a new ADMIN, judged before any code is: nothing is consumed by a refusal here. */
	private <T> @Nullable Outcome<T> validateNewAdmin(Attempt attempt, String fullName, String password) {
		if (fullName == null || fullName.isBlank() || fullName.strip().length() < 2 || fullName.strip().length() > 150) {
			return invalid(attempt, new InvalidAdminInput(INVALID_NAME, "Admin full name must be 2-150 characters"));
		}
		if (password == null || password.length() < 12 || password.length() > AuthService.MAX_PASSWORD_LENGTH) {
			return invalid(attempt, new InvalidAdminInput(WEAK_PASSWORD, "Admin password must be 12-128 characters"));
		}
		return null;
	}

	/**
	 * Creates the ADMIN, with its success record, in the caller's transaction, under the provisioning
	 * lock. The existence checks are advisory; the unique phone and email indexes are the backstop, and
	 * {@code ON CONFLICT DO NOTHING} turns a lost race into an ordinary refusal, so the transaction is
	 * not poisoned and commits what the attempt counted.
	 */
	private Outcome<UUID> createAdmin(Attempt attempt, String fullName, String password) {
		if (users.existsByPhone(attempt.phone.value())
				|| (attempt.email != null && users.existsByEmailIgnoringCase(attempt.email))) {
			return refuse(attempt, ACCOUNT_EXISTS, accountExists());
		}
		List<UUID> created = jdbc.queryForList("""
				INSERT INTO users (full_name, email, phone, password_hash, role, enabled)
				VALUES (?, ?, ?, ?, 'ADMIN'::user_role, TRUE)
				ON CONFLICT DO NOTHING
				RETURNING id""", UUID.class, fullName.strip(), attempt.email, attempt.phone.value(),
				passwordEncoder.encode(password));
		if (created.isEmpty()) {
			return refuse(attempt, ACCOUNT_EXISTS, accountExists());
		}
		UUID id = created.get(0);
		Map<String, Object> details = attempt.details("SUCCEEDED");
		if (attempt.provisionerId == null) {
			audit.system(PROVISIONED, "USER", id, null, details);
		}
		else {
			audit.admin(attempt.provisionerId, PROVISIONED, "USER", id, null, details);
		}
		return new Outcome.Done<>(id);
	}

	// ------------------------------------------------------------------ authorization

	/**
	 * Verifies the provisioner on the backend, under the locks and from the rows locked for the
	 * attempt: an existing, enabled ADMIN, with the right password, an ACTIVE factor and a fresh code.
	 * Returns the refusal, or null once everything holds, and only then names the provisioner as the
	 * authenticated actor. A wrong or replayed code, and the pause, are counted and audited by the
	 * verifier in this transaction, which commits them with the refusal.
	 */
	private @Nullable RuntimeException authorize(Attempt attempt, PrivilegedOperator provisioner,
			Optional<UUID> discovered, Map<UUID, Row> rows) {
		// Re-resolved after the locks: the named account must still be the one that was locked.
		requireLocked(discovered, findId(provisioner.identifier()));
		if (discovered.isEmpty()) {
			String password = provisioner.password();
			if (password != null && password.length() <= AuthService.MAX_PASSWORD_LENGTH) {
				passwordEncoder.matches(password, timingDummyHash());
			}
			return provisionerRejected(PROVISIONER_NOT_FOUND);
		}
		Row row = rows.get(discovered.get());
		if (row == null) {
			throw new IllegalStateException("The provisioner's account vanished while it was being locked");
		}
		attempt.claimedProvisionerId = row.id();
		// The password is checked first, so a wrong one never reveals the account's role, status or enrollment.
		String password = provisioner.password();
		if (password == null || password.length() > AuthService.MAX_PASSWORD_LENGTH
				|| !passwordEncoder.matches(password, row.passwordHash())) {
			return provisionerRejected(PROVISIONER_BAD_PASSWORD);
		}
		if (!row.admin()) {
			return provisionerRejected(PROVISIONER_NOT_ADMIN);
		}
		if (!row.enabled()) {
			return provisionerRejected(PROVISIONER_DISABLED);
		}
		attempt.passwordVerified = true;
		if (!mfa.hasActiveFactor(row.id())) {
			return new ProvisioningRefused(PROVISIONER_NOT_ENROLLED,
					"The provisioner has no active MFA factor, so it cannot authorize this command (ADR-0037, D7).");
		}
		String code = provisioner.totpCode();
		if (code == null || code.isBlank()) {
			// Nothing was tried, so nothing is counted against the account.
			return new ProvisioningRefused(PROVISIONER_CODE_MISSING,
					"A one-time code is required to authorize this command (PROVISIONER_TOTP_CODE_FILE).");
		}
		AdminTotpVerifier.Verification verification = verifier.verify(row.id(), code.strip());
		return switch (verification.status()) {
			case ACCEPTED -> {
				attempt.provisionerId = row.id();
				attempt.factorGeneration = verification.generation();
				yield null;
			}
			case INVALID_CODE -> new ProvisioningRefused(PROVISIONER_CODE_INVALID, "The one-time code was not accepted.");
			case REPLAYED -> new ProvisioningRefused(PROVISIONER_CODE_REPLAYED,
					"That one-time code was already used; wait for the next code.");
			case THROTTLED -> new ProvisioningRefused(PROVISIONER_THROTTLED,
					"Too many wrong one-time codes for this account; it is paused until " + verification.retryAt() + ".");
			case NOT_ENROLLED -> new ProvisioningRefused(PROVISIONER_NOT_ENROLLED,
					"The provisioner has no active MFA factor, so it cannot authorize this command (ADR-0037, D7).");
			// The account is locked and was just read as an enabled ADMIN: neither can happen, and neither is a refusal.
			case NOT_ELIGIBLE, EXPIRED -> throw new IllegalStateException(
					"The provisioner's verification ended as " + verification.status());
		};
	}

	/** The target as read under the locks, if any; fails the attempt if the named account changed meanwhile. */
	private @Nullable Row targetUnderLock(Attempt attempt, Optional<UUID> discovered, Map<UUID, Row> rows) {
		requireLocked(discovered, findTargetId(attempt));
		return discovered.map(rows::get).orElse(null);
	}

	private UUID authenticated(Attempt attempt) {
		UUID id = attempt.provisionerId;
		if (id == null) {
			throw new IllegalStateException("The command was not authorized");
		}
		return id;
	}

	private static String codeOf(RuntimeException refusal) {
		return refusal instanceof ProvisioningRefused refused ? refused.code : "REFUSED";
	}

	// ------------------------------------------------------------------ transaction plumbing

	/**
	 * Runs one command's work in one transaction and turns its outcome into a result or an exception,
	 * only after the transaction ended. An exception from inside rolls everything back and is recorded
	 * separately as a failure.
	 */
	private <T> T execute(Attempt attempt, Supplier<Outcome<T>> work) {
		Outcome<T> outcome;
		try {
			outcome = transaction.execute(status -> work.get());
		}
		catch (RuntimeException ex) {
			throw failed(attempt, ex);
		}
		if (outcome == null) {
			throw failed(attempt, new IllegalStateException("The command returned no outcome"));
		}
		return switch (outcome) {
			case Outcome.Done<T> done -> done.value();
			case Outcome.Refused<T> refused -> throw refused.refusal();
		};
	}

	/**
	 * Records a refusal in the attempt's own transaction, so that it commits with what the refusal
	 * counted. The actor is the provisioner only if their password and code were both accepted; the
	 * record then also says that the code was consumed.
	 */
	private <T> Outcome<T> refuse(Attempt attempt, String code, RuntimeException refusal) {
		Map<String, Object> details = attempt.details("REFUSED");
		UUID actor = attempt.provisionerId;
		if (actor != null) {
			audit.admin(actor, attempt.mode.refusedAction(), "USER", attempt.accountId, code, details);
		}
		else {
			if (attempt.claimedProvisionerId != null) {
				details.put("claimedProvisionerId", attempt.claimedProvisionerId.toString());
			}
			audit.system(attempt.mode.refusedAction(), "USER", attempt.accountId, code, details);
		}
		return new Outcome.Refused<>(refusal);
	}

	private <T> Outcome<T> invalid(Attempt attempt, InvalidAdminInput refusal) {
		return refuse(attempt, refusal.code, refusal);
	}

	private ProvisioningFailed failed(Attempt attempt, RuntimeException cause) {
		String what = switch (attempt.mode) {
			case DISABLE, ENABLE -> "The account status change failed and was rolled back; nothing was changed (";
			case RESET -> "The factor reset failed and was rolled back; nothing was changed (";
			case RECOVER -> "The compromise recovery failed and was rolled back; nothing was changed (";
			case REWRAP -> "The key rotation was not authorized and moved no factor (";
			case FIRST, ADDITIONAL -> "Provisioning failed and was rolled back; no administrator was created (";
		};
		// The messages of these are written to name the problem and never a key, secret or file content.
		String detail = cause instanceof MfaUnavailableException ? ": " + cause.getMessage() : "";
		ProvisioningFailed failed = new ProvisioningFailed(
				what + cause.getClass().getSimpleName() + detail + ").", cause);
		recordFailure(attempt, failed);
		return failed;
	}

	/**
	 * Records an unexpected failure in a transaction of its own, because the attempt's was rolled back.
	 * The actor is always SYSTEM: whatever was proven inside the rolled-back transaction was rolled back
	 * with it. If even this write fails, the operator gets a clear error and the log gets non-sensitive
	 * diagnostics (mode, reason code, exception type), never credentials or contact details.
	 */
	private void recordFailure(Attempt attempt, RuntimeException outcome) {
		String code = switch (attempt.mode) {
			case DISABLE, ENABLE -> STATUS_CHANGE_FAILED_CODE;
			case RESET -> FACTOR_RESET_FAILED_CODE;
			case RECOVER -> COMPROMISE_RECOVERY_FAILED_CODE;
			case REWRAP -> KEY_ROTATION_FAILED_CODE;
			case FIRST, ADDITIONAL -> PROVISIONING_FAILED;
		};
		// A rotation that was authorized is not rolled back: its code is spent and factors may have moved.
		boolean partial = attempt.mode == Mode.REWRAP && attempt.provisionerId != null;
		try {
			separateTransaction.executeWithoutResult(status -> {
				Map<String, Object> details = attempt.details("FAILED");
				details.put("rolledBack", !partial);
				details.put("proofConsumed", partial);
				if (attempt.claimedProvisionerId != null) {
					details.put("claimedProvisionerId", attempt.claimedProvisionerId.toString());
				}
				audit.system(attempt.mode.failedAction(), "USER", attempt.accountId, code, details);
			});
		}
		catch (RuntimeException auditFailure) {
			log.error("Privileged command ({}) ended with {} but could not be audited: {}", attempt.mode, code,
					auditFailure.getClass().getName());
			ProvisioningAuditFailure failure = new ProvisioningAuditFailure(
					"The " + attempt.mode.name().toLowerCase(Locale.ROOT) + " command ended with " + code
							+ " and could not be recorded in audit_events; "
							+ (partial ? "factors may already use the new key, so keep every key in the keyring. "
									: "nothing was changed. ")
							+ "Check the database before retrying.",
					outcome);
			failure.addSuppressed(auditFailure);
			throw failure;
		}
	}

	// ------------------------------------------------------------------ lookups

	private String timingDummyHash() {
		String hash = timingDummyHash;
		if (hash == null) {
			hash = passwordEncoder.encode(OpaqueTokens.generate());
			timingDummyHash = hash;
		}
		return hash;
	}

	/**
	 * Locks the {@code users} rows of these accounts exclusively, one statement each, in id order, and
	 * reads them. Taken after the advisory locks and before any factor or token row (D6).
	 */
	private Map<UUID, Row> lockRows(Collection<UUID> ids) {
		Map<UUID, Row> rows = new LinkedHashMap<>();
		ids.stream().distinct().sorted().forEach(id -> {
			for (Row row : jdbc.query("""
					SELECT id, password_hash, role::text AS role, enabled FROM users WHERE id = ? FOR UPDATE""",
					(rs, n) -> new Row(rs.getObject("id", UUID.class), rs.getString("password_hash"),
							"ADMIN".equals(rs.getString("role")), rs.getBoolean("enabled"), rs.getString("role")),
					id)) {
				rows.put(row.id(), row);
			}
		});
		return rows;
	}

	/** Which account {@code identifier} names, without loading it: only to know what to lock. */
	private Optional<UUID> findId(@Nullable String identifier) {
		if (identifier == null) {
			return Optional.empty();
		}
		String value = identifier.strip();
		if (value.startsWith("+")) {
			try {
				return users.findCredentialsByPhone(PhoneNumber.of(value).value()).map(AccountCredentials::id);
			}
			catch (InvalidValueException ex) {
				return Optional.empty();
			}
		}
		return value.contains("@")
				? users.findCredentialsByEmailIgnoringCase(value).map(AccountCredentials::id)
				: Optional.empty();
	}

	/** The status change's and the reset's counterpart of {@link #findId}. */
	private Optional<UUID> findTargetId(Attempt attempt) {
		if (attempt.phone != null) {
			return users.findCredentialsByPhone(attempt.phone.value()).map(AccountCredentials::id);
		}
		return attempt.email != null
				? users.findCredentialsByEmailIgnoringCase(attempt.email).map(AccountCredentials::id)
				: Optional.empty();
	}

	/** Fails the attempt if the account read under the locks is not the one that was locked. */
	private static void requireLocked(Optional<UUID> locked, Optional<UUID> readAgain) {
		if (!locked.equals(readAgain)) {
			throw new IllegalStateException("The account named changed while it was being locked");
		}
	}

	private static ProvisioningRefused provisionerRejected(String code) {
		return new ProvisioningRefused(code, "The provisioner could not be authenticated as an enabled ADMIN.");
	}

	private static ProvisioningRefused accountExists() {
		return new ProvisioningRefused(ACCOUNT_EXISTS,
				"An account with this phone number or email already exists; existing accounts are never made ADMIN.");
	}

	/** What is known about one privileged attempt, for its audit record. */
	private static final class Attempt {

		final Mode mode;

		/** The target's phone; for a command naming an account by email (or by nothing valid), null. */
		final @Nullable PhoneNumber phone;

		final @Nullable String email;

		/** Set only once the provisioner's password and one-time code were both accepted. */
		@Nullable UUID provisionerId;

		/** The account the provisioner credentials named, even if they were then rejected. */
		@Nullable UUID claimedProvisionerId;

		boolean passwordVerified;

		@Nullable UUID factorGeneration;

		/** For a status change or reset: the account found, and its role. */
		@Nullable UUID accountId;

		@Nullable String accountRole;

		@Nullable ResetKind resetKind;

		/** The operator's assertion of how the target was identified out of band; the application did not check it. */
		@Nullable String identityVerification;

		Attempt(Mode mode, @Nullable PhoneNumber phone, @Nullable String email) {
			this.mode = mode;
			this.phone = phone;
			this.email = email == null || email.isBlank() ? null : email.strip().toLowerCase(Locale.ROOT);
		}

		/** A command on the account named by phone (+880 form) or email. */
		static Attempt forAccount(Mode mode, String identifier) {
			String value = identifier == null ? "" : identifier.strip();
			if (value.startsWith("+")) {
				try {
					return new Attempt(mode, PhoneNumber.of(value), null);
				}
				catch (InvalidValueException ex) {
					return new Attempt(mode, null, null);
				}
			}
			return new Attempt(mode, null, value.contains("@") ? value : null);
		}

		/** Mode, outcome and the masked target; never a password, a code or the full phone or email. */
		Map<String, Object> details(String outcome) {
			Map<String, Object> details = new LinkedHashMap<>();
			details.put("mode", mode.name());
			details.put("outcome", outcome);
			if (phone != null) {
				String digits = phone.value();
				details.put("targetPhone", "***" + digits.substring(Math.max(0, digits.length() - 3)));
			}
			details.put("targetEmailGiven", email != null);
			if (accountId != null) {
				details.put("accountId", accountId.toString());
				details.put("accountRole", accountRole);
			}
			if (resetKind != null) {
				details.put("resetKind", resetKind.name());
			}
			// The OS account the process runs as, as the JVM reports it: a fact about the process, not an identity.
			details.put("processAccount", System.getProperty("user.name", "unknown"));
			details.put("processAccountIsVerifiedIdentity", false);
			if (mode != Mode.FIRST) {
				details.put("passwordVerified", passwordVerified);
				details.put("totpVerified", provisionerId != null);
			}
			if (provisionerId != null) {
				details.put("provisionedBy", provisionerId.toString());
				if (factorGeneration != null) {
					details.put("authorizerFactorGeneration", factorGeneration.toString());
				}
				// A refusal that follows an accepted code keeps the code's time step used up.
				if (outcome.equals("REFUSED")) {
					details.put("proofConsumed", true);
				}
			}
			if (identityVerification != null) {
				details.put("targetIdentityVerification", identityVerification);
				details.put("targetIdentityVerifiedByApplication", false);
			}
			return details;
		}

	}

	/** Invalid input for the new admin (name, password) or for a command (reason). */
	public static final class InvalidAdminInput extends IllegalArgumentException {

		private static final long serialVersionUID = 1L;

		private final String code;

		InvalidAdminInput(String code, String message) {
			super(message);
			this.code = code;
		}

		public String code() {
			return code;
		}

	}

	/** The command failed for an operational reason and was rolled back. */
	public static final class ProvisioningFailed extends IllegalStateException {

		private static final long serialVersionUID = 1L;

		ProvisioningFailed(String message, Throwable cause) {
			super(message, cause);
		}

	}

	/** The refusal or failure could not be audited; the attempt still changed nothing. */
	public static final class ProvisioningAuditFailure extends IllegalStateException {

		private static final long serialVersionUID = 1L;

		ProvisioningAuditFailure(String message, Throwable cause) {
			super(message, cause);
		}

	}

	/** A refused command (state or authorization). */
	public static final class ProvisioningRefused extends IllegalStateException {

		private static final long serialVersionUID = 1L;

		private final String code;

		ProvisioningRefused(String code, String message) {
			super(message);
			this.code = code;
		}

		public String code() {
			return code;
		}

	}

}
