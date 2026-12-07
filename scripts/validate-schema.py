"""Offline synthetic assertions for SQLite-compatible local D1 migration.
Never uses Wrangler --remote or accesses a Cloudflare account.
"""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
conn = sqlite3.connect(":memory:")
conn.execute("PRAGMA foreign_keys=ON")
conn.executescript((ROOT / "migrations/0001_initial.sql").read_text(encoding="utf-8"))
fixture = (ROOT / "tests/fixtures/synthetic.sql").read_text(encoding="utf-8")
conn.executescript(fixture)
conn.executescript(fixture)  # retry must not double-count rows
assert conn.execute("SELECT count(*) FROM body_measurements").fetchone()[0] == 2, "cross-file fingerprint dedup"
assert conn.execute("SELECT count(*) FROM import_jobs").fetchone()[0] == 1, "file retry dedup"
assert conn.execute("SELECT count(*) FROM lifestyle_days").fetchone()[0] == 3
assert conn.execute("SELECT count(*) FROM activity_daily").fetchone()[0] == 1
assert conn.execute("SELECT count(*) FROM body_measurements WHERE measured_at LIKE '2026-01-02%'").fetchone()[0] == 2, "retain distinct same-day observations"
state = conn.execute("SELECT drinking_presence,drink_cups,steps FROM lifestyle_days WHERE local_day='2026-01-02'").fetchone()
assert state == (1,None,None), f"past drinking presence must not imply cups: {state!r}"
assert conn.execute("SELECT drinking_presence,drink_cups,steps FROM lifestyle_days WHERE local_day='2026-01-03'").fetchone() == (0,0,0)
assert conn.execute("SELECT drinking_presence,drink_cups,steps FROM lifestyle_days WHERE local_day='2026-01-04'").fetchone() == (None,None,None)
assert conn.execute("SELECT steps FROM activity_daily WHERE local_day='2026-01-03'").fetchone() == (0,)

def rejects(sql, params=()):
    try:
        conn.execute(sql, params)
    except sqlite3.IntegrityError:
        return
    raise AssertionError("Expected constraint violation")

rejects("INSERT INTO lifestyle_days(owner_id,local_day,source_id,source_row_key,drinking_presence,drink_cups) VALUES ('owner','2026-01-06','test','bad',1,0)")
rejects("INSERT INTO lifestyle_days(owner_id,local_day,source_id,source_row_key,drinking_presence,drink_cups) VALUES ('owner','2026-01-07','test','bad2',NULL,0)")
rejects("INSERT INTO body_measurements(id,owner_id,measured_at,source_id,source_row_key,source_kind,reliable_fingerprint) VALUES ('dup','owner','2026-01-02T07:00:00+09:00','eclear','line-1','measured','x')")
rejects("INSERT INTO body_measurements(id,owner_id,measured_at,source_id,source_row_key,source_kind,reliable_fingerprint) VALUES ('dup2','owner','2026-01-02T07:00:00+09:00','other','line-99','measured','fingerprint-1')")
rejects("INSERT INTO body_measurements(id,owner_id,measured_at,source_id,source_row_key,source_kind) VALUES ('outside','other','2026-01-01','x','x','measured')")
# Auth migrations remain additive and preserve the preexisting personal records.
conn.executescript((ROOT / "migrations/0002_owner_auth.sql").read_text(encoding="utf-8"))
conn.executescript((ROOT / "migrations/0003_owner_passkey.sql").read_text(encoding="utf-8"))
# Regression: a legacy 1-cup drink must survive the additive migration exactly.
conn.execute("""INSERT INTO drink_entries
  (id,owner_id,observed_at,drink_kind,alcohol,cups,source_id,source_row_key)
  VALUES('old-highball','owner','2026-01-02T19:00:00+09:00','highball',1,1,'manual:drink','legacy')""")
conn.executescript((ROOT / "migrations/0004_drink_details.sql").read_text(encoding="utf-8"))
old_drink=conn.execute("""SELECT drink_kind,cups,volume_ml,abv_pct,drink_variant,size_label
  FROM drink_entries WHERE id='old-highball'""").fetchone()
assert old_drink == ("highball",1,None,None,None,None), old_drink
cols={row[1] for row in conn.execute("PRAGMA table_info(drink_entries)")}
assert {"drink_variant","size_label","volume_ml","abv_pct","cups"} <= cols
assert conn.execute("SELECT count(*) FROM drink_entries").fetchone()[0] == 1
rejects("INSERT INTO drink_entries(id,owner_id,observed_at,drink_kind,alcohol,cups,source_id,source_row_key,drink_variant) VALUES ('bad-beer','owner','2026-01-02T07:00:00+09:00','other_alcohol',1,1,'manual:drink','bad','wine')")
rejects("INSERT INTO drink_entries(id,owner_id,observed_at,drink_kind,alcohol,cups,source_id,source_row_key,size_label) VALUES ('bad-size','owner','2026-01-02T07:00:00+09:00','highball',1,1,'manual:drink','bad-size','impossible')")
assert conn.execute("SELECT count(*) FROM body_measurements").fetchone()[0] == 2
assert conn.execute("SELECT count(*) FROM activity_daily").fetchone()[0] == 1
tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
assert len(tables) == 16, tables
assert {"owner_credentials", "owner_sessions", "owner_passkey_credentials",
        "owner_passkey_challenges", "owner_passkey_sessions"} <= tables
conn.execute("INSERT INTO owner_sessions(token_hash,owner_id,expires_at,created_at) VALUES('passkey','owner',9999999999,0)")
conn.execute("INSERT INTO owner_passkey_sessions(token_hash) VALUES('passkey')")
conn.execute("INSERT INTO owner_sessions(token_hash,owner_id,expires_at,created_at) VALUES('password','owner',9999999999,0)")
conn.execute("DELETE FROM owner_sessions WHERE token_hash NOT IN (SELECT token_hash FROM owner_passkey_sessions)")
assert conn.execute("SELECT token_hash FROM owner_sessions").fetchall() == [('passkey',)]
print("PASS synthetic SQLite schema: 16 tables, Owner passkey auth and session retirement, legacy records preserved")



# Complete v0001–v0006 upgrade baseline, preserve every preexisting row.
for name in ("0005_eclear_enrichment_audit.sql", "0006_csv_target_audit_v3.sql"):
    conn.executescript((ROOT / "migrations" / name).read_text(encoding="utf-8"))

def snapshot_rows(table_names):
    return {table: sorted(map(repr, conn.execute('SELECT * FROM "' + table + '"').fetchall()))
            for table in table_names}

legacy_tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
legacy_schema = conn.execute("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").fetchall()
legacy_data = snapshot_rows(legacy_tables)

# #325: additive A1 receipt constraints (synthetic in-memory only).
conn.executescript((ROOT / "migrations/0007_step_image_receipts.sql").read_text(encoding="utf-8"))
conn.executescript((ROOT / "migrations/0007_step_image_receipts.sql").read_text(encoding="utf-8"))
assert conn.execute("SELECT count(*) FROM activity_daily").fetchone()[0] == 1
rejects("INSERT INTO step_image_asserts VALUES ('owner','test',1,0)")
rejects("INSERT INTO step_image_receipts VALUES ('owner','test','step-image-v1',?,?, '2026-01-01',2,1,0)",("a"*64,"b"*64))
rejects("INSERT INTO step_image_receipt_rows VALUES ('owner','missing','2026-01-01',0,'inserted','new_image','activity','x','screenshot:steps')")
print("PASS #325 additive receipt constraints and unchanged activity rows")

# #370: ordered 0007–0009 upgrade with no preexisting schema/row changes.
for name in ("0008_drink_day_batches.sql", "0009_drink_day_amendments.sql"):
    ddl = (ROOT / "migrations" / name).read_text(encoding="utf-8")
    conn.executescript(ddl)
    conn.executescript(ddl)
assert snapshot_rows(legacy_tables) == legacy_data, "existing rows changed"
assert all(row in conn.execute("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").fetchall() for row in legacy_schema), "existing schema changed"
new_tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")} - legacy_tables
assert new_tables == {"step_image_receipts","step_image_receipt_rows","step_image_asserts","drink_day_batches","drink_day_batch_rows","drink_day_asserts","drink_day_amendments"}, new_tables
assert not any(row[1]=="observed_at" for row in conn.execute("PRAGMA table_info(drink_day_batches)"))
rejects("INSERT INTO drink_day_asserts VALUES ('owner','synthetic',0,0)")
rejects("INSERT INTO drink_day_batch_rows VALUES ('owner','missing','beer',2,NULL,NULL)")
rejects("INSERT INTO drink_day_batch_rows VALUES ('owner','missing','beer',0,NULL,NULL)")
assert conn.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
assert not conn.execute("PRAGMA foreign_key_check").fetchall()
assert all(conn.execute('SELECT count(*) FROM "' + name + '"').fetchone()[0] == 0 for name in new_tables)
print("PASS #370 full synthetic upgrade: 0001–0009, original rows/schema unchanged, seven new tables, integrity/FK checks")

# #397: isolated additive LC4 migration, upgrade/reapply and rollback rehearsal.
lc_ddl = (ROOT / "migrations/0010_life_capital_ledger.sql").read_text(encoding="utf-8")
all_prior = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
prior_rows = snapshot_rows(all_prior)
prior_schema = conn.execute("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").fetchall()
conn.commit()
try:
    conn.executescript("BEGIN;\n" + lc_ddl + "\nINSERT INTO missing_lc_table VALUES (1);")
except sqlite3.OperationalError:
    conn.rollback()
else:
    raise AssertionError("Expected synthetic migration failure")
assert conn.execute("SELECT name FROM sqlite_master WHERE name='life_capital_ledger'").fetchone() is None
conn.executescript(lc_ddl)
conn.executescript(lc_ddl)
assert snapshot_rows(all_prior) == prior_rows
assert all(r in conn.execute("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").fetchall() for r in prior_schema)
legacy = ("owner","legacy001","household","2026-01",1,1,"a"*64,"[]")
insert_lc = "INSERT INTO life_capital_ledger(owner_id,batch_id,source,local_month,revision,source_revision,digest,metrics_json) VALUES (?,?,?,?,?,?,?,?)"
conn.execute(insert_lc, legacy)
rejects(insert_lc, ("missing","legacy002","household","2026-01",1,1,"a"*64,"[]"))
rejects(insert_lc, ("owner","lc4_fake1","household","2026-02",1,1,"a"*64,"[]"))
conn.commit()
import hashlib
def dump_digest(db):
    return hashlib.sha256("\n".join(db.iterdump()).encode()).hexdigest()
restored = sqlite3.connect(":memory:")
conn.backup(restored)
assert dump_digest(restored) == dump_digest(conn)
assert restored.execute("SELECT batch_id,provenance_json FROM life_capital_ledger").fetchall() == [("legacy001",None)]
assert restored.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
assert not restored.execute("PRAGMA foreign_key_check").fetchall()
restored.close()
print("PASS #397 isolated 0010 upgrade/reapply/rollback/backup-restore; legacy rows preserved")

# #402 structural SQLite capacity baseline; NOT authenticated/canonical source evidence.
# Actual valid projections and dense decoding are independently exercised in local D1 tests.
import json
import tempfile
from pathlib import Path

def streamed_digest(db):
    h = hashlib.sha256()
    for line in db.iterdump():
        h.update(line.encode("utf-8"))
        h.update(b"\n")
    return h.hexdigest()

def physical_bytes(db):
    return db.execute("PRAGMA page_count").fetchone()[0] * db.execute("PRAGMA page_size").fetchone()[0]

capacity_results = []
for target in (1024, 16384):
    capacity = sqlite3.connect(":memory:")
    capacity.execute("PRAGMA foreign_keys=ON")
    capacity.executescript((ROOT / "migrations/0001_initial.sql").read_text(encoding="utf-8"))
    capacity.executescript(lc_ddl)
    capacity.execute("INSERT INTO owners(id,created_at) VALUES ('capacity_owner','2026-01-01')")
    capacity.commit()
    base_bytes = physical_bytes(capacity)
    sources = ("household","amazon","rakuten","travel","dining","uber","kobo","attendance","golf")
    payload = json.dumps({"synthetic_structural_size_only":"x"*(target-60)}, separators=(",",":"))
    assert len(payload.encode("utf-8")) <= 131072
    insert = "INSERT INTO life_capital_ledger(owner_id,batch_id,source,local_month,revision,source_revision,digest,metrics_json,provenance_json) VALUES (?,?,?,?,?,?,?,?,?)"
    for revision in range(1,13):
        capacity.executemany(insert, (("capacity_owner",f"capacity_{source}_{m:02d}_{revision:02d}",source,f"2025-{m:02d}",revision,revision,"a"*64,"[]",payload) for m in range(1,13) for source in sources))
        capacity.commit()
        if revision not in (1,4,12):
            continue
        rows, logical = capacity.execute("SELECT COUNT(*),SUM(length(CAST(provenance_json AS BLOB))) FROM life_capital_ledger").fetchone()
        assert rows == 108*revision and logical == rows*len(payload.encode("utf-8"))
        try:
            index_bytes = capacity.execute("SELECT COALESCE(SUM(pgsize),0) FROM dbstat WHERE name IN (SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='life_capital_ledger')").fetchone()[0]
        except sqlite3.OperationalError:
            index_bytes = None
        with tempfile.TemporaryDirectory(prefix="lc4-capacity-") as tmp:
            target_path = Path(tmp) / "isolated.sqlite"
            backup = sqlite3.connect(target_path)
            capacity.backup(backup)
            assert streamed_digest(backup) == streamed_digest(capacity)
            assert backup.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
            assert not backup.execute("PRAGMA foreign_key_check").fetchall()
            backup.close()
            capacity_results.append({"targetEnvelopeBytes":target,"revisions":revision,"rows":rows,"logicalEnvelopeBytes":logical,"pageSize":capacity.execute("PRAGMA page_size").fetchone()[0],"pageCount":capacity.execute("PRAGMA page_count").fetchone()[0],"databaseBytes":physical_bytes(capacity),"growthBytes":physical_bytes(capacity)-base_bytes,"indexBytes":index_bytes,"backupFileBytes":target_path.stat().st_size,"restoreDigestMatched":True})
    capacity.close()
print("LC4_SQLITE_CAPACITY_PROFILE " + json.dumps({"workload":"synthetic structural size only; not canonical evidence or production D1", "results":capacity_results},separators=(",",":")))

# #404 ordered 0011 migration preserves precompact rows and rejects partial binding.
compact_ddl = (ROOT / "migrations/0011_life_capital_accepted_compact.sql").read_text(encoding="utf-8")
old_lc_columns = "owner_id,batch_id,source,local_month,revision,source_revision,digest,metrics_json,provenance_json"
old_lc = conn.execute("SELECT " + old_lc_columns + " FROM life_capital_ledger").fetchall()
conn.commit()
conn.executescript(compact_ddl)
assert conn.execute("SELECT " + old_lc_columns + " FROM life_capital_ledger").fetchall() == old_lc
assert conn.execute("SELECT accepted_receipt_digest,compact_json FROM life_capital_ledger").fetchall() == [(None,None)]
# No partial metadata or in-place promotion of a precompact row.
rejects("UPDATE life_capital_ledger SET accepted_receipt_digest=? WHERE batch_id='legacy001'",("a"*64,))
rejects("INSERT INTO life_capital_ledger(owner_id,batch_id,source,local_month,revision,source_revision,digest,metrics_json,accepted_receipt_digest) VALUES (?,?,?,?,?,?,?,?,?)",("owner","compact001","golf","2026-01",1,1,"a"*64,"[]","a"*64))
assert conn.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
assert not conn.execute("PRAGMA foreign_key_check").fetchall()
print("PASS #404 ordered 0011 preserves prior rows; partial binding and implicit promotion rejected")

# #438 additive local optional details; preserve all prior rows and schema.
prior_tables_438 = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
prior_rows_438 = snapshot_rows(prior_tables_438)
prior_schema_438 = conn.execute("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").fetchall()
ddl_438 = (ROOT / "migrations/0012_drink_day_optional_details.sql").read_text(encoding="utf-8")
conn.executescript(ddl_438)
conn.executescript(ddl_438)
assert snapshot_rows(prior_tables_438) == prior_rows_438
assert all(row in conn.execute("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").fetchall() for row in prior_schema_438)
rejects("INSERT INTO drink_day_optional_details(owner_id,local_day,revision,hangover) VALUES('owner','2026-01-01',1,4)")
rejects("INSERT INTO drink_day_optional_details(owner_id,local_day,revision,mood_before) VALUES('owner','2026-01-01',1,0)")
rejects("INSERT INTO drink_day_optional_receipts VALUES('owner',?,'2026-01-01',0,'synthetic',?,?)", ("a"*36,"b"*36,"c"*64))
assert conn.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
assert not conn.execute("PRAGMA foreign_key_check").fetchall()
print("PASS #438 additive local optional details and compact receipt constraints")
