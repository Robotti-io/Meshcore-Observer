# v2.5.0 branch implementation status

## QCC retirement and enrollment clarification — 2026-12-02

The operator explicitly selected removal of QCC capabilities from the application,
not just examples. Current uncommitted edits remove private challenges, channel
onboarding/announcements, hint handlers and cumulative command hunts, including
their configuration fields and active persistence APIs/writes. Generic channel
commands, lookup/stats and DM welcome remain. DM response templates now use the
requesting contact's advertised name rather than the conference placeholder.
Old QCC configurations fail strict validation with migration guidance in README.
Historical v25/v26 migrations and tables remain intact; no data is purged and
pending retired-handler replies fail before radio access.

Telemetry enrollment, enable/disable and ordered route editing are settled
**web-UI operations persisted in MetricsStore**. No configuration-file enrollment
or route override is planned. The [telemetry plan](feat-repeater-opt-in-telemetry.md)
records this requirement; its API/security/schema implementation remains pending.
The [bot plan](feat-dm-routing-help-and-contact-priority.md) no longer requires
QCC compatibility. Rich help, routed ACK retries and contact priority remain
v2.5.0 tasks; removing the conference features does not complete those features.

Focused retirement checks passed 292 tests in 17 files before a review-driven
nonempty-channel regression was added. Independent review identified that removing
the discovery validator also removed an existing channel-length check; the shared
interaction schema now preserves that invariant, with a no-enqueue regression.
The reviewer confirmed the correction and found no further blocking issue.

Final lint and diff checks pass. The final frozen-source `npm run test:ci` exits
1: **1,736 passed / one failed / 1,737 total**, 121 files (120 passing),
287.44 seconds. The sole failure is the unchanged actual SQLite-full error-masking
case in `schema-upgrade-recovery.test.js`; no new failure was introduced. Coverage
passes unchanged thresholds: statements 82.74%, branches 81.21%, functions 81.42%,
lines 83.74%. Evidence: `artifacts/qcc-retirement-ci-final.log` and
`artifacts/qcc-retirement-lint-final.log`. An earlier integrated run was stopped
before the review correction and is not final evidence. No live process, radio,
database or remote tracking was changed.

## Release follow-up — 2026-12-02

The operator explicitly keeps **all five testing follow-ups in v2.5.0**:
DM sender-name correction, route-first private delivery, contextual help,
Companion contact priority and per-repeater opt-in/manual-route telemetry.
No scope reduction from the release review was accepted. The two new local
plans are [DM/help/contact priority](feat-dm-routing-help-and-contact-priority.md)
and [opt-in telemetry](feat-repeater-opt-in-telemetry.md); their task IDs supplement
the original 62 children and do not claim remote issue creation or completion.

Accepted DM direction is **three routed attempts with destination-ACK deadlines,
then at most one private flood attempt**, or the single private fallback when no
usable route can be established. This supersedes the earlier no-retry-after-
missing-ACK recommendation as product direction. Concrete protocol/configuration,
storage and failure contracts still require task review. Manual telemetry route
selection likewise revises earlier automatic radius/frontier selection intent;
neither change is implemented by these documents.

Fresh local validation before this planning update: Windows / PowerShell 5.1 /
Node 24.22.0 / npm 11.19.1, `qcc_prep` at `54e5b05` plus existing uncommitted
changes. `npm run lint` and `git diff --check` pass. `npm run test:ci` exits 1:
**1,734 passed / one failed / 1,735 total**, 122 files (121 passing), 322.62 s.
Coverage passes unchanged thresholds: statements 81.86%, branches 80.14%,
functions 80.94%, lines 82.82%. Sole failure: actual SQLite-full error is masked
by unconditional rollback in `telemetry-history.js`; the narrow proposed storage
repair remains unimplemented. Log: `artifacts/v2.5.0-release-review-2026-12-02-tests.log`.

Read-only GitHub verification found 47 open release children and four open epics;
#22–#36 are closed, while #52–#58 remain open despite delivered local records.
No open PR was returned. Current `qcc_prep` pushes do not trigger the configured
workflow. GitHub Actions was explicitly approved in the v2.4 #9 decision; the
missing GitLab/container implementation below is a separate scope decision,
not an automatic reason to replace approved CI during release closeout.

Older R1 request-log-pair language below predates the approved HTTP logging
exception now in AGENTS.md. Keep current debug-only HTTP records, no successful
dashboard info event, and required explicitly emitted linked application events;
do not restore superseded logging behavior while following historical notes.
Earlier November/October validation remains historical. This planning update
changes no runtime, device, database, GitHub tracking or deployment.

**Managed execution — 2026-11-30:** The user authorized proceeding with remaining
Pillar 1 objectives using worker sub-agents while the primary agent reviews and
manages the release. Execution starts from `54e5b05a45ddc50cb62106d8fe38bb5dcafcdb95`.
R1 regression repair has reduced the integrated run to one newly exposed
SQLite-full error-handling failure; R2–R4 acceptance remains incomplete. See the
[managed closeout plan](pillar-1-issues/p1-16.md#implementation-plan--managed-closeout-2026-11-30)
and [operational runbook](pillar-1-validation-runbook.md). Current results are
recorded below; the earlier 137-failure audit remains explicitly historical.
No new protected contract or live operation is approved by this note.

**Current execution result:** `npm run test:ci` exits **1**: **1,725 passed /
1 failed / 1,726 total**, 122 files (121 passing, one failing), **320.07 seconds**.
The sole failure is the new actual SQLite page-cap/full test: the unconditional
rollback in telemetry history masks native `SQLITE_FULL` error 13 with a
no-active-transaction rollback error 1. The proposed minimal source correction
still awaits explicit human storage-boundary approval. No green full baseline,
completed Linux cost gate, manual browser
result or operational acceptance is claimed.

Historical audit: **2026-11-30**. Branch: **`qcc_prep`**. Original reviewed HEAD:
`647ffb783259e902b098e696149f0445aab7dcdd`.

This is the current branch assessment for the four feature plans and all 62
child records. It supersedes their older present-tense delivery summaries;
dated implementation, approval and operational evidence remains historical.
Status describes repository deliverables, not current GitHub issue/project
state or deployed radios. No GitHub records were read or changed in this review.

## Historical branch and release baseline

- `qcc_prep` and the local `origin/qcc_prep` tracking ref point to the reviewed
  HEAD. It contains `release-v_2_5_0` at `b868254` plus **five commits**. No fetch
  was performed, so tracking refs are a local snapshot of remote state.
- The initial working tree had one untracked user document,
  `Threat Model Review - 2026-11-20.md`; it was preserved. This reconciliation
  changes documentation only and does not implement or approve feature work.
- Application/package-lock version remains **2.4.0**. Package and installed
  MeshCore.js version are **1.15.1** (`^1.15.1` declared), rather than the 1.15.0
  used in the historical protocol assessments. Recheck version-sensitive
  capabilities against supported firmware during final validation.
- MetricsStore now migrates through **v27**: v21 owner-info, v22 reply lifecycle,
  v23 suppression, v24 private welcome state, v25 command discovery/cooldowns,
  v26 QCC challenge/hint state, and v27 Companion channel-send diagnostics.
  A historical v21-only live-upgrade gate does not certify this full chain.
- The checkout has GitHub Actions CI in `.github/workflows/ci.yml`, covering
  pushes to `main`/`release-*` and pull requests targeting those branches.
  A push to `qcc_prep` alone does **not** trigger that workflow. The matrix is
  Windows/Linux with Node 22/24. No GitLab CI/container build definition was
  found in this checkout; the repository's deployment requirement remains a
  release-readiness gap requiring separately approved work.

## Overall progress

| Pillar | Branch assessment | Remaining release work |
| --- | --- | --- |
| 1 — Telemetry/reporting | Fifteen scoped deliverables P1-01–P1-15 are present; P1-16 remains incomplete. | Current regressions; full upgrade/recovery, representative performance/browser/RF/soak evidence; exact CoreScope ingestion provenance. |
| 3 — Enhanced bots | P3-01–P3-07 research/decisions/implementation delivered; P3-08–P3-10 and P3-13 partial. | Persistent-scope fixtures now pass; hardware/uncertain-session/combined acceptance remains, plus durable private delivery/routing-policy reconciliation, live ACKs, topology decision and complete reporting. |
| 2 — Simplified setup | All 17 child deliverables remain pending. Existing configuration validation and Scheduled Task scripts are prerequisites. | Architecture/platform decisions, doctor, secure setup APIs, safe apply/recovery, wizard/forms, import/export, installers/services and full platform validation. |
| 4 — UI/UX | Existing reporting dashboard supplies partial foundations; no child has evidence of full pillar-specific acceptance. | Canonical design/asset audit and decisions, shared setup/dashboard patterns, offline charts, product-wide accessibility/responsiveness/performance and contributor guidance. |

“Delivered” means the scoped artifact/code exists, with the recorded historical
validation and relevant fixtures. It does not mean the current branch passes
all regression checks or that release-level operational acceptance is complete.
No remaining child has been silently deferred out of v2.5.0.

## Pillar 1 child assessment

| Child / issue | Status | Evidence / remaining work |
| --- | --- | --- |
| P1-01 / #22 | Delivered research | `remote-capability-notes.md`, `topology-protocol-notes.md`; retain historical version limits and verify current deployed capabilities separately. |
| P1-02 / #23 | Delivered decisions | `pillar-1-decisions.md` and `telemetry-contracts.md`; later delivery/live gates have their own owners. |
| P1-03 / #24 | Delivered | `src/metrics/run-history.js`, `run-schemas.js`, store and run/recovery tests. |
| P1-04 / #25 | Delivered | `process-measurements.js`, `runtime-events.js`, sampler and resource/event tests. |
| P1-05 / #26 | Delivered | Verified advert/registry persistence and `test/metrics/advert-history.test.js`, `test/nodes/verified-reception.test.js`. |
| P1-06 / #27 | Delivered; regression repaired | Topology parser/observer/history and queries exist; realistic current-chain downgrade fixtures repair the migration regression and this suite passes in the latest complete run. |
| P1-07 / #28 | Delivered | Accepted usage versus terminal outcome queries and `test/metrics/bot-usage.test.js`. |
| P1-08 / #29 | Delivered | Remote request coordinator, radio command/airtime ownership and corresponding tests. |
| P1-09 / #30 | Delivered | Region history/migration/read modules and retention/reopen tests. |
| P1-10 / #31 | Delivered | Region adapter/scheduler and entrypoint integration; live combined-workload evidence remains #37. |
| P1-11 / #32 | Delivered | Region payload/publisher/transport and durable publication tests; downstream provenance still #37. |
| P1-12 / #33 | Delivered | Status/sensor/neighbour/owner-info decoding, telemetry store/reads and tests. |
| P1-13 / #34 | Delivered; validation open | Neighbour frontier, guest sessions, polling/exchange budgets and entrypoint fixtures; latest code needs a new complete operational soak and green regression run. |
| P1-14 / #35 | Delivered | Bounded historical APIs in `src/web/metrics-server.js` and HTTP/schema tests. |
| P1-15 / #36 | Delivered | Reporting views/adapters/request ownership in `src/web/`; manual representative UI/performance acceptance remains #37/#83. |
| P1-16 / #37 | Incomplete | Closeout items below; historical October broker/startup snapshots do not prove current operation. |

P1-16 still requires exact reporter/target/original-observation-time correlation
in downstream CoreScope; a PUBACK is insufficient. Also outstanding are agreed
numeric budgets and a comparable baseline, a complete soak of the latest
polling code under mixed radio/bot traffic, representative browser/update costs,
isolated WAN/broker-loss recovery, actual full/locked SQLite and pruning faults,
and an approved existing-database upgrade/restart check through **v27** with
record preservation and foreign-key integrity. Preserve all historical evidence
in [the closeout report](../../pillar-1-closeout.md); no live state was inspected
or changed on 2026-11-30.

## Pillar 3 child assessment

| Child / issue | Status | Evidence / remaining work |
| --- | --- | --- |
| P3-01 / #52 | Delivered source research | `p3-bot-capability-assessment.md` supplies versioned protocol/library evidence; update capability verification for installed 1.15.1 and actual firmware during validation. |
| P3-02 / #53 | Accepted decisions; deviations unresolved | Human acceptance dated 2026-11-01 in `pillar-3-decisions.md`; persistent scope and QCC private routing require the reconciliation below. |
| P3-03 / #54 | Implemented | `RadioManager.getCompanionIdentity()` validates current generation/name; disconnect/reconnect/rename/Unicode fixtures exist. Rename refresh is reconnect-based. |
| P3-04 / #55 | Implemented | `command-target.js`, `requiresTarget` config checks and channel intake; NFC, literal case-sensitive tags, ambiguity and legacy fixtures exist. |
| P3-05 / #56 | Implemented | v22 lifecycle/policy/ACK storage, durable dispatch claim and unknown-on-restart recovery; store fixtures exist. Storage support alone is not an ACK producer. |
| P3-06 / #57 | Implemented, exact handlers only | `reply-suppression.js`, v23 candidate index and atomic pending-only resolution; lookup/stats lack approved satisfactory-response matchers. |
| P3-07 / #58 | Implemented with explicit limitation | `reply-scope-policy.js` and config/queue snapshots enforce scope/fallback; explicit unscoped sends fail closed because the current send path cannot enforce them. |
| P3-08 / #59 | Partial; fixture regressions repaired | Persistent scoped sends, next-send clearing and corrected no-op radio guards now have passing fixtures. Hardware, uncertain-session and combined-workload acceptance remain incomplete; this test repair does not close the child. |
| P3-09 / #60 | Partial QCC implementation | `DirectMessageBot` validates/deduplicates known-contact intake and reuses handlers; it sends immediately instead of enqueuing durable private interactions. Complete allowlist/policy/privacy/recovery acceptance and adversarial tests. |
| P3-10 / #61 | Partial; policy conflict | Private text sends are serialized and bounded, but bypass ReplyQueue/AirtimeCoordinator. `resetPath()` deliberately clears contact routes before sending a private flood, then sends on the stored path if reset fails. Reconcile with the planned preserve-contact-route/durable-delivery contract before completing this child. |
| P3-11 / #62 | Incomplete | Store ACK fields exist, but no application `SendConfirmed` consumer correlates private attempts, records ACK deadlines/latency, or handles late/duplicate/restart outcomes. |
| P3-12 / #63 | Pending decision | No scoped topology/private-routing assessment delivered; record a supported integration or explicit no-integration conclusion. Current route reset does not answer this research task. |
| P3-13 / #64 | Partial | Lifecycle totals and v27 channel-send diagnostics/API/dashboard exist. Full targeting/suppression/private/ACK/scope/fallback reporting with approved dimensions/ranges/privacy is absent. Channel-send OK/ERR/mesh echo is distinct from private destination ACK. |
| P3-14 / #65 | Incomplete | Current regression failures plus separately authorized multi-bot/RF, restart/recovery, contact-prefix, scope and ACK evidence remain; update operator guidance to the final reconciled policy. |

Two contract differences must remain visible rather than being treated as
completed original acceptance:

1. The accepted decision record describes scope restoration after sends. Later
   operator direction (2026-11-18) intentionally retains channel scope until the
   next send replaces/clears it. Align decisions, every default-scope consumer,
   failure handling with that later direction. The managed execution corrected
   the old restoration fixtures while preserving persistent scope; hardware and
   full combined acceptance remain.
2. QCC private delivery intentionally resets the contact path to force a private
   flood. The general v2.5.0 plan preserves Companion-maintained paths and uses
   durable shared delivery. Document/approve the final intended exception or
   implementation adjustment through #60/#61. A private encrypted flood is not
   a public channel reply, but it changes route ownership and RF behavior.

The branch additionally implements QCC onboarding/welcome/challenge state,
command discovery/hints, zero-hop advert scheduling, observer-status refresh
configuration and channel-send diagnostics. These additions are present in
code/README/examples, but do not close the missing generic private lifecycle,
ACK, reporting or release validation criteria.

## Pillar 2 child assessment

All 17 remain pending as scoped deliverables. Central AJV configuration and
manual startup/service scripts are reusable foundations, not a setup product.
There is no `setup` or `doctor` package script, setup admin API/wizard, candidate
activation/recovery mechanism, guided installer or Linux service implementation.

| Children / issues | Remaining deliverables |
| --- | --- |
| P2-01–02 / #66–67 | Reviewed setup/security/activation architecture and supported platform/distribution matrix. |
| P2-03 / #68 | Static doctor and reusable complete candidate validation without side effects. |
| P2-04–06 / #69–71 | Secure setup entry/API, recoverable multi-file apply and resumable wizard. |
| P2-07–09 / #72–74 | Radio, broker, bot/general forms and explicitly requested bounded connection checks; represent the final bot/telemetry schemas. |
| P2-10–11 / #75–76 | Existing-install reconfiguration and secret-safe validated import/export. |
| P2-12–16 / #77–81 | Windows/Linux/Pi installers, approved automatic startup/service integrations and authorized lifecycle/status controls. |
| P2-17 / #82 | Full platform, upgrade/recovery, secret, accessibility and operator-guidance validation. |

## Pillar 4 child assessment

| Child / issue | Status | Remaining acceptance |
| --- | --- | --- |
| P4-01 / #38 | Pending research | Approved canonical references/assets/licenses and a current frontend gap inventory. |
| P4-02 / #39 | Pending decisions | Reviewed product-wide navigation, visualization, browser/accessibility/offline standards. |
| P4-03 / #40 | Partial foundation | CSS has chart/control tokens, system typography and OS dark support; complete approved Robotti tokens and contrast review. |
| P4-04 / #41 | Partial foundation | Dashboard controls/tables/status patterns exist; approved shared setup/form patterns and validation remain. |
| P4-05 / #42 | Incomplete | Chart.js still loads from jsDelivr; fallback text/tables do not satisfy cold-cache offline core charts. Approved assets/local delivery and CSP/dependency review remain. |
| P4-06 / #43 | Partial dashboard | Overview/packets/brokers/bots/repeaters navigation and hash/focus handling exist; integrate approved whole-product/setup hierarchy and drill-down. |
| P4-07 / #44 | Partial dashboard | Scrollable tables and bounded details exist; complete consistent approved filters/search/sort/long-value behavior. |
| P4-08 / #45 | Partial dashboard | Dataset states, last-good values and stale-request cancellation exist; validate all workflows and partial/offline cases. |
| P4-09 / #46 | Partial dashboard | Chart palettes, units and tables exist; complete approved non-color differentiation and accessible alternatives. |
| P4-10 / #47 | Partial dashboard | Narrow-screen CSS exists; validate populated dashboard and future setup across approved viewport/touch targets. |
| P4-11 / #48 | Partial dashboard | Skip link, visible focus, headings/status/table semantics exist; integrated keyboard/assistive-technology validation remains. |
| P4-12 / #49 | Partial dashboard | Reduced-motion rule exists; complete approved interaction/motion review across all views/forms. |
| P4-13 / #50 | Partial dashboard/docs | Metric units/range/help and recovery copy exist; harmonize final bot/setup semantics and operator guidance. |
| P4-14 / #83 | Incomplete | Supported browser/viewport, assistive technology, cold-cache offline, representative render/SSE costs and all-pillar workflow evidence. |
| P4-15 / #51 | Pending | Contributor guide for the approved implemented product patterns; existing general CONTRIBUTING.md is not this deliverable. |

## Current managed-execution validation — 2026-11-30

Execution baseline: `54e5b05a45ddc50cb62106d8fe38bb5dcafcdb95` plus the
reviewed, uncommitted worker changes. Environment: Windows / PowerShell 5.1 /
Node 24.22.0 / npm 11.19.1 / Vitest 5.0.3. No commit or GitHub update was made.

- Root-coordinated `npm run test:ci`: **failed, exit 1**; **1,725 passed, one
  failed, 1,726 total**, **121 passing / one failing file of 122**, duration
  **320.07 seconds**. Full local output: `artifacts/p1-managed-ci.log`.
- Coverage passes unchanged thresholds: statements **81.88%** (minimum 72),
  branches **80.20%** (71), functions **80.94%** (73), lines **82.85%** (70).
  The passing coverage percentages do not make the one-failure run green.
- Focused verification: contract regression **97/97**; final entrypoint
  **143/143 across six files**; repaired bot no-op-guard run **234/234**;
  combined bot and preview **315/315 across 19 files**, including **seven
  dashboard-preview tests**. Earlier focused bot/radio **308/308** is retained
  as an earlier scoped result, not the latest combined count.
- Root lint initially found a no-control-regex issue in the ignored Linux
  helper. The worker replaced its ANSI regex with built-in
  `stripVTControlCharacters`; final root `npm run lint` passes, exit **0**
  (`artifacts/p1-managed-lint-final.log`). Root `git diff --check` also passes.
- Five current-chain upgrade/recovery tests were added. All pre-existing
  regression failures are absent from the latest complete run; the sole
  failure is the new real `SQLITE_FULL` error-preservation test. Proposed repair:
  ignore only the expected no-active-transaction rollback after SQLite's
  automatic rollback, rethrow the original native error, and retain unexpected
  rollback failure with the original error through an `AggregateError`.
  Approval, production edit and a passing reviewed rerun remain pending.
- Synthetic preview now has the repository script
  `npm run preview:dashboard -- populated` (also `empty` and `unavailable`). It
  uses real viewer routes and in-memory synthetic data without radio, MQTT,
  real database or added dependencies. Root launched it and stopped its owned
  process after browser access was blocked. Browser-host access was unavailable;
  native Edge control approval timed out. **No manual UI, keyboard, viewport,
  accessibility, render-cost or SSE-update result was obtained.**
- Read-only WSL inventory confirms Ubuntu-24.04 already running in WSL2 and
  `uname` confirms Linux **6.18.58.1**. Native Linux Node is absent and the
  discovered npm resolves to a Windows wrapper; neither establishes Linux test
  execution. A pinned Linux Node **22.13.0**, isolated ext4 workspace,
  checksum-verified source/runtime and locked `npm ci` plan plus five cost
  tests are prepared in `artifacts/p1-linux-performance.mjs` and its stage.
  Provisioning/install/cost execution has **not** run; it requires the green
  Windows gate and a fresh stage after the storage fix because hashes change.
- No live radio, broker/CoreScope action, deployed migration/restart or remote
  issue/project update occurred. P1-16 and epic acceptance remain incomplete.
- Independent challenge review of synthetic preview and corrected no-radio
  guards found no blocking issue. Source/tests are frozen pending the narrow
  storage decision; `src/metrics/telemetry-history.js` remains unchanged.

## Historical pre-execution validation — 2026-11-30

Environment: Windows, PowerShell 5.1, Node **24.22.0**, npm **11.19.1**,
installed Vitest **5.0.3**. Repository scripts were inspected before execution.

- `npm run lint`: passed on 2026-11-30.
- `npm test`: **1,568 passed / 137 failed / 1,705 total**, 120 files (26
  failing). The completed functional JUnit report is preserved locally as
  `artifacts/v2.5.0-branch-review-functional.junit.xml`.
- `npm run test:ci`: **failed, exit 1**, with the same **1,568 passed / 137
  failed**, 94 passing / 26 failing files, duration **563.26 seconds**. Local
  full output is `artifacts/v2.5.0-branch-review-tests.log`; the final JUnit
  report is `artifacts/junit.xml`. These are ignored local evidence artifacts.
- Coverage passes the unchanged thresholds despite the test failures:
  statements **80.30%** (minimum 72), branches **78.95%** (71), functions
  **79.89%** (73), lines **81.05%** (70). Coverage does not make this run green.
- Absolute performance budgets are enforced only on Linux by
  `test/fixtures/cost-targets.js`. Windows executes the same synthetic workloads
  and reports timings, but a passing Windows cost test does not prove those
  numerical gates. Linux evidence remains required.
- Documentation links and `git diff --check`: verified as part of this
  reconciliation (88 Markdown files, no missing local destinations or heading
  anchors). There is no repository Markdown-check script; a temporary local
  JavaScript inspection checked links. No source, schema, dependency, CI or
  runtime setting changed.
- No hardware/RF, deployed database migration, broker/CoreScope operation,
  manual browser/assistive-technology test, Linux/Node 22 run or remote CI run
  was performed. Historical tests and soaks are not recertified by this review.

### Historical pre-execution failure groups

The pre-execution functional and coverage runs agreed on 137 failures. Their
groups below document the starting triage, not current unresolved failures.
The latest complete managed run has one newly exposed SQLite-full failure.

| Area | Failed tests | Observed mismatch / owning follow-up |
| --- | --- | --- |
| Channel bots | 40 | Command call counts and scope-restoration expectations conflict with the new send lifecycle; also inspect argument/delivery/error assertions. #59/#65. |
| Direct bot | 3 | Private fixtures lack `clearFloodScope()`; expected sends/welcome progress are absent. Complete meaningful routing/failure/queue acceptance rather than only adding a mock. #60/#61/#65. |
| Entry/radio integration | 49 | All 31 region-discovery entrypoint cases fail; run-history (1), telemetry polling (6), telemetry startup (4) and remote-request integration (7) also fail with missing/extra commands, timeout and shutdown/recovery expectations. #37/#65. |
| Store/migration/lifecycle | 28 | Rollback/downgrade fixtures encounter existing v24 tables, supported-schema expectations still name v23, and outcome assertions omit `delivery-unknown`; restore current-chain upgrade/reopen/rollback and lifecycle proof. #37/#56/#64. |
| MQTT signing | 6 | LetsMesh signing fixtures fail with missing `signal` context; reconcile the current Companion signing contract and inspect failure/cleanup behavior. #37/#65 release regression baseline. |
| Flood advert scheduling | 4 | Startup/quiet-air/send expectations time out or differ after scope-clear changes. Validate alongside scoped/private/default senders. #59/#65. |
| Configuration/logging/viewer | 7 | Flood interval validation (1), linked request/app logging (1), HTTP reporting/logging (4), dashboard outcome shape (1). Confirm intended contracts before changing tests or protected behavior. #37/#64/#65. |

This historical audit made no source fixes or contract changes. The later
managed execution repaired fixtures and restored the existing mandatory request
logging behavior. Linux numerical gates and hardware/RF evidence remain
unverified; neither the original audit nor current focused passes closes them.

## Recommended remaining sequence

1. Obtain the explicit decision on the narrowly proposed SQLite-full
   error-preservation repair, implement only that approved change, then rerun
   lint/full coverage without weakening gates. The latest integrated run has
   one failure, not the historical 137.
2. Reconcile #59–#61 policy and complete durable private delivery, then #62 ACK
   production/correlation. Record #63's topology decision explicitly.
3. Complete #64 reporting and #65 integrated bot acceptance; finish #37's latest
   upgrade/soak/fault/CoreScope evidence alongside this work.
4. Resolve #66/#67 setup architecture/platform choices and #38/#39 design
   evidence/standards. Deliver #40/#41 shared foundations before setup screens.
5. Implement the remaining setup and UI children through their recorded
   dependencies, then complete #82/#83 cross-product validation.
6. Review package/release versioning and container/GitLab pipeline readiness
   through separately approved release work. No release, protected-contract
   change or deferral is authorized by this status reconciliation.
