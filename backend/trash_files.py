"""Keep an external original recoverable until its SQLite purge commits."""

import hashlib
import os
import re
import stat

from . import materials
from .exam_store import StoreError, _transaction


def _unsafe():
    return StoreError(409, "unsafe_original", "原件路径、类型或内容异常，已停止清除，请先检查原件和备份。")


def _paths(path, row):
    directory = materials.directory(path)
    if directory.is_symlink() or not re.fullmatch("[0-9a-f]{64}", row["digest"]):
        raise _unsafe()
    file = materials._file(path, row)
    if file.parent != directory or file.suffix not in materials.FORMATS:
        raise _unsafe()
    return file, file.with_name("." + file.name + ".purging")


def stamp(path, row):
    file, staged = _paths(path, row)
    if staged.exists() or staged.is_symlink():
        raise _unsafe()
    try:
        meta = file.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(meta.st_mode) or meta.st_nlink != 1 or meta.st_size != row["size"]:
        raise _unsafe()
    return meta.st_ino, meta.st_size, meta.st_mtime_ns


def _verified(file, digest):
    meta = file.lstat()
    if not stat.S_ISREG(meta.st_mode) or meta.st_nlink != 1:
        return False
    with os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        if not os.path.samestat(meta, os.fstat(stream.fileno())):
            return False
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            return False
    end = file.lstat()
    return os.path.samestat(meta, end) and end.st_nlink == 1 and end.st_ctime_ns == meta.st_ctime_ns


def stage(db, path, row, moved):
    if not stamp(path, row):
        return  # Missing originals have no bytes to remove.
    file, staged = _paths(path, row)
    if not _verified(file, row["digest"]):
        raise _unsafe()
    file.rename(staged)
    moved.append((file, staged))
    db.execute("INSERT INTO pending_unlinks VALUES (?)", (staged.name,))


def rollback(moved):
    for file, staged in reversed(moved):
        if not file.exists() and not file.is_symlink() and _verified(staged, file.stem):
            staged.rename(file)


def recover(path):
    # A crash before COMMIT leaves a recycled parent and the staged file.
    # After COMMIT only the persisted cleanup job can authorize unlinking it.
    with _transaction(path, write=True) as db:
        directory = materials.directory(path)
        if not directory.is_dir() or directory.is_symlink():
            return
        for row in db.execute("""
            SELECT digest,filename FROM materials JOIN recycled ON recycled.kind='material' AND object_id=materials.id
        """):
            try:
                file, staged = _paths(path, row)
                if not file.exists() and not file.is_symlink() and _verified(staged, row["digest"]):
                    staged.rename(file)
            except (OSError, StoreError):
                continue
        for name, in db.execute("SELECT filename FROM pending_unlinks").fetchall():
            match = re.fullmatch(r"\.([a-f0-9]{64})(\.[a-z0-9]+)\.purging", name)
            if not match or match[2] not in materials.FORMATS:
                continue
            staged = directory / name
            try:
                if staged.exists() or staged.is_symlink():
                    if not _verified(staged, match[1]):
                        continue
                    staged.unlink()
                db.execute("DELETE FROM pending_unlinks WHERE filename=?", (name,))
            except OSError:
                continue  # Keep the durable job for next startup.
