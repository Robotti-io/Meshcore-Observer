# Feature: DM routing, command help and Companion contact priority

Date: 2026-12-02. Status: product direction accepted; implementation planning only.
Baseline: `qcc_prep` at `54e5b05` plus existing uncommitted changes.

The operator explicitly includes all five testing follow-ups in v2.5.0:
DM sender names, route-first private replies, detailed command help, Companion
contact priority, and [per-repeater telemetry with manual routes](feat-repeater-opt-in-telemetry.md).
No item is deferred. This document owns the first four; the linked plan owns
telemetry selection and consumes the contact policy here.

## Requirements and accepted direction

- `!ping` and other DM templates use the requesting contact's actual advertised
  Companion name. `@[QCC attendee]` is a confirmed hardcoded-name defect.
- Preserve a usable Companion-maintained private route. Flood only when no
  usable route can be established, or after **three routed send attempts**, each
  waiting for its destination ACK deadline, receive no matching ACK. Permit
  **at most one private flood attempt** for that interaction.
- A zero-hop/direct route is usable; it is distinct from an unknown route.
  Encrypted private flooding does not mean a public-channel response.
- `!help !lookup` explains purpose, syntax and a useful example. General help
  describes commands actually available in that bot/transport context.
- Prioritize Companion contacts over repeater contacts when telemetry is off.
  Telemetry must also stop evicting Companion contacts to admit repeaters.
- Retire QCC challenges, hints, command hunts and channel onboarding from the
  application, as explicitly selected by the operator. Retain generic DM welcome
  and ordinary commands. Historical tables/migrations remain for compatibility.

**QCC retirement and DM1 implementation — 2026-12-02:** The current uncommitted
implementation removes conference handlers, schema fields, composition wiring,
announcements and active store reads/writes. Generic DM rendering now uses the
resolved contact's advertised name, with neutral fallback. Examples and README
are aligned with ordinary bots. Routing/ACK retries, richer help, contact
priority and web-UI/database telemetry enrollment remain implementation tasks;
this retirement does not certify their completion.

The retry direction explicitly revises the missing-ACK retry prohibition in
[P3-02](pillar-3-decisions.md). Its other privacy, queue, accounting and scope
invariants remain. Concrete storage, public API/configuration, authentication or
radio-policy implementation changes still need their task-level review. This
planning record does not authorize device cleanup, live RF or remote changes.

## Implementation Plan

### 1. Feature Summary

Complete the remaining generic DM lifecycle in P3-09–P3-14, correct sender
display, add contextual help, and define contact admission that preserves user
communications independently of telemetry. Use the existing handler, store,
radio queue and airtime owners; add no dependencies or second delivery queue.

### 2. Relevant Existing Architecture

- `src/bots/direct-message-bot.js`: indexes unique six-byte contact prefixes and
  advertised names, but `#sendConfiguredCommand()` hardcodes `sender` and
  `#sendFlood()` resets paths for all replies. DMs bypass durable ReplyQueue.
- `src/bots/reply-queue.js`, `reply-dispatcher.js`, `src/metrics/store.js` and
  `bot-reply-lifecycle-migration.js`: existing pending/dispatching ownership,
  policy snapshots, attempt and ACK storage. Persistence alone is not an ACK
  producer or complete retry implementation. The v22 SQL constraint caps
  `attempt_count` at two; `src/metrics/schemas.js` accepts policy `maxAttempts`
  only as one or two. Three routed attempts plus one flood exceeds both limits.
- `src/radio/radio-manager.js`: serializes commands and normalizes contact
  messages with a connection generation. It does not forward `SendConfirmed`.
- Installed MeshCore.js 1.15.1 returns `result`, `expectedAckCrc`, `estTimeout`
  from `Sent`; `SendConfirmed` exposes `ackCode`, `roundTrip`. The high-level
  `sendTextMessage()` fixes wire attempt to zero and creates a new timestamp on
  each call. Repeated calls are not yet a verified protocol retry strategy.
- `src/bots/command-handlers/` and `schemas.js`: shared explicit handler map and
  strict schemas. Current discovery lists found QCC commands; it is not detailed
  help, and the DM schema permits only exact/lookup/stats handlers.
- `src/telemetry/telemetry-contact-manager.js`: on confirmed TABLE_FULL evicts
  the oldest non-favourite other contact, without distinguishing contact type.
  No independent application contact-admission policy was found; firmware
  automatic contact behavior has not been verified on the operator's device.

### 3. Proposed Approach

Use a resolved full public key for identity/routing and its advertised name only
for display. Keep missing-name fallback neutral, such as `Companion`, and test
refresh on reconnect/contact updates. Never resolve a private destination by name.

Accept one durable interaction, execute handler/business effects once, and
deliver it through explicit attempt states. Each radio send owns route/scope
mutation and the immediate command response atomically. Release the command
queue while waiting for a destination ACK; keep a bounded generation-scoped
ACK owner and reacquire normal airtime before retries. A matching ACK ends the
interaction's remaining delivery work. A late ACK arriving before a retry's
durable send claim cancels that retry; once RF is committed, duplicates cannot
be ruled out. ACK is node receipt evidence, never a human read receipt.

No-route means a validated missing/unusable route, not a serial timeout or
disconnect. Ambiguous command acceptance remains delivery-unknown and does not
automatically trigger retries or a broader fallback. Missing-ACK retries are
allowed only after a confirmed Companion-accepted send and expiry of its ACK
deadline. Restart uncertainty does not become permission to replay a send.

Add optional command help metadata and one shared help handler. Resolve command
triggers from the actual context and bound the response to existing byte and
airtime limits. QCC progression/hidden-command rules are retired; ordinary help
should list available configured commands without a command-hunt prerequisite.

Define contact policy independently of telemetry scheduling. Protect Companion
contacts, favourites, active DM recipients and explicitly selected telemetry
targets. At capacity prefer an eligible unprotected repeater over a Companion;
if none is safe, report capacity failure without deleting protected entries.
Investigate firmware admission/auto-add controls before selecting a mechanism.
No bulk purge or global auto-add change is implied by this requirement.

### 4. Impacted Areas

- DM intake/rendering, bot schemas/loader, response templates and handlers.
- Radio event validation, connection lifecycle, shared airtime and command queue.
- MetricsStore reply state, approved incremental migrations, reporting schemas.
- Contact reconciliation/admission and entrypoint wiring, including telemetry-off
  behavior; firmware capability notes and operator guidance.
- `test/bots/`, `test/radio/`, `test/metrics/`, contact tests under
  `test/telemetry/`, config validation and real-entrypoint fixtures.

### 5. Task Breakdown

#### DM1: Correct DM sender display
- Status: Implemented in the QCC retirement slice; focused contact-name, neutral
  fallback, Unicode and recipient-prefix tests pass. Final full validation is
  recorded in branch-status.md; this does not complete routed ACK delivery.
- Objective: Render the requester's actual Companion name.
- Changes: Use the uniquely resolved contact key's advertised name in configured
  response rendering; retain safe neutral fallback and generation checks.
- Done: No hardcoded conference attendee name in generic DM command responses.
- Validation: `!ping`, Unicode/emoji, absent/renamed names, prefix collision and
  reconnect tests; verify returned text and actual recipient key independently.

#### DM2: Verify ACK and route/retry capability; revise P3 policy
- Objective: Make the three-route/one-flood contract implementable and reviewable.
- Changes: Verify route sentinels/packed widths, `Sent.result`, estimate units,
  ACK identity/collisions and firmware retry behavior. Specify bounded ACK
  deadlines, backoff, total interaction TTL, stable wire message identity and
  cancellation rules. Map public policy to exact supported protocol commands.
- Done: Reviewed state-transition/configuration contract, including no-route,
  three ACK timeouts, one private fallback, and definite versus uncertain errors.
- Validation: Versioned installed-source evidence and deterministic protocol
  fixtures; hardware checks are separately authorized. If correct retries need
  lower-level SDK calls, validate their DTOs and retain existing radio ownership.

#### DM3: Produce validated generation-scoped ACK events
- Objective: Supply reliable evidence for private attempts (existing #62).
- Changes: Normalize/strictly AJV-validate `Sent` and `SendConfirmed` data, attach
  listeners before send, bound early ACK buffering and remove listeners/timers
  on retirement. Keep SDK details in the radio layer.
- Done: Wrong/old/duplicate ACKs cannot confirm another interaction; collisions
  are handled explicitly rather than attributed by arrival order.
- Validation: Early, delayed, duplicate, wrong-code, collision, malformed,
  reconnect and shutdown cases using deterministic clocks.

#### DM4: Persist private interactions and attempt transitions
- Objective: Reuse durable reply ownership (existing #60/#61/#62).
- Changes: Review existing v22 fields and add only necessary incremental storage
  changes for selected recipient, frozen policy, attempt number/mode/deadline and
  ACK state. Persist minimal bounded handler context, not raw DM bodies. Specify
  exactly-once business-effect boundaries for generic welcome transitions.
  Introduce a reviewed policy version with separate routed/flood budgets and at
  most four total RF sends; migrate the old two-attempt constraint without editing
  the historical v22 migration or increasing legacy channel retry behavior.
- Done: One accepted invocation, auditable attempts, no duplicate sent totals;
  pending work recovers and uncertain in-flight work is not blindly replayed.
- Validation: Migration/reopen, crashes at each claim/send/save boundary, failed
  persistence, private-key cleanup at terminal resolution and legacy rows.

#### DM5: Implement route-first private delivery and bounded fallback
- Objective: Replace unconditional `resetPath()` across generic commands and
  welcome replies using the approved DM2–DM4 contract.
- Changes: Add DM dispatch through existing ReplyQueue/dispatcher and airtime;
  preserve usable routes, wait for ACKs outside command ownership, retry routed
  sends up to three total attempts, then make at most one private flood attempt.
  Recheck contact/generation/scope before every claimed send. Limit path reset to
  a deliberate fallback transaction and document failed-reset behavior.
- Done: Success stops retries; no-route can use the single private fallback;
  command uncertainty cannot silently cause another send or a public reply.
- Validation: Route/direct/no-route, ACK on attempts 1/2/3, three missing ACKs,
  late ACK before retry/fallback, rejected reset, disconnect, expiry and restart;
  preserve channel scope safety and foreground capture fairness.

#### DM6: Protect Companion contact capacity with telemetry on or off
- Objective: Make contact retention favor communications as requested.
- Changes: Specify capability-backed admission, eviction eligibility and bounded
  refresh; add type-aware protection to telemetry reconciliation. Establish a
  shared radio-owned policy for new contacts while telemetry is off. Preserve
  favourite/manual/pending-recipient/selected-target protections and contact
  metadata. Present a cleanup preview if existing repeaters need removal.
- Done: Adding a telemetry repeater cannot evict a Companion. With telemetry off,
  Companion admission has the agreed priority; full protected tables report an
  actionable failure. No generic-error-triggered deletion or startup purge.
- Validation: Mixed/full/all-protected tables, telemetry toggles, concurrent DM,
  invalid inventory, failed add/delete and stale generation; authorized firmware
  capacity/admission checks. Final eligibility/cleanup rules require review.

#### DM7: Add contextual command help
- Objective: Support `!help` and `!help !lookup` in allowed channel/DM contexts.
- Changes: Strictly validate bounded description/usage/example metadata; reuse
  handler registration and configured trigger names. Add shared parsing/rendering
  with clear unknown-command/argument behavior and compatible configuration.
- Done: For example, `!help !lookup` explains repeater lookup by public-key
  prefix, syntax `!lookup <prefix>`, and example `!lookup E85C`. Actual aliases
  are reflected; help never runs the requested handler's effects. Retired
  challenge/hunt semantics do not constrain the ordinary command list.
- Validation: Both transports, aliases, disabled/hidden commands, missing/unknown
  arguments, byte limits, Unicode and custom exact commands.

#### DM8: Integrate reporting, documentation and RF acceptance
- Objective: Complete #64/#65 for the revised behavior.
- Changes: Report logical reply outcome separately from routed/flood attempts,
  ACK timeout and destination ACK; retain privacy and original invocation time.
  Update P3 decisions/child acceptance and generic examples after final review.
- Done: Reviewed metrics match behavior; no unrelated policy rollback; release
  evidence includes mixed DM/channel/telemetry traffic and contact pressure.
- Validation: Focused tests, `npm run lint`, `npm test`, `npm run test:ci`, and
  separately authorized real-device ACK/routing/reconnect/contact-capacity checks.

### 6. Risks and Edge Cases

- A missing ACK does not prove nondelivery. Three attempts and fallback may
  duplicate a received response; protocol deduplication must be verified.
- SDK high-level retries may change timestamps or reuse ACK codes. Do not assume
  its convenience method implements the agreed retry semantics.
- Handler execution must not be repeated to resend a reply. Persisting sensitive
  response text to achieve this would require a separate privacy decision.
- Hardware contacts are shared with human clients. Device mutation needs exact
  ownership and capability evidence, especially with firmware automatic adds.
- Help can advertise unsupported/disabled commands unless its visibility follows
  the active bot context; QCC progression has been retired.

### 7. Open Questions / Assumptions

- Accepted: all five areas are v2.5.0 scope; three routed attempts then at most
  one private flood, or one private flood if no usable route can be established.
- DM2 must propose ACK timeout/backoff/TTL values from verified units and expected
  firmware behavior; the attempt count alone does not define those deadlines.
- Conference capabilities are retired; no compatibility profile is planned.
- Agree which existing repeater contacts may be removed, whether reserved
  Companion slots are needed, and handling for manual/non-favourite contacts.
- Generic DM fallback remains private and subject to the approved scope policy;
  this requirement does not authorize unrestricted public-channel transmission.

### 8. Suggested Execution Order

1. DM1: isolated, directly observable defect correction.
2. DM2 and DM6 policy/capability planning: unblock retry and contact contracts.
3. DM3, DM4, DM5: evidence, durable state, then delivery using those foundations.
4. DM6 implementation: protect contacts before opt-in telemetry is exercised.
5. DM7: contextual help for the ordinary configured command set.
6. DM8 plus the telemetry plan's integrated release checks.

Existing owners: #60–#62 private intake/delivery/ACKs; #63 routing research;
#64/#65 reporting/validation. Help and cross-feature contact policy need explicit
tracking disposition; no new GitHub issues were created by this local plan.
