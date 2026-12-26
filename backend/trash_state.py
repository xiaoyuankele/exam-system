"""Shared guards for writes and idempotent retries outside the recycle bin."""

from .bank_store import _fingerprint, _json
from .exam_store import StoreError


def generation(db, kind, uid, day="", source_id=""):
    row = db.execute("""
        SELECT generation, deleted_at FROM trash_state
        WHERE kind=? AND object_id=? AND day=? AND source_id=?
    """, (kind, uid, day, source_id)).fetchone()
    if row and row["deleted_at"]:
        raise StoreError(409, "in_trash", "该内容已移入回收站，请先恢复再操作。")
    return row["generation"] if row else ""


def writable(db, kind, uid):
    generation(db, kind, uid)
    if db.execute("SELECT 1 FROM retired_requests WHERE digest=?", (_fingerprint([kind, uid]),)).fetchone():
        raise StoreError(409, "retired_id", "此编号对应的内容已永久删除，请重新创建。")


def retire(db, kind, ids):
    db.executemany("INSERT OR REPLACE INTO retired_requests(digest) VALUES (?)",
                   [(_fingerprint([kind, uid]),) for uid in ids])


def record_generations(db, day, source, ids):
    # Imported keys may be reused. Each purge invalidates prior import IDs and
    # trash tokens without leaving any entry text or source names in storage.
    keys = [[uid, _fingerprint(["record", (uid, day, source)])] for uid in ids]
    cycles = {}
    for uid, cycle, deleted in db.execute("""
        SELECT j.value ->> 0, coalesce(t.generation,p.generation), t.deleted_at
        FROM json_each(?) j LEFT JOIN retired_requests p ON p.digest=(j.value ->> 1)
        LEFT JOIN trash_state t ON t.kind='record' AND t.object_id=(j.value ->> 0)
             AND t.day=? AND t.source_id=?
    """, (_json(keys), day, source)):
        if deleted:
            raise StoreError(409, "in_trash", "学习记录已移入回收站，请先恢复再操作。")
        if cycle:
            cycles[uid] = cycle
    return cycles
