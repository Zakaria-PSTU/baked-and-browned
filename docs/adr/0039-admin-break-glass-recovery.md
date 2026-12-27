# ADR-0039: Independently authorized administrator break-glass recovery

- Status: Proposed. The owner approved the Option B design direction, the ten initial policy decisions, and five additional security refinements recorded below on 2026-12-27. Formal ADR acceptance, security review of implementation details, implementation and staging rehearsal remain pending.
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
8. **Independent replay ledger.** Each authorization MUST have a unique identifier and MUST be consumed at most once. Consumption MUST be recorded in a durable replay ledger outside PostgreSQL and outside the application database's backup/restore rollback domain. A database restore MUST NOT make a consumed authorization reusable. If the ledger is unavailable, inconsistent or of uncertain integrity, recovery MUST fail closed. Restoring or reinitializing the ledger requires a separate, independently verified recovery procedure.
9. **Separate keyring recovery.** Administrator-factor recovery, restoration of a backed-up MFA keyring, and reinitialization after complete keyring loss are distinct operation classes with separate authorization and verification requirements. A factor-recovery authorization MUST NOT implicitly authorize keyring recovery.
10. **Independent audit evidence.** Recovery attempts and outcomes MUST be recorded durably, with protected evidence retained independently of the primary application database. Audit evidence MUST identify the incident, authorization, approvers, operator, targets and outcome without recording secrets or private signing material.

No recommendation in the initial policy proposal was rejected. The owner additionally approved five security refinements: an independent replay ledger outside PostgreSQL; a fail-closed staged recovery/audit protocol; signed authorization bound to immutable deployment identity; preservation of ADR-0037 session invalidation and MFA guarantees; and exclusive maintenance execution with process fencing. These owner-approved decisions establish the design direction; they do not constitute formal acceptance of this ADR or authorize implementation.

The mechanism MUST NOT create an authenticated administrator session, issue access or refresh credentials, or provide a standing bypass around MFA. Recovery restores the ability to enroll and authenticate administrators through the ordinary MFA controls; it does not turn the recovery operator or approvers into an authenticated administrator.

### 1. Authorization

A recovery authorization MUST be cryptographically verifiable and bound to at least:

- A unique authorization identifier and incident identifier.
- The immutable deployment identity tuple: deployment UUID, environment identifier, and independently verified database identity.
- The exact permitted recovery operation.
- The exact target administrator account or explicitly bounded target set.
- Its creation time and expiry time, with expiry no later than 24 hours after creation.
- Two approvals from distinct individuals using independently controlled signing keys.

The authorization MUST use the Ed25519 candidate algorithm unless security review identifies a concrete incompatibility or vulnerability and a separately approved replacement is recorded. The complete authorization payload MUST be encoded canonically and both signatures MUST cover the same complete payload; signatures over partial or differently interpreted fields are insufficient.

Approval material MUST be produced independently of the application login path. The operator executing recovery MUST be distinct from both approvers. The authorization MUST be rejected if expired, malformed, incorrectly scoped, signed by an untrusted or revoked key, missing either independent approval, or already consumed.

The implementation MUST use a durable replay ledger independent of PostgreSQL and outside the application's database backup/restore rollback domain. The offline command MUST claim the unique authorization ID in that ledger before any recovery mutation. The claim MUST be durable and single-use; process restart, retry or restoration of an older PostgreSQL backup MUST NOT make a consumed authorization reusable. The ledger MUST fail closed when unavailable or when integrity cannot be established. Ledger restoration or reinitialization MUST use a separate, independently verified recovery procedure.

Recovery MUST follow a fail-closed staged protocol with explicit durable states, at minimum PREPARED, CLAIMED, EXECUTING and a verified terminal state of COMPLETED or FAILED. The authorization claim MUST precede mutation. Each transition MUST produce protected audit evidence. If the independent audit destination is unavailable or cannot be verified, a new recovery MUST NOT begin. If an audit destination fails after execution has begun, the command MUST preserve protected local evidence, mark the operation incomplete and require independent reconciliation; it MUST NOT report success without verified completion evidence. Interruption handling MUST distinguish mutations already completed from those not yet performed and MUST NOT repeat a completed mutation on retry.

The signed authorization MUST bind to an immutable deployment identity tuple comprising a deployment UUID, environment identifier and database identity. The offline command MUST independently obtain and verify that tuple from trusted deployment/runtime sources before mutation. A mismatch, ambiguity or inability to verify any tuple member MUST cause refusal. A shared database name, environment label or configuration value alone is insufficient deployment identity.

The offline command MUST execute under exclusive maintenance fencing. The API MUST be stopped and its stopped state verified; an exclusive host-level recovery lock MUST be acquired; and concurrent provisioning, MFA rotation, keyring operations and other recovery commands MUST be prevented or detected. The command MUST verify no competing recovery operation is active and hold the fence through a verified terminal state or a controlled handoff to independent reconciliation. Failure to acquire or maintain the fence MUST cause refusal or safe suspension without mutation.

The precise canonical serialization, envelope schema, key-generation and custody procedures, public-key distribution, rotation/revocation mechanics, and replay-store implementation remain subject to security review before implementation.

### 2. Recovery execution

Recovery MUST run through a dedicated non-web command under the approved exclusive maintenance fence: stop the API and verify it is stopped, acquire a host-level exclusive recovery lock, and prevent or detect concurrent provisioning, MFA rotation, keyring operations and other recovery commands. The command MUST verify the immutable deployment identity tuple (deployment UUID, environment identifier and database identity) independently before mutation and MUST refuse any mismatch or ambiguity. The fence MUST remain held until a verified terminal state or a controlled handoff to independent reconciliation.

Before an authorization is issued, the incident process MUST independently verify the identity of every target administrator through the approved out-of-band process. Both approvers MUST review the incident and the exact operation/target scope before signing.

A successful recovery MUST:

- Verify both signatures, signer independence, signer trust/revocation status, authorization lifetime, exact scope and environment identity.
- Claim the authorization identifier exactly once in the independent replay ledger before mutation.
- Advance the affected account security generation and preserve ADR-0037's token-version, factor-generation, session-family and DB-backed assurance protections.
- Invalidate affected administrator sessions and outstanding authentication challenges; revoke affected refresh-token families. No pre-recovery session may be restored or accepted.
- Retire or reset only the factor generation explicitly covered by the authorization.
- Record the incident reason, authorization identity, approvers, operator, targets and outcome without recording secrets or approval private keys.
- Require fresh factor enrollment and a fresh proof before an affected administrator can authenticate.
- Leave ordinary customer authentication and unrelated administrator accounts unchanged.
- Follow the staged PREPARED, CLAIMED, EXECUTING and COMPLETED/FAILED protocol, with protected evidence for every transition and independent audit retention.
- Produce a success result only after verified completion evidence exists; on post-start audit failure, preserve local protected evidence and require independent reconciliation rather than claiming success.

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
9. ADR-0037 account security-generation, token-version, factor-generation, session-family and DB-backed assurance protections are preserved; affected sessions, refresh-token families and outstanding challenges are invalidated before recovered access is accepted.
10. Suspected compromise is not treated as ordinary factor loss.
11. Partial failure cannot leave an unintended active factor, session or reusable authorization.
12. Recovery actions and outcomes are durably auditable, with independent evidence retention and without logging secrets or private signing material.
13. Ordinary customer and administrator operations remain unchanged outside the explicitly authorized targets.
14. If authorization, signer independence, immutable deployment identity, key material, independent replay ledger, audit protocol or exclusive process fence cannot be verified, recovery fails closed.
15. Recovery MUST preserve ADR-0037's account security-generation advancement, token-version, factor-generation, session-family revocation, MFA challenge invalidation and lock-order/transaction-safety guarantees.
16. The recovery process MUST hold exclusive maintenance fencing through verified completion or controlled reconciliation; concurrent state mutation MUST NOT be allowed.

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
- Recovery depends on secure signing-key custody, immutable deployment identity verification, an independent replay ledger, staged fail-closed audit evidence and exclusive process fencing.
- The exact cryptographic envelope, key lifecycle procedures, independent replay-ledger implementation and recovery, staged audit protocol, deployment-identity trust source, process-fencing mechanism and evidence-retention controls still require security review.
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
5. The independent replay ledger's technology, trust boundary, durable claim semantics, integrity verification, access controls, operational availability and separate restore/reinitialization procedure. It MUST remain outside PostgreSQL and the application's database restore rollback domain.
6. The staged recovery state machine, durable transition semantics, idempotent interruption handling, audit-destination failure protocol and independent reconciliation procedure.
7. The trusted sources and verification method for the immutable deployment UUID, environment identifier and database identity tuple.
8. The host-level lock/fencing implementation and how it prevents or detects concurrent provisioning, MFA rotation, keyring work and other recovery processes.
9. Audit evidence location, retention period, integrity protection, access controls, local protected evidence handling during destination failure and incident-evidence export.
10. Exact handling of disabled accounts, compromised approvers, partial execution, interrupted recovery and idempotent operational diagnostics.
11. Keyring backup custody, integrity verification, restore procedure and the distinct complete-keyring-loss procedure.
12. The precise authorization and verification ceremony for MFA_KEYRING_RESTORE and MFA_KEYRING_REINITIALIZE, including any additional security review required by their impact.

## Verification and release requirements

Before production launch, implementation and operational evidence MUST demonstrate:

- All-admin factor-loss recovery with two valid independent approvals and a separate operator.
- Refusal with a missing, duplicate or same-person approval, or an operator who is also an approver.
- Successful out-of-band identity verification and refusal when identity cannot be established.
- Refusal for invalid, expired, revoked, malformed, wrong-environment, wrong-deployment-UUID, wrong-database-identity, wrong-operation, wrong-target and replayed authorizations.
- Proof that restoring an older PostgreSQL backup cannot make a consumed authorization reusable, and that unavailable, corrupted or uncertain replay-ledger state fails closed.
- Verification that the authorization claim precedes mutation and staged transitions remain durable and single-use across restart/interruption.
- Audit-destination failure before execution prevents start; failure after start preserves protected local evidence, prevents false success and requires independent reconciliation.
- Verification that the exclusive maintenance lock prevents or detects concurrent provisioning, MFA rotation, keyring operations and recovery commands.
- Enforcement of the maximum 24-hour authorization lifetime.
- Ed25519 verification using the reviewed implementation and canonical signed payload.
- No session or credential issuance during recovery.
- ADR-0037 account security-generation advancement, token-version/factor-generation consistency, session-family revocation, challenge invalidation, required lock ordering and transaction safety; factor retirement and mandatory fresh enrollment.
- Safe behavior under interruption, retry, transaction failure, replay-store failure and audit-store failure.
- No effect on unrelated administrators or customers.
- Separate authorization and rehearsal for keyring backup restore and readiness verification.
- Explicit handling of complete keyring and backup loss without pretending old factors remain decryptable.
- Separate suspected-compromise containment and recovery.
- Inspection of durable, independently retained audit evidence.
- A full rehearsal on a production-like staging environment, followed by documented owner acceptance.

Until these gates are complete, production remains on HOLD. The design and policy direction recorded here is not formal ADR acceptance, implementation authorization, deployment authorization or release approval.
