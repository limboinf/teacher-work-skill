"""迁移只在临时合成库执行；不读取开发/生产工作台或真实图片。"""
from contextlib import closing
import fcntl
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from deploy import migrate_local_data as migration
from deploy.migrate_local_data import MigrationError, Source, main, migrate


LEGACY_SCHEMA = """
CREATE TABLE batches(id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, mode TEXT NOT NULL);
CREATE TABLE pages(id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES batches(id), position INTEGER NOT NULL,
 name TEXT NOT NULL, image_path TEXT, width INTEGER NOT NULL DEFAULT 0, height INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL, job_id TEXT, error TEXT, result TEXT, reviewed INTEGER NOT NULL DEFAULT 0,
 UNIQUE(batch_id,position));
CREATE TABLE batch_queue(batch_id TEXT PRIMARY KEY REFERENCES batches(id),enqueued_at TEXT NOT NULL);
CREATE TABLE service_state(key TEXT PRIMARY KEY,value TEXT NOT NULL);
"""
AUTH_SCHEMA = """
CREATE TABLE auth_schema_versions(version INTEGER PRIMARY KEY,applied_at REAL NOT NULL);
INSERT INTO auth_schema_versions VALUES(1,1);
CREATE TABLE auth_schools(id TEXT PRIMARY KEY,name TEXT NOT NULL,status TEXT NOT NULL,created_at REAL NOT NULL);
CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE COLLATE NOCASE,display_name TEXT NOT NULL,
 password_hash TEXT NOT NULL,platform_admin INTEGER NOT NULL,status TEXT NOT NULL,must_change_password INTEGER NOT NULL,
 created_at REAL NOT NULL);
CREATE TABLE auth_memberships(user_id TEXT PRIMARY KEY REFERENCES auth_users(id),
 school_id TEXT NOT NULL REFERENCES auth_schools(id),role TEXT NOT NULL,status TEXT NOT NULL);
CREATE TABLE auth_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES auth_users(id),
 created_at REAL NOT NULL,expires_at REAL NOT NULL,revoked_at REAL);
"""


class MigrationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.target = self.workbench("target")
        self.old = self.workbench("old")
        self.new = self.workbench("new", auth=True)
        self.add_batch(self.target, "online")
        self.add_identity(self.new)

    def workbench(self, name, *, auth=False, batches=True):
        root = self.base / name
        root.mkdir()
        path = root / "batches.sqlite3"
        with sqlite3.connect(path) as db:
            if batches:
                db.executescript(LEGACY_SCHEMA)
                if auth:
                    for column in migration.BATCH_OWNER:
                        db.execute(f"ALTER TABLE batches ADD COLUMN {column} TEXT")
                    for column in migration.PROGRESS:
                        kind = "INTEGER" if column == "question_count" else "TEXT"
                        db.execute(f"ALTER TABLE pages ADD COLUMN {column} {kind}")
            if auth:
                db.executescript(AUTH_SCHEMA)
        return Source(path, root)

    def add_identity(self, source, *, user="teacher", school="school", username="teacher@example.invalid", school_name="Synthetic School"):
        with sqlite3.connect(source.db_path) as db:
            db.execute("INSERT INTO auth_schools VALUES(?,?,'active',1)", (school, school_name))
            db.execute("INSERT INTO auth_users VALUES(?,?,'Synthetic Teacher','synthetic-hash',0,'active',1,1)", (user, username))
            db.execute("INSERT INTO auth_memberships VALUES(?,?,'teacher','active')", (user, school))
            db.execute("INSERT INTO auth_sessions VALUES(?, ?,1,2,NULL)", ("synthetic-token-" + user, user))

    def add_batch(self, source, identifier, *, owned=False, original=None, image=True):
        page = "page_" + identifier
        image_path = None
        if image:
            relative = Path("batches") / identifier / (page + ".png")
            actual = source.root / relative
            actual.parent.mkdir(parents=True)
            actual.write_bytes(b"synthetic-image-" + identifier.encode())
            image_path = str((Path(original) if original else source.root) / relative)
        with sqlite3.connect(source.db_path) as db:
            db.execute("INSERT INTO batches(id,title,created_at,mode) VALUES(?,'Synthetic Batch','2026-01-01','standard')", (identifier,))
            if owned:
                db.execute("UPDATE batches SET school_id='school',owner_user_id='teacher' WHERE id=?", (identifier,))
            db.execute("INSERT INTO pages(id,batch_id,position,name,image_path,status,result) VALUES(?,?,0,'synthetic.png',?,'done','{}')",
                       (page, identifier, image_path))
            db.execute("INSERT INTO batch_queue VALUES(?,'synthetic-time')", (identifier,))
        return page

    def rows(self, source, sql):
        with sqlite3.connect(source.db_path) as db:
            return db.execute(sql).fetchall()

    def run_migration(self, sources=None, *, apply=False):
        return migrate(self.target.db_path, self.target.root, sources or [self.old, self.new], apply=apply)

    def test_dry_run_legacy_eight_plus_multitenant_preserves_all_files(self):
        for index in range(8):
            self.add_batch(self.old, "old_" + str(index), original="/original/mac/workbench")
        self.add_batch(self.new, "new_owned", owned=True)
        source = Source(self.old.db_path, self.old.root, Path("/original/mac/workbench"))
        before = {p: p.read_bytes() for p in self.base.rglob("*") if p.is_file()}
        summary = self.run_migration([source, self.new])
        self.assertEqual(summary.counts, {"auth_schools": 1, "auth_users": 1, "auth_memberships": 1, "batches": 9, "pages": 9, "images": 9})
        self.assertFalse(summary.applied)
        self.assertIsNone(summary.backup)
        after = {p: p.read_bytes() for p in self.base.rglob("*") if p.is_file()}
        self.assertEqual(before, after)

    def test_apply_rewrites_old_absolute_paths_and_keeps_existing_data(self):
        self.add_batch(self.old, "historical", original="/old/macos/root")
        self.add_batch(self.new, "owned", owned=True)
        source = Source(self.old.db_path, self.old.root, Path("/old/macos/root"))
        online_before = self.rows(self.target, "SELECT * FROM pages")
        sources_before = [s.db_path.read_bytes() for s in (self.old, self.new)]
        summary = self.run_migration([source, self.new], apply=True)
        self.assertTrue(summary.applied)
        self.assertEqual(self.rows(self.target, "SELECT school_id,owner_user_id FROM batches WHERE id='historical'"), [(None, None)])
        self.assertEqual(self.rows(self.target, "SELECT school_id,owner_user_id FROM batches WHERE id='owned'"), [("school", "teacher")])
        self.assertEqual(self.rows(self.target, "SELECT * FROM pages WHERE batch_id='online'")[0][:len(online_before[0])], online_before[0])
        for identifier in ("historical", "owned"):
            actual = self.rows(self.target, f"SELECT image_path FROM pages WHERE batch_id='{identifier}'")[0][0]
            expected = self.target.root / "batches" / identifier / f"page_{identifier}.png"
            self.assertEqual(actual, str(expected))
            self.assertEqual(expected.read_bytes(), b"synthetic-image-" + identifier.encode())
        self.assertEqual(self.rows(self.target, "SELECT password_hash FROM auth_users"), [("synthetic-hash",)])
        self.assertEqual(self.rows(self.target, "SELECT COUNT(*) FROM auth_sessions"), [(0,)])
        self.assertEqual(self.rows(self.target, "SELECT batch_id FROM batch_queue"), [("online",)])
        self.assertEqual(sources_before, [s.db_path.read_bytes() for s in (self.old, self.new)])
        with sqlite3.connect(summary.backup) as backup:
            self.assertEqual(backup.execute("SELECT id FROM batches").fetchall(), [("online",)])
            self.assertFalse(backup.execute("SELECT 1 FROM sqlite_master WHERE name='auth_users'").fetchone())
        self.assertEqual(Path(summary.backup).stat().st_mode & 0o777, 0o600)

    def test_any_existing_id_conflict_rolls_back_schema_and_all_new_records(self):
        self.add_batch(self.old, "first")
        self.add_batch(self.new, "online")
        with self.assertRaisesRegex(MigrationError, "主键冲突"):
            self.run_migration(apply=True)
        self.assertEqual(self.rows(self.target, "SELECT id FROM batches"), [("online",)])
        self.assertFalse(self.rows(self.target, "SELECT name FROM sqlite_master WHERE name='auth_users'"))
        self.assertFalse((self.target.root / "batches/first").exists())

    def test_repeated_apply_refuses_even_identical_rows(self):
        self.add_batch(self.old, "historical")
        self.run_migration(apply=True)
        with self.assertRaisesRegex(MigrationError, "主键冲突"):
            self.run_migration(apply=True)
        self.assertEqual(self.rows(self.target, "SELECT COUNT(*) FROM batches"), [(2,)])

    def test_case_insensitive_account_conflict(self):
        other = self.workbench("other", auth=True)
        self.add_identity(other, user="another", school="another_school", username="TEACHER@example.invalid", school_name="Other School")
        with self.assertRaisesRegex(MigrationError, "邮箱冲突"):
            self.run_migration([self.new, other], apply=True)
        self.assertFalse(self.rows(self.target, "SELECT name FROM sqlite_master WHERE name='auth_users'"))

    def test_school_name_conflict_is_not_implicitly_merged(self):
        other = self.workbench("other", auth=True)
        self.add_identity(other, user="another", school="another_school", username="another@example.invalid", school_name=" synthetic SCHOOL ")
        with self.assertRaisesRegex(MigrationError, "学校名称冲突"):
            self.run_migration([self.new, other], apply=True)

    def test_existing_auth_and_sessions_are_preserved(self):
        with sqlite3.connect(self.target.db_path) as db:
            db.executescript(AUTH_SCHEMA)
        self.add_identity(self.target, user="existing", school="existing_school", username="existing@example.invalid", school_name="Existing School")
        self.run_migration(apply=True)
        self.assertEqual(self.rows(self.target, "SELECT COUNT(*) FROM auth_users"), [(2,)])
        self.assertEqual(self.rows(self.target, "SELECT token_hash FROM auth_sessions"), [("synthetic-token-existing",)])

    def test_auth_only_source_is_supported(self):
        auth_only = self.workbench("auth_only", auth=True, batches=False)
        self.add_identity(auth_only, user="only", school="only_school", username="only@example.invalid", school_name="Only School")
        summary = self.run_migration([auth_only], apply=True)
        self.assertEqual(summary.counts["batches"], 0)
        self.assertEqual(summary.counts["auth_users"], 1)

    def test_partial_or_unknown_schema_is_rejected(self):
        with sqlite3.connect(self.old.db_path) as db:
            db.execute("ALTER TABLE batches ADD COLUMN unsupported TEXT")
        with self.assertRaisesRegex(MigrationError, "schema 不受支持"):
            self.run_migration()

    def test_unsupported_auth_schema_version_rejected(self):
        with sqlite3.connect(self.new.db_path) as db:
            db.execute("UPDATE auth_schema_versions SET version=2")
        with self.assertRaisesRegex(MigrationError, "schema 版本不受支持"):
            self.run_migration()

    def test_partial_owner_schema_rejected(self):
        with sqlite3.connect(self.old.db_path) as db:
            db.execute("ALTER TABLE batches ADD COLUMN school_id TEXT")
        with self.assertRaisesRegex(MigrationError, "归属 schema 不完整"):
            self.run_migration()

    def test_incomplete_or_cross_school_ownership_rejected(self):
        self.add_batch(self.new, "owned", owned=True)
        with sqlite3.connect(self.new.db_path) as db:
            db.execute("UPDATE batches SET school_id='different'")
        with self.assertRaisesRegex(MigrationError, "源批次学校与源账号归属不一致"):
            self.run_migration()

    def test_source_orphan_cannot_bind_to_target_batch(self):
        with sqlite3.connect(self.old.db_path) as db:
            db.execute("INSERT INTO pages(id,batch_id,position,name,status) VALUES('orphan','online',1,'synthetic','done')")
        with self.assertRaisesRegex(MigrationError, "不存在的源批次"):
            self.run_migration(apply=True)
        self.assertEqual(self.rows(self.target, "SELECT COUNT(*) FROM pages"), [(1,)])

    def test_missing_image_is_rejected(self):
        self.add_batch(self.old, "missing")
        (self.old.root / "batches/missing/page_missing.png").unlink()
        with self.assertRaisesRegex(MigrationError, "源图片缺失"):
            self.run_migration()

    def test_parent_traversal_and_wrong_original_root_rejected(self):
        self.add_batch(self.old, "unsafe")
        for raw in ("../outside.png", "/unrelated/path.png"):
            with self.subTest(path=raw):
                with sqlite3.connect(self.old.db_path) as db:
                    db.execute("UPDATE pages SET image_path=?", (raw,))
                with self.assertRaises(MigrationError):
                    self.run_migration()

    def test_source_symlink_escape_and_target_symlink_rejected(self):
        self.add_batch(self.old, "link")
        image = self.old.root / "batches/link/page_link.png"
        image.unlink()
        outside = self.base / "outside.png"
        outside.write_bytes(b"synthetic")
        image.symlink_to(outside)
        with self.assertRaisesRegex(MigrationError, "越过源根目录"):
            self.run_migration()
        image.unlink()
        image.write_bytes(b"synthetic")
        (self.target.root / "batches/link").symlink_to(self.old.root)
        with self.assertRaisesRegex(MigrationError, "符号链接"):
            self.run_migration(apply=True)

    def test_existing_destination_image_is_never_overwritten(self):
        self.add_batch(self.old, "collision")
        destination = self.target.root / "batches/collision/page_collision.png"
        destination.parent.mkdir(parents=True)
        destination.write_bytes(b"keep-existing")
        with self.assertRaisesRegex(MigrationError, "目标图片路径已存在"):
            self.run_migration(apply=True)
        self.assertEqual(destination.read_bytes(), b"keep-existing")
        self.assertEqual(self.rows(self.target, "SELECT id FROM batches"), [("online",)])

    def test_copy_failure_rolls_back_database_and_keeps_only_unreferenced_new_file(self):
        self.add_batch(self.old, "one")
        self.add_batch(self.old, "two")
        real_copy = migration._copy_image
        copies = 0

        def failing_copy(*args):
            nonlocal copies
            copies += 1
            if copies == 2:
                raise OSError("synthetic disk failure")
            real_copy(*args)

        with patch.object(migration, "_copy_image", side_effect=failing_copy):
            with self.assertRaises(MigrationError):
                self.run_migration(apply=True)
        self.assertEqual(self.rows(self.target, "SELECT id FROM batches"), [("online",)])
        self.assertEqual(self.rows(self.target, "SELECT batch_id FROM pages"), [("online",)])
        self.assertFalse(self.rows(self.target, "SELECT name FROM sqlite_master WHERE name='auth_users'"))
        self.assertEqual(len(list((self.target.root / "batches").rglob("*.png"))), 2)

    def test_worker_lock_prevents_apply(self):
        with (self.target.root / ".worker.lock").open("w") as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaisesRegex(MigrationError, "worker 正在运行"):
                self.run_migration(apply=True)

    def test_wal_target_backup_contains_committed_pre_migration_data(self):
        self.add_batch(self.old, "wal_import")
        with closing(sqlite3.connect(self.target.db_path)) as live:
            live.execute("PRAGMA journal_mode=WAL")
            live.execute("INSERT INTO service_state VALUES('synthetic-key','synthetic-value')")
            live.commit()
            summary = self.run_migration(apply=True)
        with sqlite3.connect(summary.backup) as backup:
            self.assertEqual(backup.execute("SELECT value FROM service_state").fetchall(), [("synthetic-value",)])
            self.assertEqual(backup.execute("SELECT id FROM batches").fetchall(), [("online",)])

    def test_same_source_target_or_nested_roots_rejected(self):
        with self.assertRaises(MigrationError):
            self.run_migration([self.target])
        with self.assertRaises(MigrationError):
            self.run_migration([self.old, self.old])
        with self.assertRaises(MigrationError):
            self.run_migration([Source(self.old.db_path, self.base)])

    def test_new_images_directories_and_worker_lock_inherit_target_owner(self):
        self.add_batch(self.old, "ownership")
        root_stat = self.target.root.stat()
        owner = (root_stat.st_uid, root_stat.st_gid)
        existing_stat = (self.target.root / "batches/online").stat()
        with patch.object(migration.os, "chown", wraps=migration.os.chown) as chown, \
             patch.object(migration.os, "fchown", wraps=migration.os.fchown) as fchown:
            summary = self.run_migration(apply=True)
        chown.assert_any_call(self.target.root / "batches/ownership", *owner, follow_symlinks=False)
        self.assertEqual(fchown.call_count, 2)  # new worker lock and new image
        for call in fchown.call_args_list:
            self.assertEqual(call.args[1:], owner)
        for path in (self.target.root / "batches/ownership", self.target.root / "batches/ownership/page_ownership.png",
                     self.target.root / ".worker.lock"):
            self.assertEqual((path.stat().st_uid, path.stat().st_gid), owner)
        self.assertEqual((self.target.root / "batches/online").stat().st_mode, existing_stat.st_mode)
        # Backups retain the migration operator's restrictive permissions.
        self.assertEqual(Path(summary.backup).parent.stat().st_mode & 0o777, 0o700)
        self.assertEqual(Path(summary.backup).stat().st_mode & 0o777, 0o600)

    def test_auxiliary_auth_tables_without_identity_schema_are_rejected(self):
        with sqlite3.connect(self.old.db_path) as db:
            db.execute("CREATE TABLE auth_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT)")
        with self.assertRaisesRegex(MigrationError, "账号 schema 不完整"):
            self.run_migration(apply=True)

    def test_cli_outputs_only_aggregate_counts_and_errors(self):
        with patch("sys.stdout", new_callable=io.StringIO) as output:
            code = main(["--target-db", str(self.target.db_path), "--target-root", str(self.target.root),
                         "--source", str(self.new.db_path), str(self.new.root), "-"])
            result = output.getvalue()
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(result)["mode"], "dry-run")
        for sensitive in ("synthetic-hash", "synthetic-token", "teacher@example", "Synthetic Teacher"):
            self.assertNotIn(sensitive, result)
        self.add_batch(self.old, "online")
        with patch("sys.stderr", new_callable=io.StringIO) as error:
            code = main(["--target-db", str(self.target.db_path), "--target-root", str(self.target.root),
                         "--source", str(self.old.db_path), str(self.old.root), "-", "--apply"])
        self.assertEqual(code, 1)
        self.assertIn("主键冲突", error.getvalue())
        self.assertNotIn("synthetic-hash", error.getvalue())


if __name__ == "__main__":
    unittest.main()
