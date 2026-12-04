import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createLogger } from '../../src/logging/logger.js';

function captureConsole() {
  const lines = [];
  const originalLog = console.log;
  const originalError = console.error;
  const originalDebug = console.debug;
  console.log = (line) => lines.push(line);
  console.error = (line) => lines.push(line);
  console.debug = (line) => lines.push(line);
  return {
    lines,
    restore: () => {
      console.log = originalLog;
      console.error = originalError;
      console.debug = originalDebug;
    }
  };
}

test('redacts sensitive metadata keys before logging', () => {
  const capture = captureConsole();
  try {
    const logger = createLogger({ level: 'debug' });
    logger.info('services.mqtt.letsmesh', 'JWT generated successfully', {
      jwt: 'eyJhbGciOiJIUzI1NiJ9.secret.payload',
      password: 'hunter2',
      nested: { privateKey: 'abc123', ok: true },
      audience: 'letsmesh'
    });
  } finally {
    capture.restore();
  }

  assert.equal(capture.lines.length, 1);
  const entry = JSON.parse(capture.lines[0]);
  assert.equal(entry.meta.jwt, '[REDACTED]');
  assert.equal(entry.meta.password, '[REDACTED]');
  assert.equal(entry.meta.nested.privateKey, '[REDACTED]');
  assert.equal(entry.meta.nested.ok, true);
  assert.equal(entry.meta.audience, 'letsmesh');
});

test('suppresses log lines below the configured level', () => {
  const capture = captureConsole();
  try {
    const logger = createLogger({ level: 'warn' });
    logger.debug('services.radio', 'noisy detail');
    logger.info('services.radio', 'still noisy');
    logger.warn('services.radio', 'worth seeing');
  } finally {
    capture.restore();
  }

  assert.equal(capture.lines.length, 1);
  const entry = JSON.parse(capture.lines[0]);
  assert.equal(entry.level, 'warn');
  assert.equal(entry.message, 'worth seeing');
});

test('serializes Date values in metadata as real timestamps, not "{}"', () => {
  const capture = captureConsole();
  try {
    const logger = createLogger({ level: 'info' });
    logger.info('app.health', 'health snapshot', {
      startedAt: new Date('2024-01-01T00:00:00.000Z'),
      nested: { lastConnectedAt: new Date('2024-06-15T12:30:00.000Z') },
      inArray: [new Date('2024-03-01T00:00:00.000Z')]
    });
  } finally {
    capture.restore();
  }

  const entry = JSON.parse(capture.lines[0]);
  assert.equal(entry.meta.startedAt, '2024-01-01T00:00:00.000Z');
  assert.equal(entry.meta.nested.lastConnectedAt, '2024-06-15T12:30:00.000Z');
  assert.equal(entry.meta.inArray[0], '2024-03-01T00:00:00.000Z');
});

test('includes stable source and omits meta when none is given', () => {
  const capture = captureConsole();
  try {
    const logger = createLogger({ level: 'info' });
    logger.info('app.bootstrap', 'meshcore-observer starting');
  } finally {
    capture.restore();
  }

  const entry = JSON.parse(capture.lines[0]);
  assert.equal(entry.source, 'app.bootstrap');
  assert.equal('meta' in entry, false);
  assert.ok(entry.timestamp);
});

test.each(['debug', 'info', 'warn', 'error', undefined])('HTTP records honor the %s threshold while linked application events remain visible', (level) => {
  const capture = captureConsole();
  const reqInfo = { requestID: '12345678-1234-4567-89ab-123456789abc', hostname: 'observer',
    path: '/api/metrics', method: 'GET', requestTime: '2026-11-01T12:00:00.000Z' };
  try {
    const request = createLogger({ level }).forRequest(reqInfo);
    request.http('services.metricsUi');
    request.info('services.metricsUi', 'request completed');
  } finally {
    capture.restore();
  }
  const entries = capture.lines.map(line => JSON.parse(line));
  const expectedLevels = level === 'debug' ? ['http', 'info'] : ['info'];
  assert.deepEqual(entries.map(entry => entry.level), expectedLevels);
  for (const entry of entries) {
    assert.equal(entry.source, 'services.metricsUi');
    assert.deepEqual(entry.reqInfo, reqInfo);
  }
});

test.each(['warn', 'error'])('linked application events survive the %s filter without leaking into standalone logs', (level) => {
  const capture = captureConsole();
  const reqInfo = { requestID: '12345678-1234-4567-89ab-123456789abc', hostname: 'observer',
    path: '/api/metrics', method: 'GET', requestTime: '2026-11-01T12:00:00.000Z' };
  try {
    const logger = createLogger({ level });
    const request = logger.forRequest(reqInfo);
    reqInfo.hostname = 'changed-after-validation';
    request.http('services.metricsUi');
    request.debug('services.metricsUi', 'optional detail');
    request.info('services.metricsUi', 'request completed', { password: 'never-log-me' });
    request.warn('services.metricsUi', 'request warning');
    request.error('services.metricsUi', 'request failure');
    logger.info('app.bootstrap', 'filtered standalone event');
    logger.error('app.bootstrap', 'standalone event');
  } finally {
    capture.restore();
  }
  const entries = capture.lines.map(line => JSON.parse(line));
  assert.deepEqual(entries.map(entry => entry.level), ['info', 'warn', 'error', 'error']);
  assert.equal(entries[0].reqInfo.hostname, 'observer');
  assert.equal(entries[0].meta.password, '[REDACTED]');
  assert.deepEqual(entries[1].reqInfo, entries[0].reqInfo);
  assert.deepEqual(entries[2].reqInfo, entries[0].reqInfo);
  assert.equal('reqInfo' in entries[3], false);
  assert.equal(capture.lines.some(line => line.includes('never-log-me')), false);
});

test('rejects malformed request log context before emitting any record', () => {
  const capture = captureConsole();
  try {
    const logger = createLogger();
    for (const context of [
      { requestID: 'bad', hostname: 'observer' },
      { requestID: '12345678-1234-4567-89ab-123456789abc', hostname: 'observer', authorization: 'SECRET' }
    ]) {
      assert.throws(() => logger.forRequest(context), /Invalid HTTP request log context/);
    }
  } finally {
    capture.restore();
  }
  assert.equal(capture.lines.length, 0);
});
