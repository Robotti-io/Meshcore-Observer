import { EventEmitter } from 'node:events';
import { compileSchema } from '../../src/validation/ajv.js';
import { MetricsStore } from '../../src/metrics/store.js';
import { MetricsServer } from '../../src/web/metrics-server.js';
import { telemetryResult, telemetryDiagnostic, TELEMETRY_OBSERVER, TELEMETRY_TARGET } from './telemetry-store.js';

const SCENARIOS = ['populated', 'empty', 'unavailable'];
const HOUR_MS = 3_600_000;
const SAMPLE_INTERVAL_MS = 60_000;
const RUN_ID = '10000000-0000-4000-8000-000000000001';
const validateOptions = compileSchema({
  $id: 'meshcore-observer/test/dashboard-preview-options',
  type: 'object', additionalProperties: false,
  properties: {
    scenario: { enum: SCENARIOS },
    now: { type: 'integer', minimum: 2 * HOUR_MS, maximum: Number.MAX_SAFE_INTEGER }
  }
});
const validateArguments = compileSchema({
  $id: 'meshcore-observer/test/dashboard-preview-arguments',
  type: 'array', maxItems: 1, items: { enum: SCENARIOS }
});

const botsConfig = [{
  name: 'Synthetic echo bot', channel: '#synthetic', enabled: true, minHops: 1,
  commands: [{ trigger: '!echo', response: 'Synthetic response' }, { trigger: '!lookup', response: 'Synthetic lookup' }]
}];
const quietLogger = {
  debug() {}, info() {}, warn() {}, error() {},
  forRequest() { return { http() {}, info() {}, warn() {}, error() {} }; }
};

/** Validate the single optional scenario before opening a store or listener. */
export function parseDashboardPreviewArguments(args) {
  if (!validateArguments(args)) {
    throw new Error('Usage: npm run preview:dashboard -- [populated|empty|unavailable]');
  }
  return { scenario: args[0] ?? 'populated' };
}

function seedReply(store, at, status, index) {
  const id = store.enqueueReplyItem({
    botName: botsConfig[0].name, channel: '#synthetic', trigger: '!echo',
    sender: 'Synthetic attendee', hopCount: 1, path: 'CD', hash: `synthetic-${index}`,
    enqueuedAt: at, expiresAt: at + 60_000
  });
  if (status === 'sent' || status === 'failed') {
    store.claimReplyDispatch({ id, dispatchStartedAt: at + 1 });
  }
  store.resolveReplyItem(id, { status, resolvedAt: at + 2, queuedMs: 2 });
}

function seedPopulatedStore(store, now) {
  const startedAt = now - 2 * HOUR_MS;
  const run = store.beginObserverRun({
    runId: RUN_ID, startedAt, observedAt: startedAt, observedDurationMs: 0,
    appVersion: 'synthetic-preview', nodeVersion: process.version,
    platform: process.platform, architecture: process.arch
  });
  let packetsReceived = 0;
  let packetsDecoded = 0;
  for (let index = 0; index < 12; index += 1) {
    const sampleAt = now - HOUR_MS + index * 300_000;
    const received = index + 3;
    const decoded = received - 1;
    packetsReceived += received;
    packetsDecoded += decoded;
    store.recordPacketSample({
      sampleAt, intervalMs: SAMPLE_INTERVAL_MS, packetsReceived: received, packetsDecoded: decoded,
      radioConnected: true, brokersConnected: 1, brokersTotal: 2, botsReady: 1, botsTotal: 1,
      replyQueueSize: 0, packetsByType: { advert: 1, txtMsg: decoded - 1 },
      brokerDeliveries: { 'synthetic-broker': { sent: decoded, skipped: 1, failed: index % 3 } }
    });
    store.recordProcessSample({
      runId: run.runId, sampleAt, intervalMs: SAMPLE_INTERVAL_MS,
      cpuUserUs: 100_000, cpuSystemUs: 20_000, cpuPercent: 0.2,
      rssBytes: 64 * 1024 * 1024, heapTotalBytes: 32 * 1024 * 1024,
      heapUsedBytes: 16 * 1024 * 1024, externalBytes: 4 * 1024 * 1024,
      eventLoopActiveMs: 100, eventLoopIdleMs: 59_900, eventLoopUtilization: 1 / 600,
      suppressedEvents: 0, failedEvents: 0
    }, { runId: run.runId, observedAt: sampleAt, observedDurationMs: sampleAt - startedAt });
  }
  store.recordRuntimeEvent({
    runId: run.runId, observedAt: now - 300_000, kind: 'radio.connected', serviceId: null,
    state: 'connected', precision: 'event', observationWindowMs: null
  });
  const nodes = [
    { key: TELEMETRY_TARGET, name: 'Synthetic ridge repeater — long name <text> 🙂', hopCount: 0 },
    { key: 'EF'.repeat(32), name: null, hopCount: 2 }
  ];
  for (const [index, node] of nodes.entries()) {
    store.recordVerifiedAdvert({
      publicKeyHex: node.key, name: node.name, type: 'REPEATER',
      receivedAt: now - 180_000 + index, hopCount: node.hopCount,
      eventDigest: String(index + 1).repeat(64)
    });
  }
  store.recordTopologyObservation({
    runId: run.runId, observerPublicKey: TELEMETRY_OBSERVER, receivedAt: now - 170_000,
    route: 1, kind: 'flood-traversed', payloadVersion: 0, hashWidth: 1,
    prefixes: ['CD', 'EF'], transportCodes: null, containsRepeatedPrefix: false
  });
  store.recordTopologyCoverage({
    runId: run.runId, observerPublicKey: TELEMETRY_OBSERVER, sampleAt: now - 160_000,
    accepted: 1, suppressed: 0, failed: 0, malformed: 0, unsupported: 0, noRelay: 0
  });
  store.recordTelemetryResult(telemetryResult(run, {
    observedAt: now - 120_000, requestId: '20000000-0000-4000-8000-000000000001'
  }));
  store.recordTelemetryResult(telemetryResult(run, {
    component: 'status', observedAt: now - 115_000,
    requestId: '20000000-0000-4000-8000-000000000004'
  }));
  store.recordTelemetryResult(telemetryResult(run, {
    component: 'status', observedAt: now - 110_000, status: 'failed',
    requestId: '20000000-0000-4000-8000-000000000002'
  }));
  store.recordTelemetryRequestDiagnostic(telemetryDiagnostic(run, {
    requestId: '20000000-0000-4000-8000-000000000003',
    startedAt: now - 110_001, dispatchedAt: now - 110_001, completedAt: now - 110_000,
    status: 'failed', reason: 'response-timeout'
  }));
  seedReply(store, now - 90_000, 'sent', 1);
  seedReply(store, now - 80_000, 'failed', 2);
  seedReply(store, now - 70_000, 'expired', 3);
  return { packetsReceived, packetsDecoded, startedAt };
}

/**
 * Starts the real read-only dashboard against synthetic in-memory data only.
 * The unavailable scenario faults one dataset to expose partial-data handling;
 * it does not simulate a real radio, broker outage or filesystem failure.
 */
export async function startDashboardPreview(options = {}) {
  if (!validateOptions(options)) throw new Error('Invalid synthetic dashboard preview options');
  const scenario = options.scenario ?? 'populated';
  const now = options.now ?? Date.now();
  const store = new MetricsStore({ dbPath: ':memory:' });
  const sampler = new EventEmitter();
  let server;
  let timer;
  let stopped = false;
  try {
    const totals = scenario === 'empty'
      ? { packetsReceived: 0, packetsDecoded: 0, startedAt: now }
      : seedPopulatedStore(store, now);
    if (scenario === 'unavailable') {
      store.queryTelemetryObservations = () => { throw new Error('Synthetic telemetry dataset unavailable'); };
    }
    const snapshot = {
      startedAt: new Date(totals.startedAt), radioConnected: scenario !== 'unavailable',
      radioLastConnectedAt: scenario === 'empty' ? null : new Date(now - HOUR_MS), radioReconnectCount: 0,
      packetsReceived: totals.packetsReceived, packetsDecoded: totals.packetsDecoded,
      packetsByType: {},
      mqtt: scenario === 'empty' ? {} : {
        'synthetic-broker': { connected: true, lastConnectedAt: new Date(now - HOUR_MS), deliveries: { sent: totals.packetsDecoded, skipped: 0, failed: 0 } },
        'synthetic-disabled-broker': { connected: false, lastConnectedAt: null, deliveries: { sent: 0, skipped: 0, failed: 0 } }
      },
      bots: botsConfig.map(bot => ({ name: bot.name, enabled: true, ready: true, repliesSent: scenario === 'empty' ? 0 : 1,
        repeatsConfirmed: 0, repeatsUnconfirmed: 0 })),
      replyQueue: { size: 0 }, remoteRequests: { recoveryFailed: false }
    };
    server = new MetricsServer({
      serviceHealth: { snapshot: () => snapshot }, metricsStore: store, botsConfig,
      host: '127.0.0.1', port: 0, sampleIntervalMs: SAMPLE_INTERVAL_MS,
      maxChartBuckets: 180, logger: quietLogger, sampler
    });
    await server.start();
    timer = setInterval(() => sampler.emit('sample', snapshot), 5000);
    timer.unref();
    return {
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      scenario,
      async stop() {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        try { await server.stop(); }
        finally { store.close(); }
      }
    };
  } catch (error) {
    clearInterval(timer);
    try { await server?.stop(); }
    finally { store.close(); }
    throw error;
  }
}
