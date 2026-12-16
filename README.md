<div align="center">
  <h1>FileFlow</h1>
  <p><strong>A calmer place for all your files.</strong></p>
  <p>Upload, organize, preview, and find your files in one private workspace.</p>
  <p>
    <a href="https://fillo-file-organisor.onrender.com/"><strong>Open FileFlow</strong></a>
    &nbsp;·&nbsp;
    <a href="#run-locally">Run it locally</a>
    &nbsp;·&nbsp;
    <a href="#features">Explore features</a>
  </p>
  <img src="assets/fileflow-readme.svg" alt="Animated illustration of the FileFlow workspace sorting files" width="100%">
  <br>
  <sub>A small preview of a more organized workspace. The illustration is local to this repository.</sub>
</div>

<br>

## A workspace that does the busywork

FileFlow is a Flask and SQLite file organizer built around a simple idea: your files should be easy to find, safe to manage, and still yours. Upload files to get automatic categories, then search, preview, favorite, tag, or move them into folders.

### Features

| Organize | Find | Stay in control |
| --- | --- | --- |
| Automatic file categories | Search, filters, and sorting | Private, per-user workspaces |
| Drag-and-drop, folder drops, and batch upload | Recently opened and favorites | Recoverable trash and restore |
| Per-user custom organization rules | Image, PDF, and text previews | Pattern-based batch rename |
| SHA-256 duplicate review, skip, or quarantine | Image dimensions and file metadata | Safe file movement |
| Recoverable duplicate cleanup | Exportable CSV file inventory | Custom folders, tags, and collections |
| Bulk organization and undo | Collapsible directory tree and ZIP bundle | Activity history and analytics |
| Password-protected sharing with expiry and revocation | Version snapshots and restore | Per-user share and version records |

Supported categories include images, documents, spreadsheets, presentations, video, audio, code, archives, and other file types. Uploads are limited to **20 MB total** and **100 files per batch**. Exact duplicates are checked with SHA-256; skipping them is optional.

Custom rules are private to each account and are evaluated in the order shown before built-in extension categories. Rules can match filename keywords, regular expressions, extensions, or minimum/maximum file sizes. Duplicate files can be kept for review, skipped, or quarantined in Trash, where they can be restored or permanently deleted. The duplicate review compares SHA-256 hashes, retains one copy per group, and moves only explicitly selected extra copies into recoverable Trash after confirmation. The file explorer can export the current library inventory as CSV.

Batch rename accepts `{category}`, `{date}`, `{index}`, and `{original_name}` placeholders and preserves each file's extension. Undo moves only unchanged files from the latest eligible organization batch into recoverable Trash; files that have changed or moved are left untouched. Pillow is used to report image dimensions when an image format can be read.

### The flow

**Drop files** → **Review detected categories** → **Organize** → **Find them when you need them**

Organization creates managed copies in your FileFlow workspace. Moving a file never overwrites an existing file; a safe numbered name is chosen instead. Moving a file to Trash keeps it restorable until you explicitly choose permanent deletion.

Share links use random bearer tokens whose hashes are stored in SQLite. Links expire after 1, 7, or 30 days, can be password protected, and can be revoked by the owner. Passwords are stored as password hashes, not plaintext. A file rename or move keeps active links connected to that file; moving a file to Trash revokes its links. Shared links allow download only.

Uploading a new version is an explicit action from a file preview. FileFlow saves the current managed copy as a version snapshot before replacing it, and restoring an older version preserves the current content as another snapshot. The initially uploaded copy remains in the workspace upload area. Version snapshots use additional storage.

## Built with

- **Backend:** Python, Flask, SQLite
- **Frontend:** HTML, CSS, and vanilla JavaScript
- **Authentication:** Password hashing, server-tracked sessions, email verification, and password reset
- **File safety:** Per-user storage, upload limits, supported previews, CSRF protection, and SHA-256 duplicate checks

## Project layout

```text
backend/routes.py       Flask application and HTTP routes
services/organizer.py   Categories, rule validation, hashing, and safe paths
templates/              Jinja pages
static/                 CSS and browser JavaScript
uploads/                Local development upload storage
```

## Run locally

Use Python 3.11 or newer.

```powershell
python -m pip install -r requirements.txt
python app.py
```

Open the local address printed by Flask. To enable email verification and password-reset delivery, configure either Resend or SMTP in your process environment. The values in `.env.example` are examples; Flask does **not** load that file automatically.

### Environment variables

Set a long, random `FILEFLOW_SECRET_KEY` and keep it private. Without a persistent value, signing out all sessions after a restart is expected.

| Variable | Purpose |
| --- | --- |
| `FILEFLOW_SECRET_KEY` | Flask session and token signing |
| `FILEFLOW_COOKIE_SECURE` | Set to `true` behind HTTPS |
| `FILEFLOW_DATA_DIR` | Root for SQLite data and user files |
| `FILEFLOW_DB_PATH` | SQLite database path |
| `FILEFLOW_CORS_ORIGINS` | Comma-separated allowed origins |
| `RESEND_API_KEY` | Optional Resend email delivery |
| `FILEFLOW_SMTP_HOST`, `FILEFLOW_SMTP_PORT` | Optional SMTP delivery |
| `FILEFLOW_SMTP_USERNAME`, `FILEFLOW_SMTP_PASSWORD` | SMTP authentication |
| `FILEFLOW_SMTP_FROM` | Email sender address |
| `FILEFLOW_SMTP_TLS` | Enable SMTP STARTTLS |

Resend also needs `FILEFLOW_SMTP_FROM` (or `FILEFLOW_EMAIL_FROM`) as its sender. Never commit real credentials.

## Tests

```powershell
python -m unittest discover -s tests
```

The test suite covers authentication, password recovery, per-user file access, uploads, previews, custom rules, duplicate handling, image metadata, batch rename, undo, folders, trash, CSRF enforcement, protected shares, expiry and revocation, and version restore.

## Deploy on Render

This repository includes a Render Blueprint in [`render.yaml`](render.yaml). Connect the repository to Render and deploy the Blueprint, then configure the email environment variables if you want account verification and password-reset messages delivered.

**Storage note:** the included free Render configuration stores data under `/tmp`, which is ephemeral. Files, SQLite data, share records, and version history can be lost when the service restarts or redeploys. The current free Blueprint is intentionally unchanged; it does not provide durable production storage. Render's persistent disk requires a paid, single-instance service. Alternatively, use an S3-compatible object store for files and a separately durable database, then integrate and configure those services before production use. When using a Render disk, set both `FILEFLOW_DATA_DIR` and `FILEFLOW_DB_PATH` to paths under its mount path. The app preserves these existing environment variable overrides.

## Current scope

AI document summaries and semantic analysis, email-based collaboration, external object-storage integration, file pagination, push notifications, and administrative user management are not implemented. FileFlow does not advertise or simulate AI features; automatic organization currently uses deterministic file-type detection and user-defined rules. A real AI summary feature needs a configured inference provider or a self-hosted model; the latter avoids per-request API fees but requires sufficient server resources and is not wired into this app.

---

<div align="center">
  <sub>Made for a little less file-hunting and a lot more flow.</sub>
</div>
