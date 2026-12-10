-- Additive local candidate. No existing records are rewritten; no backfill.
CREATE TABLE IF NOT EXISTS drink_day_optional_details (
 owner_id TEXT NOT NULL REFERENCES owners(id),
 local_day TEXT NOT NULL CHECK(length(local_day)=10),
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>0),
 purposes_json TEXT CHECK(purposes_json IS NULL OR CASE WHEN json_valid(purposes_json) THEN json_type(purposes_json)='array' AND json_array_length(purposes_json)<=6 ELSE 0 END),
 plan_json TEXT CHECK(plan_json IS NULL OR CASE WHEN json_valid(plan_json) THEN json_type(plan_json)='object' ELSE 0 END),
 mood_before INTEGER CHECK(mood_before IS NULL OR (typeof(mood_before)='integer' AND mood_before BETWEEN 1 AND 5)),
 mood_after INTEGER CHECK(mood_after IS NULL OR (typeof(mood_after)='integer' AND mood_after BETWEEN 1 AND 5)),
 control_rating INTEGER CHECK(control_rating IS NULL OR (typeof(control_rating)='integer' AND control_rating BETWEEN 1 AND 5)),
 hangover INTEGER CHECK(hangover IS NULL OR (typeof(hangover)='integer' AND hangover BETWEEN 0 AND 3)),
 next_day_impact INTEGER CHECK(next_day_impact IS NULL OR (typeof(next_day_impact)='integer' AND next_day_impact BETWEEN 0 AND 3)),
 memo TEXT CHECK(memo IS NULL OR (typeof(memo)='text' AND length(memo)<=1000 AND length(CAST(memo AS BLOB))<=4000)),
 PRIMARY KEY(owner_id,local_day)
);
CREATE TABLE IF NOT EXISTS drink_day_optional_receipts (
 owner_id TEXT NOT NULL REFERENCES owners(id),
 operation_id TEXT NOT NULL CHECK(length(operation_id)=36),
 local_day TEXT NOT NULL CHECK(length(local_day)=10),
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>0),
 recorded_at TEXT NOT NULL,
 salt TEXT NOT NULL CHECK(length(salt)=36),
 request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
 PRIMARY KEY(owner_id,operation_id),
 UNIQUE(owner_id,local_day,revision)
);
