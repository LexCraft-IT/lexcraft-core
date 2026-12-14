"""
The files the export routes write and serve back (`pipeline_router`, `citation_router`).

A name is made by the server, never taken from the request: a fixed prefix, the date, a random id and an extension from a
fixed list. A name that comes back in a download URL is accepted only if it has that shape, and the file is read only if
it resolves to a regular file directly inside the export folder: no separator, no `..`, no symbolic link out of it.

Standard library only, so the tests can load this file without the rest of the package.
"""

from __future__ import annotations

import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

# prefix_YYYYMMDD[_HHMMSS]_<hex id>.<extension>; the prefix and the extension are the server's own.
_NAME = re.compile(r"^[a-z]+(?:_[a-z]+)*_\d{8}(?:_\d{6})?_[0-9a-f]{8}\.([a-z]{2,6})$", re.ASCII)


class ExportNameError(ValueError):
    """A name that is not one the server could have made, or a file that is not in the export folder."""


def new_export_name(prefix: str, extension: str, with_time: bool = False) -> str:
    """A fresh name for an export file: `<prefix>_<date>[_<time>]_<random>.<extension>`."""
    if not re.fullmatch(r"[a-z]+(?:_[a-z]+)*", prefix, re.ASCII):
        raise ExportNameError("invalid prefix")
    if not re.fullmatch(r"[a-z]{2,6}", extension, re.ASCII):
        raise ExportNameError("invalid extension")
    now = datetime.now(timezone.utc)
    stamp = now.strftime("%Y%m%d_%H%M%S") if with_time else now.strftime("%Y%m%d")
    return f"{prefix}_{stamp}_{uuid.uuid4().hex[:8]}.{extension}"


def export_path(directory: Path, name: str, extensions: frozenset[str]) -> Path:
    """The path of `name` inside `directory`, refused unless the name has the server's shape and stays inside it."""
    match = _NAME.fullmatch(name)
    if match is None or match.group(1) not in extensions:
        raise ExportNameError("invalid name")
    root = os.path.realpath(directory)
    full = os.path.realpath(os.path.join(root, name))
    if not full.startswith(root + os.sep) or os.path.dirname(full) != root:
        raise ExportNameError("outside the export folder")
    return Path(full)


def existing_export(directory: Path, name: str, extensions: frozenset[str]) -> Path | None:
    """`export_path`, then the file only if it is a regular file and not a symbolic link; None when there is none."""
    path = export_path(directory, name, extensions)
    # The name as it sits in the folder, before any link is followed: checked to stay inside before it is looked at.
    root = os.path.realpath(directory)
    candidate = os.path.normpath(os.path.join(root, name))
    if not candidate.startswith(root + os.sep):
        raise ExportNameError("outside the export folder")
    if os.path.islink(candidate) or not path.is_file():
        return None
    return path
