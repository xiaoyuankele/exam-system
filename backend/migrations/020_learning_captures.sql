CREATE TABLE learning_captures (
    id TEXT PRIMARY KEY NOT NULL,
    day TEXT NOT NULL,
    text TEXT NOT NULL,
    context_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    duplicate_key TEXT NOT NULL,
    duplicate_of TEXT REFERENCES learning_captures(id),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'skipped', 'filed')),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    extracted_text TEXT NOT NULL DEFAULT '',
    suggestions_json TEXT NOT NULL,
    notice TEXT NOT NULL DEFAULT '',
    concept_ids_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX captures_duplicate ON learning_captures(duplicate_key);
CREATE INDEX captures_day ON learning_captures(day);
CREATE TABLE capture_media (
    capture_id TEXT PRIMARY KEY NOT NULL REFERENCES learning_captures(id),
    kind TEXT NOT NULL CHECK (kind IN ('audio','image')),
    mime TEXT NOT NULL,
    original BLOB NOT NULL CHECK (length(original) BETWEEN 1 AND 10485760)
);
