package com.bakedandbrowned.identity.mfa;

import java.util.Optional;
import java.util.UUID;

import org.springframework.stereotype.Component;

/**
 * What the session code needs to know about an administrator's factor (ADR-0037, D5): whether the
 * generation a session was opened with is still the active one. Read-only; the caller holds the
 * account's lock, so no factor changes underneath it.
 */
@Component
public class AdminMfaAssurance {

	private final AdminTotpStore store;

	AdminMfaAssurance(AdminTotpStore store) {
		this.store = store;
	}

	/** The generation of the account's active factor, or empty if it has none (or only a pending one). */
	public Optional<UUID> activeFactorGeneration(UUID userId) {
		return store.activeGeneration(userId);
	}

}
