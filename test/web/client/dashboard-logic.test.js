import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  formatDuration,
  formatTimestamp,
  formatBucketLabel,
  formatBucketWidthLabel,
  buildQueryString,
  resolveRangeQuery,
  parseCustomRangeInputs,
  buildHistoryChartData,
  chartNoteForBuckets,
  buildPacketTypeTotals,
  formatNodePageRange,
  categoryColor,
  createRequestGeneration,
  createSectionState,
  beginSectionRequest,
  completeSectionRequest,
  failSectionRequest,
  formatReportingScope,
  formatReportingValue,
  summarizeBotReporting,
  summarizeAdvertReporting,
  summarizeProcessReporting,
  summarizeRuntimeReporting,
  summarizeTelemetryReporting,
  summarizeTopologyReporting
} from '../../../src/web/client/dashboard-logic.js';

test('formatDuration renders only as many leading units as needed', () => {
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(5000), '5s');
  assert.equal(formatDuration(65000), '1m 5s');
  assert.equal(formatDuration(3665000), '1h 1m 5s');
  assert.equal(formatDuration(90065000), '1d 1h 1m 5s');
});

test('formatDuration clamps a negative duration to 0s rather than going negative', () => {
  assert.equal(formatDuration(-5000), '0s');
});

test('formatTimestamp returns "never" for a falsy value, and a non-empty string otherwise', () => {
  assert.equal(formatTimestamp(null), 'never');
  assert.equal(formatTimestamp(undefined), 'never');
  assert.equal(formatTimestamp(0), 'never');

  const formatted = formatTimestamp('2024-01-01T00:00:00.000Z');
  assert.equal(typeof formatted, 'string');
  assert.notEqual(formatted, 'never');
  assert.ok(formatted.length > 0);
});

test('formatBucketLabel uses a time format for sub-day widths and a date format for day-or-wider widths', () => {
  const timeLabel = formatBucketLabel(Date.UTC(2024, 0, 1, 12, 30), 60 * 60 * 1000); // 1h bucket
  const dateLabel = formatBucketLabel(Date.UTC(2024, 0, 1, 12, 30), 24 * 60 * 60 * 1000); // 1d bucket

  assert.match(timeLabel, /\d/); // some kind of time rendering
  assert.match(dateLabel, /Jan/); // some kind of date rendering, month abbreviation
  assert.notEqual(timeLabel, dateLabel);
});

test('formatBucketWidthLabel picks the coarsest unit that fits', () => {
  assert.equal(formatBucketWidthLabel(45000), '45s');
  assert.equal(formatBucketWidthLabel(900000), '15m');
  assert.equal(formatBucketWidthLabel(10800000), '3h');
  assert.equal(formatBucketWidthLabel(604800000), '7d');
});

test('buildQueryString serializes params as a URL query string', () => {
  assert.equal(buildQueryString({ range: '24h' }), 'range=24h');
  const qs = buildQueryString({ start: 1000, end: 2000 });
  assert.equal(qs, 'start=1000&end=2000');
});

test('createRequestGeneration invalidates older section requests', () => {
  const gate = createRequestGeneration();
  const first = gate.begin();
  assert.equal(gate.isCurrent(first), true);
  const second = gate.begin();
  assert.equal(gate.isCurrent(first), false);
  assert.equal(gate.isCurrent(second), true);
  gate.invalidate();
  assert.equal(gate.isCurrent(second), false);
});

test('section state preserves the last good response across a failed refresh', () => {
  const initial = createSectionState();
  const loading = beginSectionRequest(initial, 1);
  const ready = completeSectionRequest(loading, 1, { value: 4 }, 1000);
  const failed = failSectionRequest(beginSectionRequest(ready, 2), 2, new Error('temporary failure'));
  assert.equal(failed.status, 'error');
  assert.equal(failed.error, 'Error: temporary failure');
  assert.deepEqual(failed.data, { value: 4 });
  assert.equal(failed.lastSuccessAt, 1000);
});

test('section state ignores late completion from a superseded request', () => {
  const loading = beginSectionRequest(beginSectionRequest(createSectionState(), 1), 2);
  const late = completeSectionRequest(loading, 1, { value: 'old' }, 1000);
  assert.deepEqual(late, loading);
});

test('formatReportingScope preserves retained, lower-bound, and stale meaning', () => {
  assert.equal(formatReportingScope({ countScope: 'retained-range' }), 'retained range');
  assert.equal(
    formatReportingScope({ countScope: 'retained-range', coverage: { isLowerBound: true }, freshness: { stale: true } }),
    'retained range · lower bound · stale'
  );
  assert.equal(formatReportingScope(), 'Scope unavailable');
});

test('formatReportingValue does not turn missing evidence into zero', () => {
  assert.equal(formatReportingValue(null), 'Unavailable');
  assert.equal(formatReportingValue(undefined, 'No retained sample'), 'No retained sample');
  assert.equal(formatReportingValue(1234567), '1,234,567');
  assert.equal(formatReportingValue('ready'), 'ready');
});

test('focused reporting summaries preserve accepted usage, completion outcomes, and bounded groups', () => {
  const summary = summarizeBotReporting({ totals: { accepted: 4, distinctSenderNames: 2 }, groups: { groups: [{ botName: 'echo', count: 4 }] } },
    { totals: { sent: 3, 'delivery-unknown': 2, failed: 1, expired: 0, cancelled: 0 }, groups: { groups: [{ outcome: 'sent', count: 3 }] } });
  assert.deepEqual(summary.outcomes, { sent: 3, deliveryUnknown: 2, failed: 1, expired: 0, cancelled: 0 });
  assert.equal(summary.accepted, 4);
  assert.deepEqual(summary.usageGroups, [{ botName: 'echo', count: 4 }]);
  assert.deepEqual(summarizeBotReporting().outcomes, { sent: null, deliveryUnknown: null, failed: null, expired: null, cancelled: null });
  assert.equal(summarizeBotReporting({}, { totals: { sent: 1 } }).outcomes.deliveryUnknown, null,
    'older responses without uncertainty evidence remain unavailable rather than zero');
});

test('focused reporting summaries keep advert, process, runtime, telemetry, and topology empty states explicit', () => {
  assert.deepEqual(summarizeAdvertReporting(), { events: null, distinctNodes: null, newDiscoveries: null, rehears: null, byType: [], nodes: [] });
  assert.deepEqual(summarizeProcessReporting({ buckets: [{ sampleCount: 2, failedEvents: 1 }] }, { total: 2 }), {
    buckets: [{ sampleCount: 2, failedEvents: 1 }], latest: { sampleCount: 2, failedEvents: 1 }, samples: 2,
    suppressedEvents: null, failedEvents: 1
  });
  assert.deepEqual(summarizeRuntimeReporting({ total: 1, events: [{ kind: 'radio.connected' }] }), { events: 1, rows: [{ kind: 'radio.connected' }] });
  assert.deepEqual(summarizeTelemetryReporting({ total: 1, observations: [{ observationId: 2 }] }, { total: 1, outcomes: [{ status: 'answered' }] }), {
    observations: 1, outcomes: 1, latestObservation: { observationId: 2 }, latestOutcome: { status: 'answered' }
  });
  assert.deepEqual(summarizeTopologyReporting({ total: 2, paths: [{ pathId: 1 }] }, { total: 3 }), {
    paths: 2, rows: [{ pathId: 1 }], coverageSamples: 3
  });
});

test('resolveRangeQuery returns {range} for a preset, and null for an unapplied custom range', () => {
  assert.deepEqual(resolveRangeQuery({ range: '24h', customStartMs: null, customEndMs: null }), { range: '24h' });
  assert.equal(resolveRangeQuery({ range: 'custom', customStartMs: null, customEndMs: null }), null);
  assert.equal(resolveRangeQuery({ range: 'custom', customStartMs: 1000, customEndMs: null }), null);
});

test('resolveRangeQuery returns {start, end} once a custom range has both bounds applied', () => {
  assert.deepEqual(resolveRangeQuery({ range: 'custom', customStartMs: 1000, customEndMs: 2000 }), { start: 1000, end: 2000 });
});

test('parseCustomRangeInputs rejects a missing start or end value', () => {
  assert.deepEqual(parseCustomRangeInputs('', '2024-01-02'), { ok: false, error: 'Pick both a start and end date.' });
  assert.deepEqual(parseCustomRangeInputs('2024-01-01', ''), { ok: false, error: 'Pick both a start and end date.' });
});

test('parseCustomRangeInputs rejects a start on or after the (end-of-day-inclusive) end', () => {
  const result = parseCustomRangeInputs('2024-01-05', '2024-01-01');
  assert.deepEqual(result, { ok: false, error: 'Start must be before end.' });
});

test('parseCustomRangeInputs accepts a valid range, treating the end date as inclusive through its end-of-day', () => {
  const result = parseCustomRangeInputs('2024-01-01', '2024-01-01');
  assert.equal(result.ok, true);
  assert.equal(result.start, Date.parse('2024-01-01'));
  assert.equal(result.end, Date.parse('2024-01-01') + 86400000 - 1);
  assert.ok(result.start < result.end);
});

const PACKET_TYPE_BUCKETS_FIXTURE = [
  { key: 'advert', label: 'Advert', varName: '--cat-1' },
  { key: 'txtMsg', label: 'Text message', varName: '--cat-2' }
];

test('buildHistoryChartData shapes buckets into labels/received/per-type series, defaulting missing counts to 0', () => {
  const buckets = [
    { bucketStart: Date.UTC(2024, 0, 1, 0, 0), bucketWidthMs: 3600000, packetsReceived: 5, countsByType: { advert: 3 } },
    { bucketStart: Date.UTC(2024, 0, 1, 1, 0), bucketWidthMs: 3600000, packetsReceived: 2, countsByType: {} }
  ];

  const { labels, receivedData, typeSeriesData } = buildHistoryChartData(buckets, PACKET_TYPE_BUCKETS_FIXTURE);

  assert.equal(labels.length, 2);
  assert.deepEqual(receivedData, [5, 2]);
  assert.deepEqual(typeSeriesData, [
    [3, 0], // advert
    [0, 0] // txtMsg, never present
  ]);
});

test('chartNoteForBuckets reports "no data" for an empty bucket list', () => {
  assert.equal(chartNoteForBuckets([]), 'No data recorded for this range yet.');
});

test('chartNoteForBuckets reports the bucket width and count for a non-empty bucket list', () => {
  const note = chartNoteForBuckets([{ bucketWidthMs: 900000 }, { bucketWidthMs: 900000 }]);
  assert.equal(note, 'Bucketed into 15m windows (2 buckets), computed on the server.');
});

test('buildPacketTypeTotals orders totals to match packetTypeBuckets, defaulting an absent bucket to 0', () => {
  const totals = [{ packetTypeBucket: 'txtMsg', total: 4 }];
  assert.deepEqual(buildPacketTypeTotals(totals, PACKET_TYPE_BUCKETS_FIXTURE), [0, 4]);
});

test('categoryColor uses the existing palette and creates stable colors for additional categories', () => {
  const palette = ['blue', 'orange'];
  const generated = { saturation: '72%', lightness: '45%' };

  assert.equal(categoryColor(0, palette, generated), 'blue');
  assert.equal(categoryColor(1, palette, generated), 'orange');
  assert.equal(categoryColor(2, palette, generated), 'hsl(275.0 72% 45%)');
  assert.equal(categoryColor(2, palette, generated), categoryColor(2, palette, generated));
  assert.notEqual(categoryColor(2, palette, generated), categoryColor(3, palette, generated));
});

test('buildPacketTypeTotals returns all zeros when totals is empty', () => {
  assert.deepEqual(buildPacketTypeTotals([], PACKET_TYPE_BUCKETS_FIXTURE), [0, 0]);
});

test('formatNodePageRange reports "No repeaters found." for an empty result set', () => {
  assert.equal(formatNodePageRange(0, 25, 0), 'No repeaters found.');
});

test('formatNodePageRange reports a 1-based inclusive range for a full page', () => {
  assert.equal(formatNodePageRange(0, 25, 137), '1-25 of 137');
  assert.equal(formatNodePageRange(25, 25, 137), '26-50 of 137');
});

test('formatNodePageRange clamps the "to" bound on a partial final page', () => {
  assert.equal(formatNodePageRange(125, 25, 137), '126-137 of 137');
});
