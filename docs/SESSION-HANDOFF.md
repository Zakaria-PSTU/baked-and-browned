
# Baked & Browned — Current Session Handoff

- **Status date:** 2026-12-27  
- **Project status:** RESUMED FOR DOCUMENTATION RECONCILIATION ONLY  
- **Production status:** HOLD — not approved for production deployment  
**Repository:** `Zakaria-PSTU/baked-and-browned`

## 1. Scope of this resumption

The project was paused under `docs/PROJECT-FREEZE-2026-12-22.md`.

The owner has now authorized a narrowly scoped documentation task:

- Reconcile this handoff's opening/current-state section with the later project state.
- Preserve the historical chronology and technical evidence in this file.
- Clarify the December 22 freeze record with a dated resumption amendment.
- Retain the existing `CLAUDE.md` approval rules and add document cross-references.
- Review the resulting documentation diff.

This authorization does **not** resume feature development or lift the production HOLD.

No commit, push, PR merge, draft-status change, release, deployment, branch/worktree cleanup, or production operation is authorized.

## 2. Last inspected main checkout state

The latest supplied inspection of the main checkout reported:

- Path: `D:\Workspace\baked-and-browned`
- Branch: `docs/staging-runbook`
- HEAD: `bd98ce4`
- Upstream: `origin/docs/staging-runbook`
- HEAD matched its upstream at that inspection.
- Modified: `CLAUDE.md`
- Untracked: `docs/SESSION-HANDOFF.md`
- Untracked: `docs/PROJECT-FREEZE-2026-12-22.md`

These are point-in-time observations from the December 27 session, not guarantees of the current live state. Re-run `git status --short --branch`, `git branch -vv`, and `git worktree list` before any further repository operation.

Preserve all existing modifications and untracked files. Do not reset, clean, overwrite, or discard them.

## 3. PR #70 — CP4 deployment and security

The latest supplied audit reported:

- PR: #70 — `feat(infra): deployment configuration, keyring rotation and CI hardening (CP4)`
- State: OPEN
- Draft: YES
- Base branch: `main`
- Head branch: `feature/cp4-deployment`
- Reported head commit: `89fca6d` (`89fca6df...`)
- GitHub merge state: `CLEAN`
- CI: seven successful checks, zero failing and zero pending at that inspection.

These are historical audit results, not a fresh GitHub query or CI run. Re-check the PR head, draft state, merge state, and checks before relying on them.

**Keep PR #70 as draft.** `CLEAN` does not authorize merging.

The CP4 worktree was separately reported at:

- Path: `D:\Workspace\baked-and-browned-session-security`
- Branch: `feature/cp4-deployment`
- HEAD: `89fca6d`

Do not mix CP4 worktree changes into the documentation checkout. Do not push the local CP4 branch or change PR #70 without explicit owner approval.

## 4. Other preserved worktrees

The December 22 freeze record lists the worktrees and their point-in-time branches and commits. The December 27 session also reported the documentation worktree at:

- Path: `D:\Workspace\baked-and-browned-docs`
- Branch: `docs/zone-configuration-procedure`
- HEAD: `b45aca5`

Treat all worktree paths and commit IDs in the freeze record as historical references. Inspect the actual worktree list and each relevant worktree's status before acting. Do not remove, prune, reset, rebase, or repurpose worktrees as part of this documentation task.

## 5. Production and security status

Production remains **HOLD**.

The production launch gates, MFA key-rotation cautions, administrator recovery limitations, refresh behavior, and operational restrictions in `docs/PROJECT-FREEZE-2026-12-22.md` remain applicable unless the owner explicitly reviews and changes them.

No documentation reconciliation establishes that a production gate has passed. Historical test totals, CI results, and browser checks must not be represented as fresh evidence for a new candidate.

## 6. Immediate authorized work

Only perform the documentation reconciliation described in section 1:

1. Preserve this file's existing historical content.
2. Add the dated current-state block above the historical handoff.
3. Clearly label the old November 20 opening snapshot as historical/superseded, without deleting its content.
4. Append a dated resumption amendment to `docs/PROJECT-FREEZE-2026-12-22.md`; preserve the original freeze record.
5. Add concise cross-references in `CLAUDE.md`, preserving its existing approval rules.
6. Check links, headings, `git diff --check`, and the complete resulting diff.
7. Stop for owner review.

Do not stage or commit the changes unless separately authorized.

## 7. Source-of-truth boundaries

- `CLAUDE.md`: stable instructions and approval boundaries for future work.
- `docs/SESSION-HANDOFF.md`: latest dated session state and preserved historical chronology.
- `docs/PROJECT-FREEZE-2026-12-22.md`: original freeze decision and dated resumption amendments.
- `docs/operations.md`: operational procedures; do not rewrite it as part of this task.

When these documents describe different dates, retain the dated context. A newer status snapshot may supersede an older status for current planning, but must not erase or rewrite the historical record.

---

## Historical handoff — 2026-11-20 snapshot

Written 2026-11-20 at the end of a Claude Code session. Facts marked **(verified)** were checked against the repository or GitHub when this file was written. Everything else is labelled as an assumption or a pending decision. Re-verify before acting: `git status`, `git log`, `gh pr list`.

This section and the chronology below are retained as historical records; they are not the current project status.

### HISTORICAL SNAPSHOT — F0–F9 merged; planned storefront transformation complete

- F7–F9 merged as PR #54, squash `9827d949b682d7b7a7e193645ef962225e78ff84` on `main`, parent `0eba1e4` (approved head `5e2e3c7`, trees identical).
- PR CI run 47524146831 and post-merge CI run 47524943352: all five jobs passed on each.
- Frontend 352/352; backend 652/652 (unchanged baseline); loader 117 passed, 2 skipped locally, Linux CI passed.
- Review archive `D:/Workspace/baked-and-browned-design/review/BB-F7-F9-Final-Review.zip`, SHA-256 8AC1A8AEBF09622AAEF2D396A6026049F4144392F739F0549301B0F9ACCA233F.
- Contingency unused. Local release candidate; **not production-ready**. Production blockers, verification limits and accepted deferred defects are in docs/launch-readiness.md (section 5) and review/F7-F9/RELEASE-READINESS.md.
- Original checkout: `CLAUDE.md` modified and this file untracked, preserved.
- **Next: project acceptance and session closure only. No new development without a new request.**

## HISTORICAL STATE — F5 and F6 merged to main; F7–F9 awaiting combined authorisation (supersedes everything below where they differ)

- F6 PR #53 squash-merged as `0eba1e4` on `main`, parent `1f68271` (F5). Approved head `4daa89f`; merged tree identical to the head tree.
- Post-merge CI run 47501286300 on `0eba1e4`: all five jobs passed.
- Feature branches and the UI worktree kept; UI worktree clean. Original checkout still has `M CLAUDE.md` and untracked `docs/SESSION-HANDOFF.md`, untouched.
- Carried to F7/F8: back-to-top over the delivery-time row at 320px; cancelled orders keep the placed-order banner; cancelled COD orders keep payment-on-delivery wording. Production blockers unchanged (photographs, real products, delivery zones and fees, admins, SPA fallback for `/menu` and `/products/…`, SMS and payment sandboxes).
- **Next: combined F7–F9 authorisation. Do not begin F7 implementation without it.**

## HISTORICAL STATE — F6 PR #53 open, CI green, awaiting merge authorisation (supersedes everything below where they differ)

- PR #53 "F6 — Premium cart, checkout and account experience", base `main` `1f68271`, head `4daa89f`. Commit `4daa89f` on `feature/ui-f6-cart-checkout-account`. 21 files. Pushed, not merged.
- CI run 47500581638 on `4daa89f`: all five jobs passed. Frontend 330/330.
- ChatGPT visual review approved F6 (owner-reported); BB-F6-Review.zip SHA-256 5093C7BB6EE349B1419C28F3850909474313390508EB4BE47E2749CC259B223C.
- Deferred to F7/F8: back-to-top over the delivery-time row at 320px (verify obstruction); cancelled orders keep the "placed" banner; cancelled COD orders keep payment-on-delivery wording.
- **Next: merge authorisation only. No merge, auto-merge, force-push or branch deletion without approval. No F7 yet.**

## HISTORICAL STATE — F6 implemented, awaiting visual and Git approval (supersedes everything below where they differ)

- Accelerated F6–F9 plan approved; target 7 Dec 2026.
- `feature/ui-f6-cart-checkout-account` from `1f68271` in `D:/Workspace/baked-and-browned-ui`: 21 modified files, **uncommitted: preserve**.
- test:ci 330/330; lint, format, build, api:check pass.
- Review: `D:/Workspace/baked-and-browned-design/review/F6/` (CHECKPOINT.md, compare.html) and `review/BB-F6-Review.zip`.
- **Next: owner visual and Git approval; merge separately after CI; then one combined F7/F8 cycle, then F9.**

## HISTORICAL STATE — F5 merged to main, F6 next (supersedes everything below where they differ)

- PR #52 squash-merged on 5 Dec 2026 as `1f68271` on `main`, parent `dd9c66d` (F4 baseline). Approved head `a866a9b`; merged tree identical to the head tree.
- Post-merge CI run 47496719216 on `1f68271`: all five jobs passed. Frontend suite 328/328.
- Feature branch `feature/ui-f5-catalogue-product-details` and worktree `D:/Workspace/baked-and-browned-ui` kept (not deleted); worktree clean.
- Original checkout `D:/Workspace/baked-and-browned`: still `M CLAUDE.md` and untracked `docs/SESSION-HANDOFF.md`, untouched.
- Review archives: `review/BB-F5-Review.zip` (39,154,185 bytes, 166 entries, SHA-256 5FC1A32F97E12D9341D3796CC2B8FC5215BFDC1C5B346A59492BEC5FBB5D7ABC); `review/BB-F5-R1-Review.zip` (2,191,546 bytes, 21 entries, SHA-256 3F7C453F46B46FDCC6E8DF4BEAC04A18B4DC48FB076602D3C27441077081C2EC).
- Remaining for F7: Safari, Firefox, real devices (including mobile toolbars), screen readers, authentication lifecycle, served production build, performance. Production still needs approved photographs, real products and the SPA fallback for `/menu` and `/products/…`.
- **Next milestone: F6, design planning only, after separate authorisation. Do not start F6 implementation or create a branch yet.**

## HISTORICAL STATE — F5 PR #52 open, CI green, awaiting merge authorisation (supersedes everything below where they differ)

- PR #52 "F5 — Premium catalogue and product details", base `main` (dd9c66d), head `a866a9b` on `feature/ui-f5-catalogue-product-details`. Pushed, not merged.
- CI run 47495045352 on `a866a9b`: all five jobs passed. 11 files changed (+616/-99).
- Worktree `D:/Workspace/baked-and-browned-ui` is clean. Original checkout still has `M CLAUDE.md` and untracked `docs/SESSION-HANDOFF.md`: preserve.
- Full frontend suite 328/328 (as before the commit).
- **Next: merge authorisation only. No merge, squash, auto-merge, force push or branch deletion without separate approval. Do not begin F6.**

## HISTORICAL STATE — F5-R1 done, awaiting Git authorisation (supersedes everything below where they differ)

- `feature/ui-f5-catalogue-product-details` in `D:/Workspace/baked-and-browned-ui` (HEAD `dd9c66d`), 11 modified files, **uncommitted: preserve**.
- F5 visual designs approved after ChatGPT's independent review of `BB-F5-Review.zip` (owner-reported). Back-to-top is now collision-aware at all widths.
- test:ci 328/328; lint, format, build, api:check pass; initial bundle 454.43 kB / 115.39 kB transfer.
- Evidence: `D:/Workspace/baked-and-browned-design/review/F5/CHECKPOINT.md`, `review/BB-F5-R1-Review.zip`.
- **Next: final Git authorisation. Commit, push, PR and merge each need approval. Do not begin F6.**

## HISTORICAL STATE — F5-E done, awaiting final visual approval (supersedes everything below where they differ)

- `feature/ui-f5-catalogue-product-details` in `D:/Workspace/baked-and-browned-ui` (HEAD `dd9c66d`), 10 modified files, **uncommitted: preserve**.
- F5-E: back-to-top is removed below 48rem while Add to cart is on screen. Still overlaps at 1024x768 (reported, not changed).
- test:ci 327/327; lint, format, build, api:check pass; initial bundle 453.99 kB / 115.22 kB transfer.
- Review: `D:/Workspace/baked-and-browned-design/review/F5/compare.html` and `review/BB-F5-Review.zip`; details in `review/F5/CHECKPOINT.md`.
- Deferred to F7: other browsers, real devices, screen reader, auth lifecycle, served build, performance.
- **Next: owner visual approval. Commit, push, PR and merge each need separate authorisation. Do not begin F6.**

## HISTORICAL STATE — F5-D verification passed, awaiting owner review (supersedes everything below where they differ)

- `feature/ui-f5-catalogue-product-details` in `D:/Workspace/baked-and-browned-ui` (HEAD `dd9c66d`), 8 modified files, **uncommitted: preserve**.
- Full suite 326/326; lint, format, build, api:check pass; journey, smoke, isolation and homepage checks passed.
- Open for F7/F8: back-to-top button can cover 11-14% of Add to cart at one scroll position on phones (not obstructive).
- Evidence: `D:/Workspace/baked-and-browned-design/review/F5/F5-D/VERIFICATION.md`.
- **Next: F5-E review archive, only with authorisation. No commit, push, PR or merge authorised.**

## HISTORICAL STATE — F5-C product page done, awaiting owner review (supersedes everything below where they differ)

- F5-B accepted; F5-C implemented on `feature/ui-f5-catalogue-product-details` in `D:/Workspace/baked-and-browned-ui` (HEAD `dd9c66d`). 8 modified files, **uncommitted: preserve**.
- Focused specs 53/53, lint, format, build pass; initial bundle 454.42 kB. Full suite, api:check, isolation scan and homepage regression NOT yet run on this source.
- Checkpoint and screenshots: `D:/Workspace/baked-and-browned-design/review/F5/F5-C/`.
- **Next: F5-D integrated verification, only with separate authorisation. No commit, push, PR or merge authorised.**

## HISTORICAL STATE — F5-B catalogue done, awaiting owner review (supersedes everything below where they differ)

- Owner approved the F5 proposal with amendments. F5-B (catalogue only) is implemented on `feature/ui-f5-catalogue-product-details` in `D:/Workspace/baked-and-browned-ui`, from `dd9c66d`. 5 modified files, **uncommitted: preserve**.
- Affected specs 148/148, lint, format, build pass; initial bundle 452.97 kB; production output has no preview content.
- Checkpoint and screenshots: `D:/Workspace/baked-and-browned-design/review/F5/F5-B/`.
- **Next: F5-C (product details), only with separate authorisation. No commit, push, PR or merge authorised.**

## HISTORICAL STATE — F5 plan approved; visual proposal awaiting approval (supersedes everything below where they differ)

- F5 plan approved: `C:/Users/LAPTOP 2/.claude/plans/cosmic-beaming-nautilus-of-4bd742cd-33e6-4bea-b303-c357ba59109c.md`. Both earlier sets of generated F5 mockscreens were rejected; BB-approved-design-01.png is the primary reference.
- Step 1 done: coded visual boards in `D:/Workspace/baked-and-browned-design/review/F5/proposal/index.html` (fictional sample data). No source changed, no F5 branch.
- **Next: owner visual approval of the boards. Implementation not authorised until then.**

## HISTORICAL STATE — 2026-12-05, F4 merged to main as dd9c66d; F5 awaiting separate authorisation (supersedes everything below where they differ)

- **F4 MERGED (5 Dec 2026):** PR #51 squash-merged into `main` as `dd9c66da2e6080063d61a5a2d71f638f274e3a77` (tree identical to approved `be2da02`; parent `c792bd2`). Post-merge CI run 47473581090 on `main`: all five jobs passed. Local branch `feature/ui-f4-editorial-homepage` at `be2da02` kept, not deleted. The 16 illustrative photographs are for local preview only; production items remain open. **F5 not started; needs separate authorisation.**

### Superseded earlier in this section (history kept below)

HISTORICAL STATE (superseded) — 2026-12-05, F4-R2E done; archive ready for inspection (supersedes everything below where they differ)

- F4-R2E: visible "Preview" marker and disabled-link description for unavailable desktop-row categories; narrow tile contrast fixed (lowest preview tile 8.32:1). Details: `D:/Workspace/baked-and-browned-design/review/F4/R2E/VERIFICATION.md`.
- UI worktree `D:/Workspace/baked-and-browned-ui`, `feature/ui-f4-editorial-homepage` at `c792bd2`, 38 uncommitted entries, nothing staged.
- test:ci 314/314 (35 files); lint, format:check, build, api:check pass; initial bundle 450.18 kB / 112.87 kB; production output has no preview content.
- Archive `D:/Workspace/baked-and-browned-design/review/BB-F4-Review.zip`: 108,311,368 bytes, 240 entries including README, SHA-256 `078C78A69281BDD5883EA0F27BD3E8D7EC74BB8C3BEAD28ABCDE2FB172B62DC5`.
- Accepted: two-line descriptions, Not Found for typed illustrative addresses, harness test picture, bundle size, split-panel banner, footer layout.
- Production blockers: approved photographs, signature products, banner, hero video; delivery zones and payment methods; SPA fallback for `/menu`. Lazy-image warning deferred to F5/F7; authentication, cross-browser/device, screen reader, served build and performance to F7.
- **F4 COMMITTED AND PR OPENED (5 Dec 2026):** commit `be2da02` on `feature/ui-f4-editorial-homepage` (66 files, pushed); PR #51 against `main` (https://github.com/Zakaria-PSTU/baked-and-browned/pull/51); CI run 47472374809 on `be2da02`: all five jobs passed. **Merge needs separate authorisation. F5 not started.**
- **F4 FINAL VISUAL APPROVAL GRANTED (5 Dec 2026)** for F4 and every correction through F4-R2E, after ChatGPT inspected the archive. The 16 photographs are approved for local preview only. Commit, push and PR authorised; merge and F5 not authorised.
- **Next: superseded by the approval above. Commit, push, PR, merge, deployment and F5 not authorised.**

## HISTORICAL STATE — 2026-12-05, F4-R1 ready for owner approval (supersedes the closeout below where they differ)

- F4-R1 implemented in `D:/Workspace/baked-and-browned-ui` (uncommitted): illustrative mockscreen crops behind `npm run start:preview`, 44px carousel targets, `frontend/IMAGE-REPLACEMENT-GUIDE.md`.
- Checks: lint, format, build, api:check pass; test:ci 301/301. Browser checks used a stubbed API (Docker not running).
- Missing images: Brioche & Buns, Artisan Breads, Pound Cake; all other crops need high-resolution replacements.
- Evidence: `D:/Workspace/baked-and-browned-design/review/F4/R1/REVIEW.md`. The F4 zip was not rebuilt.
- Next: owner approval. No commit, push, PR, merge, deployment or F5 without it.

- **F4-R2A (5 Dec 2026, local preview only):** nine generated category photographs (1200x1200, unchanged) installed in `frontend/preview-media/`; mappings for brioche-and-buns, artisan-breads and pound-cake added. Preview isolation verified (ordinary build has no illustrative references); preview spec 5/5. Not committed. Still pending: signature product photographs and the editorial banner. Details: `review/F4/ASSET-MAPPING.md` (F4-R2A section).
- **F4-R2B (5 Dec 2026, local preview only):** six signature product photographs (800x800) and the editorial banner (1448x1086, native 4:3, not upscaled) installed unchanged. All 16 preview photographs are now in `frontend/preview-media/`. Preview isolation verified; preview spec 5/5. Not committed. Still pending: preview ORDER navigation (deliberately not fixed) and the browser verification of the complete preview.
- **F4-R2C (5 Dec 2026):** preview navigation corrected (illustrative ORDER disabled with reason; illustrative categories not links). Affected specs 140/140, lint, format, builds pass; production output has no preview content. Uncommitted. This supersedes the "ORDER navigation not fixed" note above. **Next: F4-R2D browser and real-backend verification, needs separate authorisation.** Full suite not rerun since F4-R1; review zip not rebuilt. Details: `review/F4/CHECKPOINT.md`.
- **F4-R2D (5 Dec 2026):** verified against the real backend with a disposable database (empty and fixture catalogues) and in Chrome. No material failure; test:ci 311/311; gates pass; production output clean. Two observations await owner decision. Report: `D:/Workspace/baked-and-browned-design/review/F4/R2/VERIFICATION.md`. This supersedes "F4-R2D pending" above. **Next: owner review, then F4-R2E (rebuild review archive) only if authorised. No commit, push, PR, merge, deployment or F5.**

## ★★★★★★★★★★★★★★★★★★★ HISTORICAL STATE — 2026-12-05 00:07 +06:00 (Asia/Dhaka): session closeout, F4 awaiting final visual approval

**Milestones**
- F0-FINAL: authoritative visual specification approved (`specification/APPROVED-VISUAL-SPECIFICATION.md`).
- F1: monochrome design system and Jost typography; 185/185 frontend tests; visual approval and merge done.
- F2: premium header, navigation, mobile drawer, announcement and support; 214/214; visual approval and merge done (`750cbdb`).
- F3: cinematic hero, transparent desktop header, playback controls, back-to-top; 251/251; visual approval and merge done. PR #50 squash commit `c792bd2`. Post-merge CI run 47364946018 passed all five jobs.
- F4: five dedicated mockscreens approved. Implementation and local verification complete. **Final owner visual approval pending.** Nothing committed, pushed, merged or deployed. F5 not started.

**Repository state (read-only, 5 Dec 2026, 00:07 +06:00)**
- Main checkout `D:/Workspace/baked-and-browned`: branch `docs/staging-runbook`, HEAD `bd98ce4`. Modified: `CLAUDE.md` (preserved). Untracked: `docs/SESSION-HANDOFF.md`.
- Local `main` is `7596c36`; `origin/main` is `c792bd2` (verified by `git ls-remote`). Local `main` is **3 commits behind** `origin/main`. Not updated in this session. Fast-forward only after owner approval.
- UI worktree `D:/Workspace/baked-and-browned-ui`: branch `feature/ui-f4-editorial-homepage`, HEAD `c792bd2c445737c19cbbffee1a8b6e29dde3b206` (matches the F4 baseline). Uncommitted, nothing staged.
  - Modified (19 tracked): `app.html`, `app.routes.ts`, `app.ts`, `features/cart/cart-page.html`, `features/catalog/catalog-page.html`, `features/catalog/catalog-page.ts`, `features/catalog/catalog-pages.spec.ts`, `features/catalog/product-page.html`, `features/checkout/checkout-page.html`, `features/orders/my-orders-page.html`, `features/orders/order-page.html`, `layout/announcement-bar.ts`, `layout/home-hero.html`, `layout/home-hero.spec.ts`, `layout/home-hero.ts`, `layout/mobile-drawer.ts`, `layout/search-panel.ts`, `layout/site-header.css`, `layout/site-header.html`, `layout/site-header.spec.ts`, `layout/site-header.ts`, `layout/storefront-view.spec.ts`, `layout/storefront-view.ts` (all under `frontend/src/app/`).
  - Untracked: `features/home/` (directory: home-page, collection-grid, signature-slider, signature-products, editorial-banner, service-strip, home-content, plus `.html`/`.css`/`.spec.ts` files), `layout/catalogue-address.ts`, `layout/catalogue-address.spec.ts`, `layout/category-media.ts`, `layout/category-tile.ts`, `layout/site-footer.ts`, `layout/site-footer.spec.ts`.
  - Diff summary: 23 files changed, 304 insertions, 232 deletions (tracked files, excluding untracked).
- Open pull requests: none (`gh pr list --state open` returned nothing).
- Worktrees (7): main `bd98ce4` (`docs/staging-runbook`); `-docs` `b45aca5` (`docs/zone-configuration-procedure`); `-f1` `b327615` (`security/f1-token-version`); `-f2` `e004120` (`fix/f2-admin-access-lost`); `-f3` `3731568` (`fix/f3-readiness-before-db`); `-loader` `4a9e246` (`feature/catalogue-loader`); `-ui` `c792bd2` (`feature/ui-f4-editorial-homepage`). All preserved.
- Latest verified CI on `main`: run 47364946018, success, all five jobs (F3 post-merge).

**Verification (recorded, not rerun)**
- Baseline (`c792bd2`): test 251/251 (30 files); initial bundle 432.02 kB raw / 108.62 kB transfer; data-testid 103.
- Final F4: test 296/296 (33 files); lint, format:check, build and api:check pass; initial bundle 445.47 kB / 112.15 kB (+13.45 kB raw); data-testid 108, none removed.
- Responsive: six widths (1440, 1280, 768, 390, 360, 320): no horizontal overflow, no console messages. Only sub-44px targets: slider dots 40×44 at 320 px.
- Cart, checkout and quote at 1440 and 390: 0 differing pixels against the baseline. Six admin before/after pairs: 0 differing pixels.
- Routes: old root addresses redirect to `/menu` with query parameters preserved; Back, Forward and query-only navigation behave. DISCOVER targets the collections heading.

**Test changes (authorised route migration; not every test is unchanged)**
- Addresses moved from `/` to `/menu` in `site-header.spec.ts`, `catalog-pages.spec.ts` and `storefront-view.spec.ts`. The hero headline is now an h1 and DISCOVER targets `#collections` (`home-hero.spec.ts`). `storefront-view.spec.ts` link tests were rewritten for the new destinations. New specs: `catalogue-address.spec.ts`, `site-footer.spec.ts`, `features/home/home-page.spec.ts`.
- **Removed:** "keeps the catalogue in view from its own All control, on a plain click only" (`storefront-view.spec.ts`). Original purpose: the catalogue's "All" control kept the hero above the list. That behaviour no longer applies, because `/menu` has no hero and the `keepCatalogueInView` method was removed with the single-page catalogue.

**Configurations**
- *Customer-facing (the code as it stands):* neutral category squares (no photographs); signature slider hidden (empty slug list); editorial banner hidden; "Choose your slot" hidden until delivery zones are confirmed; Payment options, Order status and Here to help visible.
- *Isolated review (not in the repository):* review-only photographs, fictional products, complete category and signature layouts, banner and full strip. Built from a scratchpad copy; the worktree contains no review paths (`media/review`, `review.example`, review product slugs), and the final build contains none. Scratch copies are outside the repository. Not evidence of production parity.

**Implementation (F4), distinguishing function from content**
- Implemented: home page at `/`; catalogue at `/menu`; legacy redirects; 3 + 4 desktop grid and 2-column mobile grid with a mobile-only Full Menu square; signature slider (5 desktop / 3 tablet / 2 mobile, page-snapped, arrows and dots, ORDER to product page, no prices, no autoplay); shared category-image configuration; compact four-photo mega menu; editorial banner; black service strip; white footer with mobile accordions; drawer "All products" current only on the whole menu; hero preserved.
- Configured production content: none of the photographs, signature products, banner copy or image, or slot note is approved.

**Production blockers and conditions**
- Hosting must serve `index.html` for direct `/menu` requests (and other app paths) while forwarding `/api`. `docs/staging-runbook.md` does not document this yet.
- Category and product photographs need approval; actual signature product slugs need approval; editorial banner content and image need production approval.
- Hero video product and packaging authenticity remains unconfirmed.
- Delivery zones remain unconfirmed. Unconfigured support destinations stay hidden; support copy is not approved.
- Cancellation cutoff and product lead-time rules remain separate (per-product).
- B2 remains blocked and unexecuted.

**Outstanding visual decisions (owner assessment; not corrected)**
- Banner: black text panel beside the photograph, not overlaid text.
- Footer Shop list is long (lists all real categories).
- Bomboloni candidate photograph is 526 px and looks soft.
- Slider pagination targets are 40 px instead of 44 px at 320 px.
- Initial bundle growth (+13.45 kB raw).
- Final category and product photography; actual signature products; production editorial copy.

**Photographs and documents**
- Watermark note corrected: the sparkle watermark is on **23.jpg**, not 22.jpg. Corrected in `specification/APPROVED-VISUAL-SPECIFICATION.md` section 13 and `specification/F2-INPUT-REPORT.md` section 5, after viewing the files. An absent watermark does not prove authenticity.
- Original photographs in `Downloads/baked & browned/` unchanged (SHA-256 of 22, 11, 9, 20, 13 and 17 re-checked).

**Review archive**
- `D:/Workspace/baked-and-browned-design/review/BB-F4-Review.zip`: 52,643,518 bytes (52.6 MB), 135 files, SHA-256 `8D9311702796F89D1FD4B34548CB2F49960847C1F481CE73770D5FEE02E25A2E` (re-verified this session, not rebuilt).
- Paths: `review/F4/compare.html`, `review/F4/CHECKPOINT.md`, `review/F4/ASSET-MAPPING.md`, `review/F4/BUSINESS-CONTENT-DRAFT.md`. Also `review/F4/contact-sheet.png`, `review/F4/reference/` (five complete mockscreens), `review/F4/screenshots/` (actual and isolated review screenshots), `review/F4/evidence/` (raw results and gate logs).
- Next owner action: upload `BB-F4-Review.zip` to ChatGPT for independent review.

**Environment**
- No Baked & Browned verification processes are running (ports 18080, 4300, 4301 and 4302 were stopped earlier by process identity). No B&B test containers are running (only Testcontainers Ryuk, which is not B&B's). ChildHealth resources were not inspected or changed.

**Authorised / not authorised**
- Authorised: nothing beyond the F4 implementation and verification already completed.
- Not authorised: commit, stage, push, PR, merge, deployment, infrastructure, F5, modifying F4 files, rebuilding the archive, updating local `main`.
- Target completion: 15 December 2026 (Claude Pro ends 16 December).

**Preferred execution strategy for later large milestones:** 1. scoped implementation; 2. automated verification; 3. browser verification; 4. report and archive preparation. Use smaller checkpoints rather than one uninterrupted run.

**Next action:** owner uploads `BB-F4-Review.zip` for review; owner gives visual approval or corrections. Then, with explicit Git authorisation, commit on the F4 branch, push and open a PR; merge only after green CI and separate merge authorisation.

## (Superseded) HISTORICAL STATE — 2026-12-05, F4 implemented; awaiting final visual approval (Asia/Dhaka)

- **F4 is implemented and verified** on `feature/ui-f4-editorial-homepage` in `D:/Workspace/baked-and-browned-ui`, from `c792bd2`. **Uncommitted: preserve the working tree.**
- **Verified:** lint, format:check, build, api:check pass; test:ci 296/296; initial bundle 445.47 kB (baseline 432.02); cart, checkout and six admin pairs 0 differing pixels.
- **Pending:** owner's final visual approval. Archive `D:/Workspace/baked-and-browned-design/review/BB-F4-Review.zip`; details in `review/F4/CHECKPOINT.md`.
- **Not authorised:** commit, push, PR, merge, deployment, F5.
- **Production conditions:** hosting needs an SPA fallback for `/menu`; photographs, signature products, banner and slot note are unpublished until approved; hero video publication still needs confirmation.

## (Superseded) HISTORICAL STATE — 2026-12-04, F4 in progress (Asia/Dhaka)

- **F4 plan approved** by the owner with amendments. Implementation is on `feature/ui-f4-editorial-homepage` in `D:/Workspace/baked-and-browned-ui`, from `c792bd2`.
- F3 post-merge CI run 47364946018 passed all five jobs. Baseline on the new branch: 251/251, 432.02 kB.
- **Authorised:** F4 implementation and local verification only. **Not authorised:** commit, push, PR, merge, deployment, F5.
- **Review-only:** candidate photographs 22, 11, 9, 20, 13 and 17 are for local visual review; they are not production approvals and must not enter committed configuration.
- **Checkpoint:** `D:/Workspace/baked-and-browned-design/review/F4/CHECKPOINT.md`. Next: finish F4, then stop for visual approval.

## (Superseded) HISTORICAL STATE — 2026-12-04, after merge (Asia/Dhaka): F3 merged; F4 not started

- **F3 merged:** PR #50 squash-merged as `c792bd2c445737c19cbbffee1a8b6e29dde3b206` on `main` (from head `968cf5a`). The merged tree is identical to the approved head. Pre-merge: all five CI jobs passed on `968cf5a` (run 47360642465).
- **Post-merge `main` CI:** run 47364946018 was still in progress when recorded; confirm before relying on `main`.
- **Media unchanged:** approved hero MP4 SHA-256 147b6653c5ba2b7c412d7f3e31b7a788fb17d6331b6a9b83a89a01783b7ace8b; poster e2d91e2fb340d44a621ca1c9a6c96f116a7a211726a21fff0167435e4d2eda10 (both verified on `origin/main`).
- **Restriction kept:** production publication of the illustrative hero video remains subject to owner confirmation of product and packaging authenticity.
- **Next:** F4 requires separate authorisation. Its prerequisites are in `review/F3/CHECKPOINT.md`.
- **Worktrees and branches:** all preserved; the F3 branch `feature/ui-f3-cinematic-hero` is kept (not deleted).

## (Superseded after merge) HISTORICAL STATE — 2026-12-04, night (Asia/Dhaka): F3 and F3-R1 visually approved; commit and PR authorised, merge not

- **Approval:** F3 and F3-R1 visual approval granted 4 Dec 2026 within F3 scope. Previously accepted limitations still apply; production publication of the hero video needs owner confirmation of packaging and products.
- **Authorised by the owner:** commit of the F3 and F3-R1 implementation files on `feature/ui-f3-cinematic-hero`, push of that branch, and a PR to `main`. Not authorised: merge (separate authorisation after CI is green), F4, other branches.
- **Evidence:** `review/F3/compare.html`, `review/F3/CHECKPOINT.md`, `review/BB-F3-Review.zip` (SHA-256 C3E932C8D4F62EDF0841BA5BAAAB8D696FAA13D6335768A11BE39A157B175A45).
- **Deferred:** F4, F7 and F9 items are listed in `review/F3/CHECKPOINT.md`.

## (Superseded night) HISTORICAL STATE — 2026-12-04, late evening (Asia/Dhaka): F3-R1 ready for owner review

**Read first.** Supersedes every section below, including the evening F3 section that follows.

- **F3-R1 (this round):** the F2 active-underline defect is corrected. Cause: `border-transparent` and `border-ink` were applied to the same element, and the later utility (`border-transparent`) won. Three focused tests added. Landscape phones checked at 667×375 and 844×390.
- **Gates (fresh):** lint, format, build and API check pass; test:ci **251/251**; initial bundle 432.02 kB.
- **Finding for the owner:** at 844×390 DISCOVER is not visible on first view; at both landscape sizes the playback control is below the fold. Reported, not fixed; the fix is a design decision.
- **Review:** `D:/Workspace/baked-and-browned-design/review/F3/compare.html`, `review/F3/CHECKPOINT.md`, and the archive `D:/Workspace/baked-and-browned-design/review/BB-F3-Review.zip`.
- **Stage:** F3 and F3-R1 **awaiting final owner visual approval**. Not committed, pushed, PR'd or merged. F4 not started.
- **Owner decisions pending:** approve F3/F3-R1 or list corrections; a short-screen height limit; production publication of the video once packaging and product accuracy are confirmed.
- Work is on `feature/ui-f3-cinematic-hero` in `D:/Workspace/baked-and-browned-ui`, uncommitted.

## (Superseded late evening) HISTORICAL STATE — 2026-12-04, evening (Asia/Dhaka): F3 implemented and verified, awaiting visual approval


**Read first.** This supersedes every section below, including the 10:36 section.

- **Stage:** F3 is implemented and verified locally, **uncommitted**, on `feature/ui-f3-cinematic-hero` in `D:/Workspace/baked-and-browned-ui`. Gates: lint, format, build, api:check pass; test:ci 248/248. **Owner visual approval pending.**
- **Review:** `D:/Workspace/baked-and-browned-design/review/F3/compare.html`, `CHECKPOINT.md`, `F3-hero-and-header.webm`.
- **Next action:** owner approves F3 or lists corrections. Commit, push, PR and merge each need authorization. F4 not started.
- **Owner decisions pending:** the existing F2 underline defect on the active category / Menu item; confirmation of packaging and product accuracy before the video is published.
- **Record for later:** F4 category imagery keyed by actual slugs and replaceable editorial imagery; F5 product photos from API image URLs; F7 image optimisation, caching, performance, bundle size, accessibility, Safari/Android, auth lifecycle, landscape phones; F9 media replacement instructions. Media upload and admin banners are future, not authorised.

- **F2 is closed.** Visual approval granted. PR #49 merged. Squash commit `750cbdb84659e2eb0d74475ef53b04a6aa92e108` is remote `main`. Post-merge CI run 47319283261: all five jobs passed (verified with `gh run view`).
- **F3 is authorized** (owner, 4 Dec), subject to preflight. Preflight passed: the four mockscreens in `D:/Workspace/baked-and-browned-design/mockscreens/F3/` match their hashes; baseline and CI valid.
- **F3 work:** branch `feature/ui-f3-cinematic-hero` from `750cbdb` in `D:/Workspace/baked-and-browned-ui`. Progress and evidence: `D:/Workspace/baked-and-browned-design/review/F3/CHECKPOINT.md`.
- **Not authorized:** commit, push, PR, merge, new dependencies, backend or authentication changes, production data changes, infrastructure, F4. Stop for final F3 owner visual approval.
- **Accepted F3 decisions:** existing 640×360 video unchanged; targeted top and text-side gradients (not a uniform overlay), WCAG AA target; packaging branding inside the video stays for local review only, and **production publication needs owner confirmation of packaging and product accuracy**; mobile framing follows mockscreen 03; Menu, Explore the menu and DISCOVER reach the catalogue; header sticky on the hero view only.
- Preserved, uncommitted, in the main checkout: `CLAUDE.md` and this file.

## (Superseded 2026-12-04 18:30) HISTORICAL STATE — 2026-12-04T10:36:00+06:00 (Asia/Dhaka), end of the F2 session

**Read first.** Verified with read-only commands at 10:36 +06:00. Re-verify before acting: `git status`, `git worktree list`, `gh pr list`, `git ls-remote origin main`.

**Repository (verified 2026-12-04 10:36 +06:00)**
- Main checkout `D:/Workspace/baked-and-browned`: branch `docs/staging-runbook`, HEAD `bd98ce4`. Uncommitted, preserved: `CLAUDE.md` (modified) and `docs/SESSION-HANDOFF.md` (untracked; this file).
- Local and remote `main` = **`91b0745`** (squash merge of PR #48, F1, merged 2026-12-04T03:04:42Z). Main CI on `91b0745`: **success** (run 47256436166; Backend, Frontend, Compose config, Spec consistency, Catalogue loader all success).
- Open PRs: **none**. PR #48: MERGED.
- Worktrees (7): `baked-and-browned` (`docs/staging-runbook`, `bd98ce4`); `-docs` (`docs/zone-configuration-procedure`, `b45aca5`); `-f1` (`security/f1-token-version`, `b327615`); `-f2` (`fix/f2-admin-access-lost`, `e004120`); `-f3` (`fix/f3-readiness-before-db`, `3731568`); `-loader` (`feature/catalogue-loader`, `4a9e246`); **`-ui`** (`feature/ui-f2-header-navigation`, HEAD `91b0745`, **uncommitted F2 work**).
- F2 worktree, exact changes (`git status --short`): modified `frontend/src/app/app.html`, `app.spec.ts`, `app.ts`, `features/catalog/catalog-page.html`, `features/catalog/catalog-pages.spec.ts`; untracked `frontend/src/app/layout/` (9 files: `announcement-bar.ts`, `mobile-drawer.ts`, `search-panel.ts`, `site-header.html`, `site-header.spec.ts`, `site-header.ts`, `storefront-categories.ts`, `storefront-config.ts`, `storefront-config.spec.ts`). Diff summary (tracked files): 5 files, 112 insertions, 56 deletions. No backend, contract, generated client, dependency or lockfile change.
- Not committed, not staged, not pushed. No F2 PR exists.

**Milestones**
- **F0-FINAL:** approved visual specification consolidated (`specification/APPROVED-VISUAL-SPECIFICATION.md`); three distinct original homepage mockscreens verified; all six design conflicts resolved (D1 to D6).
- **F1:** monochrome design foundation complete; Jost typography, self-hosted, OFL-licensed with checksums; 185/185 frontend tests at the time; **actual visual approval granted**; **PR #48 merged** as `91b0745` after green CI. Approved baseline: `91b0745`.
- **F2:** four dedicated mockscreens approved (`mockscreens/F2/`). Initial implementation complete. F2-R1 header corrections complete. Final wording corrections complete. Technical verification accepted. **Final owner visual approval: PENDING. Not granted.** Not committed, pushed or merged. **F3 has not started.**

**F2 implementation (uncommitted; preserve)**
- Premium two-tier desktop header (solid white; `data-header-mode="solid"` marks the F3 boundary).
- Centred text-only wordmark, `BAKED & BROWNED`; single line at 320, 360 and 390 px. Uses a `data-wordmark` attribute, not the unlayered F1 `bb-wordmark` class.
- Single-line desktop category navigation from 768 px: Brownies, Cakes (Signature Cakes), Bomboloni, Cookies (Cookies & Treats), Collections, Menu. Links appear only for API-returned categories.
- Account icon opens a disclosure: Log in / Register when signed out; My Account, My Orders, Log out, and Dashboard for admins when signed in.
- Accessible **Help** control listing configured support: Facebook, My Account, My Orders.
- Mobile navigation drawer: left modal dialog, overlay, close control, scroll lock, focus trap, Escape, route-change dismissal.
- Announcement bar: `DISCOVER OUR SIGNATURE CREATIONS · EXPLORE THE MENU` (one CTA to `/`).
- Expanded search using the existing product-name search (`?q=`, trimmed, 100 characters). No suggestions.
- Collections menu with category loading, empty and error states. Headings: **SHOP BY CATEGORY** (list) and **EXPLORE OUR COLLECTIONS** (tiles). Text-only tiles until approved photography exists.
- Live cart count (`data-testid="cart-link"`).
- Keyboard support and focus restoration (Escape and close return focus to the opening control).
- Reduced-motion support: no animation or transition on header, drawer or panels.
- Minimum 44 px header and drawer touch targets (verified in the browser run).
- Approved search hint: **"Search by product name."** Category-name search is an optional future enhancement; not implemented.
- Approved labels: Help, Collections, Menu, Try again, Loading categories…, Search our creations.
- Catalogue page: one-line change (chips do not read a failed resource) and error wording aligned.

**Verification evidence (previous results, not re-run in this handoff)**
- F1: 185/185 frontend tests.
- Initial F2: 207/207.
- F2-R1: 214/214, plus lint, format, build and API check.
- Final wording corrections: full `test:ci` re-run, 214/214; lint and format pass.
- Build and API check passed during F2-R1.
- Admin before/after (merged baseline `91b0745` against F2-R1, identical data, full page, desktop and mobile; dashboard, orders, payments): **six pairs, zero differing pixels**.
- `data-testid`: **94** non-spec occurrences on `91b0745` (87 distinct), **100** after F2 (92 distinct). No existing identifier or occurrence removed.
- Responsive checks 320 px to 1440 px: no horizontal overflow, no clipped controls, no header or drawer control under 44 px (browser run).
- Reduced-motion verification passed. No unintended console errors reported; the only errors were the intentional 500s and the logout 403 in the local environment.

**Checks performed during this handoff:** read-only Git, GitHub, port and container checks only. No tests were rerun.

**Authentication environment finding (accepted; F7 pending)**
- The refresh 403 (`CSRF_REJECTED`) was reproduced on the merged F1 baseline, served on port 4301, and on F2, served on port 4300. The backend accepts only `app.security.allowed-origins`, which defaults to `http://localhost:4200`. ChildHealth holds 4200, so the Baked & Browned web app ran on other ports.
- The same request with origin `localhost:4200` returned 200.
- No authentication code, security configuration, or backend contract was changed.
- **F7 must verify:** browser login; full page reload; session refresh; server-side logout; and a supported, isolated frontend and backend configuration. **Full browser authentication verification is not complete.**

**Approved design references**
- Specification: `D:/Workspace/baked-and-browned-design/specification/APPROVED-VISUAL-SPECIFICATION.md`.
- Homepage mockscreens (complementary): `D:/Workspace/baked-and-browned-design/mockscreens/` (`BB-approved-design-01.png` 1536×1024, `-02.png` 1448×1086, `-03.png` 1536×1024; distinct).
- F2 mockscreens: `D:/Workspace/baked-and-browned-design/mockscreens/F2/` (`BB-F2-01-Desktop-Header.png`, `BB-F2-02-Mobile-Drawer.png`, `BB-F2-03-Announcement-Bar.png`, `BB-F2-04-Support-Search.png`; each 1448×1086).
- Resolved design conflicts are closed (D1 to D6 and the F2 decisions). Do not reopen them.

**Business decisions (preserved)**
- Intended catalogue groups (merchandising intentions, not confirmed database records): Brownies; Signature Cakes; Bomboloni; Cheesecakes; Brioche & Buns; Artisan Breads; Cookies & Treats; Pound Cake; Swiss Roll.
- Support capabilities: Facebook (existing page); Messenger, WhatsApp, Email and Phone (hidden until verified destinations exist); My Account; My Orders; FAQ and Delivery Information (hidden until approved content and pages exist).
- `review/F2/support-copy-DRAFT.md` is **not approved**.
- No fictional products, prices, offers or contact details. Brand is BAKED & BROWNED, without Dhaka.

**F2 review evidence**
- `D:/Workspace/baked-and-browned-design/review/F2/compare.html` (current report; includes the four mockscreens, baseline, initial and corrected screenshots).
- `D:/Workspace/baked-and-browned-design/review/F2/compare-initial-f2.html` (initial report, kept).
- `D:/Workspace/baked-and-browned-design/review/F2/CHECKPOINT.md`.
- `D:/Workspace/baked-and-browned-design/review/F2/support-copy-DRAFT.md` (unapproved).
- `D:/Workspace/baked-and-browned-design/review/F2/screenshots/` (`after/`, `r1/`, `admin-compare/`, and result JSON files).
- **Disclosure:** some screenshots in `after/` predate the final wording correction. Those in `r1/` for search and collections were recaptured after it. The report discloses this.
- **Next owner action:** upload `D:/Workspace/baked-and-browned-design/review/BB-F2-Review.zip` to ChatGPT for actual visual assessment.
- **Archive (built 2026-12-04 ~10:40 +06:00):** `D:/Workspace/baked-and-browned-design/review/BB-F2-Review.zip`, 9.33 MB (9,786,225 bytes), SHA-256 `6A1698F4924A103F31C6CECB01C958F671BC39BEFC77465A5ADC1F94FFA52072`. 111 entries, all decompress without error, forward-slash paths. Contents: `review-F2/` (the complete F2 review folder) and `reference/` (the four approved F2 mockscreens and the visual specification, unmodified copies). It replaces an earlier archive of the same name that used backslash paths.

**Running services and environment (verified 10:36 +06:00)**
- No Baked & Browned API, web server or verification process is running. Ports 18080 and 4300 and 4301 are free.
- ChildHealth processes hold `127.0.0.1:8080` and `127.0.0.1:4200`. Not inspected, stopped or changed.
- Testcontainers database from the last run has been removed. Docker containers present are ChildHealth only.

**Outstanding approvals**
- Final F2 visual approval (not granted).
- Commit, PR and CI authorization for F2.
- Merge authorization (separate).
- Owner decisions: category photography and mapping; support destinations (Messenger, WhatsApp, Email, Phone); FAQ and Delivery Information copy; the two-row decision is superseded by the one-line desktop navigation, no longer open.

**Exact next action:** owner reviews the F2 visual report and archive, then either approves F2 or lists corrections. Only after explicit approval: commit F2 on `feature/ui-f2-header-navigation`, push and open a PR, then wait for green CI and separate merge authorization. Do not begin F3 before F2 is approved and merged.

**Delivery schedule (target 15 December 2026; Claude Pro subscription ends 16 December)**
- F0-FINAL: completed.
- F1 (monochrome design foundation): completed, visually approved, merged as `91b0745`.
- F2 (header, navigation, announcement, search, support): implemented and verified locally; **final visual approval pending**; not committed.
- F3 (hero video, transparent header over hero, white header after scrolling, hero controls, back-to-top): **not started**.
- F4 (editorial homepage, category photography, collection grid, slider, banners, Our Story content, service strip and footer): not started.
- F5 (catalogue and product detail redesign; duplicate search controls; product images; Taka typography; customisation touch targets): not started.
- F6 (cart, checkout and account presentation; payment states): not started.
- F7 (integrated testing, full authentication lifecycle, accessibility audit, screen reader, Safari and Android, regression): not started.
- F8 and F9: not started.

**Standing rules (unchanged)**
- Do not merge, push, deploy, mark ADRs Accepted, or start the next milestone without explicit approval.
- Never touch ChildHealth resources. No `docker system prune`, volume prune or `compose down -v` without approval.
- Never commit secrets, tokens or passwords.
- B2 (outbound-IP test) remains **BLOCKED and unexecuted**. The other production blockers listed in the sections below remain open.

---

## ★★★★★★★★★★★ (Superseded 2026-12-04 10:36 +06:00 by the HISTORICAL STATE above) HISTORICAL STATE — 2026-12-04 00:18 (system clock, BST; 05:18 in Asia/Dhaka), end of the F1 session

**Read first.** Verified with read-only commands at the time of writing. Re-verify before acting: `git status`, `git worktree list`, `gh pr list`, `git ls-remote origin main`.

**Repository and worktrees (verified 2026-12-04)**
- Main checkout `D:/Workspace/baked-and-browned`: branch `docs/staging-runbook`, HEAD `bd98ce4`, which is merged and kept. Uncommitted, preserved, not committed: `CLAUDE.md` (modified, +5 lines) and `docs/SESSION-HANDOFF.md` (untracked; this file).
- Local `main` = `origin/main` = remote `main` = **`7596c36`** (PR #47 merge). CI on `7596c36`: success (run 45140906889). Open PRs: none.
- Worktrees (7): `baked-and-browned` (`docs/staging-runbook`, `bd98ce4`); `-docs` (`docs/zone-configuration-procedure`, `b45aca5`, clean); `-f1` (`security/f1-token-version`, `b327615`, clean); `-f2` (`fix/f2-admin-access-lost`, `e004120`, clean); `-f3` (`fix/f3-readiness-before-db`, `3731568`, clean); `-loader` (`feature/catalogue-loader`, `4a9e246`, clean); **`-ui`** (`feature/ui-f1-design-system`, base `7596c36`, **19 changes, uncommitted**: 18 modified files plus untracked `frontend/public/fonts/`).
- F1 branch `feature/ui-f1-design-system` has **no commits and no upstream**. Nothing pushed.
- Secret scan of this file: no passwords, tokens or keys found.

**F1 status (summary; the detailed checkpoint is in `D:/Workspace/baked-and-browned-design/review/F1/CHECKPOINT.md`)**
- F0-FINAL: **completed** (decisions approved; see the design specification folder).
- F1 implementation: **completed**, uncommitted in `-ui`.
- F1 technical verification: **passed** (reported on 2026-12-03, not repeated in this handoff). Lint, format:check, test:ci (185/185, 26 files), build and api:check all passed. Initial bundle 335.74 kB → 340.75 kB. All 94 `data-testid` values unchanged, identical before and after. Browser walk, no console errors and no horizontal overflow on the walked pages. Admin isolation: admin dashboard, orders and payments show 0 differing pixels at both sizes (admin order detail, refunds and reconciliation not captured).
- Fonts: Jost 300–600, self-hosted WOFF2 (`frontend/public/fonts/jost/`), SIL OFL 1.1, licence and SHA-256 in `PROVENANCE.md`. **No preload.** Taka sign renders from a system fallback; looks slightly smaller than the digits.
- Verified by the reports, not in this handoff: contrast ratios (ink 19.8:1; muted 6.39:1; warning 7.09:1; unavailable option 4.54:1; field border 3.45:1), focus outline 2 px solid ink, 390×844 and 1440×900 screenshots.
- **Outstanding accessibility and payment-state testing:** header links, option rows and cart "Remove" are under 44 px; no screen reader, automated audit, zoom/reflow, Safari or Android run; manual-transfer panel, late-payment and refund notes, and API-failure states not exercised.
- **Not committed, pushed or merged.** F2 implementation **has not started**.

**Correction, 4 Dec 2026 (documentation only; no source, test or data change)**
- The three mockscreen files supplied earlier were duplicates. Corrected files for 02 and 03 were supplied. All three are now verified as distinct (SHA-256 and dimensions in the checkpoint).
- The reference mapping in `compare.html` replaces the single "03 is primary" rule. Announcement bar: 01. Transparent header: 02. Scrolled header: 01 and 03. Mobile header: 01. Mega menu: 02 and 03. Hero: 02. Tiles: 02 and 03. Desktop slider: 02. Mobile cards: 03. Editorial banner: 02 and 03. Service strip: 01 and 02. Footer and back-to-top: all three.
- The authoritative visual reference is now `D:/Workspace/baked-and-browned-design/specification/APPROVED-VISUAL-SPECIFICATION.md`. Where a mockscreen conflicts with it, the written decision wins. Owner decisions D1 to D6 are recorded there: square tiles; 02 and 03 as photographic mega-menu references with 01 as the collections menu; black service strip with white content on desktop and mobile; hamburger is not a drawer and needs a dedicated F2 mockscreen; no fictional content; Dhaka kept out of brand and packaging. Illustrative names, prices, claims and offers in the images are not approved data.
- **F1 visual approval: GRANTED (4 Dec 2026)**, within F1 scope. Full homepage parity not claimed. F1 committed as `9e77db8` on `feature/ui-f1-design-system`, pushed, and PR #48 opened against `main`. **Not merged.** F2 not started. Deferred items are in `review/F1/compare.html` section A2.
- Earlier "PENDING" statements below are superseded by this entry.
- **Temporary external CI blocker (4 Dec 2026, unconfirmed cause):** no CI run exists for PR #48 head `9e77db8` (0 check runs at 01:12 UTC; the workflow triggers on `pull_request`; Actions is enabled; no branch protection or required checks). GitHub Status reported a degraded Actions incident: investigating from 01:00 UTC, and intermittent errors, timeouts and delays affecting about 2% of runs from 01:06 UTC. This is a plausible explanation, not confirmed. Recheck with `gh run list`/`gh pr checks 48`, or the Actions tab, once GitHub reports the incident resolved. Do not trigger, rerun or create empty commits in the meantime.
- **F1 merge authorisation is withheld until successful CI verification.** F1 implementation and visual approval remain valid. F2 not started.
- **UPDATE (4 Dec 2026, 03:04 UTC): PR #48 merged by owner authorisation** after CI run 47241696043 passed on `9e77db8` (Backend, Frontend, Compose config, Spec consistency, Catalogue loader). Squash merge commit **`91b0745`** on `origin/main` (previously `7596c36`). Branch `feature/ui-f1-design-system` kept, not deleted. The F1 gate is cleared.
- F2 mockscreens present at `D:/Workspace/baked-and-browned-design/mockscreens/F2/` (BB-F2-01 to 04). F2 implementation plan approved; see the plan file under `.claude/plans/`.
- **F2 checkpoint (4 Dec 2026, uncommitted):** branch `feature/ui-f2-header-navigation` created from `origin/main` `91b0745` in `D:/Workspace/baked-and-browned-ui`. Implemented in `frontend/src/app/layout/` (site header, announcement bar, search panel, mobile drawer, category service, config) plus the storefront branch of `app.html`/`app.ts`. Admin header unchanged. Gates passed: lint, format:check, build, api:check, test:ci 207/207 (185 baseline + 22 new). `data-testid` distinct values: 90 on main, 94 now (4 added, none removed). Browser verification and the F2 visual report are next. Not committed or pushed.
- **F2 verified locally (4 Dec 2026, later):** all gates pass (lint, format, test 207/207, build, api:check). Browser checks on fictional data: no overflow, no clipped controls, no header or drawer control under 44 px, Escape restores focus, empty and unavailable category states, admin screens captured. Report: `D:/Workspace/baked-and-browned-design/review/F2/compare.html`; checkpoint: `review/F2/CHECKPOINT.md`; support copy draft (not approved): `review/F2/support-copy-DRAFT.md`. **F2 visual approval pending.** Open: admin pixel comparison against the pre-F2 build; a full-page reload returned 403 from `/api/v1/auth/refresh` (not investigated; check on `origin/main`).
- **Local ports (4 Dec 2026):** ports 8080 and 4200 are held by the ChildHealth project, so Baked & Browned verification ran on 18080 (API) and 4300 (web). Do not stop ChildHealth processes. The verification servers were stopped afterwards.
- **F2 MERGED (4 Dec 2026):** PR #49 squash-merged as `750cbdb` on `main`, from head `258f8f4` (commit "feat(ui): implement premium storefront header and navigation"). Merged tree identical to `258f8f4`. PR CI on `258f8f4` (run 47318299007): all five jobs pass. Post-merge `main` CI run 47319283261 was queued at recording time; result to be confirmed. The UI worktree `D:/Workspace/baked-and-browned-ui` is clean on `feature/ui-f2-header-navigation` at `258f8f4`. No branches or worktrees deleted. **F3 not started; needs separate authorisation.**
- **F2 FINAL VISUAL APPROVAL GRANTED (4 Dec 2026), prior state:** actual visual approval granted within F2 scope; previously accepted temporary limitations remain. Frontend 214/214; six admin pairs with zero differing pixels; no homepage parity or full production readiness claimed. Authorised: commit of the 14 reviewed frontend files on `feature/ui-f2-header-navigation`, push of that branch, and a PR to `main`. **Merge is not authorised.** Deferred refinements (not authorised for implementation): F3 announcement proportions, transparent hero header, white header on scroll, hero pause/play, square back-to-top; F4 category photography, compact collections panel, featured tiles, editorial homepage and support content; F5 search control duplication, mobile filter presentation, product imagery, Taka typography, customisation touch targets; F7 isolated verification, full auth lifecycle, accessibility audit, screen reader, Safari, Android, bundle increase investigation (340.75 kB to 417.01 kB); F8 redundant support links, retry wording, final consistency. The support copy draft remains unapproved; verify cancellation cutoff and product lead-time rules separately.
- **F2-R1 (4 Dec 2026), prior F2 state (superseded on approval):** initial F2 visual approval was withheld; targeted corrections are done on `feature/ui-f2-header-navigation` (base `91b0745`), **uncommitted**. Gates pass, test:ci 214/214. Admin before/after: 0 differing pixels (6 pairs). The refresh/logout 403 is local-environment only (allowed origin is `http://localhost:4200`); it reproduces on the baseline and supersedes the "not investigated" note above, as does the admin comparison. Report and checkpoint: `baked-and-browned-design/review/F2/`. **Final F2 visual approval pending.** Open: search hint wording (search matches product names only); screen reader, audit, Safari, Android. No commit, push, PR, merge or F3 without approval.
- **F2 follow-up decisions (4 Dec 2026):** search hint is "Search by product name." (product-name search only; category search is an optional future enhancement). Approved labels: Help, Collections, Menu, Try again, Loading categories…, Search our creations. Collections headings: SHOP BY CATEGORY and EXPLORE OUR COLLECTIONS. Refresh 403 accepted as a temporary local origin configuration issue (reproducible on the merged F1 baseline); no auth change. **F7 must verify:** browser login, full page reload, session refresh, server-side logout, and a supported isolated frontend and backend configuration. Tests: 214/214 re-run after the wording change. **Final F2 visual approval still not granted.**

**Visual review evidence**
- `D:/Workspace/baked-and-browned-design/review/F1/compare.html`: 91 images, all loaded in the previous verification (confirmed in the earlier check). It includes the three corrected mockscreens uncropped, with a reconciled reference mapping (no single primary reference; see the 4 Dec correction below), desktop and mobile before/after comparisons, component tables, test results, known differences and owner-approval status. Full-size view for each image.
- `D:/Workspace/baked-and-browned-design/review/F1/CHECKPOINT.md`.
- Screenshots: `review/F1/screenshots/before/` and `after/`, with `report.json` and `checks.json`.
- **Final owner visual approval of F1: PENDING.**
- Every future milestone must follow the complete-mockscreen-first review workflow (full approved mockscreens, desktop and mobile comparisons, component excerpts as supplementary evidence, and "not yet implemented" labels for features that belong to later milestones).

**Approved design decisions (preserved; do not change without owner approval)**
- Brand: **BAKED & BROWNED**, without Dhaka in the brand name, logo or collection heading. Delivery information may say Dhaka where accurate.
- Primary visual reference: **Pierre Hermé** (`https://www.pierreherme.com/en/`). Secondary: **Carlo's Bakery** (`https://carlosbakery.com/`), **only** for promotional announcement bars, discount presentation and customer support links.
- Pure white, black and neutral grey interface. Jost typography. The rejected cocoa-and-cream design must not return.
- Transparent desktop header over the hero; solid white header after scrolling; photography-led mega menu; responsive mobile navigation; black customer service strip; white footer; fixed square back-to-top button.
- Collection grid: three large square tiles, then four smaller square tiles, subject to actual catalogue availability.
- Signature product slider: mixed bakery products from the API; five cards on desktop, two on mobile.
- Homepage headings (exact): **THE ART OF INDULGENCE**; **DISCOVER THE WORLD OF BAKED & BROWNED**; **DISCOVER OUR SIGNATURE CREATIONS**.
- Product price presentation: decided at F4 visual approval.
- Hero video: `Baked_and_Browned_hero_smooth_preview.mp4` is owner-approved for initial integration. Do not regenerate it. No more Google Flow generation is required.

**Brand asset inventory (locations, verified 2026-12-04)**
- Mockscreens (approved, corrected 4 Dec 2026): `D:/Workspace/baked-and-browned-design/mockscreens/BB-approved-design-01.png` (1536×1024), `-02.png` (1448×1086), `-03.png` (1536×1024). The three are visually distinct. Full SHA-256 values are in `review/F1/CHECKPOINT.md`. **Superseded:** the earlier inventory had three duplicate files and a "03 is the sole primary reference" designation. Use the reconciled mapping in `review/F1/compare.html` (section B) instead.
- Logo reference (cocoa illustration; no vector): `D:/Workspace/baked-and-browned-design/brand-assets/logo/Baked_and_Browned_logo_reference.png`.
- Product contact sheet (20 items): `D:/Workspace/baked-and-browned-design/brand-assets/products/bb_upload_contact_sheet.jpg`.
- Original product photographs and menus (25 files, 1.jpg–25.jpg): `C:/Users/LAPTOP 2/Downloads/baked & browned/`.
- Original promotional artwork: `C:/Users/LAPTOP 2/Downloads/Baked & Browned Luxury Brownie Box.png` and `Baked & Browned Gift Box Showcase.png`, plus the Google Flow kit (`Baked_Browned_Google_Flow_Asset_Kit/`, asset kit README caution applies).
- Approved hero video: `D:/Workspace/baked-and-browned-design/brand-assets/hero-video/Baked_and_Browned_hero_smooth_preview.mp4`. Verified: 8.375 s, 640×360, H.264, 1,251,012 bytes, **no audio track**, moov first. Owner accepts the resolution for initial integration.
- Category images: `brand-assets/categories/` is **empty**.

**Missing assets and provenance concerns**
- No category images; the API's `Category` schema has no image field, so category images must be static frontend files keyed by slug.
- No approved product photographs for launch. Images 21–24 may be AI-generated, and 22 carries a sparkle watermark. Confirm before any real product is described with them. Images 1–8 are text posters with prices and must not be used as product photos.
- No clean brownie photograph exists in the set. Swiss rolls, muffins, truffles and red velvet have no category yet.
- Product images must be **HTTPS** URLs (`Product.imageUrl`, `@HttpsUrl`, max 2048 characters). No image hosting is decided.
- Support contacts, FAQ and help pages: none exist in the repository.
- No font files existed before F1; Jost is licensed (OFL 1.1) and checksummed.

**F2 input** — saved in full at `D:/Workspace/baked-and-browned-design/specification/F2-INPUT-REPORT.md`. Summary:
- No seeded product catalogue in the repository. The only seed is six inactive delivery zones with no fee (`V3__delivery_zones.sql`).
- Four category **examples** appear in `docs/business-rules.md` (Brownies, Cookies, Pastries, Custom Cakes). These are not approved data and have no slugs in the repository.
- **Nine groups** (Bomboloni, Brownies, Signature Cakes, Cheese Cakes, Brioche & Buns, Artisan Breads, Cookies & Treats, Pound Cake, Swiss Roll) come from the **original menu poster** `Downloads/baked & browned/1.jpg`. They are not repository records and are not approved.
- Existing customer routes, header components (`app.html`, `app.ts`, `catalog-page.html`), supported delivery, cancellation, ordering and payment rules: see the F2 input report.

**Running services (verified 2026-12-04 00:18)**
- No Baked & Browned API, Angular dev server or Java/Node process is running. No process listens on 8080 or 4200.
- The Testcontainers database from the F1 run is gone. No Baked & Browned test container is running.
- ChildHealth containers are running on this Docker engine. They are not Baked & Browned resources and were not inspected or changed.

**Blockers and decisions (preserved)**
- **B2 (outbound-IP test, throwaway VM): BLOCKED and unexecuted.** B1 hosting decision record (2026-11-24) is unchanged; nothing provisioned or purchased.
- Production blockers unchanged: no hosting provider approved; outbound IP unverified; SSL Wireless answers missing; ADR-0018 (SSLCommerz) Proposed and online payment unverified outside the fake gateway; admin MFA not built; checkout load test not done; audit alerting not built; Safari and Android checks not done; ACTIVE product may have no ingredient mapping (business rule open); backup restore drill, two admins, HTTPS domains and secret-store signing key not done.
- New blockers: F1 visual approval; F1 commit, PR and merge authorization; F2 dedicated mockscreen approval; actual catalogue categories and slugs; customer support contacts; announcement wording; real product list, prices and descriptions; approved product photography; category image mapping; product image hosting; remaining accessibility and regression checks.

**Roadmap (dates adjust only if actual progress requires it; deadline 15 December 2026, before the Claude Pro subscription expires on 16 December)**
- F0-FINAL (3 Dec): **completed**.
- F1 (4 Dec), monochrome design system: **implementation completed; visual approval pending**.
- F2 (5 Dec): header, mega menu, mobile drawer, promotions and support. Needs a dedicated mockscreen approval before implementation.
- F3 (6 Dec): cinematic hero and back-to-top.
- F4 (7–8 Dec): complete editorial homepage.
- F5 (9–10 Dec): catalogue and product details.
- F6 (11–12 Dec): cart, checkout and account.
- F7 (13 Dec): integrated testing.
- F8 (14 Dec): final corrections and release review.
- F9 (15 Dec): documentation and handoff.
- **Track C — Catalogue and Brand Assets: proposed, pending owner approval.**

**Standing rules (unchanged)**
- Do not merge, push, deploy, mark ADRs Accepted, or start the next milestone without explicit approval.
- Do not commit the F1 branch without explicit authorization.
- Never touch ChildHealth resources.
- No `docker system prune`, volume prune or `compose down -v` without approval.
- Never commit secrets, tokens or passwords.

**Next recommended action:** the owner reviews `review/F1/compare.html` and either approves F1 or lists corrections. Then decide whether to authorize the F1 commit and PR. Only after that, and after a dedicated F2 mockscreen approval, start F2. The continuation prompt is at `D:/Workspace/baked-and-browned-design/specification/NEXT-SESSION-PROMPT.md`.

---

## ★★★★★★★★★★ (Superseded 2026-12-04 by the HISTORICAL STATE above) CLARIFICATION — 2026-11-24 (historical; read this first, then the 2026-11-23 section below)

Verified read-only at the start of 2026-11-24, and after one scoped cleanup. Historical sections are kept as written.

**Repository (verified)**
- Current branch: `docs/staging-runbook`. HEAD: `bd98ce4`.
- Local `main` = `origin/main` = **`7596c36`**. Local `main` is not checked out.
- Open PRs: **none**. Main CI on `7596c36`: success.
- Uncommitted, unchanged: `CLAUDE.md` (+5 lines) and `docs/SESSION-HANDOFF.md` (untracked).
- Six worktrees preserved: `baked-and-browned` (`docs/staging-runbook`), `-docs` (`docs/zone-configuration-procedure`), `-loader` (`feature/catalogue-loader`), `-f1` (`security/f1-token-version`), `-f2` (`fix/f2-admin-access-lost`), `-f3` (`fix/f3-readiness-before-db`).

**Local services (correction)**
- The 2026-11-23 section says the API and web app were running at the end of that session. **They are no longer running.** Nothing listens on 8080 or 4200.
- The recorded PIDs **`23816`** (API) and **`17432`** (web) are **no longer active**. Do not use them.
- The throwaway Testcontainers database `magical_galileo` (port 59158) had exited. It has now been removed (see below).

**Docker (verified)**
- Docker engine is running (29.5.3). No containers from this Baked & Browned session are running.
- Remaining containers, none ours to change: `childhealth-demo-postgres-1` and `childhealth-demo-redis-1` (**running**, another project, not present earlier in this session); `bb-loader-ci-sim`, `bb-loader-verify-postgres-1`, `bb-explain-check`, `sad_edison` (all exited, not ours to remove without approval).
- One dangling anonymous volume from `magical_galileo` remains. It is not removed (see below).

**Targeted cleanup (2026-11-24, one container only)**
- Verified before removal: exited (code 255); Testcontainers label with session `44459827-…` matching this run's Ryuk container; image `postgres:17.12-alpine`; database and user `test` (fictional seed data only); its single anonymous volume used by no other container; no published ports.
- Removed with `docker rm magical_galileo` (no `-v`, no prune). No other container, image, network or named volume was touched.
- **Still present:** the anonymous volume `94f012ff…` (dangling). Removing it needs separate approval.

**Track A — Premium storefront redesign (not started)**
1. Reference intake (references, brand assets, must-have sections, devices, accessibility level). Waiting for the user.
2. Design system (tokens, typography, colour, spacing; the current app has none beyond Tailwind defaults).
3. Cinematic hero homepage.
4. Product discovery (catalogue browsing, filtering, product cards).
5. Cart and checkout UX.
6. Responsive and accessibility verification (phone width, Safari, Android, contrast).

**Track B — Production infrastructure (no decisions made)**
1. Hosting provider selection (decision needed: provider, region, VM size, account owner, backup destination).
2. Outbound IP verification (live test on a throwaway Droplet, after the provider decision).
3. SSL Wireless clarification (draft email written, **not sent**; answers needed on IP whitelisting and changes, sender ID, BTRC, onboarding, credentials, pricing).
4. SSLCommerz integration and real payment verification (ADR-0018 still Proposed; sandbox run not done).
5. Payment failure and recovery (the `fail` and `lost` scenarios not verified).
6. Admin MFA (not built; launch gate).
7. Security, backups and production readiness (restore drill, two admins, HTTPS domains, secret-store signing key, alerting on audit events, checkout load test, real Safari and Android checks).

**Production blockers (preserved)**
- No hosting provider selected. Outbound IP stability unverified.
- SSL Wireless answers missing. SMS unproven in production.
- ADR-0018 (SSLCommerz) Proposed. Online payment unverified outside the fake gateway.
- Admin MFA not built. Checkout load test and audit alerting not built.
- Real Safari and Android checks not done.
- Open business rule: an ACTIVE product can have no ingredient mapping.
- Backup restore drill, two admins, HTTPS domains, secret-store signing key: not done.

**Next recommended task (needs approval, none started)**
- Track B first: the hosting provider decision. It unblocks the outbound-IP test and the SSL Wireless email.
- Track A can start as soon as the user supplies the reference intake.

---

## B1 hosting decision record — 2026-11-24 (planning only; nothing purchased or provisioned)

**Status:** the recommendation was approved **for planning only**. No account, VM, email or purchase exists. Items 5 and 6 below still need separate approval. The full report is the session plan file `C:\Users\LAPTOP 2\.claude\plans\pasted-content-id-6f24-act-as-goofy-quokka-of-b6f9f25f-e617-43b4-a7d7-cebd23de15f5.md` (outside the repository; may be cleared).

**Recommendation (not a final purchase decision)**
- Option A on **DigitalOcean Singapore (SGP1)**: one 2 vCPU / 4 GiB Droplet, Docker Compose (proxy, static frontend, API, PostgreSQL 17), a **Reserved IP** for the SSL Wireless allowlist, and independent off-site encrypted backups (Cloudflare R2 or Backblaze B2).
- Estimated **$24.15/month core, $28.95 with optional DigitalOcean weekly backups** (about ৳2,967 to ৳3,557 at the stale planning rate ৳122.85/USD, dated 9 July 2026). The SGP1 price is **unverified**; $24.00 is the global list price (verified 2026-11-23 and 2026-11-24).
- Option B (app VM plus managed PostgreSQL) is about $33–37 and exceeds the $30 target. Option C (separate frontend hosting) conflicts with the same-origin cookie design and is rejected.
- Why DigitalOcean: its docs are the only ones that explicitly describe outbound traffic leaving through a reserved IP, and they state that a rebuild retains the Droplet IP. Hetzner, Lightsail and Vultr docs do not say whether a reserved, static or floating IP becomes the outbound source.

**Verified (official pages, 2026-11-24)**
- DigitalOcean: Basic 4 GiB / 2 vCPU / 80 GiB at $24.00; Reserved IP free when assigned, $5/month unassigned; backups 20% (weekly) or 30% (daily); snapshots $0.06/GB; free stateful cloud firewall; rebuild retains the IP; resize IP behaviour **not stated**; the reserved-IP route change is lost on reboot unless persisted.
- Lightsail: $24 for 4 GB / 2 vCPU; Mumbai gets half the transfer; static IP free while attached; outbound use of the static IP **not found**.
- Hetzner: CPX22 Singapore €26.99 excl. VAT; Primary IPv4 €0.50, Floating IPv4 €3.00; outbound source **not found**; object storage **not in Singapore**; no managed PostgreSQL.
- Vultr: pricing pages returned HTTP 403, so Vultr is **unverified**.
- SSL Wireless docs: the request IP must be whitelisted in the ISMS Plus portal (error 4003). IP-change policy, sender ID, BTRC and onboarding are **not documented**.
- SSLCommerz docs: an IPN listener and Order Validation API are required. A summarised page says the refund API needs your public IP registered at the live system. That is **unverified**.

**Not verified / open**
- Outbound source IP on every provider (needs the live test). SGP1 price. MFA support for all four providers. Whether a Bangladeshi business can pay a USD invoice by card. SSL Wireless and SSLCommerz onboarding answers. Whether the repo's refund flow calls the SSLCommerz refund API.
- Latency: one sample from this laptop on 2026-11-24 (about 41–44 ms to Mumbai endpoints, 55–62 ms to Singapore endpoints, DigitalOcean not measured). Treat as an assumption.

**Approval status**
1. DigitalOcean Singapore as launch provider: **approved for planning only**, not as a purchase.
2. VM size 4 GiB and the $30 budget ceiling: pending.
3. Option A for launch with a move to Option B later: pending.
4. Cloud account owners and payment method: pending.
5. Throwaway-VM egress test (estimated under $1): **needs separate approval**.
6. Sending the SSL Wireless and SSLCommerz emails: **needs separate approval**; drafts are not sent.
7. Backup provider, retention, RPO 24 h and RTO 4 h targets: pending.
8. Domains and DNS owner: pending.
9. Whether admin MFA, alerting and a load test gate launch: pending.

**Next milestone (proposed, not started):** B2, egress proof and vendor clarification. Then B3, deployment artifacts (Dockerfile, production Compose, proxy configuration, backup scripts) as separate approved changes. Track A (storefront redesign) remains independent and waiting for the reference intake.

---

## ★★★★★★★★★ (Superseded 2026-12-04) HISTORICAL STATE — verified 2026-11-23, end of session (historical; see the 2026-12-04 HISTORICAL STATE at the top)

**Verified at the end of this session** (`git status`, `git branch -vv`, `gh pr list`, `gh run list --branch main`). Re-verify before acting.

**Repository position**
- `origin/main` = local `main` = **`7596c36`** (merge of PR #47). Local `main` was fast-forwarded this session by moving only the ref, with an old-value guard. The checkout was not switched. Completed.
- **Open PRs: none.** Main CI on `7596c36`: **success** (run 45140906889).
- Active checkout: `D:/Workspace/baked-and-browned`, branch `docs/staging-runbook` at `bd98ce4` (merged, kept). The app code on it matches `main`; the only differences are docs.
- Uncommitted, by design: `CLAUDE.md` (+5 lines, the pointer to this file, already present) and `docs/SESSION-HANDOFF.md` (untracked). Do not commit without approval.

**Completed this session (no PRs, no commits)**
1. Local `main` synchronised to `origin/main` (ref move only, nothing else touched).
2. Hosting research, read-only. Results below. No purchase, no account, no provisioning.
3. Local development run, read-only on the repository. Smoke check of all customer and guarded routes, and an end-to-end online checkout on the fake gateway. Details below.
4. This handoff update.

**Hosting research (proposed, nothing approved)**
- **DigitalOcean Singapore** is the preferred candidate, not an approved purchase.
  - Basic 2 vCPU / 4 GiB / 80 GiB: **$24.00/month** on the official pricing page (VERIFIED). The page gives no Singapore-specific price (UNVERIFIED for SGP1). Confirm in the console.
  - Reserved IPv4: **free while assigned**; **$5.00/month when unassigned** (VERIFIED, pricing details page).
  - Backups: 20% (weekly) or 30% (daily) of Droplet price (VERIFIED). Snapshots: $0.06/GB/month (VERIFIED).
  - Outbound via a reserved IP is documented. The route change is lost on reboot unless the OS network config is persisted (VERIFIED).
  - **UNVERIFIED:** whether a standard Droplet's own IPv4 is its outbound source by default (implied by the docs wording, not stated). Persistence across reboot, resize, power-off, rebuild and snapshot restore is also unverified. A live test is required before relying on it.
- **Hetzner Cloud Singapore**: CPX22 (2 vCPU / 4 GB / 80 GB NVMe, 1 TB traffic) at **€26.99/month excl. VAT** for SIN1 (VERIFIED on the official regular-performance page). Primary IPv4 €0.50/month (VERIFIED). No USD price found. Outbound IPv4 behaviour **not stated** in Hetzner docs. The Regular Performance page marks products "currently unavailable"; this may be template text.
- **ZenorBD (Dhaka BDIX)**, BDIX VPS 2 Core: 2 vCPU / 4 GB / 50 GB NVMe, 2 TB BDIX, 1 dedicated IPv4, **৳1,500/month** (on the live catalogue, VERIFIED). VAT, international bandwidth, backups and payment methods **not found**. Refund policy (7 days) and ToS are linked but were not read.
- **DianaHost**: its official page returned placeholder text only. Its price (৳3,499) is UNVERIFIED (search snippet).
- Decision still needed: provider, region, VM size (start at 4 GB), account owner, backup destination.

**Off-site backup options (verified on official pricing pages, for about 20 GB)**
- Backblaze B2: $6.95/TB/month, first 10 GB free, free egress up to 3× stored data. Estimate about $0.07 to $0.14/month.
- Cloudflare R2: $0.015/GB-month, 10 GB free, zero egress. Estimate about $0.15/month. Singapore or residency options not verified.
- Wasabi: $7.99/TB/month, **1 TB minimum billed** and 90-day minimum storage. Estimate about $7.99/month.
- AWS S3 Singapore: storage rate **not found**.
- The backup must not be stored only on the same provider.

**SSL Wireless (ISMS Plus API v3 docs read, VERIFIED)**
- Each request needs `api_token` and `sid`. Secure OTP uses a secret key from the ISMS Plus portal.
- Request IP **must be whitelisted** in the portal. Error 4003 otherwise.
- **Not answered by the docs:** how an IP is added and how long it takes; whether it can change after activation; sender ID approval; BTRC or licensing; onboarding and contract terms.
- A draft email to SSL Wireless is written (in the session's conversation, not saved in the repo). It has **not been sent**. The business owner must approve it.

**Local development run (this session, local only)**
- Docker Desktop was not running at the start. I started it (engine 29.5.3). No container was stopped or removed.
- Containers present and **not ours to touch**: `bb-loader-ci-sim`, `bb-loader-verify-postgres-1`, `bb-explain-check`, `sad_edison` (all exited). The ChildHealth project's containers were not present on this engine.
- **Running at the end of this session** (ephemeral; stop by PID only):
  - API, Spring Boot dev profile, PID `23816`, `http://localhost:8080`. Throwaway Testcontainers PostgreSQL `magical_galileo` on `localhost:59158`, plus Ryuk. All 17 migrations applied. Health UP.
  - Angular dev server, PID `17432`, `http://localhost:4200`, proxies `/api` to 8080.
- Seed data (fictional, throwaway database only): product "Fudge Brownie Box" (৳1,250), zone DHANMONDI (৳60), a slot two days ahead.
- Verified in Chrome (Playwright, outside the repo): `/`, `/products/fudge-box`, `/cart`, `/register`, `/login` load with no console errors and no failed API calls. `/checkout`, `/orders`, `/account`, `/admin/orders` and `/dev/fake-gateway` redirect to `/login` when signed out. Unknown routes show "Page not found".
- End-to-end online checkout (fake gateway, no real payment): order `BB-20261123-000001` **CONFIRMED**; payment **SUCCEEDED** for ৳1,310.
- **Not verified:** the admin dashboard (no admin account provisioned), the `fail` and `lost` payment scenarios, Safari, Android, phone-width layout.
- Design review (read-only): Tailwind 4 defaults, no custom theme tokens, neutral stone palette with an amber accent, no footer. Redesign **not started**; it needs the reference intake from the user.
- Screenshots are in the session scratch folder, outside the repository (`scratchpad\shots`). They may be cleared.

**Tests and CI**
- No backend or frontend test suite was run this session. The last recorded results are in the sections below.
- Main CI on `7596c36`: success.

**Worktrees** (all clean; none removed; `git worktree list`)
- `D:/Workspace/baked-and-browned`: `docs/staging-runbook` at `bd98ce4`. Has the two uncommitted files above.
- `D:/Workspace/baked-and-browned-docs`: `docs/zone-configuration-procedure` at `b45aca5` (PR #47 merged, kept).
- `D:/Workspace/baked-and-browned-loader`: `feature/catalogue-loader` at `4a9e246` (PR #46 merged, kept).
- `D:/Workspace/baked-and-browned-f1`, `-f2`, `-f3`: merged PRs #36, #37, #38, kept.

**Open issues and known risks**
- Hosting: no provider chosen. Outbound IP stability is unverified on every provider. A live test is needed before any SSL Wireless whitelisting.
- SSL Wireless: IP-change policy, sender ID, BTRC and onboarding are unanswered. SMS remains unproven in production.
- ADR-0018 (SSLCommerz) still Proposed. Online payment is **unverified** outside the fake gateway.
- Admin MFA not built (launch gate). Checkout load test not done. Alerting on audit events not built.
- The API allows an ACTIVE product with no ingredient mapping (business-rule question).
- Real Safari and Android checks not done.
- Other items from the earlier risk list still apply: login rate limit, PATCH replaces the whole zone record, no version column on delivery zones.

**Next recommended task (needs approval, none started)**
1. **Hosting decision** (provider, region, VM size, account owner), then the live outbound-IP test on a throwaway Droplet, described in the readiness checklist.
2. SSL Wireless questions: send the approved draft email, and record the answers.
3. SSLCommerz sandbox run (ADR-0018), if online payment launches.
4. Admin MFA design.
5. Frontend redesign: only after the user supplies the design-reference intake (references, brand assets, must-have sections, devices).

**Standing rules** (unchanged)
- Do not merge, push, deploy, mark ADRs Accepted, or start the next task without approval.
- Never touch the ChildHealth project's containers, ports or volumes.
- Never open the unredacted QA screenshot branch `qa/full-application-verification`.
- No `docker system prune`, volume prune or `compose down -v` without approval.
- Never commit secrets, tokens or passwords.

---

## ★★★★★★★★ (Superseded) HISTORICAL STATE — verified 2026-11-23 after PR #47

**Verified against GitHub and the local checkout when this section was written.** Re-verify before acting (`git status`, `git branch -vv`, `gh pr list`, `gh run list --branch main`).

**Repository position**
- `origin/main` = **`7596c36`** (merge of PR #47). Main CI on `7596c36`: **success** (5 jobs).
- **Open PRs: none.**
- **Local `main` ref is `6dd2360`, six commits behind `origin/main`.** Not fast-forwarded. Fast-forwarding needs approval.
- Main checkout: `D:/Workspace/baked-and-browned`, branch `docs/staging-runbook` at `bd98ce4` (PR #45, merged; branch kept). Its uncommitted files are described below.

**Completed and merged (this session)**
- **PR #47** (`7596c36`, head `b45aca5`): documentation for configuring the six shipped delivery zones by hand. Staging runbook section 7 step 6 and section 12 item 2; `launch-readiness.md` section 3 approval checklist, with blank approver and reviewer name and date fields; loader README procedure with the re-read, read-back, customer-list, `DELIVERY_ZONE_UPDATED` audit and DRIFT stop steps, and the concurrency caveat.
- **PR #46** (`7d9b4d1`, head `4a9e246`): catalogue, zone and slot loader through the admin API, create-only, stdlib Python, under `tools/catalogue-loader/`. Includes a dedicated CI job, Python 3.11, with mypy `--strict`, unit tests and TLS tests, and fails if any test is skipped.
- **PR #45** (`6dd2360`): staging runbook (HTTPS, prod profile).
- **PRs #36, #37, #38** (`abb280c`, `4b09c4d`, `4fbb87b`): F-1 token version, F-2 admin access lost, F-3 readiness before the database. Merged 2026-11-21.
- **PRs #39 to #44**: ADR acceptances (0031, 0032, 0030, 0028, 0029, 0023 to 0025), the readiness refusals and session-bound tokens. Merged 2026-11-21 and 2026-11-22. See the history sections below.

**Tests and CI**
- **Main CI on `7596c36`:** success. Backend, Frontend, Compose config, Spec consistency, Catalogue loader (Python 3.11).
- **Loader, verified:** 119 tests on Python 3.11.18 (CI, Linux runner, OpenSSL 3.0.13) with zero skipped; mypy `--strict` clean on 19 files. The same suite passes on Windows with Python 3.14, with 2 POSIX-only skips.
- **Loader, real backend (local, Windows, isolated environment):** 90 recorded checks, all PASS. Authentication, response formats, pagination including archived products, Dhaka slot boundaries, dry run with zero writes, apply and second-apply counts, drift without overwrite, 409 and 422 handling, partial-failure recovery, redaction, TLS against the real API through a forwarder, and an expired token. Some entries are local tests or simulations, not real-backend runs. The PR description separates them.

**In progress**
- Nothing is actively being edited.
- Verification processes are still running (see "Running processes" below).

**Proposed, not approved**
- Configuring any real delivery zone, fee or minimum order. Requires the business approval checklist. Names and dates are blank.
- An automatic "adopt unconfigured zone" step for the loader. Decided **not** to implement. The manual procedure is the chosen route.
- Fast-forwarding the local `main` ref to `origin/main`.
- Removing the verification containers, processes and worktrees.
- A Dockerfile and staging Compose file. Deferred until the hosting provider is selected.

**Open issues and known risks**
- **Shipped delivery zones:** the six seeded zones (DHANMONDI, MOHAMMADPUR, MIRPUR, UTTARA, GULSHAN, BANANI) are inactive with no fee. The loader cannot configure them (create-only, reports DRIFT). Configure by hand, per the runbook.
- **No version column on `delivery_zones`, and no ETag in the API.** A concurrent change between a read and a write is overwritten without an error. The procedure re-reads immediately before the PATCH, but this narrows the window and does not remove it.
- **PATCH replaces the whole record.** An omitted field is reset (`minOrderAmount` to null, `sortOrder` to 0).
- **Near-duplicate zone names are accepted.** Uniqueness is exact and case-sensitive (`Dhanmondi Area` next to `Dhanmondi`).
- **The API allows an ACTIVE product with no ingredient mapping** (verified). A business-rule question to resolve before launch.
- **Login rate limit:** 10 per 5 minutes per IP. Staff sharing one public IP will share the limit. A loader run longer than the 15-minute token lifetime will exit 3 partway through.
- **Dhaka time zone** is a fixed UTC+06:00 in the loader. Checked against the JDK 25 zone rules on 2026-11-23. Must change if Bangladesh reintroduces daylight saving time.
- **TLS:** the loader was checked against a local forwarder with a test CA on Windows, not a production certificate chain or proxy. macOS has not been tested.
- **POSIX credential-file permissions:** verified on Linux (container, Python 3.11) and in CI. Windows has no equivalent check.
- **ADR-0018 (SSLCommerz):** still Proposed. The sandbox contract run is not done, and the high-risk rule is undecided. Online payment is **unverified**.
- **ADR-0027 (SSL Wireless SMS):** still Proposed. Needs the account, the token, IP whitelisting and one approved real message.
- **ADR-0026 (key-bound refresh tokens):** future work.
- **Admin MFA:** not built. A launch gate. When it lands, password login for admins will stop working.
- **Checkout load test:** not done.
- **Alerting on audit events:** not built. The checklist item is unchecked.
- **Catalogue products and delivery slots:** no decision on who loads them or how. The loader can create them.
- **Hosting:** provider not selected. Dockerfile and staging Compose deferred.
- **Re-check the per-request session query with EXPLAIN** on the staging database at realistic volume (ADR-0032 amendment).

**Uncommitted changes in the main checkout** (preserve; do not commit without approval)
- `CLAUDE.md`: 5 added lines, a pointer to this handoff. Not on `origin/main`.
- `docs/SESSION-HANDOFF.md`: this file. Untracked, by design.

**Worktrees** (all clean; none removed)
- `D:/Workspace/baked-and-browned`: main checkout, `docs/staging-runbook` at `bd98ce4`. Has the two uncommitted files above.
- `D:/Workspace/baked-and-browned-docs`: `docs/zone-configuration-procedure` at `b45aca5`. PR #47 merged. Kept.
- `D:/Workspace/baked-and-browned-loader`: `feature/catalogue-loader` at `4a9e246`. PR #46 merged. Kept. Holds git-ignored build output in `backend/target`.
- `D:/Workspace/baked-and-browned-f1`: `security/f1-token-version` at `b327615`. PR #36 merged. Kept.
- `D:/Workspace/baked-and-browned-f2`: `fix/f2-admin-access-lost` at `e004120`. PR #37 merged. Kept.
- `D:/Workspace/baked-and-browned-f3`: `fix/f3-readiness-before-db` at `3731568`. PR #38 merged. Kept.

**Running processes and containers** (verification leftovers, all fictional data)
- Docker Desktop engine: running.
- Container `bb-loader-verify-postgres-1` (Compose project `bb-loader-verify`, volume `bb-loader-verify_postgres-data`, `127.0.0.1:55432`). Owned by the verification work, labelled `bb.verify.owner`.
- Container `bb-loader-ci-sim` (`python:3.11-slim`, labelled). Used for the Linux checks.
- Spring API, PID `23192`, `127.0.0.1:18080`, dev profile, on the isolated database.
- Recording proxy, PID `19220`, `127.0.0.1:18081`.
- **Not ours, leave alone:** containers `bb-explain-check` and `sad_edison` (exited). The `ChildHealth` project shares this Docker engine. Do not touch it.
- Scratch files, including fictional test credentials, are in the session scratch folder (`verify/secrets`). They are not in the repository.

**Next recommended task**
- **Decide the next priority** with the user. Options, in the order I'd recommend:
  1. **Hosting provider selection.** It unblocks the Dockerfile and staging Compose draft, and the fixed egress IP that SSL Wireless needs. Decision needed.
  2. **SSLCommerz sandbox contract run (ADR-0018).** Needs sandbox store credentials from the user. Required only if online payment launches.
  3. **SSL Wireless account (ADR-0027).** Needs the account, token and IP whitelisting from the user.
  4. **Admin MFA design.** A launch gate, not yet built.
- **Approval status:** none granted. Stop and ask before any of the above.
- **Cleanup** (stopping the verification processes and containers, removing the worktrees, fast-forwarding local `main`): needs approval.

**Standing rules** (unchanged)
- Do not merge, push, deploy, mark ADRs Accepted, or start the next task without approval.
- Never touch the `ChildHealth` project's containers or volumes.
- Never open the unredacted QA screenshot branch.
- No `docker system prune`, volume prune or `compose down -v` without approval.
- Never commit secrets, tokens or passwords. Fictional test values are allowed only in tests.

---

## ★★★★★★★ (Superseded) HISTORICAL STATE — verified 2026-11-22 after PR #45

**Verified against GitHub and the local checkout at this time:**
- **`origin/main` = `6dd2360`** (PR #45, squash-merged 2026-11-22 09:59Z). **Main CI on `6dd2360`: success.** **Open PRs: none.**
- **Local checkout:** branch `docs/staging-runbook` (`bd98ce4`, merged, kept). **Local `main` is still at `1110641`, behind `origin/main`** (not synced; needs approval to fast-forward).
- **Uncommitted, by design:** `CLAUDE.md` (modified) and `docs/SESSION-HANDOFF.md` (untracked, this file). Nothing else.
- **Worktrees (kept):** `baked-and-browned-f1` (`security/f1-token-version`), `-f2` (`fix/f2-admin-access-lost`), `-f3` (`fix/f3-readiness-before-db`). All feature branches are kept; none deleted.
- **Docker:** the daemon answers again (probed with a timeout of 8 s). My leftover container `bb-explain-check` is still present (Exited); `sad_edison` is stopped and is not mine. Neither was removed. Backend integration tests can be run locally again (not rerun this session).

**Completed (merged):**
- **PR #45, `docs/staging-runbook.md`** (documentation only, 157 lines, 12 sections): what staging is for and cannot prove; what the repo provides and lacks; prerequisites; configuration; build; proxy requirements; start order; 15 verification checks; backup and restore drill; rollback; recording results; open decisions. Linked from `README.md` and `docs/launch-readiness.md`. No code, schema or configuration change.
- Earlier this session: PRs #39 to #44 (see the section below).

**Proposed / open, nothing started or approved:**
1. Sync local `main` to `origin/main`, and optionally `docker rm -f bb-explain-check`.
2. **Decisions the runbook raises (the user's):** how to prove online payment on staging (`prod` refuses the SSLCommerz sandbox); how the catalogue, delivery zones and slots get loaded (admin API only, no admin screens); whether admin MFA, alerting and a checkout load test gate launch; whether to add a Dockerfile and staging compose to the repo.
3. **Launch blockers needing the user and outside parties:** SSL Wireless account, fixed egress IP and one approved real SMS (hard blocker: `prod` refuses to start without the SMS adapter); SSLCommerz account and the ADR-0018 decision; HTTPS domains and the secret store; real Safari and Android checks; backup and restore drill; delivery zones and fees; two ADMINs; audit-event alerts; ADR-0027 acceptance.
4. ADR-0018, ADR-0026 and ADR-0027 remain Proposed. ADR-0028 to ADR-0032 are Accepted.

**Known risks:** the per-request session probe plan was measured on PG18 with synthetic data, so recheck it on staging at realistic volume; the login rate limit (10 per 5 minutes per IP) can bite if staff share one public IP; PR #43's backend tests were verified by CI only.

**Standing rules:** do not merge, push, deploy or mark ADRs Accepted without approval; never touch the ChildHealth project (its containers share Docker); never open the unredacted QA screenshot branch; no `docker system prune`, volume prune or `compose down -v`.

(The sections below are history. Where they disagree with this one, this one wins.)

## ★★★★★★ (Superseded) HISTORICAL STATE — verified 2026-11-22 after PR #44

**Verified against GitHub and the local checkout at this time:**
- **`origin/main` = local `main` = `1110641`** (PR #44, squash-merged 2026-11-22 08:24Z). Local `main` was fast-forwarded and is checked out.
- **Main CI on `1110641`: success** (backend, frontend, compose config, spec consistency).
- **Open PRs: none.**
- **Kept branches** (pushed and merged, not deleted): `docs/f4-adr-wording`, `fix/readiness-all-refusals`, `security/session-bound-access-tokens`, `docs/accept-adr-0032`, `fix/session-probe-single-lookup` (`e7c639b`) and `docs/launch-readiness-v17` (`4c72158`).
- **Uncommitted, by design:** `CLAUDE.md` (modified) and `docs/SESSION-HANDOFF.md` (untracked, this file). Nothing else.
- **Latest small change: PR #44** corrected `docs/launch-readiness.md` (database row) from "V1–V15" to "V1–V17". Documentation only.

**Latest completed task: PR #43, per-request session probe (ADR-0032 amendment).**
- **Finding (EXPLAIN ANALYZE, BUFFERS on a throwaway PostgreSQL 18.1 with synthetic data: 100,000 customers, 30,000 sessions, about 1.44M token rows, 1% of sessions 2,400 to 2,900 tokens long, 60% revoked):** the session-live query merged in #41 did not give one index probe. With `r.user_id = users.id` inside the `EXISTS`, the planner ANDed `idx_refresh_user` and `idx_refresh_family_active` and read about 2,880 entries from each index for a long live session (0.27 ms warm, 0.84 ms cold).
- **Fix:** `AccountStateJwtConverter` now finds a live token of the session by id alone (`LIMIT 1`) and compares its owner afterwards. One probe of the V17 partial index, about 0.1 ms warm. No migration. Same meaning, checked against the real V1 to V17 migrations (own live session true; another account's, revoked and unknown sessions false; old and new query agreed on all 8 combinations). CI on the PR ran the full backend suite and passed. A composite `(family_id, user_id)` partial index gave the same plan but needs a migration, so it was not adopted.
- **Other numbers (all in the ADR-0032 amendment):** V17 makes revoked long sessions about 0.2 ms against 0.9 ms warm and 3 ms cold without it, and about 2.6 times faster under load. Logout of a 2,900-token session 66 to 73 ms with the index, 77 to 87 ms without. One refresh insert differs by about 0.1 ms. The check adds roughly 0.1 to 0.2 ms warm per authenticated request.
- **Limits:** PG18 instead of PG17; synthetic data; an unlogged table; a busy laptop, so absolute numbers are noisy and plan shapes are the reliable part. **Recheck the plan on the real staging database once it has realistic volume.**
- **Local test caveat:** the backend integration tests could not run locally for this change (Docker was unresponsive); CI was the verification.

**Pre-launch engineering checks (no repository changes beyond the above):**
- **Flyway drift:** `docs/launch-readiness.md` said "V1–V15"; the latest is V17. **Fixed and merged in PR #44** (`1110641`).
- **Deployment artifacts, inventory:** present are `infra/docker/compose.yaml` (local PostgreSQL 17.12 only, bound to localhost), `infra/docker/.env.example` and `.github/workflows/ci.yml` (build, test, lint, spec check, `compose config`; publishes nothing). **Missing:** a Dockerfile or image build, an image publish or deploy workflow, reverse proxy and TLS config, a production compose or runtime manifest, backup and restore scripts, secret-store wiring, process supervision, and a documented prod startup order. Facts that shape a runbook: Java 25 and the `spring-boot-maven-plugin` are present; the frontend is a static `ng build` that must be served on the same origin as `/api`; health probes are on (`/actuator/health`); a single API instance is assumed.
- **Staging runbook outline (proposal only, not written):** (1) prerequisites: an HTTPS subdomain, a fixed egress IP for the SSL Wireless allowlist, a secret store (JWT key, DB password, SMS token, SSLCommerz sandbox credentials), a PostgreSQL 17 volume, a private proof volume; (2) build an API image (Java 25) and the frontend static assets, version-pinned, non-root, with health checks; (3) a TLS reverse proxy serving the assets and forwarding `/api`, the API on the `prod` profile so the ADR-0030 readiness check validates the configuration; (4) startup order: database, API (Flyway V1 to V17), proxy, then a health smoke test; (5) verify on staging: `Secure` same-origin cookies, the two-tab logout check, one approved real SMS, Safari and Android checks, the launch-day smoke test; (6) a backup and restore drill for the database and proof volume together; (7) rollback notes (V17 is additive and the previous release is compatible). Decision pending: documentation only, or a Dockerfile and staging compose draft in the repo.

**Environment problems to know about (machine, not the application):**
- **Docker Desktop's daemon was unresponsive** from about 12:20 to at least the time of this note (probes time out). It hung while a large synthetic load filled the host disk (the disk was 99% full, 1.6 GB free; it is now 7.8 GB free after I deleted my own scratch data). It was not restarted by me, because other projects' containers share this machine. **Backend integration tests (Testcontainers) cannot run locally until Docker answers**; CI is the fallback.
- **A leftover container of mine, `bb-explain-check` (postgres 17.12), is still in Docker** from the first benchmark attempt and could not be removed while the daemon hung. Remove it with `docker rm -f bb-explain-check` once Docker answers. A stopped container `sad_edison` also exists; it is not mine.
- **Scratch folder:** the session scratch folder has been wiped more than once; my benchmark scripts and logs are in `scratchpad\explain` (outside the repository) but may be cleared. The scratch PostgreSQL clusters I started (ports 54329 and 54330) are stopped and their data deleted. The user's own PostgreSQL 18 service on port 5432 was never touched.

**Open next steps (nothing is started or approved):**
1. **~~Commit the one-line `launch-readiness.md` fix~~** — done in PR #44.
2. **Remove `bb-explain-check`** and confirm Docker works again; then rerun `./mvnw -B clean verify` locally if a local check is wanted.
3. **Staging runbook:** decide documentation only, or a Dockerfile and staging compose draft.
4. **Launch blockers** (below, unchanged; they need the user's accounts, devices, domains and decisions): SSL Wireless account, a fixed egress IP and one approved real SMS (a hard blocker, since a `prod` start requires the SMS adapter); SSLCommerz sandbox and live account and the ADR-0018 decision (not a hard blocker: the app starts without the gateway); HTTPS domains and the secret store; real Safari and Android checks; backup-restore drill; delivery zones and fees; two ADMINs; audit-event alerts.
5. **Risks to plan around:** the login rate limit (10 per 5 minutes per IP) if staff share one public IP; the architecture roadmap lists admin MFA, alerting and a checkout load test under "production hardening", none of which is in the launch checklist yet (a decision for the user).

(The sections below dated "after PR #42" and earlier are kept as history. Where they say the per-request cost is unmeasured, this section wins.)

## ★★★★★ (Superseded by the section above) HISTORICAL STATE — verified 2026-11-22 after PR #42

**Verified at that time:**
- `origin/main` = local `main` = `78bfa6c` (PR #42). Main CI: success. Open PRs: none.
- Kept branches: `docs/f4-adr-wording`, `fix/readiness-all-refusals`, `security/session-bound-access-tokens` (`9c03563`) and `docs/accept-adr-0032` (`dd4813d`).

**Latest completed task: PR #42, ADR-0032 accepted.** Docs only. ADR-0032 is **Accepted 2026-11-22**, decision text unchanged, with four acceptance notes: the per-request cost is unmeasured; a session's expiry alone does not stop its access tokens; rollout assumes a single API instance; each device is its own session. ADR-0029 and ADR-0031 each got a line noting the acceptance. ADR-0028 to 0032 are all Accepted now.

**Real-app logout QA (2026-11-22, on `main` `78bfa6c`, no repository changes): 11/11 checks passed.**
- *Observed (Chrome, driven by Playwright, local dev API and web app; two tabs of one browser share a session, plus a separate sign-in as a second device):*
  - Before logout, tab A, tab B and the second device all got 200 on `/orders`.
  - After logout in tab A, the old access tokens of **both tabs** (same session), replayed against the API, were refused: **401 `INVALID_TOKEN`**. Before ADR-0032 they stayed valid for up to 15 minutes.
  - The second device (separate session) stayed authenticated: 200.
  - Tab B, not reloaded, was redirected to `/login` at its next request: the first request with the dead token returned 401, and its refresh returned **403** because logout had cleared the cookies (the CSRF guard refuses a refresh without them). The 403 still ends the session; not treated as a defect.
  - Screenshots matched the log. No token strings in the API or web logs; the only API warning was the dev throwaway-key notice.
  - All test servers (API, `ng serve`) and containers were stopped and confirmed gone. The ChildHealth project was not touched.
- *Script corrections:* two script errors (a background-tab screenshot timeout, and an assertion that expected a 401 on `/orders` when the first dead-token request was the public `GET /categories`, which ADR-0028 also refuses) were fixed before the successful rerun. They were script faults, not application findings.
- *Not tested:* production cookie settings (the run was plain HTTP on `localhost`); real Safari (iOS and macOS), Android Chrome, Firefox and WebKit; same-origin production hosting; a logout racing an in-flight request; the per-request cost of the session check (still unmeasured).
- *Evidence:* the driver script, logs and screenshots are in the session's scratch folder, outside the repository (`scratchpad\logout2tab`: `driver\two-tab-logout.mjs`, `api.log`, `web.log`, `shots\`). Scratch folders can be cleared by a reboot, and nothing from it is in Git.

**The task before it: PR #41, "Option B" (session-bound access tokens, ADR-0032).**
- Access tokens carry `sid`, the refresh family they were issued for. Each request also requires the session to be live: at least one of its refresh tokens has `revoked_at IS NULL`. It is folded into the existing account lookup (one statement). Logout, reuse detection, the disable and enable command and the purge of an expired session now stop a session's access tokens on the next request, instead of up to 15 minutes later.
- Fail closed: a missing, non-canonical, unknown, foreign or revoked `sid` gives the generic 401 `INVALID_TOKEN`. `ver` (ADR-0031) stays, for a hand-written `UPDATE` of `enabled`.
- **V17** adds the partial index `idx_refresh_family_active` (no data change). Migration lists, the count (17) and `docs/database.md` were updated.
- Tests: 5 integration tests in `SessionBoundAccessTokenIntegrationTests` (they failed first with 200 where 401 was expected), a schema test for the index, and the hand-built test tokens (`CatalogIntegrationTest.bearerFor`, `AccessControlIntegrationTests`) now carry a live session. Backend `clean verify` 652/652 (646 before). Spec check PASS. CI green.
- **ADR-0032 was Proposed in #41 and accepted in #42.** ADR-0031 and ADR-0029 have dated notes that the logout limitation is fixed.
- Not measured: the per-request cost of the added index probe. Worth checking the plan on realistic data.
- Limit: a session's idle or absolute expiry does not stop its access tokens by itself (tail up to 15 minutes); only revocation or the purge does. Rejecting tokens past the family's absolute lifetime was considered and left out.
- Rollout (single instance assumed): access tokens from before the release have no `sid` and are refused once; the web app refreshes silently. Rollback is compatible.

**Open next steps (nothing is started or approved):**
1. **ADR decisions.** Still Proposed: ADR-0018 (sandbox and high-risk rule), ADR-0026 (future, key-bound refresh), ADR-0027 (SMS provider, awaiting SSL Wireless). Nothing else is waiting for acceptance.
2. **Real-app logout check: done** (see above). What is still untested is listed there: production cookies, Safari/Android and other browsers.
3. **Launch blockers** (below, unchanged): they need the user's accounts, devices, domains and decisions. No in-repo engineering item is outstanding now.

(The sections below dated "after PR #41", "after PR #40" and "after PR #39" are kept as history; where they say ADR-0032 is Proposed, this section wins. Where they say logout leaves the access token valid for 15 minutes, or that Option B is outstanding, this section wins.)

## ★★★ (Superseded by the section above) HISTORICAL STATE — verified 2026-11-22 after PR #40

**Verified at that time:**
- `origin/main` = local `main` = `0441733` (PR #40). Main CI: success. Open PRs: none.
- Kept branches: `docs/f4-adr-wording` and `fix/readiness-all-refusals` (`5e67624`).

**Completed in PR #40, "Option A" (ADR-0030 follow-up).**
- `ProductionReadinessCheck` gained three rules, so these refusals now happen before any database connection or Flyway migration: (1) `app.security.jwt.private-key` must parse as a PKCS#8 RSA key of 2048 bits or more; (2) the SSL Wireless adapter must be enabled with a non-blank token and sender id (presence only); (3) `prod` must not be combined with `dev` or `test`.
- Tests: 12 startup-order cases (a closed port gives the readiness refusal; a fresh database keeps zero tables), unit tests per rule including secrecy, and `SslWirelessWiringTest.theReadinessCheckAgreesWithTheWiring` as a drift guard. They failed on the old code (12 of 15) before the change.
- Backend `clean verify` 646/646 (630 before). Spec check PASS. Frontend untouched. ADR-0030 has a second dated amendment; `docs/launch-readiness.md` JWT and SMS rows updated.
- Still checked later, by the SMS adapter: the https scheme, sender id length and timeouts. An unreachable database still fails at connection time.

(The sections below dated "after PR #39" are kept as history; where they disagree with this section, this one wins.)

## ★★ (Superseded by the section above) HISTORICAL STATE — verified 2026-11-22 after PR #39

**Verified at that time:**
- `origin/main` was `5318595` (PR #39); local `main` was `4fbb87b`. Both are now `0441733`.
- Open PRs: none.
- **Uncommitted, by design:** `CLAUDE.md` (modified) and `docs/SESSION-HANDOFF.md` (untracked, this file).

**QA findings from `docs/qa/2026-11-21-admin-and-security-verification.md`:**

| Finding | Fix | PR | Status |
|---|---|---|---|
| F-1 re-enable revives access tokens | V16 token version (ADR-0031) | #36 | Fixed, merged |
| F-2 demoted admin sees "try again" | admin-access check on 403 | #37 | Fixed, merged |
| F-3 Flyway runs before the readiness refusal | `BeanFactoryPostProcessor` | #38 | Fixed, merged |
| F-4 ADR wording | amendments to ADR-0028/0029/0030; ADR-0031 Accepted | #39 | Fixed, merged |

**No QA finding F-1 to F-4 remains open.**

**ADR status after #39:** ADR-0031 is **Accepted** (2026-11-22). ADR-0028, 0029 and 0030 are Accepted with dated amendments. Still **Proposed**: ADR-0018 (sandbox and high-risk rule), ADR-0026 (future), ADR-0027 (SMS provider, awaiting SSL Wireless).

**Remaining launch blockers** (from `docs/launch-readiness.md` §3 and the earlier list; all need the user or an outside party):
1. SSLCommerz sandbox run of the gateway contract suite, a live account, and the ADR-0018 high-risk-rule decision.
2. SSL Wireless ISMS Plus account, the answers to ADR-0027's questions, a fixed egress IP allowlisted, one approved real test SMS, then acceptance of ADR-0027.
3. Real Safari (iOS and macOS) and Android Chrome checks for sign-in, refresh after reload, checkout and payment return (QA-01).
4. Delivery zones: set fees and activate them (seeded zones are inactive and have no fee).
5. Two ADMINs provisioned (ADR-0017 second approver), and a periodic ADMIN-list review.
6. HTTPS domains for prod and staging; signing key in the secret store.
7. A backup-restore drill for the database and the proof volume together.

**Known residual risks (documented, not fixed):**
- **Logout:** (history) the access token stayed valid up to 15 min (ADR-0031 "Remaining limitations"). **Resolved by PR #41 / ADR-0032 (Proposed).**
- **Direct SQL re-enable** is not audited (ADR-0031 note). Use the operator command.
- **Single-instance rollout** is assumed (ADR-0031 note).
- **Resolved by PR #40:** the missing JWT key, missing SMS sender and fake-adapter refusals now run before Flyway. What remains late: the SMS adapter's own checks (https, sender id length, timeouts) and an unreachable database.
- **Login rate limit:** 10 per 5 min per IP.

**Next recommended task (needs a written proposal and your approval; nothing is started):**
- **Option A is done (PR #40).**
- **Option B is done (PR #41, ADR-0032 Proposed).**
- **Small optional item:** the ADR index could note the 2026-11-22 ADR-0030 amendment (it already says "amended 2026-11-22").
- The launch items above need your input (accounts, devices, domains, business decisions) before any of them can be done, so they are not engineering tasks yet.

No engineering task is outstanding: the next real progress is on the launch items.

**Working rules unchanged:** no push, merge, deploy or deletion without approval. Never touch the ChildHealth project. Never open `qa/full-application-verification` or the unredacted screenshots.

---

## (Superseded) HISTORICAL STATE — end of session 2026-11-21 (history; the 2026-11-22 section above wins)

**Verified at hand-off:**
- **Main checkout:** branch `main` at `4fbb87b`, identical to `origin/main`.
- **Latest merged PR:** #38 (F-3).
- **Open PRs:** none.
- **CI:** `main` CI green on `4fbb87b`.

### Completed (merged into `main`)
| Step | PR | Commit | What |
|---|---|---|---|
| 6 | #29 | — | N-05 admin refund screen |
| 7 | #30 | — | ADR-0028: account state checked on every request |
| 8 | #31 | `b593a6e` | V15 refund requester check; refund queues loaded by status |
| 9 | #32 | `8c27f92` | ADR-0029: disable/enable accounts via the operator command |
| 10 | #33 | `04e5bae` | ADR-0030: production readiness check + `docs/launch-readiness.md` |
| 11 | #34 | `8e31532` | ADR acceptance: 0023, 0024, 0025, 0028, 0029, 0030 Accepted (amended where noted) |
| 12 | #35 | `26cbbbf` | Real-app QA report `docs/qa/2026-11-21-admin-and-security-verification.md` (findings F-1..F-4) |
| 13 | #36 | `abb280c` | F-1: account token version (V16; ADR-0031 Proposed) |
| 14 | #37 | `4b09c4d` | F-2: demoted admin sees "Admin access removed" over a read-only page |
| — | #38 | `4fbb87b` | F-3: readiness check runs before any DB connection/migration |

**Latest results:**
- **Backend:** `clean verify` 630/630 (F-3 branch, identical to main).
- **Frontend:** 185/185; lint, format, type-check, build and api:check OK.
- **Spec check:** PASS.

### In progress
- None. No uncommitted code anywhere.

### Proposed / awaiting the user (nothing approved yet)
1. **F-4: ADR wording after F-1/F-2/F-3** (next recommended; needs a proposal and approval):
   - ADR-0029's "a token stolen before the disable stays dead" (now true, via ADR-0031);
   - ADR-0028's note that "menus stay visible until the next refresh" (now ends at the first refused admin request);
   - optionally a line in ADR-0030 about the check running before database access.
2. **ADR review:** ADR-0031 is Proposed and awaits review. ADR-0018 (sandbox and high-risk rule undecided), ADR-0026 (future work) and ADR-0027 (SSL Wireless account) remain Proposed.
3. **Optional F-2 follow-ups the user deferred:** visual dimming of the read-only page; menu removal before the first admin request.

### Open issues and known risks
- **Logout:** after logout, the access token stays valid ≤15 min (pre-existing; documented in ADR-0031).
- **Other `prod` refusals:** (history) "no SMS sender" and the fake gateway used to happen after Flyway; PR #40 moved them before it.
- **Login rate limit:** 10 per 5 min per IP, which matters if staff share one public IP (launch-checklist note).
- **Launch items needing the user** (see `docs/launch-readiness.md`):
  - an SSLCommerz sandbox and live account;
  - an SSL Wireless account, egress-IP allowlisting and one approved test SMS;
  - real Safari/Android testing and a same-origin hosting check;
  - HTTPS domains for prod and staging;
  - the signing key in the secret store;
  - delivery zones and fees;
  - two admins;
  - a backup-restore drill.

### Uncommitted changes and worktrees
- **Uncommitted, by design (never commit without the user's say):** `CLAUDE.md` (modified) and `docs/SESSION-HANDOFF.md` (untracked).
- **Worktrees** (kept per the no-deletion rule; all clean; their PRs are merged; the user may remove them):
  - `D:/Workspace/baked-and-browned-f1` (`security/f1-token-version`, `b327615`);
  - `D:/Workspace/baked-and-browned-f2` (`fix/f2-admin-access-lost`, `e004120`);
  - `D:/Workspace/baked-and-browned-f3` (`fix/f3-readiness-before-db`, `3731568`).
- **Remote branches** from merged PRs still exist on GitHub. No deletion without approval.

### Working rules (unchanged)
- **Approvals:**
  - one step at a time, with propose → approval → implement → commit → report;
  - push, PR and squash-merge each need explicit approval;
  - no deploy, rebase, force-push, reset or deletion.
- **Never touch the ChildHealth project.** It runs on this machine (ports 8080/4200, `childhealth-e2e-*` containers).
  - For real-app runs, take the Testcontainers port from the API log (`JDBC URL: …`) and verify the process and container identity before any request.
  - If 8080/4200 are taken, run the bakery API on 8081 and the web app on 4201, with a scratch proxy and `--app.security.allowed-origins=http://localhost:4201`.
- **Memory pressure:** if Claude Code stops a background build, check for orphan Maven/surefire JVMs before rerunning.
- **Commit trailer** `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; **PR footer** 🤖 Generated with [Claude Code](https://claude.com/claude-code).

## 0r. Update 2026-11-21: F-3 fix, merged
- Worktree `D:/Workspace/baked-and-browned-f3`, branch `fix/f3-readiness-before-db` from `main` `4b09c4d`, commit `3731568`.
- `ProductionReadinessCheck` now `implements BeanFactoryPostProcessor, EnvironmentAware`; the check runs in `postProcessBeanFactory` (design correction: post-processors get no constructor injection, so the constructor version failed with "No default constructor found"). Refusal is now thrown directly (unwrapped).
- New `ProductionStartupOrderIntegrationTests` (3, real app under prod): closed-port datasource → readiness refusal (before: ConnectException); fresh DB → refused with 0 tables (before: 30); safe config → starts and migrates. `ProductionReadinessCheckTest` no longer asks for a root cause. Backend clean verify 630/630.
- **PR #38 opened, CI green; squash-merged into `main` as `4fbb87b`; main CI green.** Branch and worktree kept. Remaining QA finding: F-4 (ADR wording); ADR-0031 Proposed.

## 0q. Update 2026-11-21: F-3 investigation only (no code changes), awaiting implementation approval
- Root cause: `ProductionReadinessCheck` is an ordinary singleton (`@Component @Profile("prod & !provision-admin")`, check in its constructor). Singletons are created in `finishBeanFactoryInitialization`, where the first bean needing JPA/JDBC triggers `flywayInitializer` (EntityManagerFactory/JdbcTemplate depend on it), so migrations run before the check. Verified by QA P-01 (Flyway 17:19:55, refusal 17:20:05).
- Recommended: make the check a `BeanFactoryPostProcessor` (no-op `postProcessBeanFactory`), so Spring instantiates it in `invokeBeanFactoryPostProcessors`, before the web server, the DataSource, Flyway and every other singleton. Same rules and profile; one class changed. Tests: fresh empty database + unreachable datasource URL → refusal with zero tables and no `flyway_schema_history`; valid prod config → starts and migrates.

## 0p. Update 2026-11-21: step 14 F-2, merged
- User approved finishing F-2 (no dimming, no menu-timing change) and opening a PR; **do not merge without approval**.
- Polish commit `e004120` (on top of `90a2a97`): the shell marks the inert page container (`admin-access-removed` class) and `app.css` hides the page's own `role="alert"` messages inside it (`::ng-deep`), so the stale "Please try again" error no longer contradicts the "Admin access removed" message. Regression test in `app.spec.ts` (fails without the rule). Frontend 185/185; lint/format/tsc/build/api:check OK.
- Branch `fix/f2-admin-access-lost` pushed from worktree `D:/Workspace/baked-and-browned-f2`; **PR #37** https://github.com/Zakaria-PSTU/baked-and-browned/pull/37 — CI: backend, frontend, spec consistency, compose config all pass. **Squash-merged into `main` as `4b09c4d`; main CI green.** Branch and worktree kept. Remaining QA findings: F-3, F-4.

## 0o. Update 2026-11-21: step 14 F-2 real-app verification done (option b), READY for push
- Ran the bakery API on 8081 and the web on 4201 (ChildHealth had used 8080/4200 earlier; all four were free at start). Temporary proxy `scratchpad/f2qa/proxy.8081.json` (outside the repo). Process-only override `--app.security.allowed-origins=http://localhost:4201` was needed: CsrfGuard refuses refresh from any origin not listed (default 4200), which blocked session restore in a second tab on the first attempt.
- Identity checked before requests each time: 8081 = BakedAndBrownedApplication with its Maven parent in the f2 worktree; 4201 = f2 `ng serve`; DB = Testcontainers container with the port from the API log (`epic_hodgkin`, then `modest_rosalind` after the restart). No ChildHealth process, port or container touched.
- Results 9/9 PASS: F2-00 setup; F2-01 M-02 rerun (one /auth/me, banner, page inert, admin nav gone, signed in); F2-02 two tabs (B unchanged until its own request, then same); F2-03 customer kept (My orders OK, /admin → /, sessions kept); F2-04..07 no false demotion (simulated 403 with role still ADMIN, network error, /auth/me failure, non-admin 403); F2-08 no sensitive data in console; logs clean.
- Script issues fixed along the way: background-tab screenshots timed out (now bringToFront). Remaining UX notes: the page's own "try again" error stays visible under the banner; the inert page is not visually dimmed.
- Cleaned up: my API (8081) and web (4201) stopped after identity checks; containers gone. Worktree f2 commit `90a2a97` unchanged and clean.

## 0n. Update 2026-11-21: step 14 F-2 fix, committed locally; real-app M-02 BLOCKED
- Decisions: 1(a) `GET /auth/me` (from the user's requirement 1); 2(b) keep the page visible, inline "Admin access removed", page inert (read-only); 3(a) unit tests then M-02 in the real app; 4(a) no ADR change (F-4).
- Worktree `D:/Workspace/baked-and-browned-f2`, branch `fix/f2-admin-access-lost` from `main` `abb280c`, commit `90a2a97` (not pushed). Frontend only: `core/auth/admin-access.ts`, `admin-access.interceptor.ts` (+spec, 6 tests), `app.ts`/`app.html`/`app.config.ts`, `app.spec.ts` (+2). Frontend 184/184, lint/format/tsc/build/api:check OK; 5 of 6 interceptor tests fail with the check disabled.
- **M-02 not run:** while starting, port 8080 was taken by the ChildHealth backend (pid 17440, `childhealth-mvp-phase1/.claude/worktrees/backend-alive`), plus ChildHealth web on 4200 and its e2e postgres/redis containers. My API failed to start (port in use); my `ng serve` (pid 12908, f2 worktree) was stopped by me so nothing could proxy to ChildHealth. ChildHealth processes untouched.
- Next: user decides — wait until ChildHealth frees 8080/4200, or approve running this API on another verified port (e.g. 8081) with a scratch proxy config; then M-02 (+ two-tab check), then READY.

## 0m. Update 2026-11-21: step 13 F-1 implementation, merged
- Decisions: refuse tokens with missing/invalid/negative `ver` (fail closed); new ADR-0031 (Proposed), ADR-0029 untouched, F-4 not resolved.
- Single-instance deployment verified (architecture.md:31; no deploy manifests). Rollout: stop old, start new; overlap worst case = one re-login.
- Worktree `D:/Workspace/baked-and-browned-f1`, branch `security/f1-token-version` from `main` `26cbbbf`, commit `b327615` (not pushed). V16: `users.token_version` + trigger (moves only when `enabled` changes; direct sets ignored), `refresh_tokens.token_version` (family keeps sign-in version; mismatch → 401 + family revoked ACCOUNT_DISABLED). `ver` claim; converter compares.
- Tests: D-07 regression failed before (200 after re-enable), passes after. 12 affected classes 113/113 pass. All 5 new behavioural tests fail with the checks removed; the SQL refresh case fails with only the refresh-family check removed. Spec PASS.
- Full `clean verify` (the run that kept going after the memory-pressure stop; the user then confirmed processes were handled): **627/627 pass (621 on main), BUILD SUCCESS, 36 min, finished 20:05**, on exactly `b327615`.
- **PR #36 opened, CI green; squash-merged into `main` as `abb280c`.** Local `main` updated; branch and worktree `D:/Workspace/baked-and-browned-f1` kept. ADR-0031 Proposed. F-2, F-3, F-4 still open.

## 0l. Update 2026-11-21: step 13 (F-1 investigation only), awaiting implementation approval
- F-1 reproduced on `main` `26cbbbf` (API only, dev profile, synthetic accounts): access token 200 → 401 while disabled → 200 after re-enable 1.4 min later. Root cause: access tokens carry no account-state marker; `AccountStateJwtConverter` checks only existence/enabled/role; disable revokes refresh tokens only. `AccountStateIntegrationTests.reEnablingAnAccountRestoresItsToken` currently asserts the F-1 behaviour (via SQL).
- Recommended (not implemented): `users.token_version` (V16) bumped by a DB trigger whenever `enabled` changes; `ver` claim in access tokens; converter refuses a mismatch; open decision on tokens without `ver` (refuse = fail-closed, recommended for single-instance deploys).
- **Incident during reproduction:** the script picked the DB container by image and hit `childhealth-e2e-postgres-1` (port 55432, ChildHealth project) — one failed `provision-admin` connection attempt (test/test) and one refused read-only SELECT ("database system is shutting down"); that container was already shutting down and is gone. Nothing could be verified there afterwards. Lesson: take the Testcontainers port from the API log (`JDBC URL: jdbc:postgresql://localhost:<port>/`), never select containers by image.
- No repo changes. Next: user's approval/decisions for the F-1 implementation.

## 0k. Update 2026-11-21: step 12 (real-app QA of steps 6–10), merged
- Approved: text-only report (screenshots local, scratchpad `qa12/shots`), report defects only, the four agreed areas (refunds N-05, disable/enable, demotion, prod readiness).
- Branch `qa/admin-security-verification` from `main` `8e31532`, commit `4995829` (report only: `docs/qa/2026-11-21-admin-and-security-verification.md`). Not pushed.
- Results: 21 scenarios, 20 PASS, 1 FAIL (D-07), 0 BLOCKED. Findings all Low: F-1 re-enable revives unexpired pre-disable ACCESS tokens (≤15 min; refresh tokens stay revoked) — contradicts ADR-0029 wording; F-2 demoted admin sees "We could not load the dashboard. Please try again" instead of lost access; F-3 under prod Flyway runs before the readiness refusal; F-4 ADR wording.
- Environment notes: login rate limit (10/5 min per IP) hit once by the QA script — waited it out; a 12-min API freeze ("clock leap", cause unknown) hit D-04's first attempt; test-script defects caused first-attempt FAILs of R-02, D-01, D-04, M-02 (reruns / DB evidence documented).
- **PR #35 opened, CI green; squash-merged into `main` as `26cbbbf`.** Local on `main`; branch kept. Next: each finding (F-1 first) as its own proposed and approved step.

## 0j. Update 2026-11-21: step 11 (ADR acceptance review), merged
- Approved with decisions 1–3: private review page, all 9 Proposed ADRs (0018, 0023–0030), drift fixes as dated amendments in the same acceptance PR.
- Review published (private): https://claude.ai/artifact/LeBZVpjW4JbqPJkC4VQL66 — checked against `main` `04e5bae`. No repo changes yet.
- Recommendations: Accept 0029, 0030. Accept with amendment 0023 (merged PR #23; Safari/Android + same-origin as launch conditions), 0024 (disable now via 0029; SMS adapter exists), 0025 (disable path done under family locks), 0028 (correction: the web app takes the role from the login/refresh body, auth-session.ts:28, not the token; menus stay visible ≤15 min after demotion). Keep Proposed 0018 (sandbox pending; user may approve the high-risk rule now), 0026 (future), 0027 (provider unconfirmed until account + real message).
- Checklist finding to add: any `prod`-profile environment (staging included) needs a real HTTPS domain.
- Next: when the user replies, branch `docs/adr-acceptance` from `main`, apply exactly the approved statuses/amendments + the checklist line, one PR. Do not mark anything Accepted without the user's explicit per-ADR decision.
- **User decision 2026-11-21: "apply all recommendations as written".** Read as: accept 0029, 0030; accept with the amendments 0023, 0024, 0025, 0028; keep 0018 (high-risk rule NOT approved; still undecided), 0026, 0027 Proposed. Committed on `docs/adr-acceptance` as `ca5d1ef` (not pushed): status lines, dated "Amendment/Correction (2026-11-21, on acceptance)" sections appended (decision text untouched), index, `docs/launch-readiness.md` §1 staging-HTTPS row and §3 open decisions. Spec PASS. **PR #34 opened, CI green; squash-merged into `main` as `8e31532`.** Local on `main`; branch kept. Still Proposed: 0018 (sandbox + high-risk rule undecided), 0026 (future), 0027 (provider). Next step needs a proposal and approval.

## 0i. Update 2026-11-21: step 10 (production readiness check, ADR-0030), merged
- Approved with decisions 1–3 (refuse to start; the five rules + COD-only warning; one PR); user then also asked for the SSLCommerz sandbox rule (7th refusal).
- Branch `feature/production-readiness` from `main` `8c27f92`, commit `874481f`. `common.readiness.ProductionReadinessCheck` (`@Profile("prod & !provision-admin")`), static `problems(env)` / `warnings(env)`; names settings, never values. `docs/launch-readiness.md` checklist, README "Deploying to production", ADR-0030 (Proposed).
- Tests: `ProductionReadinessCheckTest` (6). Backend clean verify 621/621 (was 615); spec PASS. Two earlier build attempts failed only because Docker Desktop was not running (Testcontainers), and the spec venv had to be recreated after a restart. **PR #33 opened, CI green; squash-merged into `main` as `04e5bae`.** Local on `main`; branch kept. ADR-0023 to ADR-0030 all Proposed. Next step needs a proposal and approval.

## 0h. Update 2026-11-21: step 9 (account disable/enable command, ADR-0029), merged
- Approved with decisions 1–4: operator command (not web), disable+enable only (no demotion), revoke all sessions immediately, ADR in the same PR.
- Branch `feature/account-disable-command` from `main` `b593a6e`, commit `92aa840`. `ADMIN_PROVISION_MODE=disable|enable` with `ACCOUNT_IDENTIFIER`, `ACCOUNT_CHANGE_REASON`, provisioner creds. `AdminProvisioningService.disableAccount/enableAccount`: provisioning lock → family locks (`AuthService.lockFamily` now static, shared) → user row; revokes all user tokens (`RefreshTokenRepository.revokeAllOfUser`); last-enabled-ADMIN guard; audit `account.*`. README operator section, ADR-0029 (Proposed).
- Tests: `AccountStatusIntegrationTests` (6), command modes test, race test in `RevocationRaceIntegrationTests` (fails without the family locks). Backend clean verify 615/615 (was 607); spec PASS. **PR #32 opened, CI green; squash-merged into `main` as `8c27f92`.** Local on `main`; branch kept. ADR-0028 and ADR-0029 still Proposed. Next step needs a proposal and approval.

## 0g. Update 2026-11-20: step 8 (refund integrity follow-ups), merged
- Approved with decisions 1–3: V15 `ck_refund_requester_known` (ADMIN/CUSTOMER refunds require requested_by; SYSTEM/GATEWAY unconstrained), added without NOT VALID; refunds page loads REQUESTED, APPROVED and newest lists separately (existing `?status=`, no contract change); one PR.
- Branch `fix/refund-integrity` from `main` `46343e9`, commit `3afda2c`. Migration lists updated in `check_spec.py` and `DatabaseMigrationTests` (also the hardcoded count 14→15 in `migrationsSeedNoUsersOrCredentials`: remember it for V16).
- Backend clean verify 607/607 (was 606), frontend 176/176, tsc/lint/format/build/api:check/spec PASS. **PR #31 opened, CI green; squash-merged into `main` as `b593a6e`.** Local on `main`; branch kept. Next step needs a proposal and approval.

## 0f. Update 2026-11-20: step 7 (disabled-account gap, ADR-0028), merged
- Approved with decisions 1–3: check disabled AND role changes; uncached per-request lookup; ADR-0028 in the same PR.
- Branch `security/account-state-check` from `main` `bb41c8b`, commit `316e9e1` (not pushed). `AccountStateJwtConverter` (common.security) replaces the claim-based converter: `SELECT role, enabled FROM users WHERE id = sub`; missing/disabled → 401 INVALID_TOKEN (generic detail); role from DB (demoted → 403 on /admin/**, promoted → immediate). Requests without a token are not looked up; a token sent to a public endpoint is authenticated (as for expired tokens). RefundWorkflow's check kept as second layer (refund tests now expect 401 at the door plus a direct service-call FORBIDDEN check).
- Tests: `AccountStateIntegrationTests` (5; all 5 fail against main's SecurityConfig). Backend clean verify 606/606 (was 601). Frontend unchanged, 175/175; spec PASS; api:check OK. The web app's 401 → refresh refused → /login path already exists (auth.interceptor.spec "a failed refresh ends the session").
- **PR #30 opened (branch pushed), CI green (backend, frontend, spec, compose).** **PR #30 squash-merged into `main` as `46343e9`; main CI green.** Local on `main`; branch kept. ADR-0028 still Proposed. Next step needs a proposal and approval.

## 0e. Update 2026-11-20: step 6 (N-05 refund screen), merged
- **Committed as `a315c74` on `feature/n05-refunds` (not pushed).** Backend clean verify 598/598 (was 597), frontend 175/175 (was 163), format/lint/build/api:check/spec check PASS. Awaiting approval to push and open the PR.
- User then asked for a security/financial verification before any push. Follow-up commit `4454c8d` (tests + "Withdrawn" history label, no behaviour change): backend 601/601, RefundWorkflow ITs 28, frontend 175/175, tsc/lint/format/build/api:check/spec PASS. Reported limitations: refund list capped at 500 newest (an older open refund would not show on the page though the tile counts it); a non-SYSTEM refund with null requested_by (only via direct SQL) could be approved by any admin, since no DB check ties requested_by to requested_by_type; payout reference not verified against bKash/bank. Reported READY; user approved push. **PR #29 opened (branch pushed), CI green (backend, frontend, spec, compose).** **PR #29 squash-merged into `main` as `bb41c8b`; main CI green.** Local on `main`. Branch `feature/n05-refunds` kept (no branch deletion). Step 6 done; next step needs a proposal and approval.
- Approved with decisions 1–3: additive API (contract v1.7.0: `Refund.requestedBy`, `Refund.orderNumber`, dashboard `refundsToProcess`), "Request refund" on the admin order page, recent history on the refunds page.
- Branch `feature/n05-refunds` from `main` `9282b7d`. Backend: `AdminPaymentQueries.REFUND_COLUMNS` (+requested_by, order_number subselect), `PaymentDtos.Refund`, `DashboardQueries`/`DashboardDtos`; tests in RefundWorkflow/AdminDashboard ITs pass (64 across 4 classes). Frontend: `admin-refunds-api.ts`, `refund-card.*`, `admin-refunds-page.*` (+spec), `request-refund-panel.*`, admin order page wiring (+spec tests), dashboard Refunds tile, route `/admin/refunds`.
- Machine heavily loaded (IntelliJ ~90% CPU): vitest workers time out at startup; run specs one file at a time.

## 0d. Update 2026-11-20: step 5 (SMS provider), research only
- Proposal made (ADR-0027 + adapter like SslCommerz: RestClient, `enabled` flag, https, secrets from env, JDK HttpServer stub tests; optional V14 for FAILED/EXPIRED notices). User asked to research providers first; nothing implemented.
- Research summary given to the user: recommended SSL Wireless ISMS Plus (`csms_id` client reference with duplicate detection, detailed error codes, https; requires IP whitelisting → static egress IP; prices not published) with Alpha SMS / sms.net.bd as fallback (published prices, simple API with delivery reports, no idempotency key). Unverified: current BTRC enlistment of each provider (BTRC cancelled 41 aggregator licences in early 2025 and 22 enlistments later), exact prices. **User chose SSL Wireless.** ADR-0027 (Proposed) written with the recommended decisions on branch `docs/adr-0027-sms-provider` (from `main` `0a13743`), commit `0c91d2c`, **PR #27 squash-merged into `main` as `c864ad1`; main CI green.** ADR-0027 still Proposed.
- **Implementation approved** (against the stub): branch `feature/sms-ssl-wireless` from `main` `c864ad1`. Adapter package `notification.sms.sslwireless`, `SmsRejectedException`, FAILED/EXPIRED in `OrderNotificationDelivery`, V14 (`V14__notice_outcomes.sql`, statuses + `ck_notification_failure` + trigger `ck_notification_final`), fake steps aside when the adapter is enabled, README "SMS notices" section, ADR implementation notes. Commit `89c6c17`. Backend clean verify 597/0, spec PASS. **PR #28 squash-merged into `main` as `9282b7d`; main CI green.** No real SMS sent. Still open for NEW-2: SSL Wireless account + answers to the ADR's questions, whitelisted fixed egress IP, token in secret store, one approved real test message, then ADR-0027 acceptance. Key points: csms_id = first 20 hex chars of the notice UUID; FAILED/EXPIRED statuses via V14; 24 h max age from the outbox event; config errors (4001–4005, 4022, 4035) retried, never FAILED; plain-number sender ID at launch; no opt-out. Prerequisites: ISMS Plus contract, whitelisted fixed egress IP, token in secret store; open questions to SSL Wireless listed in the ADR.

## 0c. Update 2026-11-20: step 4a (QA report)
- Step 4 approved as three PRs: 4a QA report, 4b QA-02 banner fix, 4c QA-03 message + N-06 reconciliation page (N-05 refund screen is a separate follow-up). Each phase starts only after the previous one is approved and merged.
- 4a: branch `docs/qa-report` (`ba134e3` cherry-pick of `be09275` with QA phone numbers blacked out in 9 screenshots; `bd2a13b` dated status note). **PR #24 squash-merged into `main` as `369e3ab`; main CI green.**
- 4b (approved): branch `bugfix/qa-02-admin-order-banner` from `main` `369e3ab`, commit `6189236`, **PR #25 squash-merged into `main` as `5af9bec`; main CI green.**
- 4c (approved): branch `feature/qa-03-reconciliation` from `main` `5af9bec`. **User decision mid-phase:** NO_ACTION leaves an EXPIRED, paid, unrefunded order indistinguishable from "under review", so an additive API field was approved: `OrderPaymentSummary.underReview` (contract v1.6.0; true while an OPEN reconciliation case exists for the order). Customer message shows only when EXPIRED + payment SUCCEEDED + underReview + no refundStatus. Admin page `/admin/reconciliation` (requireAdmin) with case card (REINSTATE / REQUEST_REFUND / NO_ACTION, note 3–500, confirm step, 409 SLOT_UNAVAILABLE/INSUFFICIENT_STOCK → "Nothing was changed. You can request a refund instead.", CASE_ALREADY_RESOLVED → list refresh); dashboard tile links to it. N-05 refund screen still not built (follow-up). Commit `a46d3dd`, **PR #26 squash-merged into `main` as `0a13743`; main CI green. Step 4 complete.** Open next: N-05 refund screen, SMS provider (NEW-2, launch blocker), ADR acceptance (0023–0026), disabled-account gap, real Safari/Android, same-origin hosting check. Backend 548/0, frontend 163/163, lint/format/api:check/build OK, spec PASS. Admin order page re-reads the order before showing the success message; on a failed re-read: message + "may be out of date" notice, actions paused, Reload button (`stale` is a `linkedSignal` on `orderId`). New `admin-order-page.spec.ts` (5 tests). Frontend 149/149, lint, format, api:check, build OK.
- The local branch `qa/full-application-verification` still has the **unredacted** screenshots. It has never been pushed; never push it.
- Approved customer message for 4c (show only while accurate: EXPIRED order, payment received, case not resolved, no refund note taking precedence):
  > **Payment received after order expiry**
  > We received your payment after your order expired. Our team is reviewing the payment and order status. We'll update you once the review is complete.
  > If the order cannot be fulfilled, we'll arrange a refund according to our refund policy.
- 4b: no backend or API contract changes. 4c: use the existing generated client; REQUEST_REFUND must be shown as not a final refund approval or payment; tests for positive, negative, authorization and network-error cases.

## 0b. Update 2026-11-20: QA-01 browser recovery C′ (§10 step 3)
- **Implemented and committed locally** on `bugfix/qa-01-refresh-recovery` (from `main` `7a7284b`): commits `95f4450` and `f7362a0` (Prettier fix after the first CI run failed `format:check`). **PR #23 squash-merged into `main` as `6cef240`; main CI green on all four jobs.** ADR-0023/0026 still Proposed. Run `npm run format:check` locally before pushing frontend changes.
- **What changed:**
  - A keepalive `fetch` sends the refresh (`REFRESH_TRANSPORT`).
  - A `localStorage` marker plus a 5 s XSRF wait (`RefreshRecovery`) runs inside the Web Lock.
  - ADR-0023 rev 4, ADR-0026 and both probes were brought over (ADRs **Proposed**).
- **The real-app probe found 2 bugs, both fixed:**
  - The marker was cleared when an unload aborted the request (status 0).
  - The marker was removed before waiting, which broke rapid reloads.
- **Results:**
  - Frontend: 144 of 144; lint clean; `ng build` OK.
  - Backend: 547, 0 failures.
  - Spec check: PASS.
  - Probe on the production build: Chrome 145, Firefox 137 and WebKit 18.4 recover from navigation, rapid reloads, a closed tab, and two tabs; a dropped response still signs out.
- **Open:**
  - Real Safari (iOS and macOS) and Android Chrome: a launch item.
  - Production same-origin hosting is assumed, not verified.

## 0a. Update 2026-11-20: absolute session lifetime (§10 step 2)
- **Implemented and committed locally** on `bugfix/absolute-session-lifetime` (from `main` `55f6c96`): commit `a9c3251`. **PR #22 squash-merged** into `main` as `7a7284b` (2026-11-20). CI on `main` after the merge: all 4 checks pass. The branch is kept.
- **Next step** (§10 step 3, needs approval): C′ in the SPA (ADR-0023 rev 4).
- **What changed:**
  - V13 adds `refresh_tokens.family_expires_at`.
  - The setting `app.security.refresh-token-ttl` is replaced by `app.security.sessions.{customer,admin}.{idle,absolute}` (14d/30d, 8h/12h).
  - Cookie `Max-Age` now equals the token's remaining lifetime.
  - The ADR-0025 backfill rule was corrected (approved decision 1).
- **Results:**
  - `./mvnw -B clean verify`: 547 tests, 0 failures.
  - Spec check: PASS.
  - Frontend: 126 of 126.
- **Deploy impact:**
  - Admin sessions older than 12 h end at their next refresh.
  - Anything setting `APP_SECURITY_REFRESH_TOKEN_TTL` outside the repository is now ignored.
- ADR-0025 is still **Proposed**.

## 0. Update 2026-11-20 (later session)
- The family-lock fix (§10 step 1) is **implemented and committed locally** on `bugfix/new-1-revocation-race`:
  - `355cf5d`: cherry-pick of `d1124e5`, the race tests;
  - `b13c6d2`: the fix, plus ADR-0025 brought over (still **Proposed**).
- **PR #21 squash-merged** into `main` as `55f6c96` (2026-11-20). CI on `main` after the merge: all 4 checks pass.
  - NEW-1 is fixed on `main`.
  - ADR-0025 is still **Proposed**, and its absolute-lifetime part is not implemented.
  - The branch `bugfix/new-1-revocation-race` is kept, not deleted.
- **Results:**
  - `./mvnw -B clean verify`: 533 tests, 0 failures. All 4 `RevocationRaceIntegrationTests` pass.
  - Spec check: PASS.
- **Disabled-account check (verified):** only `/me` (`AuthService.currentUser`) and refund approval (`RefundWorkflow`) re-check `users.enabled`. Every other authenticated endpoint accepts a disabled user's access token until it expires (up to 15 min). Not fixed; needs a decision.
- **Still to do:**
  - The ADR-0025 "many rounds" race test is not written.
  - Steps 2 onward in §10 are unchanged.

## 1. Repository and current position
- **Project:** Baked & Browned, an online bakery ordering platform for Dhaka (BDT, Asia/Dhaka). Repository `Zakaria-PSTU/baked-and-browned` on GitHub, working copy `D:\Workspace\baked-and-browned`.
- **Current branch (verified):** `investigate/qa-01-revocation-race` at `7b03f26`. Local only, never pushed. The working tree was clean before this handoff file and the `CLAUDE.md` section were added; both are uncommitted.
- **`main` (verified):** `e572e5a` = `origin/main`. CI on `main` is green (all 4 checks; backend 529 tests).
- **Branches (verified):**

| Branch | Tip | On GitHub | State |
|---|---|---|---|
| `main` | `e572e5a` | yes | Includes QA-04 (PR #20) |
| `bugfix/qa-04` | `c788084` | yes | Merged via PR #20; kept, do not delete |
| `bugfix/qa-01` | `b8a7c95` | **no** | Rejected design (retry window + V13). **Do not merge.** Kept for reference |
| `qa/full-application-verification` | `be09275` | no | QA report commit; not merged; awaiting a decision |
| `investigate/qa-01-revocation-race` | `7b03f26` | no | Race-evidence tests (**intentionally failing**) + ADR drafts. **Do not merge as is** |

- No extra worktrees and no stashes (verified). The temporary integration worktree was removed cleanly.

## 2. Architecture and phase
- **Backend:** Spring Boot 4.1.2, Java 25, modular monolith (package by feature), REST under `/api/v1`, PostgreSQL 17 with Flyway (V1–V12 on `main`), Testcontainers for tests.
- **Frontend:** Angular 22 standalone components, Tailwind 4, Node 24.
- **Auth:**
  - RS256 access JWT (15 min), held **in memory only** in the SPA.
  - Opaque refresh token in an HttpOnly, SameSite=Strict cookie on path `/api/v1/auth`, stored as a SHA-256 hash, rotated on every refresh, with family-wide revocation on reuse.
  - Double-submit CSRF using the `XSRF-TOKEN` cookie and the `X-CSRF-Token` header.
- **Phase:** feature phases 1–4 are merged. The full QA verification is done (report on `qa/full-application-verification`). Now fixing QA findings before a controlled pilot. **Not production-ready** (see §9).
- Engineering rules: `CLAUDE.md`. Run the app: `.claude/skills/run-app/SKILL.md`.

## 3. Merged PRs (verified, `gh pr list`)
#1–#14 and #16, #18, #19 are feature phases and tooling (#8 = "Phase 2g cancellation", merged). #15 and #17 were closed unmerged. **#20 is QA-04** (secure additional admin provisioning), merged as merge commit `e572e5a` with CI green. There are **no open PRs**.

## 4. QA findings and their status
| ID | Severity | Summary | Status |
|---|---|---|---|
| QA-01 | Medium | A navigation, reload or tab close during `POST /auth/refresh` loses the rotated cookie, so the next page presents the spent token and is signed out | **Open.** Design approved: C + C′ (§6). Not implemented |
| QA-02 | Low | The admin "Cash collection recorded" banner shows before the payment line updates | Open, not started |
| QA-03 | Low | An expired-but-paid-late order gives the customer no explanation; no admin UI to resolve reconciliation cases (N-06) | Open, not started. The refund side is unblocked by QA-04 |
| QA-04 | Medium | Only the first admin could be provisioned, which blocked second-approver refunds | **Fixed**, PR #20 merged. ADR-0024 is **Proposed** |
| NEW-1 | **High (security, on `main` today)** | Refresh/revocation race: a session survives a completed logout or reuse detection; concurrent reuse detections deadlock | Reproduced; fix proposed (ADR-0025), **not implemented** |
| NEW-2 | Launch blocker | No production `SmsSender`; only the dev/test fake exists | Open; needs a provider decision. Do not implement without approval |

## 5. Findings from this session (detail)
### NEW-1: revocation race (verified by running tests, 3 runs out of 3)
`backend/src/test/java/com/bakedandbrowned/identity/RevocationRaceIntegrationTests.java` (commit `d1124e5`). A temporary trigger in the isolated test database makes the interleaving deterministic.

| Test | Result | Family state |
|---|---|---|
| Logout racing a refresh | **FAILS**: the successor stays live and can be refreshed | `[LOGOUT, LIVE]` |
| Reuse detection racing a refresh | **FAILS**: the successor stays live and can be refreshed | `[REUSE_DETECTED, REUSE_DETECTED, LIVE]` |
| Two concurrent reuse detections | **FAILS**: PostgreSQL deadlock 40P01; one caller gets a 500 (`CannotAcquireLockException`) | revoked |
| Disable racing a refresh | passes (handled at the next refresh) | revoked later |

- **Cause:** `RefreshTokenRepository.revokeFamily` is a single `UPDATE … WHERE family_id = ? AND revoked_at IS NULL`. Under READ COMMITTED it doesn't see the successor inserted by the concurrent refresh. Row locks are also taken in opposite orders, hence the deadlock.
- **Proposed fix (not approved yet):** one `pg_advisory_xact_lock(classid, hash(family_id))` taken first in refresh, logout and reuse revocation. In refresh: look up the token without locking, take the family lock, re-read `FOR UPDATE`, proceed. No migration.
- **Not verified:** whether endpoints other than `/me` re-check `users.enabled`. If not, a disabled account's access token stays usable for up to 15 minutes.

### QA-01 browser feasibility (C′), verified with real-browser probes 2026-11-20
- Probe script: `docs/qa/probes/qa-01-refresh-recovery-probe.mjs`. It prints statuses and timings only, never token values.
- It runs a local proxy on :4300 that holds or drops the refresh response *after* the server has rotated.
- Browsers: Chrome 147 (installed), and Playwright 1.52.0 builds of Firefox 137 and WebKit 18.4 for Windows.
- Results:
  - **Plain fetch plus navigation:** signed out in all three (reproduces QA-01).
  - **`fetch(…, {keepalive:true})`:** the browser completes the request and applies `Set-Cookie` **after the page unloads**, in all three. Navigation, 3 rapid navigations and a closed tab all recovered. The next page sees `XSRF-TOKEN` change after about 0.9–1.4 s, then refreshes with 200.
  - **Two tabs:** without a Web Lock, one gets 401 and the session ends. With the Web Lock (the SPA already uses `bb-auth-refresh`), both get 200.
  - **Not recoverable:** a response dropped by the network, or one slower than the wait budget (5 s). Both sign the user out.
  - **Markers:** a stale marker (older than the budget) is ignored. An orphan marker costs one full wait.
- **Caveats:**
  - Tested on `http://localhost` with `--app.security.secure-cookies=false` and raised login, register and refresh rate limits, as command-line overrides on that one local process only. No files changed.
  - WebKit hides `Secure` cookies on `http://localhost`; production is HTTPS.
  - **Not tested:** real Safari (iOS and macOS) and Android Chrome.
- **Implementation note (verified):** Angular 22 `HttpClient` honours `keepalive` only with `withFetch()`, and the app uses the XHR backend (`frontend/src/app/app.config.ts`). The proposal is a native `fetch` for the single refresh call in `AuthService`, with the marker check inside the existing cross-tab lock.

### QA-04 (merged): notable facts
- **The `provision-admin` command:**
  - excludes `OutboxDispatcher`, `OutboxDispatchJob`, `OrderNotificationDelivery` and `OrderNoticeHandlers` (`@Profile("!provision-admin")`);
  - refuses passwords from any source other than `*_FILE` secret files or the process environment;
  - refuses to run with a web server.
- **Audit:** every attempt writes exactly one `audit_events` record. A success is written in the same transaction as the account.
- **Normal web startup without an `SmsSender` still fails** (intended, tested).

### Environment notes (verified this session)
- One full build failed before any test ran: the Testcontainers PostgreSQL wasn't ready in time (`ContainerLaunchException`). An unchanged rerun passed. Treat such failures as environment problems and rerun.
- **Stale `backend/target/classes`:** switching branches can leave an old migration (for example QA-01's V13) in `target/classes`. Use `./mvnw -B clean verify`.
- The scratchpad directory was wiped twice during the session. Don't rely on it; the spec-check venv must be recreated (see §10).
- `python` is not on PATH; use `py -3`.

## 6. Decisions
**Approved:**
- QA-01 direction: **C** (strict server-side rotation), plus **C′** (browser-side recovery, still to be implemented after approval). **E** (key-bound refresh) deferred to a future ADR. **A, B and D rejected** for production.
- **Do not merge `bugfix/qa-01` or its V13.**
- Session-lifetime values for design and testing: customers 14 days idle and 30 days absolute; admins 8 hours idle and 12 hours absolute. Every token's expiry must be bounded by the session's absolute expiry. The values may be revised if requirements conflict.
- QA-04 design: implemented and merged.

**Awaiting approval:**
- Implementing the family-lock fix (ADR-0025, part 1).
- Implementing the absolute lifetime and its migration (ADR-0025, part 2).
- Implementing C′ (ADR-0023 revision 4).
- Accepting ADR-0023 (rev 4), ADR-0024, ADR-0025 and ADR-0026. **All are Proposed; never mark one Accepted without explicit approval.**
- What to do with `qa/full-application-verification` (merge the QA report or not).
- The SMS provider choice and implementation.
- QA-02 and QA-03.

## 7. Files created or modified in this session
- **On `main` via PR #20:**
  - `AdminProvisioningService`, `AdminProvisioningRunner`, `AuditLog`, plus `@Profile` lines on 4 outbox and notification beans.
  - Tests: `AdminProvisioningIntegrationTests`, `AdminProvisioningCommandIntegrationTests`, `ProvisionedAdminsRefundIntegrationTests`.
  - Docs: `README.md`, `docs/adr/0024-additional-admin-provisioning.md`, `docs/adr/README.md`.
- **On `investigate/qa-01-revocation-race` (local):**
  - `backend/src/test/java/com/bakedandbrowned/identity/RevocationRaceIntegrationTests.java`
  - `docs/adr/0023-refresh-recovery-after-aborted-navigation.md` (revision 4)
  - `docs/adr/0025-absolute-session-lifetime-and-revocation-synchronization.md`
  - `docs/adr/0026-key-bound-refresh-tokens.md`
  - `docs/adr/README.md` (index rows)
  - `docs/qa/probes/qa-01-refresh-recovery-probe.mjs`
- **Uncommitted (this handoff):** `docs/SESSION-HANDOFF.md`, `CLAUDE.md` (new "Current Development State and Session Handoff" section).

## 8. Test results and CI (verified)
- **`main` `e572e5a`:** CI green. Backend 529 tests, 0 failures, 0 errors, 0 skipped. Frontend, compose and spec checks pass.
- **QA-01 trial-merged onto `main`** (worktree since removed): 551 tests, 0 failures. That was the rejected retry design; numbers kept for history.
- **Investigation branch:** `RevocationRaceIntegrationTests` 4 tests, **3 failing by design** (the evidence above). The full build on this branch is therefore expected to fail until the family-lock fix lands.
- **Frontend unit tests** last ran 126 out of 126 passing (QA-01 session). No frontend code has changed since.

## 9. Outstanding issues, blockers and risks
1. **NEW-1 revocation race on `main`.** Security; fix proposed, awaiting approval.
2. **No absolute session lifetime.** A stolen refresh token can keep a session alive indefinitely while the victim is away.
3. **QA-01** is still open. C′ is not implemented. Even after it lands, a response lost in the network still signs the user out (ADR-0026 is the proper fix).
4. **NEW-2:** no production SMS provider, so the web app can't start in production.
5. QA-02 and QA-03 (low).
6. ADR-0024 is Proposed and awaiting review.
7. Production configuration not yet provided: SSLCommerz credentials, manual receiving accounts, SMS provider, persistent JWT key, cookie and domain settings behind HTTPS.

## 10. Next steps, in priority order (each needs explicit approval first)
1. **Family-lock fix (NEW-1):**
   - New branch from `main`.
   - Bring over `RevocationRaceIntegrationTests` (for example `git cherry-pick d1124e5`, or recreate it).
   - Implement the advisory lock in `AuthService.refresh` and `logout`; make the 3 tests pass.
   - Run the full clean build and the spec check; open a PR.
2. **Absolute session lifetime** (ADR-0025, part 2): migration (the new V13), role-based idle and absolute expiry, cookie `Max-Age`, controllable-clock tests.
3. **C′ in the SPA** (ADR-0023 rev 4):
   - native `fetch` with `keepalive` for refresh, the in-flight marker, and the XSRF wait inside the Web Lock;
   - unit tests; re-run the probe;
   - verify on real Safari and Android if available.
4. Decide on the QA report branch, then QA-02 and QA-03.
5. SMS provider ADR and implementation.
6. Later: ADR-0026 (key-bound refresh).

## 11. Commands to resume
```bash
cd /d/Workspace/baked-and-browned
git status && git branch -vv && gh pr list --state open
cd backend && ./mvnw -B clean verify             # full backend build (Testcontainers needs Docker running)
./mvnw -B test -Dtest='RevocationRaceIntegrationTests' -Dsurefire.failIfNoSpecifiedTests=false
cd ../frontend && npm run test:ci                  # frontend unit tests
# Spec consistency check (recreate the venv; the scratchpad is not persistent):
py -3 -m venv <scratch>/specvenv && <scratch>/specvenv/Scripts/python.exe -m pip install -r tools/spec/requirements.txt
<scratch>/specvenv/Scripts/python.exe tools/spec/check_spec.py
# Run the app: follow .claude/skills/run-app/SKILL.md (API dev profile on :8080, web on :4200).
# Browser probe (C'): needs the API on :8080 and playwright-core@1.52.0 with Firefox/WebKit installed
#   (npx playwright@1.52.0 install firefox webkit); then: node docs/qa/probes/qa-01-refresh-recovery-probe.mjs
# Stop servers on Windows by port:
#   Get-NetTCPConnection -LocalPort 8080,4200,4300 -State Listen | Select -Expand OwningProcess -Unique | % { Stop-Process -Id $_ -Force }
```

## 12. Do NOT do without explicit approval
- Merge, push, open PRs, deploy, or change production data or credentials.
- Merge `bugfix/qa-01` or its V13, or merge `investigate/qa-01-revocation-race` as is (it has failing tests).
- Mark any ADR Accepted (0023 rev 4, 0024, 0025 and 0026 are all Proposed).
- Implement the family lock, the absolute lifetime, C′, an SMS provider, QA-02 or QA-03.
- Rebase, reset, force-push, amend published commits, or delete branches or worktrees. Never run `docker system prune`, `docker volume prune` or `docker compose down -v`, or delete Docker volumes or unrelated containers.
- Change production rate limits or security settings to make tests pass. Local, process-only overrides are acceptable only when documented.
- Log or print tokens, OTPs, passwords or secrets.

## 13. Items in the handoff request that could NOT be verified
The request asked to preserve these "E1" facts. **None match this repository**, as checked on 2026-11-20:
- "PR #8: Playwright E1 harness": in this repository **PR #8 is "Phase 2g cancellation"**, already merged, head `c950970`.
- "Current PR head 4523c16": **no such commit exists** in this repository.
- "Backend 201 tests / doctor portal 39 / parent mobile 42 / harness security 13 / fresh-stack smoke test": this project has no doctor portal, parent mobile app or E1 harness. Its backend has 529 tests on `main`.
- "Docker endpoint validation / `DOCKER_HOST` inheritance / Testcontainers cleanup attribution / SMS stub enforced by the harness / E2–E4 not authorized": nothing in this repository or session relates to these.

These look like they belong to **a different project or session**. They are recorded here only so they aren't lost, and **must not be treated as facts about Baked & Browned**.
