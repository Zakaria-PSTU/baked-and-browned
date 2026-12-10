package com.bakedandbrowned.identity.entity;

import java.time.Instant;
import java.util.UUID;

import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import org.jspecify.annotations.Nullable;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;

/**
 * One opaque refresh token in a rotation family. Only the SHA-256 hex hash is stored. A token is
 * usable while it is unused, unrevoked and unexpired; rotating it records {@code used_at} and
 * {@code replaced_by_id}. Presenting a used token again is reuse: the whole family is revoked.
 */
@Entity
@Table(name = "refresh_tokens")
public class RefreshToken {

	@Id
	@GeneratedValue(strategy = GenerationType.UUID)
	private UUID id;

	@ManyToOne(fetch = FetchType.LAZY, optional = false)
	@JoinColumn(name = "user_id", nullable = false, updatable = false)
	private UserAccount user;

	@JdbcTypeCode(SqlTypes.CHAR)
	@Column(name = "token_hash", nullable = false, length = 64, updatable = false)
	private String tokenHash;

	@Column(name = "family_id", nullable = false, updatable = false)
	private UUID familyId;

	@Column(name = "expires_at", nullable = false, updatable = false)
	private Instant expiresAt;

	/** The family's absolute end (ADR-0025): set at login, copied to every successor. */
	@Column(name = "family_expires_at", nullable = false, updatable = false)
	private Instant familyExpiresAt;

	@Column(name = "revoked_at")
	private @Nullable Instant revokedAt;

	@Enumerated(EnumType.STRING)
	@Column(name = "revoke_reason", length = 40)
	private @Nullable RevokeReason revokeReason;

	@Column(name = "used_at")
	private @Nullable Instant usedAt;

	@Column(name = "replaced_by_id")
	private @Nullable UUID replacedById;

	@Column(name = "created_at", nullable = false, insertable = false, updatable = false)
	private Instant createdAt;

	/**
	 * The account's token version when the family was signed in (ADR-0031), copied unchanged to
	 * every successor. A refresh is refused once the account's version has moved on.
	 */
	@Column(name = "token_version", nullable = false, updatable = false)
	private int tokenVersion;

	/**
	 * When this family's one-time code was accepted (ADR-0037, D4): set only for the session an
	 * accepted MFA proof opened, copied unchanged to every successor and never set later. Both
	 * assurance columns are null for a customer's and for any password-only family.
	 */
	@Column(name = "mfa_verified_at", updatable = false)
	private @Nullable Instant mfaVerifiedAt;

	/** The factor generation whose code was accepted; null exactly when {@code mfaVerifiedAt} is. */
	@Column(name = "mfa_factor_generation", updatable = false)
	private @Nullable UUID mfaFactorGeneration;

	protected RefreshToken() {
	}

	private RefreshToken(UserAccount user, String tokenHash, UUID familyId, Instant expiresAt,
			Instant familyExpiresAt, int tokenVersion, @Nullable Instant mfaVerifiedAt,
			@Nullable UUID mfaFactorGeneration) {
		if (expiresAt.isAfter(familyExpiresAt)) {
			throw new IllegalArgumentException("a refresh token must not outlive its family");
		}
		if (tokenVersion < 0) {
			throw new IllegalArgumentException("a token version is never negative");
		}
		this.user = user;
		this.tokenHash = tokenHash;
		this.familyId = familyId;
		this.expiresAt = expiresAt;
		this.familyExpiresAt = familyExpiresAt;
		if ((mfaVerifiedAt == null) != (mfaFactorGeneration == null)) {
			throw new IllegalArgumentException("MFA assurance is both a time and a factor generation, or neither");
		}
		this.tokenVersion = tokenVersion;
		this.mfaVerifiedAt = mfaVerifiedAt;
		this.mfaFactorGeneration = mfaFactorGeneration;
	}

	/**
	 * A token without MFA assurance: a customer's, or any password-only family.
	 *
	 * @param tokenVersion the family's version: the account's at sign-in, then the presented token's
	 */
	public static RefreshToken issue(UserAccount user, String tokenHash, UUID familyId, Instant expiresAt,
			Instant familyExpiresAt, int tokenVersion) {
		return new RefreshToken(user, tokenHash, familyId, expiresAt, familyExpiresAt, tokenVersion, null, null);
	}

	/**
	 * A token of a family that an accepted one-time code opened, or a successor of one: the
	 * assurance of the presented token, copied unchanged. A refresh never adds assurance.
	 */
	public static RefreshToken issueAssured(UserAccount user, String tokenHash, UUID familyId, Instant expiresAt,
			Instant familyExpiresAt, int tokenVersion, Instant mfaVerifiedAt, UUID mfaFactorGeneration) {
		return new RefreshToken(user, tokenHash, familyId, expiresAt, familyExpiresAt, tokenVersion, mfaVerifiedAt,
				mfaFactorGeneration);
	}

	public @Nullable Instant getMfaVerifiedAt() {
		return mfaVerifiedAt;
	}

	public @Nullable UUID getMfaFactorGeneration() {
		return mfaFactorGeneration;
	}

	public int getTokenVersion() {
		return tokenVersion;
	}

	public boolean isRevoked() {
		return revokedAt != null;
	}

	public boolean isUsed() {
		return usedAt != null;
	}

	public boolean isExpiredAt(Instant now) {
		return !now.isBefore(expiresAt);
	}

	/** Rotation: this token is spent and replaced by {@code successor}. */
	public void markReplaced(Instant now, UUID successor) {
		this.usedAt = now;
		this.replacedById = successor;
	}

	public UUID getId() {
		return id;
	}

	public UserAccount getUser() {
		return user;
	}

	public UUID getFamilyId() {
		return familyId;
	}

	public Instant getExpiresAt() {
		return expiresAt;
	}

	public Instant getFamilyExpiresAt() {
		return familyExpiresAt;
	}

	public @Nullable Instant getRevokedAt() {
		return revokedAt;
	}

	public @Nullable RevokeReason getRevokeReason() {
		return revokeReason;
	}

	public @Nullable Instant getUsedAt() {
		return usedAt;
	}

	public @Nullable UUID getReplacedById() {
		return replacedById;
	}

	@Override
	public String toString() {
		return "RefreshToken[id=" + id + ", familyId=" + familyId + "]";
	}

}
