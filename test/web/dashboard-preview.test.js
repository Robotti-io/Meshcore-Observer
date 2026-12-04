import { test } from 'vitest';
import assert from 'node:assert/strict';
import { parseDashboardPreviewArguments, startDashboardPreview } from '../fixtures/dashboard-preview.js';

const FIXTURE_TIME = 1_700_000_000_000;

async function withPreview(scenario, check) {
  const preview = await startDashboardPreview({ scenario, now: FIXTURE_TIME });
  try { await check(preview); }
  finally { await preview.stop(); }
}

async function readJson(baseUrl, path) {
  const response = await fetch(baseUrl + path);
  assert.equal(response.status, 200, path);
  return response.json();
}

test('preview arguments select only a bounded named synthetic scenario', () => {
  assert.deepEqual(parseDashboardPreviewArguments([]), { scenario: 'populated' });
  for (const scenario of ['populated', 'empty', 'unavailable']) {
    assert.deepEqual(parseDashboardPreviewArguments([scenario]), { scenario });
  }
  for (const args of [['unknown'], ['populated', 'empty'], ['--port=3000'], null, {}]) {
    assert.throws(() => parseDashboardPreviewArguments(args), /Usage: npm run preview:dashboard/);
  }
});

test('invalid preview options reject alternate database paths, hosts and unknown scenarios', async () => {
  for (const options of [
    { scenario: 'live' }, { dbPath: './metrics.sqlite3' }, { host: '0.0.0.0' },
    { now: -1 }, { now: Infinity }, { now: 0 }, null
  ]) {
    await assert.rejects(startDashboardPreview(options), /Invalid synthetic dashboard preview options/);
  }
});

test('populated preview serves bounded persisted telemetry, node, bot and process datasets on loopback only', async () => {
  await withPreview('populated', async ({ baseUrl }) => {
    assert.match(baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    const overview = await readJson(baseUrl, '/api/metrics/dashboard?range=all&view=overview');
    assert.equal(overview.data.packets.received, 102);
    assert.equal(overview.data.packets.decoded, 90);
    assert.equal(overview.data.replies.outcomes.sent, 1);
    assert.equal(overview.data.replies.outcomes.failed, 1);
    assert.equal(overview.data.replies.outcomes.expired, 1);
    const nodes = await readJson(baseUrl, '/api/nodes?type=REPEATER&limit=1');
    assert.equal(nodes.total, 2);
    assert.equal(nodes.nodes.length, 1);
    const samples = await readJson(baseUrl, '/api/metrics/process/samples?range=all&limit=1');
    assert.equal(samples.total, 12);
    assert.equal(samples.samples.length, 1);
    const observations = await readJson(baseUrl, '/api/metrics/telemetry/observations?range=all&limit=1');
    assert.equal(observations.total, 2);
    assert.equal(observations.observations.length, 1);
    const outcomes = await readJson(baseUrl, '/api/metrics/telemetry/outcomes?range=all');
    assert.equal(outcomes.total, 3);
    assert.ok(outcomes.outcomes.some(outcome => outcome.status === 'failed'));
    const usage = await readJson(baseUrl, '/api/metrics/bots/usage?range=all');
    assert.equal(usage.totals.accepted, 3);
  });
});

test('empty preview returns empty historical datasets while keeping the viewer and live snapshot usable', async () => {
  await withPreview('empty', async ({ baseUrl }) => {
    const overview = await readJson(baseUrl, '/api/metrics/dashboard?range=all&view=overview');
    assert.equal(overview.data.packets.received, 0);
    assert.equal(overview.data.replies.outcomes.sent, 0);
    assert.equal((await readJson(baseUrl, '/api/nodes')).total, 0);
    assert.equal((await readJson(baseUrl, '/api/metrics/telemetry/observations?range=all')).total, 0);
    const snapshot = await readJson(baseUrl, '/api/metrics');
    assert.equal(snapshot.packetsReceived, 0);
    assert.deepEqual(snapshot.mqtt, {});
    assert.equal((await fetch(baseUrl + '/')).status, 200);
  });
});

test('unavailable telemetry is isolated to that dataset and does not hide other reports or leak injected error details', async () => {
  await withPreview('unavailable', async ({ baseUrl }) => {
    const unavailable = await fetch(baseUrl + '/api/metrics/telemetry/observations?range=all');
    assert.equal(unavailable.status, 500);
    assert.deepEqual(await unavailable.json(), { error: 'internal error' });
    assert.equal((await readJson(baseUrl, '/api/metrics/telemetry/outcomes?range=all')).total, 3);
    assert.equal((await readJson(baseUrl, '/api/nodes')).total, 2);
    assert.equal((await readJson(baseUrl, '/api/metrics/dashboard?range=all&view=overview')).data.packets.received, 102);
    assert.equal((await readJson(baseUrl, '/api/metrics')).radioConnected, false);
  });
});

test('preview retains production static assets, security headers and rejection of write methods', async () => {
  await withPreview('populated', async ({ baseUrl }) => {
    const html = await fetch(baseUrl + '/');
    assert.equal(html.status, 200);
    assert.match(html.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(html.headers.get('x-frame-options'), 'DENY');
    assert.match(await html.text(), /dashboard\.js/);
    assert.equal((await fetch(baseUrl + '/dashboard.js')).status, 200);
    const write = await fetch(baseUrl + '/api/metrics', { method: 'POST', body: '{}' });
    assert.equal(write.status, 405);
    assert.equal((await fetch(baseUrl + '/synthetic-scenario')).status, 404);
  });
});

test('stopping the preview closes an active SSE connection and its listener and is idempotent', async () => {
  const preview = await startDashboardPreview({ scenario: 'empty', now: FIXTURE_TIME });
  try {
    const stream = await fetch(preview.baseUrl + '/api/metrics/stream');
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();
    const initial = await reader.read();
    assert.equal(initial.done, false);
    assert.match(new TextDecoder().decode(initial.value), /data:.*"packetsReceived":0/);
    await preview.stop();
    try {
      const next = await reader.read();
      assert.equal(next.done, true);
    } catch (error) {
      assert.match(error.message, /terminated|aborted|closed/i);
    }
    await preview.stop();
    await assert.rejects(fetch(preview.baseUrl + '/api/metrics'), /fetch failed/);
  } finally {
    await preview.stop();
  }
});
