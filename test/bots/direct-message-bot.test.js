import { test, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { DirectMessageBot } from '../../src/bots/direct-message-bot.js';
import { createDefaultCommandHandlers } from '../../src/bots/command-handlers/index.js';
import { MetricsStore } from '../../src/metrics/store.js';

const publicKey = new Uint8Array(32).fill(0x42);
const publicKeyHex = Buffer.from(publicKey).toString('hex').toUpperCase();
const fingerprint = createHash('sha256').update(publicKey).digest('hex').toUpperCase();
const fixtures = [];
afterEach(() => {
  for (const { bot, store } of fixtures.splice(0)) {
    bot.stop();
    store.close();
  }
});

function fixture({ contacts = [{ publicKey, advName: 'Mesh User' }], failReset = false, failClear = false } = {}) {
  const events = new EventEmitter();
  const sentMessages = [], callOrder = [];
  const connection = {
    getContacts: async () => contacts,
    clearFloodScope: async () => {
      callOrder.push('clearFloodScope');
      if (failClear) throw new Error('scope clear failed');
    },
    resetPath: async () => {
      callOrder.push('resetPath');
      if (failReset) throw undefined; // SDK rejection on Companion ERR.
    },
    sendTextMessage: async (recipientKey, text) => {
      callOrder.push('sendTextMessage');
      sentMessages.push({ recipientKey: Buffer.from(recipientKey).toString('hex').toUpperCase(), text });
      return { accepted: true };
    }
  };
  const radioManager = {
    on: (...args) => events.on(...args), off: (...args) => events.off(...args),
    getConnectionSnapshot: () => ({ ready: true, generation: 1 }),
    runCommand: async action => action(connection)
  };
  const store = new MetricsStore({ dbPath: ':memory:' });
  const bot = new DirectMessageBot({
    radioManager, store,
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    botConfig: {
      name: 'direct', type: 'direct', enabled: true,
      welcomeMessage: 'Welcome to MeshCore Observer.', maxMessageBytes: 512,
      commands: [{ trigger: '!ping', response: 'Pong @[{sender}]' }]
    },
    commandHandlers: createDefaultCommandHandlers({})
  });
  const result = { bot, store, sentMessages, callOrder };
  fixtures.push(result);
  bot.start();
  events.emit('radio.connected');
  result.send = async (senderTimestamp, text, overrides = {}) => {
    events.emit('radio.contactMessage', {
      generation: 1, pubKeyPrefixHex: publicKeyHex.slice(0, 12),
      pathLen: 0, txtType: 0, senderTimestamp, text, ...overrides
    });
    await new Promise(resolve => setImmediate(resolve));
  };
  return result;
}

test('welcomes once then handles ordinary commands without a conference challenge', async () => {
  const f = fixture();
  await f.send(1, 'hello');
  await f.send(2, '!ping');
  assert.equal(f.store.hasCompletedDirectWelcome(fingerprint), true);
  assert.deepEqual(f.sentMessages, [
    { recipientKey: publicKeyHex, text: 'Welcome to MeshCore Observer.' },
    { recipientKey: publicKeyHex, text: 'Pong @[Mesh User]' }
  ]);
  assert.equal(f.bot.getRepliesSent(), 2);
});

test('renders the requesting contact advertised name including Unicode', async () => {
  const f = fixture({ contacts: [{ publicKey, advName: 'Mësh 📡' }] });
  f.store.markDirectWelcomeCompleted({ contactFingerprint: fingerprint, completedAt: 1 });
  await f.send(2, '!ping');
  assert.deepEqual(f.sentMessages, [{ recipientKey: publicKeyHex, text: 'Pong @[Mësh 📡]' }]);
});

test('uses a neutral display name when the unique contact has no advertised name', async () => {
  const f = fixture({ contacts: [{ publicKey }] });
  f.store.markDirectWelcomeCompleted({ contactFingerprint: fingerprint, completedAt: 1 });
  await f.send(2, '!ping');
  assert.equal(f.sentMessages[0].text, 'Pong @[Companion]');
});

test('duplicate display names still resolve DM destinations by unique key prefix', async () => {
  const otherKey = new Uint8Array(32).fill(0x43);
  const f = fixture({ contacts: [{ publicKey, advName: 'Same' }, { publicKey: otherKey, advName: 'Same' }] });
  f.store.markDirectWelcomeCompleted({ contactFingerprint: fingerprint, completedAt: 1 });
  await f.send(2, '!ping');
  assert.deepEqual(f.sentMessages, [{ recipientKey: publicKeyHex, text: 'Pong @[Same]' }]);
});

test('ambiguous contact prefixes cannot receive a welcome or configured reply', async () => {
  const otherKey = publicKey.slice(); otherKey[31] = 0x43;
  const f = fixture({ contacts: [{ publicKey, advName: 'First' }, { publicKey: otherKey, advName: 'Second' }] });
  await f.send(1, '!ping');
  assert.deepEqual(f.sentMessages, []);
  assert.equal(f.store.hasCompletedDirectWelcome(fingerprint), false);
});

test('unknown or malformed private senders are ignored before transmission', async () => {
  const f = fixture();
  await f.send(1, '!ping', { pubKeyPrefixHex: 'AA'.repeat(6) });
  await f.send(2, '!ping', { pubKeyPrefixHex: 'invalid' });
  assert.deepEqual(f.sentMessages, []);
});

test('duplicate command deliveries produce only one configured reply', async () => {
  const f = fixture();
  f.store.markDirectWelcomeCompleted({ contactFingerprint: fingerprint, completedAt: 1 });
  await f.send(2, '!ping');
  await f.send(2, '!ping');
  assert.equal(f.sentMessages.length, 1);
});

test('current private delivery still clears scope and resets path before each reply', async () => {
  const f = fixture();
  await f.send(1, 'hello');
  await f.send(2, '!ping');
  assert.deepEqual(f.callOrder, ['clearFloodScope', 'resetPath', 'sendTextMessage',
    'clearFloodScope', 'resetPath', 'sendTextMessage']);
});

test('a rejected path reset retains the existing stored-path send behavior', async () => {
  const f = fixture({ failReset: true });
  await f.send(1, 'hello');
  assert.equal(f.sentMessages[0].text, 'Welcome to MeshCore Observer.');
  assert.equal(f.store.hasCompletedDirectWelcome(fingerprint), true);
});

test('failed scope clearing prevents transmission, path mutation and welcome completion', async () => {
  const f = fixture({ failClear: true });
  await f.send(1, 'hello');
  await f.send(2, 'retry');
  assert.deepEqual(f.callOrder, ['clearFloodScope', 'clearFloodScope']);
  assert.deepEqual(f.sentMessages, []);
  assert.equal(f.bot.getRepliesSent(), 0);
  assert.equal(f.store.hasCompletedDirectWelcome(fingerprint), false);
});
