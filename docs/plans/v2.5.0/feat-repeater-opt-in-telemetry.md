# Feature: Per-repeater opt-in telemetry with operator-selected routes

Date: 2026-12-02. Status: requested product direction; planning only.
Release: explicitly included in v2.5.0 by the operator alongside the
[DM/help/contact follow-up](feat-dm-routing-help-and-contact-priority.md).
Baseline: `qcc_prep` at `54e5b05` plus existing uncommitted changes.

## Requirements and direction

Replace broad automatic telemetry target selection with explicit enablement for
each chosen repeater. The operator selects repeater X from the known repeater
list and defines its outbound path using an ordered list of known repeaters.
Manual route intent is authoritative until edited; learning more topology does
not enroll another target or silently replace that route.

**Confirmed interface and persistence:** Enrollment, enable/disable and manual
route editing happen through the web UI and persist in the existing SQLite
MetricsStore. Configuration files do not enroll targets, supply target routes,
override saved enrollment or serve as a second source of enrollment state.
Existing runtime gates and credential handling are separate concerns; enrolling
a repeater must not require editing configuration files. Storage ownership and
the operator interface are settled requirements; concrete schema/API/security
details remain implementation design work.

This revises the existing radius/frontier-driven polling direction. It does not
remove passive capture, verified inventory, historical observations or lookup.
Anonymous OBS-02 region discovery is independently configured and must have an
explicit documented disposition; telemetry opt-in does not implicitly enable or
disable that separate feature.

The five testing follow-ups remain release scope. Architecture, schema/migration,
configuration compatibility, admin authorization and API designs below are
proposals requiring concrete review, not authorization to change live settings,
contacts, databases or firmware.

## Implementation Plan

### 1. Feature Summary

Make telemetry a deliberate per-repeater operation with a visible, durable route
configuration. Retain the existing store, scheduler, guest-session, RF budget,
save-first and radio ownership seams. Deliver the target/route workflow without
turning the existing unauthenticated dashboard into an administrative endpoint.

### 2. Relevant Existing Architecture

- `src/telemetry/polling-config.js` and `polling-schemas.js` load version-1
  credential assignments and optional target decoding profiles. `targets` and
  `groups` are not an authoritative enrollment allowlist; unassigned targets may
  consume the default guest credential.
- `src/telemetry/polling-scheduler.js` pages
  `MetricsStore.queryTelemetryPollCandidates()` and selects routes from fresh
  verified adverts or topology evidence. `excludedTargets` is a veto, not opt-in.
- `src/metrics/telemetry-poll-state.js` and topology modules supply automatic
  candidates, persisted reservations/deadlines and neighbour frontier expansion.
- `src/radio/remote-request-coordinator.js` owns contact preflight, guest/login
  authority, response correlation, route/trace preparation and exchange budgets.
  `telemetry-contact-manager.js` applies inferred routes to device contacts.
- `MetricsStore` is always on and owns queryable datasets and migrations through
  v27. Dashboard routes in `src/web/metrics-server.js` are currently read-only.
- Setup/admin architecture is not implemented (#66/#69/#70). Adding persistent
  enable/disable/route controls creates a protected administrative write boundary.

### 3. Proposed Approach

Keep the existing global telemetry enable setting as an emergency/startup gate;
it grants no target enrollment by itself. Store an explicit target selection per
Observer identity and full target key, written through web-UI administration.
Proposed store-owned record: enabled
state, ordered intermediate repeater full keys, route revision, update time and
configuration version. Keep secrets in the existing private credential loader;
do not duplicate them into selection rows, UI responses or logs.

Use full public keys in saved routes; labels and wire prefixes are derived views.
Represent a directly reachable target as an explicit empty intermediate-hop
list, distinct from a missing route. The destination is not duplicated as an
intermediate relay. Check known verified repeater identity, duplicate/self hops,
supported hash widths, prefix collisions, packed length and command capacity
before accepting a route. A selected relay need not itself be telemetry-enabled.
List membership and manual selection establish operator intent, not physical
reachability; use approved preflight/trace verification on that exact route.

Unselected repeaters must never receive telemetry login, trace or collection RF
because of topology expansion, default credentials, old pending state or a newly
received neighbour report. Filter bounded candidate reads at the authoritative
selection seam, and recheck target/route revision before reservation and send.
Do not scan the whole automatically discovered mesh merely to filter it later.

An invalid/unavailable manual route defers that target with a useful reason.
Do not silently choose another route, enroll a relay, or flood telemetry. Route
edits invalidate stale preparation/session proofs as appropriate while preserving
historical results and budgets. Disabling revokes future admissions immediately;
already transmitted requests cannot be unsent and retain truthful outcomes.

Required operator flow: Repeaters list → choose target → enable telemetry → pick
ordered relay entries (or direct) → validate/review → save/apply → see actual
pending/verified/failed state and collection history. Route tests are explicit RF
actions, never triggered by opening the editor. Design the smallest reviewed
admin surface using setup owners #66/#69/#70; loopback alone is not authorization.
Do not expand the entire installer/wizard scope merely to add this workflow.

### 4. Impacted Areas

- Config/policy schemas and compatibility loader; a reviewed version transition.
- MetricsStore selection/route persistence, migration, bounded reads and revision
  checks integrated with existing telemetry reservations/deadlines.
- Poll scheduler, remote coordinator and contact/trace route preparation.
- Authorized target/route write boundary, validation/error handling and current
  repeater views; status/history reads remain clear and secret-safe.
- `test/config/`, `test/metrics/`, `test/telemetry/`, `test/radio/`, `test/web/`,
  entrypoint fixtures, operator docs and prior P1/P3 decision records.

### 5. Task Breakdown

#### TEL1: Decide enrollment, route and compatibility contracts
- Objective: Specify exact opt-in semantics before changing polling behavior.
- Changes: Preserve settled web-UI/SQLite authority; review global gate, per-observer ownership,
  route representation/limits, explicit apply/restart behavior and independent
  OBS-02 behavior. Specify version-1 policy transition without silently enrolling
  targets from credential/profile assignments or old poll history. No file-based
  enrollment or route override is introduced, including during upgrade.
- Done: Reviewed DTOs and migration/configuration behavior; deterministic outcome
  for existing installations. Recommend explicit operator enrollment on upgrade,
  with actionable startup guidance instead of implicit broad polling.
- Validation: Enumerate absent/disabled/empty policy, old config, restored DB,
  changed Observer identity and container environment cases before coding.

#### TEL2: Persist enrolled targets and versioned manual routes
- Objective: Give queryable selection state one durable owner.
- Changes: Add only reviewed incremental MetricsStore schema/query operations,
  strict centralized AJV schemas, atomic target/route updates and concurrency
  revision checks. Keep credentials separate and preserve old history/IDs.
- Done: Web-UI-saved enrollment/routes are the sole target-selection authority.
  Restart preserves selection/routes; failed writes leave prior known-good
  state; stale edits cannot overwrite a newer route silently.
- Validation: Upgrade/reopen/rollback, disabled targets, route revisions, FK
  integrity, capacity/write failure and observer-identity separation tests.

#### TEL3: Enforce enrollment at candidate and RF admission boundaries
- Objective: Eliminate automatic telemetry enrollment.
- Changes: Select due enabled targets using bounded store queries; retain saved
  intervals/backoff, fair paging, exclusions and global disable. Recheck current
  enabled state/revision in ready/reserve/send and after guest-login/exchange
  continuations. Keep topology history diagnostic rather than enrollment.
- Done: Unselected targets cause zero telemetry trace/login/collection RF,
  including default-credential and recovered-reservation paths. Selected relays
  do not become targets; disabling cannot fabricate a completed result.
- Validation: Dense unselected inventory, selected keys beyond old page limits,
  neighbour expansion, excluded selected targets, in-flight disable/revision,
  restart, clock rollback, fairness and all-disabled zero-RF entrypoint tests.

#### TEL4: Apply and verify the operator's exact route
- Objective: Respect manual route ownership through contact/trace preparation.
- Changes: Resolve saved full keys into supported unambiguous wire prefixes at
  dispatch; preserve contact metadata and integrate the contact protections in
  DM6. Validate/test the exact selected route without automatic replacement.
  Define how confirmed route failure affects that target's backoff/status.
- Done: Direct versus unknown is explicit; invalid or changed routes defer;
  automatic advert/frontier evidence cannot overwrite the selected path.
- Validation: Direct, multihop, duplicate/self/destination relay, stale/deleted
  node, prefix collision, width/capacity limits, route changes during preflight,
  failed trace/contact write and protected-full-table cases.

#### TEL5: Add reviewed target/route administration
- Objective: Provide the web UI's required database-backed enrollment write path.
- Changes: Produce the concrete authentication/local authorization, CSRF/origin,
  strict DTO, error/logging and activation design using setup architecture owners.
  Implement only that reviewed slice. Separate validation/save from explicit
  radio tests; use optimistic revision checks and protect credentials.
- Done: Authorized operators can enable/disable and edit ordered routes;
  unauthorized/invalid requests have no store/device effects. Failed activation
  is distinguishable from a successful save.
- Validation: Auth/CSRF/origin as applicable, malformed/unknown fields, invalid
  keys, stale revisions, no-side-effect validation, secret redaction and failed
  persistence/activation tests. Protected API/auth changes require approval.

#### TEL6: Integrate repeater selection and route editing UI
- Objective: Let operators configure the feature from the existing repeater list.
- Changes: Add enable state and ordered relay selection with names plus stable
  identity hints; explicit direct route, review/save, errors and stale-edit
  recovery. Display configured route separately from observed topology and
  actual reachability, along with last collection/status/history.
- Done: No enablement or RF test occurs merely by viewing a row. Disabled/stale/
  unverified/unreachable states remain understandable; historical results survive.
- Validation: Populated/empty/offline/missing-relay cases, keyboard order editing,
  narrow screens, long/duplicate names, escaping and superseded requests.

#### TEL7: Reconcile evidence and complete release acceptance
- Objective: Replace outdated automatic-selection acceptance with the reviewed
  opt-in behavior without claiming older soaks prove it.
- Changes: Update #34/#37 evidence and decision/docs, existing policy examples,
  selected-target RF budgets, contact priority, upgrade/recovery and operator
  guidance. Coordinate #65/#82/#83 for combined workflows.
- Done: All five follow-ups are accounted for in the v2.5.0 release checklist;
  selected-only RF and actual route use have direct evidence.
- Validation: Focused tests, lint/full test/coverage scripts, Linux cost gates,
  browser/admin checks and separately authorized selected-target mixed-RF soak,
  disconnect, contact pressure and deployed upgrade/recovery verification.

### 6. Risks and Edge Cases

- Manual paths may fail even when every relay is known. Do not equate selection
  with verified connectivity or silently restore automatic route discovery.
- Saved full identities can encode to colliding short prefixes. Reject ambiguous
  routes rather than routing by matching labels or the first inventory result.
- Old reservations/session proofs must not bypass a disabled target or changed
  route, especially during restart, exchange continuations or failed persistence.
- UI writes introduce a security boundary absent from the current viewer; basic
  per-target functionality must not wait on every installer/service deliverable.
- Shared device contacts require coordinated ownership with DM work. Disabling
  telemetry alone does not authorize deleting existing repeater contacts.

### 7. Open Questions / Assumptions

- Accepted scope: per-repeater enrollment and manually chosen routes are included
  in v2.5.0. They replace broad automatic target selection for this planned model.
- Settled: the web UI enrolls targets and edits routes; MetricsStore persists
  those choices. Configuration-file enrollment is excluded from the design.
- TEL1 must settle route activation by validated restart versus controlled live
  apply; no live reload behavior or unauthenticated viewer writes are assumed.
- Confirm the retained global radius as a safety cap versus removal from target
  eligibility, and requirements for repeater evidence freshness on saved routes.
- Confirm whether telemetry-off also means disabling independent OBS-02 requests;
  passive inventory/history remain useful under either decision.
- Agree explicit route-test action, permission handling, per-target component/
  interval needs and exact old-config transition before expanding the DTO.

### 8. Suggested Execution Order

1. TEL1 with DM2/DM6 and the minimal setup/admin architecture decisions.
2. TEL2 then TEL3: durable authority and proven selected-only admission.
3. TEL4 with DM6 protections: exact-route behavior and contact safety.
4. TEL5 then TEL6: authorized operations and the operator-facing route editor.
5. TEL7 with DM8: combined release checks using the final behavior.

Existing #34/#37 telemetry owners retain integrated acceptance; #66/#69/#70 own
shared admin/activation foundations. This local plan creates no GitHub issue,
reopens no closed child and certifies no live environment.
