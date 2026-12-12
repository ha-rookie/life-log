-- Additive private command ledger; business mutation and receipt commit together.
CREATE TABLE IF NOT EXISTS sync_health_approvals (
 owner_id TEXT NOT NULL REFERENCES owners(id),
 command_id TEXT NOT NULL,
 payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64),
 workbook_id TEXT NOT NULL,
 session_ref TEXT NOT NULL CHECK(length(session_ref)=64),
 expires_at INTEGER NOT NULL,
 PRIMARY KEY(owner_id,command_id)
);
CREATE TABLE IF NOT EXISTS sync_command_ledger (
 owner_id TEXT NOT NULL REFERENCES owners(id),
 command_id TEXT NOT NULL,
 payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64),
 record_key TEXT NOT NULL,
 committed_at TEXT NOT NULL,
 accepted INTEGER NOT NULL CHECK(accepted=1),
 PRIMARY KEY(owner_id,command_id)
);

-- Immutable canonical pending commands from the dedicated workbook.
CREATE TABLE IF NOT EXISTS sync_health_inbox (
 owner_id TEXT NOT NULL REFERENCES owners(id),
 command_id TEXT NOT NULL,
 workbook_id TEXT NOT NULL,
 payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64),
 command_json TEXT NOT NULL CHECK(length(CAST(command_json AS BLOB))<=4096 AND json_valid(command_json)),
 requested_at_ms INTEGER NOT NULL,
 first_seen_ms INTEGER NOT NULL,
 blocked INTEGER NOT NULL DEFAULT 0 CHECK(blocked IN (0,1)),
 PRIMARY KEY(owner_id,command_id)
);
CREATE INDEX IF NOT EXISTS idx_health_inbox_pending ON sync_health_inbox(owner_id,workbook_id,blocked,first_seen_ms);
