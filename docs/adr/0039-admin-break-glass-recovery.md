# ADR-0039: Independently authorized administrator break-glass recovery

- Status: Proposed. The owner approved the Option B design direction on 2026-12-27. Detailed policy, formal ADR acceptance, implementation and staging rehearsal remain pending.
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

The mechanism MUST NOT create an authenticated administrator session, issue access or refresh credentials, or provide a standing bypass around MFA. Recovery restores the ability to enroll and authenticate administrators through the ordinary MFA controls; it does not turn the recovery operator or approvers into an authenticated administrator.

### 1. Authorization

A recovery authorization MUST be cryptographically verifiable and bound to at least:

- The intended environment and deployment identity.
- The exact permitted recovery operation.
- The target administrator account or explicitly bounded target set.
- A unique authorization identifier.
- Its creation and expiry times.
- Two approvals from distinct, independently controlled approvers.

The authorization MUST be time-limited, single-use and rejected if expired, malformed, incorrectly scoped, signed by an untrusted or revoked key, or already consumed. Approval material MUST be produced independently of the application login path. The operator executing recovery MUST be distinct from both approvers.

The implementation MUST persist replay prevention durably and atomically with the authorized state transition. A process restart or retry MUST NOT make a consumed authorization reusable. The exact signature envelope, cryptographic algorithm, key custody, approver roles, validity period and evidence-retention policy remain open decisions for security review; no particular format or algorithm is selected by this ADR.

### 2. Recovery execution

Recovery MUST run through a dedicated non-web command while the API is stopped or otherwise placed in a verified maintenance state. It MUST verify the environment/database identity before mutation and MUST refuse ambiguous or mismatched targets.

A successful recovery MUST:

- Verify the authorization and consume its unique identifier exactly once.
- Record the incident reason, authorization identity, approvers, operator, targets and outcome without recording secrets or approval private keys.
- Invalidate affected administrator sessions and outstanding authentication challenges.
- Retire or reset only the factors explicitly covered by the authorization.
- Require fresh factor enrollment and a fresh proof before an affected administrator can authenticate.
- Leave ordinary customer authentication and unrelated administrator accounts unchanged.
- Produce a clear, auditable success or failure result.

Recovery MUST NOT silently reactivate an account disabled for suspected compromise. Suspected-compromise containment and password replacement continue to follow ADR-0037's separate process; an all-admin recovery authorization is not a shortcut around that process.

### 3. Incident classes

**A. Every administrator factor is unavailable; keyring is intact.** Stop the API, declare and record the incident, verify administrator identities through an approved out-of-band process, obtain the required independent approvals, then execute the scoped offline recovery. Invalidate relevant sessions/challenges, retire the authorized factors, and require fresh enrollment. Verify that at least two intended administrators can independently complete ordinary sign-in with fresh factors before considering the incident resolved.

**B. Keyring is unavailable or corrupt; an independently protected backup exists.** Treat this as key-management recovery, not factor reset. Stop the API and operator processes, verify backup provenance and integrity, restore the keyring with restrictive ownership and permissions, then perform readiness checks and controlled authentication verification. The keyring backup MUST be protected separately from the database backup. The restore procedure MUST be rehearsed before launch.

**C. Keyring and all usable backups are lost.** Treat this as cryptographic material loss. Do not claim that previously encrypted factors can be recovered. Under a separately approved and audited recovery authorization, retire unreadable factors, invalidate affected sessions/challenges, establish a new protected keyring, and require fresh enrollment. Preserve the database and historical audit evidence; do not rewrite history or silently manufacture successful verification of old factors.

**D. A particular administrator is suspected compromised.** Continue to use ADR-0037's compromise containment and recovery process. The all-admin break-glass mechanism MUST NOT be used to restore that account without the required password replacement, factor replacement and independent authorization.

### 4. Security invariants

1. No recovery operation creates an authenticated administrator session or issues user credentials.
2. No factor is silently disabled, replaced or re-enrolled outside an authorized and audited operation.
3. Authorization is independent of normal administrator login and TOTP availability.
4. No single person can both authorize and execute the same recovery.
5. Approvals are independent, scoped, time-limited and bound to the exact environment, operation and targets.
6. An authorization is single-use, with durable replay prevention.
7. Affected sessions and outstanding challenges are invalidated before recovered access is accepted.
8. Suspected compromise is not treated as ordinary factor loss.
9. Partial failure cannot leave an unintended active factor, session or reusable authorization.
10. Recovery actions and outcomes are durably auditable, without logging secrets or private signing material.
11. Ordinary customer and administrator operations remain unchanged outside the explicitly authorized targets.
12. If authorization, environment identity, key material or audit persistence cannot be verified, recovery fails closed.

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

These names are proposals, not existing events or an assertion that the implementation already emits them. Audit records SHOULD reference the authorization ID and incident record, identify each approver and the executing operator, and be retained independently according to an approved policy.

## Consequences

- All-administrator factor loss has a defined design direction without introducing a web bypass or password-only administrator session.
- Recovery depends on independent approver identity, signing-key custody, operator separation, durable replay protection and reliable audit storage.
- Keyring backup/restore and complete keyring loss remain separate operational scenarios.
- A tested recovery procedure remains a mandatory production launch gate. This ADR alone does not close that gate.
- Detailed authorization policy and implementation require separate review and approval.

## Alternatives considered

- **Manual owner-approved ceremony without machine-verifiable authorization.** Simpler to document, but difficult to enforce consistently, bind to exact targets, prevent replay and audit reliably. Not selected as the primary design.
- **Independently signed, scoped authorization plus a separate offline operator.** Selected design direction because authorization can be verified independently of the unavailable MFA path and execution remains separated from approval.
- **Direct database or filesystem intervention as the standard procedure.** Rejected. Ad hoc mutation bypasses application invariants and creates weakly reproducible evidence. Emergency forensic intervention may still be necessary under incident command, but it is not the approved recovery workflow and must not be represented as a normal recovery command.

## Open decisions before implementation

The owner and security reviewer MUST decide and document:

1. Who may serve as the two approvers, how their independence is established, and whether any role separation beyond the operator is required.
2. The out-of-band identity-verification ceremony and evidence required for each target administrator.
3. Signing-key generation, custody, storage, rotation, revocation and compromise response.
4. The signature algorithm, canonical serialization and authorization envelope format.
5. Authorization validity period and permitted operation/target granularity.
6. Durable replay-record storage, atomicity, backup/restore behavior and recovery if that store is unavailable.
7. Audit evidence location, retention, integrity protection and access.
8. Exact handling of disabled accounts, compromised approvers, partial execution and interrupted recovery.
9. Keyring backup custody, integrity verification and the distinct complete-keyring-loss procedure.

## Verification and release requirements

Before production launch, implementation and operational evidence MUST demonstrate:

- All-admin factor-loss recovery with two valid independent approvals.
- Refusal with a missing, duplicate or same-person approval.
- Refusal for invalid, expired, revoked, malformed, wrong-environment, wrong-target and replayed authorizations.
- Operator/approver separation.
- No session or credential issuance during recovery.
- Session and challenge invalidation, factor retirement and mandatory fresh enrollment.
- Safe behavior under interruption, retry, transaction failure and audit-store failure.
- No effect on unrelated administrators or customers.
- Keyring backup restore and readiness verification.
- Explicit handling of complete keyring and backup loss without pretending old factors remain decryptable.
- Separate suspected-compromise containment and recovery.
- Inspection of durable audit evidence.
- A full rehearsal on a production-like staging environment, followed by documented owner acceptance.

Until these gates are complete, production remains on HOLD. The design approval recorded here is not implementation authorization, deployment authorization or release approval.
