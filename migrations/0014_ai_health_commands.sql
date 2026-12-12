-- Additive private command ledger; business mutation and receipt commit together.
CREATE TABLE IF NOT EXISTS sync_health_approvals (
 owner_id TEXT NOT NULL REFERENCES owners(id),
 command_id TEXT NOT NULL,
 payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64),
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
