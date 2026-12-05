-- Synthetic-only extension. Split on -- next-statement in the test, not semicolons in trigger body.
ALTER TABLE life_capital_ledger ADD COLUMN provenance_json TEXT CHECK(provenance_json IS NULL OR (typeof(provenance_json)='text' AND length(CAST(provenance_json AS BLOB))<=131072));
-- next-statement
CREATE TRIGGER life_capital_provenance_no_downgrade BEFORE INSERT ON life_capital_ledger
WHEN NEW.provenance_json IS NULL AND (substr(NEW.batch_id,1,4)='lc4_' OR EXISTS (SELECT 1 FROM life_capital_ledger l WHERE l.owner_id=NEW.owner_id AND l.source=NEW.source AND l.local_month=NEW.local_month AND l.provenance_json IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'PROVENANCE_REQUIRED'); END;
