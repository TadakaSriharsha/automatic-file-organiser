import hashlib
import re
import secrets
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field, ValidationError, field_validator

FILE_TYPES: dict[str, list[str]] = {
    "Images": [".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".bmp", ".tif", ".tiff", ".heic"],
    "Documents": [".pdf", ".doc", ".docx", ".odt", ".rtf", ".txt", ".md"],
    "Spreadsheets": [".csv", ".xls", ".xlsx", ".ods"],
    "Presentations": [".ppt", ".pptx", ".odp", ".key"],
    "Videos": [".mp4", ".mkv", ".mov", ".avi", ".webm"],
    "Audio": [".mp3", ".wav", ".aac", ".ogg", ".flac", ".m4a"],
    "Code": [".py", ".js", ".ts", ".html", ".css", ".json", ".java", ".c", ".cpp", ".cs", ".go", ".rs", ".php", ".rb", ".sh", ".sql", ".xml", ".yaml", ".yml", ".toml"],
    "Archives": [".zip", ".rar", ".7z", ".tar", ".gz"],
    "Other": []
}

RISKY_EXTENSIONS = {
    ".exe", ".bat", ".cmd", ".com", ".dll", ".msi", ".scr", ".vbs", ".vbe",
    ".jse", ".jar", ".ps1", ".psm1", ".lnk", ".hta"
}


class OrganizationRuleInput(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    match_type: Literal["keyword", "regex", "extension", "min_size", "max_size"]
    value: str = Field(min_length=1, max_length=128)
    category: str

    @field_validator("name", "value")
    @classmethod
    def trim_required_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("This field cannot be empty.")
        return value

    @field_validator("category")
    @classmethod
    def check_category(cls, value: str) -> str:
        if value not in FILE_TYPES:
            raise ValueError("Choose a supported category.")
        return value

    @field_validator("value")
    @classmethod
    def validate_match_value(cls, value: str, info) -> str:
        match_type = info.data.get("match_type")
        if match_type == "regex":
            try:
                re.compile(value, re.IGNORECASE)
            except re.error as error:
                raise ValueError("Enter a valid regular expression.") from error
        elif match_type == "extension":
            value = value.removeprefix(".").lower()
            if not re.fullmatch(r"[a-z0-9]{1,16}", value):
                raise ValueError("Enter a valid file extension.")
        elif match_type in {"min_size", "max_size"}:
            if not value.isdecimal() or int(value) > 20 * 1024 * 1024 * 1024:
                raise ValueError("Enter a file size threshold in bytes (up to 20 GB).")
            value = str(int(value))
        return value


def get_category(filename: str) -> str:
    extension = Path(filename).suffix.lower()
    for category, extensions in FILE_TYPES.items():
        if extension in extensions:
            return category
    return "Other"


def validate_organization_rule(payload: object, rule_id: str | None = None) -> tuple[dict | None, str | None]:
    try:
        validated = OrganizationRuleInput.model_validate(payload)
    except ValidationError as error:
        return None, error.errors()[0]["msg"]
    return {"id": rule_id or secrets.token_hex(8), **validated.model_dump()}, None


def category_for_upload(filename: str, size: int, rules: list[dict]) -> str:
    for rule in rules:
        match_type = rule.get("match_type")
        value = rule.get("value", "")
        if not isinstance(value, str):
            continue
        if match_type == "keyword" and value.casefold() in filename.casefold():
            return rule["category"]
        if match_type == "regex" and re.search(value, filename, re.IGNORECASE):
            return rule["category"]
        if match_type == "extension" and Path(filename).suffix.lower() == f".{value.lower()}":
            return rule["category"]
        if match_type == "min_size" and size >= int(value):
            return rule["category"]
        if match_type == "max_size" and size <= int(value):
            return rule["category"]
    return get_category(filename)


def unique_path(folder: Path, filename: str) -> Path:
    destination = folder / filename
    stem = Path(filename).stem
    suffix = Path(filename).suffix
    counter = 1
    while destination.exists():
        destination = folder / f"{stem}_{counter}{suffix}"
        counter += 1
    return destination


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()
