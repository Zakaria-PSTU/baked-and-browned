# Operations — Baked & Browned

Procedures for running a deployment. Command syntax for the operator modes is in the [README](../README.md#provisioning-admins); this page says in what order to use them and what to keep. **None of these has been rehearsed on a production-like host.** Production is on hold.

## 1. Two administrators

Two different people, each with their own account and authenticator. A refund's requester cannot approve it. If the only administrator loses their factor, no executable or rehearsed recovery procedure is currently available; all-admin recovery remains governed by the Proposed ADR-0039 policy direction and is a production launch blocker.

1. Put the keyring in place (section 3). Administrator sign-in works on Linux only.
2. Start the API once so the migrations run, and check readiness.
3. **First admin:** the bootstrap command (no code needed; refused once any admin exists).
4. **Enroll the first:** `mfa-enroll-begin`, the person types the secret into their authenticator, `mfa-enroll-confirm` within 10 minutes. Delete the secret file.
5. The first admin signs in on the site.
6. **Second admin:** `ADMIN_PROVISION_MODE=additional`, authorized by the first admin's password and a fresh code from a protected file. Remove the file afterwards.
7. **Enroll the second** as in step 4; the second admin signs in on the site.
8. Record who holds each account, the date, and who witnessed it. Never record passwords, secrets or codes.

Passwords go in as secret files with mode `0400` or `0600`, never as arguments.

## 2. Recovery

| Situation | Procedure |
|---|---|
| One admin lost their phone | The other admin runs `mfa-reset` with `MFA_RESET_KIND=lost-device`, after identifying the person out of band. Then enroll again. |
| Password or secret may be compromised | `mfa-reset` with `MFA_RESET_KIND=suspected-compromise` (disables the account). Once the owner approves the return: `mfa-recover-compromised` with a new password, then enroll. |
| Ten wrong codes | The account's code checks pause for 15 minutes. A reset does not clear the pause. |
| **Every admin lost their factor** | **No executable or rehearsed procedure exists.** ADR-0039 records the owner-approved design and policy: two independent approvers, an independent verifier, a separate operator, scoped signed authorization, independent replay/audit evidence, global maintenance fencing and staged reconciliation. ADR-0039 remains Proposed; tested recovery is a **launch blocker**. Do not improvise one with SQL. |
| Keyring lost | Do not treat this as an ordinary file restore. Follow the separately authorized ADR-0039 `MFA_KEYRING_RESTORE` procedure, including exact keyring identity/version, approved backup provenance and integrity, and a trusted factor inventory. If the keyring must be reinitialized rather than restored, use the distinct `MFA_KEYRING_REINITIALIZE` operation and its complete affected-factor scope. Without usable key material no stored factor can be read and production refuses to start. |

## 3. Keyring

Format and file rules: README, "Administrator TOTP enrollment" (Linux, owned by the service account, mode `0400`/`0600`, a listed local file system, no links).

- Create it on the server from `openssl rand -base64 32`. Never copy it into the repository, an image or a ticket.
- **Back it up separately from the database**, in the secret store or offline, readable by two named people. A database backup plus this file exposes every TOTP secret.
- A production recovery from this backup is not authorized by possession of the file alone. The proposed ADR-0039 `MFA_KEYRING_RESTORE` operation requires separate scoped authorization, verified backup provenance and keyring identity/version, and comparison against the trusted factor inventory. A complete loss requiring a new keyring is the distinct `MFA_KEYRING_REINITIALIZE` operation, not a restore; it requires the complete affected-factor inventory and authorized retirement/re-enrollment.
- After any change, check the backup by restoring it beside a restored database (section 5) and signing in an admin. This operational drill does not replace ADR-0039 authorization or its independent replay, audit and fencing requirements.

### Key rotation

`ADMIN_PROVISION_MODE=mfa-rewrap` moves every stored factor to the keyring's active key (ADR-0037 D8). It is new and **has not been drilled on a production-like host**; drill it on staging before launch.

1. Stop the API and any other operator command.
2. Back up the database, and separately the keyring.
3. Edit the keyring **file the API reads**: add a new `key.<id>` line and point `active=` at it. **Keep every older key line.** Keep its owner and mode.
4. **Back up the new keyring now, before the command**, to storage that survives this host, and check that the copy is identical (`sha256sum` of both). Once factors move, only this key opens them. If it is lost, only a database backup from before the rotation, with the old key, brings administrator sign-in back.
5. Run the command, authorized by an enrolled admin. `APP_SECURITY_MFA_KEYRING_FILE` must name the same file as in step 3: a rotation against another file moves the factors to a key the API does not have.

   ```sh
   ADMIN_PROVISION_MODE=mfa-rewrap ACCOUNT_CHANGE_REASON='Scheduled rotation' PROVISIONER_IDENTIFIER='+8801XXXXXXXXX' PROVISIONER_PASSWORD_FILE=/run/secrets/provisioner_password PROVISIONER_TOTP_CODE_FILE=/run/private/provisioner_code APP_SECURITY_MFA_KEYRING_FILE=/run/secrets/mfa_keyring java -jar backend.jar --spring.profiles.active=provision-admin
   ```

6. It reports how many factors moved. If the command fails or is interrupted, factors whose individual rewrap transactions have committed remain rewrapped; factors not yet processed remain unchanged. If the database becomes unavailable or is restored, first reconcile the actual database state before attempting another run. Retain all relevant keys and use a new authorization code when retrying.

   If rewrapping repeatedly fails for one administrator while all expected key material is present, investigate the affected factor before proceeding. A damaged or undecryptable factor may require an authorized `mfa-reset` by another distinct enrolled administrator, followed by fresh enrollment. If compromise is suspected, the reset disables the account and revokes its sessions; return to service uses the implemented `mfa-recover-compromised` command with a new password, followed by fresh MFA enrollment. ADR-0037 (D7/R1) documents these individual-account procedures. They are implemented but still require staging rehearsal before production launch. They do not provide all-admin-loss or lost-keyring recovery; those remain governed separately by Proposed ADR-0039 and are launch blockers.

   **Important:** Production readiness validates the configured MFA keyring, but this check alone does not establish that every stored administrator factor is decryptable. Do not interpret successful API startup as proof that key rotation is complete or that all administrator factors are healthy.

7. Start the API and sign in as each administrator. Retain all old keys for as long as any relevant database backup depends on them, and until every relevant factor has been successfully rewrapped.

Audited as `admin.mfa_key_rotation_authorized`, `admin.mfa_factor_rewrapped` (per factor) and `admin.mfa_key_rotation_completed`, `_refused` or `_failed`.

Rotation does **not** remedy a compromised key: every administrator then needs a new TOTP secret (`mfa-reset`, then enroll).

## 4. Secrets and least privilege

| Secret | Holder | Notes |
|---|---|---|
| Database passwords (`bb_owner`, `bb_app`, superuser) | Secret store | Three different values. The application never uses the superuser. |
| JWT private key | Secret store | Replacing it invalidates access tokens; signed-in users refresh. |
| MFA keyring | File on the API host, plus separate backup | Section 3. |
| SMS and gateway credentials | Secret store | Not needed for cash-on-delivery-only operation. |

- **Database roles:** run `infra/db/roles.sql` as a superuser before the first migration, and **again after the first start**: the tables it restricts exist only then. `bb_owner` runs Flyway; `bb_app` can read and write rows but cannot create, alter, drop or truncate, can only append to `audit_events` and only read `flyway_schema_history`. After a restore it also gives every restored object back to `bb_owner`. It is safe to run again.
- **Check them** with `psql -v ON_ERROR_STOP=1 -d <database> -f infra/db/verify-roles.sql` after that second run, after a restore and after each release. It changes nothing and fails, naming the problem, if the second run is missing, the application can write what it should not, or a later migration could not run.
- The API runs as a non-root user, with write access to the proof volume only.
- The database listens on the private network only.
- Who can run `provision-admin` on the host controls the administrators: limit and log that access.

## 5. Backup and restore

`infra/backup/backup.sh <backup-root> <proof-directory>` dumps the database, then archives the proofs, and writes `SHA256SUMS`. A directory without the `.partial` suffix is complete. It needs the PostgreSQL 17 client tools and the libpq variables (`PGHOST`, `PGDATABASE`, `PGUSER`, `PGPASSFILE`).

- Daily at least, plus before every release. Copy off the host.
- **Encrypt at rest.** A backup holds names, phone numbers, addresses, password hashes and encrypted TOTP secrets.
- Decide retention, and alert when a day has no new backup. Scheduling, encryption and off-host copy depend on the host and are not provided.

**Restore drill** (monthly, and before launch), into a separate empty database and directory:

```sh
createdb bb_restore
PGDATABASE=bb_restore infra/backup/restore-verify.sh <backup-directory> <empty-proof-directory>
```

It checks the checksums, restores in one transaction, checks the migrations, prints row counts and verifies every proof a row names. It refuses a non-empty target. Then, against the copy: run `roles.sql`, start the API with the restored keyring, check readiness and sign in an admin. Record how long it took.

**The copy holds real customers, orders and unsent notices.** Start its API with `APP_SCHEDULING_ENABLED=false`, so that nothing is dispatched or reconciled from it, without SMS or gateway credentials, and on a network customers cannot reach. Afterwards drop the database and delete the proof copy.

**Restoring into service**, after the above:

1. Stop the API. Restore into a new database; keep the damaged one.
2. `psql -v ON_ERROR_STOP=1 -v db=<name> -f infra/db/roles.sql`, then `psql -v ON_ERROR_STOP=1 -d <name> -f infra/db/verify-roles.sql`.
3. `psql -v ON_ERROR_STOP=1 -d <name> -f infra/backup/after-restore.sql` ends every session, so none revoked since the backup comes back.
4. Accounts disabled, passwords changed and factors reset **after** the backup are undone by it. Redo them from the audit trail of the damaged database or your own records; if administrator factor state may have rolled back, reset and re-enroll.
5. Orders, payments and stock changes after the backup are lost: reconcile with the business before reopening. Keep `APP_SCHEDULING_ENABLED=false` until then: the background jobs would act on the old state at once, expiring holds whose payment was lost and sending notices again. Before reopening, remove the setting and restart.

## 6. Clock

TOTP accepts one 30-second step either way, and token and session expiry use the API host's clock. Run NTP on the host (`timedatectl show -p NTPSynchronized` must say `yes`), and alert when the offset passes 10 seconds. The application does not check drift itself. All stored times are UTC; business time is Asia/Dhaka.

## 7. Monitoring and logs

| Signal | Where | Why |
|---|---|---|
| `/actuator/health/readiness` not `UP` | probe | the API is not serving |
| 5xx rate; 429 and 431 bursts | proxy access log | outage, abuse, or an overfull browser |
| `Refresh token reuse detected` (WARN) | API log | a stolen or replayed credential |
| `Sign-in sweep could not revoke` (WARN) | API log | old sessions left live |
| `admin.mfa_factor_reset`, `admin.mfa_compromise_*`, `admin.provisioned`, `account.*` | `audit_events` | every change to who is an administrator |
| Repeated `admin.mfa_verification_refused` | `audit_events` | someone guessing codes |
| Proof volume and database disk; backup age; clock offset | host | |

Logs and audit rows must never hold passwords, tokens, codes or secrets. The proxy removes headers and queries (deployment.md). Choose a retention period: paths and audit rows are personal data. No alerting tool is provided.
