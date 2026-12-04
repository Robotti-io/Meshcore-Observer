# [Epic][v2.5.0] Pillar 3: Enhanced Bots

> **Branch review — 2026-11-30:** [Current status and remaining work](branch-status.md)
> for `qcc_prep` at `647ffb7` supersedes older current-state summaries below.
> Dated delivery, approval and live observations remain historical evidence.

**Historical handoff — 2026-10-26:** Pillar 3 is next in the agreed Pillar 1 → Pillar 3 → Pillar 2 → Pillar 4 sequence. #52 is the first ready research task (#22 is complete), then #53 decisions, followed by #54/#55 identity/targeting and #56 lifecycle foundations. Pillar 1 final validation #37 remains open; no bot implementation or live scoped send is claimed by this handoff. [Closeout evidence](../../pillar-1-closeout.md).

**GitHub epic:** [#20](https://github.com/Robotti-io/Meshcore-Observer/issues/20)

## Operator outcome

Make bots better mesh citizens by controlling who responds, whether a reply is still necessary, which transport delivers it, and how far flooded replies propagate.

## Scope and sources

- `docs/plans/v2.5.0/feat-enhanced_bots.md`
- `docs/plans/v2.5.0/review-pillars-and-sequencing.md`

Source requests are present in the reviewed `qcc_prep` branch. Remote publication and issue/project state were not reverified in this review.

Own bot matching, response policy, and delivery lifecycle. Extend the existing command-handler/durable reply architecture with opt-in behavior and backward-compatible defaults.

## Child issues

Captured on 2026-10-07. The 14 children below have scoped outcomes, explicit dependencies, acceptance criteria, validation expectations, and labels.

- [x] [P3-01: Assess bot targeting, private messaging, ACK, and region-scope capabilities](https://github.com/Robotti-io/Meshcore-Observer/issues/52)
- [x] [P3-02: Define targeting, response policy, suppression, and delivery lifecycle](https://github.com/Robotti-io/Meshcore-Observer/issues/53)
- [x] [P3-03: Discover and refresh the Companion bot identity](https://github.com/Robotti-io/Meshcore-Observer/issues/54)
- [x] [P3-04: Match Unicode bot tags and command-level targeting configuration](https://github.com/Robotti-io/Meshcore-Observer/issues/55)
- [x] [P3-05: Persist reply delivery policy and extended lifecycle state](https://github.com/Robotti-io/Meshcore-Observer/issues/56)
- [x] [P3-06: Suppress redundant pending replies using handler-aware response evidence](https://github.com/Robotti-io/Meshcore-Observer/issues/57)
- [x] [P3-07: Resolve per-command region scopes and explicit fallback policy](https://github.com/Robotti-io/Meshcore-Observer/issues/58)
- [ ] [P3-08: Transmit scoped channel replies atomically and restore safe scope state](https://github.com/Robotti-io/Meshcore-Observer/issues/59)
- [ ] [P3-09: Receive private contact commands through existing handlers](https://github.com/Robotti-io/Meshcore-Observer/issues/60)
- [ ] [P3-10: Deliver private replies through valid contacts with bounded retry and fallback](https://github.com/Robotti-io/Meshcore-Observer/issues/61)
- [ ] [P3-11: Track private destination ACKs and timeout outcomes](https://github.com/Robotti-io/Meshcore-Observer/issues/62)
- [ ] [P3-12: Assess whether observed topology can safely assist private routing](https://github.com/Robotti-io/Meshcore-Observer/issues/63)
- [ ] [P3-13: Report targeting, suppression, private delivery, ACK, and scope outcomes](https://github.com/Robotti-io/Meshcore-Observer/issues/64)
- [ ] [P3-14: Validate enhanced bots under multi-bot RF, failure, and recovery scenarios](https://github.com/Robotti-io/Meshcore-Observer/issues/65)

Research/decisions and P3-03–P3-07 are delivered. Continue persistent-scope regression work and durable private intake/delivery, then ACKs, topology research, complete reporting and integrated validation. Reuse Pillar 1 protocol/reporting/remote-request foundations. Targeting, suppression, scoped delivery, and private/ACK work proceed through their explicit dependencies; topology assistance remains a research decision rather than an assumed route.

## Dependencies and unresolved decisions

- Consume Pillar 1 reusable observations and radio/remote-request coordination; do not infer outbound routes from arbitrary inbound paths.
- OBS-02 discovery belongs to Pillar 1; discovered declarations do not automatically determine or authorize bot response scope.
- Validate the OKI scoping source, region-name/key mapping, installed library capabilities, firmware scope persistence/restoration, private intake, and destination ACK semantics.
- Target syntax, Unicode matching, duplicate-name limits, exact-handler satisfaction and durable commit boundaries are settled/implemented. Validate the latest branch and retain matcher limits.
- Reconcile accepted policy with persistent channel scope and QCC private path reset. Durable private queue/airtime behavior, ACK production/correlation and complete reporting remain.
- Pillar 2 consumes the settled bot schema; Pillar 4 supplies shared operator-facing reporting patterns.

## Epic acceptance

- [x] Target-required commands use the current Companion identity and handle Unicode safely; wrong/malformed tags are ignored and legacy untagged commands remain compatible.
- [x] Only eligible replies not committed to transmission can be suppressed through handler-appropriate evidence; unrelated messages do not suppress replies.
- [x] Suppression is durable and distinguishable from sent, failed, expired, and unrelated cancellation.
- [ ] Supported private intake reuses command semantics and produces private replies through valid contact routing.
- [ ] Destination ACKs correlate correctly; missing ACK and send failure remain distinct, without human read-receipt claims or double-counted deliveries.
- [ ] Retries are bounded and private/scoped failures do not silently become unrestricted public floods.
- [ ] Scoped sends preserve ownership across apply/send/restoration; concurrent bot/radio work cannot exchange scopes.
- [ ] Scope state, connection changes, and persisted reply recovery follow verified protocol behavior.
- [ ] Existing configuration, handler state, queue durability, and airtime coordination are preserved.
- [ ] Regression tests, authorized multi-bot/RF validation, metrics, and operator documentation cover the approved behavior.

## Delivery priority

Recommended second main delivery pillar. Targeting can start without all telemetry work completing. Region scoping and private messaging can proceed in the order their prerequisites become available after shared delivery decisions are settled.

## Related epics

- [Pillar 1: Improved Telemetry & Reporting](https://github.com/Robotti-io/Meshcore-Observer/issues/18)
- [Pillar 2: Simplified Setup](https://github.com/Robotti-io/Meshcore-Observer/issues/19)
- [Pillar 4: UI/UX Refinement & Robotti Design-System Alignment](https://github.com/Robotti-io/Meshcore-Observer/issues/21)

## Planning status and approval boundaries

Managed execution on 2026-11-30 repaired obsolete scope-restoration fixtures
and no-op radio guards while preserving the later persistent-scope direction.
Combined bot/preview tests pass 315/315 and the current full run has only a
separate new SQLite-full error-masking failure. P3-08 remains partial for
hardware, uncertain-session and full combined-workload acceptance; the fixture
mismatch is no longer an open defect.

This parent remains incomplete. P3-01–P3-07 are delivered in the branch; checkboxes describe repository deliverables and do not assert GitHub closure. P3-08–P3-10 and P3-13 are partial; P3-11/P3-12/P3-14 remain incomplete. The [branch assessment](branch-status.md#pillar-3-child-assessment) records source/test evidence, current regressions and policy differences. No new protected-boundary implementation or live operation is approved by this reconciliation.

Implement one approved child task at a time. Follow AGENTS.md: JavaScript ES modules, centralized strict AJV schemas, centralized configuration and structured logging, existing seams, and always-on MetricsStore ownership. Concrete authentication, storage, public API/MQTT, dependency, logging-contract, CSP, and deployment changes need explicit approval in the applicable implementation plan.

Use repository test/lint scripts for implementation validation.
