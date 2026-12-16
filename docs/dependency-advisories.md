# Tracked dependency advisories

CI fails on a known vulnerability in a **runtime** dependency (`npm audit --omit=dev --audit-level=high`; OSV on the Java runtime SBOM, any severity). Development-only npm packages are not gated; known advisories are listed here until fixed. Review this list before each release and at least monthly.

## Open (found 2026-12-16, Medium, development-only)

| Advisory | Package | Locked | Fixed in | What it is |
|---|---|---|---|---|
| GHSA-rfgr-cjwv-66j6 | `semver` | 7.8.5 | 7.8.6 | Slow range parsing (ReDoS) |

**Path in:** `@angular/build` and `@angular/cli` 22.2 require exactly `semver` 7.8.5; `@angular/compiler-cli` and lint tooling share that copy.

**Exposure:** developer machines and CI only. It is not in the built web app or the API. Its input is this repository's own version ranges, so exploiting it needs a change to the repository or its lock file first.

**Why not fixed yet:** the exact pin rules out a lock-file-only update. `@angular/build` and `@angular/cli` 22.3.1 require 7.8.6, so the fix comes with the Angular 22.3 upgrade, to be taken as its own change with the build and tests. An `overrides` entry would force a version Angular 22.2 does not declare and is not used.

`npm audit` also counts `@angular/build` and `@angular/cli`; they are listed only because they depend on `semver`.

## Closed

- 2026-12-16: GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942 and GHSA-9j36-46c5-8qff (`css-what` 8.0.0) by a lock-file update to 8.1.0.
