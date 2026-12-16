# Tracked dependency advisories

CI fails on a known vulnerability in a **runtime** dependency (`npm audit --omit=dev --audit-level=high`; OSV on the Java runtime SBOM, any severity). Development-only npm packages are not gated; known advisories are listed here until fixed. Review this list before each release and at least monthly.

## Open (found 2026-12-16, all Medium, all development-only)

| Advisory | Package | Locked | Fixed in | What it is |
|---|---|---|---|---|
| GHSA-4x64-245j-54h4 | `css-what` | 8.0.0 | 8.1.0 | Re-emits raw CSS delimiters in selectors |
| GHSA-2xp8-p559-r942 | `css-what` | 8.0.0 | 8.1.0 | Deeply nested selectors overflow the parser's stack |
| GHSA-9j36-46c5-8qff | `css-what` | 8.0.0 | 8.1.0 | The same while serializing |
| GHSA-rfgr-cjwv-66j6 | `semver` | 7.8.5 | 7.8.6 | Slow range parsing (ReDoS) |

**Path in:** `css-what` through `@angular/build` > `beasties` (critical CSS at build time); `semver` through `@angular/build`, `@angular/cli`, `@angular/compiler-cli` and lint tooling.

**Exposure:** developer machines and CI only. Neither package is in the built web app or the API. Their input is this repository's own stylesheets and version ranges, so exploiting them needs a change to the repository or its lock file first.

**Remediation options**

1. A lock-file-only update of the two packages (`npm update css-what semver`), in its own pull request with the build and tests. Both fixed versions are within the ranges their parents accept (recommended).
2. Wait for the next Angular patch release and take it then.
3. Accept, and keep this entry.

`npm audit` also counts `@angular/build` and `@angular/cli`; they are listed only because they depend on `semver`.
