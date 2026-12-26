-- Photos are immutable. Copies filed on different days can share the bytes.
CREATE TABLE scratch_images (
    digest TEXT PRIMARY KEY NOT NULL,
    media_type TEXT NOT NULL CHECK (media_type IN ('image/jpeg','image/png','image/webp')),
    original BLOB NOT NULL CHECK (length(original) BETWEEN 1 AND 15728640),
    thumbnail BLOB NOT NULL
);

CREATE TABLE scratch_sheets (
    id TEXT PRIMARY KEY NOT NULL,
    digest TEXT NOT NULL REFERENCES scratch_images(digest),
    day TEXT NOT NULL,
    topic TEXT NOT NULL,
    module TEXT NOT NULL,
    tags_json TEXT NOT NULL CHECK (json_type(tags_json)='array'),
    note TEXT NOT NULL DEFAULT '',
    next_step TEXT NOT NULL DEFAULT '',
    ocr_text TEXT NOT NULL DEFAULT '',
    corrected_text TEXT NOT NULL DEFAULT '',
    ocr_status TEXT NOT NULL DEFAULT 'pending' CHECK (ocr_status IN ('pending','ready','failed')),
    ocr_notice TEXT NOT NULL DEFAULT '',
    reviewed INTEGER NOT NULL DEFAULT 0 CHECK (reviewed IN (0,1)),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
    question_id TEXT REFERENCES bank_versions(question_id),
    concept_id TEXT REFERENCES learning_concepts(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(day,digest)
);
CREATE INDEX scratch_by_day ON scratch_sheets(day DESC);

-- Remember every accepted id, even when the upload reused a sheet that later moves.
CREATE TABLE scratch_uploads (
    id TEXT PRIMARY KEY NOT NULL,
    sheet_id TEXT NOT NULL REFERENCES scratch_sheets(id),
    original_day TEXT NOT NULL
);
