# Baked & Browned — Project Freeze & Resume Record

- **Record date:** 2026-12-22  
- **Project:** Baked & Browned  
- **Repository:** `Zakaria-PSTU/baked-and-browned`  
- **Status:** PAUSED — engineering freeze  
- **Production status:** HOLD — not approved for production deployment

## 1. Purpose of this freeze

Baked & Browned is being paused so that development time and the next Claude Code subscription can be allocated to other projects, particularly Onkur.

This is a controlled pause, not project abandonment. Preserve all branches, worktrees, commits, evidence, and unfinished work. Do not begin new features or attempt production launch during the pause.

This record is the primary resume reference. Re-verify all live repository and GitHub state before acting on it.

## 2. Verified GitHub state on 2026-12-22

### PR #70 — CP4 deployment and security

- Title: `feat(infra): deployment configuration, keyring rotation and CI hardening (CP4)`
- State: OPEN
- Draft: YES
- Base: `main`
- Head branch: `feature/cp4-deployment`
- GitHub head commit: `c7e8ad514efa13dc28cbdae53317bea3011d89e1`
- GitHub merge state: `CLEAN`
- Remote `main`: `9c54ff50cfe1c80ee8e33f61a4a7d823ef4b522f`

Seven CI checks were reported successful by GitHub. Their completion date was 2026-12-16:

1. Backend (Java 25, Maven)
2. Frontend (Angular 22, Node 24)
3. Compose config
4. Deployment check (proxy, roles, backup)
5. Secrets and runtime dependencies
6. Spec consistency
7. Catalogue loader (Python 3.11)

These are historical check results. They must not be described as a fresh CI run on 2026-12-22.

### Local CP4 documentation commit

The security worktree contains:

- Local commit: `110aedd docs(security): clarify MFA key rotation recovery`
- Parent: `c7e8ad5`
- Branch: `feature/cp4-deployment`
- Status: clean working tree, one commit ahead of `origin/feature/cp4-deployment`

This commit clarifies MFA key rotation recovery in `docs/operations.md`. It has **not been pushed** and is not included in the current GitHub PR head.

Do not push it automatically on resume. Review the commit and PR state first.

## 3. Worktrees preserved at freeze

The following worktrees were reported by `git worktree list` on 2026-12-22:

| Path | Branch | HEAD |
|---|---|---|
| `D:\Workspace\baked-and-browned` | `docs/staging-runbook` | `bd98ce4` |
| `D:\Workspace\baked-and-browned-8c2` | `feature/admin-mfa-verify-ui` | `3ee413a` |
| `D:\Workspace\baked-and-browned-docs` | `docs/zone-configuration-procedure` | `b45aca5` |
| `D:\Workspace\baked-and-browned-f1` | `security/f1-token-version` | `b327615` |
| `D:\Workspace\baked-and-browned-f2` | `fix/f2-admin-access-lost` | `e004120` |
| `D:\Workspace\baked-and-browned-f3` | `fix/f3-readiness-before-db` | `3731568` |
| `D:\Workspace\baked-and-browned-loader` | `feature/catalogue-loader` | `4a9e246` |
| `D:\Workspace\baked-and-browned-main` | `main` | `e9731bd` |
| `D:\Workspace\baked-and-browned-session-security` | `feature/cp4-deployment` | `110aedd` |
| `D:\Workspace\baked-and-browned-ui` | `feature/admin-mfa-ui` | `4b7159f` |

These are point-in-time references, not guarantees of current state. Verify each worktree before resuming.

## 4. Outstanding local changes in the main project worktree

At the last inspection of `D:\Workspace\baked-and-browned`:

- Branch: `docs/staging-runbook`
- HEAD: `bd98ce4`
- Matches `origin/docs/staging-runbook`
- Modified: `CLAUDE.md`
- Untracked: `docs/SESSION-HANDOFF.md`

The `CLAUDE.md` change instructs future work to read and verify the session handoff before acting, and prohibits merge, push, deployment, ADR acceptance, or starting another task without explicit approval.

The existing `docs/SESSION-HANDOFF.md` is a 1,349-line historical document dated 2026-11-20. It contains stale milestones and next steps. Do not treat it as the authoritative current status, and do not overwrite or delete it.

Preserve both files and their current Git status. Do not commit these changes without explicit approval.

## 5. Security and operational findings

### MFA key rotation

The local CP4 documentation correction records that:

- The keyring file used by the API must be the file being edited and backed up.
- Back up the new keyring off-host before rewrap and verify its SHA-256.
- `APP_SECURITY_MFA_KEYRING_FILE` must point to the same keyring file used by the API.
- A failed rewrap can leave previously processed factors moved; retain all relevant keys and rerun after correcting the cause.
- Production readiness validates the configured keyring, but does not prove every stored MFA factor is decryptable.
- Successful API startup is not proof that key rotation completed successfully.
- Retain old keys while relevant factors or backups depend on them.

The rewrap integration tests previously inspected cover failure and retry behavior, and successful factor rewrap. Do not run the drill script blindly; inspect its operations and environment assumptions first.

### Admin recovery

The inspected `resetFactor` implementation requires a different enrolled admin to reset an administrator's factor. A suspected-compromise reset disables the affected account, invalidates challenges, increments the security generation, revokes sessions, and records an audit event.

The complete recovery and re-enrollment workflow has not been verified end to end. Do not claim that the emergency recovery process is fully implemented or production-ready.

### Refresh behavior

An accepted ADR amendment records fail-closed behavior for refresh requests receiving a 5xx response: the refresh token is not resent, avoiding possible replay/reuse detection at the cost of requiring re-login after certain outages.

## 6. Production launch gates — still outstanding

The project remains **not approved for production**. The following areas require review and evidence before launch:

- Physical browser/device acceptance, including Safari on macOS/iOS and Chrome on Android.
- Real production host, domain, certificate, reverse proxy, and deployment configuration.
- Backup scheduling, monitoring/alerting, and a verified restore drill.
- MFA key rotation procedure and operational drills.
- Monitoring and operational alerting.
- Legacy-cookie cutoff decision and implementation.
- Staging acceptance using the intended production-like configuration.
- Emergency administrator recovery design, implementation, and recovery drill.
- Final owner review of `mfa-rewrap` and its operational procedure.
- Deferred dependency advisory involving `semver`, pending the relevant Angular upgrade.
- Review of remaining session and overfull-cookie UX behavior.

Previously reported test totals and browser acceptance results are historical evidence only. Re-run relevant checks against the exact candidate commit before relying on them for release approval.

## 7. Freeze rules

Until the owner explicitly resumes the project:

- No new features, refactors, or scope expansion.
- No production deployment or production data migration.
- No PR merge, push, draft-status change, or release.
- No branch deletion, worktree removal, `git worktree prune`, reset, rebase, or force push.
- No Docker cleanup or destructive volume/container operations.
- Do not stop or modify containers belonging to Onkur or other projects.
- Do not run MFA rewrap or break-glass drills without reviewing their effects and confirming the target environment.
- Preserve review evidence and existing local changes.
- Prefer read-only inspection before proposing any write operation.

## 8. Resume procedure

When work resumes:

1. Read this record first.
2. Confirm repository paths and inspect `git worktree list`.
3. Run `git status --short --branch` in every worktree that may be used.
4. Verify remote branches and `main` with `git ls-remote`.
5. Re-check PR #70, its current head, draft status, merge state, and CI results using GitHub CLI.
6. Inspect local commit `110aedd` and compare it with the current remote PR branch before deciding whether to push it.
7. Review `CLAUDE.md` and the historical `docs/SESSION-HANDOFF.md`; do not assume either represents current live state.
8. Reassess production gates and security findings against the current code.
9. Agree on one narrowly scoped next task before making changes.

Do not assume that a branch, PR, CI result, or deployment state is unchanged merely because it appears in this dated record.

## 9. First recommended action on resume

Start with a read-only repository and PR state audit. Do not immediately continue CP4 or start a new feature.

The owner must explicitly decide whether to:
- continue reviewing CP4,
- push the local documentation correction,
- keep PR #70 as draft,
- or close/abandon the PR.

No such decision is implied by this freeze record.

---

# Amendment 1 — Limited documentation resumption

**Amendment date:** 2026-12-27  
**Original freeze record:** 2026-12-22  
**Project status:** PAUSED for engineering; limited documentation work authorized  
- **Production status:** HOLD — unchanged

## A1. Owner authorization

On 2026-12-27, the owner authorized a narrow documentation-only reconciliation:

1. Update the opening of `docs/SESSION-HANDOFF.md` with a dated current-state snapshot based on the latest supplied repository and GitHub audit.
2. Preserve the original November 20 handoff and all historical chronology.
3. Preserve this December 22 freeze record and append dated amendments rather than rewriting its original findings.
4. Retain existing `CLAUDE.md` approval rules and add cross-references to the handoff and freeze record.
5. Review the documentation diff and stop for owner review.

This is not authorization to resume feature development, security implementation, infrastructure work, or production preparation.

## A2. Latest supplied repository observations

The December 27 session reported the main checkout at:

- Path: `D:\Workspace\baked-and-browned`
- Branch: `docs/staging-runbook`
- HEAD: `bd98ce4`
- Upstream: `origin/docs/staging-runbook`
- Modified: `CLAUDE.md`
- Untracked: `docs/SESSION-HANDOFF.md`
- Untracked: `docs/PROJECT-FREEZE-2026-12-22.md`

The supplied audit also reported PR #70 as OPEN and draft, with seven successful checks and a `CLEAN` merge state. These are point-in-time observations, not fresh verification. Re-check all repository and GitHub state before any later engineering action.

## A3. Authorization boundaries remain unchanged

The original freeze rules remain in force except for the limited documentation work explicitly listed in A1.

In particular:

- No feature development, refactoring, or scope expansion.
- No commit, push, PR merge, draft-status change, release, or deployment.
- No production data migration or credential changes.
- No branch deletion, worktree removal/pruning, reset, rebase, or force push.
- No destructive Docker/container/volume operation.
- Do not stop or modify Onkur or other project containers.
- Do not run MFA rewrap or break-glass drills without reviewing their effects and confirming the target environment.
- Preserve all existing work, evidence, local modifications, and untracked files.

## A4. Production decision

The production decision remains **HOLD**.

This documentation resumption does not satisfy, waive, or approve any production launch gate. The outstanding gates and security limitations in the original freeze record remain applicable.

## A5. Completion condition

The documentation task is complete only when the owner has reviewed the resulting changes and their diff.

Do not stage, commit, push, merge, or deploy the documentation changes without separate explicit approval.

**Amendment decision:** Limited documentation reconciliation authorized.  
**Engineering freeze:** Remains in force.  
**Production decision:** HOLD.
