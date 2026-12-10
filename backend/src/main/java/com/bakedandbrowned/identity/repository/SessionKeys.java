package com.bakedandbrowned.identity.repository;

import java.util.UUID;

/** Whose session a refresh token belongs to and which one: what has to be locked to act on it. */
public record SessionKeys(UUID userId, UUID familyId) {
}
