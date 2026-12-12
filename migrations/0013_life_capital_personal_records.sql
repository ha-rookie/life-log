-- Owner-only personal LC1/LC2/LC5 projection. Existing rows and tables unchanged.
CREATE TABLE IF NOT EXISTS life_capital_personal_records (
 owner_id TEXT NOT NULL REFERENCES owners(id),
 kind TEXT NOT NULL CHECK(kind IN ('activity_label','venue_label','activity_day','venue_day','work_month')),
 period TEXT NOT NULL CHECK((kind IN ('activity_label','venue_label') AND period='') OR (kind IN ('activity_day','venue_day') AND length(period)=10) OR (kind='work_month' AND length(period)=7)),
 record_id TEXT NOT NULL CHECK(length(record_id) BETWEEN 1 AND 36),
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>0),
 value_json TEXT NOT NULL CHECK(CASE WHEN json_valid(value_json) THEN json_type(value_json)='object' AND length(CAST(value_json AS BLOB))<=4096 ELSE 0 END),
 updated_at TEXT NOT NULL,
 PRIMARY KEY(owner_id,kind,period,record_id)
);
CREATE TABLE IF NOT EXISTS life_capital_personal_receipts (
 owner_id TEXT NOT NULL REFERENCES owners(id),
 operation_id TEXT NOT NULL CHECK(length(operation_id)=36),
 kind TEXT NOT NULL CHECK(kind IN ('activity_label','venue_label','activity_day','venue_day','work_month')),
 period TEXT NOT NULL,
 record_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>0),
 recorded_at TEXT NOT NULL,
 salt TEXT NOT NULL CHECK(length(salt)=36),
 request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
 PRIMARY KEY(owner_id,operation_id),
 UNIQUE(owner_id,kind,period,record_id,revision)
);
