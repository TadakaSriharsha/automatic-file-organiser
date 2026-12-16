import unittest
import csv
import zipfile
import tempfile
from io import BytesIO, StringIO
from pathlib import Path
from urllib.parse import urlparse
from unittest.mock import patch

from PIL import Image

import templates.app as app_module
from templates.app import DOWNLOAD_FOLDER, app, download_organized_files


class OrganizerTests(unittest.TestCase):
    def setUp(self):
        app_module.AUTH_RATE_LIMITS.clear()
        self.metadata_directory = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        root = Path(self.metadata_directory.name)
        app_module.DOWNLOAD_FOLDER = root / "downloads"
        app_module.UPLOAD_FOLDER = root / "uploads"
        app_module.ORGANIZED_FOLDER = root / "organized"
        app_module.HISTORY_FILE = root / "activity_history.json"
        app_module.METADATA_FILE = Path(self.metadata_directory.name) / "library_metadata.json"
        app_module.DATA_DIR = root / "data"
        app_module.DATABASE_FILE = app_module.DATA_DIR / "fileflow.sqlite3"
        app_module.DATA_DIR.mkdir(parents=True, exist_ok=True)
        app_module.init_database()
        app_module.DOWNLOAD_FOLDER.mkdir(parents=True, exist_ok=True)
        app_module.UPLOAD_FOLDER.mkdir(parents=True, exist_ok=True)
        app_module.ORGANIZED_FOLDER.mkdir(parents=True, exist_ok=True)
        self.client = app.test_client()
        signup = self.client.post("/api/auth/signup", json={
            "full_name": "Test User",
            "email": "test@example.com",
            "password": "SecurePass123",
            "confirm_password": "SecurePass123",
            "terms": True
        })
        self.assertEqual(signup.status_code, 200)
        self.client.environ_base["HTTP_X_CSRF_TOKEN"] = signup.json["csrf_token"]

    def tearDown(self):
        self.metadata_directory.cleanup()

    def organize(self, files, skip_duplicates=False, duplicate_action=None):
        data = {"files": [(BytesIO(content), filename) for filename, content in files]}
        if skip_duplicates:
            data["skip_duplicates"] = "true"
        if duplicate_action:
            data["duplicate_action"] = duplicate_action
        return self.client.post("/organize", data=data, content_type="multipart/form-data")

    def zip_contents(self, response):
        token = response.json["download_url"].rsplit("/", 1)[-1]
        archive_path = app_module.DOWNLOAD_FOLDER / f"{token}.zip"
        self.assertTrue(archive_path.is_file())
        with zipfile.ZipFile(BytesIO(archive_path.read_bytes())) as archive:
            contents = {name: archive.read(name) for name in archive.namelist()}
        with app.test_request_context(response.json["download_url"]):
            download = download_organized_files(token)
            self.assertEqual(download.status_code, 200)
            download.close()
        self.assertFalse(archive_path.exists())
        return contents

    def test_organize_returns_downloadable_zip_with_sizes_and_extended_types(self):
        response = self.organize([
            ("photo.svg", b"vector"),
            ("report.odt", b"document"),
            ("video.webm", b"video"),
            ("backup.tar", b"archive")
        ])

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["total"], 4)
        self.assertEqual(response.json["included"], 4)
        self.assertEqual(response.json["duplicates"], 0)
        self.assertEqual(response.json["files"][0]["size"], 6)
        self.assertEqual(self.zip_contents(response), {
            "Images/photo.svg": b"vector",
            "Documents/report.odt": b"document",
            "Videos/video.webm": b"video",
            "Archives/backup.tar": b"archive"
        })

    def test_workspace_archive_includes_all_organized_files(self):
        organized = self.organize([
            ("bundle-a.txt", b"alpha"),
            ("bundle-b.png", b"beta")
        ])
        self.assertEqual(organized.status_code, 200)

        archive_response = self.client.get("/api/files/archive")
        self.assertEqual(archive_response.status_code, 200)
        with zipfile.ZipFile(BytesIO(archive_response.data)) as archive:
            self.assertEqual(
                {name: archive.read(name) for name in archive.namelist()},
                {
                    "Documents/bundle-a.txt": b"alpha",
                    "Images/bundle-b.png": b"beta"
                }
            )
        archive_response.close()

    def test_exact_duplicates_are_reported_and_optionally_excluded(self):
        files = [
            ("notes.txt", b"same bytes"),
            ("copy.txt", b"same bytes"),
            ("different.txt", b"other bytes")
        ]
        response = self.organize(files, skip_duplicates=True)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["total"], 3)
        self.assertEqual(response.json["included"], 2)
        self.assertEqual(response.json["duplicates"], 1)
        self.assertTrue(response.json["files"][1]["duplicate"])
        self.assertEqual(self.zip_contents(response), {
            "Documents/notes.txt": b"same bytes",
            "Documents/different.txt": b"other bytes"
        })

    def test_duplicate_files_remain_in_zip_when_skip_is_disabled(self):
        response = self.organize([
            ("notes.txt", b"same bytes"),
            ("copy.txt", b"same bytes")
        ])

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["duplicates"], 1)
        self.assertEqual(self.zip_contents(response), {
            "Documents/notes.txt": b"same bytes",
            "Documents/copy.txt": b"same bytes"
        })

    def test_duplicate_review_moves_only_selected_extra_copy_to_recoverable_trash(self):
        response = self.organize([
            ("notes.txt", b"identical"),
            ("copy.txt", b"identical")
        ])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get("/api/stats").json["duplicate_files"], 1)
        dashboard = self.client.get("/dashboard")
        self.assertEqual(dashboard.status_code, 200)
        self.assertIn(b"Duplicate files", dashboard.data)
        self.assertIn(b"<strong>1</strong>", dashboard.data)

        page = self.client.get("/duplicates")
        self.assertEqual(page.status_code, 200)
        self.assertIn(b"Duplicate review", page.data)
        self.assertIn(b"extra copy</span>", page.data)

        rejected = self.client.post("/duplicates", data={
            "paths": "Documents/notes.txt"
        })
        self.assertEqual(rejected.status_code, 400)
        self.assertEqual(len(self.client.get("/api/files").json["files"]), 2)

        moved = self.client.post("/duplicates", data={
            "paths": "Documents/notes.txt",
            "confirm": "on"
        })
        self.assertEqual(moved.status_code, 200)
        self.assertIn(b"Moved 1 duplicate copy to recoverable Trash.", moved.data)
        self.assertEqual(
            self.client.get("/api/stats").json["duplicate_files"],
            0
        )
        trash = self.client.get("/api/trash").json["files"]
        self.assertEqual(len(trash), 1)
        self.assertEqual(trash[0]["original_path"], "Documents/notes.txt")

        restored = self.client.post(f"/api/trash/{trash[0]['id']}")
        self.assertEqual(restored.status_code, 200)
        self.assertEqual(len(self.client.get("/api/files").json["files"]), 2)

    def test_inventory_csv_is_authenticated_and_escapes_spreadsheet_formulas(self):
        self.assertEqual(self.organize([("-formula.txt", b"data")]).status_code, 200)

        response = self.client.get("/api/files/export.csv")
        self.assertEqual(response.status_code, 200)
        self.assertIn("text/csv", response.mimetype)
        rows = list(csv.reader(StringIO(response.get_data(as_text=True))))
        self.assertEqual(rows[0], [
            "filename", "category", "extension", "size_bytes", "modified_utc", "location"
        ])
        self.assertEqual(rows[1][0], "'-formula.txt")
        self.assertEqual(rows[1][1:4], ["Documents", ".txt", "4"])

        self.client.post("/api/auth/logout", json={})
        self.assertEqual(self.client.get("/api/files/export.csv").status_code, 401)

    def test_existing_workspace_duplicates_can_be_skipped(self):
        first = self.organize([("original.txt", b"same content")])
        self.assertEqual(first.status_code, 200)

        duplicate = self.organize([("renamed-copy.txt", b"same content")], skip_duplicates=True)
        self.assertEqual(duplicate.status_code, 200)
        self.assertEqual(duplicate.json["duplicates"], 1)
        self.assertEqual(duplicate.json["included"], 0)
        self.assertEqual(self.zip_contents(duplicate), {})
        self.assertEqual(
            [item["filename"] for item in self.client.get("/api/files").json["files"]],
            ["original.txt"]
        )

    def test_existing_duplicates_can_be_quarantined_and_restored(self):
        self.assertEqual(self.organize([("original.txt", b"same content")]).status_code, 200)
        quarantined = self.organize(
            [("review-copy.txt", b"same content")],
            duplicate_action="quarantine"
        )
        self.assertEqual(quarantined.status_code, 200)
        self.assertEqual(quarantined.json["quarantined"], 1)
        self.assertEqual(quarantined.json["included"], 0)

        trash = self.client.get("/api/trash").json["files"]
        self.assertEqual(len(trash), 1)
        self.assertTrue(trash[0]["quarantined_duplicate"])
        restored = self.client.post(f"/api/trash/{trash[0]['id']}")
        self.assertEqual(restored.status_code, 200)
        download = self.client.get("/files/download/Documents/review-copy.txt")
        self.assertEqual(download.data, b"same content")
        download.close()

    def test_text_preview_returns_real_file_content(self):
        response = self.organize([("phase1-preview.txt", b"FileFlow preview text")])
        self.assertEqual(response.status_code, 200)

        preview = self.client.get("/preview/Documents/phase1-preview.txt")
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview.json["filename"], "phase1-preview.txt")
        self.assertEqual(preview.json["content"], "FileFlow preview text")

    def test_pdf_preview_and_library_download_are_available(self):
        response = self.organize([("phase1-preview.pdf", b"%PDF-1.4 test")])
        self.assertEqual(response.status_code, 200)

        preview = self.client.get("/preview/Documents/phase1-preview.pdf")
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview.mimetype, "application/pdf")
        self.assertIn("inline", preview.headers["Content-Disposition"])
        self.assertEqual(preview.headers["X-Frame-Options"], "SAMEORIGIN")
        preview.close()

        download = self.client.get("/files/download/Documents/phase1-preview.pdf")
        self.assertEqual(download.status_code, 200)
        self.assertEqual(download.data, b"%PDF-1.4 test")
        download.close()

    def test_bulk_favorite_tag_and_collection_actions_persist(self):
        response = self.organize([("phase1-bulk.txt", b"bulk metadata")])
        self.assertEqual(response.status_code, 200)

        favorite = self.client.post("/api/files/bulk", json={
            "paths": ["Documents/phase1-bulk.txt"],
            "action": "favorite"
        })
        self.assertEqual(favorite.status_code, 200)

        tagged = self.client.post("/api/files/bulk", json={
            "paths": ["Documents/phase1-bulk.txt"],
            "action": "add_tag",
            "value": "important"
        })
        self.assertEqual(tagged.status_code, 200)

        collected = self.client.post("/api/files/bulk", json={
            "paths": ["Documents/phase1-bulk.txt"],
            "action": "collection",
            "value": "Work"
        })
        self.assertEqual(collected.status_code, 200)

        files = self.client.get("/api/files")
        file = next(item for item in files.json["files"] if item["relative_path"] == "Documents/phase1-bulk.txt")
        self.assertTrue(file["favorite"])
        self.assertIn("important", file["tags"])
        self.assertEqual(file["collection"], "Work")
        self.assertIn("Work", files.json["collections"])

    def test_password_protected_share_expires_and_can_be_revoked(self):
        self.assertEqual(self.organize([("shared.txt", b"private bytes")]).status_code, 200)
        created = self.client.post("/api/shares", json={
            "path": "Documents/shared.txt",
            "expires_in_days": 7,
            "password": "SharePass123"
        })
        self.assertEqual(created.status_code, 201)
        share_url = urlparse(created.json["url"]).path

        anonymous = app.test_client()
        locked = anonymous.get(share_url)
        self.assertEqual(locked.status_code, 200)
        self.assertNotIn(b"private bytes", locked.data)
        rejected = anonymous.post(share_url, data={"password": "incorrect"})
        self.assertEqual(rejected.status_code, 401)
        download = anonymous.post(share_url, data={"password": "SharePass123"})
        self.assertEqual(download.status_code, 200)
        self.assertEqual(download.data, b"private bytes")
        self.assertEqual(download.headers["Cache-Control"], "private, no-store")
        download.close()

        with app_module.get_db() as connection:
            record = connection.execute(
                "SELECT password_hash FROM file_shares WHERE id = ?",
                (created.json["id"],)
            ).fetchone()
            connection.execute(
                "UPDATE file_shares SET expires_at = 1 WHERE id = ?",
                (created.json["id"],)
            )
        self.assertNotEqual(record["password_hash"], "SharePass123")
        self.assertEqual(anonymous.get(share_url).status_code, 404)

        expiring = self.client.post("/api/shares", json={
            "path": "Documents/shared.txt",
            "expires_in_days": 1,
            "password": ""
        })
        self.assertEqual(expiring.status_code, 201)
        expiring_path = urlparse(expiring.json["url"]).path
        self.assertEqual(self.client.delete(f"/api/shares/{expiring.json['id']}").status_code, 200)
        self.assertEqual(anonymous.get(expiring_path).status_code, 404)

    def test_share_remains_valid_after_a_file_is_renamed(self):
        self.assertEqual(self.organize([("before.txt", b"share me")]).status_code, 200)
        created = self.client.post("/api/shares", json={
            "path": "Documents/before.txt",
            "expires_in_days": 7
        })
        self.assertEqual(created.status_code, 201)

        renamed = self.client.post("/api/files/rename", json={
            "path": "Documents/before.txt",
            "name": "after.txt"
        })
        self.assertEqual(renamed.status_code, 200)
        anonymous = app.test_client()
        download = anonymous.get(urlparse(created.json["url"]).path)
        self.assertEqual(download.status_code, 200)
        self.assertEqual(download.data, b"share me")
        download.close()

    def test_share_creation_and_revocation_are_scoped_to_the_owner(self):
        self.assertEqual(self.organize([("owner-only.txt", b"owner data")]).status_code, 200)
        created = self.client.post("/api/shares", json={
            "path": "Documents/owner-only.txt",
            "expires_in_days": 7
        })
        self.assertEqual(created.status_code, 201)

        other_user = app.test_client()
        signup = other_user.post("/api/auth/signup", json={
            "full_name": "Other User",
            "email": "other-share@example.com",
            "password": "SecurePass456",
            "confirm_password": "SecurePass456",
            "terms": True
        })
        self.assertEqual(signup.status_code, 200)
        other_user.environ_base["HTTP_X_CSRF_TOKEN"] = signup.json["csrf_token"]
        rejected_share = other_user.post("/api/shares", json={
            "path": "Documents/owner-only.txt",
            "expires_in_days": 7
        })
        self.assertEqual(rejected_share.status_code, 404)
        rejected_revoke = other_user.delete(f"/api/shares/{created.json['id']}")
        self.assertEqual(rejected_revoke.status_code, 404)

        download = app.test_client().get(urlparse(created.json["url"]).path)
        self.assertEqual(download.status_code, 200)
        self.assertEqual(download.data, b"owner data")
        download.close()

    def test_file_versions_preserve_current_content_and_restore_previous_version(self):
        self.assertEqual(self.organize([("versioned.txt", b"original upload")]).status_code, 200)
        versioned = self.client.post("/api/files/versions", data={
            "path": "Documents/versioned.txt",
            "file": (BytesIO(b"second version"), "versioned.txt")
        }, content_type="multipart/form-data")
        self.assertEqual(versioned.status_code, 201)
        self.assertEqual(versioned.json["versions"][0]["size"], len(b"original upload"))
        self.assertEqual(self.client.get("/api/stats").json["storage_used"], 44)

        current = self.client.get("/files/download/Documents/versioned.txt")
        self.assertEqual(current.data, b"second version")
        current.close()
        user_id = self.client.get("/api/auth/me").json["id"]
        original_upload = app_module.DATA_DIR / "users" / str(user_id) / "uploads" / "versioned.txt"
        self.assertEqual(original_upload.read_bytes(), b"original upload")

        restored = self.client.post("/api/files/versions/restore", json={
            "path": "Documents/versioned.txt",
            "version_id": versioned.json["versions"][0]["id"]
        })
        self.assertEqual(restored.status_code, 200)
        self.assertEqual(len(restored.json["versions"]), 2)
        current = self.client.get("/files/download/Documents/versioned.txt")
        self.assertEqual(current.data, b"original upload")
        current.close()

    def test_permanent_file_deletion_removes_its_version_snapshots(self):
        self.assertEqual(self.organize([("delete-version.txt", b"first")]).status_code, 200)
        versioned = self.client.post("/api/files/versions", data={
            "path": "Documents/delete-version.txt",
            "file": (BytesIO(b"second"), "delete-version.txt")
        }, content_type="multipart/form-data")
        self.assertEqual(versioned.status_code, 201)
        user_id = self.client.get("/api/auth/me").json["id"]
        versions_root = app_module.DATA_DIR / "users" / str(user_id) / "versions"
        self.assertEqual(len(list(versions_root.glob("*.bin"))), 1)

        trashed = self.client.post("/api/files/bulk", json={
            "paths": ["Documents/delete-version.txt"],
            "action": "trash"
        })
        self.assertEqual(trashed.status_code, 200)
        trash_id = self.client.get("/api/trash").json["files"][0]["id"]
        deleted = self.client.delete(f"/api/trash/{trash_id}")
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(list(versions_root.glob("*.bin")), [])

    def test_custom_folders_move_rename_and_delete_files_without_overwriting(self):
        organized = self.organize([("folder-item.txt", b"folder data")])
        self.assertEqual(organized.status_code, 200)

        created = self.client.post("/api/folders", json={"name": "Study Notes"})
        self.assertEqual(created.status_code, 201)
        moved = self.client.post("/api/files/bulk", json={
            "paths": ["Documents/folder-item.txt"],
            "action": "move",
            "value": "Study Notes"
        })
        self.assertEqual(moved.status_code, 200)

        renamed_folder = self.client.patch("/api/folders/Study%20Notes", json={"name": "Semester 1"})
        self.assertEqual(renamed_folder.status_code, 200)
        renamed_file = self.client.post("/api/files/rename", json={
            "path": "Folders/Semester 1/folder-item.txt",
            "name": "lecture notes.txt"
        })
        self.assertEqual(renamed_file.status_code, 200)

        files = self.client.get("/api/files").json["files"]
        file = next(item for item in files if item["filename"] == "lecture notes.txt")
        self.assertEqual(file["relative_path"], "Folders/Semester 1/lecture notes.txt")
        self.assertEqual(file["folder"], "Folders/Semester 1")
        self.assertEqual(self.client.delete("/api/folders/Semester%201").status_code, 409)

        moved_to_trash = self.client.post("/api/files/bulk", json={
            "paths": [file["relative_path"]],
            "action": "trash"
        })
        self.assertEqual(moved_to_trash.status_code, 200)
        self.assertEqual(self.client.delete("/api/folders/Semester%201").status_code, 200)

    def test_batch_rename_preserves_extensions_and_rejects_collisions(self):
        organized = self.organize([("one.txt", b"one"), ("two.txt", b"two")])
        self.assertEqual(organized.status_code, 200)
        paths = ["Documents/one.txt", "Documents/two.txt"]

        collision = self.client.post("/api/files/batch-rename", json={
            "paths": paths,
            "pattern": "same"
        })
        self.assertEqual(collision.status_code, 409)
        self.assertEqual(
            {item["filename"] for item in self.client.get("/api/files").json["files"]},
            {"one.txt", "two.txt"}
        )

        renamed = self.client.post("/api/files/batch-rename", json={
            "paths": paths,
            "pattern": "{category}_{date}_{index}_{original_name}"
        })
        self.assertEqual(renamed.status_code, 200)
        self.assertEqual(renamed.json["renamed"], 2)
        filenames = {item["filename"] for item in self.client.get("/api/files").json["files"]}
        self.assertTrue(any(name.endswith("_1_one.txt") for name in filenames))
        self.assertTrue(any(name.endswith("_2_two.txt") for name in filenames))

    def test_undo_last_organization_moves_unchanged_files_to_recoverable_trash(self):
        organized = self.organize([("undo-me.txt", b"recoverable")])
        self.assertEqual(organized.status_code, 200)
        self.assertTrue(self.client.get("/api/stats").json["history"][0]["undoable"])

        undone = self.client.post("/api/organize/undo")
        self.assertEqual(undone.status_code, 200)
        self.assertEqual(undone.json["undone"], 1)
        self.assertEqual(self.client.get("/api/files").json["files"], [])

        trashed = self.client.get("/api/trash").json["files"]
        self.assertEqual(len(trashed), 1)
        restored = self.client.post(f"/api/trash/{trashed[0]['id']}")
        self.assertEqual(restored.status_code, 200)
        download = self.client.get("/files/download/Documents/undo-me.txt")
        self.assertEqual(download.data, b"recoverable")
        download.close()

    def test_undo_does_not_remove_files_changed_after_organization(self):
        organized = self.organize([("changed-after.txt", b"original")])
        self.assertEqual(organized.status_code, 200)
        user_id = self.client.get("/api/auth/me").json["id"]
        target = app_module.DATA_DIR / "users" / str(user_id) / "organized" / "Documents" / "changed-after.txt"
        target.write_bytes(b"changed")

        undone = self.client.post("/api/organize/undo")
        self.assertEqual(undone.status_code, 200)
        self.assertEqual(undone.json["undone"], 0)
        self.assertEqual(undone.json["skipped"], 1)
        self.assertEqual(target.read_bytes(), b"changed")

    def test_trash_restore_uses_a_safe_name_when_original_path_is_occupied(self):
        self.assertEqual(self.organize([("restore.txt", b"first version")]).status_code, 200)
        removed = self.client.post("/api/files/bulk", json={
            "paths": ["Documents/restore.txt"],
            "action": "trash"
        })
        self.assertEqual(removed.status_code, 200)
        trashed = self.client.get("/api/trash").json["files"]
        self.assertEqual(len(trashed), 1)

        self.assertEqual(self.organize([("restore.txt", b"new version")]).status_code, 200)
        restored = self.client.post(f"/api/trash/{trashed[0]['id']}")
        self.assertEqual(restored.status_code, 200)

        files = self.client.get("/api/files").json["files"]
        self.assertEqual({item["relative_path"] for item in files}, {
            "Documents/restore.txt",
            "Documents/restore_1.txt"
        })
        current = self.client.get("/files/download/Documents/restore.txt")
        restored_copy = self.client.get("/files/download/Documents/restore_1.txt")
        self.assertEqual(current.data, b"new version")
        self.assertEqual(restored_copy.data, b"first version")
        current.close()
        restored_copy.close()

    def test_recently_opened_timestamp_is_persisted_per_file(self):
        self.assertEqual(self.organize([("recent.txt", b"read me")]).status_code, 200)
        preview = self.client.get("/preview/Documents/recent.txt?opened=1")
        self.assertEqual(preview.status_code, 200)
        files = self.client.get("/api/files").json["files"]
        file = next(item for item in files if item["filename"] == "recent.txt")
        self.assertTrue(file["last_opened"])

    def test_image_metadata_includes_dimensions(self):
        image_buffer = BytesIO()
        Image.new("RGB", (5, 7), color="blue").save(image_buffer, format="PNG")
        organized = self.organize([("dimensions.png", image_buffer.getvalue())])
        self.assertEqual(organized.status_code, 200)

        files = self.client.get("/api/files").json["files"]
        image = next(item for item in files if item["filename"] == "dimensions.png")
        self.assertEqual(image["extension"], ".png")
        self.assertEqual(image["image_dimensions"], {"width": 5, "height": 7})

    def test_ai_routes_are_not_available(self):
        self.assertEqual(self.client.post("/ai-edit").status_code, 404)
        self.assertEqual(self.client.post("/ai-review").status_code, 404)

    def test_rejects_empty_upload(self):
        response = self.client.post("/organize", data={}, content_type="multipart/form-data")
        self.assertEqual(response.status_code, 400)
        self.assertIn("select files", response.json["error"].lower())

    def test_landing_is_public_and_dashboard_requires_login(self):
        anonymous = app.test_client()
        self.assertEqual(anonymous.get("/").status_code, 200)
        protected = anonymous.get("/dashboard")
        self.assertEqual(protected.status_code, 302)
        self.assertIn("/signin", protected.location)

    def test_authenticated_mutations_require_a_valid_csrf_token(self):
        response = self.client.post(
            "/organize",
            data={},
            content_type="multipart/form-data",
            headers={"X-CSRF-Token": ""}
        )
        self.assertEqual(response.status_code, 403)
        self.assertIn("security token", response.json["error"].lower())

    def test_duplicate_registration_and_wrong_password_are_rejected(self):
        duplicate = self.client.post("/api/auth/signup", json={
            "full_name": "Duplicate",
            "email": "test@example.com",
            "password": "SecurePass123",
            "confirm_password": "SecurePass123",
            "terms": True
        })
        self.assertEqual(duplicate.status_code, 409)

        anonymous = app.test_client()
        wrong = anonymous.post("/api/auth/login", json={
            "email": "test@example.com",
            "password": "WrongPassword123"
        })
        self.assertEqual(wrong.status_code, 401)
        self.assertNotIn("registered", wrong.json["error"].lower())

    def test_custom_organization_rules_are_saved_and_used(self):
        invalid = self.client.post("/api/rules", json={
            "name": "Broken pattern",
            "match_type": "regex",
            "value": "[",
            "category": "Images"
        })
        self.assertEqual(invalid.status_code, 400)

        created = self.client.post("/api/rules", json={
            "name": "Text files as images",
            "match_type": "extension",
            "value": ".txt",
            "category": "Images"
        })
        self.assertEqual(created.status_code, 201)
        rule_id = created.json["rule"]["id"]
        self.assertEqual(self.client.get("/api/rules").json["rules"][0]["id"], rule_id)

        organized = self.organize([("custom-rule.txt", b"rule matched")])
        self.assertEqual(organized.status_code, 200)
        self.assertEqual(organized.json["files"][0]["category"], "Images")

        removed = self.client.delete(f"/api/rules/{rule_id}")
        self.assertEqual(removed.status_code, 200)

    def test_signin_clears_an_expired_server_session(self):
        anonymous = app.test_client()
        with anonymous.session_transaction() as browser_session:
            browser_session["user_id"] = 1
            browser_session["session_id"] = "expired-session"
            browser_session["csrf_token"] = "stale-token"

        page = anonymous.get("/signin")
        self.assertEqual(page.status_code, 200)
        login = anonymous.post("/api/auth/login", json={
            "email": "test@example.com",
            "password": "SecurePass123"
        })
        self.assertEqual(login.status_code, 200)

    def test_logout_revokes_the_server_session(self):
        logout = self.client.post("/api/auth/logout")
        self.assertEqual(logout.status_code, 200)
        dashboard = self.client.get("/dashboard")
        self.assertEqual(dashboard.status_code, 302)

    def test_forgot_password_uses_generic_response(self):
        unknown = app.test_client().post("/api/auth/forgot-password", json={
            "email": "unknown@example.com"
        })
        with patch.object(app_module, "send_reset_email", return_value=True) as sender:
            known = app.test_client().post("/api/auth/forgot-password", json={
                "email": "test@example.com"
            })
        expected = "If an account exists"
        self.assertIn(expected, unknown.json["message"])
        self.assertIn(expected, known.json["message"])
        sender.assert_called_once()

    def test_health_reports_unconfigured_email_delivery_without_secrets(self):
        with patch.dict("os.environ", {}, clear=True):
            response = app.test_client().get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["email_delivery"], "not_configured")

    def test_resend_delivery_requires_api_key_and_sender(self):
        with patch.dict("os.environ", {}, clear=True):
            sent = app_module.send_via_resend(
                "test@example.com",
                "Subject",
                "Text",
                "<p>Text</p>"
            )
        self.assertFalse(sent)

    def test_smtp_delivery_requires_host_and_sender(self):
        with patch.dict("os.environ", {}, clear=True):
            sent = app_module.send_via_smtp(
                "test@example.com",
                "Subject",
                "Text",
                "<p>Text</p>"
            )
        self.assertFalse(sent)

    def test_invalid_reset_token_is_rejected_and_valid_reset_changes_password(self):
        anonymous = app.test_client()
        with app_module.get_db() as connection:
            user = connection.execute("SELECT id FROM users WHERE email = ?", ("test@example.com",)).fetchone()
        token = app_module.reset_serializer().dumps({"uid": user["id"], "nonce": "test-reset"})
        token_hash = __import__("hashlib").sha256(token.encode("utf-8")).hexdigest()
        with app_module.get_db() as connection:
            connection.execute(
                "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)",
                (user["id"], token_hash, __import__("time").time() + 1800, "2026-11-22")
            )

        invalid = anonymous.post("/api/auth/reset-password", json={
            "token": "invalid-token",
            "password": "NewSecurePass123",
            "confirm_password": "NewSecurePass123"
        })
        self.assertEqual(invalid.status_code, 400)

        reset = anonymous.post("/api/auth/reset-password", json={
            "token": token,
            "password": "NewSecurePass123",
            "confirm_password": "NewSecurePass123"
        })
        self.assertEqual(reset.status_code, 200)

    def test_users_cannot_access_another_users_file(self):
        owned = self.organize([("private.txt", b"user one data")])
        self.assertEqual(owned.status_code, 200)

        second = app.test_client()
        signup = second.post("/api/auth/signup", json={
            "full_name": "Second User",
            "email": "second@example.com",
            "password": "SecurePass456",
            "confirm_password": "SecurePass456",
            "terms": True
        })
        self.assertEqual(signup.status_code, 200)

        preview = second.get("/preview/Documents/private.txt")
        download = second.get("/files/download/Documents/private.txt")
        self.assertEqual(preview.status_code, 404)
        self.assertEqual(download.status_code, 404)


if __name__ == "__main__":
    unittest.main()
