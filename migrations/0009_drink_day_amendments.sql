-- Immutable amendment events and durable receipts; original batches remain unchanged.
CREATE TABLE IF NOT EXISTS drink_day_amendments (
 owner_id TEXT NOT NULL, operation_id TEXT NOT NULL, target_id TEXT NOT NULL, local_day TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0), action TEXT NOT NULL CHECK(action IN ('replace','retract','coverage')),
 reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 240),
 request_json TEXT NOT NULL CHECK(json_valid(request_json)), request_digest TEXT NOT NULL CHECK(length(request_digest)=64),
 before_json TEXT NOT NULL CHECK(json_valid(before_json)), after_json TEXT NOT NULL CHECK(json_valid(after_json)),
 source_digest TEXT NOT NULL CHECK(length(source_digest)=64), recorded_at TEXT NOT NULL,
 receipt_digest TEXT NOT NULL CHECK(length(receipt_digest)=64),
 PRIMARY KEY(owner_id,operation_id), UNIQUE(owner_id,target_id,revision),
 FOREIGN KEY(owner_id,target_id) REFERENCES drink_day_batches(owner_id,operation_id)
);
CREATE INDEX IF NOT EXISTS drink_day_amend_day ON drink_day_amendments(owner_id,local_day,target_id,revision);