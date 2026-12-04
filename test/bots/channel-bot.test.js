import { test } from 'vitest';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createCipheriv, createHash, createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Packet } from '@liamcottle/meshcore.js';
import { ChannelBot } from '../../src/bots/channel-bot.js';
import { createReplySuppressionCoordinator } from '../../src/bots/reply-suppression.js';
import { ReplyQueue } from '../../src/bots/reply-queue.js';
import { AirtimeCoordinator } from '../../src/radio/airtime-coordinator.js';
import { deriveHashtagChannelKey } from '../../src/bots/channel-key.js';
import { calculateRegionTransportCode, deriveRegionTransportKey } from '../../src/bots/region-scope.js';
import { RepeatCheckTracker } from '../../src/bots/repeat-check-tracker.js';
import { MetricsStore } from '../../src/metrics/store.js';
import { calculatePacketHash } from '../../src/packets/packet-hash.js';
import { buildRawFrame, RouteType, PayloadType } from '../fixtures/packet-frames.js';

function silentLogger() {
  const calls = { debug: [], info: [], warn: [], error: [] };
  return {
    calls,
    debug: (source, message, meta) => calls.debug.push({ source, message, meta }),
    info: (source, message, meta) => calls.info.push({ source, message, meta }),
    warn: (source, message, meta) => calls.warn.push({ source, message, meta }),
    error: (source, message, meta) => calls.error.push({ source, message, meta })
  };
}

function encryptGroupTextPayload({ key16, timestamp = 1700000000, flags = 0, text }) {
  const header = Buffer.alloc(5);
  header.writeUInt32LE(timestamp, 0);
  header[4] = flags;
  const body = Buffer.concat([header, Buffer.from(text, 'utf8'), Buffer.from([0])]);
  const paddedLength = Math.ceil(body.length / 16) * 16;
  const plaintext = Buffer.concat([body, Buffer.alloc(paddedLength - body.length)]);

  const cipher = createCipheriv('aes-128-ecb', key16, null);
  cipher.setAutoPadding(false);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);

  const key32 = Buffer.concat([key16, Buffer.alloc(16)]);
  const mac = createHmac('sha256', key32).update(ciphertext).digest().subarray(0, 2);

  return { ciphertext, mac };
}

function channelHashByteFor(key16) {
  return createHash('sha256').update(key16).digest().subarray(0, 1);
}

function buildGrpTxtFrame({ channelKey, hops = [], text, routeType = RouteType.FLOOD, timestamp, regionScope }) {
  const { ciphertext, mac } = encryptGroupTextPayload({ key16: channelKey, text, timestamp });
  const payload = Buffer.concat([channelHashByteFor(channelKey), mac, ciphertext]);
  const frame = buildRawFrame({
    payloadType: PayloadType.GRP_TXT,
    routeType: regionScope ? RouteType.FLOOD : routeType,
    pathHashSize: 1,
    hops,
    payload
  });
  if (!regionScope) return frame;
  const packet = Packet.fromBytes(frame);
  return buildRawFrame({
    payloadType: PayloadType.GRP_TXT,
    routeType: RouteType.TRANSPORT_FLOOD,
    transportCodes: [calculateRegionTransportCode(packet, regionScope), 0],
    pathHashSize: 1,
    hops,
    payload
  });
}

function fakeRadioManager({ companionIdentity = null } = {}) {
  const emitter = new EventEmitter();
  // Keep accepted send evidence separate from scope-only radio operations.
  const commandCalls = [];
  const operations = [];
  const invalidations = [];
  const controller = new AbortController();
  let generation = 1;
  let ready = true;
  let commandTail = Promise.resolve();
  const connection = {
    getChannels: async () => [{ channelIdx: 0, name: '', secret: Buffer.alloc(16) }],
    setChannel: async () => {},
    setFloodScope: async (key) => operations.push({ action: 'set-scope', key: Buffer.from(key) }),
    clearFloodScope: async () => operations.push({ action: 'clear-scope' }),
    sendChannelTextMessage: async (channelIdx, message) => {
      const send = { action: 'send', channelIdx, message };
      commandCalls.push(send);
      operations.push(send);
    }
  };
  return {
    commandCalls,
    operations,
    invalidations,
    connection,
    on: (event, handler) => emitter.on(event, handler),
    off: (event, handler) => emitter.off(event, handler),
    listenerCount: (event) => emitter.listenerCount(event),
    getCompanionIdentity: () => companionIdentity,
    getConnectionSnapshot: () => ({ generation: ready ? generation : null, ready, observerPublicKey: null }),
    invalidateConnection: async (input) => {
      invalidations.push(input);
      ready = false;
      return { status: 'reset' };
    },
    disconnect: () => {
      ready = false;
      controller.abort(Object.assign(new Error('disconnected'), { code: 'disconnected' }));
      emitter.emit('radio.disconnected');
    },
    emitConnected: () => emitter.emit('radio.connected', {}),
    emitPacket: (frame) => emitter.emit('radio.packet', { lastSnr: 10, lastRssi: -50, raw: frame }),
    runCommand: (fn) => {
      const result = commandTail.then(() => fn(connection, { generation, signal: controller.signal }));
      commandTail = result.then(() => undefined, () => undefined);
      return result;
    }
  };
}

function baseBotConfig(overrides = {}) {
  return {
    name: 'echo',
    channel: '#echo',
    enabled: true,
    minHops: 1,
    commands: [
      { trigger: '!echo', response: '🔁 @[{sender}]! {hopCount} hops via {path}' },
      { trigger: '!test', response: '🔁 @[{sender}]! {hopCount} hops via {path}' }
    ],
    ...overrides
  };
}

async function startAndConnect(bot, radioManager) {
  bot.start();
  radioManager.emitConnected();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

test('does nothing when disabled by configuration', () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ enabled: false }), logger: silentLogger() });
  bot.start();
  assert.equal(bot.isReady(), false);
});

test('becomes ready after channel setup succeeds on radio.connected', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  assert.equal(bot.isReady(), true);
});

test('replies to an exact trigger on the bot channel meeting the hop requirement', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  const frame = buildGrpTxtFrame({ channelKey, hops: ['aa', 'bb', 'cc'], text: 'Jeymz: !echo' });
  radioManager.emitPacket(frame);
  await flush();

  assert.equal(radioManager.commandCalls.length, 1);
  assert.equal(radioManager.commandCalls[0].message, '🔁 @[Jeymz]! 3 hops via AA➡️BB➡️CC');
  assert.equal(bot.getRepliesSent(), 1);
});

test('a handler-matched response suppresses only its unique pending reply and duplicate evidence is not reused', async () => {
  const store = new MetricsStore({ dbPath: ':memory:' });
  let now = 2000;
  const logger = silentLogger();
  const botsByName = new Map();
  const replySuppression = createReplySuppressionCoordinator({ store, botsByName, logger });
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [
      { trigger: '!echo', response: 'Ack @{sender}', suppressIfAnswered: true }
    ] }),
    replyQueue: { enqueue: () => 0 },
    replySuppression,
    logger,
    now: () => now
  });
  botsByName.set('echo', bot);
  await startAndConnect(bot, radioManager);

  const enqueue = (sender, enqueuedAt) => store.enqueueReplyItem({
    botName: 'echo', channel: '#echo', trigger: '!echo', sender, hopCount: 1,
    path: 'AA', hash: `request-${sender}`, handlerStateJson: '{"kind":"exact","version":1,"data":{}}',
    enqueuedAt, expiresAt: 10000
  });
  const aliceId = enqueue('Alice', 1000);
  const bobId = enqueue('Bob', 1100);
  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Another Bot: Ack @Alice' }));
  await flush();
  assert.equal(store.getReplyById(aliceId).status, 'suppressed');
  assert.equal(store.getReplyById(bobId).status, 'pending');

  const lateId = enqueue('Alice', 2100);
  now = 2200;
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Another Bot: Ack @Alice' }));
  await flush();
  assert.equal(store.getReplyById(lateId).status, 'pending');
  assert.equal(store.getReplyById(lateId).outcomeReason, null);
  bot.stop();
  store.close();
});

test('a sender-prefixed configured response suppresses its pending request through the real bot adapter', async () => {
  const store = new MetricsStore({ dbPath: ':memory:' });
  const radioManager = fakeRadioManager();
  const botsByName = new Map();
  const logger = silentLogger();
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [
      { trigger: '!echo', response: '{sender}: Ack', suppressIfAnswered: true }
    ] }),
    replyQueue: { enqueue: () => 0 },
    replySuppression: createReplySuppressionCoordinator({ store, botsByName, logger }),
    logger,
    now: () => 2000
  });
  botsByName.set('echo', bot);
  try {
    await startAndConnect(bot, radioManager);
    const id = store.enqueueReplyItem({
      botName: 'echo', channel: '#echo', trigger: '!echo', sender: 'Alice', hopCount: 1,
      path: 'AA', hash: 'request-Alice', handlerStateJson: '{"kind":"exact","version":1,"data":{}}',
      enqueuedAt: 1000, expiresAt: 10000
    });
    const channelKey = deriveHashtagChannelKey('#echo');
    radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Bob: Ack' }));
    await flush();
    assert.equal(store.getReplyById(id).status, 'pending');

    radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Alice: Ack' }));
    await flush();
    assert.equal(store.getReplyById(id).status, 'suppressed');
    assert.equal(radioManager.commandCalls.length, 0);
    assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
  } finally {
    bot.stop();
    store.close();
  }
});

test('a rebroadcast of this bot’s own reply cannot satisfy a newer pending request', async () => {
  const store = new MetricsStore({ dbPath: ':memory:' });
  const now = () => 2000;
  const tracker = new RepeatCheckTracker({ timeoutMs: 10000, now });
  tracker.register('Ack @Alice', { sender: 'Alice', trigger: '!echo', hash: 'prior-reply' });
  const botsByName = new Map();
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [
      { trigger: '!echo', response: 'Ack @{sender}', suppressIfAnswered: true }
    ] }),
    replyQueue: { enqueue: () => 0 },
    replySuppression: createReplySuppressionCoordinator({ store, botsByName, logger: silentLogger() }),
    repeatCheckTracker: tracker,
    logger: silentLogger(),
    now
  });
  botsByName.set('echo', bot);
  await startAndConnect(bot, radioManager);
  const id = store.enqueueReplyItem({ botName: 'echo', channel: '#echo', trigger: '!echo', sender: 'Alice',
    hopCount: 1, path: 'AA', hash: 'new-request', handlerStateJson: '{"kind":"exact","version":1,"data":{}}',
    enqueuedAt: 1500, expiresAt: 10000 });
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey: deriveHashtagChannelKey('#echo'), hops: ['aa'], text: 'Ack @Alice' }));
  await flush();
  assert.equal(store.getReplyById(id).status, 'pending');
  assert.equal(bot.getRepeatsConfirmed(), 1);
  bot.stop();
  store.close();
});

test('requires a matching leading Companion target only for opted-in commands', async () => {
  const radioManager = fakeRadioManager({ companionIdentity: { name: 'Mesh Bot', generation: 7 } });
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [{ trigger: '!echo', response: 'targeted', requiresTarget: true }] }),
    logger: silentLogger()
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: @[Other Bot] !echo' }));
  await flush();
  assert.equal(radioManager.commandCalls.length, 0);
  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');

  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: @[Mesh Bot]   !echo' }));
  await flush();
  assert.equal(radioManager.commandCalls.length, 1);
  assert.equal(radioManager.commandCalls[0].message, 'targeted');
});

test('a target for another bot suppresses even an otherwise untagged legacy command', async () => {
  const radioManager = fakeRadioManager({ companionIdentity: { name: 'Mesh Bot', generation: 1 } });
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: @[Other Bot] !echo' }));
  await flush();
  assert.equal(radioManager.commandCalls.length, 0);
  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
});

test('a target-required command fails closed when the current Companion identity is unavailable', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [{ trigger: '!echo', response: 'targeted', requiresTarget: true }] }),
    logger: silentLogger()
  });
  await startAndConnect(bot, radioManager);
  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: @[Mesh Bot] !echo' }));
  await flush();
  assert.equal(radioManager.commandCalls.length, 0);
  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
});

test('target matching uses NFC normalization, exact case, and literal name comparison', async () => {
  const radioManager = fakeRadioManager({ companionIdentity: { name: 'Café .*', generation: 1 } });
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [{ trigger: '!echo', response: 'ok', requiresTarget: true }] }),
    logger: silentLogger()
  });
  await startAndConnect(bot, radioManager);
  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: @[Cafe\u0301 .*] !echo' }));
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: @[CAFÉ .*] !echo' }));
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: @[CafeX .*] !echo' }));
  await flush();
  assert.equal(radioManager.commandCalls.length, 1);
});

test('malformed leading target selectors fail closed', async () => {
  const radioManager = fakeRadioManager({ companionIdentity: { name: 'Mesh Bot', generation: 1 } });
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  const channelKey = deriveHashtagChannelKey('#echo');
  for (const text of ['Jeymz: @[Mesh Bot !echo', 'Jeymz: @[] !echo', 'Jeymz: @[Mesh Bot]!echo', 'Jeymz: @[Mesh Bot] ']) {
    radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text }));
  }
  await flush();
  assert.equal(radioManager.commandCalls.length, 0);
  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
});

test('targeted command arguments are passed to the existing handler parser unchanged', async () => {
  const radioManager = fakeRadioManager({ companionIdentity: { name: 'Mesh Bot', generation: 1 } });
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [{ trigger: '!lookup', kind: 'lookup', requiresTarget: true,
      foundResponse: '{query}', notFoundResponse: 'none', ambiguousResponse: 'many', invalidResponse: 'bad' }] }),
    logger: silentLogger(),
    nodeRegistry: { findByPrefix: (query) => ({ status: 'found', query }), countRepeaters: () => 0 }
  });
  await startAndConnect(bot, radioManager);
  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: @[Mesh Bot] !lookup E8' }));
  await flush();
  assert.equal(radioManager.commandCalls[0].message, 'E8');
});

test('a configured region candidate scopes a reply when the command packet matches it', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ regionScope: 'Oki' }), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey: deriveHashtagChannelKey('#echo'), hops: ['aa'],
    text: 'Jeymz: !echo', regionScope: 'Oki' }));
  await flush();
  assert.deepEqual(radioManager.operations.map(call => call.action), ['set-scope', 'send']);
  assert.deepEqual(radioManager.operations[0].key, deriveRegionTransportKey('Oki'));
  assert.notDeepEqual(radioManager.operations[0].key, deriveRegionTransportKey('oki'));
  assert.equal(radioManager.commandCalls[0].channelIdx, 0);
});

test('consecutive same-region, different-region and device-default replies replace the previous session scope before sending', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  let activeScope = null;
  const sentScopes = [];
  const setScope = radioManager.connection.setFloodScope;
  const clearScope = radioManager.connection.clearFloodScope;
  const send = radioManager.connection.sendChannelTextMessage;
  radioManager.connection.setFloodScope = async key => {
    await setScope(key);
    activeScope = Buffer.from(key).toString('hex');
  };
  radioManager.connection.clearFloodScope = async () => {
    await clearScope();
    activeScope = null;
  };
  radioManager.connection.sendChannelTextMessage = async (...args) => {
    sentScopes.push(activeScope);
    await send(...args);
  };

  for (const regionScope of ['Oki', 'Oki', 'Other', null]) {
    await bot.sendQueuedReply({ trigger: '!echo', sender: 'Fixture', hopCount: 1,
      path: 'AA', hash: 'deadbeef', regionScope,
      handlerStateJson: JSON.stringify({ kind: 'exact', version: 1, data: {} }) });
    assert.equal(activeScope, regionScope ? deriveRegionTransportKey(regionScope).toString('hex') : null);
  }

  const okiScope = deriveRegionTransportKey('Oki').toString('hex');
  const otherScope = deriveRegionTransportKey('Other').toString('hex');
  assert.deepEqual(sentScopes, [okiScope, okiScope, otherScope, null]);
  assert.deepEqual(radioManager.operations.map(call => call.action), [
    'set-scope', 'send', 'set-scope', 'send', 'set-scope', 'send', 'clear-scope', 'send'
  ]);
  assert.equal(bot.getRepliesSent(), 4);
  bot.stop();
});

test('a Companion-accepted send remains sent when the connection generation changes immediately afterward', async () => {
  const radioManager = fakeRadioManager();
  const logger = silentLogger();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger });
  await startAndConnect(bot, radioManager);
  const send = radioManager.connection.sendChannelTextMessage;
  radioManager.connection.sendChannelTextMessage = async (...args) => {
    await send(...args);
    radioManager.getConnectionSnapshot = () => ({ generation: 2, ready: true, observerPublicKey: null });
  };

  await bot.sendQueuedReply({ trigger: '!echo', sender: 'Fixture', hopCount: 1,
    path: 'AA', hash: 'deadbeef', regionScope: 'Oki',
    handlerStateJson: JSON.stringify({ kind: 'exact', version: 1, data: {} }) });

  assert.equal(bot.getRepliesSent(), 1);
  assert.deepEqual(radioManager.operations.map(call => call.action), ['set-scope', 'send']);
  assert.equal(radioManager.invalidations.length, 0);
  assert.ok(logger.calls.warn.some(call => call.message.includes('accepted a channel reply')));
  bot.stop();
});

for (const { failure, expectedError, expectedEvents } of [
  { failure: 'set', expectedError: /could not apply/, expectedEvents: ['set', 'clear'] },
  { failure: 'set-and-clear', expectedError: /Could not clear/, expectedEvents: ['set', 'clear', 'retire'] },
  { failure: 'send', expectedError: /send failed/, expectedEvents: ['set', 'send'] }
]) test(`scoped reply ${failure} failure never sends with an unapproved scope or retries a send`, async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ regionScope: 'Oki' }), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  const events = [];
  radioManager.connection.setFloodScope = async () => {
    events.push('set');
    if (failure.startsWith('set')) throw new Error('scope setup failed');
  };
  radioManager.connection.sendChannelTextMessage = async () => {
    events.push('send');
    if (failure === 'send') throw new Error('send failed');
  };
  radioManager.connection.clearFloodScope = async () => {
    events.push('clear');
    if (failure === 'set-and-clear') throw new Error('clear failed');
  };
  radioManager.invalidateConnection = async input => {
    events.push('retire'); assert.deepEqual(input, { generation: 1, reason: 'scope-clear-failed' });
  };
  const dispatch = bot.sendQueuedReply({ trigger: '!echo', sender: 'Fixture', hopCount: 1,
    path: 'AA', hash: 'deadbeef', regionScope: 'Oki',
    handlerStateJson: JSON.stringify({ kind: 'exact', version: 1, data: {} }) });
  await assert.rejects(dispatch, expectedError);
  assert.deepEqual(events, expectedEvents);
  assert.equal(bot.getRepliesSent(), 0);
  bot.stop();
});

test('scoped scope-apply acknowledgement timeout retires the connection and sends nothing', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ regionScope: 'Oki' }),
    logger: silentLogger(), scopeCommandTimeoutMs: 10 });
  await startAndConnect(bot, radioManager);
  radioManager.connection.setFloodScope = async () => new Promise(() => {});
  await assert.rejects(bot.sendQueuedReply({ trigger: '!echo', sender: 'Fixture', hopCount: 1,
    path: 'AA', hash: 'deadbeef', regionScope: 'Oki',
    handlerStateJson: JSON.stringify({ kind: 'exact', version: 1, data: {} }) }), /did not acknowledge the scope apply/);
  assert.deepEqual(radioManager.invalidations, [{ generation: 1, reason: 'scope-command-timeout' }]);
  assert.equal(radioManager.commandCalls.some((call) => call.action === 'send'), false);
  bot.stop();
});

test('scoped send acknowledgement timeout retires the connection and does not retry or restore on a stale session', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ regionScope: 'Oki' }),
    logger: silentLogger(), scopeCommandTimeoutMs: 10 });
  await startAndConnect(bot, radioManager);
  radioManager.connection.sendChannelTextMessage = async () => {
    radioManager.operations.push({ action: 'send' });
    return new Promise(() => {});
  };
  await assert.rejects(bot.sendQueuedReply({ trigger: '!echo', sender: 'Fixture', hopCount: 1,
    path: 'AA', hash: 'deadbeef', regionScope: 'Oki',
    handlerStateJson: JSON.stringify({ kind: 'exact', version: 1, data: {} }) }), /did not acknowledge the scope send/);
  assert.deepEqual(radioManager.invalidations, [{ generation: 1, reason: 'scope-command-timeout' }]);
  assert.deepEqual(radioManager.operations.map((call) => call.action), ['set-scope', 'send']);
  bot.stop();
});

test('device-default clear acknowledgement timeout retires the connection before sending', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(),
    logger: silentLogger(), scopeCommandTimeoutMs: 10 });
  await startAndConnect(bot, radioManager);
  radioManager.connection.clearFloodScope = async () => {
    radioManager.operations.push({ action: 'clear-scope' });
    return new Promise(() => {});
  };
  await assert.rejects(bot.sendQueuedReply({ trigger: '!echo', sender: 'Fixture', hopCount: 1,
    path: 'AA', hash: 'deadbeef',
    handlerStateJson: JSON.stringify({ kind: 'exact', version: 1, data: {} }) }), /did not acknowledge the scope clear/);
  assert.deepEqual(radioManager.invalidations, [{ generation: 1, reason: 'scope-command-timeout' }]);
  assert.deepEqual(radioManager.operations.map((call) => call.action), ['clear-scope']);
  assert.equal(bot.getRepliesSent(), 0);
  bot.stop();
});

test('disconnect during scope apply cancels the transaction before send', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ regionScope: 'Oki' }), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  radioManager.connection.setFloodScope = async () => radioManager.disconnect();
  await assert.rejects(bot.sendQueuedReply({ trigger: '!echo', sender: 'Fixture', hopCount: 1,
    path: 'AA', hash: 'deadbeef', regionScope: 'Oki',
    handlerStateJson: JSON.stringify({ kind: 'exact', version: 1, data: {} }) }), /Radio connection ended during the scope apply/);
  assert.equal(radioManager.commandCalls.some((call) => call.action === 'send'), false);
  bot.stop();
});

test('scope apply acknowledgement from a retired generation cannot proceed to send', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ regionScope: 'Oki' }), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  const currentSnapshot = radioManager.getConnectionSnapshot;
  radioManager.connection.setFloodScope = async () => {
    radioManager.getConnectionSnapshot = () => ({ ...currentSnapshot(), generation: 2 });
  };
  await assert.rejects(bot.sendQueuedReply({ trigger: '!echo', sender: 'Fixture', hopCount: 1,
    path: 'AA', hash: 'deadbeef', regionScope: 'Oki',
    handlerStateJson: JSON.stringify({ kind: 'exact', version: 1, data: {} }) }), /generation changed/);
  assert.equal(radioManager.commandCalls.some((call) => call.action === 'send'), false);
  bot.stop();
});

test('next radio command waits until scope application and send complete', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ regionScope: 'Oki' }), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  let releaseScope;
  let scopeStarted;
  const enteredScope = new Promise((resolve) => { scopeStarted = resolve; });
  const scopeGate = new Promise((resolve) => { releaseScope = resolve; });
  let releaseSend;
  let sendStarted;
  const enteredSend = new Promise(resolve => { sendStarted = resolve; });
  const sendGate = new Promise(resolve => { releaseSend = resolve; });
  const setScope = radioManager.connection.setFloodScope;
  radioManager.connection.setFloodScope = async (key) => {
    await setScope(key);
    scopeStarted();
    await scopeGate;
  };
  const send = radioManager.connection.sendChannelTextMessage;
  radioManager.connection.sendChannelTextMessage = async (...args) => {
    await send(...args);
    sendStarted();
    await sendGate;
  };

  const reply = bot.sendQueuedReply({ trigger: '!echo', sender: 'Fixture', hopCount: 1,
    path: 'AA', hash: 'deadbeef', regionScope: 'Oki',
    handlerStateJson: JSON.stringify({ kind: 'exact', version: 1, data: {} }) });
  await enteredScope;
  let ordinaryCommandStarted = false;
  const ordinaryCommand = radioManager.runCommand(async () => {
    ordinaryCommandStarted = true;
    radioManager.operations.push({ action: 'ordinary-command' });
  });
  await flush();
  assert.equal(ordinaryCommandStarted, false);
  releaseScope();
  await enteredSend;
  await flush();
  assert.equal(ordinaryCommandStarted, false, 'radio ownership must also cover the pending send acknowledgement');
  releaseSend();
  await Promise.all([reply, ordinaryCommand]);
  assert.deepEqual(radioManager.operations.map((call) => call.action), [
    'set-scope', 'send', 'ordinary-command'
  ]);
  bot.stop();
});

test('does not reply to a non-trigger message, and logs why at debug level', async () => {
  const radioManager = fakeRadioManager();
  const logger = silentLogger();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: hello everyone' }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 0);

  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
  const diagnostic = logger.calls.debug.find((call) => call.message.includes('did not match any configured trigger'));
  assert.ok(diagnostic, 'expected a diagnostic debug log explaining the non-match');
  assert.equal(diagnostic.meta.sender, 'Jeymz');
  assert.equal(diagnostic.meta.text, 'hello everyone');
  assert.deepEqual(diagnostic.meta.configuredTriggers, ['!echo', '!test']);
});

test('does not reply when a trigger word appears as a substring, only on an exact match', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo now' }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 0);

  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
});

test('accepted usage excludes ineligible packets and repeated RF copies, preserving name and absent identity', async () => {
  const radioManager = fakeRadioManager();
  const store = new MetricsStore({ dbPath: ':memory:' });
  const logger = silentLogger();
  const now = Date.now();
  const queue = new ReplyQueue({ store, logger, ttlMs: 60000, pollIntervalMs: 60000,
    now: () => now, dispatch: async () => {}, airtimeCoordinator: new AirtimeCoordinator({ quietMs: 60000 }) });
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ minHops: 2 }), logger, replyQueue: queue });
  try {
    await startAndConnect(bot, radioManager);
    const channelKey = deriveHashtagChannelKey('#echo');
    radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
    radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa','bb'], text: 'Jeymz: unrelated' }));
    await flush();
    assert.equal(store.queryBotUsageTotals({ start: now, end: now + 1 }).accepted, 0);
    for (const hops of [['aa','bb'], ['aa','bb'], ['cc','dd','ee']]) {
      radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops, text: 'Jeymz: !echo' }));
      await flush();
    }
    assert.equal(store.queryBotUsageTotals({ start: now, end: now + 1 }).accepted, 1);
    const record = store.peekOldestPendingReplyItem();
    assert.equal(record.sender, 'Jeymz');
    assert.equal(record.senderIdentifier, null);
    assert.equal(record.senderIdentifierKind, null);
    assert.equal(record.senderIdentifierSource, null);
    assert.equal(store.queryBotOutcomeGroups({ start: now, end: now + 1 }).total, 0);
  } finally {
    bot.stop();
    await queue.stop();
    store.close();
  }
});

test('does not reply when the hop count is below the configured minimum, and logs why', async () => {
  const radioManager = fakeRadioManager();
  const logger = silentLogger();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ minHops: 2 }), logger });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 0);

  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
  const diagnostic = logger.calls.debug.find((call) => call.message.includes('below the configured minimum'));
  assert.ok(diagnostic);
  assert.equal(diagnostic.meta.hopCount, 1);
  assert.equal(diagnostic.meta.minHops, 2);
});

test('ignores a trigger message on a different channel, and logs the channel-hash mismatch', async () => {
  const radioManager = fakeRadioManager();
  const logger = silentLogger();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger });
  await startAndConnect(bot, radioManager);

  const otherChannelKey = deriveHashtagChannelKey('#somewhere-else');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey: otherChannelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 0);

  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
  const diagnostic = logger.calls.debug.find((call) => call.message.includes('different channel'));
  assert.ok(diagnostic);
  assert.notEqual(diagnostic.meta.packetChannelHash, diagnostic.meta.expectedChannelHash);
});

test('logs a diagnostic when a GRP_TXT on the right channel fails to decrypt (wrong key)', async () => {
  const radioManager = fakeRadioManager();
  const logger = silentLogger();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger });
  await startAndConnect(bot, radioManager);

  // Same channel-hash byte (forced), but encrypted with a different key, so
  // the MAC check fails even though the channel-hash prefilter passes.
  const realKey = deriveHashtagChannelKey('#echo');
  const wrongKey = Buffer.alloc(16, 0x42);
  const { ciphertext, mac } = (function encrypt() {
    const header = Buffer.alloc(5);
    header.writeUInt32LE(1700000000, 0);
    const body = Buffer.concat([header, Buffer.from('Jeymz: !echo', 'utf8'), Buffer.from([0])]);
    const padded = Buffer.concat([body, Buffer.alloc(Math.ceil(body.length / 16) * 16 - body.length)]);
    const cipher = createCipheriv('aes-128-ecb', wrongKey, null);
    cipher.setAutoPadding(false);
    const ct = Buffer.concat([cipher.update(padded), cipher.final()]);
    const key32 = Buffer.concat([wrongKey, Buffer.alloc(16)]);
    const m = createHmac('sha256', key32).update(ct).digest().subarray(0, 2);
    return { ciphertext: ct, mac: m };
  })();
  const realChannelHashByte = channelHashByteFor(realKey);
  const payload = Buffer.concat([realChannelHashByte, mac, ciphertext]);
  const frame = buildRawFrame({ payloadType: PayloadType.GRP_TXT, routeType: RouteType.FLOOD, hops: ['aa'], payload });

  radioManager.emitPacket(frame);
  await flush();

  assert.equal(radioManager.commandCalls.length, 0);

  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
  const diagnostic = logger.calls.debug.find((call) => call.message.includes('failed to decrypt'));
  assert.ok(diagnostic, 'expected a diagnostic debug log for the decrypt failure');
});

test('replies at most once for a redelivered identical frame', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  const frame = buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' });
  radioManager.emitPacket(frame);
  radioManager.emitPacket(frame);
  await flush();

  assert.equal(radioManager.commandCalls.length, 1);
});

test('a later, better-routed delivery of the same message still replies after an earlier too-few-hops delivery was rejected', async () => {
  // MeshCore flood relaying leaves the encrypted payload unchanged as it
  // hops - only the path grows - so a direct (0-hop) reception and a
  // repeater-relayed (1-hop) reception of the *same* physical transmission
  // share the identical dedup hash. Real-world scenario reported live: a
  // repeater relay legitimately arrives with a satisfying hop count after
  // the direct copy was already rejected for having too few hops.
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ minHops: 1 }), logger: silentLogger() });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  const direct = buildGrpTxtFrame({ channelKey, hops: [], text: 'Jeymz: !echo' }); // 0 hops
  const relayed = buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }); // same payload, 1 hop

  radioManager.emitPacket(direct);
  await flush();
  assert.equal(radioManager.commandCalls.length, 0, 'the 0-hop delivery must not reply under minHops:1');
  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');

  radioManager.emitPacket(relayed);
  await flush();
  assert.equal(radioManager.commandCalls.length, 1, 'the 1-hop relayed delivery of the same message must still reply');

  // A further identical (1-hop) redelivery must not cause a second reply.
  radioManager.emitPacket(relayed);
  await flush();
  assert.equal(radioManager.commandCalls.length, 1);
});

test('ignores packets that arrive before the channel is ready', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  bot.start(); // no radio.connected yet

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 0);

  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
});

test('logs a warning and does not throw when sending the reply fails', async () => {
  const radioManager = fakeRadioManager();
  radioManager.connection.sendChannelTextMessage = async () => {
    throw new Error('radio busy');
  };
  const logger = silentLogger();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
  await flush();

  assert.equal(bot.getRepliesSent(), 0);
  assert.ok(logger.calls.warn.some((call) => call.message.includes('failed to send reply')));
});

test('treats a DIRECT-route packet as zero hops', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ minHops: 0 }), logger: silentLogger() });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(
    buildGrpTxtFrame({ channelKey, hops: ['aa', 'bb'], text: 'Jeymz: !echo', routeType: RouteType.DIRECT })
  );
  await flush();

  assert.equal(radioManager.commandCalls[0].message, '🔁 @[Jeymz]! 0 hops via AA➡️BB');
});

test('different commands on the same bot use their own independent response templates', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({
      commands: [
        { trigger: '!echo', response: '🔁 @[{sender}]! {hopCount} hops via {path}' },
        { trigger: '!ping', response: 'pong to {sender}, trigger={trigger}' }
      ]
    }),
    logger: silentLogger()
  });
  await startAndConnect(bot, radioManager);
  const channelKey = deriveHashtagChannelKey('#echo');

  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !ping', timestamp: 1700000001 }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 1);
  assert.equal(radioManager.commandCalls[0].message, 'pong to Jeymz, trigger=!ping');
});

test('exposes the packet hash (lowercase) as a {hash} template placeholder, e.g. for a map link', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({
      commands: [{ trigger: '!link', response: '🔗 https://map.okimesh.org/#/packets/{hash}' }]
    }),
    logger: silentLogger()
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  const frame = buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !link' });
  radioManager.emitPacket(frame);
  await flush();

  const packet = Packet.fromBytes(frame);
  const expectedHash = calculatePacketHash(packet.payload_type, packet.pathLen, Buffer.from(packet.payload)).toLowerCase();

  assert.equal(radioManager.commandCalls.length, 1);
  assert.equal(radioManager.commandCalls[0].message, `🔗 https://map.okimesh.org/#/packets/${expectedHash}`);
  assert.match(expectedHash, /^[0-9a-f]{16}$/);
});

function fakeReplyQueue() {
  const enqueued = [];
  return {
    enqueued,
    enqueue: (item) => enqueued.push(item)
  };
}

test('enqueues a plain-data reply (not a callback) into the shared replyQueue rather than sending it immediately', async () => {
  const radioManager = fakeRadioManager();
  const replyQueue = fakeReplyQueue();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger(), replyQueue });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa', 'bb', 'cc'], text: 'Jeymz: !echo' }));
  await flush();

  assert.equal(replyQueue.enqueued.length, 1);
  const item = replyQueue.enqueued[0];
  assert.equal(typeof item.send, 'undefined', 'the item must be plain data, not a callback');
  assert.equal(item.botName, 'echo');
  assert.equal(item.channel, '#echo');
  assert.equal(item.trigger, '!echo');
  assert.deepEqual(item.deliveryPolicy, {
    version: 1,
    transport: 'channel',
    scope: { mode: 'device-default' },
    fallback: { mode: 'none' },
    maxAttempts: 1
  });
  assert.equal(item.sender, 'Jeymz');
  assert.equal(item.hopCount, 3);
  assert.equal(item.path, 'AA➡️BB➡️CC');
  assert.match(item.hash, /^[0-9a-f]{16}$/);
  assert.equal(radioManager.commandCalls.length, 0, 'must not send until something actually dispatches the item');
  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');

  // Simulate the queue's dispatcher later deciding it's a quiet window
  // (see reply-dispatcher.js - this is what it calls under the hood).
  await bot.sendQueuedReply(item);
  assert.equal(radioManager.commandCalls.length, 1);
  assert.equal(radioManager.commandCalls[0].message, '🔁 @[Jeymz]! 3 hops via AA➡️BB➡️CC');
  assert.equal(bot.getRepliesSent(), 1);
});

test('explicit unscoped reply policy fails closed when Companion cannot enforce it', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  await assert.rejects(bot.sendQueuedReply({
    trigger: '!echo', sender: 'Fixture', hopCount: 1, path: 'AA', hash: 'deadbeef',
    handlerStateJson: JSON.stringify({ kind: 'exact', version: 1, data: {} }),
    deliveryPolicy: { version: 1, transport: 'channel', scope: { mode: 'unscoped' },
      fallback: { mode: 'region', region: 'Backup' }, maxAttempts: 1 }
  }), /Explicit unscoped replies are not supported/);
  assert.equal(radioManager.commandCalls.some((call) => call.action === 'send'), false);
  assert.equal(radioManager.operations.length, 0, 'unsupported unscoped policy must not mutate radio scope');
  bot.stop();
});

test('regional fallback is used only after a pre-send scope apply failure', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  const applied = [];
  radioManager.connection.setFloodScope = async (key) => {
    const value = Buffer.from(key);
    applied.push(value);
    if (applied.length === 1) throw new Error('primary scope rejected');
  };
  const item = {
    trigger: '!echo', sender: 'Fixture', hopCount: 1, path: 'AA', hash: 'deadbeef',
    handlerStateJson: JSON.stringify({ kind: 'exact', version: 1, data: {} }),
    deliveryPolicy: { version: 1, transport: 'channel', scope: { mode: 'region', region: 'Primary' },
      fallback: { mode: 'region', region: 'Backup' }, maxAttempts: 1 }
  };
  await bot.sendQueuedReply(item);
  assert.deepEqual(applied, [deriveRegionTransportKey('Primary'), deriveRegionTransportKey('Backup')]);
  assert.equal(radioManager.commandCalls.filter((call) => call.action === 'send').length, 1);
  bot.stop();
});

test('a regional fallback is never used after a send attempt fails', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  let scopeSets = 0;
  radioManager.connection.setFloodScope = async () => { scopeSets += 1; };
  radioManager.connection.sendChannelTextMessage = async () => { throw new Error('send result uncertain'); };
  await assert.rejects(bot.sendQueuedReply({
    trigger: '!echo', sender: 'Fixture', hopCount: 1, path: 'AA', hash: 'deadbeef',
    handlerStateJson: JSON.stringify({ kind: 'exact', version: 1, data: {} }),
    deliveryPolicy: { version: 1, transport: 'channel', scope: { mode: 'region', region: 'Primary' },
      fallback: { mode: 'region', region: 'Backup' }, maxAttempts: 1 }
  }), /send result uncertain/);
  assert.equal(scopeSets, 1);
  bot.stop();
});

test('invalid queued handler state fails dispatch before any radio send', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);

  await assert.rejects(
    bot.sendQueuedReply({
      trigger: '!echo', sender: 'Jeymz', hopCount: 1, path: 'AA', hash: 'deadbeef',
      handlerStateJson: JSON.stringify({ kind: 'exact', version: 2, data: {} })
    }),
    /invalid/
  );
  assert.equal(radioManager.commandCalls.length, 0);
  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
  bot.stop();
});

test('pending retired conference handler states cannot transmit after upgrade', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  try {
    for (const kind of ['onboarding', 'discovery', 'hint']) {
      await assert.rejects(bot.sendQueuedReply({
        trigger: '!echo', sender: 'User', hopCount: 1, path: 'AA', hash: 'deadbeef',
        handlerStateJson: JSON.stringify({ kind, version: 1, data: {} })
      }), /invalid/);
    }
    await assert.rejects(bot.sendQueuedReply({ trigger: '__qcc_onboarding__' }), /no configured command/);
    assert.equal(radioManager.commandCalls.length, 0);
    assert.equal(radioManager.operations.length, 0);
  } finally {
    bot.stop();
  }
});

test('replies immediately when no replyQueue is injected (the default, immediate-send queue)', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 1);
});

// Reply-lifecycle metrics recording (recordOutcome) lives in ReplyQueue now,
// not here - see test/bots/reply-queue.test.js. ChannelBot has no enqueue
// timestamp of its own to report against.

test('two independent bots on different channels do not cross-respond', async () => {
  const radioManager = fakeRadioManager();
  const echoBot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ name: 'echo', channel: '#echo' }),
    logger: silentLogger()
  });
  const weatherBot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({
      name: 'weather',
      channel: '#weather',
      commands: [{ trigger: '!weather', response: 'sunny, {sender}' }]
    }),
    logger: silentLogger()
  });

  echoBot.start();
  weatherBot.start();
  radioManager.emitConnected();
  await flush();

  const weatherKey = deriveHashtagChannelKey('#weather');

  radioManager.emitPacket(buildGrpTxtFrame({ channelKey: weatherKey, hops: ['aa'], text: 'Jeymz: !weather' }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 1);
  assert.equal(radioManager.commandCalls[0].message, 'sunny, Jeymz');
  assert.equal(echoBot.getRepliesSent(), 0);
  assert.equal(weatherBot.getRepliesSent(), 1);
});

test('degrades a too-long response by dropping the path, staying within the configured byte budget', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ minHops: 0, maxMessageBytes: 40 }),
    logger: silentLogger()
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  const manyHops = Array.from({ length: 20 }, (_, i) => i.toString(16).padStart(2, '0'));
  radioManager.emitPacket(
    buildGrpTxtFrame({ channelKey, hops: manyHops, text: 'Jeymz: !echo', routeType: RouteType.FLOOD })
  );
  await flush();

  assert.equal(radioManager.commandCalls.length, 1);
  const { message } = radioManager.commandCalls[0];
  assert.ok(Buffer.byteLength(message, 'utf8') <= 40);
  assert.ok(!message.includes('➡️'));
});

test('degrades a too-long response to its configured overflowResponse (e.g. a hash link) instead of dropping the path', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({
      minHops: 0,
      maxMessageBytes: 100,
      commands: [
        {
          trigger: '!echo',
          response: '🔁 @[{sender}]! {hopCount} hops via {path}',
          overflowResponse: '🔁 @[{sender}]! {hopCount} hops - 🔗 https://map.okimesh.org/#/packets/{hash}'
        }
      ]
    }),
    logger: silentLogger()
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  const manyHops = Array.from({ length: 20 }, (_, i) => i.toString(16).padStart(2, '0'));
  const frame = buildGrpTxtFrame({ channelKey, hops: manyHops, text: 'Jeymz: !echo', routeType: RouteType.FLOOD });
  radioManager.emitPacket(frame);
  await flush();

  const packet = Packet.fromBytes(frame);
  const expectedHash = calculatePacketHash(packet.payload_type, packet.pathLen, Buffer.from(packet.payload)).toLowerCase();

  assert.equal(radioManager.commandCalls.length, 1);
  const { message } = radioManager.commandCalls[0];
  assert.ok(Buffer.byteLength(message, 'utf8') <= 100);
  assert.ok(!message.includes('➡️'));
  assert.equal(message, `🔁 @[Jeymz]! 20 hops - 🔗 https://map.okimesh.org/#/packets/${expectedHash}`);
});

test('stop() unsubscribes from radio events, so a packet arriving afterward is ignored', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);

  bot.stop();

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 0);

  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
  assert.equal(radioManager.listenerCount('radio.connected'), 0);
  assert.equal(radioManager.listenerCount('radio.packet'), 0);
});

test('stop() marks the bot not ready', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);
  assert.equal(bot.isReady(), true);

  bot.stop();
  assert.equal(bot.isReady(), false);
});

test('setup completing after stop cannot restore readiness or subscriptions', async () => {
  const radioManager = fakeRadioManager();
  let finishChannels;
  radioManager.connection.getChannels = () => new Promise(resolve => { finishChannels = resolve; });
  const logger = silentLogger();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger });
  bot.start();
  radioManager.emitConnected();
  await flush();
  bot.stop();
  finishChannels([{ channelIdx: 0, name: '#echo', secret: deriveHashtagChannelKey('#echo') }]);
  await flush();

  assert.equal(bot.isReady(), false);
  assert.equal(radioManager.listenerCount('radio.connected'), 0);
  assert.equal(radioManager.listenerCount('radio.disconnected'), 0);
  assert.equal(radioManager.listenerCount('radio.packet'), 0);
  assert.equal(logger.calls.info.filter(call => call.message === 'bot ready').length, 0);
});

test('restart waits for its own setup instead of publishing an earlier completion', async () => {
  const radioManager = fakeRadioManager();
  const completions = [];
  radioManager.connection.getChannels = () => new Promise(resolve => { completions.push(resolve); });
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  bot.start();
  radioManager.emitConnected();
  await flush();
  bot.stop();
  bot.start();
  radioManager.emitConnected();
  completions[0]([{ channelIdx: 0, name: '#echo', secret: deriveHashtagChannelKey('#echo') }]);
  await flush();
  assert.equal(bot.isReady(), false);

  completions[1]([{ channelIdx: 1, name: '#echo', secret: deriveHashtagChannelKey('#echo') }]);
  await flush();
  assert.equal(bot.isReady(), true);
  radioManager.emitPacket(buildGrpTxtFrame({
    channelKey: deriveHashtagChannelKey('#echo'), hops: ['aa'], text: 'Alice: !echo'
  }));
  await flush();
  assert.equal(radioManager.commandCalls[0].channelIdx, 1);
  bot.stop();
});

test('disconnect during setup prevents stale readiness', async () => {
  const radioManager = fakeRadioManager();
  let finishChannels;
  radioManager.connection.getChannels = () => new Promise(resolve => { finishChannels = resolve; });
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  bot.start();
  radioManager.emitConnected();
  await flush();
  radioManager.disconnect();
  finishChannels([{ channelIdx: 0, name: '#echo', secret: deriveHashtagChannelKey('#echo') }]);
  await flush();
  assert.equal(bot.isReady(), false);
  bot.stop();
});

test('a changed connection generation cannot publish an old setup result', async () => {
  const radioManager = fakeRadioManager();
  let generation = 1;
  radioManager.getConnectionSnapshot = () => ({ ready: true, generation });
  let finishChannels;
  radioManager.connection.getChannels = () => new Promise(resolve => { finishChannels = resolve; });
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  bot.start();
  radioManager.emitConnected();
  await flush();
  generation = 2;
  finishChannels([{ channelIdx: 0, name: '#echo', secret: deriveHashtagChannelKey('#echo') }]);
  await flush();
  assert.equal(bot.isReady(), false);
  bot.stop();
});

test('stop() is idempotent and safe to call without a prior start()', () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });

  assert.doesNotThrow(() => bot.stop());
  assert.doesNotThrow(() => bot.stop());
});

test('stop() is idempotent after a real start(), and safe to call twice', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);

  bot.stop();
  assert.doesNotThrow(() => bot.stop());
  assert.equal(radioManager.listenerCount('radio.connected'), 0);
  assert.equal(radioManager.listenerCount('radio.packet'), 0);
});

test('stop() on a disabled bot is a safe no-op (it never subscribed)', () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig({ enabled: false }), logger: silentLogger() });
  bot.start();

  assert.doesNotThrow(() => bot.stop());
});

// --- !lookup (kind: 'lookup') commands -------------------------------

function fakeNodeRegistry(resultByQuery, repeaterCount = 42) {
  const calls = [];
  return {
    calls,
    countRepeaters: () => repeaterCount,
    findByPrefix: (query, options) => {
      calls.push({ query, options });
      return resultByQuery(query);
    }
  };
}

function lookupCommand(overrides = {}) {
  return {
    trigger: '!lookup',
    kind: 'lookup',
    foundResponse: '📡 {nodePrefix} (heard {lastHeard}) = {name}',
    notFoundResponse: '❓ no repeater with prefix {query} heard in our list of {repeaterCount} repeaters.',
    ambiguousResponse: '⚠️ {matchCount} repeaters match {query}, most recent: {name}',
    invalidResponse: '⚠️ give at least 1 byte in hex, e.g. !lookup E8',
    ...overrides
  };
}

test('constructor throws if a lookup command is configured without a nodeRegistry', () => {
  const radioManager = fakeRadioManager();
  assert.throws(
    () =>
      new ChannelBot({
        radioManager,
        botConfig: baseBotConfig({ commands: [lookupCommand()] }),
        logger: silentLogger()
      }),
    /nodeRegistry/
  );
});

test('!lookup <prefix> replies with the found repeater name and queries the registry filtered to REPEATER', async () => {
  const radioManager = fakeRadioManager();
  const now = 3_000_000;
  const nodeRegistry = fakeNodeRegistry((query) => ({
    status: 'found',
    query,
    node: { name: 'Summit Repeater', publicKeyHex: 'E85C'.repeat(16), lastHeardAt: now - 20 * 60_000 }
  }));
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [lookupCommand()] }),
    logger: silentLogger(),
    nodeRegistry,
    now: () => now
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !lookup E85C' }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 1);
  assert.equal(radioManager.commandCalls[0].message, '📡 E85C (heard 20m ago) = Summit Repeater');
  assert.equal(nodeRegistry.calls.length, 1);
  assert.equal(nodeRegistry.calls[0].query, 'E85C');
  assert.deepEqual(nodeRegistry.calls[0].options, { type: 'REPEATER' });
});

test('!lookup shows the full two-byte prefix for uniquely found one-byte and odd-length queries', async () => {
  const now = 3_000_000;
  for (const query of ['E8', 'E85']) {
    const radioManager = fakeRadioManager();
    const nodeRegistry = fakeNodeRegistry((normalizedQuery) => ({
      status: 'found',
      query: normalizedQuery,
      node: { name: 'Summit Repeater', publicKeyHex: 'E85C'.repeat(16), lastHeardAt: now - 60 * 60_000 }
    }));
    const bot = new ChannelBot({
      radioManager,
      botConfig: baseBotConfig({ commands: [lookupCommand()] }),
      logger: silentLogger(),
      nodeRegistry,
      now: () => now
    });
    await startAndConnect(bot, radioManager);

    const channelKey = deriveHashtagChannelKey('#echo');
    radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: `Jeymz: !lookup ${query}` }));
    await flush();

    assert.equal(radioManager.commandCalls[0].message, '📡 E85C (heard 1h ago) = Summit Repeater');
    bot.stop();
  }
});

test('!lookup queues validated input and resolves registry data at dispatch', async () => {
  const radioManager = fakeRadioManager();
  const queued = [];
  const now = 3_000_000;
  let name = 'Summit Repeater';
  let lastHeardAt = now - 20 * 60_000;
  const nodeRegistry = fakeNodeRegistry((query) => ({
    status: 'found',
    query,
    node: { name, publicKeyHex: 'E85C'.repeat(16), lastHeardAt }
  }));
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [lookupCommand()] }),
    logger: silentLogger(),
    nodeRegistry,
    now: () => now,
    replyQueue: { enqueue: (item) => queued.push(item) }
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !lookup E8' }));
  await flush();

  assert.equal(queued.length, 1);
  assert.equal(nodeRegistry.calls.length, 0, 'matching must not execute the lookup action');
  assert.deepEqual(JSON.parse(queued[0].handlerStateJson), {
    kind: 'lookup',
    version: 1,
    data: { query: 'E8' }
  });

  name = 'Updated Repeater';
  lastHeardAt = now - 5 * 60_000;
  await bot.sendQueuedReply(queued[0]);
  assert.equal(nodeRegistry.calls.length, 1);
  assert.equal(radioManager.commandCalls[0].message, '📡 E85C (heard 5m ago) = Updated Repeater');
  bot.stop();
});

test('!lookup re-resolves legacy persisted snapshots at dispatch', async () => {
  const radioManager = fakeRadioManager();
  const nodeRegistry = fakeNodeRegistry((query) => ({
    status: 'found', query,
    node: { name: 'Legacy Repeater', publicKeyHex: 'E85C'.repeat(16), lastHeardAt: null }
  }), 23);
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [lookupCommand()] }),
    logger: silentLogger(),
    nodeRegistry
  });
  await startAndConnect(bot, radioManager);

  await bot.sendQueuedReply({
    trigger: '!lookup',
    sender: 'Jeymz',
    hopCount: 1,
    path: 'AA',
    hash: 'deadbeef',
    handlerStateJson: JSON.stringify({
      kind: 'lookup',
      version: 1,
      data: {
        query: 'E85',
        outcome: 'found',
        name: 'Legacy Repeater',
        matchCount: null,
        lastHeardAt: null,
        nodePrefix: null,
        repeaterCount: null
      }
    })
  });

  assert.equal(radioManager.commandCalls[0].message, '📡 E85C (heard unknown) = Legacy Repeater');
  assert.equal(nodeRegistry.calls.length, 1);
  bot.stop();
});

test('lookup input survives store reopen and executes with dispatch-time registry data', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'meshcore-lookup-dispatch-'));
  const dbPath = join(directory, 'metrics.sqlite3');
  let store;
  try {
    store = new MetricsStore({ dbPath });
    const initialRadio = fakeRadioManager();
    const initialBot = new ChannelBot({
      radioManager: initialRadio,
      botConfig: baseBotConfig({ commands: [lookupCommand()] }),
      logger: silentLogger(),
      nodeRegistry: fakeNodeRegistry(() => { throw new Error('lookup action must wait for dispatch'); }),
      replyQueue: {
        enqueue: (item) => store.enqueueReplyItem({ ...item, enqueuedAt: 1000, expiresAt: 60_000 })
      }
    });
    await startAndConnect(initialBot, initialRadio);
    const channelKey = deriveHashtagChannelKey('#echo');
    initialRadio.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !lookup E8' }));
    await flush();

    const queuedBeforeRestart = store.peekOldestPendingReplyItem();
    assert.deepEqual(JSON.parse(queuedBeforeRestart.handlerStateJson), {
      kind: 'lookup', version: 1, data: { query: 'E8' }
    });
    initialBot.stop();
    store.close();
    store = new MetricsStore({ dbPath });

    const recoveredRadio = fakeRadioManager();
    const recoveredBot = new ChannelBot({
      radioManager: recoveredRadio,
      botConfig: baseBotConfig({ commands: [lookupCommand()] }),
      logger: silentLogger(),
      now: () => 5000,
      nodeRegistry: fakeNodeRegistry((query) => ({
        status: 'found', query,
        node: { name: 'Recovered Repeater', publicKeyHex: 'E85C'.repeat(16), lastHeardAt: 4000 }
      }))
    });
    await startAndConnect(recoveredBot, recoveredRadio);
    await recoveredBot.sendQueuedReply(store.peekOldestPendingReplyItem());

    assert.equal(recoveredRadio.commandCalls[0].message, '📡 E85C (heard just now) = Recovered Repeater');
    recoveredBot.stop();
  } finally {
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('prefixless decrypted commands are rejected while senderless bot replies still confirm repeats', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: '!echo' }));
  await flush();
  assert.equal(radioManager.commandCalls.length, 0);
  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');

  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['bb'], text: 'Jeymz: !echo' }));
  await flush();
  const sentMessage = radioManager.commandCalls[0].message;
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['cc'], text: sentMessage, timestamp: 1700000002 }));
  await flush();

  assert.equal(bot.getRepeatsConfirmed(), 1);
  bot.stop();
});

test('!lookup keeps the age visible when a long node name exceeds the radio byte budget', async () => {
  const radioManager = fakeRadioManager();
  const now = 3_000_000;
  const nodeRegistry = fakeNodeRegistry(() => ({
    status: 'found',
    query: 'E85C',
    node: {
      name: 'Summit '.repeat(30),
      publicKeyHex: 'E85C'.repeat(16),
      lastHeardAt: now - 20 * 60_000
    }
  }));
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [lookupCommand()] }),
    logger: silentLogger(),
    nodeRegistry,
    now: () => now
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !lookup E85C' }));
  await flush();

  const message = radioManager.commandCalls[0].message;
  assert.ok(message.includes('(heard 20m ago)'), message);
  assert.ok(Buffer.byteLength(message, 'utf8') <= 120);
  bot.stop();
});

test('!lookup <prefix> with zero matches replies with the notFoundResponse', async () => {
  const radioManager = fakeRadioManager();
  const nodeRegistry = fakeNodeRegistry((query) => ({ status: 'not_found', query }));
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [lookupCommand()] }),
    logger: silentLogger(),
    nodeRegistry
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !lookup AAAA' }));
  await flush();

  assert.equal(radioManager.commandCalls[0].message, '❓ no repeater with prefix AAAA heard in our list of 42 repeaters.');
});

test('!lookup <prefix> with multiple matches replies with the count and the most-recently-heard name', async () => {
  const radioManager = fakeRadioManager();
  const nodeRegistry = fakeNodeRegistry((query) => ({ status: 'ambiguous', query, matchCount: 3, node: { name: 'Newest Repeater' } }));
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [lookupCommand()] }),
    logger: silentLogger(),
    nodeRegistry
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !lookup E8' }));
  await flush();

  assert.equal(radioManager.commandCalls[0].message, '⚠️ 3 repeaters match E8, most recent: Newest Repeater');
});

test('!lookup with no argument replies with the invalidResponse and never queries the registry', async () => {
  const radioManager = fakeRadioManager();
  const nodeRegistry = fakeNodeRegistry(() => {
    throw new Error('must not be called for an empty query');
  });
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [lookupCommand()] }),
    logger: silentLogger(),
    nodeRegistry
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !lookup' }));
  await flush();

  assert.equal(radioManager.commandCalls[0].message, '⚠️ give at least 1 byte in hex, e.g. !lookup E8');
  assert.equal(nodeRegistry.calls.length, 0);
});

test('lookup action failures propagate through queued dispatch without sending a response', async () => {
  const radioManager = fakeRadioManager();
  const logger = silentLogger();
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [lookupCommand()] }),
    logger,
    nodeRegistry: fakeNodeRegistry(() => { throw new Error('registry unavailable'); })
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !lookup E8' }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 0);

  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
  assert.ok(logger.calls.warn.some((call) => call.message === 'failed to send reply'));
  bot.stop();
});

test('!lookup with a registry-rejected (invalid) query replies with the invalidResponse', async () => {
  const radioManager = fakeRadioManager();
  const nodeRegistry = fakeNodeRegistry(() => ({ status: 'invalid' }));
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [lookupCommand()] }),
    logger: silentLogger(),
    nodeRegistry
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !lookup Z' }));
  await flush();

  assert.equal(radioManager.commandCalls[0].message, '⚠️ give at least 1 byte in hex, e.g. !lookup E8');
});

test('!lookup still respects the configured minimum hop count', async () => {
  const radioManager = fakeRadioManager();
  const nodeRegistry = fakeNodeRegistry(() => {
    throw new Error('must not be called when hopCount is below minHops');
  });
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ minHops: 2, commands: [lookupCommand()] }),
    logger: silentLogger(),
    nodeRegistry
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !lookup E85C' }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 0);

  assert.equal(radioManager.operations.length, 0, 'rejected or undispatched work must not mutate radio scope');
});

// --- Repeat-check (did our own reply get rebroadcast?) ----------------

test('confirms a repeat when the exact sent reply is heard again on the same channel', async () => {
  const radioManager = fakeRadioManager();
  const logger = silentLogger();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
  await flush();

  const sentMessage = radioManager.commandCalls[0].message;
  assert.equal(bot.getRepeatsConfirmed(), 0);

  // A rebroadcast leaves the encrypted payload (and so the decrypted
  // plaintext) unchanged as it hops - simulate a repeater echoing our own
  // reply back, with no "name: " prefix, same as this bot actually sends.
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['bb'], text: sentMessage, timestamp: 1700000002 }));
  await flush();

  assert.equal(bot.getRepeatsConfirmed(), 1);
  assert.equal(bot.getRepeatsUnconfirmed(), 0);
  const confirmation = logger.calls.info.find((call) => call.message.includes('confirmed reply was repeated'));
  assert.ok(confirmation, 'expected an info log confirming the repeat');
  assert.equal(confirmation.meta.trigger, '!echo');
  assert.equal(confirmation.meta.hopCount, 1);
});

test('a repeat is only consumed once, and an unrelated later message never confirms', async () => {
  const radioManager = fakeRadioManager();
  const bot = new ChannelBot({ radioManager, botConfig: baseBotConfig(), logger: silentLogger() });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
  await flush();
  const sentMessage = radioManager.commandCalls[0].message;

  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['bb'], text: sentMessage, timestamp: 1700000002 }));
  await flush();
  assert.equal(bot.getRepeatsConfirmed(), 1);

  // A second, later echo of the same text must not double-count.
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['cc'], text: sentMessage, timestamp: 1700000003 }));
  await flush();
  assert.equal(bot.getRepeatsConfirmed(), 1);
});

test('reports a reply unconfirmed after its timeout on a quiet channel without another packet', async () => {
  const radioManager = fakeRadioManager();
  const logger = silentLogger();
  let clock = 1_000_000;
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig(),
    logger,
    now: () => clock,
    repeatCheckTimeoutMs: 5000
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
  await flush();
  assert.equal(bot.getRepeatsUnconfirmed(), 0);

  clock += 5001;
  assert.equal(bot.sweepRepeatChecks(), 1);
  assert.equal(bot.sweepRepeatChecks(), 0);
  assert.equal(bot.getRepeatsUnconfirmed(), 1);
  assert.equal(bot.getRepeatsConfirmed(), 0);
  const timeout = logger.calls.debug.find((call) => call.message.includes('not confirmed within timeout'));
  assert.ok(timeout, 'expected a debug log reporting the unconfirmed timeout');
  assert.equal(timeout.meta.trigger, '!echo');
});

test('reports capacity-evicted checks separately from timed-out checks', async () => {
  const radioManager = fakeRadioManager();
  const logger = silentLogger();
  let clock = 1_000_000;
  const repeatCheckTracker = new RepeatCheckTracker({
    timeoutMs: 5000,
    maxEntries: 1,
    now: () => clock
  });
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig(),
    logger,
    now: () => clock,
    repeatCheckTimeoutMs: 5000,
    repeatCheckTracker
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(
    buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo', timestamp: 1700000000 })
  );
  await flush();
  radioManager.emitPacket(
    buildGrpTxtFrame({ channelKey, hops: ['bb'], text: 'Jeymz: !test', timestamp: 1700000001 })
  );
  await flush();

  assert.equal(bot.getRepeatsUnconfirmed(), 0);
  assert.ok(logger.calls.warn.some((call) => call.message.includes('tracker reached capacity')));

  clock += 5000;
  assert.equal(bot.sweepRepeatChecks(), 1);
  assert.equal(bot.getRepeatsUnconfirmed(), 1);
  assert.equal(bot.getRepeatsConfirmed(), 0);
});

test('an exact-match command on the same bot is unaffected by a configured lookup command', async () => {
  const radioManager = fakeRadioManager();
  const nodeRegistry = fakeNodeRegistry(() => ({ status: 'not_found', query: 'x' }));
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [{ trigger: '!echo', response: 'pong {sender}' }, lookupCommand()] }),
    logger: silentLogger(),
    nodeRegistry
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
  await flush();

  assert.equal(radioManager.commandCalls[0].message, 'pong Jeymz');
  assert.equal(nodeRegistry.calls.length, 0);
});

// --- !stats <range> (kind: 'stats') commands ---------------------------

function fakeStatsReporter(summary = {}, { earliestSampleAt = 0 } = {}) {
  const summarizeCalls = [];
  return {
    summarizeCalls,
    summarize: (range) => {
      summarizeCalls.push(range);
      return { packetsReceived: 0, packetsDecoded: 0, repliesSent: 0, repeatersHeard: 0, ...summary };
    },
    earliestSampleAt: () => earliestSampleAt
  };
}

function statsCommand(overrides = {}) {
  return {
    trigger: '!stats',
    kind: 'stats',
    response: '📊 {range}: {packetsReceived} pkts, {packetsDecoded} decoded, {repliesSent} replies, {repeatersHeard} repeaters',
    usageResponse: '⚠️ usage: !stats <1h|6h|1d|3d|all>',
    ...overrides
  };
}

test('constructor throws if a stats command is configured without a statsReporter', () => {
  const radioManager = fakeRadioManager();
  assert.throws(
    () =>
      new ChannelBot({
        radioManager,
        botConfig: baseBotConfig({ commands: [statsCommand()] }),
        logger: silentLogger()
      }),
    /statsReporter/
  );
});

test('!stats <range> replies with the summarized numbers for the resolved window', async () => {
  const radioManager = fakeRadioManager();
  const now = 1_700_000_000_000;
  const statsReporter = fakeStatsReporter({ packetsReceived: 142, packetsDecoded: 98, repliesSent: 3, repeatersHeard: 2 });
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [statsCommand()] }),
    logger: silentLogger(),
    statsReporter,
    now: () => now
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !stats 1h' }));
  await flush();

  assert.equal(radioManager.commandCalls.length, 1);
  assert.equal(radioManager.commandCalls[0].message, '📊 1h: 142 pkts, 98 decoded, 3 replies, 2 repeaters');
  assert.equal(statsReporter.summarizeCalls.length, 1);
  assert.equal(statsReporter.summarizeCalls[0].end, now);
  assert.equal(statsReporter.summarizeCalls[0].start, now - 60 * 60 * 1000);
});

test('!stats all resolves its window against the store\'s earliest sample, not process start', async () => {
  const radioManager = fakeRadioManager();
  const now = 1_700_000_000_000;
  const earliestSampleAt = now - 30 * 24 * 60 * 60 * 1000;
  const statsReporter = fakeStatsReporter({}, { earliestSampleAt });
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [statsCommand()] }),
    logger: silentLogger(),
    statsReporter,
    now: () => now
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !stats all' }));
  await flush();

  assert.equal(statsReporter.summarizeCalls[0].start, earliestSampleAt);
  assert.equal(statsReporter.summarizeCalls[0].end, now);
});

test('a bare !stats with no range replies with usageResponse and never calls the reporter', async () => {
  const radioManager = fakeRadioManager();
  const statsReporter = fakeStatsReporter();
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [statsCommand()] }),
    logger: silentLogger(),
    statsReporter
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !stats' }));
  await flush();

  assert.equal(radioManager.commandCalls[0].message, '⚠️ usage: !stats <1h|6h|1d|3d|all>');
  assert.equal(statsReporter.summarizeCalls.length, 0);
});

test('an unrecognized !stats range replies with usageResponse and never calls the reporter', async () => {
  const radioManager = fakeRadioManager();
  const statsReporter = fakeStatsReporter();
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [statsCommand()] }),
    logger: silentLogger(),
    statsReporter
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !stats 5h' }));
  await flush();

  assert.equal(radioManager.commandCalls[0].message, '⚠️ usage: !stats <1h|6h|1d|3d|all>');
  assert.equal(statsReporter.summarizeCalls.length, 0);
});

test('a !stats command on one bot does not affect an unrelated exact command on the same bot', async () => {
  const radioManager = fakeRadioManager();
  const statsReporter = fakeStatsReporter({ packetsReceived: 1, packetsDecoded: 1, repliesSent: 1, repeatersHeard: 1 });
  const bot = new ChannelBot({
    radioManager,
    botConfig: baseBotConfig({ commands: [{ trigger: '!echo', response: 'pong {sender}' }, statsCommand()] }),
    logger: silentLogger(),
    statsReporter
  });
  await startAndConnect(bot, radioManager);

  const channelKey = deriveHashtagChannelKey('#echo');
  radioManager.emitPacket(buildGrpTxtFrame({ channelKey, hops: ['aa'], text: 'Jeymz: !echo' }));
  await flush();

  assert.equal(radioManager.commandCalls[0].message, 'pong Jeymz');
  assert.equal(statsReporter.summarizeCalls.length, 0);
});
