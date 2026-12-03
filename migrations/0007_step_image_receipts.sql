-- Additive local synthetic A1-Core only. No remote migration authorized.
CREATE TABLE IF NOT EXISTS step_image_receipts (
  owner_id TEXT NOT NULL REFERENCES owners(id),
  operation_id TEXT NOT NULL,
  contract_version TEXT NOT NULL CHECK(contract_version='step-image-v1'),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64),
  review_digest TEXT NOT NULL CHECK(length(review_digest)=64),
  confirmed_at TEXT NOT NULL,
  expected_rows INTEGER NOT NULL CHECK(expected_rows BETWEEN 1 AND 7),
  inserted INTEGER NOT NULL CHECK(inserted>=0),
  skipped INTEGER NOT NULL CHECK(skipped>=0),
  CHECK(inserted+skipped=expected_rows),
  PRIMARY KEY(owner_id,operation_id)
);
CREATE TABLE IF NOT EXISTS step_image_receipt_rows (
  owner_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  local_day TEXT NOT NULL CHECK(length(local_day)=10),
  steps INTEGER NOT NULL CHECK(typeof(steps)='integer' AND steps BETWEEN 0 AND 300000),
  decision TEXT NOT NULL CHECK(decision IN ('inserted','skipped')),
  reason TEXT NOT NULL CHECK((decision='inserted' AND reason='new_image') OR (decision='skipped' AND reason='same_value')),
  reference_kind TEXT NOT NULL CHECK(reference_kind IN ('activity','lifestyle')),
  reference_id TEXT NOT NULL,
  reference_source TEXT NOT NULL,
  PRIMARY KEY(owner_id,operation_id,local_day),
  FOREIGN KEY(owner_id,operation_id) REFERENCES step_image_receipts(owner_id,operation_id)
);
CREATE TABLE IF NOT EXISTS step_image_asserts (
  owner_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  assertion_id INTEGER NOT NULL,
  passed INTEGER NOT NULL CHECK(passed=1),
  PRIMARY KEY(owner_id,operation_id,assertion_id)
);
