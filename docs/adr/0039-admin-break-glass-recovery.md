# ADR-0039: Independently authorized administrator break-glass recovery

- Status: Proposed. The owner approved the Option B design direction and the ten policy decisions recorded below on 2026-12-27. Formal ADR acceptance, security review of implementation details, implementation and staging rehearsal remain pending.
- Date: 2026-12-27
- Related: ADR-0024 (trusted operator commands), ADR-0025 (session-family locking), ADR-0031 (account token version), ADR-0037 (administrator TOTP MFA), ADR-0038 (session ownership and revocation)
- Scope: documentation and design decision only. This ADR does not authorize implementation, a production recovery, deployment or release.

The words MUST, MUST NOT and SHOULD are normative.

## Context

ADR-0037 requires password plus TOTP for administrator authentication and privileged operator actions. It provides a second-enrolled-administrator path for an individual administrator's lost factor and a separate containment/recovery path when compromise is suspected. It deliberately provides no web recovery route and no password-only bypass.

If every enabled administrator loses access to their TOTP factor, the normal authorization path is unavailable. The service must fail closed rather than inventing an authenticated administrator or weakening MFA. The current operational documentation identifies an owner-approved all-administrator recovery ceremony as a production launch blocker, but does not yet define a sufficiently precise, independently authorized procedure.

The MFA keyring is separate cryptographic infrastructure. Loss of administrator factors while the keyring remains usable is not the same incident as loss or corruption of the keyring. A recoverable keyring backup and a complete loss of keyring material require different procedures.

## Decision

Adopt the independently authorized recovery direction (Option B): a dedicated, offline recovery command accepts a time-limited, narrowly scoped, single-use authorization signed by two independent approvers. A separate recovery operator executes the command and MUST NOT approve the same operation.

The owner approved the following policy decisions on 2026-12-27:

1. **Two independent approvers.** Every break-glass authorization MUST carry approvals from two distinct individuals whose approval authority and signing credentials are independently controlled. One person MUST NOT satisfy both approval roles.
2. **Separate execution operator.** The person executing recovery MUST be different from both approvers. The operator MUST NOT be able to approve or sign the authorization being executed.
3. **Out-of-band identity verification.** Each affected administrator's identity MUST be verified through a documented process independent of the normal administrator login and MFA path before approval. The verification outcome and responsible verifier MUST be recorded without retaining unnecessary sensitive evidence.
4. **Independent signing keys.** Each approver MUST use a separately controlled signing key. Private approval keys MUST remain outside the production application, its database, deployment configuration and runtime environment. The application/recovery verifier receives only the trusted public-key material it needs.
5. **Ed25519 candidate.** Ed25519 is the selected candidate signature algorithm, subject to security review of the maintained cryptographic library, key protection, canonical message encoding and operational compatibility. This candidate selection is not a claim that cryptographic implementation or review is complete.
6. **24-hour maximum authorization lifetime.** An authorization MUST expire no later than 24 hours after creation. Expired authorizations MUST be rejected; extending or changing an authorization requires fresh approval and signatures.
7. **Exact operation and target scope.** Each authorization MUST identify one environment and deployment identity, one exact recovery operation, and the exact administrator account or explicitly bounded target set. It MUST NOT authorize a general-purpose or reusable recovery capability.
8. **Durable replay prevention.** Each authorization MUST have a unique identifier and MUST be consumed at most once. Consumption MUST be durably recorded and coordinated atomically with the authorized state transition. A restart or retry MUST NOT make a consumed authorization reusable.
9. **Separate keyring recovery.** Administrator-factor recovery, restoration of a backed-up MFA keyring, and reinitialization after complete keyring loss are distinct operation classes with separate authorization and verification requirements. A factor-recovery authorization MUST NOT implicitly authorize keyring recovery.
10. **Independent audit evidence.** Recovery attempts and outcomes MUST be recorded durably, with protected evidence retained independently of the primary application database. Audit evidence MUST identify the incident, authorization, approvers, operator, targets and outcome without recording secrets or private signing material.

No recommendation in the policy proposal was rejected. These owner-approved policy decisions establish the design direction; they do not constitute formal acceptance of this ADR or authorize implementation.

The mechanism MUST NOT create an authenticated administrator session, issue access or refresh credentials, or provide a standing bypass around MFA. Recovery restores the ability to enroll and authenticate administrators through the ordinary MFA controls; it does not turn the recovery operator or approvers into an authenticated administrator.

### 1. Authorization

A recovery authorization MUST be cryptographically verifiable and bound to at least:

- A unique authorization identifier and incident identifier.
- The intended environment and deployment identity.
- The exact permitted recovery operation.
- The exact target administrator account or explicitly bounded target set.
- Its creation time and expiry time, with expiry no later than 24 hours after creation.
- Two approvals from distinct individuals using independently controlled signing keys.

The authorization MUST use the Ed25519 candidate algorithm unless security review identifies a concrete incompatibility or vulnerability and a separately approved replacement is recorded. The complete authorization payload MUST be encoded canonically and both signatures MUST cover the same complete payload; signatures over partial or differently interpreted fields are insufficient.

Approval material MUST be produced independently of the application login path. The operator executing recovery MUST be distinct from both approvers. The authorization MUST be rejected if expired, malformed, incorrectly scoped, signed by an untrusted or revoked key, missing either independent approval, or already consumed.

The implementation MUST persist replay prevention durably and atomically with the authorized state transition. A process restart or retry MUST NOT make a consumed authorization reusable. If the replay-protection store or its integrity cannot be verified, recovery MUST fail closed.

The precise canonical serialization, envelope schema, key-generation and custody procedures, public-key distribution, rotation/revocation mechanics, and replay-store implementation remain subject to security review before implementation.

### 2. Recovery execution

Recovery MUST run through a dedicated non-web command while the API is stopped or otherwise placed in a verified maintenance state. It MUST verify the environment/database identity before mutation and MUST refuse ambiguous or mismatched targets.

Before an authorization is issued, the incident process MUST independently verify the identity of every target administrator through the approved out-of-band process. Both approvers MUST review the incident and the exact operation/target scope before signing.

A successful recovery MUST:

- Verify both signatures, signer independence, signer trust/revocation status, authorization lifetime, exact scope and environment identity.
- Consume the authorization identifier exactly once, with durable replay prevention.
- Record the incident reason, authorization identity, approvers, operator, targets and outcome without recording secrets or approval private keys.
- Invalidate affected administrator sessions and outstanding authentication challenges.
- Retire or reset only the factors explicitly covered by the authorization.
- Require fresh factor enrollment and a fresh proof before an affected administrator can authenticate.
- Leave ordinary customer authentication and unrelated administrator accounts unchanged.
- Produce a clear, auditable success or failure result, with evidence retained independently of the primary database.

Recovery MUST NOT silently reactivate an account disabled for suspected compromise. Suspected-compromise containment and password replacement continue to follow ADR-0037's separate process; an all-admin recovery authorization is not a shortcut around that process.

### 3. Recovery operation classes and incident scenarios

The following operation classes MUST remain distinct:

- **ADMIN_FACTOR_RECOVERY:** retire or reset only the administrator factors explicitly authorized after identity verification. This operation does not change or recreate the MFA keyring.
- **MFA_KEYRING_RESTORE:** restore a verified, independently protected backup of the existing keyring. This is key-management recovery, not factor reset.
- **MFA_KEYRING_REINITIALIZE:** establish a new protected keyring after all usable keyring material and backups are lost. This is a distinct high-impact operation and MUST NOT be inferred from authorization for either of the other operations.

**A. Every administrator factor is unavailable; keyring is intact.** Stop the API, declare and record the incident, verify administrator identities through the approved out-of-band process, obtain two independent approvals, and issue a 24-hour-or-shorter authorization scoped to ADMIN_FACTOR_RECOVERY and the exact target accounts. The separate operator executes the offline recovery. Invalidate relevant sessions/challenges, retire the authorized factors, and require fresh enrollment. Verify that at least two intended administrators can independently complete ordinary sign-in with fresh factors before considering the incident resolved.

**B. Keyring is unavailable or corrupt; an independently protected backup exists.** Treat this as key-management recovery, not factor reset. Stop the API and operator processes, verify backup provenance and integrity, obtain authorization specifically scoped to MFA_KEYRING_RESTORE, restore the keyring with restrictive ownership and permissions, then perform readiness checks and controlled authentication verification. The keyring backup MUST be protected separately from the database backup. The restore procedure MUST be rehearsed before launch.

**C. Keyring and all usable backups are lost.** Treat this as cryptographic material loss. Do not claim that previously encrypted factors can be recovered. Obtain a separate authorization specifically scoped to MFA_KEYRING_REINITIALIZE. Retire unreadable factors, invalidate affected sessions/challenges, establish a new protected keyring, and require fresh enrollment. Preserve the database and historical audit evidence; do not rewrite history or silently manufacture successful verification of old factors.

**D. A particular administrator is suspected compromised.** Continue to use ADR-0037's compromise containment and recovery process. The all-admin break-glass mechanism MUST NOT be used to restore that account without the required password replacement, factor replacement and independent authorization.

### 4. Security invariants

1. No recovery operation creates an authenticated administrator session or issues user credentials.
2. No factor is silently disabled, replaced or re-enrolled outside an authorized and audited operation.
3. Authorization is independent of normal administrator login and TOTP availability.
4. Two distinct approvers MUST authorize; a separate operator MUST execute. No person may approve and execute the same recovery.
5. Each approver uses an independently controlled signing key; approval identity and target identity are verified out of band.
6. Approvals are scoped to the exact environment, deployment, operation and targets, and expire within 24 hours.
7. An authorization is single-use, with durable replay prevention.
8. Administrator-factor recovery, keyring restoration and keyring reinitialization are distinct operations and cannot implicitly authorize one another.
9. Affected sessions and outstanding challenges are invalidated before recovered access is accepted.
10. Suspected compromise is not treated as ordinary factor loss.
11. Partial failure cannot leave an unintended active factor, session or reusable authorization.
12. Recovery actions and outcomes are durably auditable, with independent evidence retention and without logging secrets or private signing material.
13. Ordinary customer and administrator operations remain unchanged outside the explicitly authorized targets.
14. If authorization, signer independence, environment identity, key material, replay protection or audit persistence cannot be verified, recovery fails closed.

### 5. Audit evidence

The implementation SHOULD record distinct events for request, approval, refusal, start, completion, failure, factor retirement and enrollment-required outcomes. Suggested event names are:

- admin.recovery_requested
- admin.recovery_authorized
- admin.recovery_refused
- admin.recovery_started
- admin.recovery_completed
- admin.recovery_failed
- admin.recovery_factor_retired
- admin.recovery_enrollment_required

These names are proposals, not existing events or an assertion that the implementation already emits them. Audit records SHOULD reference the authorization ID and incident record, identify each approver and the executing operator, record the exact authorized operation and target scope, and be retained independently of the primary database according to an approved retention and access policy. Evidence MUST be integrity-protected and MUST NOT contain secrets or private signing material.

## Consequences

- All-administrator factor loss has a defined policy direction without introducing a web bypass or password-only administrator session.
- Approval requires two independently controlled approvers, a distinct execution operator and out-of-band identity verification.
- Signed authorizations are narrowly scoped, use Ed25519 as the candidate algorithm, expire within 24 hours and are protected against replay.
- Administrator-factor recovery and both forms of keyring recovery are distinct operation classes.
- Recovery depends on secure signing-key custody, reliable environment identification, durable replay prevention and independent audit evidence.
- The exact cryptographic envelope, key lifecycle procedures, replay-store implementation and evidence-retention controls still require security review.
- A tested recovery procedure remains a mandatory production launch gate. This ADR alone does not close that gate.
- Owner approval of the policy direction is not formal ADR acceptance or implementation authorization.

## Alternatives considered

- **Manual owner-approved ceremony without machine-verifiable authorization.** Simpler to document, but difficult to enforce consistently, bind to exact targets, prevent replay and audit reliably. Not selected as the primary design.
- **Independently signed, scoped authorization plus a separate offline operator.** Selected design direction because authorization can be verified independently of the unavailable MFA path and execution remains separated from approval.
- **Direct database or filesystem intervention as the standard procedure.** Rejected. Ad hoc mutation bypasses application invariants and creates weakly reproducible evidence. Emergency forensic intervention may still be necessary under incident command, but it is not the approved recovery workflow and must not be represented as a normal recovery command.

## Open decisions before implementation

The owner-approved policy decisions above are settled as the design direction. The following implementation and operational details remain open and MUST be reviewed before implementation:

1. The exact canonical serialization and signed authorization envelope schema, including versioning and strict parser behavior.
2. Security review and compatibility validation of Ed25519 and the selected maintained cryptographic library.
3. Signing-key generation, hardware/software protection, custody, public-key distribution, rotation, revocation and compromise response.
4. The detailed out-of-band identity-verification procedure, approved verification channels and minimum evidence required for each target administrator.
5. Durable replay-record storage, atomicity with state transitions, backup/restore behavior and recovery if that store is unavailable.
6. Audit evidence location, retention period, integrity protection, access controls and incident-evidence export.
7. Exact handling of disabled accounts, compromised approvers, partial execution, interrupted recovery and idempotent operational diagnostics.
8. Keyring backup custody, integrity verification, restore procedure and the distinct complete-keyring-loss procedure.
9. The precise authorization and verification ceremony for MFA_KEYRING_RESTORE and MFA_KEYRING_REINITIALIZE, including any additional security review required by their impact.

## Verification and release requirements

Before production launch, implementation and operational evidence MUST demonstrate:

- All-admin factor-loss recovery with two valid independent approvals and a separate operator.
- Refusal with a missing, duplicate or same-person approval, or an operator who is also an approver.
- Successful out-of-band identity verification and refusal when identity cannot be established.
- Refusal for invalid, expired, revoked, malformed, wrong-environment, wrong-deployment, wrong-operation, wrong-target and replayed authorizations.
- Enforcement of the maximum 24-hour authorization lifetime.
- Ed25519 verification using the reviewed implementation and canonical signed payload.
- No session or credential issuance during recovery.
- Session and challenge invalidation, factor retirement and mandatory fresh enrollment.
- Safe behavior under interruption, retry, transaction failure, replay-store failure and audit-store failure.
- No effect on unrelated administrators or customers.
- Separate authorization and rehearsal for keyring backup restore and readiness verification.
- Explicit handling of complete keyring and backup loss without pretending old factors remain decryptable.
- Separate suspected-compromise containment and recovery.
- Inspection of durable, independently retained audit evidence.
- A full rehearsal on a production-like staging environment, followed by documented owner acceptance.

Until these gates are complete, production remains on HOLD. The design and policy direction recorded here is not formal ADR acceptance, implementation authorization, deployment authorization or release approval.
