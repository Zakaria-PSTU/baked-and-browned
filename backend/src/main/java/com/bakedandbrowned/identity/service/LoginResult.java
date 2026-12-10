package com.bakedandbrowned.identity.service;

/**
 * What a correct password gets: a session (customers) or, for an administrator, a challenge that
 * only a one-time code turns into one (ADR-0037, D4).
 */
public sealed interface LoginResult permits AuthSession, MfaChallenge {

}
