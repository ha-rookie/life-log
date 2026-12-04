-- Date-only supplemental records. No observed_at and no rewrite of existing drinks.
CREATE TABLE IF NOT EXISTS drink_day_batches (
 owner_id TEXT NOT NULL REFERENCES owners(id), operation_id TEXT NOT NULL, local_day TEXT NOT NULL CHECK(length(local_day)=10),
 revision INTEGER NOT NULL CHECK(revision>0), state TEXT NOT NULL CHECK(state IN ('drank','none','non_alcohol_only')),
 source_id TEXT NOT NULL CHECK(source_id='manual:drink-day'), recorded_at TEXT NOT NULL,
 request_digest TEXT NOT NULL CHECK(length(request_digest)=64), review_digest TEXT NOT NULL CHECK(length(review_digest)=64),
 candidate_json TEXT NOT NULL CHECK(json_valid(candidate_json)), expected_rows INTEGER NOT NULL CHECK(expected_rows BETWEEN 0 AND 10),
 PRIMARY KEY(owner_id,operation_id), UNIQUE(owner_id,local_day,revision),
 CHECK((state='none' AND expected_rows=0) OR (state<>'none' AND expected_rows>0))
);
CREATE TABLE IF NOT EXISTS drink_day_batch_rows (
 owner_id TEXT NOT NULL, operation_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('beer','highball','green_tea_high','lemon_sour','tequila_shot','sake','wine','shochu','other_alcohol','non_alcohol')),
 cups INTEGER CHECK(cups IS NULL OR (typeof(cups)='integer' AND cups BETWEEN 1 AND 50)),
 volume_ml REAL CHECK(volume_ml IS NULL OR (volume_ml>0 AND volume_ml<=3000)),
 abv_pct REAL CHECK(abv_pct IS NULL OR (abv_pct>=0 AND abv_pct<=100)),
 PRIMARY KEY(owner_id,operation_id,kind), FOREIGN KEY(owner_id,operation_id) REFERENCES drink_day_batches(owner_id,operation_id),
 CHECK(kind<>'non_alcohol' OR abv_pct IS NULL OR abv_pct=0)
);
CREATE TABLE IF NOT EXISTS drink_day_asserts (
 owner_id TEXT NOT NULL,operation_id TEXT NOT NULL,n INTEGER NOT NULL,passed INTEGER NOT NULL CHECK(passed=1),
 PRIMARY KEY(owner_id,operation_id,n)
);