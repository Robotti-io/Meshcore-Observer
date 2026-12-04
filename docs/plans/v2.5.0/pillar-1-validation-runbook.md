# Pillar 1 operational validation runbook

Prepared: **2026-11-30**. Execution starts from `qcc_prep` at
`54e5b05a45ddc50cb62106d8fe38bb5dcafcdb95`. Owner:
[P1-16 / #37](pillar-1-issues/p1-16.md#implementation-plan--managed-closeout-2026-11-30).
The primary agent manages/reviews; assigned workers make scoped changes and
report evidence. This document prepares reviewable work. Its unchecked actions
are not recorded as executed or as individually approved live operations.

## Entry conditions and evidence manifest

- [ ] R1's reviewed full lint, functional and coverage runs are green at the
  exact candidate revision. Preserve logs and command exit codes.
- [ ] Identify each actual instance by operator-confirmed host, runtime
  directory, dashboard address, process/service identity, connected Companion
  full public key and firmware/protocol/SDK versions. Historical ports 3000 and
  3003 are not sufficient identification of current processes or data.
- [ ] Record source revision, Node version, schema version, non-secret config
  fingerprint/settings, enabled producers, broker destinations/region opt-ins,
  telemetry radius/refresh/credential-role references and publication identity.
  No password, token, private key, private text or secret-file content enters
  the manifest/logs.
- [ ] Identify exact database path and its single process owner, retention
  policy, initial dataset counts/time coverage and checkpointed storage size.
  Do not open a second connection or copy an actively owned database merely
  for convenience.
- [ ] Agree baseline/candidate workload, observation duration and pass/fail
  limits before collecting the comparison. Use the same hardware/configuration
  and comparable retained datasets; record interference and noncomparability.
- [ ] Obtain action-specific operator scope for the named instances, rollout,
  stop/start, owned backup/restore and migration, RF traffic and any broker or
  downstream access. Reuse already granted current-session authorization where
  it covers the exact action; October descriptions alone do not establish it.

Every evidence row records phase/case, exact revision and configuration
fingerprint, environment, original run/request/observation IDs, start/end UTC
timestamps and operator-local times, expected outcome, actual outcome and
artifact location. Keep observation time distinct from ingestion/inspection time.

## Existing budgets and unresolved measurement choices

The following are current code/test contracts, not permission to change a
running configuration. Use the candidate's validated settings in the manifest.

| Measure | Existing contract | Evidence source |
| --- | --- | --- |
| Normal durable write p95 | Below 10 ms on Linux | `test/fixtures/cost-targets.js` and the owning cost fixture |
| Bounded read/claim/backfill p95 | Below 100 ms on Linux where asserted | Region/telemetry/topology cost tests |
| Topology proximity p95 | Below 150 ms on Linux | `TOPOLOGY_PROXIMITY_P95_TARGET_MS` |
| Target-exchange RF attempts | Default cap 6, including trace/login/data/failed writes | `docs/telemetry-polling.md` bounded-exchange contract |
| Exchange window/step/rest floor | Defaults 300 seconds / 1 second / 60 seconds | Same operating contract; configured values remain authoritative |
| Remote cooldown after exchange | At least `max(restMs, usedAttempts * max(minIntervalMs, ceil(60000 / maxPerMinute)))` | Same operating contract; default one-per-minute policy owes six minutes after six attempts |
| Collection response wait | Requested floor 60 seconds, capped by configured shared response ceiling | Checked-in ceiling is 45,000 ms; historical port-3003 next-start override was 90,000 ms, not a current-state claim |
| Collection retries | Default three attempts per component cycle, persisted backoff default 15 minutes capped at 360 | Same operating contract; no immediate retry loop or deadline reset |

**Unresolved choices:** No approved final soak duration, target/dataset count,
CPU/RSS growth limit, capture-loss tolerance, foreground bot/advert wait limit,
browser render/SSE-update threshold or comparative regression percentage was
found in the closeout records. The operator/reviewer must set them explicitly
for the manifest. A short healthy snapshot, synthetic cost pass or separate
two-instance workload does not satisfy an unspecified full mixed-RF soak.

## R2 operational upgrade and failure matrix

Run synthetic tests first. Any actual fault experiment belongs in an isolated,
explicitly authorized disposable environment, with exact target paths and
recovery procedure reviewed beforehand. Never fill the workstation or live
database disk to simulate capacity failure.

| Case | Procedure to review before action | Required evidence |
| --- | --- | --- |
| Current-chain upgrade | Stop the named owner through its normal workflow; take a closed, internally consistent backup; verify candidate can open a disposable restored copy before the actual authorized upgrade. Upgrade through v27 without schema edits. | Original IDs/counts/timestamps/pending policies survive, foreign-key check is clean, clean startup/read APIs/owner-info history work, and unchanged backup can restore with a compatible version. |
| Lock contention | Hold a lock only on a disposable test database; start the isolated candidate using that exact path, then release/retry. | Explicit actionable lock failure, no partial migration/corruption, bounded retry/stop behavior, successful later reopen. |
| Actual SQLite-full | Use a disposable DB/page-cap or dedicated quota-limited volume after reviewing the exact fixture, then attempt a normal persistence operation and release the cap. Label actual `SQLITE_FULL` separately from an injected exception. | Transaction rollback, preserved original data and request times, failed save does not grant authority or invent success, recovery and clean/unclean-stop status reflect reality. |
| Interrupted migration | Kill only an isolated candidate at a controlled migration point against a disposable copy; reopen with the same candidate. | Atomic version/data rollback or committed complete version, clean FK integrity, preserved evidence, safe retry, no schema-version-only rewinding. |
| Pruning failure | Use deterministic fixture failure inside retention; actual filesystem faults require a reviewed isolated target. | Whole retention transaction rolls back, latest/inventory/discovery and protected pending rows survive, original timestamps remain. |
| WAN/broker unavailable | Isolate only the named test instance's upstream access while retaining local radio/dashboard access; change no shared network/firewall configuration implicitly. | Capture, verified inventory, lookup/history and local reads continue; saved publication retries preserve observation time and backlog across restart, then resume without duplicate/invented answers. |
| Disconnect/reconnect | Interrupt only the approved test transport, then allow normal reconnect. | Stale generations cannot confirm requests, retries stay bounded, pending work/evidence survive, capture resumes and any gap is measured. |

The deployed upgrade criterion remains unchecked until that named deployed
upgrade is observed. Disposable synthetic coverage can finish its own evidence
row without claiming the deployed action happened.

## Storage fix awaiting approval

**Scope:** Only `createTelemetryHistory(...).record()` in
`src/metrics/telemetry-history.js`, currently using unconditional rollback in
its write-error catch. Production source is unchanged pending explicit human
approval. No schema, retention, retry, authorization, public API or dependency
change is proposed.

The retained real-capacity test in
`test/metrics/schema-upgrade-recovery.test.js` sets SQLite's page cap and
requires the native `SQLITE_FULL` error, atomic unchanged outcome/observation/
latest data and foreign-key integrity, then capacity restoration, retry and
reopen. It currently receives rollback error 1 instead of original error 13.

The proposed replacement catch has these exact behaviors:

1. Keep the original `writeError`, attempt `db.exec('ROLLBACK')`, and rethrow
   `writeError` unchanged when rollback succeeds.
2. Suppress the rollback error **only** when the original write error has
   `code === 'ERR_SQLITE_ERROR'` and `errcode === 13`, and the rollback error
   has `code === 'ERR_SQLITE_ERROR'`, `errcode === 1` and the exact message
   `cannot rollback - no transaction is active`. That combination represents
   this observed SQLite-full automatic rollback; rethrow the original native
   write error with its metadata.
3. For every other rollback failure, throw
   `new AggregateError([writeError, rollbackError], 'Telemetry transaction cleanup failed; transaction state is uncertain', { cause: writeError })`.
   Do not silently discard unexpected cleanup failure or hide the first cause.

Required validation after approval: retain the real page-cap atomicity,
retry/reopen test; add an unexpected-cleanup-failure assertion that preserves
both causes; retain ordinary trigger-rejection/transaction rollback coverage;
then rerun focused storage tests and the complete lint/coverage gates. Approval
of this exact correction does not approve any live database, deployment or RF
action. The targeted storage repair awaits explicit approval.

## R3 Linux and dashboard measurements

Read-only WSL inventory confirms **Ubuntu-24.04 already running under WSL2**;
`uname` confirms Linux **6.18.58.1**. Native Linux Node is absent and discovered
npm resolves to a Windows wrapper. An ignored preparation helper and source
stage exist, but native Linux provisioning/install/cost execution has **not**
run. Initial sandbox inventory failures are superseded by this read-only
inventory, not evidence of absent Linux.

Interim R2 evidence includes five newly added recovery tests and an actual
SQLite page-cap/full scenario. That scenario exposed original-error masking by
an unconditional rollback in `src/metrics/telemetry-history.js`; the targeted
production repair awaits explicit human approval and a reviewed rerun. The
actual-full gate remains incomplete while this defect is unresolved.

### Prepared native Linux continuation

`artifacts/p1-linux-performance.mjs` prepares checksum-reviewed source and a
pinned native Linux Node **22.13.0** in isolated WSL ext4 scratch, uses empty npm
user/global configuration and a scratch cache, runs locked `npm ci`, and then
the five existing topology/region/region-poll/telemetry/telemetry-poll cost tests.
It excludes operator configuration, secrets, live SQLite data, `.git` and host
`node_modules`. Preparation is complete; provisioning/install/tests are not.

After explicit storage-fix approval, reviewed repair and a **green** fresh full
Windows coverage gate, regenerate the stage because source hashes change.
From the repository's PowerShell environment, the continuation is:

```powershell
node artifacts/p1-linux-performance.mjs --plan
$p1LinuxStage = node artifacts/p1-linux-performance.mjs --stage | ConvertFrom-Json
$p1LinuxStageDirectory = $p1LinuxStage.staged
node artifacts/p1-linux-performance.mjs --execute --stage-dir $p1LinuxStageDirectory --windows-gate-log artifacts/p1-managed-ci-after-storage.log
```

`artifacts/p1-managed-ci-after-storage.log` is the designated **future** passing
full-coverage log, not an existing passing result. Record its actual command exit
code and verify it contains the full coverage summary before execution. Review
the newly generated stage manifest, obtain applicable WSL/download/install/test
tool escalation, and use the fresh returned stage directory. Do not reuse the
current pre-fix stage or the failing `p1-managed-ci.log`. The helper verifies
source hashes, HEAD, inventory and gate freshness and refuses a failed gate.
Its evidence remains local ignored artifacts; no system-wide Node/npm install,
runtime initialization, broker/radio or live database operation is authorized
by this command reference.

### Synthetic dashboard preview

The new repository preview uses real viewer routes and synthetic in-memory data,
without live radio, MQTT, operator database, added dependencies or CSP changes:

```powershell
npm run preview:dashboard -- populated
npm run preview:dashboard -- empty
npm run preview:dashboard -- unavailable
```

Run one scenario at a time, open the printed loopback URL with an available
authorized browser surface, then stop the owned preview with Ctrl+C. Seven
preview tests pass; the combined bot/preview run passes 315/315 tests. Root
launched a preview and stopped its owned process after browser access was
blocked: browser-host access was unavailable and native Edge control approval
timed out. **No manual UI/keyboard/viewport/accessibility/render/SSE-update
result was obtained.** Independent challenge review found no blocking issue in
the preview or corrected no-radio assertions. Existing charts retain the CDN
requirement and do not satisfy the separate offline-core-chart acceptance.

1. Record Linux availability and exact OS/CPU/filesystem/Node/revision. Use
   repository `npm test -- <owning cost test paths>` and `npm run test:ci`;
   avoid parallel benchmark jobs and full suites that contaminate timing. Do
   not alter target constants, durability or coverage thresholds to obtain a
   pass. If Linux is unavailable, record that gap and the available Windows
   descriptive measurements.
2. Use a local disposable synthetic dataset and bounded existing dashboard
   startup fixture where feasible. Record actual cardinalities and retained
   time span. Opening a live dashboard requires its exact read-only scope.
3. Visit Overview, Packets, Brokers, Bots and Repeaters. Inspect current versus
   selected-range/history meaning, empty/partial/stale/error states, long
   identifiers, table scrolling, keyboard/focus/navigation and representative
   narrow/wide layouts. Record browser/version/viewport and screenshots or
   observations for each case actually exercised.
4. Measure HTTP request cost separately from DOM rendering and SSE-update
   cost. Record sample count, p50/p95/max, dataset, CPU/RSS and capture impact;
   apply only manifest-approved browser tolerances. Five localhost requests
   alone are not browser rendering or comparative performance proof.
5. Cold-cache offline core charts remain #42/#83's owned acceptance. Existing
   Chart.js CDN fallback text/tables can be described honestly; this phase does
   not add assets/dependencies or change CSP to close that separate work.

## R4 rollout and mixed-RF soak

1. Present the completed entry manifest, backup/restore outcome, exact candidate
   revision and configuration delta for the named instance. Keep existing
   operator-managed routes, secrets, ACLs and region opt-ins unchanged unless
   that exact change is authorized. Perform no restart merely from this text.
2. After the authorized normal stop/backup/start, verify schema v27, startup
   integrity, retained records, new run identity, radio/broker readiness and
   read-only reporting. Record startup/capture gaps and abort/restore criteria.
3. Start baseline/candidate windows using the agreed comparable workload. On
   one approved radio, include due discovery/trace/login/neighbours/status/
   sensors/owner-info plus representative bot and advert traffic. Do not create
   unsolicited mesh traffic or increase RF budgets for a faster test.
4. Follow the complete polling cycle and agreed duration. Record every admitted
   RF attempt and failure, exchange/cooldown debt, quiet/foreground deferral,
   request/response correlation, exact saved outcomes, retries/exhaustion,
   capture/decode/publication counts, reconnects and foreground waits. Verify
   no implicit scope broadening or stale-generation acceptance.
5. Capture start/end database size and dataset counts, retained-window coverage,
   CPU/RSS/ELU, failures and p95 costs. Compare with the approved baseline and
   tolerances; label environmental interference, RF loss and unavailable peer
   support separately from application defects. Retained October neighbour
   pages or outcomes are not new-run successes.
6. Review all outliers/failures, record scoped defects and rerun only the cases
   materially affected by a repair. A short zero-reconnect snapshot does not
   finish the full-cycle or combined-workload criterion.

## Exact CoreScope ingestion provenance

1. Confirm the selected currently opted-in broker/stream and downstream
   deployment are within the approved evidence scope. Historical `okimesh1`
   enablement is useful history; do not assume current opt-ins or activate
   another destination.
2. Obtain one safely retained publication record through the owning runtime's
   existing read/export mechanism or an approved closed snapshot. Record full
   reporter Companion key, full target key, original observed-at timestamp,
   declaration names/completeness, request/answer identity and broker outcome.
   The public monitoring API does not currently expose publication rows; do
   not add an API or bypass exclusive DB ownership to obtain this evidence.
3. Correlate a downstream ingestor record to that reporter/target/original time
   and payload. Record ingestion time separately and prove the source is this
   Observer client-region publication rather than another merged collector.
4. A PUBACK, local answer ID, matching region list, or scope-audit display alone
   cannot pass this gate. If downstream evidence cannot expose the source,
   retain the explicit gap and prepare a separately reviewed bounded evidence
   change instead of declaring provenance.

## Exit and release tracking

- [ ] Reviewer checks correctness, existing ownership/contracts and human
  comprehension of all worker changes; exact final checks are green.
- [ ] Each P1-16 acceptance row links direct evidence and its limitations;
  incomplete Linux/operational/browser/CoreScope cases remain unchecked.
- [ ] Operator guidance reflects current versions/configuration and known
  unsupported/partial cases without exposing secrets.
- [ ] After full acceptance and through an authorized available interface,
  close #37 then #18, remove progress labels and verify native project Done.
  Local document updates alone do not claim remote issue/project changes.
