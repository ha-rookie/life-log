-- Ordered migration 0011; Wrangler migration ledger handles reapply. No backfill.
ALTER TABLE life_capital_ledger ADD COLUMN accepted_receipt_digest TEXT CHECK(accepted_receipt_digest IS NULL OR (length(accepted_receipt_digest)=64 AND accepted_receipt_digest NOT GLOB '*[^0-9a-f]*'));
ALTER TABLE life_capital_ledger ADD COLUMN compact_json TEXT CHECK(compact_json IS NULL OR (typeof(compact_json)='text' AND json_valid(compact_json) AND length(CAST(compact_json AS BLOB))<=2048));
-- next-statement
CREATE TRIGGER IF NOT EXISTS life_capital_compact_insert_guard BEFORE INSERT ON life_capital_ledger
WHEN
 (NEW.compact_json IS NULL) <> (NEW.accepted_receipt_digest IS NULL)
 OR (NEW.compact_json IS NOT NULL AND (
 NEW.provenance_json IS NULL
 OR json_extract(NEW.provenance_json,'$.digest') IS NOT NEW.accepted_receipt_digest
 OR json_extract(NEW.compact_json,'$.body.receiptDigest') IS NOT NEW.accepted_receipt_digest
 OR json_extract(NEW.compact_json,'$.body.owner') IS NOT NEW.owner_id
 OR json_extract(NEW.compact_json,'$.body.batchId') IS NOT NEW.batch_id
 OR json_extract(NEW.compact_json,'$.body.source') IS NOT NEW.source
 OR json_extract(NEW.compact_json,'$.body.month') IS NOT NEW.local_month
 OR json_extract(NEW.compact_json,'$.body.revision') IS NOT NEW.revision
 OR json_extract(NEW.compact_json,'$.body.sourceRevision') IS NOT NEW.source_revision
 OR json_extract(NEW.compact_json,'$.body.numericDigest') IS NOT NEW.digest
 OR json_extract(NEW.compact_json,'$.body.metrics') IS NOT NEW.metrics_json))
 OR (NEW.compact_json IS NULL AND EXISTS(SELECT 1 FROM life_capital_ledger l WHERE l.owner_id=NEW.owner_id AND l.source=NEW.source AND l.local_month=NEW.local_month AND l.compact_json IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'COMPACT_BINDING_REQUIRED'); END;
-- next-statement
CREATE TRIGGER IF NOT EXISTS life_capital_compact_immutable BEFORE UPDATE ON life_capital_ledger
WHEN OLD.compact_json IS NOT NULL OR NEW.compact_json IS NOT OLD.compact_json OR NEW.accepted_receipt_digest IS NOT OLD.accepted_receipt_digest
BEGIN SELECT RAISE(ABORT,'COMPACT_IMMUTABLE'); END;
