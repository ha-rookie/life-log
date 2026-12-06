-- Additive LC4 schema candidate. Apply only to isolated local D1 until separately approved.
CREATE TABLE IF NOT EXISTS life_capital_ledger (
 owner_id TEXT NOT NULL REFERENCES owners(id),
 batch_id TEXT NOT NULL CHECK(length(batch_id) BETWEEN 8 AND 80),
 source TEXT NOT NULL CHECK(source IN ('household','amazon','rakuten','travel','dining','uber','kobo','attendance','golf')),
 local_month TEXT NOT NULL CHECK(length(local_month)=7 AND local_month GLOB '20[0-9][0-9]-[0-9][0-9]' AND substr(local_month,6,2) BETWEEN '01' AND '12'),
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
 source_revision INTEGER NOT NULL CHECK(typeof(source_revision)='integer' AND source_revision BETWEEN 1 AND 9007199254740991),
 digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
 metrics_json TEXT NOT NULL CHECK(length(metrics_json)<=2048 AND json_valid(metrics_json)),
 provenance_json TEXT CHECK(provenance_json IS NULL OR (typeof(provenance_json)='text' AND json_valid(provenance_json) AND length(CAST(provenance_json AS BLOB))<=131072)),
 PRIMARY KEY(owner_id,batch_id),
 UNIQUE(owner_id,source,local_month,revision)
);
CREATE INDEX IF NOT EXISTS idx_lc_owner_month ON life_capital_ledger(owner_id,local_month,source,revision DESC);

-- next-statement
CREATE TRIGGER IF NOT EXISTS life_capital_provenance_no_downgrade BEFORE INSERT ON life_capital_ledger
WHEN NEW.provenance_json IS NULL AND (substr(NEW.batch_id,1,4)='lc4_' OR EXISTS (SELECT 1 FROM life_capital_ledger l WHERE l.owner_id=NEW.owner_id AND l.source=NEW.source AND l.local_month=NEW.local_month AND l.provenance_json IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'PROVENANCE_REQUIRED'); END;
