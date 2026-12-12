package com.bakedandbrowned.identity.service;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Locale;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import com.bakedandbrowned.common.security.SecurityProperties;
import com.bakedandbrowned.common.value.InvalidValueException;
import com.bakedandbrowned.common.value.PhoneNumber;
import com.bakedandbrowned.common.web.ApiException;
import com.bakedandbrowned.common.web.RateLimitExceededException;
import com.bakedandbrowned.identity.dto.AuthResponse;
import com.bakedandbrowned.identity.dto.LoginRequest;
import com.bakedandbrowned.identity.dto.MfaVerifyRequest;
import com.bakedandbrowned.identity.dto.RegisterRequest;
import com.bakedandbrowned.identity.dto.UserResponse;
import com.bakedandbrowned.identity.entity.RefreshToken;
import com.bakedandbrowned.identity.entity.RevokeReason;
import com.bakedandbrowned.identity.entity.Role;
import com.bakedandbrowned.identity.entity.UserAccount;
import com.bakedandbrowned.identity.lock.IdentityLocks;
import com.bakedandbrowned.identity.mfa.AdminMfaAssurance;
import com.bakedandbrowned.identity.mfa.AdminMfaChallenges;
import com.bakedandbrowned.identity.mfa.MfaAudit;
import com.bakedandbrowned.identity.repository.AccountCredentials;
import com.bakedandbrowned.identity.repository.RefreshTokenRepository;
import com.bakedandbrowned.identity.repository.SessionKeys;
import com.bakedandbrowned.identity.repository.UserAccountRepository;

/**
 * Registration, login, refresh-token rotation and logout.
 * <ul>
 * <li>Registration always creates a CUSTOMER.</li>
 * <li>Login failures are one indistinguishable 401 (unknown account, wrong password, disabled
 * account), and an unknown account still costs one Argon2 verification so timing does not reveal
 * which accounts exist.</li>
 * <li>Each login starts a new refresh family. Refresh locks the presented token, spends it and
 * issues its successor in the same family. Presenting a spent token again revokes the whole
 * family.</li>
 * <li>Login, refresh, logout and reuse revocation take the account's lock, and all but login then
 * the family's, in the order of {@link IdentityLocks}. So a revocation never misses a successor
 * that a concurrent refresh is still issuing, nor a status change a session being signed in.</li>
 * <li>Each family ends a fixed time after its login (the role's absolute lifetime). A refresh
 * extends it by the role's idle lifetime, never past that end (ADR-0025).</li>
 * <li>An administrator's correct password opens no session, only an MFA challenge
 * ({@link #login}); a session exists only after {@link #verifyMfa} accepts a one-time code, and
 * carries that assurance through every refresh. A refresh never adds it (ADR-0037, D4, D5).</li>
 * <li>{@code login} and {@code verifyMfa} own their transactions programmatically. Inside, an
 * expected refusal is a returned value, so the transaction commits and what
 * the refusal counted or audited stays; it becomes an {@link ApiException} only after that commit.
 * Any exception thrown inside, whatever its type, rolls the whole transaction back: there is no
 * {@code noRollbackFor}. The legacy {@link #refresh} keeps its own semantics.</li>
 * </ul>
 */
@Service
public class AuthService {

	public static final String ACCOUNT_EXISTS = "ACCOUNT_EXISTS";

	public static final String INVALID_CREDENTIALS = "INVALID_CREDENTIALS";

	public static final String INVALID_REFRESH_TOKEN = "INVALID_REFRESH_TOKEN";

	/** One code for every way a challenge or code can be refused, so a response says nothing more. */
	public static final String INVALID_MFA_PROOF = "INVALID_MFA_PROOF";

	/** The administrator's password was right but no active factor exists; an operator enrolls one. */
	public static final String MFA_ENROLLMENT_REQUIRED = "MFA_ENROLLMENT_REQUIRED";

	static final int MAX_PASSWORD_LENGTH = 128;

	private static final String SESSION_EXPIRED = "The session has expired. Please log in again.";

	private static final Logger log = LoggerFactory.getLogger(AuthService.class);

	private final UserAccountRepository users;

	private final RefreshTokenRepository refreshTokens;

	private final PasswordEncoder passwordEncoder;

	private final AccessTokenIssuer accessTokens;

	private final Clock clock;

	private final SecurityProperties.Sessions sessions;

	/** Verified against when the account does not exist, to equalize timing. */
	private final String timingDummyHash;

	private final IdentityLocks locks;

	private final AdminMfaChallenges challenges;

	private final AdminMfaAssurance factors;

	private final MfaAudit mfaAudit;

	/** Default propagation and rollback rules: a thrown exception rolls back, a returned refusal commits. */
	private final TransactionTemplate transaction;

	public AuthService(UserAccountRepository users, RefreshTokenRepository refreshTokens,
			PasswordEncoder passwordEncoder, AccessTokenIssuer accessTokens, Clock clock,
			SecurityProperties properties, IdentityLocks locks, AdminMfaChallenges challenges,
			AdminMfaAssurance factors, MfaAudit mfaAudit, PlatformTransactionManager transactionManager) {
		this.transaction = new TransactionTemplate(transactionManager);
		this.challenges = challenges;
		this.factors = factors;
		this.mfaAudit = mfaAudit;
		this.users = users;
		this.refreshTokens = refreshTokens;
		this.locks = locks;
		this.passwordEncoder = passwordEncoder;
		this.accessTokens = accessTokens;
		this.clock = clock;
		this.sessions = properties.sessions();
		this.timingDummyHash = passwordEncoder.encode(OpaqueTokens.generate());
	}

	@Transactional
	public UserResponse register(RegisterRequest request) {
		String email = normalizeEmail(request.email());
		if (users.existsByPhone(request.phone().value()) || (email != null && users.existsByEmailIgnoringCase(email))) {
			throw accountExists();
		}
		UserAccount user = UserAccount.create(request.fullName().strip(), email, request.phone(),
				passwordEncoder.encode(request.password()), Role.CUSTOMER);
		try {
			users.saveAndFlush(user);
		}
		catch (DataIntegrityViolationException ex) {
			// A concurrent registration won the unique phone/email index.
			throw accountExists();
		}
		return UserResponse.from(user);
	}

	/**
	 * The password is checked before the account is locked, and outside any transaction, so that wrong
	 * guesses neither queue behind each other nor hold up the owner's refreshes nor hold a connection
	 * while Argon2 runs. Then one transaction locks the account and reads it afresh: it must still be
	 * enabled, with the password hash that was verified and the token version it was verified under. A
	 * change in between, even one undone (a disable and re-enable, a password changed and restored),
	 * moves the version and refuses the proof.
	 * <p>
	 * A customer gets a session. An administrator gets a challenge, issued for the token version the
	 * password was verified under, never a newer one, and no session. A refusal is decided inside the
	 * transaction, which then commits (so the audit record of the refusal stays) and is thrown here,
	 * after the commit.
	 */
	public LoginResult login(LoginRequest request) {
		Optional<AccountCredentials> found = findCredentials(request.identifier().strip());
		String password = request.password();
		boolean verified;
		if (password.length() > MAX_PASSWORD_LENGTH) {
			verified = false; // never hash unbounded input
		}
		else if (found.isPresent()) {
			verified = passwordEncoder.matches(password, found.get().passwordHash());
		}
		else {
			passwordEncoder.matches(password, timingDummyHash);
			verified = false;
		}
		if (!verified) {
			throw invalidCredentials();
		}
		AccountCredentials credentials = found.get();
		return resolve(Objects.requireNonNull(transaction.execute(status -> signIn(credentials))));
	}

	/**
	 * The transaction of {@link #login}. The account is loaded here, under its lock, so the entity is
	 * never older than the lock; nothing of it outlives the transaction (the result holds only DTOs).
	 */
	private Attempt<LoginResult> signIn(AccountCredentials credentials) {
		locks.lockAccount(credentials.id());
		UserAccount user = users.findById(credentials.id())
			.filter(account -> account.isEnabled() && account.getTokenVersion() == credentials.tokenVersion()
					&& account.getPasswordHash().equals(credentials.passwordHash()))
			.orElse(null);
		if (user == null) {
			return Attempt.refused(Refusal.INVALID_CREDENTIALS);
		}
		if (user.getRole() == Role.ADMIN) {
			return challengeFor(user.getId(), credentials.tokenVersion());
		}
		Instant now = clock.instant();
		return Attempt.granted(startSession(user, UUID.randomUUID(), now.plus(lifetime(user).absolute()),
				user.getTokenVersion(), now, null)
			.session());
	}

	private Attempt<LoginResult> challengeFor(UUID userId, int verifiedTokenVersion) {
		AdminMfaChallenges.Issuance issued = challenges.issue(userId, verifiedTokenVersion);
		return switch (issued.status()) {
			case ISSUED -> Attempt.granted(new MfaChallenge(Objects.requireNonNull(issued.token()),
					secondsUntil(Objects.requireNonNull(issued.expiresAt()))));
			case NOT_ENROLLED -> Attempt.refused(Refusal.ENROLLMENT_REQUIRED);
			case NOT_ELIGIBLE, STALE -> Attempt.refused(Refusal.INVALID_CREDENTIALS);
		};
	}

	/**
	 * Answers an administrator's challenge with a one-time code and opens the session it was for.
	 * <p>
	 * One transaction holds the challenge's consumption, the code's replay counter, the session, the
	 * access token's claims and the audit records, under the account's lock: they commit together or
	 * not at all, so no session or cookie outlives a rollback. A refusal (wrong, replayed, expired,
	 * spent, stale or throttled) is returned from the transaction, which commits what it counted, and
	 * is thrown here, after the commit. Anything thrown inside, including an unexpected
	 * {@link ApiException} after the code was accepted, rolls everything back and issues nothing. The
	 * caller sets cookies only from the returned session, so only after the commit.
	 */
	public AuthSession verifyMfa(MfaVerifyRequest request) {
		return resolve(Objects.requireNonNull(transaction.execute(status -> redeemAndStart(request))));
	}

	/** The transaction of {@link #verifyMfa}. */
	private Attempt<AuthSession> redeemAndStart(MfaVerifyRequest request) {
		AdminMfaChallenges.Redemption redemption = challenges.redeem(request.challengeToken(), request.code());
		return switch (redemption.status()) {
			case ACCEPTED -> {
				AdminMfaChallenges.Proof proof = Objects.requireNonNull(redemption.proof());
				// Redemption read the account under its lock; a mismatch here is a bug, so roll back.
				UserAccount user = users.findById(proof.userId())
					.filter(account -> account.isEnabled() && account.getRole() == Role.ADMIN
							&& account.getTokenVersion() == proof.tokenVersion())
					.orElseThrow(() -> new IllegalStateException("The account changed while it was locked"));
				UUID familyId = UUID.randomUUID();
				Instant now = proof.verifiedAt();
				Started started = startSession(user, familyId, now.plus(lifetime(user).absolute()),
						proof.tokenVersion(), now, new Assurance(proof.verifiedAt(), proof.factorGeneration()));
				mfaAudit.recordSessionStarted(user.getId(), familyId, proof.factorGeneration());
				yield Attempt.granted(started.session());
			}
			case THROTTLED -> Attempt.refused(Refusal.THROTTLED, redemption.retryAt());
			default -> Attempt.refused(Refusal.INVALID_PROOF);
		};
	}

	/** After the transaction: the value, or the refusal as the exception the API reports. */
	private <T> T resolve(Attempt<T> attempt) {
		return switch (attempt) {
			case Attempt.Granted<T> granted -> granted.value();
			case Attempt.Refused<T> refused -> throw switch (refused.reason()) {
				case INVALID_CREDENTIALS -> invalidCredentials();
				case ENROLLMENT_REQUIRED -> ApiException.forbidden(MFA_ENROLLMENT_REQUIRED,
						"This administrator account has no active authenticator. Ask an operator to enroll one.");
				case INVALID_PROOF -> ApiException.unauthorized(INVALID_MFA_PROOF,
						"The verification code or sign-in attempt is invalid or has expired. Sign in again.");
				case THROTTLED -> new RateLimitExceededException(
						secondsUntil(Objects.requireNonNull(refused.retryAt())));
			};
		};
	}

	/** An expected refusal of an authentication step; the API's answer is chosen after the commit. */
	private enum Refusal {

		INVALID_CREDENTIALS, ENROLLMENT_REQUIRED, INVALID_PROOF, THROTTLED

	}

	/** What an authentication transaction decided: a result to commit, or a refusal to commit and then report. */
	private sealed interface Attempt<T> {

		static <T> Attempt<T> granted(T value) {
			return new Granted<>(value);
		}

		static <T> Attempt<T> refused(Refusal reason) {
			return new Refused<>(reason, null);
		}

		static <T> Attempt<T> refused(Refusal reason, @Nullable Instant retryAt) {
			return new Refused<>(reason, retryAt);
		}

		record Granted<T>(T value) implements Attempt<T> {
		}

		record Refused<T>(Refusal reason, @Nullable Instant retryAt) implements Attempt<T> {
		}

	}

	/** Whole seconds, rounded up, at least 1. */
	private long secondsUntil(Instant end) {
		Duration left = Duration.between(clock.instant(), end);
		return Math.max(1, left.toSeconds() + (left.toNanosPart() > 0 ? 1 : 0));
	}

	/**
	 * Rotates {@code presentedToken}. Does not roll back on its own 401s: a detected reuse must
	 * stay revoked.
	 */
	@Transactional(noRollbackFor = ApiException.class)
	public AuthSession refresh(@Nullable String presentedToken) {
		return rotate(null, presentedToken);
	}

	/**
	 * {@link #refresh(String)} for the session the caller named (ADR-0038): a token of any other family
	 * is refused before anything is locked, spent or revoked. No named session is refused too.
	 * @throws SessionEndedException if the presented token's own session is confirmed unusable
	 */
	@Transactional(noRollbackFor = ApiException.class)
	public AuthSession refresh(@Nullable UUID sessionId, @Nullable String presentedToken) {
		if (sessionId == null) {
			throw invalidRefreshToken();
		}
		return rotate(sessionId, presentedToken);
	}

	private AuthSession rotate(@Nullable UUID expectedSession, @Nullable String presentedToken) {
		if (presentedToken == null || presentedToken.isEmpty()) {
			throw invalidRefreshToken();
		}
		String hash = OpaqueTokens.sha256Hex(presentedToken);
		SessionKeys keys = refreshTokens.findSessionKeysByTokenHash(hash)
			.orElseThrow(AuthService::invalidRefreshToken);
		if (expectedSession != null && !expectedSession.equals(keys.familyId())) {
			throw invalidRefreshToken();
		}
		lockSession(keys);
		RefreshToken token = refreshTokens.findByTokenHashForUpdate(hash).orElseThrow(AuthService::invalidRefreshToken);
		Instant now = clock.instant();
		if (token.isRevoked()) {
			// Every revocation is of a whole family, so there is no successor left to use.
			throw sessionEnded();
		}
		if (token.isExpiredAt(now)) {
			// An expired unspent token is its family's newest, so the session is over. A spent one
			// says nothing about its successors.
			throw token.isUsed() ? invalidRefreshToken() : sessionEnded();
		}
		UserAccount user = token.getUser();
		if (token.isUsed()) {
			int revoked = refreshTokens.revokeFamily(token.getFamilyId(), now, RevokeReason.REUSE_DETECTED);
			log.warn("Refresh token reuse detected: revoked family {} of user {} ({} active tokens)",
					token.getFamilyId(), user.getId(), revoked);
			throw sessionEnded();
		}
		if (!user.isEnabled()) {
			refreshTokens.revokeFamily(token.getFamilyId(), now, RevokeReason.ACCOUNT_DISABLED);
			throw sessionEnded();
		}
		// ADR-0031, ADR-0037 D5: since this family signed in, the account was disabled (and perhaps
		// re-enabled), or its role, password or MFA state changed, for example by hand in the
		// database, where nothing revoked it. Never revive it.
		if (token.getTokenVersion() != user.getTokenVersion()) {
			refreshTokens.revokeFamily(token.getFamilyId(), now, RevokeReason.SECURITY_CHANGE);
			throw sessionEnded();
		}
		Assurance carried = carriedAssurance(token, user, now);
		Started successor = startSession(user, token.getFamilyId(), token.getFamilyExpiresAt(),
				token.getTokenVersion(), now, carried);
		token.markReplaced(now, successor.refreshToken().getId());
		return successor.session();
	}

	/**
	 * An administrator's session is refreshed only if it was opened by an accepted code, still lives
	 * and that code's factor is still the active one (ADR-0037, D5). Anything else, such as a family
	 * from before enforcement or one whose factor was replaced, is revoked and refused: a refresh
	 * never turns a password-only family into an MFA one. A customer's session has none.
	 */
	private @Nullable Assurance carriedAssurance(RefreshToken token, UserAccount user, Instant now) {
		if (user.getRole() != Role.ADMIN) {
			return null;
		}
		UUID generation = token.getMfaFactorGeneration();
		Instant verifiedAt = token.getMfaVerifiedAt();
		if (generation == null || verifiedAt == null || !now.isBefore(token.getFamilyExpiresAt())
				|| !factors.activeFactorGeneration(user.getId()).filter(generation::equals).isPresent()) {
			refreshTokens.revokeFamily(token.getFamilyId(), now, RevokeReason.SECURITY_CHANGE);
			throw sessionEnded();
		}
		return new Assurance(verifiedAt, generation);
	}

	/** Revokes the presented token's family. Unknown or already revoked tokens are ignored. */
	@Transactional
	public void logout(@Nullable String presentedToken) {
		revoke(null, presentedToken);
	}

	/**
	 * Revokes the family of a stored credential, current, spent, expired or already revoked, in one
	 * transaction of its own (logout and the sign-in sweep, ADR-0038).
	 * @param expectedSession the session the credential must belong to, or {@code null} only for the
	 * legacy cookie, which names none
	 * @return the revoked session, or empty if the credential authorizes nothing
	 */
	@Transactional
	public Optional<UUID> revokeSession(@Nullable UUID expectedSession, @Nullable String presentedToken) {
		return revoke(expectedSession, presentedToken);
	}

	private Optional<UUID> revoke(@Nullable UUID expectedSession, @Nullable String presentedToken) {
		if (presentedToken == null || presentedToken.isEmpty()) {
			return Optional.empty();
		}
		return refreshTokens.findSessionKeysByTokenHash(OpaqueTokens.sha256Hex(presentedToken))
			.filter(keys -> expectedSession == null || expectedSession.equals(keys.familyId()))
			.map(keys -> {
				lockSession(keys);
				refreshTokens.revokeFamily(keys.familyId(), clock.instant(), RevokeReason.LOGOUT);
				return keys.familyId();
			});
	}

	/**
	 * Serializes every operation on one session for the rest of the transaction (ADR-0025): a
	 * revocation waits for a concurrent rotation to commit and then also revokes its successor.
	 */
	private void lockSession(SessionKeys keys) {
		locks.lockAccount(keys.userId());
		locks.lockFamily(keys.familyId());
	}

	/** The authenticated user; 401 if the account no longer exists or was disabled. */
	@Transactional(readOnly = true)
	public UserResponse currentUser(UUID userId) {
		return users.findById(userId)
			.filter(UserAccount::isEnabled)
			.map(UserResponse::from)
			.orElseThrow(() -> ApiException.unauthorized("UNAUTHENTICATED", "Authentication is required."));
	}

	/**
	 * Issues the family's next refresh token. It expires after the role's idle lifetime, but never
	 * after {@code familyExpiresAt} (ADR-0025), and the cookie lives exactly as long as the token.
	 * Both tokens carry {@code tokenVersion}, which callers have checked equals the account's
	 * (ADR-0031).
	 */
	private Started startSession(UserAccount user, UUID familyId, Instant familyExpiresAt, int tokenVersion,
			Instant now, @Nullable Assurance assurance) {
		String raw = OpaqueTokens.generate();
		Instant idleEnd = now.plus(lifetime(user).idle());
		Instant expiresAt = idleEnd.isBefore(familyExpiresAt) ? idleEnd : familyExpiresAt;
		String hash = OpaqueTokens.sha256Hex(raw);
		RefreshToken stored = refreshTokens.save(assurance == null
				? RefreshToken.issue(user, hash, familyId, expiresAt, familyExpiresAt, tokenVersion)
				: RefreshToken.issueAssured(user, hash, familyId, expiresAt, familyExpiresAt, tokenVersion,
						assurance.verifiedAt(), assurance.factorGeneration()));
		AccessTokenIssuer.Issued access = accessTokens.issue(user, tokenVersion, familyId, familyExpiresAt,
				assurance == null ? null : assurance.factorGeneration());
		AuthResponse response = AuthResponse.bearer(access.token(), access.expiresInSeconds(), UserResponse.from(user),
				familyId);
		return new Started(new AuthSession(response, raw, Duration.between(now, expiresAt)), stored);
	}

	/** What an accepted code proved, stored with the session and repeated in its tokens' claims. */
	private record Assurance(Instant verifiedAt, UUID factorGeneration) {
	}

	/** The session lifetime of the user's current role. */
	private SecurityProperties.SessionLifetime lifetime(UserAccount user) {
		return switch (user.getRole()) {
			case CUSTOMER -> sessions.customer();
			case ADMIN -> sessions.admin();
		};
	}

	private record Started(AuthSession session, RefreshToken refreshToken) {
	}

	private Optional<AccountCredentials> findCredentials(String identifier) {
		if (identifier.startsWith("+")) {
			try {
				return users.findCredentialsByPhone(PhoneNumber.of(identifier).value());
			}
			catch (InvalidValueException ex) {
				return Optional.empty();
			}
		}
		if (identifier.contains("@")) {
			return users.findCredentialsByEmailIgnoringCase(identifier);
		}
		return Optional.empty();
	}

	private static @Nullable String normalizeEmail(@Nullable String email) {
		if (email == null || email.isBlank()) {
			return null;
		}
		return email.strip().toLowerCase(Locale.ROOT);
	}

	private static ApiException accountExists() {
		return ApiException.conflict(ACCOUNT_EXISTS, "An account with this phone number or email already exists.");
	}

	private static ApiException invalidCredentials() {
		return ApiException.unauthorized(INVALID_CREDENTIALS, "The phone, email or password is incorrect.");
	}

	private static ApiException invalidRefreshToken() {
		return ApiException.unauthorized(INVALID_REFRESH_TOKEN, SESSION_EXPIRED);
	}

	private static SessionEndedException sessionEnded() {
		return new SessionEndedException();
	}

	/**
	 * The same 401 as every refused refresh, thrown only when the presented credential's own session is
	 * confirmed unusable, so its cookie may be cleared (ADR-0038, section 4).
	 */
	public static final class SessionEndedException extends ApiException {

		private static final long serialVersionUID = 1L;

		private SessionEndedException() {
			super(HttpStatus.UNAUTHORIZED, INVALID_REFRESH_TOKEN, SESSION_EXPIRED);
		}

	}

}
