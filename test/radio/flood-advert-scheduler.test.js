import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { AirtimeCoordinator } from '../../src/radio/airtime-coordinator.js';
import { FloodAdvertScheduler } from '../../src/radio/flood-advert-scheduler.js';
import { MetricsStore } from '../../src/metrics/store.js';

const logger = { info() {}, warn() {}, error() {} };

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('timed out waiting for condition');
    await vi.advanceTimersByTimeAsync(5);
  }
}

function makeRig({ intervalHours = 0, quietMs = 0, now = () => Date.now(), sendFloodAdvert = async () => {}, clearFloodScope = async () => {}, schedulerLogger = logger } = {}) {
  const radioManager = new EventEmitter();
  radioManager.runCommand = (fn) => fn({ sendFloodAdvert, clearFloodScope });
  const store = new MetricsStore({ dbPath: ':memory:' });
  const airtimeCoordinator = new AirtimeCoordinator({ quietMs, now });
  radioManager.on('radio.packet', () => airtimeCoordinator.noteActivity());
  const scheduler = new FloodAdvertScheduler({
    radioManager, airtimeCoordinator, store, logger: schedulerLogger, intervalHours, pollIntervalMs: 5, now
  });
  return { radioManager, store, scheduler, schedulerLogger };
}

async function withRig(options, fn) {
  vi.useFakeTimers();
  let rig;
  try {
    rig = makeRig(options);
    await fn(rig);
  } finally {
    try {
      if (rig) await rig.scheduler.stop();
    } finally {
      try {
        rig?.store.close();
      } finally {
        vi.useRealTimers();
      }
    }
  }
}

test('requests one startup flood advert after connection and waits for quiet air', async () => {
  let nowMs = 0;
  let sent = 0;
  await withRig({ intervalHours: 0, quietMs: 100, now: () => nowMs, sendFloodAdvert: async () => { sent += 1; } }, async (rig) => {
    rig.scheduler.start();
    rig.radioManager.emit('radio.connected');
    await vi.advanceTimersByTimeAsync(20);
    assert.equal(sent, 0);
    nowMs = 100;
    rig.radioManager.emit('radio.packet');
    nowMs = 199;
    await vi.advanceTimersByTimeAsync(20);
    assert.equal(sent, 0);
    nowMs = 200;
    await waitFor(() => sent === 1);
    await waitFor(() => rig.store.getFloodAdvertState().lastSentAt !== null);
    assert.equal(rig.store.getFloodAdvertState().lastSentAt, 200);
  });
});

test('clears a channel scope before each device-default flood advert', async () => {
  let nowMs = 1_000;
  const operations = [];
  await withRig({
    intervalHours: 1,
    now: () => nowMs,
    clearFloodScope: async () => operations.push('clear'),
    sendFloodAdvert: async () => operations.push('advert')
  }, async rig => {
    rig.scheduler.start();
    rig.radioManager.emit('radio.connected');
    await waitFor(() => rig.store.getFloodAdvertState().lastSentAt !== null);
    nowMs = rig.store.getFloodAdvertState().nextDueAt;
    await waitFor(() => operations.length === 4);
    assert.deepEqual(operations, ['clear', 'advert', 'clear', 'advert']);
  });
});

test('a rejected scope clear prevents a flood advert and records an unsuccessful attempt', async () => {
  let sent = 0;
  let clears = 0;
  const warnings = [];
  await withRig({
    clearFloodScope: async () => { clears += 1; throw new Error('scope clear rejected'); },
    sendFloodAdvert: async () => { sent += 1; },
    schedulerLogger: { info() {}, error() {}, warn: (...args) => warnings.push(args) }
  }, async rig => {
    rig.scheduler.start();
    rig.radioManager.emit('radio.connected');
    await waitFor(() => warnings.length === 1);
    assert.equal(sent, 0);
    assert.equal(clears, 1);
    assert.equal(rig.store.getFloodAdvertState().lastSentAt, null);
    assert.equal(rig.store.getFloodAdvertState().status, 'idle');
    assert.equal(warnings[0][2].error, 'scope clear rejected');
    await vi.advanceTimersByTimeAsync(20);
    assert.equal(clears, 1, 'failed startup-only clearing must not enter an immediate retry loop');
  });
});

test('flood commands request the bounded radio transaction and preserve failure accounting on timeout', async () => {
  await withRig({}, async rig => {
    let timeoutMs;
    rig.radioManager.runCommand = (_operation, options) => {
      timeoutMs = options.timeoutMs;
      return new Promise((_, reject) => setTimeout(() => {
        rig.radioManager.emit('radio.disconnected');
        reject(new Error('radio command timed out; generation retired'));
      }, timeoutMs));
    };
    rig.scheduler.start();
    rig.radioManager.emit('radio.connected');
    await vi.advanceTimersByTimeAsync(5005);
    assert.equal(timeoutMs, 5000);
    assert.equal(rig.store.getFloodAdvertState().lastSentAt, null);
    assert.notEqual(rig.store.getFloodAdvertState().status, 'sending');
    await rig.scheduler.stop();
  });
});

test('resumes one persisted pending request without creating a duplicate startup job', async () => {
  let sent = 0;
  await withRig({ sendFloodAdvert: async () => { sent += 1; } }, async (rig) => {
    rig.store.requestFloodAdvert(Date.now());
    rig.scheduler.start();
    rig.radioManager.emit('radio.connected');
    await waitFor(() => sent === 1);
    await waitFor(() => rig.store.getFloodAdvertState().lastSentAt !== null);
    await vi.advanceTimersByTimeAsync(20);
    assert.equal(sent, 1);
  });
});

test('requests the next advert from the prior accepted-send time', async () => {
  let nowMs = 1_000;
  let sent = 0;
  await withRig({ intervalHours: 47, now: () => nowMs, sendFloodAdvert: async () => { sent += 1; } }, async (rig) => {
    rig.scheduler.start();
    rig.radioManager.emit('radio.connected');
    await waitFor(() => sent === 1);
    await waitFor(() => rig.store.getFloodAdvertState().lastSentAt !== null);
    const dueAt = rig.store.getFloodAdvertState().nextDueAt;
    nowMs = dueAt - 1;
    await vi.advanceTimersByTimeAsync(20);
    assert.equal(sent, 1);
    nowMs = dueAt;
    await waitFor(() => sent === 2);
  });
});

test('resolves a failed flood advert attempt and logs the command error without marking it sent', async () => {
  const warnings = [];
  await withRig({
    schedulerLogger: {
      info() {},
      error() {},
      warn: (source, message, meta) => warnings.push({ source, message, meta })
    },
    sendFloodAdvert: async () => {
      throw new Error('radio send failed');
    }
  }, async (rig) => {
    rig.scheduler.start();
    rig.radioManager.emit('radio.connected');
    await waitFor(() => warnings.length === 1);

    const state = rig.store.getFloodAdvertState();
    assert.equal(state.status, 'idle');
    assert.equal(state.requestedAt, null);
    assert.equal(state.attemptStartedAt, null);
    assert.ok(Number.isInteger(state.lastAttemptAt));
    assert.equal(state.lastSentAt, null);
    assert.ok(Number.isInteger(state.nextDueAt));
    assert.deepEqual(warnings[0], {
      source: 'services.floodAdvert',
      message: 'flood advert command failed',
      meta: { error: 'radio send failed' }
    });

    await vi.advanceTimersByTimeAsync(20);
    assert.equal(warnings.length, 1, 'a failed startup-only advert must not enter an immediate retry loop');
  });
});
