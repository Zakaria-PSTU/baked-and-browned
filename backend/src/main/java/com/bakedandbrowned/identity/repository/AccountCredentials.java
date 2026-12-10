package com.bakedandbrowned.identity.repository;

import java.util.UUID;

/**
 * An account's id, password hash and token version, read in one statement without loading the
 * entity, so that the account can be locked and then read afresh (ADR-0037, D6). The version is the
 * one the password was verified under: a proof is valid only while the account still has it.
 * Nothing here is authoritative once a lock is taken.
 */
public record AccountCredentials(UUID id, String passwordHash, int tokenVersion) {

	/** Never the hash. */
	@Override
	public String toString() {
		return "AccountCredentials[id=" + id + "]";
	}

}
