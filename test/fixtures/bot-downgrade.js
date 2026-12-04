// Only for synthetic legacy databases. Remove later children before rebuilding
// bot_replies or rewinding user_version; never run against operator data.
export const dropPostV23BotSchema = `DROP TABLE IF EXISTS companion_channel_sends;
  DROP TABLE IF EXISTS bot_hint_cooldowns; DROP TABLE IF EXISTS qcc_tomb_players;
  DROP TABLE IF EXISTS bot_command_list_cooldowns; DROP TABLE IF EXISTS bot_command_discoveries;
  DROP TABLE IF EXISTS direct_welcome_contacts;`;

export function downgradeReplyLifecycleToV21(db) {
  db.exec(`
    ${dropPostV23BotSchema}
    DROP INDEX idx_bot_replies_status_enqueued;
    DROP INDEX idx_bot_replies_status_resolved;
    DROP INDEX idx_bot_replies_bot_status_resolved;
    DROP INDEX idx_bot_replies_accepted;
    ALTER TABLE bot_replies RENAME TO bot_replies_v22;
    CREATE TABLE bot_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,bot_name TEXT NOT NULL,channel TEXT,trigger TEXT NOT NULL,sender TEXT,
      hop_count INTEGER,path TEXT,hash TEXT,handler_state_json TEXT NOT NULL CHECK(json_valid(handler_state_json)),
      enqueued_at INTEGER,expires_at INTEGER,status TEXT NOT NULL CHECK(status IN ('pending','sent','failed','expired','cancelled')),
      resolved_at INTEGER,queued_ms INTEGER,sender_identifier TEXT,sender_identifier_kind TEXT,sender_identifier_source TEXT,
      region_scope TEXT CHECK(region_scope IS NULL OR length(region_scope) BETWEEN 1 AND 31)
    );
    INSERT INTO bot_replies SELECT id,bot_name,channel,trigger,sender,hop_count,path,hash,handler_state_json,enqueued_at,
      expires_at,status,resolved_at,queued_ms,sender_identifier,sender_identifier_kind,sender_identifier_source,region_scope
      FROM bot_replies_v22;
    DROP TABLE bot_replies_v22;
    CREATE INDEX idx_bot_replies_status_enqueued ON bot_replies(status,enqueued_at);
    CREATE INDEX idx_bot_replies_status_resolved ON bot_replies(status,resolved_at);
    CREATE INDEX idx_bot_replies_bot_status_resolved ON bot_replies(bot_name,status,resolved_at);
    CREATE INDEX idx_bot_replies_accepted ON bot_replies(enqueued_at,bot_name) WHERE enqueued_at IS NOT NULL;
    PRAGMA user_version=21;
  `);
}

