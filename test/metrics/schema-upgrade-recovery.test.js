import { test, afterEach, vi } from 'vitest';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createTelemetryFixture, telemetryResult, telemetrySnapshot } from '../fixtures/telemetry-store.js';
import { dropPostV23BotSchema, downgradeReplyLifecycleToV21 } from '../fixtures/bot-downgrade.js';

const fixtures = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

function fixture() {
  const result = createTelemetryFixture();
  fixtures.push(result);
  return result;
}

function reply() {
  return { botName: 'echo', channel: '#echo', trigger: '!echo', sender: 'Fixture', hopCount: 1,
    path: 'AB', hash: 'upgrade-fixture', enqueuedAt: 1000, expiresAt: 5000, regionScope: 'NORTH' };
}

function savedEvidence(db) {
  return {
    telemetry: telemetrySnapshot(db),
    nodes: db.prepare('SELECT * FROM nodes ORDER BY public_key_hex').all(),
    runs: db.prepare('SELECT * FROM observer_runs ORDER BY id').all(),
    replies: db.prepare(`SELECT id,bot_name,channel,trigger,sender,handler_state_json,
      enqueued_at,expires_at,status,resolved_at,queued_ms,region_scope FROM bot_replies ORDER BY id`).all(),
    flood: db.prepare('SELECT * FROM flood_advert_state').all()
  };
}

function seed(f) {
  f.store.recordTelemetryResult(telemetryResult(f.run));
  f.store.upsertNode({ publicKeyHex: 'AB'.repeat(32), name: 'Preserved repeater', type: 'REPEATER', heardAt: 1000 });
  const replyId = f.store.enqueueReplyItem(reply());
  f.store.requestFloodAdvert(1000);
  return replyId;
}

// Recreate the pre-owner-info constraints as well as rewinding the version.
// Merely setting user_version on a current table would not exercise v21's
// actual constraint expansion or rebuild of referenced telemetry datasets.
function downgradeTelemetryToV20(db) {
  downgradeReplyLifecycleToV21(db);
  const tables = ['telemetry_query_outcomes', 'telemetry_poll_state', 'telemetry_request_diagnostics'];
  const definitions = tables.map(table => ({
    table,
    sql: db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(table).sql,
    indexes: db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(table)
  }));
  db.exec('PRAGMA foreign_keys=OFF; PRAGMA legacy_alter_table=ON; BEGIN');
  try {
    for (const { table, sql, indexes } of definitions) {
      assert.ok(sql.includes("'owner-info'"));
      const oldDefinition = sql.replaceAll("'owner-info',", '');
      assert.ok(!oldDefinition.includes("'owner-info'"));
      db.exec(`ALTER TABLE ${table} RENAME TO ${table}_later`);
      db.exec(oldDefinition);
      db.exec(`INSERT INTO ${table} SELECT * FROM ${table}_later; DROP TABLE ${table}_later`);
      for (const index of indexes) db.exec(index.sql);
    }
    db.exec('PRAGMA user_version=20; COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA legacy_alter_table=OFF; PRAGMA foreign_keys=ON');
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
}

for (const version of [20, 23]) {
  test(`v${version} upgrade through v27 preserves saved telemetry, inventory, pending replies and flood state across reopen`, () => {
    const f = fixture();
    const replyId = seed(f);
    f.close();
    const before = f.inspect(db => {
      if (version === 20) downgradeTelemetryToV20(db);
      else db.exec(`${dropPostV23BotSchema} PRAGMA user_version=23`);
      return savedEvidence(db);
    });
    f.open();
    const pending = f.store.getReplyById(replyId);
    assert.equal(pending.status, 'pending');
    assert.deepEqual(pending.deliveryPolicy, { version: 1, transport: 'channel',
      scope: { mode: 'region', region: 'NORTH' }, fallback: { mode: 'none' }, maxAttempts: 1 });
    f.close();
    f.inspect(db => {
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 27);
      assert.deepEqual(savedEvidence(db), before);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      assert.deepEqual(db.prepare('SELECT * FROM bot_command_discoveries').all().map(row => ({ ...row })),
        [{ channel: '#echo', trigger: '!echo', discovered_at: 1000 }]);
      assert.equal(db.prepare('SELECT count(*) AS n FROM companion_channel_sends').get().n, 0);
      assert.match(db.prepare("SELECT sql FROM sqlite_schema WHERE name='telemetry_query_outcomes'").get().sql, /'owner-info'/);
    });
    f.open();
    assert.equal(f.store.getReplyById(replyId).status, 'pending');
    f.close();
    f.inspect(db => assert.deepEqual(savedEvidence(db), before));
  });
}

test('late v27 index failure rolls back that migration, preserves committed v24–v26 work and retries without losing legacy evidence', () => {
  const f = fixture();
  seed(f);
  f.close();
  const before = f.inspect(db => {
    db.exec(`${dropPostV23BotSchema} PRAGMA user_version=23;
      CREATE INDEX idx_companion_channel_sends_error ON nodes(name)`);
    return savedEvidence(db);
  });
  assert.throws(() => f.open(), /idx_companion_channel_sends_error/);
  f.inspect(db => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 26,
      'migrations are atomic individually; earlier successful versions stay committed');
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='companion_channel_sends'").get().n, 0);
    assert.deepEqual(savedEvidence(db), before);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    db.exec('DROP INDEX idx_companion_channel_sends_error');
  });
  f.open();
  f.close();
  f.inspect(db => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 27);
    assert.deepEqual(savedEvidence(db), before);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
});

test('a real competing SQLite write lock rejects run ownership without losing earlier evidence and succeeds after release', () => {
  const f = fixture();
  f.store.recordTelemetryResult(telemetryResult(f.run));
  f.close();
  const before = f.inspect(savedEvidence);
  f.open();
  const contender = new DatabaseSync(f.path);
  try {
    contender.exec('BEGIN IMMEDIATE');
    assert.throws(() => f.start(2000), /locked|already being used/);
    assert.equal(f.store.queryTelemetryObservations({ start: 0, end: 3000 }).total, 1);
  } finally {
    contender.exec('ROLLBACK');
    contender.close();
  }
  f.start(2000);
  const input = telemetryResult(f.run, { observedAt: 2001 });
  assert.equal(f.store.recordTelemetryResult(input).duplicate, false);
  f.close();
  f.inspect(db => {
    assert.equal(db.prepare('SELECT count(*) AS n FROM telemetry_observations').get().n, 2);
    assert.deepEqual(db.prepare('SELECT * FROM nodes ORDER BY public_key_hex').all(), before.nodes);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
});

test('SQLite page-limit exhaustion rejects a telemetry write atomically and recovers after capacity is restored', () => {
  let ownedDb;
  const prepare = DatabaseSync.prototype.prepare;
  // Observe the real connection only to set SQLite's bounded page-capacity
  // limit. Every write/failure below still executes in SQLite, without an I/O
  // stub or consuming the host disk. This is not a deployed full-disk test.
  const capture = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (sql, ...args) {
    ownedDb = this;
    return prepare.call(this, sql, ...args);
  });
  const f = fixture();
  capture.mockRestore();
  f.store.recordTelemetryResult(telemetryResult(f.run));
  const initialPages = ownedDb.prepare('PRAGMA page_count').get().page_count;
  ownedDb.exec(`PRAGMA max_page_count=${initialPages}`);
  let rejectedInput;
  let writeError;
  let before;
  for (let index = 0; index < 200; index += 1) {
    const input = telemetryResult(f.run, { observedAt: 2000 + index });
    before = telemetrySnapshot(ownedDb);
    try {
      f.store.recordTelemetryResult(input);
    } catch (error) {
      writeError = error;
      rejectedInput = input;
      break;
    }
  }
  assert.ok(writeError, 'bounded capacity must exercise a real SQLite write failure');
  assert.match(writeError.message, /database or disk is full/);
  assert.equal(writeError.errcode & 0xff, 13, 'preserve the native SQLITE_FULL cause');
  assert.deepEqual(telemetrySnapshot(ownedDb), before, 'failed write cannot leave a partial outcome, observation or latest pointer');
  assert.deepEqual(ownedDb.prepare('PRAGMA foreign_key_check').all(), []);
  ownedDb.exec(`PRAGMA max_page_count=${initialPages + 100}`);
  assert.equal(f.store.recordTelemetryResult(rejectedInput).duplicate, false);
  f.close();
  f.open();
  assert.equal(f.store.queryTelemetryObservations({ start: 0, end: 3000 }).total,
    before.telemetry_observations.length + 1);
});
